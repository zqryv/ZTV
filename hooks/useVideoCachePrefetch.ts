/**
 * 播放期间的后台预取 hook。
 *
 * 观看当前集时，延迟数秒（先保证起播与当前播放不抢带宽）后串行预取：
 *   1. 下一集：m3u8 预取并缓存「去广告清洗后的播放列表」，直链视频在 WiFi
 *      下整文件缓存到本地 —— 切下一集时直接命中缓存，无需黑屏等待；
 *   2. 当前集：若是直链视频且尚未缓存，在 WiFi 下边看边缓存，方便回看/续播。
 *
 * 所有预取都串行执行、失败静默忽略，绝不阻塞或干扰当前播放；关闭视频缓存
 * 或关闭「预加载下一集」后立即停止对应任务。
 */
import { useEffect } from 'react';
import NetInfo from '@react-native-community/netinfo';
import {
  buildVideoCacheKey,
  buildVideoPlaylistCacheKey,
  cacheVideo,
  getCachedVideoUri,
  isVideoCacheableUrl,
  prefetchFilteredPlaylist,
} from '@/services/videoCache';
import { useVideoCacheStore } from '@/stores/videoCacheStore';
import { useAdBlockStore } from '@/stores/adBlockStore';

interface PrefetchEpisode {
  url: string;
  title?: string;
}

interface UseVideoCachePrefetchParams {
  episodes: PrefetchEpisode[];
  currentEpisodeIndex: number;
  source: string | undefined;
  id: string | undefined;
}

/** 延迟多久开始预取（毫秒）：先让当前集稳定起播 */
const NEXT_PREFETCH_DELAY_MS = 6000;
const CURRENT_CACHE_DELAY_MS = 14000;

/** 全局串行队列：同一时间只跑一个预取任务，避免多个下载互相抢带宽 */
let prefetchQueue: Promise<void> = Promise.resolve();
const enqueuePrefetch = (task: () => Promise<void>): Promise<void> => {
  prefetchQueue = prefetchQueue.then(task, task);
  return prefetchQueue;
};

const isWifiLike = async (): Promise<boolean> => {
  try {
    const state = await NetInfo.fetch();
    if (!state.isConnected) return false;
    return state.type === 'wifi' || state.type === 'ethernet';
  } catch {
    // 拿不到网络类型时保守处理：不下载大文件
    return false;
  }
};

const isM3u8 = (url: string): boolean => /\.m3u8(\?|#|$)/i.test(url);

export function useVideoCachePrefetch({
  episodes,
  currentEpisodeIndex,
  source,
  id,
}: UseVideoCachePrefetchParams) {
  const enabled = useVideoCacheStore((s) => s.enabled);
  const preloadNext = useVideoCacheStore((s) => s.preloadNext);
  const hydrated = useVideoCacheStore((s) => s.hydrated);
  const hydrate = useVideoCacheStore((s) => s.hydrate);
  const adBlockEnabled = useAdBlockStore((s) => s.enabled);

  useEffect(() => {
    void hydrate();
  }, [hydrate]);

  useEffect(() => {
    if (!hydrated || !enabled) return;
    if (!source || !id || currentEpisodeIndex < 0) return;
    if (!episodes || episodes.length === 0) return;

    let cancelled = false;
    const timers: ReturnType<typeof setTimeout>[] = [];

    const prefetchNextEpisode = async () => {
      if (cancelled || !preloadNext) return;
      const nextIndex = currentEpisodeIndex + 1;
      const next = episodes[nextIndex];
      if (!next?.url) return;

      if (isM3u8(next.url)) {
        if (!adBlockEnabled) return;
        const key = buildVideoPlaylistCacheKey(source, id, nextIndex, next.url);
        if (cancelled) return;
        await prefetchFilteredPlaylist(next.url, key);
        return;
      }

      if (!isVideoCacheableUrl(next.url)) return;
      const key = buildVideoCacheKey(source, id, nextIndex, next.url);
      const already = await getCachedVideoUri(key);
      if (already || cancelled) return;
      if (!(await isWifiLike()) || cancelled) return;
      await cacheVideo(key, next.url, { title: next.title });
    };

    const cacheCurrentEpisode = async () => {
      if (cancelled) return;
      const current = episodes[currentEpisodeIndex];
      if (!current?.url || !isVideoCacheableUrl(current.url)) return;
      const key = buildVideoCacheKey(source, id, currentEpisodeIndex, current.url);
      const already = await getCachedVideoUri(key);
      if (already || cancelled) return;
      if (!(await isWifiLike()) || cancelled) return;
      await cacheVideo(key, current.url, { title: current.title });
    };

    if (preloadNext) {
      timers.push(
        setTimeout(() => {
          if (!cancelled) void enqueuePrefetch(prefetchNextEpisode);
        }, NEXT_PREFETCH_DELAY_MS)
      );
    }
    timers.push(
      setTimeout(() => {
        if (!cancelled) void enqueuePrefetch(cacheCurrentEpisode);
      }, CURRENT_CACHE_DELAY_MS)
    );

    return () => {
      cancelled = true;
      timers.forEach((timer) => clearTimeout(timer));
    };
  }, [episodes, currentEpisodeIndex, source, id, hydrated, enabled, preloadNext, adBlockEnabled]);
}

export default useVideoCachePrefetch;
