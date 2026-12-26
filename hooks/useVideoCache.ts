/**
 * 视频缓存命中解析 hook。
 *
 * 仅处理「直链视频」（mp4 / mkv 等）：若该集已完整缓存，则返回本地 file://
 * 地址交给播放器，实现秒开与离线可播；未命中或缓存关闭时返回 undefined，
 * 播放流程保持走远程地址不变。播放本地缓存失败时可通过 invalidate 清掉坏文件，
 * 让播放器自动回退到远程地址。
 */
import { useCallback, useEffect, useState } from 'react';
import {
  buildVideoCacheKey,
  getCachedVideoUri,
  isVideoCacheableUrl,
  removeCachedVideo,
} from '@/services/videoCache';
import { useVideoCacheStore } from '@/stores/videoCacheStore';

interface UseVideoCacheParams {
  url: string | undefined;
  source: string | undefined;
  id: string | undefined;
  episodeIndex: number;
}

export function useVideoCache({ url, source, id, episodeIndex }: UseVideoCacheParams) {
  const enabled = useVideoCacheStore((s) => s.enabled);
  const hydrated = useVideoCacheStore((s) => s.hydrated);
  const hydrate = useVideoCacheStore((s) => s.hydrate);
  const [cachedUri, setCachedUri] = useState<string | undefined>(undefined);

  useEffect(() => {
    void hydrate();
  }, [hydrate]);

  const key =
    url && isVideoCacheableUrl(url)
      ? buildVideoCacheKey(source || '', id || '', episodeIndex, url)
      : null;

  useEffect(() => {
    if (!hydrated || !enabled || !url || !key) {
      setCachedUri(undefined);
      return;
    }

    let cancelled = false;
    (async () => {
      try {
        const uri = await getCachedVideoUri(key);
        if (!cancelled) setCachedUri(uri || undefined);
      } catch {
        if (!cancelled) setCachedUri(undefined);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [hydrated, enabled, url, key]);

  const invalidate = useCallback(async () => {
    setCachedUri(undefined);
    if (key) {
      await removeCachedVideo(key);
    }
  }, [key]);

  return { cachedUri, invalidate };
}

export default useVideoCache;
