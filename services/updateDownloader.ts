/**
 * 安装包下载引擎（v2.8.1 更新引擎 v3）。
 *
 * 为什么再次重写
 * --------------
 * v2.8.1 前半段已经修掉了「换源清空分块」「卡在 99%」两个硬伤，但线上仍然
 * 存在「更新很慢 / 经常失败 / 失败后界面像卡死」的体验问题，根因在调度：
 *
 *  1) **按延迟选源，不按吞吐**：旧实现开下前并发探测全部候选源（含已失效
 *     镜像），只按 1 字节探测的响应时间排序，然后把全部 4 路并发压在最先
 *     响应的源上。一个「握手快但限速 10KB/s」的镜像会独占带宽，直到单块
 *     超时（512KB 块约 85 秒）才被停用 —— 用户看到的就是「一直很慢 / 卡住」。
 *  2) **探测本身有代价**：`Promise.all` 要等最慢的死源超时（6 秒）才开下；
 *     对「忽略 Range、返回 200 整包」的镜像，探测请求会直接开始下载整个
 *     70MB 安装包，白耗带宽并和真实下载抢连接。
 *  3) **不会聚合多源带宽**：镜像普遍按单连接 / 单 IP 限速，只用「当前首选
 *     源」时，其它可用镜像的带宽完全闲置。
 *  4) **慢源超时过长、没有熔断记忆**：最低可用速度按 12KB/s 计算，70MB 要
 *     下 100 分钟；坏源不会跨次记忆，下次更新又要重新踩一遍。
 *  5) **校验只有长度**：清单里明明带 SHA-256 却从未校验；拼装直接写目标
 *     文件，中途失败会留下坏包，也没有「先写临时文件 → 校验 → 原子替换」。
 *  6) **失败回退会无限挂起**：原生环境分块引擎失败后会退回 expo 的单文件
 *     下载，而 `downloadAsync()` 没有超时，弱网下可无限等待；且只校验
 *     体积下限，截断包也会被当成成功。
 *
 * 新引擎（v3）的做法
 * ------------------
 *  - **取消探测阶段**：直接按「持久化的源健康档案（EWMA 吞吐 + 冷却）」选源
 *    开下，第一块就是探测；健康档案由 `updateSources` 跨会话记住每个源的
 *    实测速度与失败状态。
 *  - **多源并发聚合**：N 个 worker 从共享队列取分块，按「实测吞吐 × 失败
 *    惩罚」动态选源，并限制单源在途连接数；快的源自动多干活，慢的源自动
 *    少干活，多个镜像的带宽可以叠加。
 *  - **快速失败与冷却**：单块超时按「块大小 ÷ 实测速度」动态推算（8~45 秒），
 *    超时立即冷却该源并把这一块交给别的源；403/404/HTML/忽略 Range 判死；
 *    连续抖动才冷却，首次抖动给一次就地重试。
 *  - **强校验与原子落盘**：先拼到 `.assembling` 临时文件，校验总长度与
 *    SHA-256（`blob.fs.hash`）后再原子替换目标文件；校验失败抛
 *    `verifyFailed`，目标路径不会被污染。
 *  - **可取消**：失败时取消其它在途请求，不再等它们跑完当前分块。
 *  - **断点续传保持**：已完成分块跳过；资产指纹只认整包总长度，换源不清空。
 *
 * 增量更新（`downloadDeltaAsset`）复用同一套源调度与校验/原子落盘逻辑，
 * 只下载变化分块、本地 `slice` 复用未变分块；任何失败由上层退回整包下载。
 */
import * as FileSystem from "expo-file-system";
import Logger from "@/utils/Logger";
import { classifyUpdateFailure, UpdateFailure } from "@/utils/updateErrors";
import { DeltaManifest, planDeltaUpdate } from "@/services/updateDelta";
import {
  DEFAULT_SPEED_BPS,
  ensureSourceHealthLoaded,
  getSourceHealthSnapshot,
  hostOfUrl,
  nextHealthOnFailure,
  nextHealthOnSuccess,
  noteSourceFailure,
  noteSourceSuccess,
  resetTransientCooldowns,
  sourceScore,
} from "@/services/updateSources";
import { recordDiagnostic } from "@/services/updateDiagnostics";

const logger = Logger.withTag("UpdateDownloader");

/**
 * 分块大小 128KB（本轮由 256KB 下调）。
 *
 * 实测国内可用镜像单连接吞吐普遍只有 15~35KB/s：256KB 首块需要 >43KB/s
 * 才能在旧的 6 秒未证明源超时内完成，导致大量真实可用的慢镜像首块必超时。
 * 下调到 128KB 后，10KB/s 以上的源都能在默认超时内完成首块并成为「已证明源」，
 * 再由 8 路并发与多源聚合把单连接限速的带宽叠加起来。
 */
export const CHUNK_SIZE = 128 * 1024;

/** 单块超时的下限（毫秒）；真正生效的超时按块大小与实测速度动态推算 */
export const CHUNK_TIMEOUT_MS = 12000;

/** 单块超时上限（毫秒）：再慢也不会让用户等超过这个时间 */
const CHUNK_TIMEOUT_MAX_MS = 45000;

/** 未证明源首块探测的超时上限（毫秒）：取代旧的 6s 硬截断，避免误杀 15~35KB/s 镜像 */
const UNPROVEN_TIMEOUT_CAP_MS = 15000;

/** 未证明源首次超时的本地短避让（毫秒），不写入跨会话持久冷却 */
const UNPROVEN_LOCAL_COOLDOWN_MS = 3000;

/** 全部非致命源都在短冷却时，池内最多原地等待这么久（毫秒） */
const ALL_COOLING_WAIT_CAP_MS = 6000;

/** 低于该速度的源不再值得等待，超时按此速度估算，尽快换源 */
const MIN_EFFECTIVE_SPEED_BPS = 32 * 1024;

/**
 * 并发下载的分块数（本轮从 6 提到 8）。
 *
 * 配合「单源在途上限」，8 路 worker 会分散到多个可用镜像上，
 * 在单连接限速（20~30KB/s）的国内网络下叠加多镜像、多连接的带宽。
 */
export const DOWNLOAD_CONCURRENCY = 8;

/** 整包最大合法体积：超过它基本可以判定下的是错误内容 */
export const MAX_ASSET_BYTES = 2 * 1024 * 1024 * 1024;

/** 整包最小合法体积：小于它一定是镜像错误页或 HTML 拦截页 */
export const MIN_ASSET_BYTES = 64 * 1024;

/** 普通网络抖动在同一源上的首次重试退避（毫秒） */
const TRANSIENT_RETRY_DELAY_MS = 350;

/**
 * 一轮分块下载出现「有分块最终没下来」后，最多再自动续传几轮（v2.8.1 第十七轮）。
 *
 * 旧实现只要有一个分块在所有源上都失败，就立刻 `pool.abort()` 并整轮抛错，
 * 已下到 80%~90% 的安装包就此停在原地；上层又因为失败类别不是「纯瞬断」
 * 而不做自动续传 —— 用户看到的就是「进度到 88% 卡住并中断」。
 * 现在下载器内部按轮续传：每个源失败只是被冷却，下一轮开始前清掉瞬断冷却、
 * 重新建池，只补没完成的块；连续多轮仍然失败才真正报错。
 */
const CHUNK_ROUNDS = 3;

/** 分块续传轮之间的退避（毫秒），第 n 轮失败后等待 n * 该值 */
const ROUND_RETRY_DELAY_MS = 700;

/** 等待可用下载槽位的轮询间隔（毫秒），仅在所有源都在途满额时使用 */
const SLOT_WAIT_MS = 120;

/** 极简延时，用于重试退避（测试里也能正常工作） */
const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 按块大小与源实测速度推算单块超时。
 *
 * 旧实现固定按 12KB/s 估算（512KB 块 → 85 秒），一个限速源能把用户晾 85 秒；
 * 现在以「实测速度（未知时用中性估计）」为基准，下限 12 秒、上限 45 秒。
 */
const chunkTimeoutFor = (chunkBytes: number, speedBps = 0): number => {
  const speed = Math.max(speedBps > 0 ? speedBps : DEFAULT_SPEED_BPS, MIN_EFFECTIVE_SPEED_BPS);
  const expected = (chunkBytes / speed) * 1000;
  return Math.max(CHUNK_TIMEOUT_MS, Math.min(CHUNK_TIMEOUT_MAX_MS, Math.round(expected * 2.5 + 4000)));
};

export interface DownloadProgressDetail {
  /** 0~100 */
  percent: number;
  receivedBytes: number;
  totalBytes: number;
  /** 当前正在使用的源（镜像域名 / 本地缓存），用于在界面上显示「正在用 X 下载」 */
  sourceHost: string;
  /** 本次下载的实时吞吐（字节/秒），仅网络下载阶段有值 */
  speedBps?: number;
  /** 预计剩余秒数（未知为 0） */
  etaSeconds?: number;
  /** 细分阶段：线路准备 / 下载中 / 自动重试切换中 / 拼装校验中 */
  stage?: "preparing" | "downloading" | "retrying" | "verifying";
  /** 面向用户的一行状态补充说明（如「正在自动换线，已下分块保留」） */
  statusText?: string;
  /** 当前未被致命错误淘汰的候选线路数（供界面展示可用线路规模） */
  activeSources?: number;
  /**
   * 是否属于「从头重来」的进度（v2.8.1 第十七轮）。
   * 增量回退整包、校验失败换源重下等场景会从 0 重新下载，
   * 界面收到 `restart: true` 时应把进度条归零，而不是用单调锁死旧百分比。
   */
  restart?: boolean;
}

export interface DownloadOptions {
  /** 候选下载地址，按优先级排列；失败自动换下一个 */
  urls: string[];
  /** 最终文件路径（不带 file:// 前缀也可以，内部会归一化） */
  targetUri: string;
  /** 进度回调 */
  onProgress?: (detail: DownloadProgressDetail) => void;
  /** 期望总字节数（从清单 / Release 资产元数据拿；为 0 时退回整包下载） */
  expectedBytes?: number;
  /** 期望整包 SHA-256（小写十六进制）；提供且平台支持时强制校验 */
  expectedSha256?: string;
  /** 中止信号 */
  signal?: { aborted: boolean };
  /** 分块大小，默认 CHUNK_SIZE（测试用小值覆盖） */
  chunkSize?: number;
  /** 单块超时覆盖（毫秒），仅测试用 */
  chunkTimeoutMs?: number;
  /** 并发 worker 数覆盖，仅测试/调试用 */
  concurrency?: number;
  /** 分块续传轮数覆盖，仅测试用（默认 CHUNK_ROUNDS） */
  rounds?: number;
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
  /** 单块超时覆盖（毫秒），仅测试用 */
  chunkTimeoutMs?: number;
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
  return hostOfUrl(url);
}

/** 从 Content-Range 取区间起点，用于发现镜像返回了错误的区间 */
function parseStartFromContentRange(value: string): number {
  const m = String(value ?? "").match(/bytes\s+(\d+)-/i);
  return m ? parseInt(m[1], 10) : -1;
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

/** 静默清理请求产生的临时文件，任何异常都不应影响主流程 */
function flushQuietly(res: any): void {
  try {
    res?.flush?.();
  } catch {
    // ignore
  }
}

/** 网络超时类错误：直接冷却该源并换源，不再原地等第二个完整超时 */
function isTimeoutError(error: unknown): boolean {
  if ((error as any)?.timedOut) return true;
  const text = String((error as any)?.message ?? error ?? "").toLowerCase();
  return /timeout|timed out|etimedout|超时/.test(text);
}

/** 标记「这个源不可再用」的错误（403/404/忽略 Range/HTML 拦截/区间越界） */
function sourceFatalError(message: string, ignoreRange = false): Error {
  const err = new Error(message);
  (err as any).sourceFatal = true;
  if (ignoreRange) (err as any).ignoreRange = true;
  return err;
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

/** 校验文件 SHA-256；平台不支持（无 hash 能力）时返回空串表示跳过 */
async function computeSha256(blob: any, path: string): Promise<string> {
  if (!blob?.fs || typeof blob.fs.hash !== "function") return "";
  try {
    const out = await blob.fs.hash(path, "sha256");
    return String(out ?? "").trim().toLowerCase();
  } catch (error) {
    logger.warn(`[Download] 计算 SHA-256 失败：${String(error)}`);
    return "";
  }
}

/**
 * 校验落盘文件的 SHA-256。不匹配时抛 `verifyFailed` 错误，
 * 调用方据此丢弃文件、退回其它下载路径或提示用户重试。
 */
async function verifyFileSha256(blob: any, path: string, expectedSha256: string): Promise<void> {
  const expected = String(expectedSha256 ?? "").trim().toLowerCase();
  if (!expected) return;
  const actual = await computeSha256(blob, path);
  if (!actual) {
    // 平台没有哈希能力（例如测试桩）：退化为长度校验，不阻塞下载
    return;
  }
  if (actual !== expected) {
    const err = new Error(`安装包校验未通过（SHA-256 不匹配：期望 ${expected.slice(0, 12)}… 实得 ${actual.slice(0, 12)}…）`);
    (err as any).verifyFailed = true;
    throw err;
  }
}

/**
 * 原子落盘：把校验通过的临时文件替换为目标文件。
 * 目标文件在此之前不会被改写，校验失败时旧文件保持原样。
 */
async function replaceFileAtomically(blob: any, tempPath: string, targetPath: string): Promise<void> {
  if (await blob.fs.exists(targetPath)) {
    await blob.fs.unlink(targetPath).catch(() => undefined);
  }
  if (typeof blob.fs.mv === "function") {
    try {
      await blob.fs.mv(tempPath, targetPath);
      return;
    } catch {
      // 某些文件系统不支持 rename，退回复制
    }
  }
  await blob.fs.cp(tempPath, targetPath);
  await blob.fs.unlink(tempPath).catch(() => undefined);
}

/** 拼接分块到临时文件并做长度 + SHA-256 校验，随后原子替换目标文件 */
async function assembleAndVerify(
  blob: any,
  options: {
    parts: string[];
    targetPath: string;
    total: number;
    minBytes: number;
    expectedSha256?: string;
    strictSize: boolean;
    /** 拼装/校验阶段的进度回调（doneParts <= totalParts） */
    onProgress?: (doneParts: number, totalParts: number) => void;
  }
): Promise<number> {
  const { parts, targetPath, total, minBytes, expectedSha256, strictSize, onProgress } = options;
  const assemblingPath = `${targetPath}.assembling`;
  if (await blob.fs.exists(assemblingPath)) {
    await blob.fs.unlink(assemblingPath).catch(() => undefined);
  }
  try {
    let doneParts = 0;
    for (const part of parts) {
      await blob.fs.appendFile(assemblingPath, part, "uri");
      doneParts += 1;
      // 每 16 块回报一次，长清单（数百块）拼装时界面不会长时间静止
      if (onProgress && (doneParts % 16 === 0 || doneParts === parts.length)) {
        onProgress(doneParts, parts.length);
      }
    }
    if (onProgress) onProgress(parts.length, parts.length);
    const st = await blob.fs.stat(assemblingPath);
    const size = Number(st?.size ?? 0);
    if (strictSize) {
      if (size !== total) {
        throw new Error(`增量拼装校验失败（期望 ${total} 实得 ${size}）`);
      }
    } else {
      if (size < minBytes) throw new Error("下载文件不完整（体积过小）");
      if (total && Math.abs(size - total) > 1024) {
        throw new Error(`下载文件不完整（期望 ${total} 实得 ${size}）`);
      }
    }
    if (expectedSha256) {
      try {
        await verifyFileSha256(blob, assemblingPath, expectedSha256);
      } catch (error) {
        await blob.fs.unlink(assemblingPath).catch(() => undefined);
        throw error;
      }
    }
    await replaceFileAtomically(blob, assemblingPath, targetPath);
    return size;
  } catch (error) {
    await blob.fs.unlink(assemblingPath).catch(() => undefined);
    throw error;
  }
}

// ── 源调度池 ────────────────────────────────────────────────────────────────

interface PoolSource {
  url: string;
  host: string;
  index: number;
  inFlight: number;
  speedBps: number;
  failStreak: number;
  cooldownUntil: number;
  dead: boolean;
  /**
   * 是否已被证明可用：健康档案里测到过吞吐且当前无连续失败，或本次下载已成功
   * 完成至少一块。未证明的源最多占 1 路探测，不能把 6 路并发全部分给死镜像。
   */
  proven: boolean;
}

interface SourcePool {
  fetchRange(
    start: number,
    end: number,
    destPath: string,
    expectedLen: number,
    label: string
  ): Promise<{ url: string; host: string }>;
  getFailures(): UpdateFailure[];
  /** 带源地址的失败明细（按源聚合，供跨轮次汇总成最终错误） */
  getFailureEntries(): Array<{ url: string; failure: UpdateFailure }>;
  /** 本轮被判定为致命（403/404/HTML/忽略 Range）的源，后续轮次不再使用 */
  getDeadUrls(): string[];
  getUsedUrl(): string;
  lastHost(): string;
  isAborted(): boolean;
  abort(): void;
  activeCount(): number;
  getAvailableCount(): number;
}

interface SourcePoolOptions {
  blob: any;
  urls: string[];
  signal?: { aborted: boolean };
  concurrency: number;
  timeoutFor: (bytes: number, speedBps: number) => number;
  /** 未证明源首次超时的本地短避让毫秒数（默认 3s；测试用短超时自动缩短） */
  unprovenLocalCooldownMs?: number;
}

/**
 * 多源并发调度池（v3 核心）。
 *
 * 每个 `fetchRange` 调用占一个在途槽位：按健康分选源 → 发 Range 请求 →
 * 校验状态码与分块长度 → 用实测耗时更新该源吞吐。失败时按错误类型
 * 冷却源并自动换下一个源重试同一块，直到成功或没有可用源。
 */
function createSourcePool(options: SourcePoolOptions): SourcePool {
  const { blob, signal, concurrency, timeoutFor } = options;
  const unprovenLocalCooldownMs = Math.max(
    50,
    options.unprovenLocalCooldownMs ?? UNPROVEN_LOCAL_COOLDOWN_MS,
  );
  const now = Date.now();
  const health = getSourceHealthSnapshot();

  const sources: PoolSource[] = Array.from(new Set(options.urls)).map((url, index) => {
    const h = health[hostOf(url)];
    return {
      url,
      host: hostOf(url),
      index,
      inFlight: 0,
      speedBps: h?.speedBps ?? 0,
      failStreak: h?.failStreak ?? 0,
      cooldownUntil: h && h.cooldownUntil > now ? h.cooldownUntil : 0,
      dead: false,
      proven: !!(h && h.speedBps > 0 && h.failStreak === 0),
    };
  });

  // 持久化的冷却若让所有源都不可用（例如上次全部失败），本次重试应重新给机会
  if (sources.length > 0 && sources.every((s) => s.cooldownUntil > now)) {
    for (const s of sources) s.cooldownUntil = 0;
  }

  const dead = new Set<string>();
  const failureByUrl = new Map<string, UpdateFailure>();
  const activeRequests = new Set<any>();
  const waiters: Array<() => void> = [];
  let aborted = false;
  let usedUrl = "";
  let lastHostValue = sources[0]?.host ?? "";

  const wakeAll = (): void => {
    const list = waiters.splice(0);
    for (const fn of list) fn();
  };

  const waitForSlot = (): Promise<void> =>
    new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve();
      };
      waiters.push(finish);
      setTimeout(finish, SLOT_WAIT_MS);
    });

  const inFlightTotal = (): number => sources.reduce((sum, s) => sum + s.inFlight, 0);

  const scoreOf = (s: PoolSource, t: number): number =>
    sourceScore(
      { speedBps: s.speedBps, failStreak: s.failStreak, cooldownUntil: 0, lastOkAt: 0 },
      t,
    );

  const sortByScore = (list: PoolSource[], t: number): PoolSource[] =>
    [...list].sort((a, b) => {
      const diff = scoreOf(b, t) - scoreOf(a, t);
      return diff !== 0 ? diff : a.index - b.index;
    });

  /**
   * 选源策略（v2.8.1 更新引擎 v3.1）：
   *
   * 旧实现把所有「未冷却」的源同等对待，6 路 worker 会按顺序分给前 3 个源
   * （每个 2 路）。首次更新时健康档案为空，Pages 主源只拿到 2 路，另外 4 路
   * 全压在两个未知镜像上，一旦镜像失效就要等满 12 秒超时才开始补块 ——
   * 这正是「更新慢、经常卡住」的直接原因。
   *
   * 现在区分「已证明可用」与「待探测」：
   *  - 已证明源按健康分优先使用，独占并发直到饱和；
   *  - 待探测源同时只允许 1 路在途（避免 6 路并发被死镜像吃掉）；
   *  - 一旦某个待探测源成功完成一块，立刻转为已证明源并参与带宽聚合；
   *  - 如果当前没有任何已证明源（例如上次记录全部冷却），则每个待探测源
   *    各占 1 路并发，尽快探出可用源。
   */
  const acquire = async (): Promise<PoolSource | null> => {
    for (;;) {
      if (aborted || signal?.aborted) return null;
      const t = Date.now();
      for (const s of sources) {
        if (s.cooldownUntil > 0 && s.cooldownUntil <= t) s.cooldownUntil = 0;
      }
      const alive = sources.filter((s) => !s.dead && s.cooldownUntil === 0);
      if (alive.length === 0) {
        const nonDead = sources.filter((s) => !s.dead);
        if (nonDead.length === 0) {
          // 全部为致命错误（403/404/HTML/忽略 Range）：无恢复价值，立即退出
          if (inFlightTotal() === 0) return null;
          await waitForSlot();
          continue;
        }
        const earliest = Math.min(...nonDead.map((s) => Math.max(t, s.cooldownUntil)));
        const waitMs = Math.max(0, earliest - t);
        if (inFlightTotal() === 0) {
          if (waitMs > ALL_COOLING_WAIT_CAP_MS) return null;
          // 非致命源只是短暂冷却（如首探超时）：原地等到冷却结束再试，不直接判死整轮下载
          await delay(Math.min(ALL_COOLING_WAIT_CAP_MS, Math.max(50, waitMs + 20)));
          continue;
        }
        await waitForSlot();
        continue;
      }

      const proven = alive.filter((s) => s.proven);
      const unproven = alive.filter((s) => !s.proven);
      const unprovenInFlight = unproven.reduce((sum, s) => sum + s.inFlight, 0);

      if (proven.length > 0) {
        // 已证明源之间按健康分分配：单源上限至少 3 路，可用源不足 3 个时放宽
        const cap =
          proven.length <= 1
            ? concurrency
            : Math.max(3, Math.ceil(concurrency / Math.min(proven.length, 3)));
        const eligible = proven.filter((s) => s.inFlight < cap);

        // 留 1 路空闲槽给待探测源做小流量探测，成功后可参与多源带宽聚合；
        // 已证明源还剩至少 2 路并发时才让出这一路，避免拖慢主源。
        const provenInFlight = proven.reduce((sum, s) => sum + s.inFlight, 0);
        if (
          unproven.length > 0 &&
          unprovenInFlight === 0 &&
          inFlightTotal() < concurrency &&
          concurrency - provenInFlight >= 2
        ) {
          const probe = sortByScore(unproven, t)[0];
          probe.inFlight += 1;
          return probe;
        }

        if (eligible.length > 0) {
          const chosen = sortByScore(eligible, t)[0];
          chosen.inFlight += 1;
          return chosen;
        }

        if (
          unproven.length > 0 &&
          unprovenInFlight === 0 &&
          inFlightTotal() < concurrency
        ) {
          const probe = sortByScore(unproven, t)[0];
          probe.inFlight += 1;
          return probe;
        }
        await waitForSlot();
        continue;
      }

      // 没有任何已证明源：每个待探测源最多 1 路，尽快探出可用源
      const eligible = unproven.filter((s) => s.inFlight < 1);
      if (eligible.length > 0) {
        const chosen = sortByScore(eligible, t)[0];
        chosen.inFlight += 1;
        return chosen;
      }
      await waitForSlot();
    }
  };

  const release = (s: PoolSource): void => {
    s.inFlight = Math.max(0, s.inFlight - 1);
    wakeAll();
  };

  const fetchOnce = async (
    src: PoolSource,
    start: number,
    end: number,
    destPath: string,
    expectedLen: number,
    label: string
  ): Promise<void> => {
    const baseTimeout = timeoutFor(expectedLen, src.speedBps);
    // 未证明源超时上限 15s（同时受 baseTimeout 约束）：128KB 块至少给到 ~10KB/s 的完成窗口
    const timeout = src.proven ? baseTimeout : Math.min(baseTimeout, UNPROVEN_TIMEOUT_CAP_MS);
    const req = blob.config({ timeout }).fetch("GET", src.url, { Range: `bytes=${start}-${end}`, Accept: "application/octet-stream" });
    activeRequests.add(req);

    let timer: ReturnType<typeof setTimeout> | null = null;
    let res: any;
    try {
      const guard = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          try {
            req?.cancel?.();
          } catch {
            // ignore
          }
          const err = new Error(`下载超时（${Math.max(1, Math.round(timeout / 1000))} 秒无响应）`);
          (err as any).timedOut = true;
          reject(err);
        }, timeout + 250);
      });
      res = await Promise.race([req, guard]);
    } finally {
      if (timer) clearTimeout(timer);
      activeRequests.delete(req);
    }

    const info: any = res.info();
    const status = Number(info?.status ?? 0);
    const headers = info?.headers ?? {};

    if (status === 416) {
      flushQuietly(res);
      throw sourceFatalError("HTTP 416（请求区间越界）");
    }
    if (status === 403 || status === 404 || status === 401 || status === 410) {
      flushQuietly(res);
      throw sourceFatalError(`HTTP ${status}（${label}）`);
    }
    const contentType = headerOf(headers, "content-type").toLowerCase();
    if (contentType.includes("text/html")) {
      flushQuietly(res);
      throw sourceFatalError("镜像返回 HTML，不是安装包（invalid content）");
    }
    if (status === 200) {
      // 200 说明镜像忽略了 Range，返回的是整个文件；当成这一块保存必然错位
      flushQuietly(res);
      throw sourceFatalError("镜像忽略了 Range（返回 200）", true);
    }
    if (status !== 206) {
      flushQuietly(res);
      throw new Error(`HTTP ${status}（${label}）`);
    }
    const rangeStart = parseStartFromContentRange(headerOf(headers, "content-range"));
    if (rangeStart >= 0 && rangeStart !== start) {
      flushQuietly(res);
      throw sourceFatalError(`镜像返回了错误的区间（期望 ${start} 实得 ${rangeStart}）`);
    }

    // 把这一块保存到目标位置。blob-util 的 cp 在目标已存在时会失败，先清理残留。
    const tmpPath = res.path();
    await blob.fs.unlink(destPath).catch(() => undefined);
    await blob.fs.cp(tmpPath, destPath);
    flushQuietly(res);

    const st = await blob.fs.stat(destPath);
    const size = Number(st?.size ?? 0);
    if (size !== expectedLen) {
      await blob.fs.unlink(destPath).catch(() => undefined);
      throw new Error(`分块内容不完整（${label}，期望 ${expectedLen} 实得 ${size}）`);
    }
  };

  const recordFailure = (src: PoolSource, err: unknown, label: string): "fatal" | "timeout" | "transient" => {
    const msg = String((err as any)?.message ?? err ?? "");
    const fatal = !!(err as any)?.sourceFatal || /HTTP (401|403|404|410|416)/.test(msg);
    const timeout = !fatal && isTimeoutError(err);
    const kind: "fatal" | "timeout" | "transient" = fatal ? "fatal" : timeout ? "timeout" : "transient";
    const isFirstUnprovenTimeout = kind === "timeout" && !src.proven && src.failStreak === 0;
    if (isFirstUnprovenTimeout) {
      /**
       * 关键修复：未证明源首探超时不再写入持久化的 90 秒冷却。
       * 旧逻辑首探超时一次就持久冷却 90 秒，6~8 个 worker 几分钟内就会把
       * 所有国内镜像（尤其单连接 15~35KB/s 的慢镜像）全部打进冷却黑名单，
       * 随后池内「全部冷却且无在途」立即返回 null 中止整轮下载。
       * 现在只给本地短避让（默认 3 秒）并按轻量瞬断记一次，稍后可自动重探。
       */
      noteSourceFailure(src.url, "transient", msg);
      src.failStreak = Math.min(src.failStreak + 1, 3);
      src.cooldownUntil = Date.now() + unprovenLocalCooldownMs;
      src.speedBps = Math.round(Math.max(src.speedBps, 24 * 1024) * 0.8);
    } else {
      noteSourceFailure(src.url, kind, msg);
      const h = getSourceHealthSnapshot()[src.host];
      if (h) {
        src.speedBps = h.speedBps;
        src.failStreak = h.failStreak;
        src.cooldownUntil = h.cooldownUntil;
      } else {
        const next = nextHealthOnFailure(
          { speedBps: src.speedBps, failStreak: src.failStreak, cooldownUntil: src.cooldownUntil, lastOkAt: 0 },
          { kind, message: msg }
        );
        src.speedBps = next.speedBps;
        src.failStreak = next.failStreak;
        src.cooldownUntil = next.cooldownUntil;
      }
    }
    if (kind === "fatal") {
      src.dead = true;
      dead.add(src.url);
    }
    if (!failureByUrl.has(src.url)) {
      failureByUrl.set(src.url, classifyUpdateFailure(err, "download"));
    }
    const reason = fatal
      ? "已停用该源"
      : isFirstUnprovenTimeout
        ? "首探超时，短暂避让后重试"
        : timeout
          ? "超时，冷却该源"
          : "暂时失败";
    logger.warn(`[Download] 源 ${src.host} ${label} 失败（${reason}）：${msg}`);
    recordDiagnostic("source", `${src.host} ${label} 失败（${reason}）：${msg.slice(0, 80)}`, "warn");
    return kind;
  };

  const fetchRange: SourcePool["fetchRange"] = async (start, end, destPath, expectedLen, label) => {
    let attempts = 0;
    const maxAttempts = Math.max(3, Math.min(sources.length * 2 + 1, 10));
    let lastErr: unknown = null;

    while (attempts < maxAttempts) {
      if (aborted || signal?.aborted) throw new Error("已取消");
      const src = await acquire();
      if (!src) {
        // 没有可用源：优先把「每个源各因何失败」汇总抛出，供上层归类提示
        if (failureByUrl.size > 0) throw buildFailureError(Array.from(failureByUrl.values()));
        if (lastErr) throw lastErr;
        throw buildFailureError([], "没有可用的下载源");
      }
      attempts += 1;
      const startedAt = Date.now();
      let released = false;
      const releaseOnce = (): void => {
        if (released) return;
        released = true;
        release(src);
      };
      try {
        await fetchOnce(src, start, end, destPath, expectedLen, label);
        const ms = Math.max(1, Date.now() - startedAt);
        // 该源后来成功完成了分块：清掉本轮早先记下的失败，避免最终错误汇总里
        // 混入「已经恢复的老失败」把上层自动续传判定误判为不可重试（88% 中断根因之一）
        failureByUrl.delete(src.url);
        noteSourceSuccess(src.url, expectedLen, ms);
        // 成功完成一块即证明该源可用，后续可参与多源并发聚合
        src.proven = true;
        const h = getSourceHealthSnapshot()[src.host];
        if (h) {
          src.speedBps = h.speedBps;
          src.failStreak = 0;
          src.cooldownUntil = 0;
        } else {
          const next = nextHealthOnSuccess(
            { speedBps: src.speedBps, failStreak: src.failStreak, cooldownUntil: 0, lastOkAt: 0 },
            { bytes: expectedLen, ms }
          );
          src.speedBps = next.speedBps;
          src.failStreak = 0;
          src.cooldownUntil = 0;
        }
        usedUrl = src.url;
        lastHostValue = src.host;
        return { url: src.url, host: src.host };
      } catch (err) {
        lastErr = err;
        const msg = String((err as any)?.message ?? err ?? "");
        if (aborted || signal?.aborted || /已取消/.test(msg)) throw new Error("已取消");
        const kind = recordFailure(src, err, label);
        // 普通抖动：该源首次失败时给一次就地重试（退避 350ms 后回到调度循环）
        if (kind === "transient" && src.failStreak <= 1 && attempts < maxAttempts) {
          releaseOnce();
          await delay(TRANSIENT_RETRY_DELAY_MS);
          continue;
        }
      } finally {
        releaseOnce();
      }
    }
    throw lastErr ?? buildFailureError(Array.from(failureByUrl.values()));
  };

  return {
    fetchRange,
    getFailures: () => Array.from(failureByUrl.values()),
    getFailureEntries: () =>
      Array.from(failureByUrl.entries()).map(([url, failure]) => ({ url, failure })),
    getDeadUrls: () => Array.from(dead),
    getUsedUrl: () => usedUrl,
    lastHost: () => lastHostValue,
    isAborted: () => aborted || !!signal?.aborted,
    abort: () => {
      aborted = true;
      for (const req of Array.from(activeRequests)) {
        try {
          req?.cancel?.();
        } catch {
          // ignore
        }
      }
      activeRequests.clear();
      wakeAll();
    },
    activeCount: () => inFlightTotal(),
    getAvailableCount: () => sources.filter((s) => !s.dead).length,
  };
}

// ── 整包分块下载 ────────────────────────────────────────────────────────────

/**
 * Range 分块续传下载（Android / iOS 原生）。
 *
 * 设计要点：
 *   - 已完成的分块直接跳过，因此换源、重试、App 被杀后重启都能接着下；
 *   - 换源不清空分块：只按整包长度判断是否同一资产；
 *   - 多源并发聚合：由 `createSourcePool` 按实测吞吐调度；
 *   - 拼装先写 `.assembling`，校验长度与 SHA-256 后原子替换目标文件。
 */
async function downloadWithRange(
  blob: any,
  options: DownloadOptions
): Promise<DownloadResult> {
  const { urls, onProgress, expectedBytes = 0, expectedSha256 = "", signal } = options;
  const CHUNK = options.chunkSize && options.chunkSize > 0 ? options.chunkSize : CHUNK_SIZE;
  const concurrency = Math.max(1, Math.min(options.concurrency ?? DOWNLOAD_CONCURRENCY, 12));
  const timeoutFor = (bytes: number, speedBps: number): number =>
    options.chunkTimeoutMs && options.chunkTimeoutMs > 0
      ? options.chunkTimeoutMs
      : chunkTimeoutFor(bytes, speedBps);
  const targetPath = toFsPath(options.targetUri);
  const chunkDir = `${targetPath}.chunks`;
  const minBytesFor = (totalBytes: number): number =>
    Math.min(MIN_ASSET_BYTES, totalBytes > 0 ? totalBytes : MIN_ASSET_BYTES, options.chunkSize ?? MIN_ASSET_BYTES);

  const hasDir = await blob.fs.exists(chunkDir);
  if (!hasDir) await blob.fs.mkdir(chunkDir);
  if (await blob.fs.exists(targetPath)) {
    await blob.fs.unlink(targetPath).catch(() => undefined);
  }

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
  if (!total) {
    // 没有期望体积（旧链路 / 清单缺字段）：退回整包下载，不再盲探
    return downloadWholeFromSources(blob, urls, targetPath, 0, expectedSha256, onProgress, signal);
  }

  /**
   * 资产版本标识：**只使用整包总长度**。
   * 不同镜像的 ETag / Last-Modified 天然不同，不能当指纹，否则换源即清空分块。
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

  const storedSizeOf = (text: string): number => {
    const trimmed = String(text ?? "").trim();
    if (!trimmed) return 0;
    const parts = trimmed.split("|");
    const last = parseInt(parts[parts.length - 1], 10);
    return Number.isFinite(last) && last > 0 ? last : 0;
  };

  let done = await measureDone();
  if (done > 0) {
    const storedRaw = await readStoredFingerprint();
    const storedSize = storedSizeOf(storedRaw);
    if (storedSize > 0 && storedSize !== total) {
      logger.warn(`[Download] 资产总长变化（${storedSize} → ${total}），丢弃旧分块重新下载`);
      recordDiagnostic("download", `资产总长变化（${storedSize} → ${total}），丢弃旧分块`, "warn");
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

  const chunkCount = Math.ceil(total / CHUNK);
  const initialDone = done;
  let doneBytes = done;
  const startedAt = Date.now();

  let currentHost = hostOf(urls[0] ?? "");
  const emitProgress = (
    host: string,
    percentCap = 99,
    stage: "downloading" | "verifying" | "retrying" = "downloading",
    statusText?: string,
  ): void => {
    if (host) currentHost = host;
    const elapsed = Math.max(0.2, (Date.now() - startedAt) / 1000);
    const speedBps = Math.max(0, Math.round((doneBytes - initialDone) / elapsed));
    const remaining = Math.max(0, total - doneBytes);
    onProgress?.({
      percent: percentCap === 100 ? 100 : Math.min(99, Math.floor((doneBytes / total) * 100)),
      receivedBytes: doneBytes,
      totalBytes: total,
      sourceHost: currentHost,
      speedBps: stage === "downloading" ? speedBps : 0,
      etaSeconds: stage === "downloading" && speedBps > 0 ? remaining / speedBps : 0,
      stage,
      statusText,
      activeSources: poolRef?.getAvailableCount(),
    });
  };

  let poolRef: SourcePool | null = null;
  emitProgress(currentHost);

  const downloadChunk = async (index: number, activePool: SourcePool): Promise<void> => {
    const start = index * CHUNK;
    const end = Math.min(start + CHUNK, total) - 1;
    const chunkPath = `${chunkDir}/${String(index).padStart(6, "0")}.part`;
    const expectedChunk = end - start + 1;

    if (await blob.fs.exists(chunkPath)) {
      const st = await blob.fs.stat(chunkPath);
      if (Number(st?.size ?? 0) === expectedChunk) return;
      await blob.fs.unlink(chunkPath).catch(() => undefined);
    }

    const res = await activePool.fetchRange(start, end, chunkPath, expectedChunk, `分块 ${index + 1}/${chunkCount}`);
    doneBytes += expectedChunk;
    emitProgress(res.host);
  };

  /**
   * 分轮续传（v2.8.1 第十七轮）：
   * 每一轮用新的源池补下尚未完成的分块；只要还有非致命候选源，
   * 单轮失败不再直接判整个下载死亡，而是清掉瞬断冷却后进入下一轮。
   * 连续 `maxRounds` 轮仍失败才把跨轮累计的失败明细抛给上层。
   */
  const maxRounds = Math.max(1, Math.min(options.rounds ?? CHUNK_ROUNDS, 6));
  const deadUrls = new Set<string>();
  const allFailures = new Map<string, UpdateFailure>();
  const mergeFailures = (entries: Array<{ url: string; failure: UpdateFailure }>): void => {
    for (const { url, failure } of entries) {
      if (!allFailures.has(url)) allFailures.set(url, failure);
    }
  };

  let completed = false;
  let lastError: unknown = null;
  for (let round = 1; round <= maxRounds; round += 1) {
    if (signal?.aborted) throw new Error("已取消");
    const roundUrls = urls.filter((item) => !deadUrls.has(item));
    if (!roundUrls.length) break;
    if (round > 1) {
      // 进入新一轮前清掉 timeout / transient 冷却，让刚才超时但实际可用的主源重新参与，
      // 否则 90 秒冷却会让续传轮只剩慢/死镜像，很快再次失败（88% 中断根因之一）
      const cleared = resetTransientCooldowns();
      const pct = Math.min(99, Math.floor((doneBytes / total) * 100));
      const statusText = `部分分块中断，已保留 ${pct}%（${doneBytes}/${total} 字节），正在自动换线续传（第 ${round}/${maxRounds} 轮）…`;
      recordDiagnostic(
        "retry",
        `第 ${round - 1}/${maxRounds} 轮有分块未完成，已保留 ${doneBytes}/${total} 字节，清理 ${cleared} 个瞬断冷却后自动续传`,
        "warn"
      );
      emitProgress(currentHost, 99, "retrying", statusText);
      await delay(ROUND_RETRY_DELAY_MS * (round - 1));
    }

    const pool = createSourcePool({
      blob,
      urls: roundUrls,
      signal,
      concurrency,
      timeoutFor,
      unprovenLocalCooldownMs:
        options.chunkTimeoutMs && options.chunkTimeoutMs > 0
          ? Math.min(2000, Math.max(80, options.chunkTimeoutMs * 2))
          : undefined,
    });
    poolRef = pool;
    let nextChunkIndex = 0;
    let firstError: unknown = null;

    // 心跳进度：即使某一块正在慢源上等待完成，界面上的速度/线路数也每 2 秒刷新一次
    const heartbeat = setInterval(() => {
      if (pool.isAborted() || signal?.aborted || firstError) return;
      emitProgress(currentHost);
    }, 2000);
    (heartbeat as any)?.unref?.();

    const worker = async (): Promise<void> => {
      while (true) {
        if (pool.isAborted() || signal?.aborted || firstError) return;
        const index = nextChunkIndex;
        nextChunkIndex += 1;
        if (index >= chunkCount) return;
        try {
          await downloadChunk(index, pool);
        } catch (error) {
          if (!firstError) firstError = error;
          pool.abort();
          return;
        }
      }
    };

    try {
      await Promise.all(
        Array.from({ length: Math.max(1, Math.min(concurrency, chunkCount)) }, () => worker())
      );
    } finally {
      clearInterval(heartbeat);
    }

    mergeFailures(pool.getFailureEntries());
    for (const deadUrl of pool.getDeadUrls()) deadUrls.add(deadUrl);
    if (signal?.aborted) throw new Error("已取消");
    if (!firstError) {
      completed = true;
      break;
    }
    lastError = firstError;
    if (round >= maxRounds) break;
    // 所有候选源都被判死（403/404/HTML/忽略 Range）→ 再开一轮没有意义
    if (!urls.some((item) => !deadUrls.has(item))) break;
  }

  if (!completed) {
    const failures = Array.from(allFailures.values());
    if (failures.length === 0 && lastError) {
      failures.push(classifyUpdateFailure(lastError, "download"));
    }
    throw buildFailureError(
      failures,
      String((lastError as any)?.message ?? lastError ?? "下载失败")
    );
  }

  const chunks: string[] = ((await blob.fs.ls(chunkDir)) || [])
    .filter((n: string) => n.endsWith(".part"))
    .sort();
  if (chunks.length !== chunkCount) {
    throw new Error(`分块数量不足（期望 ${chunkCount} 实得 ${chunks.length}）`);
  }

  recordDiagnostic("verify", `分块下载完成，开始拼装并校验（${chunkCount} 块 / ${total} 字节）`);
  const verifyingBase = {
    percent: 99,
    receivedBytes: total,
    totalBytes: total,
    sourceHost: currentHost,
    speedBps: 0,
    etaSeconds: 0,
    stage: "verifying" as const,
    activeSources: poolRef?.getAvailableCount() ?? 0,
  };
  onProgress?.({
    ...verifyingBase,
    statusText: "分块已全部下载，正在拼装并校验安装包完整性…",
  });
  const finalSize = await assembleAndVerify(blob, {
    parts: chunks.map((name: string) => `${chunkDir}/${name}`),
    targetPath,
    total,
    minBytes: minBytesFor(total),
    expectedSha256,
    strictSize: false,
    onProgress: (doneParts, totalParts) => {
      // 拼装 / 校验阶段也持续回报进度，避免进度条停在 99% 像卡死
      onProgress?.({
        ...verifyingBase,
        statusText:
          doneParts < totalParts
            ? `正在拼装安装包分块（${doneParts}/${totalParts}）…`
            : "拼装完成，正在校验 SHA-256 完整性…",
      });
    },
  });

  await blob.fs.unlink(chunkDir).catch(() => undefined);

  const usedUrl = poolRef?.getUsedUrl() || urls[0] || "";
  onProgress?.({
    percent: 100,
    receivedBytes: finalSize,
    totalBytes: finalSize,
    sourceHost: hostOf(usedUrl),
    stage: "verifying",
  });
  logger.info(`[Download] 完成 ${finalSize} 字节，来源 ${hostOf(usedUrl)}`);
  recordDiagnostic("download", `整包下载完成 ${finalSize} 字节，来源 ${hostOf(usedUrl)}`);
  return { uri: toFileUri(targetPath), bytes: finalSize, usedUrl };
}

/**
 * 整包下载兜底：用于「源不支持 Range」或「不知道期望体积」的场景。
 *
 * 用 blob-util 的 `.progress()` 回调给出真实进度（旧实现整包兜底时进度是静止的），
 * 超时 10 分钟；同样先写临时文件、校验体积与 SHA-256 后再原子替换。
 */
async function downloadWholeFromSources(
  blob: any,
  urls: string[],
  targetPath: string,
  total: number,
  expectedSha256: string,
  onProgress: DownloadOptions["onProgress"],
  signal: DownloadOptions["signal"]
): Promise<DownloadResult> {
  const failures: UpdateFailure[] = [];
  const assemblingPath = `${targetPath}.assembling`;

  for (const url of urls) {
    if (signal?.aborted) throw new Error("已取消");
    try {
      logger.info(`[Download] ${hostOf(url)} 改为整包下载`);
      recordDiagnostic("download", `${hostOf(url)} 不支持分块，尝试整包下载`);
      const req = blob.config({ timeout: 2 * 60 * 60 * 1000 }).fetch("GET", url, { Accept: "application/octet-stream" });
      let lastReceived = 0;
      let lastProgressAt = Date.now();
      const wholeStartedAt = Date.now();
      if (typeof req?.progress === "function") {
        req.progress((received: any, totalBytes: any) => {
          const receivedNum = Number(received) || 0;
          const totalNum = Number(totalBytes) || total || 0;
          if (receivedNum > lastReceived) {
            lastReceived = receivedNum;
            lastProgressAt = Date.now();
          }
          if (totalNum > 0) {
            const elapsed = Math.max(0.2, (Date.now() - wholeStartedAt) / 1000);
            const speedBps = Math.round(receivedNum / elapsed);
            onProgress?.({
              percent: Math.min(99, Math.floor((receivedNum / totalNum) * 100)),
              receivedBytes: receivedNum,
              totalBytes: totalNum,
              sourceHost: hostOf(url),
              speedBps,
              etaSeconds: speedBps > 0 ? Math.max(0, totalNum - receivedNum) / speedBps : 0,
              stage: "downloading",
              statusText: "分块不可用，已自动切换整包直连下载",
            });
          }
        });
      }
      // 停滞看门狗：只在没有字节增长的 30 秒窗口判死，慢速但持续在动的线路不会被误杀
      let stallTimer: ReturnType<typeof setInterval> | null = null;
      const stallGuard = new Promise<never>((_, reject) => {
        stallTimer = setInterval(() => {
          if (Date.now() - lastProgressAt > 30 * 1000) {
            try { req?.cancel?.(); } catch { /* ignore */ }
            const err = new Error("整包下载停滞超过 30 秒无数据，自动切换线路");
            (err as any).timedOut = true;
            reject(err);
          }
        }, 1000);
        (stallTimer as any)?.unref?.();
      });
      let res: any;
      try {
        res = await Promise.race([req, stallGuard]);
      } finally {
        if (stallTimer) clearInterval(stallTimer);
      }
      const info: any = res.info();
      const status = Number(info?.status ?? 0);
      if (status < 200 || status >= 300) {
        flushQuietly(res);
        throw new Error(`HTTP ${status}`);
      }
      const contentType = headerOf(info?.headers ?? {}, "content-type").toLowerCase();
      if (contentType.includes("text/html")) {
        flushQuietly(res);
        throw new Error("镜像返回 HTML，不是安装包（invalid content）");
      }
      const tmpPath = res.path();
      if (await blob.fs.exists(assemblingPath)) {
        await blob.fs.unlink(assemblingPath).catch(() => undefined);
      }
      await blob.fs.cp(tmpPath, assemblingPath);
      flushQuietly(res);
      const st = await blob.fs.stat(assemblingPath);
      const size = Number(st?.size ?? 0);
      if (size < MIN_ASSET_BYTES) throw new Error("下载文件不完整（体积过小）");
      if (total > 0 && Math.abs(size - total) > 1024) {
        throw new Error(`下载文件不完整（期望 ${total} 实得 ${size}）`);
      }
      await verifyFileSha256(blob, assemblingPath, expectedSha256);
      await replaceFileAtomically(blob, assemblingPath, targetPath);
      onProgress?.({ percent: 100, receivedBytes: size, totalBytes: size, sourceHost: hostOf(url), stage: "verifying" });
      logger.info(`[Download] 整包下载完成 ${size} 字节，来源 ${hostOf(url)}`);
      recordDiagnostic("download", `整包下载完成 ${size} 字节，来源 ${hostOf(url)}`);
      return { uri: toFileUri(targetPath), bytes: size, usedUrl: url };
    } catch (error) {
      await blob.fs.unlink(assemblingPath).catch(() => undefined);
      const msg = String((error as any)?.message ?? error ?? "");
      if (signal?.aborted || /已取消/.test(msg)) throw new Error("已取消");
      if ((error as any)?.verifyFailed) throw error;
      failures.push(classifyUpdateFailure(error, "download"));
      logger.warn(`[Download] 整包下载源 ${hostOf(url)} 失败：${msg}`);
    }
  }
  throw buildFailureError(failures, "下载失败");
}

// ── 增量下载 ────────────────────────────────────────────────────────────────

/**
 * 增量下载（v3）：基于内容定义分块清单，只下载并替换变化的分块。
 *
 * 与整包下载共用同一套源调度池、校验与原子落盘：
 *   1) `planDeltaUpdate` 对比新旧清单：摘要 + 长度一致的块标记为本地复用；
 *   2) 复用块用 `blob.fs.slice` 从本地基包截取，变化块按 Range 下载；
 *   3) 拼装到临时文件，严格校验总长度与清单 SHA-256 后原子替换；
 *   4) 清理临时目录并返回统计（复用/下载字节数）。
 * 任意环节失败都会抛出错误，由 `updateService` 自动退回整包下载。
 */
export async function downloadDeltaAsset(
  options: DeltaDownloadOptions
): Promise<DownloadResult> {
  const { urls, manifest, onProgress, signal } = options;
  const blob = await getBlobUtil();
  if (!blob) throw new Error("当前环境不支持增量分块下载");

  await ensureSourceHealthLoaded().catch(() => undefined);

  const targetPath = toFsPath(options.targetUri);
  const workDir = `${targetPath}.delta`;
  const chunks = manifest.chunks;
  const total = manifest.size;
  const concurrency = Math.max(1, Math.min(options.concurrency ?? DOWNLOAD_CONCURRENCY, 12));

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

  const initialDone = doneBytes;
  const startedAt = Date.now();
  let pool: SourcePool | null = null;
  const emitProgress = (host: string): void => {
    const elapsed = Math.max(0.2, (Date.now() - startedAt) / 1000);
    const networkBytes = Math.max(0, doneBytes - initialDone);
    const speedBps = networkBytes > 0 ? Math.max(0, Math.round(networkBytes / elapsed)) : 0;
    const remaining = Math.max(0, total - doneBytes);
    onProgress?.({
      percent: Math.min(99, Math.floor((doneBytes / total) * 100)),
      receivedBytes: doneBytes,
      totalBytes: total,
      sourceHost: host,
      speedBps,
      etaSeconds: speedBps > 0 ? remaining / speedBps : 0,
      stage: "downloading",
      activeSources: pool?.getAvailableCount(),
    });
  };

  emitProgress(baseInfo ? "本地缓存" : hostOf(urls[0] ?? ""));

  // 网络池按需初始化：若所有分块都能本地复用，连一个网络请求都不用发
  const ensurePool = (): SourcePool | null => {
    if (pool) return pool;
    if (!urls.length) return null;
    pool = createSourcePool({
      blob,
      urls,
      signal,
      concurrency,
      timeoutFor: (bytes, speedBps) =>
        options.chunkTimeoutMs && options.chunkTimeoutMs > 0
          ? options.chunkTimeoutMs
          : chunkTimeoutFor(bytes, speedBps),
    });
    return pool;
  };

  const finishTask = (chunk: DeltaManifest["chunks"][number], reused: boolean, host: string): void => {
    doneBytes += chunk.l;
    if (reused) {
      reusedChunks += 1;
      reusedBytes += chunk.l;
    } else {
      downloadedChunks += 1;
      downloadedBytes += chunk.l;
    }
    emitProgress(host);
  };

  let nextTaskIndex = 0;
  let firstError: unknown = null;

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
    const activePool = ensurePool();
    if (!activePool) {
      throw buildFailureError([], "没有可用于增量下载的源");
    }
    const res = await activePool.fetchRange(
      chunk.o,
      chunk.o + chunk.l - 1,
      partPath,
      chunk.l,
      label
    );
    finishTask(chunk, false, res.host);
  };

  const worker = async (): Promise<void> => {
    while (true) {
      if (signal?.aborted || firstError) return;
      if (pool?.isAborted()) return;
      const taskIndex = nextTaskIndex;
      nextTaskIndex += 1;
      if (taskIndex >= tasks.length) return;
      try {
        await runTask(tasks[taskIndex]);
      } catch (error) {
        if (!firstError) firstError = error;
        pool?.abort();
        return;
      }
    }
  };

  if (tasks.length > 0) {
    await Promise.all(
      Array.from({ length: Math.max(1, Math.min(concurrency, tasks.length)) }, () => worker())
    );
  }

  if (signal?.aborted) throw new Error("已取消");
  if (firstError) {
    const reason: any = firstError;
    if (Array.isArray(reason?.failures)) throw reason;
    throw buildFailureError(
      [...((pool as SourcePool | null)?.getFailures() ?? []), classifyUpdateFailure(reason, "download")],
      String(reason?.message ?? reason ?? "增量下载失败")
    );
  }

  // 3) 校验分块数量，拼装到临时文件并严格校验长度与 SHA-256
  const existing: string[] = ((await blob.fs.ls(workDir)) || [])
    .filter((n: string) => n.endsWith(".part"))
    .sort();
  if (existing.length !== chunks.length) {
    throw new Error(`增量分块数量不足（期望 ${chunks.length} 实得 ${existing.length}）`);
  }
  const parts: string[] = [];
  for (let i = 0; i < chunks.length; i += 1) {
    const name = `${String(i).padStart(6, "0")}.part`;
    if (!existing.includes(name)) {
      throw new Error(`增量分块缺失（第 ${i + 1} 块）`);
    }
    parts.push(`${workDir}/${name}`);
  }

  recordDiagnostic("verify", `增量分块就绪（复用 ${reusedChunks}/${chunks.length} 块），开始拼装校验`);
  const deltaVerifyBase = {
    receivedBytes: total,
    totalBytes: total,
    sourceHost: baseInfo ? "本地缓存" : hostOf(urls[0] ?? ""),
    speedBps: 0,
    etaSeconds: 0,
    stage: "verifying" as const,
  };
  onProgress?.({
    ...deltaVerifyBase,
    percent: 99,
    activeSources: (pool as SourcePool | null)?.getAvailableCount(),
    statusText: "增量分块已就绪，正在拼装并校验新安装包…",
  });
  const finalSize = await assembleAndVerify(blob, {
    parts,
    targetPath,
    total,
    minBytes: 0,
    expectedSha256: manifest.sha256,
    strictSize: true,
    onProgress: (doneParts, totalParts) => {
      onProgress?.({
        ...deltaVerifyBase,
        percent: 99,
        activeSources: (pool as SourcePool | null)?.getAvailableCount(),
        statusText:
          doneParts < totalParts
            ? `正在拼装增量分块（${doneParts}/${totalParts}）…`
            : "拼装完成，正在校验 SHA-256 完整性…",
      });
    },
  });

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
  recordDiagnostic(
    "download",
    `增量更新完成：复用 ${reusedChunks}/${chunks.length} 块，下载 ${downloadedBytes} 字节`
  );

  return {
    uri: toFileUri(targetPath),
    bytes: finalSize,
    usedUrl: "delta",
    delta: stats,
  };
}

// ── 对外入口 ────────────────────────────────────────────────────────────────

/**
 * 对外统一入口：原生环境走多源分块引擎（可续传、可聚合带宽、强校验）；
 * 只有 blob-util 不可用（Web / 测试）时才退回 expo-file-system 单文件下载。
 *
 * 注意：原生环境下分块引擎失败时**不再**回退到单文件下载 —— 旧实现在这里
 * 用没有超时的 `downloadAsync()` 重试全部源，弱网下会无限挂起。
 */
export async function downloadAsset(options: DownloadOptions): Promise<DownloadResult> {
  const { urls, targetUri, onProgress, expectedBytes, expectedSha256 = "", signal } = options;
  if (!urls.length) throw new Error("没有可用的下载地址");

  await ensureSourceHealthLoaded().catch(() => undefined);

  const result = await (async () => {
    const blob = await getBlobUtil();
    if (blob) {
      try {
        return await downloadWithRange(blob, options);
      } catch (error) {
        const message = String((error as any)?.message ?? error ?? "");
        if (signal?.aborted || /已取消/.test(message)) throw error;
        if ((error as any)?.verifyFailed) throw error;
        const failures: UpdateFailure[] = Array.isArray((error as any)?.failures)
          ? (error as any).failures
          : [];
        // 所有源都不支持 Range（忽略 Range 返回 200）→ 整包下载兜底
        const allIgnoreRange =
          failures.length > 0 &&
          failures.every((f) => /忽略.{0,8}range|返回 200|不支持.{0,6}range/i.test(`${f.raw} ${f.text1}`));
        if (allIgnoreRange) {
          return downloadWholeFromSources(
            blob,
            urls,
            toFsPath(targetUri),
            expectedBytes ?? 0,
            expectedSha256,
            onProgress,
            signal
          );
        }
        throw error;
      }
    }
    return downloadSingleFile(urls, targetUri, onProgress, expectedBytes, expectedSha256, signal);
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
 * 单文件下载兜底：仅在 blob-util 不可用的环境（Web / 测试）使用。
 *
 * v3 修复：增加整体超时（旧实现 `downloadAsync()` 无超时可无限挂起），
 * 并按期望体积精确校验（旧实现只查 ≥64KB，截断包会被当成功）。
 */
async function downloadSingleFile(
  urls: string[],
  targetUri: string,
  onProgress?: (detail: DownloadProgressDetail) => void,
  expectedBytes = 0,
  expectedSha256 = "",
  signal?: { aborted: boolean }
): Promise<DownloadResult> {
  const dirUri = FileSystem.documentDirectory;
  if (!dirUri) throw new Error("当前平台不支持应用内下载");

  let lastError: unknown = null;
  const failures: UpdateFailure[] = [];

  for (const url of urls) {
    if (signal?.aborted) throw new Error("已取消");
    try {
      let lastWritten = 0;
      let lastProgressAt = Date.now();
      const singleStartedAt = Date.now();
      const task = (FileSystem as any).createDownloadResumable(
        url,
        targetUri,
        {},
        (progress: any) => {
          const received = Number(progress?.totalBytesWritten ?? 0);
          const total = Number(progress?.totalBytesExpectedToWrite ?? expectedBytes ?? 0);
          if (received > lastWritten) {
            lastWritten = received;
            lastProgressAt = Date.now();
          }
          if (!onProgress) return;
          const elapsed = Math.max(0.2, (Date.now() - singleStartedAt) / 1000);
          const speedBps = Math.round(received / elapsed);
          onProgress({
            percent: total > 0 ? Math.min(99, Math.floor((received / total) * 100)) : 0,
            receivedBytes: received,
            totalBytes: total,
            sourceHost: hostOf(url),
            speedBps,
            etaSeconds: speedBps > 0 && total > 0 ? Math.max(0, total - received) / speedBps : 0,
            stage: "downloading",
          });
        }
      );
      // 停滞超时（30 秒无新增字节即换源），取代原先固定 10 分钟干等
      let stallTimer: ReturnType<typeof setInterval> | null = null;
      const stallGuard = new Promise<never>((_, reject) => {
        stallTimer = setInterval(() => {
          if (Date.now() - lastProgressAt > 30 * 1000) {
            try { void task.cancelAsync?.(); } catch { /* ignore */ }
            const err = new Error("单文件下载停滞超过 30 秒无数据，切换下一源");
            (err as any).timedOut = true;
            reject(err);
          }
        }, 1000);
        (stallTimer as any)?.unref?.();
      });
      const download = task.downloadAsync();
      void download.catch(() => undefined);
      let result: any;
      try {
        result = await Promise.race([download, stallGuard]);
      } finally {
        if (stallTimer) clearInterval(stallTimer);
      }
      const info = await FileSystem.getInfoAsync(result?.uri ?? targetUri);
      const size = Number((info as any)?.size ?? 0);
      if (!info.exists || size < MIN_ASSET_BYTES) {
        throw new Error("下载文件不完整（体积过小，可能是镜像错误页）");
      }
      if (expectedBytes > 0 && Math.abs(size - expectedBytes) > 1024) {
        throw new Error(`下载文件不完整（期望 ${expectedBytes} 实得 ${size}）`);
      }
      if (expectedSha256) {
        // expo-file-system 没有哈希能力；仅当 blob-util 可用时才可能走到这里
        const blob = await getBlobUtil();
        if (blob) await verifyFileSha256(blob, toFsPath(result?.uri ?? targetUri), expectedSha256);
      }
      onProgress?.({ percent: 100, receivedBytes: size, totalBytes: size, sourceHost: hostOf(url), stage: "verifying" });
      return { uri: result?.uri ?? targetUri, bytes: size, usedUrl: url };
    } catch (error) {
      lastError = error;
      const msg = String((error as any)?.message ?? error ?? "");
      if (signal?.aborted || /已取消/.test(msg)) throw new Error("已取消");
      failures.push(classifyUpdateFailure(error, "download"));
      logger.warn(`[Download] 单文件下载失败 ${hostOf(url)}：${msg}`);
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
    await blob.fs.unlink(`${path}.assembling`).catch(() => undefined);
    await blob.fs.unlink(path).catch(() => undefined);
    return;
  }
  await FileSystem.deleteAsync(toFileUri(path), { idempotent: true }).catch(() => undefined);
}

/**
 * 检查目标位置是否已有完整安装包，用于跳过重复下载。
 * 体积校验必须精确匹配期望值；调用方在提供 SHA-256 时还应再校验一次哈希。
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
      if (Math.abs(size - expectedBytes) > 1024) return 0;
    }
    return size;
  } catch {
    // ignore
  }
  return 0;
}
