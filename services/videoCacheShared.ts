/**
 * 视频播放缓存 —— 原生 / Web 共用的类型与纯函数。
 *
 * 为什么要做视频缓存
 * ------------------
 * 1. 点播每次切集 / 重进都是冷启动：没有预取，也没有已清洗播放列表的复用，
 *    弱网下起播慢、播放中容易缓冲卡顿；
 * 2. 去广告开启时每集都要重新拉取并清洗 m3u8，清洗期间播放器被暂缓挂载，
 *    切集会有明显黑屏等待；
 * 3. 直链视频（mp4 等）重复观看时每次都从头下载，浪费带宽。
 *
 * 因此这里提供两层缓存：
 *   - 播放列表缓存：清洗后的 m3u8 文本落盘并按集复用（同时缓存「无广告」结论），
 *     命中后无需再等网络；观看时还能后台预取下一集；
 *   - 直链视频缓存：mp4 / mkv 等完整文件下载到应用私有目录，命中后直接播放
 *     file:// 本地文件；LRU + 容量配额管理，可在设置页开关 / 清理。
 *
 * HLS 的分片不做整文件缓存（原生播放器直接消费远端 m3u8，JS 无法拦截分片请求，
 * 强行改本地代理反而会引入新的卡顿点），因此 m3u8 只缓存播放列表本身。
 */
import type { AdFilterStats, PlaylistKind } from './hlsAdFilter';

export interface VideoCacheConfig {
  /** 是否启用视频缓存（关闭后不再播放本地缓存，也不后台预取） */
  enabled: boolean;
  /** 是否在看当前集时后台预取下一集 */
  preloadNext: boolean;
  /** 直链视频缓存容量上限（MB） */
  quotaMB: number;
}

export const DEFAULT_VIDEO_CACHE_CONFIG: VideoCacheConfig = {
  enabled: true,
  preloadNext: true,
  quotaMB: 512,
};

/** 设置页可选的容量上限（MB） */
export const VIDEO_CACHE_QUOTA_OPTIONS_MB = [512, 1024, 2048, 4096];

export const MIN_VIDEO_CACHE_QUOTA_MB = 128;
export const MAX_VIDEO_CACHE_QUOTA_MB = 16384;
/** 小于该体积的下载视为失败（与收音机离线缓存保持一致） */
export const MIN_VALID_VIDEO_SIZE = 16 * 1024;
/** 清洗后的点播播放列表缓存有效期：24 小时 */
export const FILTERED_PLAYLIST_TTL_MS = 24 * 60 * 60 * 1000;
/** 直播滑窗播放列表（无 #EXT-X-ENDLIST）短期缓存，避免旧分片地址过期导致卡顿 */
export const LIVE_PLAYLIST_TTL_MS = 60 * 1000;

export interface CachedVideo {
  /** 缓存键（source|id|episodeIndex|url 的哈希） */
  key: string;
  /** 本地 file:// 路径（Web 端为源地址，播放时转 blob URL） */
  uri: string;
  sourceUrl: string;
  size: number;
  cachedAt: number;
  lastAccessedAt: number;
  title?: string;
}

export type VideoCacheIndex = Record<string, CachedVideo>;

export interface CachedFilteredPlaylist {
  key: string;
  /** 可交给播放器的地址：原生为本地 m3u8 文件，Web 为 blob URL（读取时生成） */
  uri?: string;
  /** 落盘位置（原生为文件路径，Web 为 Cache API 的键） */
  file?: string;
  sourceUrl: string;
  stats: AdFilterStats;
  kind: PlaylistKind;
  /** 是否真的删掉了广告（false 表示原列表未改写，可配合 cachePlain 直接播本地副本） */
  changed: boolean;
  /** 该条目的实际有效期：点播 24h，直播滑窗 60s */
  ttlMs?: number;
  cachedAt: number;
  lastAccessedAt: number;
}

export type FilteredPlaylistIndex = Record<string, CachedFilteredPlaylist>;

/** 直链视频扩展名（不含 m3u8 / 分片 ts） */
const VIDEO_EXT_RE = /\.(mp4|m4v|mov|mkv|webm|flv|avi|wmv|mpg|mpeg|3gp)(\?|#|$)/i;
const VIDEO_EXT_CAPTURE_RE = /\.(mp4|m4v|mov|mkv|webm|flv|avi|wmv|mpg|mpeg|3gp)(\?|#|$)/i;

/**
 * 这个地址是否适合做「整文件缓存」。
 * 只接受 http(s) 的直链视频；m3u8（HLS）与本地地址都不走这条路径。
 */
export function isVideoCacheableUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  const trimmed = url.trim();
  if (!/^https?:\/\//i.test(trimmed)) return false;
  if (/\.m3u8(\?|#|$)/i.test(trimmed)) return false;
  return VIDEO_EXT_RE.test(trimmed);
}

/** 取出直链视频扩展名，用于给缓存文件保留后缀（部分播放器依赖后缀识别容器） */
export function extractVideoExtension(url: string): string {
  if (!url) return 'mp4';
  const match = url.split('?')[0].split('#')[0].match(VIDEO_EXT_CAPTURE_RE);
  return match ? match[1].toLowerCase() : 'mp4';
}

/** 稳定的缓存键：FNV-1a 32 位，零依赖，且与播放列表缓存键使用不同前缀避免冲突 */
export function buildVideoCacheKey(
  source: string,
  id: string,
  episodeIndex: number,
  url: string
): string {
  return fnv1a(`video|${source}|${id}|${episodeIndex}|${url}`);
}

/** 与 hlsAdFilter.buildCacheKey 相同的哈希算法，但加 playlist 前缀区分用途 */
export function buildVideoPlaylistCacheKey(
  source: string,
  id: string,
  episodeIndex: number,
  url: string
): string {
  return fnv1a(`playlist|${source}|${id}|${episodeIndex}|${url}`);
}

function fnv1a(raw: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < raw.length; i++) {
    hash ^= raw.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/** 规范化配置：补齐默认值并把配额限制在合理区间 */
export function normalizeVideoCacheConfig(
  input?: Partial<VideoCacheConfig> | null
): VideoCacheConfig {
  const merged = { ...DEFAULT_VIDEO_CACHE_CONFIG, ...(input || {}) };
  const quota = Math.round(Number(merged.quotaMB));
  return {
    enabled: merged.enabled !== false,
    preloadNext: merged.preloadNext !== false,
    quotaMB: Number.isFinite(quota)
      ? Math.max(MIN_VIDEO_CACHE_QUOTA_MB, Math.min(MAX_VIDEO_CACHE_QUOTA_MB, quota))
      : DEFAULT_VIDEO_CACHE_CONFIG.quotaMB,
  };
}

/**
 * 按播放列表形态给出缓存有效期：
 * 含 #EXT-X-ENDLIST 的是点播（VOD），分片列表稳定可缓存 24 小时；
 * 直播滑窗列表没有结束标记，分片 URL 随时间滚动，只短期缓存 60 秒，
 * 避免命中过期分片反复缓冲/卡顿。
 */
export function resolvePlaylistTtlMs(text: string): number {
  return /^#EXT-X-ENDLIST\s*$/im.test(text || '')
    ? FILTERED_PLAYLIST_TTL_MS
    : LIVE_PLAYLIST_TTL_MS;
}

/** 用于界面展示的配额文本：>=1024MB 显示 GB */
export function formatQuotaMB(quotaMB: number): string {
  if (quotaMB >= 1024 && quotaMB % 1024 === 0) return `${quotaMB / 1024} GB`;
  return `${quotaMB} MB`;
}

export function sanitizeCacheFileName(key: string): string {
  return key.replace(/[^a-zA-Z0-9_-]/g, '_').slice(-64);
}
