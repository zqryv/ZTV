#!/usr/bin/env node
/* eslint-env node */
/**
 * 增量更新清单：内容定义分块（CDC）公共实现（v2.8.1）。
 *
 * 背景
 * ----
 * 本项目的版本号长期固定为 2.8.1，每次发版只是构建指纹（buildId）变化。
 * 旧更新链路每次都下载完整 APK（约 70MB），用户每次都要重新下整包，
 * 在慢速镜像上极易卡死或失败。
 *
 * 方案
 * ----
 * 1) CI 对构建出的 APK 做「内容定义分块」：切点由内容滚动哈希决定，
 *    因此文件中间插入/修改一段字节时，只有附近的少数分块会变化，
 *    后面的分块能重新对齐并复用；固定大小分块做不到这一点（一处改动
 *    会让后面所有分块错位）。
 * 2) 每个分块记录 `{ o: 偏移, l: 长度, h: sha256 摘要 }`，连同整包大小、
 *    构建指纹一起发布为 `<安装包名>.delta.json`（仅几 KB）。
 * 3) 客户端拿「上次下载的 APK + 它的清单」作为基包，逐分块比对摘要：
 *    - 摘要相同 → 直接从本地基包 `slice` 出来复用，不消耗流量；
 *    - 摘要不同 → 只对这部分分块按范围（Range）请求新安装包的对应字节。
 *    拼装后校验总长度与清单一致，再交给系统安装。
 *
 * 分块算法必须稳定可复现：同一份 APK 在任何机器上必须切出同样的分块，
 * 因此齿轮表用固定种子 xorshift 生成，不依赖随机数。
 */

const crypto = require("crypto");

/** 清单结构版本：后续若调整分块参数需同步升版本，客户端不认识就退回整包更新 */
const SCHEMA = 1;
const ALGO = "cdc-gear-1";

/**
 * 平均分块大小 128KB（掩码 17 位），最小 32KB、最大 256KB。
 * APK 里大部分体积是各 ABI 的原生库，通常整块不变；JS bundle 变化集中，
 * 128KB 粒度可以把「变更范围」控制得更细（改一处只重下附近 1~2 块），
 * 而 70MB 的清单也只有约 20KB。
 */
const AVG_BITS = 17;
const MIN_CHUNK = 32 * 1024;
const MAX_CHUNK = 256 * 1024;
const MASK = (1 << AVG_BITS) - 1;
const HASH_HEX_LEN = 24;

/** 固定种子的齿轮表：跨平台、跨 Node 版本完全一致 */
const GEAR = (() => {
  const table = new Uint32Array(256);
  let state = 0x9e3779b9;
  for (let i = 0; i < 256; i += 1) {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    table[i] = state >>> 0;
  }
  return table;
})();

/** 对一段缓冲计算短摘要（sha256 前 24 位十六进制，96 bit 足以避免碰撞） */
function shortHash(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex").slice(0, HASH_HEX_LEN);
}

/**
 * 把 Buffer 切成内容定义分块。
 * 返回 `{ o, l, h }[]`，`o` 为字节偏移、`l` 为长度、`h` 为内容摘要。
 */
function chunkBuffer(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  const total = buf.length;
  const chunks = [];
  let start = 0;
  while (start < total) {
    const minEnd = Math.min(start + MIN_CHUNK, total);
    const maxEnd = Math.min(start + MAX_CHUNK, total);
    let end = minEnd;
    let hash = 0;
    // 前 MIN_CHUNK 字节不检查切点，避免切出过小的块
    for (let i = minEnd; i < maxEnd; i += 1) {
      hash = (((hash << 1) >>> 0) + GEAR[buf[i]]) >>> 0;
      if ((hash & MASK) === 0) {
        end = i + 1;
        break;
      }
      end = i + 1;
    }
    if (end <= start) end = Math.min(start + MIN_CHUNK, total);
    const slice = buf.subarray(start, end);
    chunks.push({ o: start, l: end - start, h: shortHash(slice) });
    start = end;
  }
  return chunks;
}

/** 组装清单对象（写入 JSON 的最终结构） */
function buildManifest(buffer, meta) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  const chunks = chunkBuffer(buf);
  return {
    schema: SCHEMA,
    algo: ALGO,
    asset: meta.asset,
    version: meta.version,
    buildId: meta.buildId || "",
    builtAt: meta.builtAt || "",
    size: buf.length,
    sha256: crypto.createHash("sha256").update(buf).digest("hex"),
    chunkCount: chunks.length,
    chunks,
  };
}

/**
 * 校验清单是否完整可用（脚本侧与测试共用；客户端还有一份等价 TS 实现）。
 * 要求分块首尾相接、完整覆盖 [0, size)，防止畸形清单让客户端拼出残缺包。
 */
function validateManifest(manifest) {
  if (!manifest || typeof manifest !== "object") return false;
  if (manifest.schema !== SCHEMA) return false;
  if (manifest.algo !== ALGO) return false;
  if (typeof manifest.asset !== "string" || !manifest.asset) return false;
  if (!Number.isFinite(manifest.size) || manifest.size <= 0) return false;
  if (!Array.isArray(manifest.chunks) || manifest.chunks.length === 0) return false;
  let offset = 0;
  for (const chunk of manifest.chunks) {
    if (!chunk || typeof chunk !== "object") return false;
    if (!Number.isInteger(chunk.o) || chunk.o !== offset) return false;
    if (!Number.isInteger(chunk.l) || chunk.l <= 0) return false;
    if (typeof chunk.h !== "string" || chunk.h.length < 8) return false;
    offset += chunk.l;
    if (offset > manifest.size) return false;
  }
  return offset === manifest.size;
}

/** 从清单文件名得到安装包对应的清单名：ZTV-v2.8.1-android.apk -> ZTV-v2.8.1-android.delta.json */
function manifestNameForAsset(assetName) {
  return `${String(assetName).replace(/\.apk$/i, "")}.delta.json`;
}

module.exports = {
  SCHEMA,
  ALGO,
  AVG_BITS,
  MIN_CHUNK,
  MAX_CHUNK,
  chunkBuffer,
  buildManifest,
  validateManifest,
  manifestNameForAsset,
};
