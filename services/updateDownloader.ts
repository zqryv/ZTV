/**
 * 安装包下载引擎（v2.7.0 国内网络更新优化）。
 *
 * 为什么重写这一层
 * ----------------
 * 旧实现用 `expo-file-system` 的 `createDownloadResumable`：
 *  - 它的 `resumeData` 只有 iOS 提供，Android 恒为空 —— 也就是**Android 上从未
 *    真正续传过**，每次换源都从 0 开始。国内 70MB 的 APK 在 70KB/s 的镜像上
 *    需要约 17 分钟，中途被踢一次就前功尽弃；
 *  - 超时只能整体 abort，无法「保留已下载字节」；
 *  - 无法在下载前用 HEAD 探测源是否可用，只能靠失败后重试来发现死源。
 *
 * 新实现基于 `react-native-blob-util`（已在依赖中，原生 OkHttp / NSURLSession），
 * 采用**分块 Range 续传**：
 *   - 每块 1MB 发一个带 `Range` 的请求，写入独立的 chunk 文件；
 *   - 成功一块就把进度落盘（记录已完成块），中断后能从断点继续；
 *   - 换源时保留已完成块，只重下失败的那一块 —— 这是国内弱网下最关键的能力；
 *   - 每块独立超时，避免「一个死连接卡死整个下载」。
 *
 * 每块 1MB 是在「请求次数」和「单次失败损失」之间的折中：70MB 约 70 次请求，
 * 单次失败最多损失 1MB（约 15 秒），而更大分块会让弱网下损失变大。
 *
 * Web / 测试环境（`react-native-blob-util` 为空实现）自动退回 `expo-file-system`，
 * 保证行为不退化。
 */
import * as FileSystem from "expo-file-system";
import Logger from "@/utils/Logger";
import { classifyUpdateFailure, UpdateFailure } from "@/utils/updateErrors";

const logger = Logger.withTag("UpdateDownloader");

/**
 * 分块大小。写成可配置是为了让测试用小值，避免真的去下 1MB。
 *
 * 为什么从 1MB 降到 512KB：单块超时是「一个死连接最多卡多久」的上限。
 * 国内镜像常见 10~80KB/s，1MB 一块在 12KB/s 时要 85 秒，用户会先以为
 * 「卡住了」；512KB 把最坏等待砍半，代价只是请求数从 67 次变 134 次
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

/** 开下前并发探测候选源的最长等待：按响应延迟把最快的国内镜像排到最前 */
const PROBE_TIMEOUT_MS = 3000;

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
  /** 当前正在使用的源（镜像域名），用于在界面上显示「正在用 X 下载」 */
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

export interface DownloadResult {
  uri: string;
  bytes: number;
  /** 实际成功的源，便于记录「哪个镜像可用」 */
  usedUrl: string;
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

/**
 * 用 Range 请求探测前 1 字节，确认：
 *   1) 源确实可下载（不是 HTML 错误页）；
 *   2) 拿到整包总长度；
 *   3) 是否支持 Range（支持才能续传）。
 *
 * 探测只下 1 字节，代价极小，但能在真正开下前排除掉死源，
 * 避免用户对着 0% 干等 45 秒才发现这个源根本不通。
 */
async function probeSource(
  blob: any,
  url: string,
  signal?: { aborted: boolean },
  timeoutMs = 12000
): Promise<{ total: number; rangeSupported: boolean; headers: any }> {
  if (signal?.aborted) throw new Error("已取消");

  const res = await blob
    .config({
      // 探测只取 1 字节，正常情况下几百毫秒就回；超时说明这个源已经
      // 从「慢」变成「不通」，早点判死才能尽快切到下一个源。
      timeout: timeoutMs,
    })
    .fetch("GET", url, { Range: "bytes=0-0" });

  const info: any = res.info();
  const status = Number(info?.status ?? 0);
  const headers = info?.headers ?? {};

  if (status === 416) {
    // 已经下完了（Range 超出范围），按总长度返回
    flushQuietly(res);
    return { total: parseTotalFromContentRange(headerOf(headers, "content-range")), rangeSupported: true, headers };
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
 * 成功的按延迟从快到慢排，失败的保留原顺序放最后（仍会在主循环里尝试并
 * 记录具体失败原因，用于错误提示）。
 */
async function rankUrlsByLatency(
  blob: any,
  urls: string[],
  signal?: { aborted: boolean }
): Promise<{ url: string; index: number; ms: number; probe: { total: number; rangeSupported: boolean; headers: any } | null }[]> {
  const probed = await Promise.all(
    urls.map(async (url, index) => {
      const startedAt = Date.now();
      try {
        const probe = await probeSource(blob, url, signal, PROBE_TIMEOUT_MS);
        return { url, index, ms: Date.now() - startedAt, probe };
      } catch {
        return { url, index, ms: Number.MAX_SAFE_INTEGER, probe: null };
      }
    })
  );
  return probed.sort((a, b) => a.ms - b.ms || a.index - b.index);
}

/**
 * Range 分块续传下载（Android / iOS 原生）。
 *
 * 设计要点：
 *   - 已完成的分块直接跳过，因此换源、重试、App 被杀后重启都能接着下；
 *   - 每块用完即把临时文件移动/拼接到目标文件，避免磁盘上同时存在多份副本；
 *   - 只要累计字节数达到预期总长，就认为完成，不依赖任何单次请求的成功。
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

  /** 已完成的总字节数 = 已落盘的目标文件大小 + 所有 chunk 大小 */
  const measureDone = async (): Promise<number> => {
    let done = 0;
    if (await blob.fs.exists(targetPath)) {
      const st = await blob.fs.stat(targetPath);
      done += Number(st?.size ?? 0);
    }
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
   * 已完成分块所属的「源特征」。
   *
   * 跨镜像续传有个隐蔽的坑：不同镜像可能缓存了不同时刻的同一个 Release 资产
   * （CDN 回源时间不同），把 A 镜像的前 30MB 和 B 镜像的后 40MB 拼在一起，
   * 字节数完全正确、文件却已损坏，安装时会报「解析包错误」。
   *
   * 因此记录第一块成功时该源的 ETag / Content-Length / Last-Modified 作为指纹；
   * 换源后若指纹不一致，就丢弃已有分块重新下，宁可慢一点也不能装上坏包。
   */
  let chunkFingerprint: string | null = null;

  /**
   * 指纹需要落盘才能跨进程生效。
   *
   * 否则会出现这个场景：用户下到 60% 杀掉 App，第二天重新打开，镜像已经
   * 换成了新版本 —— 内存里没有任何记录，代码只能「相信」磁盘上的旧分块，
   * 拼出一个字节数正确却装不上的包。把指纹写进 chunkDir 里的小文件，
   * 重启后依然能发现不一致并重新下载。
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

  /** 读一次目标文件头部的特征（同时用于校验与续传判定） */
  /**
   * 源特征指纹：ETag + Last-Modified + **整包总长**。
   *
   * 注意第三项必须用 `Content-Range` 里的总长，不能用 `Content-Length` ——
   * 探测请求只取 1 字节，Content-Length 恒为 1，拿它做指纹会让每次比对都
   * 看似「一致」，白白放过真正换版的镜像。
   */
  const fingerprintOf = (info: any, totalBytes: number): string => {
    const headers = info?.headers ?? info ?? {};
    const etag = headerOf(headers, "etag");
    const lastModified = headerOf(headers, "last-modified");
    const len = totalBytes || parseContentLength(headers);
    return [etag, lastModified, len].filter(Boolean).join("|");
  };

  // 先并发探测全部候选源，按延迟从快到慢排序，避免卡在失效 / 慢速镜像上
  const ranked = await rankUrlsByLatency(blob, urls, signal);

  // 依次尝试各源（已按响应速度排序）；同一个源支持多轮（分块级别已能续传）
  for (let urlIndex = 0; urlIndex < ranked.length; urlIndex += 1) {
    const url = ranked[urlIndex].url;
    if (signal?.aborted) throw new Error("已取消");

    try {
      // 探测阶段已成功的源直接复用结果；失败的源在主循环里重试一次，
      // 以拿到具体失败原因（HTML 拦截 / 超时 / 连接失败）用于错误提示。
      const probe = ranked[urlIndex].probe ?? (await probeSource(blob, url, signal, 8000));
      if (!total && probe.total) total = probe.total;

      if (!probe.rangeSupported) {
        // 极少见：源不支持 Range。退化为整包单次请求（仍然限时 + 校验）
        logger.info(`[Download] ${hostOf(url)} 不支持 Range，改为整包下载`);
        const res = await blob.config({ timeout: CHUNK_TIMEOUT_MS * 4 }).fetch("GET", url, {
          // 不加 Range，直接整包
        });
        const info: any = res.info();
        const status = Number(info?.status ?? 0);
        if (status < 200 || status >= 300) throw new Error(`HTTP ${status}`);
        const filePath = res.path();
        // cp 目标已存在会失败，先清掉旧文件
        if (await blob.fs.exists(targetPath)) {
          await blob.fs.unlink(targetPath).catch(() => undefined);
        }
        await blob.fs.cp(filePath, targetPath);
        try {
          res.flush?.();
        } catch {
          // ignore
        }
        const st = await blob.fs.stat(targetPath);
        const size = Number(st?.size ?? 0);
        if (size < minBytesFor(total || size)) throw new Error("下载文件不完整（体积过小）");
        onProgress?.({ percent: 100, receivedBytes: size, totalBytes: size, sourceHost: hostOf(url) });
        return { uri: toFileUri(targetPath), bytes: size, usedUrl: url };
      }

      // 先确定总量，才能算分块数
      if (!total) {
        total = probe.total;
      }
      if (!total) throw new Error("无法获取安装包大小");

      const chunkCount = Math.ceil(total / CHUNK);
      let done = await measureDone();

      // 已有分块时，确认当前源与续传内容是否同源同版本
      if (done > 0) {
        // 探测响应头已经包含 ETag / Last-Modified / 总长，直接复用，少发一次请求
        const currentFp = fingerprintOf(probe.headers, total);
        // 内存里没有基准时，先看上次运行落盘的记录（跨 App 重启生效）
        if (chunkFingerprint === null) {
          const stored = await readStoredFingerprint();
          if (stored) chunkFingerprint = stored;
        }
        if (chunkFingerprint === null) {
          // 没有任何历史记录：用当前源特征作为基准。
          // 若当前源本身已经变化，后面的拼接校验会兜住这种情况。
          chunkFingerprint = currentFp;
          await writeStoredFingerprint(currentFp);
        } else if (currentFp && chunkFingerprint && currentFp !== chunkFingerprint) {
          logger.warn(
            `[Download] 源特征变化（${chunkFingerprint} → ${currentFp}），丢弃已下分块避免拼出损坏包`
          );
          await blob.fs.unlink(chunkDir).catch(() => undefined);
          await blob.fs.mkdir(chunkDir).catch(() => undefined);
          chunkFingerprint = currentFp;
          await writeStoredFingerprint(currentFp);
          done = 0;
        }
      } else if (chunkFingerprint === null) {
        chunkFingerprint = fingerprintOf(probe.headers, total);
        await writeStoredFingerprint(chunkFingerprint);
      }

      onProgress?.({
        percent: Math.min(99, Math.floor((done / total) * 100)),
        receivedBytes: done,
        totalBytes: total,
        sourceHost: hostOf(url),
      });

      /**
       * 并行下载分块（DOWNLOAD_CONCURRENCY 路）。
       *
       * 每个 worker 领取一个未完成的分块；已完成 / 不完整的残留分块处理方式
       * 与串行版本一致。单块失败会在同源就地重试 2 次（带退避），仍失败则
       * 标记整源失败，其余 worker 在完成当前请求后退出，由外层换下一个源 ——
       * 已下好的分块全部保留用于续传。
       */
      let nextChunkIndex = 0;
      let doneBytes = done;
      let sourceFailed = false;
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

        let lastChunkError: unknown = null;
        let chunkDone = false;

        for (let attempt = 0; attempt <= CHUNK_RETRIES && !chunkDone; attempt += 1) {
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

            // 416：该区间已经越界（通常意味着文件比预期短），换源重探
            if (status === 416) {
              try {
                res.flush?.();
              } catch {
                // ignore
              }
              throw new Error("HTTP 416（请求区间越界）");
            }
            if (status !== 206 && status !== 200) {
              try {
                res.flush?.();
              } catch {
                // ignore
              }
              throw new Error(`HTTP ${status}（分块 ${index + 1}/${chunkCount}）`);
            }

            // 200 说明镜像忽略了 Range，返回的是整个文件。
            // 此时不能当成这一块保存，否则拼接结果必然错位。
            if (status === 200) {
              try {
                res.flush?.();
              } catch {
                // ignore
              }
              throw new Error("镜像忽略了 Range（返回 200）");
            }

            // 把这一块保存到 chunk 目录。
            // 注意：blob-util 的 cp 在目标已存在时会直接失败（不覆盖），
            // 因此先确保该路径不存在，避免"上一轮残留"导致每块都失败。
            const tmpPath = res.path();
            await blob.fs.unlink(chunkPath).catch(() => undefined);
            await blob.fs.cp(tmpPath, chunkPath);
            try {
              res.flush?.();
            } catch {
              // ignore
            }

            const st = await blob.fs.stat(chunkPath);
            const size = Number(st?.size ?? 0);
            if (size !== expectedChunk) {
              await blob.fs.unlink(chunkPath).catch(() => undefined);
              throw new Error(
                `分块内容不完整（第 ${index + 1} 块，期望 ${expectedChunk} 实得 ${size}）`
              );
            }

            chunkDone = true;
          } catch (chunkError) {
            lastChunkError = chunkError;
            await blob.fs.unlink(chunkPath).catch(() => undefined);
            logger.warn(
              `[Download] 第 ${index + 1}/${chunkCount} 块第 ${attempt + 1} 次尝试失败：${String(chunkError)}`
            );
          }
        }

        if (!chunkDone) throw lastChunkError ?? new Error(`分块 ${index + 1} 下载失败`);

        doneBytes += expectedChunk;
        onProgress?.({
          // 留 1% 给最后的拼接与校验，避免停在 100% 却还在写盘
          percent: Math.min(99, Math.floor((doneBytes / total) * 100)),
          receivedBytes: doneBytes,
          totalBytes: total,
          sourceHost: hostOf(url),
        });
      };

      const worker = async (): Promise<void> => {
        while (true) {
          if (signal?.aborted) throw new Error("已取消");
          if (sourceFailed) return;
          const index = nextChunkIndex;
          nextChunkIndex += 1;
          if (index >= chunkCount) return;
          try {
            await downloadChunk(index);
          } catch (error) {
            sourceFailed = true;
            throw error;
          }
        }
      };

      const settled = await Promise.allSettled(
        Array.from({ length: workerCount }, () => worker())
      );
      const failedWorker = settled.find(
        (item): item is PromiseRejectedResult => item.status === "rejected"
      );
      if (failedWorker) throw failedWorker.reason;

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

      onProgress?.({
        percent: 100,
        receivedBytes: finalSize,
        totalBytes: finalSize,
        sourceHost: hostOf(url),
      });

      logger.info(`[Download] 完成 ${finalSize} 字节，来源 ${hostOf(url)}`);
      return { uri: toFileUri(targetPath), bytes: finalSize, usedUrl: url };
    } catch (error) {
      failures.push(classifyUpdateFailure(error, "download"));
      logger.warn(
        `[Download] 源 ${urlIndex + 1}/${ranked.length} (${hostOf(url)}) 失败：${String(error)}`
      );
      // 不删除已完成的 chunk：换源后可以接着用，这是弱网下最重要的资产
    }
  }

  // 全部源都失败
  const err = new Error(
    failures.length
      ? `所有下载源均失败（${failures.map((f) => f.text1).join("；")}）`
      : "下载失败"
  );
  (err as any).failures = failures;
  throw err;
}

/**
 * 对外统一入口：优先用 Range 分块（可续传），环境不支持时退回 expo-file-system。
 */
export async function downloadAsset(options: DownloadOptions): Promise<DownloadResult> {
  const { urls, targetUri, onProgress, expectedBytes, signal } = options;
  if (!urls.length) throw new Error("没有可用的下载地址");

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
