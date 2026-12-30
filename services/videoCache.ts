/**
 * 视频播放缓存（原生实现）。
 *
 * 提供两层缓存，接口与 videoCache.web.ts 保持一致：
 *   1. 直链视频（mp4 / mkv / mov ...）：整文件下载到应用私有目录，命中后
 *      以 file:// 播放；带并发去重、失败清理、LRU + 容量配额；
 *   2. 去广告清洗后的播放列表（m3u8 文本）：落盘并持久化索引，同一集再次
 *      播放或预取命中时无需再等网络（也缓存「本集无广告」结论，省一次请求）。
 *
 * 所有对外函数都保证「失败不抛错、返回 null / 0」，缓存任何异常都不应阻断
 * 正常播放流程。
 */
import * as FileSystem from 'expo-file-system';
import AsyncStorage from '@react-native-async-storage/async-storage';
import Logger from '@/utils/Logger';
import { EMPTY_STATS, fetchAndFilterPlaylist } from './hlsAdFilter';
import {
  CachedFilteredPlaylist,
  CachedVideo,
  FILTERED_PLAYLIST_TTL_MS,
  LIVE_PLAYLIST_TTL_MS,
  FilteredPlaylistIndex,
  MIN_VALID_VIDEO_SIZE,
  VideoCacheConfig,
  VideoCacheIndex,
  extractVideoExtension,
  formatQuotaMB,
  isVideoCacheableUrl,
  normalizeVideoCacheConfig,
  resolvePlaylistTtlMs,
  sanitizeCacheFileName,
} from './videoCacheShared';

export * from './videoCacheShared';

const logger = Logger.withTag('VideoCache');

const VIDEO_INDEX_KEY = 'ztv_video_cache_index_v1';
const PLAYLIST_INDEX_KEY = 'ztv_video_cache_playlist_index_v1';
const CONFIG_KEY = 'ztv_video_cache_config_v1';

const VIDEO_DIR_NAME = 'ztv-video-cache/';

// ───────────────────────────── 基础工具 ─────────────────────────────

const getRoot = (): string | null => {
  const base = FileSystem.documentDirectory;
  return base ? `${base}${VIDEO_DIR_NAME}` : null;
};

const getVideoDir = (): string | null => {
  const root = getRoot();
  return root ? `${root}videos/` : null;
};

const getPlaylistDir = (): string | null => {
  const root = getRoot();
  return root ? `${root}playlists/` : null;
};

const ensureDir = async (dir: string | null): Promise<string | null> => {
  if (!dir) return null;
  try {
    const info = await FileSystem.getInfoAsync(dir);
    if (!info.exists) {
      await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
    }
    return dir;
  } catch (error) {
    logger.info(`[VideoCache] ensureDir failed: ${String(error)}`);
    return null;
  }
};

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
  } catch (error) {
    logger.info(`[VideoCache] write index failed: ${String(error)}`);
  }
};

// ───────────────────────────── 配置 ─────────────────────────────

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

/** 仅测试使用：清掉内存里的配置缓存，让下次 load 重新读 AsyncStorage */
export function __resetVideoCacheConfigCache(): void {
  cachedConfig = null;
}

// ───────────────────────────── 直链视频缓存 ─────────────────────────────

const readVideoIndex = (): Promise<VideoCacheIndex> =>
  readJson<VideoCacheIndex>(VIDEO_INDEX_KEY, {});

const writeVideoIndex = (index: VideoCacheIndex): Promise<void> =>
  writeJson(VIDEO_INDEX_KEY, index);

const inFlight = new Map<string, Promise<CachedVideo | null>>();

/** 查询已缓存视频（顺带 LRU 更新最近访问时间；文件丢失时自动清理索引） */
export async function getCachedVideo(key: string): Promise<CachedVideo | null> {
  if (!key) return null;
  const index = await readVideoIndex();
  const entry = index[key];
  if (!entry) return null;
  try {
    const info = await FileSystem.getInfoAsync(entry.uri);
    const size = (info as any).size ?? 0;
    if (!info.exists || size < MIN_VALID_VIDEO_SIZE) {
      delete index[key];
      await writeVideoIndex(index);
      return null;
    }
    entry.size = size;
    entry.lastAccessedAt = Date.now();
    index[key] = entry;
    await writeVideoIndex(index);
    return entry;
  } catch {
    return null;
  }
}

/** 播放入口：命中返回本地 file:// 地址，未命中返回 null */
export async function getCachedVideoUri(key: string): Promise<string | null> {
  const entry = await getCachedVideo(key);
  return entry ? entry.uri : null;
}

/**
 * 下载并缓存一个直链视频。
 *
 * - 非直链（m3u8 / 本地地址）直接返回 null；
 * - 同一 key 并发请求合并为一次下载；
 * - 下载到临时 .part 文件，校验体积后原子改名为正式文件；
 * - 单文件超过配额上限时放弃缓存（避免「缓存一个文件把其它全挤掉」）；
 * - 任何失败都清理临时文件并返回 null，绝不抛错。
 */
export async function cacheVideo(
  key: string,
  url: string,
  options?: { title?: string; onProgress?: (ratio: number) => void }
): Promise<CachedVideo | null> {
  if (!key || !isVideoCacheableUrl(url)) return null;

  const existing = inFlight.get(key);
  if (existing) return existing;

  const task = (async (): Promise<CachedVideo | null> => {
    const config = await loadVideoCacheConfig();
    if (!config.enabled) return null;

    const already = await getCachedVideo(key);
    if (already) return already;

    const dir = await ensureDir(getVideoDir());
    if (!dir) return null;

    const quotaBytes = config.quotaMB * 1024 * 1024;
    const safeKey = sanitizeCacheFileName(key);
    const ext = extractVideoExtension(url);
    const finalUri = `${dir}${safeKey}.${ext}`;
    const tempUri = `${finalUri}.part`;

    try {
      await FileSystem.deleteAsync(tempUri, { idempotent: true });
      const resumable = FileSystem.createDownloadResumable(
        url,
        tempUri,
        {},
        (progress) => {
          const expected = progress.totalBytesExpectedToWrite || 0;
          if (expected > 0) {
            options?.onProgress?.(Math.min(1, progress.totalBytesWritten / expected));
          }
        }
      );
      const result = await resumable.downloadAsync();
      if (!result?.uri) throw new Error('下载未完成');

      const tempInfo = await FileSystem.getInfoAsync(tempUri);
      const size = (tempInfo as any).size ?? 0;
      if (!tempInfo.exists || size < MIN_VALID_VIDEO_SIZE) {
        throw new Error('缓存文件不完整');
      }
      if (size > quotaBytes) {
        // 单个文件比整个缓存配额还大：不缓存，继续走在线播放
        await FileSystem.deleteAsync(tempUri, { idempotent: true });
        logger.info(`[VideoCache] skip oversized file ${(size / 1048576).toFixed(1)}MB > ${formatQuotaMB(config.quotaMB)}`);
        return null;
      }

      await FileSystem.deleteAsync(finalUri, { idempotent: true });
      await FileSystem.moveAsync({ from: tempUri, to: finalUri });
      const finalInfo = await FileSystem.getInfoAsync(finalUri);
      const finalSize = (finalInfo as any).size ?? size;

      const now = Date.now();
      const entry: CachedVideo = {
        key,
        uri: finalUri,
        sourceUrl: url,
        size: finalSize,
        cachedAt: now,
        lastAccessedAt: now,
        title: options?.title,
      };
      const index = await readVideoIndex();
      index[key] = entry;
      await writeVideoIndex(index);
      await pruneVideoCache(config.quotaMB);
      options?.onProgress?.(1);
      logger.info(`[VideoCache] cached ${safeKey}.${ext} (${(finalSize / 1024).toFixed(0)}KB)`);
      return entry;
    } catch (error) {
      try {
        await FileSystem.deleteAsync(tempUri, { idempotent: true });
      } catch {
        /* ignore */
      }
      logger.info(`[VideoCache] cache failed: ${String(error)}`);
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
    try {
      await FileSystem.deleteAsync(entry.uri, { idempotent: true });
    } catch {
      /* ignore */
    }
    delete index[key];
    await writeVideoIndex(index);
  }
}

/** 超出配额时按最近访问时间从旧到新删除（LRU） */
export async function pruneVideoCache(quotaMB?: number): Promise<number> {
  const config = await loadVideoCacheConfig();
  const quota = (quotaMB ?? config.quotaMB) * 1024 * 1024;
  const index = await readVideoIndex();
  let total = Object.values(index).reduce((sum, item) => sum + (item.size || 0), 0);
  let removed = 0;
  if (total > quota) {
    const ordered = Object.values(index).sort(
      (a, b) => (a.lastAccessedAt || a.cachedAt) - (b.lastAccessedAt || b.cachedAt)
    );
    for (const item of ordered) {
      if (total <= quota) break;
      try {
        await FileSystem.deleteAsync(item.uri, { idempotent: true });
      } catch {
        /* ignore */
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

/**
 * 读取某集的清洗后播放列表缓存。
 * 过期 / 文件丢失时自动清理并返回 null（调用方回退到联网清洗）。
 */
export async function getFilteredPlaylist(
  key: string,
  maxAgeMs: number = FILTERED_PLAYLIST_TTL_MS
): Promise<CachedFilteredPlaylist | null> {
  if (!key) return null;
  const index = await readPlaylistIndex();
  const entry = index[key];
  if (!entry) return null;

  // 点播列表按 24h、直播滑窗列表按 60s 过期；避免直播旧分片地址失效导致播放卡顿
  const expired = Date.now() - (entry.cachedAt || 0) > (entry.ttlMs ?? maxAgeMs);
  if (expired) {
    if (entry.file) {
      try {
        await FileSystem.deleteAsync(entry.file, { idempotent: true });
      } catch {
        /* ignore */
      }
    }
    delete index[key];
    await writePlaylistIndex(index);
    return null;
  }

  if (entry.changed) {
    if (!entry.file) {
      delete index[key];
      await writePlaylistIndex(index);
      return null;
    }
    try {
      const info = await FileSystem.getInfoAsync(entry.file);
      if (!info.exists) {
        delete index[key];
        await writePlaylistIndex(index);
        return null;
      }
    } catch {
      return null;
    }
  }

  entry.lastAccessedAt = Date.now();
  index[key] = entry;
  await writePlaylistIndex(index);
  return { ...entry, uri: entry.file };
}

export interface SaveFilteredPlaylistInput {
  sourceUrl: string;
  stats: CachedFilteredPlaylist['stats'];
  kind: CachedFilteredPlaylist['kind'];
  changed: boolean;
  text?: string;
  /** 未改写广告时也把 m3u8 落盘（真正的本地播放列表缓存，切集/重播零等待） */
  cachePlain?: boolean;
  /** 该条目的实际 TTL；缺省按 FILTERED_PLAYLIST_TTL_MS */
  ttlMs?: number;
}

/**
 * 保存清洗 / 缓存结果。
 * - changed=true：把改写后的 m3u8 写入本地文件，返回 file:// 地址；
 * - changed=false 且 cachePlain=true：把原始 m3u8 落盘，命中后同样本地秒开；
 * - changed=false 且未指定 cachePlain：只记录「无广告」结论，返回 null（兼容旧语义）。
 */
export async function saveFilteredPlaylist(
  key: string,
  input: SaveFilteredPlaylistInput
): Promise<string | null> {
  if (!key) return null;
  try {
    const index = await readPlaylistIndex();
    const now = Date.now();
    let file: string | undefined;
    const shouldCacheFile = input.changed || (input.cachePlain === true && !!input.text);

    if (shouldCacheFile) {
      if (!input.text) return null;
      const dir = await ensureDir(getPlaylistDir());
      if (!dir) return null;
      file = `${dir}adfilter_${sanitizeCacheFileName(key)}.m3u8`;
      await FileSystem.writeAsStringAsync(file, input.text);
    } else {
      // 无广告且未要求落盘：清掉之前可能残留的旧文件
      const previous = index[key];
      if (previous?.file) {
        try {
          await FileSystem.deleteAsync(previous.file, { idempotent: true });
        } catch {
          /* ignore */
        }
      }
    }

    const entry: CachedFilteredPlaylist = {
      key,
      file,
      uri: file,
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
    return file ?? null;
  } catch (error) {
    logger.info(`[VideoCache] save playlist failed: ${String(error)}`);
    return null;
  }
}

export async function removeFilteredPlaylist(key: string): Promise<void> {
  if (!key) return;
  const index = await readPlaylistIndex();
  const entry = index[key];
  if (!entry) return;
  if (entry.file) {
    try {
      await FileSystem.deleteAsync(entry.file, { idempotent: true });
    } catch {
      /* ignore */
    }
  }
  delete index[key];
  await writePlaylistIndex(index);
}

export interface PrefetchPlaylistOptions {
  timeoutMs?: number;
  /** 是否执行去广告清洗；false 时只做 m3u8 本地缓存（去广告关闭也要能预取） */
  adBlock?: boolean;
  /** 未改写时也落盘本地 m3u8；缺省在 adBlock=false 时自动开启 */
  cachePlain?: boolean;
}

/**
 * 后台预取某集的播放列表（清洗或纯缓存）：缓存命中直接返回，否则拉取并落盘。
 * 供观看当前集时预取下一集使用，失败静默忽略（不影响当前播放）。
 */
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
    file: uri ?? undefined,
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

/**
 * 清空清洗后播放列表的本地缓存。
 * 同时兼容清理旧版 hlsAdFilter 落在 cacheDirectory 的 adfilter_*.m3u8 文件。
 */
export async function clearFilteredPlaylistCache(): Promise<void> {
  try {
    const index = await readPlaylistIndex();
    await Promise.all(
      Object.values(index).map(async (entry) => {
        if (entry.file) {
          try {
            await FileSystem.deleteAsync(entry.file, { idempotent: true });
          } catch {
            /* ignore */
          }
        }
      })
    );
    await writePlaylistIndex({});
    const dir = getPlaylistDir();
    if (dir) {
      await FileSystem.deleteAsync(dir, { idempotent: true });
    }
  } catch (error) {
    logger.info(`[VideoCache] clear playlist cache failed: ${String(error)}`);
  }
}

/** 清空全部视频缓存（直链视频 + 播放列表），保留用户配置 */
export async function clearVideoCache(): Promise<void> {
  try {
    const index = await readVideoIndex();
    await Promise.all(
      Object.values(index).map(async (entry) => {
        try {
          await FileSystem.deleteAsync(entry.uri, { idempotent: true });
        } catch {
          /* ignore */
        }
      })
    );
    await writeVideoIndex({});
    await clearFilteredPlaylistCache();
    const root = getRoot();
    if (root) {
      // 递归删除残留的临时 .part 与空目录
      await FileSystem.deleteAsync(root, { idempotent: true });
    }
  } catch (error) {
    logger.info(`[VideoCache] clear cache failed: ${String(error)}`);
  }
}
