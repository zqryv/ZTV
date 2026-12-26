// services/updateService.ts
// 更新服务（2.8.1）：并发竞速检查 + 结果缓存 + 多源下载 / 停滞检测 / 断点续传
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
  UpdateTarget,
  normalizeAppVersion,
} from "../constants/UpdateConfig";
import { DeviceUtils } from "@/utils/DeviceUtils";
import Logger from "@/utils/Logger";
import { getLocalBuildId } from "@/constants/BuildInfo";
import {
  dedupeUrlsByBase,
  getDomesticUpdateEnabled,
  setDomesticUpdateEnabled,
  getGithubOfficialAssetInfo,
  getReleaseAssetUrls,
  getUpdateRegion,
  setUpdateRegion,
  getVersionChannelUrls,
  getBuildInfoChannelUrls,
  UpdateRegion,
} from "@/services/updateChannels";
import {
  downloadAsset,
  downloadDeltaAsset,
  findExistingAsset,
  cleanupPartial,
  DeltaDownloadStats,
  DownloadProgressDetail,
} from "@/services/updateDownloader";
import { DeltaManifest, parseDeltaManifest } from "@/services/updateDelta";
import {
  parseUpdateManifest,
  pickManifestAsset,
  UpdateManifest,
} from "@/services/updateManifest";
import {
  loadDiagnostics,
  recordDiagnostic,
} from "@/services/updateDiagnostics";
import { getSourceHealthSnapshot, rankUrlsByHealth, resetTransientCooldowns } from "@/services/updateSources";
import { HarmonyBridge } from "@/services/harmonyBridge";
import {
  classifyUpdateFailure,
  summarizeFailures,
  UpdateFailure,
} from "@/utils/updateErrors";

const logger = Logger.withTag("UpdateService");
const ANDROID_MIME_TYPE = "application/vnd.android.package-archive";

/** 上次成功检查的快照（离线时仍能在设置页显示「上次检查到 vX」） */
const LAST_INFO_KEY = "ztv_update_last_info";

/**
 * 增量更新的本地基包记录（v2.8.1）。
 *
 * 按资产名保存「上一次下载完成的 APK 路径 + 它的分块清单」。
 * 安装新包不会清空应用私有目录，因此升级后这份记录仍然有效，
 * 下一次更新就能直接复用其中的未变分块。
 */
const DELTA_BASE_KEY = "ztv_update_delta_base_v1";

/**
 * 回滚记录（v2.8.1 更新引擎 v3）：保存「上一个已验证可用」的安装包，
 * 新包安装失败时可以直接重装回上一版本（版本号与 versionCode 不变，
 * 系统允许同版本覆盖安装）。
 */
const ROLLBACK_KEY = "ztv_update_rollback_v1";

/** 统一清单的 ETag 条件请求缓存（命中 304 时省掉重复传输） */
const MANIFEST_CACHE_KEY = "ztv_update_manifest_cache_v2";

interface StoredDeltaBase {
  path: string;
  manifest: DeltaManifest;
}

interface StoredRollback {
  assetName: string;
  path: string;
  sha256: string;
  savedAt: number;
}

interface ManifestCacheEntry {
  url: string;
  etag: string;
  body: unknown;
  at: number;
}

/** 调用方传给 downloadRelease 的增量上下文 */
export interface DeltaDownloadContext {
  version: string;
  assetName: string;
  target: UpdateTarget;
  buildId?: string;
}

export interface VersionInfo {
  version: string;
  downloadUrl: string;
  releasePageUrl: string;
  assetName: string;
  releaseNotes: string;
  target: UpdateTarget;
  inAppInstall: boolean;
  source: "github-api" | "package-json" | "manifest";
  /** 远端构建指纹：版本号不变但源码/数据有改动时靠它识别更新 */
  buildId: string;
  /** 远端构建时间（仅用于展示，不参与判定） */
  builtAt: string;
  /** 安装包体积（字节，来自清单 / Release 资产元数据；未知时为 0） */
  assetSize: number;
  /** 安装包 SHA-256（来自统一清单；旧链路为 undefined） */
  assetSha256?: string;
  /** 增量清单引用（来自统一清单；没有时由客户端另行获取） */
  delta?: { name: string; size: number; sha256: string };
  /** 该结果来自哪个端点（用于识别权威的 Pages version.json，便于尽早结束竞速） */
  origin?: string;
}

/** build-info.json 的结构 */
interface RemoteBuildInfo {
  buildId?: string;
  version?: string;
  appVersion?: string;
  builtAt?: string;
}

interface GithubReleaseAsset {
  name: string;
  state: string;
  browser_download_url: string;
  /** 资产体积（字节）。用于下载分块数与完整性校验，缺失时按 0 处理 */
  size?: number;
}

interface GithubRelease {
  tag_name: string;
  body?: string;
  assets: GithubReleaseAsset[];
}

/** 给竞速中「未被采用」的请求挂一个静默 catch，避免取消时产生未处理的 rejection */
const swallowRejection = <T>(promise: Promise<T>): Promise<T> => {
  void promise.catch(() => undefined);
  return promise;
};

class UpdateService {
  private static instance: UpdateService;
  static getInstance(): UpdateService {
    if (!UpdateService.instance) UpdateService.instance = new UpdateService();
    return UpdateService.instance;
  }

  /** 最近一次成功的检查结果（内存缓存，避免重复请求拖慢启动） */
  private cached: { info: VersionInfo; at: number } | null = null;
  /** 并发去重：同一时刻只发起一轮检查 */
  private inFlight: Promise<VersionInfo> | null = null;
  /** 下载中断时保留的续传数据（仅用于单文件兜底路径） */
  private resumeData: string | null = null;

  /**
   * 本次下载的期望体积（字节）。来自 Release 资产元数据，
   * 用于分块下载时算出总分块数，也用于最终完整性校验。
   */
  private expectedAssetBytes = 0;

  /** 本次下载期望的安装包 SHA-256（来自统一清单；空串表示不做哈希校验） */
  private expectedAssetSha256 = "";

  /** 统一清单 ETag 缓存（内存 + AsyncStorage） */
  private manifestCache: ManifestCacheEntry | null = null;
  private manifestCacheLoaded = false;

  /** 回滚记录（上一版已验证可用的安装包） */
  private rollback: StoredRollback | null = null;

  /** 中止标记：用户在下载过程中关闭弹窗 / 退出页面时置为 aborted */
  private downloadSignal: { aborted: boolean } = { aborted: false };

  /** 最近一次下载的失败明细，供界面展示「试过哪些源、各自为什么失败」 */
  private lastDownloadFailures: UpdateFailure[] = [];

  /** 最近一次增量下载的统计（仅增量路径成功时有值，供界面展示节省流量） */
  private lastDeltaStats: DeltaDownloadStats | null = null;

  /** 增量清单内存缓存：同一次下载流程只取一次清单 */
  private deltaManifestCache: { key: string; manifest: DeltaManifest; at: number } | null = null;

  /** 最近一次版本检查的失败归类，供界面给出针对性建议 */
  private lastCheckFailure: UpdateFailure | null = null;

  /** 取回最近一次检查失败的归类结果 */
  getLastCheckFailure(): UpdateFailure | null {
    return this.lastCheckFailure;
  }

  /** 由 store 在开始下载前调用，注入资产体积 */
  setExpectedAssetBytes(bytes: number): void {
    this.expectedAssetBytes = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  }

  /** 由 store 在开始下载前调用，注入资产 SHA-256（空串表示跳过哈希校验） */
  setExpectedAssetSha256(sha256: string): void {
    const value = String(sha256 ?? "").trim().toLowerCase();
    this.expectedAssetSha256 = /^[0-9a-f]{64}$/.test(value) ? value : "";
  }

  /** 当前期望的 SHA-256（安装前二次校验用） */
  getExpectedAssetSha256(): string {
    return this.expectedAssetSha256;
  }

  // ── 回滚记录 ───────────────────────────────────────────────────────────

  private async loadRollback(): Promise<StoredRollback | null> {
    if (this.rollback) return this.rollback;
    try {
      const raw = await AsyncStorage.getItem(ROLLBACK_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as StoredRollback;
      if (!parsed || typeof parsed.path !== "string" || !parsed.path) return null;
      this.rollback = parsed;
      return parsed;
    } catch {
      return null;
    }
  }

  private async saveRollback(record: StoredRollback): Promise<void> {
    this.rollback = record;
    try {
      await AsyncStorage.setItem(ROLLBACK_KEY, JSON.stringify(record));
    } catch {
      // 存储失败只影响回滚能力，不影响更新
    }
  }

  /** 是否保存有可回滚的上一版本安装包 */
  async getRollbackInfo(): Promise<StoredRollback | null> {
    const record = await this.loadRollback();
    if (!record) return null;
    try {
      const info = await FileSystem.getInfoAsync(record.path);
      if (!info.exists) return null;
      return record;
    } catch {
      return null;
    }
  }

  /** 重新安装上一版本（新包安装失败时的回滚路径） */
  async installRollback(): Promise<void> {
    const record = await this.loadRollback();
    if (!record) throw new Error("没有可回滚的上一版本安装包");
    const info = await FileSystem.getInfoAsync(record.path);
    if (!info.exists) throw new Error("上一版本安装包已不存在，无法回滚");
    recordDiagnostic("install", `回滚安装上一版本：${record.assetName || record.path.split("/").pop()}`);
    await this.installApk(record.path, record.sha256 || undefined);
  }

  // ── 统一清单 ───────────────────────────────────────────────────────────

  private async loadManifestCache(): Promise<void> {
    if (this.manifestCacheLoaded) return;
    this.manifestCacheLoaded = true;
    try {
      const raw = await AsyncStorage.getItem(MANIFEST_CACHE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as ManifestCacheEntry;
      if (parsed && typeof parsed.url === "string" && typeof parsed.etag === "string" && parsed.body) {
        this.manifestCache = parsed;
      }
    } catch {
      // 缓存损坏时按无缓存处理
    }
  }

  private async saveManifestCache(entry: ManifestCacheEntry): Promise<void> {
    this.manifestCache = entry;
    try {
      await AsyncStorage.setItem(MANIFEST_CACHE_KEY, JSON.stringify(entry));
    } catch {
      // ignore
    }
  }

  /**
   * 拉取单个清单候选（支持 ETag 条件请求）。
   * 返回原始 JSON 对象；304 时返回缓存内容；任何异常返回 null。
   */
  private async fetchManifestCandidate(url: string, timeoutMs: number): Promise<unknown | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const base = url.split("?")[0];
      const cached = this.manifestCache;
      const canRevalidate = !!cached && cached.url === base && !!cached.etag;
      const headers: Record<string, string> = {
        Accept: "application/json",
        "User-Agent": "ZTV-App",
        "Cache-Control": "no-cache",
      };
      if (canRevalidate) headers["If-None-Match"] = cached!.etag;

      const response = await fetch(url, { signal: controller.signal, headers });
      if (response.status === 304 && cached) {
        return cached.body;
      }
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const contentType = String(response.headers?.get?.("content-type") ?? "").toLowerCase();
      if (contentType.includes("text/html")) {
        throw new Error("镜像返回 HTML 而非 JSON（invalid content）");
      }
      const text = await response.text();
      if (!text || text.trimStart().startsWith("<")) {
        throw new Error("清单响应不是 JSON（可能是镜像错误页）");
      }
      const parsed = JSON.parse(text);
      const etag = String(response.headers?.get?.("etag") ?? "").trim();
      if (etag) {
        void this.saveManifestCache({ url: base, etag, body: parsed, at: Date.now() });
      }
      return parsed;
    } catch (error) {
      logger.debug(`清单候选失败 ${url.slice(0, 60)}: ${String(error)}`);
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * 拉取统一更新清单（v2.8.1 更新引擎 v3）。
   *
   * 旧实现把 20 个版本端点全部同时发出、各自等 3.5 秒超时；国内网络下
   * 其中大部分镜像已失效，既慢又容易把电视盒子的连接打满。这里改成
   * **主源优先 + 延迟对冲**：
   *   - 第 0 层：自有 Pages 的 update-manifest.json（国内可达、支持 ETag）；
   *   - 900ms 未返回 → 第 1 层：Release 资产直链 + 两个常用镜像；
   *   - 2000ms 未返回 → 第 2 层：其余镜像全部并发；
   *   - 任一层返回合法清单且版本不低于本机即采用，总超时 5 秒。
   * 正常情况下只发 1 个请求、几百毫秒内完成检查。
   */
  private async fetchUpdateManifest(urls: string[], timeoutMs: number): Promise<UpdateManifest | null> {
    if (!urls.length) return null;
    await this.loadManifestCache();
    const current = this.getCurrentVersion();
    const localBuildId = String(getLocalBuildId() || "");

    return new Promise<UpdateManifest | null>((resolve) => {
      let settled = false;
      let pending = 0;
      /** 非主源返回「与本机同一构建」时先记为兜底，避免 CDN 旧缓存抢先命中导致漏更新 */
      let staleFallback: UpdateManifest | null = null;
      const controllers = new Set<AbortController>();
      const timers: Array<ReturnType<typeof setTimeout>> = [];

      const finish = (manifest: UpdateManifest | null) => {
        if (settled) return;
        settled = true;
        for (const t of timers) clearTimeout(t);
        for (const c of controllers) {
          try {
            c.abort();
          } catch {
            // ignore
          }
        }
        resolve(manifest);
      };

      const launch = (url: string) => {
        if (settled) return;
        pending += 1;
        const controller = new AbortController();
        controllers.add(controller);
        const isPrimary = url === urls[0];
        this.fetchManifestCandidate(url, timeoutMs)
          .then((raw) => {
            const manifest = raw ? parseUpdateManifest(raw) : null;
            if (manifest && this.compareVersions(manifest.version, current) >= 0) {
              const sameLocalBuild =
                !isPrimary &&
                manifest.version === current &&
                !!localBuildId &&
                manifest.buildId === localBuildId;
              if (sameLocalBuild) {
                // 镜像可能还是上一版缓存：先收着，继续等主源或其它返回更新构建的端点
                if (!staleFallback) staleFallback = manifest;
                recordDiagnostic(
                  "manifest",
                  `镜像返回与本机相同构建（${manifest.buildId.slice(0, 8)}），继续等待主源：${url.split("?")[0].slice(0, 48)}`,
                  "warn"
                );
                pending -= 1;
                if (pending === 0) finish(staleFallback);
                return;
              }
              finish(manifest);
              return;
            }
            if (raw && manifest) {
              recordDiagnostic(
                "manifest",
                `忽略旧清单 v${manifest.version}（本机 v${current}）：${url.split("?")[0].slice(0, 48)}`,
                "warn"
              );
            }
            pending -= 1;
            if (pending === 0) finish(staleFallback);
          })
          .catch(() => {
            pending -= 1;
            if (pending === 0) finish(staleFallback);
          });
      };

      // 总超时：兜底避免任何情况下一直转圈
      timers.push(setTimeout(() => finish(staleFallback), timeoutMs + 600));
      launch(urls[0]);
      // 900ms 后对冲：直链 + 前两个镜像
      timers.push(
        setTimeout(() => {
          if (!settled) urls.slice(1, 4).forEach(launch);
        }, 900)
      );
      // 2000ms 后仍未返回：其余镜像全部并发
      timers.push(
        setTimeout(() => {
          if (!settled) urls.slice(4).forEach(launch);
        }, 2000)
      );
    });
  }

  /** 统一清单 → VersionInfo；清单不可用返回 null，由旧链路兜底 */
  private async checkViaManifest(): Promise<VersionInfo | null> {
    const target = this.detectTarget();
    // 国内更新开关开启时，清单候选只保留自有 Pages 与国内镜像（跳过 GitHub 直连探测）
    const domesticOnly = await getDomesticUpdateEnabled().catch(() => false);
    const urls = UPDATE_CONFIG.getUpdateManifestUrls(domesticOnly);
    const manifest = await this.fetchUpdateManifest(urls, 5000);
    if (!manifest) return null;

    const asset = pickManifestAsset(manifest, target);
    const manifestVersion = this.normalizeVersion(manifest.version) || currentVersion;
    const assetName = asset?.name ?? UPDATE_CONFIG.getAssetName(target, manifestVersion);
    const downloadUrl = asset
      ? `https://github.com/zqryv/ZTV/releases/download/v${manifestVersion}/${asset.name}`
      : UPDATE_CONFIG.getDownloadUrl(manifestVersion, target);
    const info: VersionInfo = {
      version: manifestVersion,
      downloadUrl,
      releasePageUrl: UPDATE_CONFIG.getReleasePageUrl(manifestVersion),
      assetName,
      releaseNotes: "",
      target,
      inAppInstall: !!asset && IN_APP_INSTALL_TARGETS.includes(target),
      source: "manifest",
      buildId: manifest.buildId,
      builtAt: manifest.builtAt,
      assetSize: asset?.size ?? 0,
      assetSha256: asset?.sha256,
      delta: asset?.delta
        ? { name: asset.delta.name, size: asset.delta.size, sha256: asset.delta.sha256 }
        : undefined,
      origin: "manifest",
    };
    recordDiagnostic(
      "manifest",
      `清单命中 v${info.version} · 构建 ${info.buildId.slice(0, 8)} · ${assetName || "无安装包"}${asset ? ` · ${(asset.size / 1048576).toFixed(1)}MB` : ""}`
    );
    return info;
  }

  /**
   * 取消正在进行的下载。
   *
   * 注意：这里**必须保留已下分块**，只让下载循环在下一个检查点退出。
   * 旧实现会立刻新建一个 {aborted:false} 的信号，导致正在跑的 downloadWithRange
   * 还握着旧引用、取消形同无效，而界面进度却已被清零 —— 用户的观感就是
   * 「正在下的更新自己中断了，进度还倒回 0」。现在只置位，由下载循环退出。
   */
  cancelDownload(): void {
    this.downloadSignal.aborted = true;
  }

  /** 开始新一轮下载前重置信号（由 downloadRelease 调用，避免上一轮取消状态串味） */
  private resetDownloadSignal(): void {
    this.downloadSignal = { aborted: false };
  }

  /** 取回最近一次下载的失败明细 */
  getLastDownloadFailures(): UpdateFailure[] {
    return this.lastDownloadFailures;
  }

  /** 取回最近一次增量下载统计（非增量下载返回 null） */
  getLastDeltaStats(): DeltaDownloadStats | null {
    return this.lastDeltaStats;
  }

  /** 读取本地的增量基包记录表 */
  private async readDeltaBases(): Promise<Record<string, StoredDeltaBase>> {
    try {
      const raw = await AsyncStorage.getItem(DELTA_BASE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? (parsed as Record<string, StoredDeltaBase>) : {};
    } catch {
      return {};
    }
  }

  private async writeDeltaBases(map: Record<string, StoredDeltaBase>): Promise<void> {
    try {
      await AsyncStorage.setItem(DELTA_BASE_KEY, JSON.stringify(map));
    } catch {
      // 存不下基包记录只影响下次能否增量，不影响本次更新
    }
  }

  private async saveDeltaBase(assetName: string, base: StoredDeltaBase): Promise<void> {
    const map = await this.readDeltaBases();
    map[assetName] = base;
    await this.writeDeltaBases(map);
  }

  private async loadDeltaBase(assetName: string): Promise<StoredDeltaBase | null> {
    const map = await this.readDeltaBases();
    const item = map[assetName];
    if (!item || typeof item.path !== "string" || !item.manifest) return null;
    return item;
  }

  /**
   * 获取增量更新清单（v2.8.1）。
   *
   * 所有候选地址并发竞速、5 秒总超时，先到先得；Pages 站点排在最前，
   * 国内可达且不会遇到 Release 资产的 403 限流 / 404。清单几 KB，
   * 失败时返回 null，上层自动退回整包下载。
   */
  private async fetchDeltaManifest(
    version: string,
    assetName: string,
    expect?: { buildId?: string; size?: number },
  ): Promise<DeltaManifest | null> {
    if (!/\.apk$/i.test(assetName)) return null;
    const cacheKey = `${version}|${assetName}|${expect?.buildId ?? ""}|${expect?.size ?? 0}`;
    if (
      this.deltaManifestCache &&
      this.deltaManifestCache.key === cacheKey &&
      Date.now() - this.deltaManifestCache.at < 60 * 1000
    ) {
      return this.deltaManifestCache.manifest;
    }
    const domesticOnly = await getDomesticUpdateEnabled().catch(() => false);
    const urls = UPDATE_CONFIG.getDeltaManifestUrls(version, assetName, domesticOnly);
    if (!urls.length) return null;

    const controller = new AbortController();
    const attempt = async (url: string): Promise<DeltaManifest | null> => {
      try {
        const response = await fetch(url, {
          signal: controller.signal,
          headers: {
            Accept: "application/json",
            "User-Agent": "ZTV-App",
            "Cache-Control": "no-cache",
          },
        });
        if (!response.ok) return null;
        const contentType = String(response.headers?.get?.("content-type") ?? "").toLowerCase();
        if (contentType.includes("text/html")) return null;
        const text = await response.text();
        if (!text || text.trimStart().startsWith("<")) return null;
        const raw = JSON.parse(text);
        return parseDeltaManifest(raw, {
          asset: assetName,
          version,
          buildId: expect?.buildId,
          size: expect?.size,
        });
      } catch {
        return null;
      }
    };

    /**
     * 主源优先 + 延迟对冲（v3.1）：旧实现把 11 个增量清单地址同时发出，
     * 已失效的加速镜像会一直占着连接，虽然首个成功会提前结束，但电视盒子上
     * 同时挂 11 个 TLS 连接本身就会拖慢首包。现在 Pages 先发，600ms 未回
     * 再放 Release 直链与前两个镜像，1500ms 后才放其余镜像。
     */
    const manifest = await new Promise<DeltaManifest | null>((resolve) => {
      let settled = false;
      const timers: Array<ReturnType<typeof setTimeout>> = [];
      const finish = (value: DeltaManifest | null) => {
        if (settled) return;
        settled = true;
        for (const t of timers) clearTimeout(t);
        controller.abort();
        resolve(value);
      };
      timers.push(setTimeout(() => finish(null), 5000));
      const launch = (url: string) => {
        if (settled) return;
        attempt(url).then((found) => {
          if (found) finish(found);
        });
      };
      launch(urls[0]);
      timers.push(
        setTimeout(() => {
          if (!settled) urls.slice(1, 4).forEach(launch);
        }, 600)
      );
      timers.push(
        setTimeout(() => {
          if (!settled) urls.slice(4).forEach(launch);
        }, 1500)
      );
    });

    if (manifest) {
      this.deltaManifestCache = { key: cacheKey, manifest, at: Date.now() };
      logger.info(
        `[Update] 已获取增量清单 ${assetName}: ${manifest.chunkCount ?? manifest.chunks.length} 块 / ${manifest.size} 字节`
      );
    } else {
      logger.warn(`[Update] 未获取到增量清单 ${assetName}，将使用整包更新`);
    }
    return manifest;
  }

  /** 统一带超时的 JSON 请求，支持外部取消（首个源成功后终止其余请求） */
  private async fetchJson<T>(
    url: string,
    timeoutMs: number,
    headers: Record<string, string> = {},
    externalSignal?: AbortSignal,
  ): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const onAbort = () => controller.abort();
    try {
      externalSignal?.addEventListener?.("abort", onAbort, { once: true } as any);
    } catch {
      // 个别运行时的 AbortSignal 不支持 addEventListener，忽略即可（仍有超时保护）
    }
    try {
      const response = await fetch(url, {
        signal: controller.signal,
        headers: {
          Accept: "application/vnd.github+json",
          "User-Agent": "ZTV-App",
          "Cache-Control": "no-cache",
          ...headers,
        },
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);

      /**
       * 内容校验：国内加速代理在限流或需人机校验时，
       * 常常返回 **200 + HTML 拦截页**，而不是 4xx。旧实现直接 `response.json()`
       * 抛 SyntaxError，错误信息对用户毫无意义，且会掩盖「这个源该换掉」的事实。
       * 这里先按 Content-Type 与体积粗筛，给出可归类的错误，让上层能换源重试。
       */
      const contentType = String(response.headers?.get?.("content-type") ?? "").toLowerCase();
      if (contentType.includes("text/html")) {
        throw new Error("镜像返回 HTML 而非 JSON（invalid content）");
      }
      const text = await response.text();
      if (!text || text.trim().length === 0) {
        throw new Error("响应为空");
      }
      // 防御：有些代理会返回 `<!DOCTYPE ...` 但 content-type 仍是 application/octet-stream
      const head = text.slice(0, 64).trimStart().toLowerCase();
      if (head.startsWith("<!doctype") || head.startsWith("<html")) {
        throw new Error("镜像返回 HTML 而非 JSON（invalid content）");
      }
      try {
        return JSON.parse(text) as T;
      } catch {
        throw new Error("响应不是合法 JSON（可能是镜像错误页）");
      }
    } finally {
      clearTimeout(timer);
      try {
        externalSignal?.removeEventListener?.("abort", onAbort);
      } catch {
        // ignore
      }
    }
  }

  /** 根据设备形态决定下载哪个 Release 资源（规则保持不变） */
  detectTarget(): UpdateTarget {
    const os = String((Platform as any)?.OS ?? "").toLowerCase();

    // 鸿蒙原生 App（带 ArkTS 桥）优先：它不应该去下 harmony-web.zip，
    // 那是纯 Web 包的产物，装不进原生工程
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

  /** 从 Release 资源列表里挑出与当前平台匹配的包 */
  private pickAsset(assets: GithubReleaseAsset[], target: UpdateTarget, version: string) {
    const expected = UPDATE_CONFIG.getAssetName(target, version);
    if (!expected) return undefined;
    return assets.find(
      (asset) =>
        asset.state === "uploaded" &&
        (asset.name === expected || asset.name.endsWith(expected.replace(`ZTV-v${version}-`, ""))),
    );
  }

  private fromRelease(release: GithubRelease, target: UpdateTarget, buildId = "", builtAt = ""): VersionInfo {
    const version = this.normalizeVersion(release.tag_name);
    if (!version) throw new Error(`无法识别版本号 ${release.tag_name}`);
    const asset = this.pickAsset(release.assets ?? [], target, version);
    const inAppInstall = !!asset && IN_APP_INSTALL_TARGETS.includes(target);
    return {
      version,
      downloadUrl: asset?.browser_download_url ?? UPDATE_CONFIG.getDownloadUrl(version, target),
      releasePageUrl: UPDATE_CONFIG.getReleasePageUrl(version),
      assetName: asset?.name ?? UPDATE_CONFIG.getAssetName(target, version),
      releaseNotes: release.body ?? "",
      target,
      inAppInstall,
      source: "github-api",
      buildId,
      builtAt,
      assetSize: Number(asset?.size ?? 0) || 0,
      origin: "github-api",
    };
  }

  private fromPackage(
    pkg: { version?: string },
    target: UpdateTarget,
    buildId = "",
    builtAt = "",
    origin = "",
  ): VersionInfo {
    const version = this.normalizeVersion(pkg.version ?? "");
    if (!version) throw new Error("package.json 中没有有效版本号");
    return {
      version,
      downloadUrl: UPDATE_CONFIG.getDownloadUrl(version, target),
      releasePageUrl: UPDATE_CONFIG.getReleasePageUrl(version),
      assetName: UPDATE_CONFIG.getAssetName(target, version),
      releaseNotes: "",
      target,
      inAppInstall: IN_APP_INSTALL_TARGETS.includes(target),
      source: "package-json",
      buildId,
      builtAt,
      assetSize: 0,
      origin,
    };
  }

  /**
   * 检查最新版本：Releases API 与全部镜像**并发竞速**，谁先成功用谁。
   * API 信息更完整（含真实资源名 / 更新说明），因此给一个 1.2s 的优先窗口；
   * 窗口内没返回就立即采用最先成功的镜像结果，不再串行等待超时。
   */
  async checkVersion(force = false): Promise<VersionInfo> {
    if (!force && this.cached && Date.now() - this.cached.at < UPDATE_CONFIG.CACHE_TTL_MS) {
      logger.debug("checkVersion served from cache");
      return this.cached.info;
    }
    if (this.inFlight) return this.inFlight;

    this.inFlight = this.checkWithRetry()
      .then((info) => {
        this.cached = { info, at: Date.now() };
        return info;
      })
      .finally(() => {
        this.inFlight = null;
      });
    return this.inFlight;
  }

  /**
   * 带退避重试的版本检查（v2.8.1 更新引擎 v3）。
   *
   * 第一优先：统一清单 `update-manifest.json` —— 一次请求同时拿到版本号、
   * 构建指纹、安装包体积 / SHA-256 / 增量清单；共 2 轮，间隔 700ms。
   * 清单不可用（尚未发布 / 全部端点被阻断）时回退旧版并发竞速链路，
   * 但只跑一轮，避免离线状态下把检查拖成十几秒。
   */
  private async checkWithRetry(): Promise<VersionInfo> {
    void loadDiagnostics();
    let lastError: unknown = null;

    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        const info = await this.checkViaManifest();
        if (info) {
          return { ...info, version: this.normalizeVersion(info.version) || currentVersion };
        }
        recordDiagnostic("manifest", `第 ${attempt}/2 轮未取到有效统一清单`, "warn");
      } catch (error) {
        lastError = error;
        logger.warn(`统一清单检查第 ${attempt}/2 轮失败`, error);
      }
      if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 700));
    }

    recordDiagnostic("check", "统一清单不可用，回退旧版版本检查链路", "warn");
    try {
      const raced = await this.raceVersionInfo();
      return { ...raced, version: this.normalizeVersion(raced.version) || currentVersion };
    } catch (error) {
      lastError = error;
    }
    const failure = this.lastCheckFailure ?? classifyUpdateFailure(lastError, "check");
    this.lastCheckFailure = failure;
    recordDiagnostic("check", `检查更新失败：${failure.text1}（${failure.raw.slice(0, 80)}）`, "error");
    throw new Error(failure.text1);
  }

  /**
   * 取远端构建清单（build-info.json）。
   *
   * 这是「版本号不变也能感知更新」的关键：清单里的 buildId 由源码/数据内容算出，
   * 任何改动都会让它变化。全部端点失败时返回 null，此时判定退回版本号比较，
   * 保证更新功能不会因单一清单缺失而整体失效。
   *
   * 构建信息候选来源改为 `getBuildInfoChannelUrls()`，把 Pages 站点置顶 ——
   * 实测 jsDelivr 的 `@main` 有 CDN 缓存滞后，会读到上一版指纹从而漏掉更新。
   */
  private async fetchRemoteBuildInfo(timeoutMs: number): Promise<RemoteBuildInfo | null> {
    const channelUrls = await getBuildInfoChannelUrls().catch(() => [] as string[]);
    // 去重：通道候选与静态候选会生成不同的时间戳，同一端点不能请求两次
    const urls = dedupeUrlsByBase([...channelUrls, ...UPDATE_CONFIG.getBuildInfoUrls()]);
    if (urls.length === 0) return null;
    /**
     * v2.8.1：不再「谁先返回用谁」，也不等全部端点都超时。
     *
     * 构建指纹决定「版本号不变时是否提示更新」，读到滞后的副本
     * （jsDelivr 的 @main 缓存）就会漏掉更新。这里：
     *  - Pages 的 build-info.json 一旦返回有效 buildId，立即采用（无缓存滞后）；
     *  - 其余镜像只作为兜底：Pages 在 1.8s 内未返回时，用已拿到的任意有效结果；
     *  - 全部端点都失败时返回 null，判定退回版本号比较。
     * 相比旧实现 Promise.all 等所有镜像（含死源）到超时，检查速度明显更快。
     */
    const pagesUrl = urls.find((url) => url.includes("github.io"));
    return new Promise((resolve) => {
      let settled = false;
      let pending = urls.length;
      let fallback: RemoteBuildInfo | null = null;
      const finish = (info: RemoteBuildInfo | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(info);
      };
      const timer = setTimeout(() => finish(fallback), Math.min(timeoutMs, 1800));
      urls.forEach((url) => {
        swallowRejection(
          this.fetchJson<RemoteBuildInfo>(url, timeoutMs, { Accept: "application/json" }),
        )
          .then((info) => {
            const valid = !!info && !!String(info.buildId ?? "").trim();
            if (!valid) return;
            if (url === pagesUrl) {
              finish(info);
              return;
            }
            if (!fallback) fallback = info;
          })
          .catch(() => null)
          .finally(() => {
            pending -= 1;
            if (pending === 0) finish(fallback);
          });
      });
    });
  }

  private async raceVersionInfo(): Promise<VersionInfo> {
    const target = this.detectTarget();
    const controller = new AbortController();
    const timeout = UPDATE_CONFIG.CHECK_TIMEOUT_MS;

    // 构建清单与版本清单并行，避免拖慢检查速度
    const buildInfoPromise = swallowRejection(this.fetchRemoteBuildInfo(timeout));

    const domesticOnly = await getDomesticUpdateEnabled().catch(() => false);
    const apiPromise = swallowRejection(
      domesticOnly
        ? Promise.reject(new Error("国内更新模式已跳过 GitHub API 探测"))
        : this.fetchJson<GithubRelease>(
            UPDATE_CONFIG.GITHUB_API_URL,
            timeout,
            {},
            controller.signal,
          ).then(async (release) => {
            const build = await buildInfoPromise.catch(() => null);
            return this.fromRelease(release, target, build?.buildId ?? "", build?.builtAt ?? "");
          }),
    );

    // 按用户所在网络优选国内 / 海外通道，再与原有镜像合并去重；
    // 全部并发竞速，任一地区端点可用即可完成版本检查。
    const channelUrls = await getVersionChannelUrls().catch(() => [] as string[]);
    const mirrorUrls = dedupeUrlsByBase([
      ...channelUrls,
      ...UPDATE_CONFIG.getVersionMirrorUrls(),
    ]);
    const mirrorPromises = mirrorUrls.map((url) =>
      swallowRejection(
        this.fetchJson<{ version?: string }>(url, timeout, { Accept: "application/json" }, controller.signal).then(
          async (pkg) => {
            const build = await buildInfoPromise.catch(() => null);
            return this.fromPackage(pkg, target, build?.buildId ?? "", build?.builtAt ?? "", url);
          },
        ),
      ),
    );

    try {
      /**
       * 关键修复：不再「谁先返回用谁」，而是**取版本最高的结果**。
       *
       * 原实现给 GitHub API 一个 1.2s 优先窗口，窗口内返回就直接采用。
       * 但实测暴露出一个致命场景：源码推到 main 后，Release 工作流要几分钟
       * 才产出新 tag，这段时间内
       *   - api.github.com/releases/latest → 可能仍是**上一个** tag（CDN 缓存滞后）
       *   - Pages 的 version.json        → 已是**新**版本（Pages 部署后即返回最新构建信息）
       * API 只是「回得快」，却被当成权威，结果客户端坚定地告诉用户「已是最新」。
       * 这就是「更新无法连接更新数据」的第二种表现：连得上，但数据是旧的。
       *
       * 现在把所有能返回的源都收齐（各自已带 4.5s 超时，最坏也只等 4.5s，
       * 相比旧实现串行 26s+ 仍是数量级改善），再按版本号取最大：
       *   - 版本更高者胜出，无论它来自 API 还是镜像；
       *   - 版本相同时优先 GitHub API，因为它的 assetName / assetSize / 更新说明更准确。
       */
      const best = await this.pickBest([apiPromise, ...mirrorPromises]);
      logger.debug(`checkVersion via ${best.source} -> ${best.version}`);
      void this.persistSnapshot(best);
      return best;
    } catch (error) {
      logger.error("checkVersion failed", error);
      // 归类后再抛：界面拿到的是「用户能照做」的提示，而不是一堆 URL 报错
      const failure = classifyUpdateFailure(error, "check");
      this.lastCheckFailure = failure;
      throw new Error(failure.text1);
    } finally {
      // 终止仍在等待的请求，避免后台继续占用连接
      try {
        controller.abort();
      } catch {
        // ignore
      }
    }
  }

  /**
   * 从多个候选里选出「版本最高且信息最可信」的结果。
   *
   * v2.8.1 的改动：
   *  - 全部源并发，**GitHub API 明确给出更高版本时立即返回**（它的 assetName /
   *    assetSize / 更新说明最准确，早退不会影响下载正确性）；
   *  - 其余情况等所有源到齐再比，避免「先返回的镜像版本旧」导致误判已是最新；
   *  - 同版本时优先 GitHub API，其次保留先到的（页面信息更完整）。
   */
  private pickBest(candidates: Promise<VersionInfo>[]): Promise<VersionInfo> {
    return new Promise((resolve, reject) => {
      if (candidates.length === 0) {
        reject(new Error("没有可用的版本检查源"));
        return;
      }
      let best: VersionInfo | null = null;
      let remaining = candidates.length;
      let finished = false;
      let graceTimer: ReturnType<typeof setTimeout> | null = null;
      const current = this.getCurrentVersion();

      const finish = () => {
        if (finished) return;
        finished = true;
        if (graceTimer) clearTimeout(graceTimer);
        if (best) resolve(best);
        else reject(new Error("所有版本源均不可用"));
      };

      const isPagesVersion = (info: VersionInfo) =>
        !!info.origin && info.origin.includes("github.io") && info.origin.includes("version.json");

      candidates.forEach((promise) => {
        promise
          .then((info) => {
            remaining -= 1;
            const cmp = best ? this.compareVersions(info.version, best.version) : 1;
            const better =
              !best ||
              cmp > 0 ||
              (cmp === 0 && best.source !== "github-api" && info.source === "github-api");
            if (better) best = info;

            // 权威的自有 Pages version.json 到达即可定论（无 CDN 缓存滞后），
            // 不必再等那些已失效的镜像拖到超时 —— 这是检查更新慢的主要来源。
            if (isPagesVersion(info)) {
              finish();
              return;
            }
            // GitHub API 给出更高版本：信息最全，直接采用
            if (
              !finished &&
              best &&
              best.source === "github-api" &&
              this.compareVersions(best.version, current) > 0
            ) {
              finish();
              return;
            }
            // GitHub API 版本不低于本机、但 Pages 还没回来：最多再等 800ms，
            // 避免被失效镜像拖满整个超时窗口（Pages 若先回会在上面直接结束）。
            if (
              !finished &&
              !graceTimer &&
              best &&
              best.source === "github-api" &&
              this.compareVersions(best.version, current) >= 0
            ) {
              graceTimer = setTimeout(() => finish(), 800);
            }
            if (remaining === 0) finish();
          })
          .catch(() => {
            remaining -= 1;
            if (remaining === 0) finish();
          });
      });
    });
  }

  /** 把最近一次成功检查写入本地，供离线时展示 */
  private async persistSnapshot(info: VersionInfo): Promise<void> {
    try {
      await AsyncStorage.setItem(LAST_INFO_KEY, JSON.stringify({ ...info, checkedAt: Date.now() }));
    } catch {
      /* 存储失败不影响检查结果 */
    }
  }

  /**
   * 读取上次成功检查的快照。
   * 用于「本次检查失败」时仍能告诉用户「上次检查到 vX.Y.Z」，
   * 而不是只给一句「检查失败」。
   */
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

  /** 兼容带 v 前缀或 release- 前缀的 tag 写法 */
  private normalizeVersion(raw: string): string {
    // 统一归一为核心三段版本号：自动发版标签形如 v2.8.1-N，不能显示成 2.8.1-N，
    // 否则既破坏「版本号恒为 2.8.1」，又会被 compareVersions 误判为预发布版而漏更新。
    return normalizeAppVersion(raw);
  }

  /** 清理旧的下载包，避免长期占用存储空间 */
  private async cleanOldDownloads(): Promise<void> {
    try {
      const dirUri = FileSystem.documentDirectory;
      if (!dirUri) return;
      const listing = await FileSystem.readDirectoryAsync(dirUri);
      // 增量更新的基包与回滚包是下次更新 / 回滚的「本地缓存」，清理旧包时必须保留
      const bases = await this.readDeltaBases();
      const rollback = await this.loadRollback();
      const protectedPaths = new Set(
        [...Object.values(bases).map((base) => String(base?.path ?? "")), rollback?.path ?? ""].filter(Boolean),
      );
      const downloads = listing
        .filter((name) => /^ZTV-v\d+/.test(name) && /\.(apk|zip|ipa|dmg|exe|deb)$/i.test(name))
        .map((name) => ({ name, uri: `${dirUri}${name}` }));
      if (downloads.length <= 3) return;
      const sorted = downloads.sort((a, b) => {
        const numA = parseInt((a.name.match(/ZTV-v(\d+)/) ?? [])[1] ?? "0", 10);
        const numB = parseInt((b.name.match(/ZTV-v(\d+)/) ?? [])[1] ?? "0", 10);
        return numB - numA;
      });
      for (const item of sorted) {
        // 只删除超出保留数量的旧包；当前基包不在删除范围内
        if (sorted.indexOf(item) < 3) continue;
        if (protectedPaths.has(item.uri)) continue;
        try {
          await FileSystem.deleteAsync(item.uri, { idempotent: true });
          logger.debug(`Deleted old download: ${item.name}`);
        } catch (e) {
          logger.warn(`Failed to delete ${item.name}`, e);
        }
      }
    } catch (e) {
      logger.warn("cleanOldDownloads error", e);
    }
  }

  /** 校验本地已有文件的 SHA-256；平台没有哈希能力时返回 true（不阻塞） */
  private async fileMatchesSha256(fileUri: string, sha256: string): Promise<boolean> {
    const expected = String(sha256 ?? "").trim().toLowerCase();
    if (!expected) return true;
    try {
      const mod = require("react-native-blob-util");
      const blob = mod?.default ?? mod;
      if (!blob?.fs || typeof blob.fs.hash !== "function") return true;
      const path = fileUri.startsWith("file://") ? fileUri.slice("file://".length) : fileUri;
      const actual = String(await blob.fs.hash(path, "sha256")).trim().toLowerCase();
      return actual === expected;
    } catch {
      return false;
    }
  }

  /**
   * 通用下载：多源并发聚合 + Range 分块续传 + SHA-256 校验 + 原子落盘。
   *
   * v3 改动：
   *  - 候选源新增「Pages 托管安装包」（`/ZTV/downloads/...`），与 Release
   *    直链、国内镜像一起交给下载引擎按实测吞吐调度；
   *  - 注入清单里的 SHA-256，下载完成后强制校验；复用的本地旧包也先校验；
   *  - 校验失败时清理残留并换一组源重试一次，仍失败则把旧基包保留为回滚包；
   *  - 成功时把上一版安装包登记为回滚候选（不立即删除），安装失败可回退。
   */
  async downloadRelease(
    url: string,
    fileName: string,
    onProgress?: (percent: number, detail?: DownloadProgressDetail) => void,
    candidates?: string[],
    deltaContext?: DeltaDownloadContext,
  ): Promise<string> {
    const baseUrls = (candidates?.length ? candidates : [url]).filter(Boolean);
    this.lastDeltaStats = null;
    // 立即把「正在准备线路与校验信息」反馈给界面，避免请求官方 API / 增量清单期间界面像卡住
    onProgress?.(0, {
      percent: 0,
      receivedBytes: 0,
      totalBytes: this.expectedAssetBytes || 0,
      sourceHost: "",
      speedBps: 0,
      etaSeconds: 0,
      stage: "preparing",
      statusText: "正在核对官方安装包信息、增量清单与可用下载线路…",
    });
    // 「国内更新」开关（参考 v2rayN）：开启后跳过 GitHub 直连与 api.github.com 探测，
    // 全部优先自有 Pages 与国内可达镜像，避免在国内网络下白等超时
    const domesticOnly = await getDomesticUpdateEnabled().catch(() => false);

    /**
     * 鸿蒙 App 分支：Web 容器里没有 expo-file-system 与原生 blob 实现，
     * 改由 ArkTS 原生桥用系统 Kit 下载，失败再退回原有路径。
     */
    if (HarmonyBridge.isAvailable()) {
      const safeName = fileName.replace(/[^a-zA-Z0-9._-]/g, "_");
      for (const candidateUrl of baseUrls) {
        try {
          logger.info(`[Update] 鸿蒙原生下载 ${candidateUrl.slice(0, 60)}`);
          const localPath = await HarmonyBridge.download(candidateUrl, safeName, (received, total) => {
            if (total > 0) onProgress?.(Math.floor((received / total) * 100));
          });
          onProgress?.(100);
          return localPath;
        } catch (error) {
          logger.warn(`[Update] 鸿蒙原生下载失败，换下一源`, error);
        }
      }
      logger.warn("[Update] 鸿蒙原生下载全部失败，回退通用下载路径");
    }

    const dirUri = FileSystem.documentDirectory;
    if (!dirUri) throw new Error("当前平台不支持应用内下载，请在浏览器中下载");

    await this.cleanOldDownloads();
    const safeName = fileName.replace(/[^a-zA-Z0-9._-]/g, "_");
    const fileUri = `${dirUri}${safeName}`;

    // 按当前网络通道重排：国内优先加速代理，海外优先 GitHub 直连
    const directUrl = baseUrls.find((item) => item.includes("/releases/download/")) ?? url;
    const regionUrls = await getReleaseAssetUrls(directUrl).catch(() => [] as string[]);
    // Pages 托管安装包（清单里有构建指纹时）：自有 CDN、支持 Range、无 302 跳转
    const pagesUrl =
      deltaContext?.assetName && deltaContext?.buildId
        ? UPDATE_CONFIG.getPagesAssetUrl(deltaContext.assetName, deltaContext.buildId)
        : "";
    // GitHub 官方 Asset API 下载通道（ck_tv 同款思路，已实测 206 与 1.2s 首字节）：
    // 作为高优先级官方候选插入自有 Pages 与首个国内加速镜像之后；同时用官方 digest
    // 补齐本地缺失的 SHA-256，若与清单 SHA-256 不一致则记录诊断并保持以清单为准（防串包）。
    let officialApiUrl = "";
    // 国内更新模式不探测 api.github.com（国内常被限流/超时），SHA-256 以自有 Pages 清单为准
    const officialAsset =
      !domesticOnly && directUrl.includes("/releases/download/")
        ? await getGithubOfficialAssetInfo(directUrl, 3500).catch(() => null)
        : null;
    if (officialAsset) {
      officialApiUrl = officialAsset.apiUrl;
      if (!this.expectedAssetSha256 && officialAsset.sha256) {
        this.expectedAssetSha256 = officialAsset.sha256;
        recordDiagnostic("verify", `已从 GitHub 官方接口补齐安装包 SHA-256（${officialAsset.sha256.slice(0, 12)}…）`);
      } else if (
        this.expectedAssetSha256 &&
        officialAsset.sha256 &&
        this.expectedAssetSha256 !== officialAsset.sha256
      ) {
        recordDiagnostic(
          "verify",
          "官方接口 digest 与更新清单 SHA-256 暂不一致（可能处于发版同步窗口），以清单校验值为准",
          "warn",
        );
      }
      if (officialAsset.size > 0 && !this.expectedAssetBytes) {
        this.expectedAssetBytes = officialAsset.size;
      }
    }
    // 国内通道优先把前 4 个国内加速镜像、官方 Asset API 与自有 Pages 放进第一梯队，
    // 8 路并发可同时对它们并行探测首块；随后用跨会话健康档案（实测吞吐）重排，
    // 让上一次实测快的源优先开下，避免每次都在慢源上重新交学费。
    const region = await getUpdateRegion().catch(() => "auto" as UpdateRegion);
    const domesticFirst = domesticOnly || region !== "overseas";
    const domesticOrder = Array.from(
      new Set(
        [
          pagesUrl,
          ...regionUrls.filter((item) => item !== directUrl),
          ...baseUrls.filter((item) => item !== directUrl),
        ].filter(Boolean),
      ),
    );
    const rawOrdered = domesticOnly
      ? domesticOrder
      : Array.from(
          new Set(
            (domesticFirst
              ? [
                  ...regionUrls.slice(0, 4),
                  officialApiUrl,
                  pagesUrl,
                  ...regionUrls.slice(4),
                  ...baseUrls,
                ]
              : [pagesUrl, officialApiUrl, ...regionUrls, ...baseUrls]
            ).filter(Boolean),
          ),
        );
    const urls = rankUrlsByHealth(rawOrdered, getSourceHealthSnapshot());

    recordDiagnostic(
      "download",
      `准备下载 ${safeName}：${urls.length} 个候选源，期望 ${this.expectedAssetBytes || "未知"} 字节${this.expectedAssetSha256 ? "，启用 SHA-256 校验" : ""}`
    );

    // 已完整下载过的安装包直接复用（避免重复消耗流量），但有 SHA-256 时必须先验哈希
    const existingBytes = await findExistingAsset(fileUri, undefined, this.expectedAssetBytes);
    if (existingBytes > 0) {
      if (await this.fileMatchesSha256(fileUri, this.expectedAssetSha256)) {
        recordDiagnostic("download", `复用已下载且校验通过的安装包（${existingBytes} 字节）`);
        onProgress?.(100);
        return fileUri;
      }
      logger.warn("[Update] 本地已有安装包 SHA-256 不匹配，删除后重新下载");
      recordDiagnostic("verify", "本地已有安装包 SHA-256 不匹配，已删除并重新下载", "warn");
      await cleanupPartial(fileUri);
    }

    this.lastDownloadFailures = [];
    // 新一轮下载：清掉上一轮的取消标记，否则点「重试下载」会立刻又退出
    this.resetDownloadSignal();

    const previousBase = deltaContext ? await this.loadDeltaBase(deltaContext.assetName) : null;
    const rememberRollback = async (): Promise<void> => {
      if (!previousBase || previousBase.path === fileUri) return;
      try {
        const info = await FileSystem.getInfoAsync(previousBase.path);
        if (!info.exists) return;
        await this.saveRollback({
          assetName: deltaContext?.assetName ?? "",
          path: previousBase.path,
          sha256: previousBase.manifest.sha256 ?? "",
          savedAt: Date.now(),
        });
      } catch {
        // 回滚记录失败不影响本次更新
      }
    };

    /**
     * 增量更新：取新构建的分块清单；有本地基包时执行分块级差异下载；
     * 失败（含哈希校验失败）自动退回整包下载，成功后把新包记为下次基包。
     */
    let pendingBase: { assetName: string; manifest: DeltaManifest } | null = null;
    let fellBackFromDelta = false;
    if (deltaContext && /\.apk$/i.test(deltaContext.assetName)) {
      try {
        const manifest = await this.fetchDeltaManifest(deltaContext.version, deltaContext.assetName, {
          buildId: deltaContext.buildId,
          size: this.expectedAssetBytes,
        });
        if (manifest) {
          onProgress?.(0, {
            percent: 0,
            receivedBytes: 0,
            totalBytes: manifest.size || this.expectedAssetBytes || 0,
            sourceHost: "",
            speedBps: 0,
            etaSeconds: 0,
            stage: "preparing",
            statusText: "已获取增量清单，正在计算可复用的本地分块…",
          });
          const storedBase = await this.loadDeltaBase(deltaContext.assetName);
          if (storedBase && storedBase.manifest && storedBase.manifest.asset === manifest.asset) {
            try {
              logger.info(
                `[Update] 开始增量更新 ${deltaContext.assetName}（目标 ${manifest.chunks.length} 块 / ${manifest.size} 字节）`
              );
              recordDiagnostic(
                "download",
                `增量更新：${manifest.chunks.length} 块 / ${manifest.size} 字节，基包 ${storedBase.manifest.size} 字节`
              );
              const deltaResult = await downloadDeltaAsset({
                urls,
                targetUri: fileUri,
                manifest,
                base: { uri: storedBase.path, manifest: storedBase.manifest },
                onProgress: (detail) => onProgress?.(detail.percent, detail),
                signal: this.downloadSignal,
              });
              this.lastDeltaStats = deltaResult.delta ?? null;
              await rememberRollback();
              await this.saveDeltaBase(deltaContext.assetName, { path: fileUri, manifest });
              onProgress?.(100);
              return deltaResult.uri;
            } catch (deltaError) {
              const text = String(deltaError instanceof Error ? deltaError.message : deltaError);
              if (/已取消/.test(text)) throw deltaError;
              logger.warn(`[Update] 增量更新失败，退回整包下载：${text}`);
              recordDiagnostic("download", `增量更新失败，退回整包下载：${text.slice(0, 100)}`, "warn");
              this.lastDeltaStats = null;
              fellBackFromDelta = true;
              // 校验失败说明增量分块不可信，清掉残留避免整包下载后又污染下次增量
              if ((deltaError as any)?.verifyFailed) await cleanupPartial(fileUri);
              this.resetDownloadSignal();
            }
          } else if (storedBase && storedBase.manifest && storedBase.manifest.asset !== manifest.asset) {
            // 基包不对应本次资产：同样直接走整包
            fellBackFromDelta = true;
          }
          if (fellBackFromDelta) {
            // 增量 → 整包是「从头重来」：显式通知界面把进度归零，不再用单调锁死的旧百分比
            onProgress?.(0, {
              percent: 0,
              receivedBytes: 0,
              totalBytes: this.expectedAssetBytes || manifest.size || 0,
              sourceHost: "",
              speedBps: 0,
              etaSeconds: 0,
              stage: "retrying",
              restart: true,
              statusText: "增量更新未完成，已自动切换为整包下载，进度将重新计算…",
            });
          }
          pendingBase = { assetName: deltaContext.assetName, manifest };
        }
      } catch (error) {
        const text = String(error instanceof Error ? error.message : error);
        if (/已取消/.test(text)) throw error;
        logger.warn(`[Update] 准备增量更新失败，退回整包下载：${text}`);
      }
    }

    const expectedSha256 = this.expectedAssetSha256 || pendingBase?.manifest.sha256 || "";
    let attemptUrls = urls;
    let networkRetries = 0;
    let verifyRetried = false;
    /**
     * 可自动续传的失败类别（v2.8.1 第十七轮扩大）：
     * 旧实现只认 network-unreachable / stalled / http-status，但分块超时
     * （「下载超时（N 秒无响应）」）会被归类成 unknown、分块长度不符归为 incomplete，
     * 于是「下到 88% 时最后几块超时」直接判定不可重试并中止 —— 这是本次
     * 「88% 卡住并中断」的直接原因。除校验失败/存储/平台不支持/明确内容劫持外，
     * 其余一律允许自动续传（已下分块保留在磁盘上）。
     */
    const NON_RETRYABLE: ReadonlySet<string> = new Set([
      "checksum",
      "storage",
      "unsupported",
      "cancelled",
      "invalid-content",
    ]);
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        const result = await downloadAsset({
          urls: attemptUrls,
          targetUri: fileUri,
          expectedBytes: this.expectedAssetBytes,
          expectedSha256,
          onProgress: (detail) => {
            onProgress?.(detail.percent, detail);
          },
          signal: this.downloadSignal,
        });
        // 整包下好且体积与清单一致 → 记为基包，下次更新可走增量
        if (pendingBase && Math.abs(result.bytes - pendingBase.manifest.size) <= 1024) {
          await rememberRollback();
          await this.saveDeltaBase(pendingBase.assetName, { path: fileUri, manifest: pendingBase.manifest });
        }
        logger.info(
          `[Update] 下载完成 ${result.bytes} 字节，共 ${urls.length} 个候选源，实际用 ${result.usedUrl.slice(0, 60)}`
        );
        recordDiagnostic("download", `下载完成 ${result.bytes} 字节，来源 ${result.usedUrl.split("/")[2] ?? result.usedUrl.slice(0, 32)}`);
        return result.uri;
      } catch (error) {
        const rawMessage = String(error instanceof Error ? error.message : error);
        if (/已取消/.test(rawMessage)) throw error;
        // 哈希校验失败：清掉残留、换源重试（可能是某个镜像返回了坏数据）
        if ((error as any)?.verifyFailed && !verifyRetried) {
          verifyRetried = true;
          logger.warn("[Update] 安装包校验未通过，清理残留并换源重试一次");
          recordDiagnostic("verify", "安装包校验未通过，清理残留并换源重试一次", "warn");
          onProgress?.(0, {
            percent: 0,
            receivedBytes: 0,
            totalBytes: this.expectedAssetBytes || 0,
            sourceHost: "",
            speedBps: 0,
            etaSeconds: 0,
            stage: "retrying",
            restart: true,
            statusText: "安装包校验未通过，正在清理残留并自动换源重新下载…",
          });
          await cleanupPartial(fileUri);
          this.resetDownloadSignal();
          attemptUrls = [...urls.slice(1), ...urls.slice(0, 1)];
          continue;
        }
        const failures = ((error as any)?.failures ?? []) as UpdateFailure[];
        const effective = failures.length ? failures : [classifyUpdateFailure(error, "download")];
        /**
         * 网络瞬断（三大运营商晚高峰丢包、DNS 抖动）时，分块仍在磁盘上。
         * 最多自动续传 2 轮（退避 1.2s / 2.5s），并按最新健康档案重排源顺序；
         * 已下分块保留，用户不必手动点重试。
         */
        const retryable = effective.every((f) => !NON_RETRYABLE.has(f.kind));
        if (retryable && networkRetries < 2) {
          networkRetries += 1;
          const delayMs = networkRetries === 1 ? 1200 : 2500;
          this.lastDownloadFailures = effective;
          // 关键修复：续传轮开始前清掉 timeout / transient 冷却，让上一轮超时的主源
          // 重新参与；否则 90 秒冷却会把它踢出候选，只剩慢/死镜像继续失败
          const cleared = resetTransientCooldowns();
          onProgress?.(0, {
            percent: 0,
            receivedBytes: 0,
            totalBytes: this.expectedAssetBytes || 0,
            sourceHost: "",
            speedBps: 0,
            etaSeconds: 0,
            stage: "retrying",
            statusText: `网络波动（${effective[0]?.text1 ?? "连接中断"}），${Math.round(delayMs / 100) / 10} 秒后自动续传（第 ${networkRetries}/2 次）…`,
          });
          recordDiagnostic(
            "retry",
            `网络中断（${effective[0]?.text1 ?? "连接中断"}），${delayMs / 1000} 秒后自动续传第 ${networkRetries}/2 轮，已下分块保留${cleared > 0 ? `，清理 ${cleared} 个瞬断冷却` : ""}`,
            "warn"
          );
          await new Promise((resolve) => setTimeout(resolve, delayMs));
          if (this.downloadSignal.aborted) throw new Error("已取消");
          this.resetDownloadSignal();
          attemptUrls = rankUrlsByHealth(urls, getSourceHealthSnapshot());
          continue;
        }
        this.lastDownloadFailures = effective;
        const summary = summarizeFailures(effective);
        logger.error(`[Update] 下载失败：${summary.text1} / ${summary.text2}`);
        recordDiagnostic("download", `下载失败：${summary.text1}（已尝试 ${urls.length} 个源：${summary.text2}）`, "error");
        Toast.show({
          type: "error",
          text1: summary.text1,
          text2: summary.text2,
          visibilityTime: 6000,
        });
        const wrapped = new Error(summary.text1) as Error & { failures?: UpdateFailure[] };
        wrapped.failures = effective;
        throw wrapped;
      }
    }
    throw new Error("下载失败");
  }

  /** 兼容旧调用方 */
  async downloadApk(
    url: string,
    onProgress?: (percent: number) => void,
  ): Promise<string> {
    return this.downloadRelease(url, `ZTV-v${Date.now()}.apk`, onProgress);
  }

  /** 安装 APK（仅 Android / 兼容 Android 的鸿蒙系统） */
  async installApk(fileUri: string, expectedSha256?: string): Promise<void> {
    /**
     * 鸿蒙 App 分支：鸿蒙 NEXT 禁止应用静默安装，平台只允许「交给系统打开」。
     */
    if (HarmonyBridge.isAvailable()) {
      const opened = await HarmonyBridge.openFile(fileUri, ANDROID_MIME_TYPE);
      if (opened) {
        Toast.show({
          type: "info",
          text1: "已交给系统安装",
          text2: "请在系统弹出的界面中完成安装",
          visibilityTime: 6000,
        });
        return;
      }
      Toast.show({
        type: "error",
        text1: "无法自动安装",
        text2: "已在系统下载目录保存安装包，请用文件管理器打开手动安装",
        visibilityTime: 8000,
      });
      return;
    }

    const exists = await FileSystem.getInfoAsync(fileUri);
    if (!exists.exists) throw new Error(`安装文件不存在：${fileUri}`);

    // 安装前二次校验：防止文件在下载后被截断 / 篡改（清单提供 SHA-256 时强制校验）
    const sha = String(expectedSha256 ?? this.expectedAssetSha256 ?? "").trim().toLowerCase();
    const size = Number((exists as any)?.size ?? 0);
    if (size < 64 * 1024) {
      throw new Error("安装包校验未通过（文件体积过小）");
    }
    if (sha) {
      const matched = await this.fileMatchesSha256(fileUri, sha);
      if (!matched) {
        recordDiagnostic("verify", "安装前校验失败：SHA-256 不匹配，已阻止安装", "error");
        throw new Error("安装包校验未通过（SHA-256 不匹配），请重新下载");
      }
    }

    if (Platform.OS !== "android") {
      throw new Error("当前系统不支持直接安装 APK，请使用浏览器下载");
    }

    recordDiagnostic("install", `调起系统安装：${fileUri.split("/").pop() ?? fileUri}${sha ? "（已校验 SHA-256）" : ""}`);
    const contentUri = await FileSystem.getContentUriAsync(fileUri);
    try {
      await IntentLauncher.startActivityAsync("android.intent.action.VIEW", {
        data: contentUri,
        type: ANDROID_MIME_TYPE,
        flags: 1 | 0x00000010,
      });
    } catch (error: any) {
      const message = String(error?.message ?? "");
      if (message.includes("Activity not found")) {
        Toast.show({
          type: "error",
          text1: "安装失败",
          text2: "系统没有找到可以打开 APK 的应用",
        });
      } else if (message.includes("permission")) {
        Toast.show({
          type: "error",
          text1: "安装失败",
          text2: "请在设置中允许安装未知来源应用",
        });
      }
      recordDiagnostic("install", `系统安装调用失败：${message.slice(0, 100)}`, "error");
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

  /**
   * 版本比对，兼容 v 前缀与预发布后缀等写法。
   *
   * v2.8.1：预发布版本低于同号正式版（2.8.1-beta < 2.8.1），
   * 避免灰度包被当成正式版而「永远有更新」。
   */
  compareVersions(v1: string, v2: string): number {
    const split = (value: string) => {
      const cleaned = String(value ?? "").replace(/^v/i, "");
      const [core, pre] = cleaned.split(/[-+]/, 2);
      return { parts: core.split(".").map((part) => parseInt(part, 10) || 0), pre: pre ?? "" };
    };
    const a = split(v1);
    const b = split(v2);
    for (let i = 0; i < Math.max(a.parts.length, b.parts.length); i++) {
      const n1 = a.parts[i] ?? 0;
      const n2 = b.parts[i] ?? 0;
      if (n1 > n2) return 1;
      if (n1 < n2) return -1;
    }
    if (a.pre === b.pre) return 0;
    if (!a.pre) return 1; // 正式版 > 预发布
    if (!b.pre) return -1;
    return a.pre > b.pre ? 1 : -1;
  }

  getCurrentVersion(): string {
    return currentVersion;
  }

  /** 当前安装包的构建指纹（旧包可能为空） */
  getCurrentBuildId(): string {
    return getLocalBuildId();
  }

  /**
   * 判断是否有可用更新。
   *
   * 判定顺序：
   *  1) 远端版本号更高 → 有更新（常规发版）；
   *  2) 远端版本号更低 → 无更新（远端是旧包，不提示降级）；
   *  3) 版本号相同：
   *     a. 远端有指纹、本机没有 → 有更新。本机是**不带构建指纹的老包**，
   *        无法自证与远端新构建一致；若仍按「缺指纹就不提示」处理，
   *        这批用户永远收不到「版本号不变但内容变了」的更新 —— 本次修复点。
   *     b. 两侧都有指纹且不同 → 有更新（版本号未变但源码/数据已改）；
   *     c. 远端无指纹 → 无更新（退回版本号比较，避免误报）。
   *
   * 去重由 store 的 notifiedBuildId 负责：同一构建只自动弹一次，
   * 所以这里判定「老包有更新」不会造成每次启动都骚扰用户。
   */
  isUpdateAvailable(remoteVersion: string, remoteBuildId = ""): boolean {
    if (!remoteVersion) return false;
    const cmp = this.compareVersions(remoteVersion, currentVersion);
    if (cmp > 0) return true;
    if (cmp < 0) return false;

    const localBuildId = String(getLocalBuildId() ?? "").trim();
    const remote = String(remoteBuildId ?? "").trim();
    if (!remote) return false;
    if (!localBuildId) return true;
    return localBuildId !== remote;
  }

  /**
   * 生成**按构建指纹区分**的本地安装包文件名。
   *
   * 这是「装了新版本却还是旧界面」的根因修复：
   * Release 资产在同版本号下会被覆盖，资产名（`ZTV-v2.8.1-android-tv.apk`）
   * 和下载地址都不变。旧实现直接拿资产名当本地文件名，于是上一轮下载的
   * 旧 APK 仍在磁盘上且体积达标，下载器 `findExistingAsset` 判定「已下载完」
   * 直接复用 —— 用户点了更新，装的却是旧包，自然看不到任何改动。
   *
   * 把 buildId 编进文件名后，不同构建落到不同文件，旧包不再被误复用；
   * 分块目录也随文件名隔离，续传不会串到旧构建的分块上。
   * 无指纹时退回原资产名（兼容旧调用方与无法解析清单的场景）。
   */
  getLocalAssetName(assetName: string, buildId = ""): string {
    const safe = String(assetName || "").replace(/[^a-zA-Z0-9._-]/g, "_") || "ZTV-update.apk";
    const tag = String(buildId ?? "").trim().slice(0, 12);
    if (!tag) return safe;
    const dot = safe.lastIndexOf(".");
    // 中点之前没有内容（如 ".apk"）时按无扩展名处理，避免生成 -tag.apk 丢名字
    const stem = dot > 0 ? safe.slice(0, dot) : safe;
    const ext = dot > 0 ? safe.slice(dot) : "";
    return `${stem}-${tag}${ext}`;
  }

  // ── 模块级独立更新已整体移除 ─────────────────────────────────
  // 原先这里转发 moduleManager 的 checkModuleUpdates / updateModule /
  // rollback / getStates 四个方法。模块包机制删除后它们没有调用方，一并移除。

  getUpdateRegion(): Promise<UpdateRegion> {
    return getUpdateRegion();
  }

  setUpdateRegion(region: UpdateRegion): Promise<void> {
    return setUpdateRegion(region);
  }

  /** 「国内更新」开关（v2.8.1 第十七轮，参考 v2rayN） */
  getDomesticUpdateEnabled(): Promise<boolean> {
    return getDomesticUpdateEnabled();
  }

  setDomesticUpdateEnabled(enabled: boolean): Promise<void> {
    return setDomesticUpdateEnabled(enabled);
  }

  getTargetLabel(target: UpdateTarget): string {
    return TARGET_LABELS[target] ?? "当前设备";
  }
}

export default UpdateService.getInstance();
