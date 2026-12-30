/**
 * 播放期间的后台预取 hook。
 *
 * 观看当前集时，延迟数秒（先保证起播与当前播放不抢带宽）后串行预取：
 *   1. 下一集：m3u8 预取并缓存本地播放列表（去广告开启时同步清洗），
 *      直链视频在非蜂窝网络下整文件缓存到本地 —— 切下一集时直接命中缓存，无需黑屏等待；
 *   2. 当前集：只有「正在播放 + 非蜂窝网络 + 起播 12 秒后」才边看边缓存，
 *      避免起播阶段与当前拉流抢带宽造成卡顿，方便回看 / 续播。
 *
 * 所有预取都串行执行、失败静默忽略，绝不阻塞或干扰当前播放；关闭视频缓存
 * 或关闭「预加载下一集」后立即停止对应任务。同时向界面返回预取状态，
 * 用于给用户轻量提示（如「下一集已缓存，切换更顺畅」）。
 */
import { useCallback, useEffect, useState } from 'react';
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
  /** 当前集是否已经开始播放：只有真正在播才允许边看边缓存，避免和起播抢带宽 */
  playing?: boolean;
}

/** 延迟多久开始预取（毫秒）：先让当前集稳定起播，再尽快缓存下一集避免切集黑屏 */
const NEXT_PREFETCH_DELAY_MS = 2500;
const CURRENT_CACHE_DELAY_MS = 12000;

/** 全局串行队列：同一时间只跑一个预取任务，避免多个下载互相抢带宽 */
let prefetchQueue: Promise<void> = Promise.resolve();
const enqueuePrefetch = (task: () => Promise<void>): Promise<void> => {
  prefetchQueue = prefetchQueue.then(task, task);
  return prefetchQueue;
};

/**
 * 是否允许后台缓存大文件：
 * 只要已连接且不是蜂窝流量就允许（TV 以太网、Web / 鸿蒙 unknown 网络过去会被
 * 旧逻辑的 `type === 'wifi' || 'ethernet'` 误判，导致直链缓存永远不启动）。
 */
const isWifiLike = async (): Promise<boolean> => {
  try {
    const state = await NetInfo.fetch();
    if (state.isConnected === false) return false;
    return state.type !== 'cellular';
  } catch {
    return false;
  }
};

const isM3u8 = (url: string): boolean => /\.m3u8(\?|#|$)/i.test(url);

export function useVideoCachePrefetch({
  episodes,
  currentEpisodeIndex,
  source,
  id,
  playing = false,
}: UseVideoCachePrefetchParams) {
  const enabled = useVideoCacheStore((s) => s.enabled);
  const preloadNext = useVideoCacheStore((s) => s.preloadNext);
  const hydrated = useVideoCacheStore((s) => s.hydrated);
  const hydrate = useVideoCacheStore((s) => s.hydrate);
  const adBlockEnabled = useAdBlockStore((s) => s.enabled);

  const [prefetching, setPrefetching] = useState(false);
  const [nextCached, setNextCached] = useState(false);
  const setBusy = useCallback((busy: boolean) => setPrefetching((prev) => (prev === busy ? prev : busy)), []);
  const markNextCached = useCallback(() => setNextCached((prev) => (prev ? prev : true)), []);

  useEffect(() => {
    void hydrate();
  }, [hydrate]);

  // 切集后重置「下一集已缓存」提示，避免沿用上一集的状态
  useEffect(() => {
    setNextCached(false);
  }, [currentEpisodeIndex, source, id]);

  // 任务一：下一集预取（不依赖当前集是否正在播放，保证切集零等待）
  useEffect(() => {
    if (!hydrated || !enabled || !preloadNext) return;
    if (!source || !id || currentEpisodeIndex < 0 || !episodes?.length) return;

    let cancelled = false;
    const timer = setTimeout(() => {
      void enqueuePrefetch(async () => {
        const nextIndex = currentEpisodeIndex + 1;
        const next = episodes[nextIndex];
        if (cancelled || !next?.url) return;

        setBusy(true);
        try {
          if (isM3u8(next.url)) {
            // 去广告关闭也要预取下一集：纯缓存 m3u8 本地副本，切集零网络往返
            const key = buildVideoPlaylistCacheKey(source, id, nextIndex, next.url);
            if (cancelled) return;
            await prefetchFilteredPlaylist(next.url, key, { adBlock: adBlockEnabled });
            if (!cancelled) markNextCached();
            return;
          }

          if (!isVideoCacheableUrl(next.url)) return;
          const key = buildVideoCacheKey(source, id, nextIndex, next.url);
          if (cancelled || (await getCachedVideoUri(key))) {
            if (!cancelled) markNextCached();
            return;
          }
          if (!(await isWifiLike()) || cancelled) return;
          await cacheVideo(key, next.url, { title: next.title });
          if (!cancelled) markNextCached();
        } catch {
          // 预取失败静默忽略，继续走在线播放
        } finally {
          setBusy(false);
        }
      });
    }, NEXT_PREFETCH_DELAY_MS);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [
    episodes,
    currentEpisodeIndex,
    source,
    id,
    hydrated,
    enabled,
    preloadNext,
    adBlockEnabled,
    setBusy,
    markNextCached,
  ]);

  // 任务二：当前集边看边缓存（仅在稳定播放 20 秒且 WiFi 下启动，不与起播抢带宽）
  useEffect(() => {
    if (!hydrated || !enabled || !playing) return;
    if (!source || !id || currentEpisodeIndex < 0 || !episodes?.length) return;

    let cancelled = false;
    const timer = setTimeout(() => {
      void enqueuePrefetch(async () => {
        const current = episodes[currentEpisodeIndex];
        if (cancelled || !current?.url || !isVideoCacheableUrl(current.url)) return;
        const key = buildVideoCacheKey(source, id, currentEpisodeIndex, current.url);
        if (cancelled || (await getCachedVideoUri(key))) return;
        if (!(await isWifiLike()) || cancelled) return;
        setBusy(true);
        try {
          await cacheVideo(key, current.url, { title: current.title });
        } catch {
          // 缓存失败静默忽略，不影响当前播放
        } finally {
          setBusy(false);
        }
      });
    }, CURRENT_CACHE_DELAY_MS);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [episodes, currentEpisodeIndex, source, id, hydrated, enabled, playing, setBusy]);

  return { prefetching, nextCached };
}

export default useVideoCachePrefetch;
