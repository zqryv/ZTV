/**
 * 增量更新清单的解析与差异规划（v2.8.1）。
 *
 * 纯函数层：不触碰网络与文件系统，便于单元测试。
 * 清单由 CI 的 `scripts/writeDeltaManifests.js` 生成，格式见 `scripts/deltaManifest.js`：
 *   {
 *     schema, algo, asset, version, buildId, size, sha256,
 *     chunks: [{ o: 偏移, l: 长度, h: 内容摘要 }]
 *   }
 *
 * 客户端把「上一次下载的 APK + 它的清单」当基包：
 *   - 新清单里摘要与长度都能在基包找到的分块 → 直接复用本地字节；
 *   - 其余分块 → 只按 Range 下载新安装包对应的字节区间。
 * 这样版本号一致（2.8.1 → 2.8.1）时，只下载真正变化的部分。
 */

export const DELTA_SCHEMA = 1;
export const DELTA_ALGO = "cdc-gear-1";
/** 防御畸形清单导致超大循环：单包最多允许 2 万个分块 */
const MAX_DELTA_CHUNKS = 20000;
/** 单包上限 2GB，与下载引擎上限保持一致 */
const MAX_DELTA_BYTES = 2 * 1024 * 1024 * 1024;

export interface DeltaChunk {
  /** 在新安装包中的字节偏移 */
  o: number;
  /** 分块长度（字节） */
  l: number;
  /** 内容摘要（sha256 前 24 位十六进制） */
  h: string;
}

export interface DeltaManifest {
  schema: number;
  algo: string;
  asset: string;
  version: string;
  buildId: string;
  builtAt?: string;
  size: number;
  sha256?: string;
  chunkCount?: number;
  chunks: DeltaChunk[];
}

export interface DeltaManifestExpect {
  asset?: string;
  version?: string;
  buildId?: string;
  size?: number;
}

const isPositiveInt = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value > 0;

/**
 * 解析并校验远端清单。
 *
 * 校验规则刻意严格：分块必须首尾相接、完整覆盖 [0, size)。
 * 任何缺口或重叠都意味着拼出来的 APK 必然损坏，宁可退回整包下载。
 * 返回 null 时调用方应忽略该清单继续尝试其它来源或整包下载。
 */
export function parseDeltaManifest(raw: unknown, expect?: DeltaManifestExpect): DeltaManifest | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  if (record.schema !== DELTA_SCHEMA) return null;
  if (record.algo !== DELTA_ALGO) return null;
  if (typeof record.asset !== "string" || !record.asset) return null;
  if (typeof record.version !== "string" || !record.version) return null;
  if (!isPositiveInt(record.size) || record.size > MAX_DELTA_BYTES) return null;
  if (!Array.isArray(record.chunks) || record.chunks.length === 0) return null;
  if (record.chunks.length > MAX_DELTA_CHUNKS) return null;

  if (expect?.asset && record.asset !== expect.asset) return null;
  if (expect?.version && record.version !== expect.version) return null;
  if (expect?.buildId && typeof record.buildId === "string" && record.buildId && record.buildId !== expect.buildId) {
    return null;
  }
  if (expect?.size && Math.abs(record.size - expect.size) > 1024) return null;

  const chunks: DeltaChunk[] = [];
  let offset = 0;
  for (const item of record.chunks) {
    if (!item || typeof item !== "object") return null;
    const chunk = item as Record<string, unknown>;
    if (!isPositiveInt(chunk.l) || chunk.l > record.size) return null;
    if (typeof chunk.h !== "string" || chunk.h.length < 8) return null;
    if (typeof chunk.o !== "number" || chunk.o !== offset) return null;
    chunks.push({ o: offset, l: chunk.l, h: chunk.h });
    offset += chunk.l;
    if (offset > record.size) return null;
  }
  // 必须严丝合缝覆盖整包
  if (offset !== record.size) return null;

  return {
    schema: DELTA_SCHEMA,
    algo: DELTA_ALGO,
    asset: record.asset,
    version: record.version,
    buildId: typeof record.buildId === "string" ? record.buildId : "",
    builtAt: typeof record.builtAt === "string" ? record.builtAt : undefined,
    size: record.size,
    sha256: typeof record.sha256 === "string" ? record.sha256 : undefined,
    chunkCount: chunks.length,
    chunks,
  };
}

export interface DeltaPlan {
  totalChunks: number;
  totalBytes: number;
  reusedChunks: number;
  reusedBytes: number;
  /** 需要从网络下载的分块下标（升序） */
  downloadChunks: number[];
  downloadBytes: number;
  /** 新分块下标 -> 基包分块下标（本地复制即可） */
  reuseFrom: Map<number, number>;
}

/**
 * 计算从 `base` 升级到 `next` 需要下载哪些分块。
 *
 * 只按「摘要 + 长度」匹配：摘要相同即内容相同，无论它出现在基包的哪个偏移。
 * 同一个基包分块可以服务多个新分块（重复内容如全零块），复制不耗流量。
 */
export function planDeltaUpdate(
  next: DeltaManifest,
  base?: DeltaManifest | null
): DeltaPlan {
  const plan: DeltaPlan = {
    totalChunks: next.chunks.length,
    totalBytes: next.size,
    reusedChunks: 0,
    reusedBytes: 0,
    downloadChunks: [],
    downloadBytes: 0,
    reuseFrom: new Map(),
  };

  const baseIndexByKey = new Map<string, number>();
  if (base && Array.isArray(base.chunks)) {
    for (let i = 0; i < base.chunks.length; i += 1) {
      const chunk = base.chunks[i];
      if (!chunk || !isPositiveInt(chunk.l) || typeof chunk.h !== "string") continue;
      const key = `${chunk.h}:${chunk.l}`;
      if (!baseIndexByKey.has(key)) baseIndexByKey.set(key, i);
    }
  }

  for (let i = 0; i < next.chunks.length; i += 1) {
    const chunk = next.chunks[i];
    const from = baseIndexByKey.get(`${chunk.h}:${chunk.l}`);
    if (from !== undefined) {
      plan.reuseFrom.set(i, from);
      plan.reusedChunks += 1;
      plan.reusedBytes += chunk.l;
    } else {
      plan.downloadChunks.push(i);
      plan.downloadBytes += chunk.l;
    }
  }
  return plan;
}

/** 例：67108864 -> "64.0 MB" */
export function formatDeltaBytes(bytes: number): string {
  const value = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  if (value >= 1024 * 1024 * 1024) return `${(value / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (value >= 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} MB`;
  if (value >= 1024) return `${(value / 1024).toFixed(0)} KB`;
  return `${Math.round(value)} B`;
}
