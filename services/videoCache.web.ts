/**
 * 视频播放缓存（Web / PWA 实现）。
 *
 * 浏览器没有 expo-file-system 的私有目录，改用 Cache API 保存：
 *   - 直链视频：整段响应缓存，播放时转成 blob URL 交给 <video>；
 *   - 清洗后的播放列表：文本存进 Cache API，读取时生成 blob URL。
 * 索引存 AsyncStorage（localStorage 适配），对外导出接口与 videoCache.ts 完全一致。
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import Logger from '@/utils/Logger';
import { EMPTY_STATS, fetchAndFilterPlaylist } from './hlsAdFilter';
import {
  CachedFilteredPlaylist,
  CachedVideo,
  FILTERED_PLAYLIST_TTL_MS,
  FilteredPlaylistIndex,
  MIN_VALID_VIDEO_SIZE,
  VideoCacheConfig,
  VideoCacheIndex,
  isVideoCacheableUrl,
  normalizeVideoCacheConfig,
  resolvePlaylistTtlMs,
} from './videoCacheShared';

export * from './videoCacheShared';

const logger = Logger.withTag('VideoCacheWeb');

const VIDEO_INDEX_KEY = 'ztv_video_cache_index_v1';
const PLAYLIST_INDEX_KEY = 'ztv_video_cache_playlist_index_v1';
const CONFIG_KEY = 'ztv_video_cache_config_v1';
const CACHE_NAME = 'ztv-video-cache-v1';
const PLAYLIST_PREFIX = 'playlist:';

const cacheAvailable = (): boolean => typeof caches !== 'undefined';

const readJson = async <T>(key: string, fallback: T): Promise<T> => {
  try {
    const raw = await AsyncStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as T) : fallback;
  } catch {
    return fallback;
  }
};

const writeJson = async (key: string, value: unknown): Promise<void> => {
  try {
    await AsyncStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* ignore */
  }
};

let cachedConfig: VideoCacheConfig | null = null;

export async function loadVideoCacheConfig(): Promise<VideoCacheConfig> {
  if (cachedConfig) return cachedConfig;
  const stored = await readJson<Partial<VideoCacheConfig> | null>(CONFIG_KEY, null);
  cachedConfig = normalizeVideoCacheConfig(stored);
  return cachedConfig;
}

export async function saveVideoCacheConfig(
  patch: Partial<VideoCacheConfig>
): Promise<VideoCacheConfig> {
  const current = await loadVideoCacheConfig();
  const next = normalizeVideoCacheConfig({ ...current, ...patch });
  cachedConfig = next;
  await writeJson(CONFIG_KEY, next);
  return next;
}

export function __resetVideoCacheConfigCache(): void {
  cachedConfig = null;
}

// ───────────────────────────── 直链视频缓存 ─────────────────────────────

const readVideoIndex = (): Promise<VideoCacheIndex> =>
  readJson<VideoCacheIndex>(VIDEO_INDEX_KEY, {});

const writeVideoIndex = (index: VideoCacheIndex): Promise<void> =>
  writeJson(VIDEO_INDEX_KEY, index);

const inFlight = new Map<string, Promise<CachedVideo | null>>();

export async function getCachedVideo(key: string): Promise<CachedVideo | null> {
  if (!key) return null;
  const index = await readVideoIndex();
  const entry = index[key];
  if (!entry || !cacheAvailable()) return null;
  try {
    const cache = await caches.open(CACHE_NAME);
    const response = await cache.match(entry.sourceUrl);
    if (!response) {
      delete index[key];
      await writeVideoIndex(index);
      return null;
    }
    entry.lastAccessedAt = Date.now();
    index[key] = entry;
    await writeVideoIndex(index);
    return entry;
  } catch {
    return null;
  }
}

export async function getCachedVideoUri(key: string): Promise<string | null> {
  const entry = await getCachedVideo(key);
  if (!entry || !cacheAvailable()) return null;
  try {
    const cache = await caches.open(CACHE_NAME);
    const response = await cache.match(entry.sourceUrl);
    if (!response) return null;
    const blob = await response.blob();
    if (blob.size < MIN_VALID_VIDEO_SIZE) return null;
    return URL.createObjectURL(blob);
  } catch {
    return null;
  }
}

export async function cacheVideo(
  key: string,
  url: string,
  options?: { title?: string; onProgress?: (ratio: number) => void }
): Promise<CachedVideo | null> {
  if (!key || !isVideoCacheableUrl(url) || !cacheAvailable()) return null;
  const existing = inFlight.get(key);
  if (existing) return existing;

  const task = (async (): Promise<CachedVideo | null> => {
    const config = await loadVideoCacheConfig();
    if (!config.enabled) return null;
    const already = await getCachedVideo(key);
    if (already) return already;

    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const blob = await response.blob();
      if (blob.size < MIN_VALID_VIDEO_SIZE) throw new Error('缓存文件不完整');
      if (blob.size > config.quotaMB * 1024 * 1024) return null;
      options?.onProgress?.(0.8);
      const cache = await caches.open(CACHE_NAME);
      await cache.put(url, new Response(blob, { headers: { 'Content-Type': blob.type || 'video/mp4' } }));
      const now = Date.now();
      const entry: CachedVideo = {
        key,
        uri: url,
        sourceUrl: url,
        size: blob.size,
        cachedAt: now,
        lastAccessedAt: now,
        title: options?.title,
      };
      const index = await readVideoIndex();
      index[key] = entry;
      await writeVideoIndex(index);
      await pruneVideoCache(config.quotaMB);
      options?.onProgress?.(1);
      return entry;
    } catch (error) {
      logger.info(`[VideoCache] web cache failed: ${String(error)}`);
      return null;
    }
  })().finally(() => {
    inFlight.delete(key);
  });

  inFlight.set(key, task);
  return task;
}

export async function removeCachedVideo(key: string): Promise<void> {
  if (!key) return;
  const index = await readVideoIndex();
  const entry = index[key];
  if (entry) {
    if (cacheAvailable()) {
      try {
        const cache = await caches.open(CACHE_NAME);
        await cache.delete(entry.sourceUrl);
      } catch {
        /* ignore */
      }
    }
    delete index[key];
    await writeVideoIndex(index);
  }
}

export async function pruneVideoCache(quotaMB?: number): Promise<number> {
  const config = await loadVideoCacheConfig();
  const quota = (quotaMB ?? config.quotaMB) * 1024 * 1024;
  const index = await readVideoIndex();
  let total = Object.values(index).reduce((sum, item) => sum + (item.size || 0), 0);
  let removed = 0;
  if (total > quota) {
    const cache = cacheAvailable() ? await caches.open(CACHE_NAME) : null;
    const ordered = Object.values(index).sort(
      (a, b) => (a.lastAccessedAt || a.cachedAt) - (b.lastAccessedAt || b.cachedAt)
    );
    for (const item of ordered) {
      if (total <= quota) break;
      if (cache) {
        try {
          await cache.delete(item.sourceUrl);
        } catch {
          /* ignore */
        }
      }
      delete index[item.key];
      total -= item.size || 0;
      removed += 1;
    }
    await writeVideoIndex(index);
  }
  return removed;
}

export async function getVideoCacheStats(): Promise<{ count: number; usageMB: number }> {
  const index = await readVideoIndex();
  const values = Object.values(index);
  const total = values.reduce((sum, item) => sum + (item.size || 0), 0);
  return { count: values.length, usageMB: total / (1024 * 1024) };
}

export async function getVideoCacheUsageMB(): Promise<number> {
  return (await getVideoCacheStats()).usageMB;
}

// ───────────────────────────── 去广告播放列表缓存 ─────────────────────────────

const readPlaylistIndex = (): Promise<FilteredPlaylistIndex> =>
  readJson<FilteredPlaylistIndex>(PLAYLIST_INDEX_KEY, {});

const writePlaylistIndex = (index: FilteredPlaylistIndex): Promise<void> =>
  writeJson(PLAYLIST_INDEX_KEY, index);

const playlistCacheKey = (key: string): string => `${PLAYLIST_PREFIX}${key}`;

const blobUrlFromPlaylistText = (text: string): string | null => {
  try {
    if (typeof Blob === 'undefined' || typeof URL === 'undefined' || !URL.createObjectURL) {
      return null;
    }
    return URL.createObjectURL(new Blob([text], { type: 'application/vnd.apple.mpegurl' }));
  } catch {
    return null;
  }
};

export async function getFilteredPlaylist(
  key: string,
  maxAgeMs: number = FILTERED_PLAYLIST_TTL_MS
): Promise<CachedFilteredPlaylist | null> {
  if (!key) return null;
  const index = await readPlaylistIndex();
  const entry = index[key];
  if (!entry) return null;

  if (Date.now() - (entry.cachedAt || 0) > (entry.ttlMs ?? maxAgeMs)) {
    if (entry.changed && cacheAvailable()) {
      try {
        const cache = await caches.open(CACHE_NAME);
        await cache.delete(playlistCacheKey(key));
      } catch {
        /* ignore */
      }
    }
    delete index[key];
    await writePlaylistIndex(index);
    return null;
  }

  let uri: string | undefined;
  if (entry.changed) {
    if (!cacheAvailable()) return null;
    try {
      const cache = await caches.open(CACHE_NAME);
      const response = await cache.match(playlistCacheKey(key));
      if (!response) {
        delete index[key];
        await writePlaylistIndex(index);
        return null;
      }
      uri = blobUrlFromPlaylistText(await response.text()) ?? undefined;
    } catch {
      return null;
    }
    if (!uri) return null;
  }

  entry.lastAccessedAt = Date.now();
  index[key] = entry;
  await writePlaylistIndex(index);
  return { ...entry, uri };
}

export interface SaveFilteredPlaylistInput {
  sourceUrl: string;
  stats: CachedFilteredPlaylist['stats'];
  kind: CachedFilteredPlaylist['kind'];
  changed: boolean;
  text?: string;
  /** 未改写广告时也把 m3u8 存入 Cache API（切集/重播零等待） */
  cachePlain?: boolean;
  /** 该条目的实际 TTL；缺省按 FILTERED_PLAYLIST_TTL_MS */
  ttlMs?: number;
}

export async function saveFilteredPlaylist(
  key: string,
  input: SaveFilteredPlaylistInput
): Promise<string | null> {
  if (!key) return null;
  try {
    const index = await readPlaylistIndex();
    const now = Date.now();
    let file: string | undefined;
    let uri: string | undefined;
    const shouldCacheFile = input.changed || (input.cachePlain === true && !!input.text);
    if (shouldCacheFile) {
      if (!input.text || !cacheAvailable()) return null;
      const cache = await caches.open(CACHE_NAME);
      file = playlistCacheKey(key);
      await cache.put(
        file,
        new Response(input.text, {
          headers: { 'Content-Type': 'application/vnd.apple.mpegurl' },
        })
      );
      uri = blobUrlFromPlaylistText(input.text) ?? undefined;
      if (!uri) return null;
    } else if (cacheAvailable()) {
      try {
        const cache = await caches.open(CACHE_NAME);
        await cache.delete(playlistCacheKey(key));
      } catch {
        /* ignore */
      }
    }

    const entry: CachedFilteredPlaylist = {
      key,
      file,
      uri,
      sourceUrl: input.sourceUrl,
      stats: input.stats,
      kind: input.kind,
      changed: input.changed,
      ttlMs: input.ttlMs,
      cachedAt: now,
      lastAccessedAt: now,
    };
    index[key] = entry;
    await writePlaylistIndex(index);
    return uri ?? null;
  } catch (error) {
    logger.info(`[VideoCache] web save playlist failed: ${String(error)}`);
    return null;
  }
}

export async function removeFilteredPlaylist(key: string): Promise<void> {
  if (!key) return;
  const index = await readPlaylistIndex();
  const entry = index[key];
  if (!entry) return;
  if (entry.changed && cacheAvailable()) {
    try {
      const cache = await caches.open(CACHE_NAME);
      await cache.delete(playlistCacheKey(key));
    } catch {
      /* ignore */
    }
  }
  delete index[key];
  await writePlaylistIndex(index);
}

export interface PrefetchPlaylistOptions {
  timeoutMs?: number;
  /** 是否执行去广告清洗；false 时只做 m3u8 本地缓存 */
  adBlock?: boolean;
  /** 未改写时也落盘本地 m3u8；缺省在 adBlock=false 时自动开启 */
  cachePlain?: boolean;
}

export async function prefetchFilteredPlaylist(
  url: string,
  key: string,
  timeoutMsOrOptions: number | PrefetchPlaylistOptions = 6000
): Promise<CachedFilteredPlaylist | null> {
  if (!url || !key) return null;
  if (!/\.m3u8(\?|#|$)/i.test(url)) return null;
  const options: PrefetchPlaylistOptions =
    typeof timeoutMsOrOptions === 'number'
      ? { timeoutMs: timeoutMsOrOptions }
      : timeoutMsOrOptions || {};
  const timeoutMs = options.timeoutMs ?? 6000;
  const adBlock = options.adBlock !== false;
  const cachePlain = options.cachePlain ?? !adBlock;

  const existing = await getFilteredPlaylist(key);
  if (existing) return existing;

  let text: string | undefined;
  let stats: CachedFilteredPlaylist['stats'] = { ...EMPTY_STATS };
  let kind: CachedFilteredPlaylist['kind'] = 'media';
  let changed = false;

  if (adBlock) {
    const result = await fetchAndFilterPlaylist(url, timeoutMs);
    if (!result) return null;
    text = result.text;
    stats = result.stats;
    kind = result.kind;
    changed = result.stats.changed;
  } else {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(url, { signal: controller.signal });
      if (!response.ok) return null;
      const body = await response.text();
      if (!/^#EXTM3U/i.test(body.trimStart())) return null;
      text = body;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  const ttlMs = resolvePlaylistTtlMs(text || '');
  const uri = await saveFilteredPlaylist(key, {
    sourceUrl: url,
    stats,
    kind,
    changed,
    text: changed || cachePlain ? text : undefined,
    cachePlain,
    ttlMs,
  });
  return {
    key,
    file: changed || cachePlain ? playlistCacheKey(key) : undefined,
    uri: uri ?? undefined,
    sourceUrl: url,
    stats,
    kind,
    changed,
    ttlMs,
    cachedAt: Date.now(),
    lastAccessedAt: Date.now(),
  };
}

export async function clearFilteredPlaylistCache(): Promise<void> {
  try {
    const index = await readPlaylistIndex();
    if (cacheAvailable()) {
      const cache = await caches.open(CACHE_NAME);
      await Promise.all(
        Object.keys(index).map(async (key) => {
          try {
            await cache.delete(playlistCacheKey(key));
          } catch {
            /* ignore */
          }
        })
      );
    }
    await writePlaylistIndex({});
  } catch (error) {
    logger.info(`[VideoCache] web clear playlist cache failed: ${String(error)}`);
  }
}

export async function clearVideoCache(): Promise<void> {
  try {
    await writeVideoIndex({});
    await writePlaylistIndex({});
    if (cacheAvailable()) {
      await caches.delete(CACHE_NAME);
    }
  } catch (error) {
    logger.info(`[VideoCache] web clear cache failed: ${String(error)}`);
  }
}
