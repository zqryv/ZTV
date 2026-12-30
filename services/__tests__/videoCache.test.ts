/**
 * 视频播放缓存单元测试（v2.8.1）。
 *
 * 用内存文件系统 + 内存 AsyncStorage 复刻 expo-file-system 的语义，验证：
 *   1) 哪些地址可以整文件缓存（直链视频 vs m3u8 / 本地地址）；
 *   2) 下载成功落盘、去重、过小/失败/超配额时不留下脏文件；
 *   3) LRU 按最近访问时间淘汰；
 *   4) 去广告清洗后的播放列表按集缓存、支持 TTL 过期与无广告结论缓存；
 *   5) 观看时预取下一集播放列表：首次联网清洗、第二次直接命中缓存不再请求。
 *
 * 不访问真实网络，全部逻辑可在 CI 稳定运行。
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as MockedFileSystem from 'expo-file-system';
import {
  __resetVideoCacheConfigCache,
  buildVideoCacheKey,
  buildVideoPlaylistCacheKey,
  cacheVideo,
  clearFilteredPlaylistCache,
  clearVideoCache,
  DEFAULT_VIDEO_CACHE_CONFIG,
  FILTERED_PLAYLIST_TTL_MS,
  LIVE_PLAYLIST_TTL_MS,
  formatQuotaMB,
  resolvePlaylistTtlMs,
  getCachedVideo,
  getCachedVideoUri,
  getFilteredPlaylist,
  getVideoCacheStats,
  isVideoCacheableUrl,
  loadVideoCacheConfig,
  normalizeVideoCacheConfig,
  prefetchFilteredPlaylist,
  pruneVideoCache,
  removeCachedVideo,
  removeFilteredPlaylist,
  saveFilteredPlaylist,
  saveVideoCacheConfig,
} from '@/services/videoCache';

const MB = 1024 * 1024;

jest.mock('expo-file-system', () => {
  const fs = {
    files: new Map<string, number>(),
    texts: new Map<string, string>(),
    dirs: new Set<string>(['file:///docs/']),
    downloadCount: 0,
    nextDownload: { size: 2 * 1024 * 1024, fail: false },
  };
  const dirPrefix = (uri: string) => (uri.endsWith('/') ? uri : `${uri}/`);
  const deleteAny = async (uri: string, opts?: { idempotent?: boolean }) => {
    let removed = false;
    if (fs.files.delete(uri)) removed = true;
    if (fs.texts.delete(uri)) removed = true;
    if (fs.dirs.delete(uri)) removed = true;
    const prefix = dirPrefix(uri);
    for (const key of Array.from(fs.files.keys())) {
      if (key.startsWith(prefix)) {
        fs.files.delete(key);
        removed = true;
      }
    }
    for (const key of Array.from(fs.texts.keys())) {
      if (key.startsWith(prefix)) {
        fs.texts.delete(key);
        removed = true;
      }
    }
    for (const dir of Array.from(fs.dirs)) {
      if (dir === uri || dir.startsWith(prefix)) {
        fs.dirs.delete(dir);
        removed = true;
      }
    }
    if (!removed && !opts?.idempotent) {
      throw new Error(`ENOENT: ${uri}`);
    }
  };
  const ensureParents = (uri: string) => {
    const parts = uri.split('/');
    let acc = '';
    for (let i = 0; i < parts.length - 1; i++) {
      acc += `${parts[i]}/`;
      if (acc && acc !== '/') fs.dirs.add(acc);
    }
  };
  return {
    __esModule: true,
    __fs: fs,
    documentDirectory: 'file:///docs/',
    cacheDirectory: 'file:///cache/',
    getInfoAsync: jest.fn(async (uri: string) => {
      if (fs.files.has(uri)) {
        return { exists: true, uri, size: fs.files.get(uri), isDirectory: false };
      }
      if (fs.texts.has(uri)) {
        const size = Buffer.byteLength(fs.texts.get(uri) || '', 'utf8');
        return { exists: true, uri, size, isDirectory: false };
      }
      if (fs.dirs.has(uri)) {
        return { exists: true, uri, isDirectory: true };
      }
      return { exists: false, uri, isDirectory: false };
    }),
    makeDirectoryAsync: jest.fn(async (uri: string) => {
      ensureParents(uri);
      fs.dirs.add(uri.endsWith('/') ? uri : `${uri}/`);
    }),
    deleteAsync: jest.fn(deleteAny),
    writeAsStringAsync: jest.fn(async (uri: string, text: string) => {
      fs.texts.set(uri, text);
    }),
    moveAsync: jest.fn(async ({ from, to }: { from: string; to: string }) => {
      if (!fs.files.has(from)) throw new Error(`ENOENT: ${from}`);
      fs.files.set(to, fs.files.get(from) as number);
      fs.files.delete(from);
    }),
    createDownloadResumable: jest.fn(
      (
        _url: string,
        fileUri: string,
        _headers: unknown,
        onProgress?: (p: { totalBytesWritten: number; totalBytesExpectedToWrite: number }) => void
      ) => ({
        downloadAsync: async () => {
          fs.downloadCount += 1;
          if (fs.nextDownload.fail) throw new Error('network down');
          const size = fs.nextDownload.size;
          fs.files.set(fileUri, size);
          onProgress?.({ totalBytesWritten: size, totalBytesExpectedToWrite: size });
          return { uri: fileUri, status: 200 };
        },
      })
    ),
  };
});

jest.mock('@react-native-async-storage/async-storage', () => {
  const store = new Map<string, string>();
  return {
    __esModule: true,
    default: {
      getItem: jest.fn(async (key: string) => (store.has(key) ? store.get(key) : null)),
      setItem: jest.fn(async (key: string, value: string) => {
        store.set(key, value);
      }),
      removeItem: jest.fn(async (key: string) => {
        store.delete(key);
      }),
      clear: jest.fn(async () => {
        store.clear();
      }),
      __store: store,
    },
  };
});


const MP4_URL = 'https://cdn.example.com/vod/movie/ep1.mp4?token=abc';
const EP2_URL = 'https://cdn.example.com/vod/movie/ep2.mkv';
const M3U8_URL = 'https://cdn.example.com/vod/movie/index.m3u8';
const KEY = buildVideoCacheKey('sourceA', '42', 0, MP4_URL);
const mockFs = (MockedFileSystem as any).__fs as {
  files: Map<string, number>;
  texts: Map<string, string>;
  dirs: Set<string>;
  downloadCount: number;
  nextDownload: { size: number; fail: boolean };
};

const resetAll = async () => {
  mockFs.files.clear();
  mockFs.texts.clear();
  mockFs.dirs.clear();
  mockFs.dirs.add('file:///docs/');
  mockFs.downloadCount = 0;
  mockFs.nextDownload = { size: 2 * MB, fail: false };
  (AsyncStorage as any).__store.clear();
  __resetVideoCacheConfigCache();
  jest.clearAllMocks();
};

describe('videoCacheShared 纯函数', () => {
  it('只缓存直链视频，m3u8 / 本地地址 / 空地址返回 false', () => {
    expect(isVideoCacheableUrl(MP4_URL)).toBe(true);
    expect(isVideoCacheableUrl(EP2_URL)).toBe(true);
    expect(isVideoCacheableUrl('https://cdn.example.com/a/b.mov#t=1')).toBe(true);
    expect(isVideoCacheableUrl(M3U8_URL)).toBe(false);
    expect(isVideoCacheableUrl('https://cdn.example.com/a/index.m3u8?sign=1')).toBe(false);
    expect(isVideoCacheableUrl('file:///docs/ztv-video-cache/a.mp4')).toBe(false);
    expect(isVideoCacheableUrl('blob:https://example.com/x')).toBe(false);
    expect(isVideoCacheableUrl('')).toBe(false);
    expect(isVideoCacheableUrl(null)).toBe(false);
  });

  it('缓存键稳定且不同集 / 不同用途不冲突', () => {
    expect(buildVideoCacheKey('sourceA', '42', 0, MP4_URL)).toBe(KEY);
    expect(buildVideoCacheKey('sourceA', '42', 1, MP4_URL)).not.toBe(KEY);
    expect(buildVideoCacheKey('sourceA', '42', 0, EP2_URL)).not.toBe(KEY);
    expect(buildVideoCacheKey('sourceA', '42', 0, MP4_URL)).toMatch(/^[0-9a-f]{8}$/);
    expect(buildVideoPlaylistCacheKey('sourceA', '42', 0, M3U8_URL)).not.toBe(
      buildVideoCacheKey('sourceA', '42', 0, M3U8_URL)
    );
  });

  it('配置默认值正确且配额会被收敛到合理区间', () => {
    expect(normalizeVideoCacheConfig(null)).toEqual(DEFAULT_VIDEO_CACHE_CONFIG);
    expect(normalizeVideoCacheConfig({ quotaMB: 10 }).quotaMB).toBe(128);
    expect(normalizeVideoCacheConfig({ quotaMB: 999999 }).quotaMB).toBe(16384);
    expect(normalizeVideoCacheConfig({ quotaMB: 'x' as any }).quotaMB).toBe(512);
    expect(formatQuotaMB(512)).toBe('512 MB');
    expect(formatQuotaMB(1024)).toBe('1 GB');
    expect(formatQuotaMB(2048)).toBe('2 GB');
  });
});

describe('配置持久化', () => {
  beforeEach(resetAll);

  it('默认开启，修改后持久化并重新加载生效', async () => {
    expect(await loadVideoCacheConfig()).toEqual({
      enabled: true,
      preloadNext: true,
      quotaMB: 512,
    });
    await saveVideoCacheConfig({ enabled: false, quotaMB: 2048 });
    __resetVideoCacheConfigCache();
    expect(await loadVideoCacheConfig()).toEqual({
      enabled: false,
      preloadNext: true,
      quotaMB: 2048,
    });
  });
});

describe('直链视频缓存', () => {
  beforeEach(resetAll);

  it('m3u8 不进入整文件缓存', async () => {
    expect(await cacheVideo('k', M3U8_URL)).toBeNull();
    expect(mockFs.downloadCount).toBe(0);
  });

  it('下载成功后可从缓存地址播放，重复请求不再下载', async () => {
    const entry = await cacheVideo(KEY, MP4_URL, { title: '第 1 集' });
    expect(entry).not.toBeNull();
    expect(entry!.uri.endsWith('.mp4')).toBe(true);
    expect(entry!.size).toBe(2 * MB);
    expect(entry!.title).toBe('第 1 集');
    expect(mockFs.downloadCount).toBe(1);
    expect(mockFs.files.has(entry!.uri)).toBe(true);

    expect(await getCachedVideoUri(KEY)).toBe(entry!.uri);
    const again = await cacheVideo(KEY, MP4_URL);
    expect(again?.uri).toBe(entry!.uri);
    expect(mockFs.downloadCount).toBe(1);
    // 不应残留 .part 临时文件
    expect(Array.from(mockFs.files.keys()).some((k) => k.endsWith('.part'))).toBe(false);
  });

  it('下载内容过小视为失败并清理临时文件', async () => {
    mockFs.nextDownload.size = 1024;
    expect(await cacheVideo(KEY, MP4_URL)).toBeNull();
    expect(await getCachedVideoUri(KEY)).toBeNull();
    expect(mockFs.files.size).toBe(0);
  });

  it('下载抛错时返回 null 且不留临时文件', async () => {
    mockFs.nextDownload.fail = true;
    expect(await cacheVideo(KEY, MP4_URL)).toBeNull();
    expect(mockFs.files.size).toBe(0);
    const stats = await getVideoCacheStats();
    expect(stats.count).toBe(0);
  });

  it('单个文件超过配额上限时放弃缓存', async () => {
    await saveVideoCacheConfig({ quotaMB: 128 });
    mockFs.nextDownload.size = 129 * MB;
    expect(await cacheVideo(KEY, MP4_URL)).toBeNull();
    expect(mockFs.files.size).toBe(0);
    expect(await getCachedVideoUri(KEY)).toBeNull();
  });

  it('关闭缓存开关后不再下载', async () => {
    await saveVideoCacheConfig({ enabled: false });
    expect(await cacheVideo(KEY, MP4_URL)).toBeNull();
    expect(mockFs.downloadCount).toBe(0);
  });

  it('同一集并发请求只下载一次', async () => {
    const [a, b] = await Promise.all([
      cacheVideo(KEY, MP4_URL),
      cacheVideo(KEY, MP4_URL),
    ]);
    expect(mockFs.downloadCount).toBe(1);
    expect(a?.uri).toBe(b?.uri);
  });

  it('LRU 淘汰：按最近访问时间删除最久未用的一集', async () => {
    await saveVideoCacheConfig({ quotaMB: 1024 });
    let now = 1000;
    const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => now);

    mockFs.nextDownload.size = 400 * MB;
    await cacheVideo(KEY, MP4_URL);
    now = 2000;
    await cacheVideo('keyB', EP2_URL);
    // 访问 A，使其成为最近使用；B 变成最久未用
    now = 3000;
    expect(await getCachedVideoUri(KEY)).not.toBeNull();
    now = 4000;
    await cacheVideo('keyC', 'https://cdn.example.com/vod/movie/ep3.mp4');

    expect(await getCachedVideoUri(KEY)).not.toBeNull();
    expect(await getCachedVideoUri('keyB')).toBeNull();
    expect(await getCachedVideoUri('keyC')).not.toBeNull();
    const stats = await getVideoCacheStats();
    expect(stats.count).toBe(2);
    expect(stats.usageMB).toBeCloseTo(800, 0);
    nowSpy.mockRestore();
  });

  it('pruneVideoCache 按传入配额清理并返回删除数量', async () => {
    mockFs.nextDownload.size = 100 * MB;
    await cacheVideo('k1', 'https://cdn.example.com/1.mp4');
    await cacheVideo('k2', 'https://cdn.example.com/2.mp4');
    expect((await getVideoCacheStats()).count).toBe(2);
    const removed = await pruneVideoCache(128);
    expect(removed).toBe(1);
    expect((await getVideoCacheStats()).count).toBe(1);
  });

  it('缓存文件丢失时自动清理索引', async () => {
    const entry = await cacheVideo(KEY, MP4_URL);
    expect(entry).not.toBeNull();
    mockFs.files.delete(entry!.uri);
    expect(await getCachedVideo(KEY)).toBeNull();
    expect((await getVideoCacheStats()).count).toBe(0);
  });

  it('removeCachedVideo 与 clearVideoCache 清理文件与统计', async () => {
    const entry = await cacheVideo(KEY, MP4_URL);
    expect(entry).not.toBeNull();
    await removeCachedVideo(KEY);
    expect(await getCachedVideoUri(KEY)).toBeNull();
    expect(mockFs.files.has(entry!.uri)).toBe(false);

    await cacheVideo(KEY, MP4_URL);
    expect((await getVideoCacheStats()).count).toBe(1);
    await clearVideoCache();
    expect((await getVideoCacheStats()).count).toBe(0);
    expect((await getVideoCacheStats()).usageMB).toBe(0);
  });
});

describe('去广告播放列表缓存', () => {
  beforeEach(resetAll);

  it('changed=true 时写入本地 m3u8 并返回可播放地址', async () => {
    const stats = { removedSegments: 2, removedVariants: 0, durationDelta: -12, changed: true };
    const uri = await saveFilteredPlaylist('p1', {
      sourceUrl: M3U8_URL,
      stats,
      kind: 'media',
      changed: true,
      text: '#EXTM3U\n#EXTINF:6,\nhttps://cdn.example.com/seg1.ts\n',
    });
    expect(uri).toBeTruthy();
    expect(uri!.endsWith('.m3u8')).toBe(true);
    expect(mockFs.texts.get(uri!)).toContain('seg1.ts');

    const cached = await getFilteredPlaylist('p1');
    expect(cached).not.toBeNull();
    expect(cached!.uri).toBe(uri);
    expect(cached!.changed).toBe(true);
    expect(cached!.stats.removedSegments).toBe(2);
  });

  it('changed=false 时只缓存无广告结论，不写文件', async () => {
    const stats = { removedSegments: 0, removedVariants: 0, durationDelta: 0, changed: false };
    const uri = await saveFilteredPlaylist('p2', {
      sourceUrl: M3U8_URL,
      stats,
      kind: 'media',
      changed: false,
    });
    expect(uri).toBeNull();
    const cached = await getFilteredPlaylist('p2');
    expect(cached).not.toBeNull();
    expect(cached!.changed).toBe(false);
    expect(cached!.uri).toBeUndefined();
    expect(mockFs.texts.size).toBe(0);
  });

  it('超过有效期后自动过期并删除缓存文件', async () => {
    const nowSpy = jest.spyOn(Date, 'now');
    nowSpy.mockReturnValue(1_000_000);
    const uri = await saveFilteredPlaylist('p3', {
      sourceUrl: M3U8_URL,
      stats: { removedSegments: 1, removedVariants: 0, durationDelta: -6, changed: true },
      kind: 'media',
      changed: true,
      text: '#EXTM3U',
    });
    expect(uri).toBeTruthy();
    expect(await getFilteredPlaylist('p3')).not.toBeNull();

    nowSpy.mockReturnValue(1_000_000 + 25 * 60 * 60 * 1000);
    expect(await getFilteredPlaylist('p3')).toBeNull();
    expect(mockFs.texts.has(uri!)).toBe(false);
    nowSpy.mockRestore();
  });

  it('文件丢失时缓存失效，removeFilteredPlaylist 清理索引与文件', async () => {
    const uri = await saveFilteredPlaylist('p4', {
      sourceUrl: M3U8_URL,
      stats: { removedSegments: 1, removedVariants: 0, durationDelta: -6, changed: true },
      kind: 'media',
      changed: true,
      text: '#EXTM3U',
    });
    mockFs.texts.delete(uri!);
    expect(await getFilteredPlaylist('p4')).toBeNull();

    const uri2 = await saveFilteredPlaylist('p5', {
      sourceUrl: M3U8_URL,
      stats: { removedSegments: 1, removedVariants: 0, durationDelta: -6, changed: true },
      kind: 'media',
      changed: true,
      text: '#EXTM3U',
    });
    await removeFilteredPlaylist('p5');
    expect(await getFilteredPlaylist('p5')).toBeNull();
    expect(mockFs.texts.has(uri2!)).toBe(false);
  });

  it('clearFilteredPlaylistCache 清空所有缓存文件与索引', async () => {
    await saveFilteredPlaylist('p6', {
      sourceUrl: M3U8_URL,
      stats: { removedSegments: 1, removedVariants: 0, durationDelta: -6, changed: true },
      kind: 'media',
      changed: true,
      text: '#EXTM3U',
    });
    await saveFilteredPlaylist('p7', {
      sourceUrl: M3U8_URL,
      stats: { removedSegments: 0, removedVariants: 0, durationDelta: 0, changed: false },
      kind: 'media',
      changed: false,
    });
    await clearFilteredPlaylistCache();
    expect(await getFilteredPlaylist('p6')).toBeNull();
    expect(await getFilteredPlaylist('p7')).toBeNull();
    expect(mockFs.texts.size).toBe(0);
  });

  it('prefetchFilteredPlaylist 首次联网清洗并落盘，第二次直接命中缓存不再请求', async () => {
    const playlist = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:6
#EXT-X-MEDIA-SEQUENCE:0
#EXTINF:6.0,
seg0.ts
#EXT-X-CUE-OUT:12.000
#EXTINF:6.0,
ad-bet365.ts
#EXTINF:6.0,
ad-m88.ts
#EXT-X-CUE-IN
#EXTINF:6.0,
seg1.ts
#EXT-X-ENDLIST`;
    const fetchMock = jest.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => playlist,
    }));
    const originalFetch = (global as any).fetch;
    (global as any).fetch = fetchMock;

    const key = buildVideoPlaylistCacheKey('sourceA', '42', 1, M3U8_URL);
    const first = await prefetchFilteredPlaylist(M3U8_URL, key);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(first).not.toBeNull();
    expect(first!.changed).toBe(true);
    expect(first!.stats.removedSegments).toBe(2);
    expect(first!.uri).toBeTruthy();
    expect(mockFs.texts.get(first!.uri!)).not.toContain('ad-bet365.ts');

    // 再次预取：命中缓存，不再发请求
    const second = await prefetchFilteredPlaylist(M3U8_URL, key);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(second?.uri).toBe(first!.uri);
    expect(await getFilteredPlaylist(key)).not.toBeNull();

    (global as any).fetch = originalFetch;
  });

  it('cachePlain=true 时未改写 m3u8 也落盘，命中后直接返回本地地址', async () => {
    const text = '#EXTM3U\n#EXTINF:6.0,\nseg0.ts\n#EXT-X-ENDLIST';
    const uri = await saveFilteredPlaylist('plain-1', {
      sourceUrl: M3U8_URL,
      stats: { removedSegments: 0, removedVariants: 0, durationDelta: 0, changed: false },
      kind: 'media',
      changed: false,
      text,
      cachePlain: true,
      ttlMs: resolvePlaylistTtlMs(text),
    });
    expect(uri).toBeTruthy();
    expect(mockFs.texts.get(uri!)).toContain('seg0.ts');
    const cached = await getFilteredPlaylist('plain-1');
    expect(cached?.uri).toBe(uri);
    expect(cached?.ttlMs).toBe(FILTERED_PLAYLIST_TTL_MS);
  });

  it('直播滑窗播放列表按短 TTL 过期，避免命中过期分片导致卡顿', async () => {
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
    const text = '#EXTM3U\n#EXTINF:6.0,\nseg0.ts'; // 无 #EXT-X-ENDLIST
    expect(resolvePlaylistTtlMs(text)).toBe(LIVE_PLAYLIST_TTL_MS);
    const uri = await saveFilteredPlaylist('live-1', {
      sourceUrl: M3U8_URL,
      stats: { removedSegments: 1, removedVariants: 0, durationDelta: -6, changed: true },
      kind: 'media',
      changed: true,
      text,
      ttlMs: resolvePlaylistTtlMs(text),
    });
    expect(uri).toBeTruthy();
    expect(await getFilteredPlaylist('live-1')).not.toBeNull();
    nowSpy.mockReturnValue(1_000_000 + LIVE_PLAYLIST_TTL_MS + 1000);
    expect(await getFilteredPlaylist('live-1')).toBeNull();
    nowSpy.mockRestore();
  });

  it('去广告关闭时 prefetchFilteredPlaylist 仍缓存 m3u8 本地副本，二次命中不联网', async () => {
    const playlist = '#EXTM3U\n#EXTINF:6.0,\nseg0.ts\n#EXT-X-ENDLIST';
    const fetchMock = jest.fn(async () => ({ ok: true, status: 200, text: async () => playlist }));
    const originalFetch = (global as any).fetch;
    (global as any).fetch = fetchMock;
    try {
      const key = buildVideoPlaylistCacheKey('src', '7', 2, M3U8_URL);
      const first = await prefetchFilteredPlaylist(M3U8_URL, key, { adBlock: false });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(first?.changed).toBe(false);
      expect(first?.uri).toBeTruthy();
      expect((await getFilteredPlaylist(key))?.uri).toBe(first?.uri);

      const second = await prefetchFilteredPlaylist(M3U8_URL, key, { adBlock: false });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(second?.uri).toBe(first?.uri);
    } finally {
      (global as any).fetch = originalFetch;
    }
  });
});
