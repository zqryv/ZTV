/**
 * 安装包下载引擎（v2.8.1 增量更新 + 弱网稳定性加固）。
 *
 * 为什么重写这一层
 * ----------------
 * 旧实现用 `expo-file-system` 的 `createDownloadResumable`：
 *  - 它的 `resumeData` 只有 iOS 提供，Android 恒为空 —— 也就是**Android 上从未
 *    真正续传过**，每次换源都从 0 开始；
 *  - 超时只能整体 abort，无法「保留已下载字节」；
 *  - 无法在下载前用 Range 探测源是否可用，只能靠失败后重试来发现死源。
 *
 * v2.7.0 引入 `react-native-blob-util` 的 Range 分块续传，但线上仍暴露两个
 * 导致「更新很慢 / 卡在 99% / 报 403、404」的根因，v2.8.1 一并修复：
 *
 *  1) **换源清空已下分块**：旧代码把镜像返回的 ETag / Last-Modified 当指纹，
 *     不同镜像（代理回源时间、是否透传 ETag 都不同）几乎必然不一致，于是
 *     好不容易下到 99% 的镜像一抖，换下一个源就把全部分块删掉、从 0 重下；
 *     而界面进度是单调的，用户看到的就是「永远卡在 99%」。现在只用**资产
 *     总长度**（外加调用方给的资产指纹）判断是否同一版本，换源不再清空分块。
 *  2) **分块失败整源放弃**：旧实现一块失败就判整源失败，再从头遍历下一个源，
 *     换源期间其它 worker 还要等当前请求超时（最长 60~240 秒）。现在改为
 *     **分块级换源**：某一块在源 A 失败立刻换源 B 只补这一块，已下好的块
 *     全部保留；403 / 404 / 忽略 Range / HTML 拦截 / 超时直接判源不可用，
 *     不再在同一死源上空等重试。
 *  3) **探测失败源串行重试**：旧代码对探测失败的源在主循环里逐个再试 8 秒，
 *     10 个失效镜像就是 80 秒「0% 干等」。现在探针结果直接带入主流程，
 *     失败原因立刻计入错误明细，不再串行等待。
 *
 * 增量更新（v2.8.1）
 * ------------------
 * 版本号长期固定为 2.8.1，每次发版只是构建指纹变化。新增 `downloadDeltaAsset`：
 * 依据 CI 发布的内容定义分块清单，把「上次下载的 APK」当基包，摘要相同的分块
 * 直接从本地 `slice` 复用，只对变化的分块按 Range 下载新安装包对应字节，
 * 拼装后校验总长度。失败时由上层退回整包下载，不影响可用性。
 *
 * 每块 512KB 是在「请求次数」和「单次失败损失」之间的折中：70MB 约 140 次请求，
 * 单次失败最多损失 512KB，而更大分块会让弱网下损失变大。
 *
 * Web / 测试环境（`react-native-blob-util` 为空实现）自动退回 `expo-file-system`，
 * 保证行为不退化。
 */
import * as FileSystem from "expo-file-system";
import Logger from "@/utils/Logger";
import { classifyUpdateFailure, UpdateFailure } from "@/utils/updateErrors";
import {
  DeltaManifest,
  planDeltaUpdate,
} from "@/services/updateDelta";

const logger = Logger.withTag("UpdateDownloader");

/**
 * 分块大小。写成可配置是为了让测试用小值，避免真的去下 1MB。
 *
 * 为什么从 1MB 降到 512KB：单块超时是「一个死连接最多卡多久」的上限。
 * 国内镜像常见 10~80KB/s，1MB 一块在 12KB/s 时要 85 秒，用户会先以为
 * 「卡住了」；512KB 把最坏等待砍半，代价只是请求数从 70 次变 140 次
 * ——相对 67MB 的传输量完全可忽略。
 */
export const CHUNK_SIZE = 512 * 1024;

/**
 * 单块的最短超时。真正生效的超时按「块大小 ÷ 最低可用速度」推算，
 * 见 `chunkTimeoutFor`。死连接靠这个上限兜住，慢速镜像则不会被误杀。
 */
export const CHUNK_TIMEOUT_MS = 60000;

/** 视为「仍可用」的最低速度：低于它说明这个源事实上已经不通 */
const ASSUMED_MIN_SPEED_BYTES_PER_SEC = 12 * 1024;

/** 同一块在同一个源上的重试次数（弱网下 TCP reset 极常见，就地重试最省事） */
const CHUNK_RETRIES = 2;

/**
 * 同一源并发下载的分块数。
 *
 * 国内加速镜像常按「单连接」限速，串行 512KB 一块一块下，即使镜像本身
 * 有几百 KB/s 的带宽，也容易被单连接限速拖成十几分钟。开 4 路并行后
 * 单源吞吐可提升数倍，同时每路仍是独立的 Range 请求，失败重试与续传
 * 逻辑不变。
 */
export const DOWNLOAD_CONCURRENCY = 4;

/**
 * 开下前并发探测候选源的最长等待。
 *
 * v2.8.1 从 3s 提到 6s：国内镜像首次 TLS 握手 + 回源 GitHub 常常超过 3s，
 * 3s 会把「慢但能用」的源误判为死源；由于全部候选是**并发**探测，最长
 * 总等待仍然是 6s，不会串行累加。
 */
const PROBE_TIMEOUT_MS = 6000;

/** 整包最大合法体积：超过它基本可以判定下的是错误内容 */
export const MAX_ASSET_BYTES = 2 * 1024 * 1024 * 1024;

/**
 * 按块大小推算单块超时。
 *
 * 旧实现用固定 45 秒：1MB 的块在 7KB/s 的镜像上需要 143 秒，于是**每一块都超时**、
 * 换源、再超时 —— 这就是「能检测到更新，但更新频繁中断」的真实原因。
 * 现在让超时与块大小、最低可用速度挂钩，慢源也能一块一块啃完。
 */
const chunkTimeoutFor = (chunkBytes: number): number => {
  const expected = (chunkBytes / ASSUMED_MIN_SPEED_BYTES_PER_SEC) * 1000;
  return Math.max(CHUNK_TIMEOUT_MS, Math.min(240000, Math.round(expected * 2)));
};

/** 极简延时，用于分块重试退避（测试里也能正常工作） */
const delay = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/** 整包最小合法体积：小于它一定是镜像错误页或 HTML 拦截页 */
export const MIN_ASSET_BYTES = 64 * 1024;

export interface DownloadProgressDetail {
  /** 0~100 */
  percent: number;
  receivedBytes: number;
  totalBytes: number;
  /** 当前正在使用的源（镜像域名 / 本地缓存），用于在界面上显示「正在用 X 下载」 */
  sourceHost: string;
}

export interface DownloadOptions {
  /** 候选下载地址，按优先级排列；失败自动换下一个 */
  urls: string[];
  /** 最终文件路径（不带 file:// 前缀也可以，内部会归一化） */
  targetUri: string;
  /** 进度回调 */
  onProgress?: (detail: DownloadProgressDetail) => void;
  /** 期望总字节数（从 Release 资产元数据拿；为 0 时靠 Content-Range 探测） */
  expectedBytes?: number;
  /** 中止信号 */
  signal?: { aborted: boolean };
  /**
   * 分块大小，默认 CHUNK_SIZE。
   * 暴露此参数是为了让测试能用小分块覆盖多块 / 续传路径，
   * 生产调用方不需要传。
   */
  chunkSize?: number;
}

export interface DeltaDownloadStats {
  totalBytes: number;
  reusedBytes: number;
  downloadedBytes: number;
  totalChunks: number;
  reusedChunks: number;
  /** 变更分块数（真正从网络下载的块数，不含本地复制失败的兜底） */
  downloadedChunks: number;
}

export interface DownloadResult {
  uri: string;
  bytes: number;
  /** 实际成功的源，便于记录「哪个镜像可用」 */
  usedUrl: string;
  /** 增量下载统计（仅增量路径返回） */
  delta?: DeltaDownloadStats;
}

export interface DeltaDownloadOptions {
  /** 新安装包的候选下载地址（用于下载变化的分块，支持 Range） */
  urls: string[];
  /** 最终文件路径 */
  targetUri: string;
  /** 新安装包的增量清单（已通过校验） */
  manifest: DeltaManifest;
  /** 本地基包：上一次下载的 APK 及其清单 */
  base?: { uri: string; manifest: DeltaManifest } | null;
  onProgress?: (detail: DownloadProgressDetail) => void;
  signal?: { aborted: boolean };
  concurrency?: number;
}

/** 判断 blob-util 在当前平台是否真正可用 */
async function getBlobUtil(): Promise<any | null> {
  try {
    // 延迟加载：Web 端该模块是空对象，不应该参与任何逻辑
    const mod = require("react-native-blob-util");
    const blob = mod?.default ?? mod;
    if (!blob || typeof blob.config !== "function") return null;
    return blob;
  } catch {
    return null;
  }
}

/** 去掉 file:// 前缀，blob-util 的原生文件 API 只接受裸路径 */
function toFsPath(uri: string): string {
  return uri.startsWith("file://") ? uri.slice("file://".length) : uri;
}

/** 归一化回 file:// 形式，供 expo-file-system / IntentLauncher 使用 */
function toFileUri(path: string): string {
  return path.startsWith("file://") ? path : `file://${path}`;
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    const m = url.match(/^[a-z]+:\/\/([^/]+)/i);
    return m ? m[1] : url.slice(0, 30);
  }
}

/** 从 Content-Range 形如 `bytes 0-1048575/70635117` 里取总长度 */
function parseTotalFromContentRange(value: string): number {
  const m = String(value ?? "").match(/\/(\d+)\s*$/);
  return m ? parseInt(m[1], 10) : 0;
}

/** 从 Content-Length 取值 */
function parseContentLength(headers: any): number {
  if (!headers) return 0;
  const raw = headers["content-length"] ?? headers["Content-Length"];
  const n = parseInt(String(raw ?? "0"), 10);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** 取响应头（大小写不敏感） */
function headerOf(headers: any, name: string): string {
  if (!headers) return "";
  const target = name.toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === target) return String(headers[key] ?? "");
  }
  return "";
}

/** 静默清理探测请求产生的临时文件，任何异常都不应影响主流程 */
function flushQuietly(res: any): void {
  try {
    res?.flush?.();
  } catch {
    // ignore
  }
}

/** 网络超时类错误：继续在同一源重试只会再等一个完整超时，直接换源 */
function isTimeoutError(error: unknown): boolean {
  const text = String((error as any)?.message ?? error ?? "").toLowerCase();
  return /timeout|timed out|etimedout|超时/.test(text);
}

/** 标记「这个源不可再用」的错误（403/404/忽略 Range/HTML 拦截/区间越界） */
function sourceFatalError(message: string): Error {
  const err = new Error(message);
  (err as any).sourceFatal = true;
  return err;
}

interface ProbeInfo {
  total: number;
  rangeSupported: boolean;
  headers: any;
}

interface RankedSource {
  url: string;
  index: number;
  ms: number;
  probe: ProbeInfo | null;
  probeError: string;
}

/**
 * 用 Range 请求探测前 1 字节，确认：
 *   1) 源确实可下载（不是 HTML 错误页、不是 403/404）；
 *   2) 拿到整包总长度；
 *   3) 是否支持 Range（支持才能续传 / 增量下载）。
 *
 * 探测只下 1 字节，代价极小，但能在真正开下前排除掉死源，
 * 避免用户对着 0% 干等才发现这个源根本不通。
 */
async function probeSource(
  blob: any,
  url: string,
  signal?: { aborted: boolean },
  timeoutMs = 12000
): Promise<ProbeInfo> {
  if (signal?.aborted) throw new Error("已取消");

  const res = await blob
    .config({
      timeout: timeoutMs,
    })
    .fetch("GET", url, { Range: "bytes=0-0" });

  const info: any = res.info();
  const status = Number(info?.status ?? 0);
  const headers = info?.headers ?? {};

  if (status === 416) {
    // 已经下完了（Range 超出范围），按总长度返回
    flushQuietly(res);
    return {
      total: parseTotalFromContentRange(headerOf(headers, "content-range")),
      rangeSupported: true,
      headers,
    };
  }
  if (status === 403 || status === 404 || status === 401 || status === 410) {
    flushQuietly(res);
    throw sourceFatalError(`HTTP ${status}`);
  }
  if (status < 200 || status >= 300) {
    flushQuietly(res);
    throw new Error(`HTTP ${status}`);
  }

  const contentType = headerOf(headers, "content-type").toLowerCase();
  // 镜像限流 / 需登录时常常 200 + text/html，必须拦掉，否则会存下一个网页
  if (contentType.includes("text/html")) {
    flushQuietly(res);
    throw new Error("镜像返回 HTML，不是安装包（invalid content）");
  }

  const rangeHeader = headerOf(headers, "content-range");
  const total = parseTotalFromContentRange(rangeHeader) || parseContentLength(headers);
  // 返回 206 说明支持 Range；返回 200 且无 content-range 则只能整包下
  const rangeSupported = status === 206 && total > 0;

  if (!rangeSupported) {
    // 不支持 Range 的源只能整包下，换源就等于从 0 重来 —— 在国内网络下
    // 基本等于不可用。先记一条日志，后面的整包兜底仍会尝试。
    logger.info(`[Download] ${hostOf(url)} 不支持 Range（status=${status}），续传能力将退化`);
  }

  flushQuietly(res);
  return { total, rangeSupported, headers };
}

/**
 * 开下前并发探测所有候选源，按响应延迟排序。
 *
 * 国内可用镜像会随时间变化，固定顺序经常让用户卡在某个「能连但很慢 / 已失效」
 * 的源上等超时。这里对全部候选同时发 1 字节 Range 探测（每个都有 6s 上限），
 * 成功的按延迟从快到慢排；探测失败的记录**具体失败原因**（403 / 404 / DNS /
 * HTML 拦截），全部源都失败时直接汇总给用户，不再逐个串行重试 8 秒。
 */
async function rankUrlsByLatency(
  blob: any,
  urls: string[],
  signal?: { aborted: boolean }
): Promise<RankedSource[]> {
  const probed = await Promise.all(
    urls.map(async (url, index) => {
      const startedAt = Date.now();
      try {
        const probe = await probeSource(blob, url, signal, PROBE_TIMEOUT_MS);
        return {
          url,
          index,
          ms: Date.now() - startedAt,
          probe,
          probeError: "",
        };
      } catch (error) {
        return {
          url,
          index,
          ms: Number.MAX_SAFE_INTEGER,
          probe: null,
          probeError: String((error as any)?.message ?? error ?? "探测失败"),
        };
      }
    })
  );
  return probed.sort((a, b) => a.ms - b.ms || a.index - b.index);
}

/**
 * 分块级换源抓取器（v2.8.1 核心修复）。
 *
 * - 每个分块失败时，立刻按「当前最快源 → 其它可用源」的顺序换源重试该块；
 * - 403 / 404 / 416 / 忽略 Range / HTML 拦截 / 超时：该源立即标记为不可用，
 *   后续分块不再尝试它，避免每个块都在死源上空等；
 * - 普通网络抖动（连接重置等）允许在同源就地重试，尽量不切换；
 * - 已下载成功的分块永远保留（由调用方管理），不因换源而清空。
 */
interface RangeFetcher {
  fetchChunk(
    start: number,
    end: number,
    destPath: string,
    expectedChunk: number,
    label: string
  ): Promise<string>;
  getFailures(): UpdateFailure[];
  getUsedUrl(): string;
  addFailure(error: unknown, url?: string): void;
}

function createRangeFetcher(
  blob: any,
  sourceUrls: string[],
  signal?: { aborted: boolean }
): RangeFetcher {
  const dead = new Set<string>();
  const failureByUrl = new Map<string, UpdateFailure>();
  let preferred = sourceUrls[0] ?? "";
  let usedUrl = "";
  let lastError: unknown = null;

  const aliveInOrder = (): string[] => {
    const list = sourceUrls.filter((url) => !dead.has(url));
    const idx = list.indexOf(preferred);
    if (idx > 0) list.unshift(list.splice(idx, 1)[0]);
    return list;
  };

  const fetchFromOne = async (
    url: string,
    start: number,
    end: number,
    destPath: string,
    expectedChunk: number,
    label: string
  ): Promise<void> => {
    let lastErr: unknown = null;
    for (let attempt = 0; attempt <= CHUNK_RETRIES; attempt += 1) {
      if (signal?.aborted) throw new Error("已取消");
      if (attempt > 0) {
        // 退避：1s、3s，给镜像一点恢复时间，也避免被限流
        await delay(attempt === 1 ? 1000 : 3000);
      }

      try {
        const res = await blob
          .config({ timeout: chunkTimeoutFor(expectedChunk) })
          .fetch("GET", url, { Range: `bytes=${start}-${end}` });

        const info: any = res.info();
        const status = Number(info?.status ?? 0);

        if (status === 416) {
          flushQuietly(res);
          throw sourceFatalError("HTTP 416（请求区间越界）");
        }
        if (status === 403 || status === 404 || status === 401 || status === 410) {
          flushQuietly(res);
          throw sourceFatalError(`HTTP ${status}（${label}）`);
        }
        if (status === 200) {
          // 200 说明镜像忽略了 Range，返回的是整个文件。
          // 此时不能当成这一块保存，否则拼接结果必然错位。
          flushQuietly(res);
          throw sourceFatalError("镜像忽略了 Range（返回 200）");
        }
        if (status !== 206) {
          flushQuietly(res);
          throw new Error(`HTTP ${status}（${label}）`);
        }

        const contentType = headerOf(info?.headers ?? {}, "content-type").toLowerCase();
        if (contentType.includes("text/html")) {
          flushQuietly(res);
          throw sourceFatalError("镜像返回 HTML，不是安装包（invalid content）");
        }

        // 把这一块保存到目标位置。
        // 注意：blob-util 的 cp 在目标已存在时会直接失败（不覆盖），
        // 因此先确保该路径不存在，避免"上一轮残留"导致每块都失败。
        const tmpPath = res.path();
        await blob.fs.unlink(destPath).catch(() => undefined);
        await blob.fs.cp(tmpPath, destPath);
        flushQuietly(res);

        const st = await blob.fs.stat(destPath);
        const size = Number(st?.size ?? 0);
        if (size !== expectedChunk) {
          await blob.fs.unlink(destPath).catch(() => undefined);
          throw new Error(
            `分块内容不完整（${label}，期望 ${expectedChunk} 实得 ${size}）`
          );
        }
        return;
      } catch (chunkError) {
        lastErr = chunkError;
        await blob.fs.unlink(destPath).catch(() => undefined);
        if (signal?.aborted) throw new Error("已取消");
        if ((chunkError as any)?.sourceFatal) throw chunkError;
        logger.warn(`[Download] ${label} 第 ${attempt + 1} 次尝试失败：${String(chunkError)}`);
        // 超时不再原地重试：那等于把用户再晾 60~240 秒，直接换源更快
        if (isTimeoutError(chunkError)) throw chunkError;
      }
    }
    throw lastErr ?? new Error(`${label} 下载失败`);
  };

  return {
    async fetchChunk(start, end, destPath, expectedChunk, label) {
      const candidates = aliveInOrder();
      if (candidates.length === 0) throw lastError ?? new Error("没有可用的下载源");
      let chunkErr: unknown = null;
      for (const url of candidates) {
        if (signal?.aborted) throw new Error("已取消");
        try {
          await fetchFromOne(url, start, end, destPath, expectedChunk, label);
          preferred = url;
          usedUrl = url;
          return url;
        } catch (err) {
          chunkErr = err;
          lastError = err;
          const text = String((err as any)?.message ?? err ?? "");
          if (/已取消/.test(text)) throw err;
          const fatal =
            !!(err as any)?.sourceFatal ||
            isTimeoutError(err) ||
            /HTTP (403|404|401|410|416)/.test(text);
          if (fatal) dead.add(url);
          if (!failureByUrl.has(url)) {
            failureByUrl.set(url, classifyUpdateFailure(err, "download"));
          }
          logger.warn(
            `[Download] 源 ${hostOf(url)} ${label} 失败${fatal ? "（该源已停用）" : "（换源重试）"}：${text}`
          );
        }
      }
      // 所有源都试过仍失败，把错误向上抛；调用方决定是否整轮失败
      throw chunkErr ?? new Error(`${label} 下载失败`);
    },
    getFailures() {
      return Array.from(failureByUrl.values());
    },
    getUsedUrl() {
      return usedUrl;
    },
    addFailure(error, url) {
      const key = url ?? `__probe_${failureByUrl.size}`;
      if (!failureByUrl.has(key)) failureByUrl.set(key, classifyUpdateFailure(error, "download"));
    },
  };
}

function buildFailureError(failures: UpdateFailure[], fallback = "下载失败"): Error {
  const err = new Error(
    failures.length
      ? `所有下载源均失败（${failures.map((f) => f.text1).join("；")}）`
      : fallback
  );
  (err as any).failures = failures;
  return err;
}

/**
 * Range 分块续传下载（Android / iOS 原生）。
 *
 * 设计要点：
 *   - 已完成的分块直接跳过，因此换源、重试、App 被杀后重启都能接着下；
 *   - 换源不清空分块：只按整包长度判断是否同一资产，镜像 ETag 差异不再触发重下；
 *   - 分块级换源：失败的那一块换下一个源继续，其它已成功的块不受影响；
 *   - 全部完成后按顺序拼接并校验总长度。
 */
async function downloadWithRange(
  blob: any,
  options: DownloadOptions
): Promise<DownloadResult> {
  const { urls, onProgress, expectedBytes = 0, signal } = options;
  const CHUNK = options.chunkSize && options.chunkSize > 0 ? options.chunkSize : CHUNK_SIZE;
  const targetPath = toFsPath(options.targetUri);
  const chunkDir = `${targetPath}.chunks`;
  /**
   * 体积校验阈值。生产环境固定 64KB（小于它一定是错误页）；
   * 测试用 `chunkSize` 把整包缩到几千字节时，阈值必须一起缩小，
   * 否则「下完了」也会被判成不完整。
   */
  const minBytesFor = (totalBytes: number): number =>
    Math.min(MIN_ASSET_BYTES, totalBytes > 0 ? totalBytes : MIN_ASSET_BYTES, options.chunkSize ?? MIN_ASSET_BYTES);

  // 准备分块目录
  const hasDir = await blob.fs.exists(chunkDir);
  if (!hasDir) {
    await blob.fs.mkdir(chunkDir);
  }
  // 目标文件只会在最后拼接阶段写入；残留的半成品直接清掉，避免与分块重复计数
  if (await blob.fs.exists(targetPath)) {
    await blob.fs.unlink(targetPath).catch(() => undefined);
  }

  /** 已完成的总字节数 = 所有 .part 分块大小之和 */
  const measureDone = async (): Promise<number> => {
    let done = 0;
    const chunks: string[] = (await blob.fs.ls(chunkDir)) || [];
    for (const name of chunks) {
      if (!name.endsWith(".part")) continue;
      const st = await blob.fs.stat(`${chunkDir}/${name}`);
      done += Number(st?.size ?? 0);
    }
    return done;
  };

  let total = expectedBytes > 0 ? expectedBytes : 0;
  const failures: UpdateFailure[] = [];

  /**
   * 资产版本标识：**只使用整包总长度**（v2.8.1 修复）。
   *
   * 旧实现把 ETag / Last-Modified 拼进指纹，结果不同镜像的响应头天然不同
   * （代理是否透传、CDN 回源时刻不同），换源必然触发「丢弃全部分块」，
   * 进度条却停在 99% 不动 —— 这是用户反复遇到的卡死根因。
   * 同一个 Fixed-version 资产被覆盖发布时体积几乎不可能完全相同，
   * 用总长度足以防止拼接跨版本分块；真正的完整性由分块长度与最终总长校验保证。
   */
  const fingerprintPath = `${chunkDir}/fingerprint.meta`;

  const readStoredFingerprint = async (): Promise<string> => {
    try {
      if (!(await blob.fs.exists(fingerprintPath))) return "";
      const text = await blob.fs.readFile(fingerprintPath, "utf8");
      return String(text ?? "").trim();
    } catch {
      return "";
    }
  };

  const writeStoredFingerprint = async (value: string): Promise<void> => {
    if (!value) return;
    try {
      await blob.fs.unlink(fingerprintPath).catch(() => undefined);
      await blob.fs.writeFile(fingerprintPath, value, "utf8");
    } catch {
      // 写不了就退化为「本进程内校验」，不影响下载
    }
  };

  /**
   * 解析落盘的版本标识：新格式是纯数字（总长度）；
   * 旧版本写的是 `etag|lastModified|size`，取最后一段的长度用于兼容续传。
   */
  const storedSizeOf = (text: string): number => {
    const trimmed = String(text ?? "").trim();
    if (!trimmed) return 0;
    const parts = trimmed.split("|");
    const last = parseInt(parts[parts.length - 1], 10);
    return Number.isFinite(last) && last > 0 ? last : 0;
  };

  // 先并发探测全部候选源，按延迟从快到慢排序
  const ranked = await rankUrlsByLatency(blob, urls, signal);
  if (signal?.aborted) throw new Error("已取消");

  // 分类：可用（支持 Range + 体积相符）/ 仅支持整包 / 探测失败
  const usable: { url: string; probe: ProbeInfo }[] = [];
  const wholeOnly: string[] = [];
  for (const item of ranked) {
    if (!item.probe) {
      // 探测阶段已失败（403 / 404 / DNS / HTML / 超时）：直接记录原因，不再串行重试
      failures.push(
        classifyUpdateFailure(new Error(item.probeError || "源不可用"), "download")
      );
      continue;
    }
    if (!item.probe.rangeSupported) {
      wholeOnly.push(item.url);
      continue;
    }
    if (total > 0 && item.probe.total > 0 && Math.abs(item.probe.total - total) > 1024) {
      failures.push(
        classifyUpdateFailure(
          new Error(`安装包大小不一致（期望 ${total} 实得 ${item.probe.total}）`),
          "download"
        )
      );
      continue;
    }
    if (!total && item.probe.total > 0) total = item.probe.total;
    usable.push({ url: item.url, probe: item.probe });
  }

  // 没有任何支持 Range 的可用源：尝试不支持 Range 的源整包下载；否则直接报错
  if (usable.length === 0) {
    if (wholeOnly.length > 0) {
      return await downloadWholeFromSources(
        blob,
        wholeOnly,
        targetPath,
        total,
        minBytesFor,
        onProgress,
        signal,
        failures
      );
    }
    throw buildFailureError(failures);
  }

  if (!total) throw buildFailureError(failures, "无法获取安装包大小");

  const chunkCount = Math.ceil(total / CHUNK);
  let done = await measureDone();

  // 已有分块时，确认是否属于同一资产（按总长度判断），不一致才丢弃
  if (done > 0) {
    const storedRaw = await readStoredFingerprint();
    const storedSize = storedSizeOf(storedRaw);
    if (storedSize > 0 && storedSize !== total) {
      logger.warn(
        `[Download] 资产总长变化（${storedSize} → ${total}），丢弃旧分块重新下载`
      );
      await blob.fs.unlink(chunkDir).catch(() => undefined);
      await blob.fs.mkdir(chunkDir).catch(() => undefined);
      await writeStoredFingerprint(String(total));
      done = 0;
    } else if (!storedRaw) {
      await writeStoredFingerprint(String(total));
    }
  } else {
    await writeStoredFingerprint(String(total));
    done = 0;
  }

  onProgress?.({
    percent: Math.min(99, Math.floor((done / total) * 100)),
    receivedBytes: done,
    totalBytes: total,
    sourceHost: hostOf(usable[0].url),
  });

  const fetcher = createRangeFetcher(
    blob,
    usable.map((item) => item.url),
    signal
  );

  let nextChunkIndex = 0;
  let doneBytes = done;
  const workerCount = Math.max(1, Math.min(DOWNLOAD_CONCURRENCY, chunkCount));

  const downloadChunk = async (index: number): Promise<void> => {
    const start = index * CHUNK;
    const end = Math.min(start + CHUNK, total) - 1;
    const chunkPath = `${chunkDir}/${String(index).padStart(6, "0")}.part`;
    const expectedChunk = end - start + 1;

    // 该块已完整存在 → 跳过（这就是断点续传的核心）
    if (await blob.fs.exists(chunkPath)) {
      const st = await blob.fs.stat(chunkPath);
      if (Number(st?.size ?? 0) === expectedChunk) return;
      // 存在但不完整 → 删掉重下这一块
      await blob.fs.unlink(chunkPath).catch(() => undefined);
    }

    await fetcher.fetchChunk(
      start,
      end,
      chunkPath,
      expectedChunk,
      `分块 ${index + 1}/${chunkCount}`
    );

    doneBytes += expectedChunk;
    onProgress?.({
      // 留 1% 给最后的拼接与校验，避免停在 100% 却还在写盘
      percent: Math.min(99, Math.floor((doneBytes / total) * 100)),
      receivedBytes: doneBytes,
      totalBytes: total,
      sourceHost: hostOf(fetcher.getUsedUrl() || usable[0].url),
    });
  };

  const worker = async (): Promise<void> => {
    while (true) {
      if (signal?.aborted) throw new Error("已取消");
      const index = nextChunkIndex;
      nextChunkIndex += 1;
      if (index >= chunkCount) return;
      await downloadChunk(index);
    }
  };

  const settled = await Promise.allSettled(
    Array.from({ length: workerCount }, () => worker())
  );
  const failedWorker = settled.find(
    (item): item is PromiseRejectedResult => item.status === "rejected"
  );
  if (failedWorker) {
    failures.push(...fetcher.getFailures());
    throw buildFailureError(failures, String(failedWorker.reason ?? "下载失败"));
  }

  // 全部分块就绪：按顺序拼接到目标文件
  if (await blob.fs.exists(targetPath)) {
    await blob.fs.unlink(targetPath).catch(() => undefined);
  }
  const chunks: string[] = ((await blob.fs.ls(chunkDir)) || [])
    .filter((n: string) => n.endsWith(".part"))
    .sort();
  if (chunks.length !== chunkCount) {
    throw new Error(`分块数量不足（期望 ${chunkCount} 实得 ${chunks.length}）`);
  }
  for (const name of chunks) {
    await blob.fs.appendFile(targetPath, `${chunkDir}/${name}`, "uri");
  }

  const finalStat = await blob.fs.stat(targetPath);
  const finalSize = Number(finalStat?.size ?? 0);
  if (finalSize < minBytesFor(total)) {
    throw new Error("下载文件不完整（体积过小）");
  }
  if (total && Math.abs(finalSize - total) > 1024) {
    throw new Error(`下载文件不完整（期望 ${total} 实得 ${finalSize}）`);
  }

  // 清掉分块目录，释放空间
  await blob.fs.unlink(chunkDir).catch(() => undefined);

  const usedUrl = fetcher.getUsedUrl() || usable[0].url;
  onProgress?.({
    percent: 100,
    receivedBytes: finalSize,
    totalBytes: finalSize,
    sourceHost: hostOf(usedUrl),
  });

  logger.info(`[Download] 完成 ${finalSize} 字节，来源 ${hostOf(usedUrl)}`);
  return { uri: toFileUri(targetPath), bytes: finalSize, usedUrl };
}

/** 不支持 Range 的源：只能整包下载（极少见，保留兜底） */
async function downloadWholeFromSources(
  blob: any,
  urls: string[],
  targetPath: string,
  total: number,
  minBytesFor: (totalBytes: number) => number,
  onProgress: DownloadOptions["onProgress"],
  signal: DownloadOptions["signal"],
  failures: UpdateFailure[]
): Promise<DownloadResult> {
  for (const url of urls) {
    if (signal?.aborted) throw new Error("已取消");
    try {
      logger.info(`[Download] ${hostOf(url)} 不支持 Range，改为整包下载`);
      const res = await blob.config({ timeout: CHUNK_TIMEOUT_MS * 4 }).fetch("GET", url, {});
      const info: any = res.info();
      const status = Number(info?.status ?? 0);
      if (status < 200 || status >= 300) throw new Error(`HTTP ${status}`);
      const filePath = res.path();
      if (await blob.fs.exists(targetPath)) {
        await blob.fs.unlink(targetPath).catch(() => undefined);
      }
      await blob.fs.cp(filePath, targetPath);
      flushQuietly(res);
      const st = await blob.fs.stat(targetPath);
      const size = Number(st?.size ?? 0);
      if (size < minBytesFor(total || size)) throw new Error("下载文件不完整（体积过小）");
      onProgress?.({ percent: 100, receivedBytes: size, totalBytes: size, sourceHost: hostOf(url) });
      return { uri: toFileUri(targetPath), bytes: size, usedUrl: url };
    } catch (error) {
      failures.push(classifyUpdateFailure(error, "download"));
      logger.warn(`[Download] 整包下载源 ${hostOf(url)} 失败：${String(error)}`);
    }
  }
  throw buildFailureError(failures, "下载失败");
}

/**
 * 增量下载（v2.8.1）：基于内容定义分块清单，只下载并替换变化的分块。
 *
 * 步骤：
 *   1) 用 `planDeltaUpdate` 对比新清单与基包清单：摘要 + 长度一致的块标记为本地复用；
 *   2) 并行处理每个分块：
 *      - 复用块：用 `blob.fs.slice` 从本地基包截取对应字节；
 *      - 变化块：按 Range 只下载新安装包对应区间（分块级换源）；
 *   3) 按顺序拼接所有分块，校验最终长度必须**严格等于**清单长度；
 *   4) 清理临时目录并返回统计（复用/下载字节数，供界面展示节省的流量）。
 *
 * 任意环节失败都会抛出错误，由 `updateService` 自动退回整包下载。
 */
export async function downloadDeltaAsset(
  options: DeltaDownloadOptions
): Promise<DownloadResult> {
  const { urls, manifest, onProgress, signal } = options;
  const blob = await getBlobUtil();
  if (!blob) throw new Error("当前环境不支持增量分块下载");

  const targetPath = toFsPath(options.targetUri);
  const workDir = `${targetPath}.delta`;
  const chunks = manifest.chunks;
  const total = manifest.size;
  const concurrency = Math.max(1, options.concurrency ?? DOWNLOAD_CONCURRENCY);

  // 校验基包：文件必须存在且大小与基包清单一致，否则不能信任其分块内容
  let baseInfo: { path: string; manifest: DeltaManifest } | null = null;
  if (options.base) {
    try {
      const basePath = toFsPath(options.base.uri);
      if (
        options.base.manifest &&
        Number.isFinite(options.base.manifest.size) &&
        options.base.manifest.size > 0 &&
        (await blob.fs.exists(basePath))
      ) {
        const st = await blob.fs.stat(basePath);
        if (Number(st?.size ?? 0) === options.base.manifest.size) {
          baseInfo = { path: basePath, manifest: options.base.manifest };
        }
      }
    } catch {
      baseInfo = null;
    }
  }

  const plan = planDeltaUpdate(manifest, baseInfo?.manifest ?? null);

  if (!(await blob.fs.exists(workDir))) {
    await blob.fs.mkdir(workDir);
  }

  interface DeltaTask {
    index: number;
    chunk: DeltaManifest["chunks"][number];
    baseIndex?: number;
  }

  const tasks: DeltaTask[] = [];
  let doneBytes = 0;
  let reusedChunks = 0;
  let reusedBytes = 0;
  let downloadedChunks = 0;
  let downloadedBytes = 0;

  for (let i = 0; i < chunks.length; i += 1) {
    const chunk = chunks[i];
    const partPath = `${workDir}/${String(i).padStart(6, "0")}.part`;
    const baseIndex = plan.reuseFrom.get(i);
    if (await blob.fs.exists(partPath)) {
      const st = await blob.fs.stat(partPath);
      if (Number(st?.size ?? 0) === chunk.l) {
        // 上次增量下载已完成的块：直接复用（断点续传），并保持统计口径一致
        doneBytes += chunk.l;
        if (baseIndex !== undefined) {
          reusedChunks += 1;
          reusedBytes += chunk.l;
        } else {
          downloadedChunks += 1;
          downloadedBytes += chunk.l;
        }
        continue;
      }
      await blob.fs.unlink(partPath).catch(() => undefined);
    }
    tasks.push({ index: i, chunk, baseIndex });
  }

  onProgress?.({
    percent: Math.min(99, Math.floor((doneBytes / total) * 100)),
    receivedBytes: doneBytes,
    totalBytes: total,
    sourceHost: baseInfo ? "本地缓存" : hostOf(urls[0] ?? ""),
  });

  // 网络源按需初始化：若所有分块都能本地复用，连探测请求都不用发
  let fetcherPromise: Promise<RangeFetcher | null> | null = null;
  let probeFailures: UpdateFailure[] = [];
  const ensureFetcher = async (): Promise<RangeFetcher | null> => {
    if (!fetcherPromise) {
      fetcherPromise = (async () => {
        if (!urls.length) return null;
        const ranked = await rankUrlsByLatency(blob, urls, signal);
        if (signal?.aborted) throw new Error("已取消");
        const usable: string[] = [];
        for (const item of ranked) {
          if (!item.probe) {
            probeFailures.push(
              classifyUpdateFailure(new Error(item.probeError || "源不可用"), "download")
            );
            continue;
          }
          if (!item.probe.rangeSupported) {
            probeFailures.push(
              classifyUpdateFailure(new Error("源不支持 Range（无法增量下载）"), "download")
            );
            continue;
          }
          if (item.probe.total > 0 && Math.abs(item.probe.total - total) > 1024) {
            probeFailures.push(
              classifyUpdateFailure(
                new Error(`安装包大小与清单不一致（清单 ${total} 源 ${item.probe.total}）`),
                "download"
              )
            );
            continue;
          }
          usable.push(item.url);
        }
        if (!usable.length) return null;
        return createRangeFetcher(blob, usable, signal);
      })();
    }
    return fetcherPromise;
  };

  const finishTask = (chunk: DeltaManifest["chunks"][number], reused: boolean, host: string) => {
    doneBytes += chunk.l;
    if (reused) {
      reusedChunks += 1;
      reusedBytes += chunk.l;
    } else {
      downloadedChunks += 1;
      downloadedBytes += chunk.l;
    }
    onProgress?.({
      percent: Math.min(99, Math.floor((doneBytes / total) * 100)),
      receivedBytes: doneBytes,
      totalBytes: total,
      sourceHost: host,
    });
  };

  let nextTaskIndex = 0;
  const runTask = async (task: DeltaTask): Promise<void> => {
    const { index, chunk } = task;
    const partPath = `${workDir}/${String(index).padStart(6, "0")}.part`;
    const label = `分块 ${index + 1}/${chunks.length}`;

    // 1) 本地复用：从基包按偏移截取
    if (task.baseIndex !== undefined && baseInfo) {
      try {
        const baseChunk = baseInfo.manifest.chunks[task.baseIndex];
        if (!baseChunk || baseChunk.l !== chunk.l) throw new Error("基包分块信息不匹配");
        await blob.fs.unlink(partPath).catch(() => undefined);
        await blob.fs.slice(baseInfo.path, partPath, baseChunk.o, baseChunk.o + chunk.l);
        const st = await blob.fs.stat(partPath);
        if (Number(st?.size ?? 0) !== chunk.l) {
          await blob.fs.unlink(partPath).catch(() => undefined);
          throw new Error("本地复用分块长度不符");
        }
        finishTask(chunk, true, "本地缓存");
        return;
      } catch (error) {
        logger.warn(`[Delta] 本地分块复用失败，改为下载：${String(error)}`);
      }
    }

    // 2) 变化分块：按 Range 下载新安装包对应区间
    const fetcher = await ensureFetcher();
    if (!fetcher) {
      const err = buildFailureError(probeFailures, "没有可用于增量下载的源");
      throw err;
    }
    const usedUrl = await fetcher.fetchChunk(
      chunk.o,
      chunk.o + chunk.l - 1,
      partPath,
      chunk.l,
      label
    );
    finishTask(chunk, false, hostOf(usedUrl));
  };

  const worker = async (): Promise<void> => {
    while (true) {
      if (signal?.aborted) throw new Error("已取消");
      const taskIndex = nextTaskIndex;
      nextTaskIndex += 1;
      if (taskIndex >= tasks.length) return;
      await runTask(tasks[taskIndex]);
    }
  };

  const settled = await Promise.allSettled(
    Array.from({ length: Math.max(1, Math.min(concurrency, tasks.length)) }, () => worker())
  );
  const failed = settled.find(
    (item): item is PromiseRejectedResult => item.status === "rejected"
  );
  if (failed) {
    // 失败时保留 workDir 中的已完成分块，供下次重试继续
    const reason: any = failed.reason;
    if (Array.isArray(reason?.failures)) {
      throw reason;
    }
    const error = buildFailureError(
      [...probeFailures, ...(reason ? [classifyUpdateFailure(reason, "download")] : [])],
      String(reason?.message ?? reason ?? "增量下载失败")
    );
    throw error;
  }

  // 3) 校验分块数量并按顺序拼接
  const existing: string[] = ((await blob.fs.ls(workDir)) || [])
    .filter((n: string) => n.endsWith(".part"))
    .sort();
  if (existing.length !== chunks.length) {
    throw new Error(`增量分块数量不足（期望 ${chunks.length} 实得 ${existing.length}）`);
  }
  if (await blob.fs.exists(targetPath)) {
    await blob.fs.unlink(targetPath).catch(() => undefined);
  }
  for (let i = 0; i < chunks.length; i += 1) {
    const name = `${String(i).padStart(6, "0")}.part`;
    if (!existing.includes(name)) {
      throw new Error(`增量分块缺失（第 ${i + 1} 块）`);
    }
    await blob.fs.appendFile(targetPath, `${workDir}/${name}`, "uri");
  }

  const finalStat = await blob.fs.stat(targetPath);
  const finalSize = Number(finalStat?.size ?? 0);
  if (finalSize !== total) {
    throw new Error(`增量拼装校验失败（期望 ${total} 实得 ${finalSize}）`);
  }

  // 4) 清理临时目录
  await blob.fs.unlink(workDir).catch(() => undefined);

  const stats: DeltaDownloadStats = {
    totalBytes: total,
    reusedBytes,
    downloadedBytes,
    totalChunks: chunks.length,
    reusedChunks,
    downloadedChunks,
  };

  onProgress?.({
    percent: 100,
    receivedBytes: finalSize,
    totalBytes: finalSize,
    sourceHost: baseInfo ? "本地缓存" : hostOf(urls[0] ?? ""),
  });

  logger.info(
    `[Delta] 完成 ${finalSize} 字节：复用 ${reusedChunks}/${chunks.length} 块（${reusedBytes} 字节），下载 ${downloadedBytes} 字节`
  );

  return {
    uri: toFileUri(targetPath),
    bytes: finalSize,
    usedUrl: "delta",
    delta: stats,
  };
}

/**
 * 对外统一入口：优先用 Range 分块（可续传），环境不支持时退回 expo-file-system。
 */
export async function downloadAsset(options: DownloadOptions): Promise<DownloadResult> {
  const { urls, targetUri, onProgress, expectedBytes, signal } = options;
  if (!urls.length) throw new Error("没有可用的下载地址");

  const result = await (async () => {
    const blob = await getBlobUtil();
    if (blob) {
      try {
        return await downloadWithRange(blob, options);
      } catch (error) {
        // 分块方案在极端环境下（例如原生 fs 权限异常）可能整体失败，
        // 这里再给一次「原始单文件下载」的机会，避免功能完全不可用。
        logger.warn(`[Download] Range 分块失败，尝试单文件兜底：${String(error)}`);
        try {
          return await downloadSingleFile(urls, targetUri, onProgress, expectedBytes, signal);
        } catch {
          // 抛出信息更完整的那个（分块版带 failures 明细）
          throw error;
        }
      }
    }
    return downloadSingleFile(urls, targetUri, onProgress, expectedBytes, signal);
  })();

  // 整包已经下好，清掉同目标可能残留的增量工作目录，避免占空间
  try {
    const blob = await getBlobUtil();
    if (blob) await blob.fs.unlink(`${toFsPath(targetUri)}.delta`).catch(() => undefined);
  } catch {
    // ignore
  }
  return result;
}

/**
 * 单文件下载兜底：用 expo-file-system。
 * 这条路径没有真正的续传能力，仅用于 blob-util 不可用的环境（Web / 测试）。
 */
async function downloadSingleFile(
  urls: string[],
  targetUri: string,
  onProgress?: (detail: DownloadProgressDetail) => void,
  expectedBytes = 0,
  signal?: { aborted: boolean }
): Promise<DownloadResult> {
  const dirUri = FileSystem.documentDirectory;
  if (!dirUri) throw new Error("当前平台不支持应用内下载");

  let lastError: unknown = null;
  const failures: UpdateFailure[] = [];

  for (const url of urls) {
    if (signal?.aborted) throw new Error("已取消");
    try {
      const task = (FileSystem as any).createDownloadResumable(
        url,
        targetUri,
        {},
        (progress: any) => {
          const received = Number(progress?.totalBytesWritten ?? 0);
          const total = Number(progress?.totalBytesExpectedToWrite ?? expectedBytes ?? 0);
          if (!onProgress) return;
          onProgress({
            percent: total > 0 ? Math.min(99, Math.floor((received / total) * 100)) : 0,
            receivedBytes: received,
            totalBytes: total,
            sourceHost: hostOf(url),
          });
        }
      );
      const result = await task.downloadAsync();
      const info = await FileSystem.getInfoAsync(result?.uri ?? targetUri);
      const size = Number((info as any)?.size ?? 0);
      if (!info.exists || size < MIN_ASSET_BYTES) {
        throw new Error("下载文件不完整（体积过小，可能是镜像错误页）");
      }
      onProgress?.({ percent: 100, receivedBytes: size, totalBytes: size, sourceHost: hostOf(url) });
      return { uri: result?.uri ?? targetUri, bytes: size, usedUrl: url };
    } catch (error) {
      lastError = error;
      failures.push(classifyUpdateFailure(error, "download"));
      logger.warn(`[Download] 单文件下载失败 ${hostOf(url)}：${String(error)}`);
    }
  }

  const err = new Error("所有下载源均失败");
  (err as any).failures = failures;
  throw lastError ?? err;
}

/** 清理某次下载遗留的分块目录与半成品文件 */
export async function cleanupPartial(targetUri: string): Promise<void> {
  const path = toFsPath(targetUri);
  const blob = await getBlobUtil();
  if (blob) {
    await blob.fs.unlink(`${path}.chunks`).catch(() => undefined);
    await blob.fs.unlink(`${path}.delta`).catch(() => undefined);
    await blob.fs.unlink(path).catch(() => undefined);
    return;
  }
  await FileSystem.deleteAsync(toFileUri(path), { idempotent: true }).catch(() => undefined);
}

/**
 * 检查目标位置是否已有完整安装包，用于跳过重复下载。
 *
 * 体积校验必须**精确匹配**期望值，而不是「大于下限就算完整」：
 * Release 资产会被同版本覆盖，旧包与新包体积往往只差几百 KB。
 * 旧实现只要体积达标就直接复用，加上文件名只含版本号，就会把上一轮的
 * 旧 APK 当成新包装回去 —— 表现为「更新成功但界面没变」。
 *
 * 文件名带上 buildId 是第一道隔离，这里按期望体积精确校验是第二道，
 * 两者 together 才能杜绝跨构建复用。expectedBytes 为 0（未知）时退回下限判断。
 */
export async function findExistingAsset(
  targetUri: string,
  minBytes = MIN_ASSET_BYTES,
  expectedBytes = 0,
): Promise<number> {
  try {
    const info = await FileSystem.getInfoAsync(targetUri);
    const size = Number((info as any)?.size ?? 0);
    if (!info.exists || size < minBytes) return 0;
    if (expectedBytes > 0) {
      // 允许极小误差（文件系统块对齐），但不接受「随便一个够大的旧包」
      if (Math.abs(size - expectedBytes) > 1024) return 0;
    }
    return size;
  } catch {
    // ignore
  }
  return 0;
}
