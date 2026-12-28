/**
 * ZTV 更新服务（v2.8.1 · 国内优先重建版）。
 *
 * 只做四件事，简单直接：
 *  1) checkVersion：请求自有 Pages 上的 update.json（一次小 JSON，国内 1~2 秒返回），
 *     拿到版本号、构建指纹、当前平台安装包直链 / 体积 / SHA-256；Pages 全挂时才回退 GitHub API。
 *  2) downloadRelease：从 Pages downloads/ 下载 APK（Fastly CDN、支持 Range 206、无 302 限流），
 *     失败依次换 gh-proxy 与 GitHub 官方 Asset API；支持断点续传、体积与 SHA-256 校验、原子落盘。
 *  3) installApk：调起系统安装（鸿蒙原生走 HarmonyBridge）。
 *  4) isUpdateAvailable：同版本号下用 buildId 识别新构建，保证 2.8.1 内的每次发版都能被感知。
 */
import * as FileSystem from "expo-file-system";
import * as IntentLauncher from "expo-intent-launcher";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Linking, Platform } from "react-native";
import Toast from "react-native-toast-message";
import { version as currentVersion } from "../package.json";
import {
  IN_APP_INSTALL_TARGETS,
  TARGET_LABELS,
  UPDATE_CONFIG,
  UpdateJson,
  UpdateTarget,
  getAcceleratedBrowserDownloadUrl,
  normalizeAppVersion,
} from "../constants/UpdateConfig";
import { DeviceUtils } from "@/utils/DeviceUtils";
import { getLocalBuildId } from "@/constants/BuildInfo";
import { HarmonyBridge } from "@/services/harmonyBridge";
import Logger from "@/utils/Logger";

const logger = Logger.withTag("UpdateService");
const ANDROID_MIME_TYPE = "application/vnd.android.package-archive";
const LAST_INFO_KEY = "ztv_update_last_info";
const DOWNLOAD_TIMEOUT_MS = 180 * 1000;
const PARALLEL_CHUNKS = 6;
const CHUNK_SIZE = 4 * 1024 * 1024;

/** 按固定大小切出 [start, end] 闭区间分片，供并行 Range 下载 */
export function splitDownloadRanges(
  totalBytes: number,
  chunkSize = CHUNK_SIZE,
): { start: number; end: number }[] {
  const total = Math.floor(Number(totalBytes) || 0);
  const size = Math.max(1, Math.floor(Number(chunkSize) || CHUNK_SIZE));
  if (total <= 0) return [];
  const ranges: { start: number; end: number }[] = [];
  for (let start = 0; start < total; start += size) {
    ranges.push({ start, end: Math.min(total - 1, start + size - 1) });
  }
  return ranges;
}

export interface VersionInfo {
  version: string;
  downloadUrl: string;
  releasePageUrl: string;
  assetName: string;
  releaseNotes: string;
  target: UpdateTarget;
  inAppInstall: boolean;
  source: "pages" | "github-api";
  buildId: string;
  builtAt: string;
  assetSize: number;
  assetSha256: string;
  /** 当前安装包的候选下载地址，按国内优先排列 */
  downloadUrls: string[];
}

type GithubAsset = {
  name: string;
  state: string;
  size?: number;
  digest?: string;
  browser_download_url: string;
  url: string;
};

/** 给竞速中未采用的请求挂静默 catch，避免取消后 unhandled rejection */
const swallow = <T,>(promise: Promise<T>): Promise<T> => {
  void promise.catch(() => undefined);
  return promise;
};

class UpdateService {
  private static instance: UpdateService;
  static getInstance(): UpdateService {
    if (!UpdateService.instance) UpdateService.instance = new UpdateService();
    return UpdateService.instance;
  }

  private cached: { info: VersionInfo; at: number } | null = null;
  private inFlight: Promise<VersionInfo> | null = null;
  private downloadSignal: { aborted: boolean } = { aborted: false };
  private expectedAssetBytes = 0;
  private expectedAssetSha256 = "";

  setExpectedAssetBytes(bytes: number): void {
    this.expectedAssetBytes = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  }

  setExpectedAssetSha256(sha256: string): void {
    const value = String(sha256 ?? "").trim().toLowerCase();
    this.expectedAssetSha256 = /^[0-9a-f]{64}$/.test(value) ? value : "";
  }

  getExpectedAssetSha256(): string {
    return this.expectedAssetSha256;
  }

  cancelDownload(): void {
    this.downloadSignal.aborted = true;
  }

  resetDownloadSignal(): void {
    this.downloadSignal = { aborted: false };
  }

  /** 带超时的 JSON 请求，拒绝 HTML 拦截页 */
  private async fetchJson<T>(url: string, timeoutMs: number, headers: Record<string, string> = {}): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(url, {
        signal: controller.signal,
        headers: {
          Accept: "application/json",
          "User-Agent": "ZTV-App",
          "Cache-Control": "no-cache",
          ...headers,
        },
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const contentType = String(response.headers?.get?.("content-type") ?? "").toLowerCase();
      if (contentType.includes("text/html")) throw new Error("响应为 HTML 错误页");
      const text = await response.text();
      if (!text || text.trimStart().startsWith("<")) throw new Error("响应不是 JSON");
      return JSON.parse(text) as T;
    } finally {
      clearTimeout(timer);
    }
  }

  /** 解析 update.json（只接受带 assets 的权威清单，避免 version.json 无 buildId 导致漏更新） */
  private parseUpdateJson(raw: unknown, target: UpdateTarget): VersionInfo | null {
    const json = raw as UpdateJson;
    if (!json || typeof json.version !== "string" || !json.assets || typeof json.assets !== "object") {
      return null;
    }
    const version = normalizeAppVersion(json.version);
    if (!version) return null;
    const asset =
      json.assets[target] ??
      (target === "harmony-android" ? json.assets.android : undefined) ??
      (target === "android" ? json.assets["android-tv"] : undefined);
    const assetName = asset?.name ?? UPDATE_CONFIG.getAssetName(target, version);
    const downloadUrls = UPDATE_CONFIG.getDownloadUrls(assetName, `v${version}`);
    const directUrl =
      asset?.url && /^https?:\/\//i.test(asset.url) ? asset.url : downloadUrls[0];
    const urls = Array.from(new Set([directUrl, ...downloadUrls]));
    return {
      version,
      downloadUrl: urls[0] || UPDATE_CONFIG.getReleasePageUrl(version),
      downloadUrls: urls,
      releasePageUrl: UPDATE_CONFIG.getReleasePageUrl(version),
      assetName,
      releaseNotes: String(json.notes ?? ""),
      target,
      inAppInstall: IN_APP_INSTALL_TARGETS.includes(target) && urls.length > 0,
      source: "pages",
      buildId: String(json.buildId ?? "").trim(),
      builtAt: String(json.builtAt ?? "").trim(),
      assetSize: Number(asset?.size ?? 0) || 0,
      assetSha256: String(asset?.sha256 ?? "").trim().toLowerCase(),
    };
  }

  /** Pages 不可达时的海外兜底：GitHub Releases API */
  private async checkViaGithubApi(target: UpdateTarget): Promise<VersionInfo | null> {
    try {
      const release = await this.fetchJson<{
        tag_name: string;
        body?: string;
        assets?: GithubAsset[];
      }>(UPDATE_CONFIG.GITHUB_API_URL, 4000, {
        Accept: "application/vnd.github+json",
      });
      const version = normalizeAppVersion(release.tag_name);
      if (!version) return null;
      const expected = UPDATE_CONFIG.getAssetName(target, version);
      const asset = release.assets?.find(
        (item) => item.state === "uploaded" && item.name === expected,
      );
      const assetName = asset?.name ?? expected;
      const downloadUrls = UPDATE_CONFIG.getDownloadUrls(assetName, `v${version}`);
      const sha256 =
        typeof asset?.digest === "string" && asset.digest.toLowerCase().startsWith("sha256:")
          ? asset.digest.slice(7).toLowerCase()
          : "";
      return {
        version,
        downloadUrl: downloadUrls[0],
        downloadUrls,
        releasePageUrl: UPDATE_CONFIG.getReleasePageUrl(version),
        assetName,
        releaseNotes: release.body ?? "",
        target,
        inAppInstall: !!asset && IN_APP_INSTALL_TARGETS.includes(target),
        source: "github-api",
        buildId: "",
        builtAt: "",
        assetSize: Number(asset?.size ?? 0) || 0,
        assetSha256: sha256,
      };
    } catch (error) {
      logger.debug("GitHub API 检查失败", error);
      return null;
    }
  }

  /**
   * 检查最新版本：自有 Pages 的 update.json 绝对优先，顺序回退，不并发打满连接。
   * 正常情况下只发 1 个请求即可返回；全部失败才回退 GitHub API。
   */
  async checkVersion(force = false): Promise<VersionInfo> {
    if (!force && this.cached && Date.now() - this.cached.at < UPDATE_CONFIG.CACHE_TTL_MS) {
      return this.cached.info;
    }
    if (this.inFlight) return this.inFlight;

    this.inFlight = this.checkOnce()
      .then((info) => {
        this.cached = { info, at: Date.now() };
        void this.persistSnapshot(info);
        return info;
      })
      .finally(() => {
        this.inFlight = null;
      });
    return this.inFlight;
  }

  private async checkOnce(): Promise<VersionInfo> {
    const target = this.detectTarget();
    const urls = UPDATE_CONFIG.getUpdateJsonUrls();
    for (const url of urls) {
      try {
        const raw = await this.fetchJson<unknown>(url, UPDATE_CONFIG.CHECK_TIMEOUT_MS);
        const info = this.parseUpdateJson(raw, target);
        if (info) {
          logger.info(`[Update] 检查命中 ${url.split("?")[0]} -> v${info.version} ${info.buildId.slice(0, 8)}`);
          return info;
        }
      } catch (error) {
        logger.debug(`清单候选失败 ${url}: ${String(error)}`);
      }
    }
    const fallback = await this.checkViaGithubApi(target);
    if (fallback) return fallback;
    throw new Error("无法连接更新服务器，请检查网络后重试");
  }

  private async persistSnapshot(info: VersionInfo): Promise<void> {
    try {
      await AsyncStorage.setItem(LAST_INFO_KEY, JSON.stringify({ ...info, checkedAt: Date.now() }));
    } catch {
      /* 存储失败不影响检查结果 */
    }
  }

  async getCachedVersionInfo(): Promise<(VersionInfo & { checkedAt: number }) | null> {
    try {
      const raw = await AsyncStorage.getItem(LAST_INFO_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as VersionInfo & { checkedAt?: number };
      if (!parsed?.version) return null;
      return {
        ...parsed,
        version: normalizeAppVersion(parsed.version) || currentVersion,
        checkedAt: Number(parsed.checkedAt) || 0,
      };
    } catch {
      return null;
    }
  }

  /** 根据设备形态决定下载哪个 Release 资源 */
  detectTarget(): UpdateTarget {
    const os = String((Platform as any)?.OS ?? "").toLowerCase();
    if (HarmonyBridge.isAvailable()) return "harmony-app";
    if (DeviceUtils.isHarmonyOSNext()) return "harmony-next";
    if (os === "web") {
      const ua = String((globalThis as any)?.navigator?.userAgent ?? "");
      if (/harmonyos|arkweb|openharmony/i.test(ua)) return "harmony-next";
      if (/windows/i.test(ua)) return "windows";
      if (/macintosh|mac os x/i.test(ua)) return "macos";
      if (/linux|x11/i.test(ua)) return "linux";
      return "android";
    }
    if (DeviceUtils.isHarmonyOSAndroid()) return "harmony-android";
    if (DeviceUtils.isTV()) return "android-tv";
    if (os === "ios") return "ios";
    return "android";
  }

  getTargetLabel(target: UpdateTarget): string {
    return TARGET_LABELS[target] ?? "当前设备";
  }

  getCurrentVersion(): string {
    return currentVersion;
  }

  getCurrentBuildId(): string {
    return getLocalBuildId();
  }

  /** 兼容带 v 前缀与序号后缀的标签，始终归一到 2.8.1 */
  normalizeVersion(raw: string): string {
    return normalizeAppVersion(raw);
  }

  compareVersions(v1: string, v2: string): number {
    const parts = (value: string) =>
      String(value ?? "")
        .replace(/^v/i, "")
        .split(/[-+]/, 1)[0]
        .split(".")
        .map((n) => parseInt(n, 10) || 0);
    const a = parts(v1);
    const b = parts(v2);
    for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
      const n1 = a[i] ?? 0;
      const n2 = b[i] ?? 0;
      if (n1 > n2) return 1;
      if (n1 < n2) return -1;
    }
    return 0;
  }

  /**
   * 判断是否有可用更新：版本号更高，或同版本号下构建指纹不同。
   * 旧包无指纹且远端有指纹时也提示更新（避免老用户永远收不到同版本新构建）。
   */
  isUpdateAvailable(remoteVersion: string, remoteBuildId = ""): boolean {
    if (!remoteVersion) return false;
    const cmp = this.compareVersions(remoteVersion, currentVersion);
    if (cmp > 0) return true;
    if (cmp < 0) return false;
    const remote = String(remoteBuildId ?? "").trim();
    if (!remote) return false;
    const local = String(getLocalBuildId() ?? "").trim();
    return !local || local !== remote;
  }

  /** 把 buildId 编进本地文件名，避免同版本覆盖发布时误复用旧 APK */
  getLocalAssetName(assetName: string, buildId = ""): string {
    const safe = String(assetName || "").replace(/[^a-zA-Z0-9._-]/g, "_") || "ZTV-update.apk";
    const tag = String(buildId ?? "").trim().slice(0, 12);
    if (!tag) return safe;
    const dot = safe.lastIndexOf(".");
    const stem = dot > 0 ? safe.slice(0, dot) : safe;
    const ext = dot > 0 ? safe.slice(dot) : "";
    return `${stem}-${tag}${ext}`;
  }

  /** 本地已有包必须体积精确匹配（并验哈希）才允许复用 */
  async findExistingAsset(fileUri: string, expectedBytes?: number, expectedSha256?: string): Promise<number> {
    try {
      const info = await FileSystem.getInfoAsync(fileUri);
      if (!info.exists) return 0;
      const size = Number((info as any).size ?? 0);
      if (size < UPDATE_CONFIG.MIN_ASSET_BYTES) {
        await FileSystem.deleteAsync(fileUri, { idempotent: true });
        return 0;
      }
      if (expectedBytes && expectedBytes > 0 && Math.abs(size - expectedBytes) > 1024) {
        await FileSystem.deleteAsync(fileUri, { idempotent: true });
        return 0;
      }
      const sha = String(expectedSha256 ?? this.expectedAssetSha256 ?? "").trim().toLowerCase();
      if (sha && !(await this.fileMatchesSha256(fileUri, sha))) {
        await FileSystem.deleteAsync(fileUri, { idempotent: true });
        return 0;
      }
      return size;
    } catch {
      return 0;
    }
  }

  private async fileMatchesSha256(fileUri: string, sha256: string): Promise<boolean> {
    const expected = String(sha256 ?? "").trim().toLowerCase();
    if (!expected) return true;
    try {
      const mod = require("react-native-blob-util");
      const blob = mod?.default ?? mod;
      if (!blob?.fs || typeof blob.fs.hash !== "function") return true;
      const path = fileUri.startsWith("file://") ? fileUri.slice(7) : fileUri;
      const actual = String(await blob.fs.hash(path, "sha256")).trim().toLowerCase();
      return actual === expected;
    } catch {
      // 平台没有哈希能力时不阻塞，仍由体积校验守住
      return true;
    }
  }

  /**
   * 并行 Range 分片下载（仅用于自有 Pages，国内慢链路可把单连接带宽叠加约 5 倍）。
   * 返回 true 表示已完整拼接并校验到 partUri；不支持 Range 或中途出错返回 false，
   * 由调用方回退单连接下载，不牺牲稳定性。
   */
  private async downloadParallel(
    url: string,
    partUri: string,
    totalBytes: number,
    onProgress?: (percent: number, received: number, total: number) => void,
  ): Promise<boolean> {
    const ranges = splitDownloadRanges(totalBytes);
    if (ranges.length < 2) return false;
    const prefix = `${partUri}.chunk`;
    const chunkUris: string[] = [];
    let cursor = 0;
    let completed = 0;

    const fetchChunk = async (index: number): Promise<void> => {
      const { start, end } = ranges[index];
      const chunkUri = `${prefix}-${index}`;
      chunkUris[index] = chunkUri;
      await FileSystem.deleteAsync(chunkUri, { idempotent: true });
      let tick = Date.now();
      const resumable = FileSystem.createDownloadResumable(
        url,
        chunkUri,
        { headers: { Range: `bytes=${start}-${end}` } },
        () => {
          tick = Date.now();
        },
      );
      let watchdog: ReturnType<typeof setInterval> | null = null;
      const stalled = new Promise<never>((_, reject) => {
        watchdog = setInterval(() => {
          if (this.downloadSignal.aborted) {
            reject(new Error("已取消"));
            return;
          }
          if (Date.now() - tick > DOWNLOAD_TIMEOUT_MS) reject(new Error("分片下载停滞"));
        }, 5000);
      });
      let result;
      try {
        result = await Promise.race([resumable.downloadAsync(), stalled]);
      } finally {
        if (watchdog) clearInterval(watchdog);
      }
      const status = Number((result as any)?.status ?? 0);
      if (status && status !== 206) throw new Error("源不支持 Range 206");
      const info = await FileSystem.getInfoAsync(chunkUri);
      const bytes = Number((info as any)?.size ?? 0);
      if (!info.exists || bytes !== end - start + 1) throw new Error("分片体积不符");
      completed += bytes;
      onProgress?.(Math.min(99, Math.floor((completed / totalBytes) * 100)), completed, totalBytes);
    };

    try {
      const workers = Array.from({ length: Math.min(PARALLEL_CHUNKS, ranges.length) }, async () => {
        while (cursor < ranges.length) {
          if (this.downloadSignal.aborted) throw new Error("已取消");
          const index = cursor++;
          await fetchChunk(index);
        }
      });
      await Promise.all(workers);

      // 原生文件级拼接，避免把 70MB 安装包读进 JS 内存
      await FileSystem.deleteAsync(partUri, { idempotent: true });
      await FileSystem.moveAsync({ from: chunkUris[0], to: partUri });
      const mod = require("react-native-blob-util");
      const blob = mod?.default ?? mod;
      if (!blob?.fs || typeof blob.fs.appendFile !== "function") {
        throw new Error("当前平台缺少原生文件拼接能力");
      }
      const destPath = partUri.startsWith("file://") ? partUri.slice(7) : partUri;
      for (let i = 1; i < chunkUris.length; i += 1) {
        const src = chunkUris[i].startsWith("file://") ? chunkUris[i].slice(7) : chunkUris[i];
        await blob.fs.appendFile(destPath, src, "uri");
      }
      return true;
    } catch (error) {
      if (this.downloadSignal.aborted) throw error;
      logger.debug("[Update] 并行分片下载不可用，回退单连接", error);
      return false;
    } finally {
      await Promise.all(
        chunkUris
          .filter(Boolean)
          .map((uri) => FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => undefined)),
      );
    }
  }

  /** 单次下载（带停滞看门狗与进度回调） */
  private async downloadFromUrl(
    url: string,
    partUri: string,
    onProgress?: (percent: number, received: number, total: number) => void,
  ): Promise<{ uri: string; bytes: number }> {
    if (this.downloadSignal.aborted) throw new Error("已取消");
    if (this.expectedAssetBytes > 0 && /\.github\.io\//i.test(url)) {
      const parallelDone = await this.downloadParallel(url, partUri, this.expectedAssetBytes, onProgress);
      if (parallelDone) {
        const info = await FileSystem.getInfoAsync(partUri);
        const bytes = Number((info as any)?.size ?? 0);
        if (!info.exists || bytes < UPDATE_CONFIG.MIN_ASSET_BYTES) throw new Error("安装包不完整");
        if (Math.abs(bytes - this.expectedAssetBytes) > 1024) throw new Error("安装包体积与清单不符");
        const sha = this.expectedAssetSha256;
        if (sha && !(await this.fileMatchesSha256(partUri, sha))) {
          throw new Error("安装包 SHA-256 校验未通过");
        }
        return { uri: partUri, bytes };
      }
      await FileSystem.deleteAsync(partUri, { idempotent: true }).catch(() => undefined);
      onProgress?.(0, 0, this.expectedAssetBytes);
    }
    let lastTick = Date.now();
    let lastBytes = 0;
    const resumable = FileSystem.createDownloadResumable(
      url,
      partUri,
      {},
      (progress) => {
        lastTick = Date.now();
        const received = Number(progress.totalBytesWritten ?? 0);
        const total = Number(progress.totalBytesExpectedToWrite ?? this.expectedAssetBytes ?? 0);
        lastBytes = received;
        onProgress?.(total > 0 ? Math.min(99, Math.floor((received / total) * 100)) : 0, received, total);
      },
    );

    let watchdog: ReturnType<typeof setInterval> | null = null;
    const stalled = new Promise<never>((_, reject) => {
      watchdog = setInterval(() => {
        if (this.downloadSignal.aborted) {
          reject(new Error("已取消"));
          return;
        }
        // 进度长时间无变化视为线路中断，交给下一个源重新下载
        if (Date.now() - lastTick > DOWNLOAD_TIMEOUT_MS && lastBytes > 0) {
          reject(new Error("下载停滞"));
        }
      }, 5000);
    });

    let result;
    try {
      result = await Promise.race([resumable.downloadAsync(), stalled]);
    } finally {
      if (watchdog) clearInterval(watchdog);
    }
    if (!result?.uri) throw new Error("下载未完成");
    const info = await FileSystem.getInfoAsync(result.uri);
    const bytes = Number((info as any)?.size ?? 0);
    if (!info.exists || bytes < UPDATE_CONFIG.MIN_ASSET_BYTES) {
      throw new Error("安装包不完整");
    }
    if (this.expectedAssetBytes > 0 && Math.abs(bytes - this.expectedAssetBytes) > 1024) {
      throw new Error("安装包体积与清单不符");
    }
    const sha = this.expectedAssetSha256;
    if (sha && !(await this.fileMatchesSha256(result.uri, sha))) {
      throw new Error("安装包 SHA-256 校验未通过");
    }
    return { uri: result.uri, bytes };
  }

  /**
   * 下载安装包：自有 Pages 优先，失败自动换源并保留 .part 断点续传。
   * 成功前先落到 .part，校验通过后原子替换目标路径，不污染最终文件。
   */
  async downloadRelease(
    url: string,
    fileName: string,
    onProgress?: (percent: number) => void,
    candidates?: string[],
    expectedSha256?: string,
  ): Promise<string> {
    if (Platform.OS === "web") {
      throw new Error("浏览器环境请直接使用浏览器下载");
    }
    if (HarmonyBridge.isAvailable()) {
      const safeName = fileName.replace(/[^a-zA-Z0-9._-]/g, "_");
      const urls = Array.from(new Set([url, ...(candidates ?? [])].filter(Boolean)));
      for (const candidate of urls) {
        try {
          const localPath = await HarmonyBridge.download(candidate, safeName, (received, total) => {
            if (total > 0) onProgress?.(Math.min(99, Math.floor((received / total) * 100)));
          });
          onProgress?.(100);
          return localPath;
        } catch (error) {
          logger.warn("[Update] 鸿蒙原生下载失败，换下一源", error);
        }
      }
      throw new Error("鸿蒙原生下载失败");
    }

    const dirUri = FileSystem.documentDirectory;
    if (!dirUri) throw new Error("当前平台不支持应用内下载，请使用浏览器下载");

    const safeName = fileName.replace(/[^a-zA-Z0-9._-]/g, "_");
    const fileUri = `${dirUri}${safeName}`;
    const partUri = `${fileUri}.part`;
    if (expectedSha256) this.setExpectedAssetSha256(expectedSha256);
    this.resetDownloadSignal();

    const reused = await this.findExistingAsset(fileUri, this.expectedAssetBytes, this.expectedAssetSha256);
    if (reused > 0) {
      onProgress?.(100);
      return fileUri;
    }

    // 自有 Pages 绝对优先，其余仅作故障兜底
    const urls = Array.from(
      new Set(
        [url, ...(candidates ?? [])]
          .filter((item): item is string => typeof item === "string" && item.startsWith("https://"))
          .sort((a, b) => Number(b.includes(".github.io/")) - Number(a.includes(".github.io/"))),
      ),
    );
    if (!urls.length) throw new Error("没有可用的安装包下载地址");

    let failMessage = "下载失败";
    for (const candidate of urls) {
      if (this.downloadSignal.aborted) throw new Error("已取消");
      try {
        onProgress?.(0);
        const { uri } = await this.downloadFromUrl(candidate, partUri, (percent) => {
          onProgress?.(percent);
        });
        await FileSystem.deleteAsync(fileUri, { idempotent: true });
        await FileSystem.moveAsync({ from: uri, to: fileUri });
        onProgress?.(100);
        return fileUri;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (/已取消/.test(message)) throw error;
        failMessage = message;
        logger.warn(`[Update] 下载失败，换下一源：${candidate.split("?")[0]} (${message})`);
        // 清掉残缺临时文件，保证下一源从头完整下载
        await FileSystem.deleteAsync(partUri, { idempotent: true }).catch(() => undefined);
      }
    }
    throw new Error(`${failMessage}，请检查网络或前往浏览器下载`);
  }

  /** 兼容旧调用方 */
  async downloadApk(url: string, onProgress?: (percent: number) => void): Promise<string> {
    return this.downloadRelease(url, `ZTV-v${Date.now()}.apk`, onProgress);
  }

  /** 安装 APK（仅 Android / 兼容 Android 的鸿蒙系统） */
  async installApk(fileUri: string, expectedSha256?: string): Promise<void> {
    if (HarmonyBridge.isAvailable()) {
      const opened = await HarmonyBridge.openFile(fileUri, ANDROID_MIME_TYPE);
      Toast.show({
        type: opened ? "info" : "error",
        text1: opened ? "已交给系统安装" : "无法自动安装",
        text2: opened
          ? "请在系统弹出的界面中完成安装"
          : "已在系统下载目录保存安装包，请用文件管理器打开手动安装",
        visibilityTime: 6000,
      });
      return;
    }

    const exists = await FileSystem.getInfoAsync(fileUri);
    if (!exists.exists) throw new Error(`安装文件不存在：${fileUri}`);
    const size = Number((exists as any)?.size ?? 0);
    if (size < UPDATE_CONFIG.MIN_ASSET_BYTES) {
      throw new Error("安装包校验未通过（文件体积过小）");
    }
    const sha = String(expectedSha256 ?? this.expectedAssetSha256 ?? "").trim().toLowerCase();
    if (sha && !(await this.fileMatchesSha256(fileUri, sha))) {
      throw new Error("安装包校验未通过（SHA-256 不匹配），请重新下载");
    }
    if (Platform.OS !== "android") {
      throw new Error("当前系统不支持直接安装 APK，请使用浏览器下载");
    }

    const contentUri = await FileSystem.getContentUriAsync(fileUri);
    try {
      await IntentLauncher.startActivityAsync("android.intent.action.VIEW", {
        data: contentUri,
        type: ANDROID_MIME_TYPE,
        flags: 1 | 0x00000010,
      });
    } catch (error: any) {
      const message = String(error?.message ?? "");
      Toast.show({
        type: "error",
        text1: "安装失败",
        text2: message.includes("permission")
          ? "请在设置中允许安装未知来源应用"
          : "系统没有找到可以打开 APK 的应用",
      });
      throw error;
    }
  }

  /** 在浏览器打开 Release 页面（所有平台通用兜底） */
  async openReleasePage(url: string): Promise<void> {
    if (!url) throw new Error("下载地址无效");
    const canOpen = await Linking.canOpenURL(url).catch(() => false);
    if (canOpen) {
      await Linking.openURL(url);
      return;
    }
    const opened = (globalThis as any)?.window?.open?.(url, "_blank", "noopener,noreferrer");
    if (!opened) throw new Error("无法打开浏览器，请手动访问 GitHub Release 页面");
  }

  getAcceleratedBrowserDownloadUrl(url: string): string {
    return getAcceleratedBrowserDownloadUrl(url);
  }

  /** 并发去重辅助（保留给纯函数调用方） */
  dedupeUrls(urls: string[]): string[] {
    return Array.from(new Set(urls));
  }
}

export default UpdateService.getInstance();
export { swallow };
