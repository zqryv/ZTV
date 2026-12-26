import { useCallback, useEffect, useMemo, useState } from 'react';
import Logger from '@/utils/Logger';
import { useAdBlockStore } from "@/stores/adBlockStore";
import {
  EMPTY_STATS,
  clearPlaylistCache,
  fetchAndFilterPlaylist,
} from '@/services/hlsAdFilter';
import {
  buildVideoPlaylistCacheKey,
  clearFilteredPlaylistCache,
  getFilteredPlaylist,
  removeFilteredPlaylist,
  saveFilteredPlaylist,
} from '@/services/videoCache';

const logger = Logger.withTag('AdBlockHook');

interface UseAdFilteredUrlParams {
  /** 原始播放地址（来自源站解析结果） */
  url: string | undefined;
  /** 缓存键素材，用于同一集复用同一个本地文件 */
  source: string | undefined;
  id: string | undefined;
  episodeIndex: number;
}

/**
 * 在把 URL 交给 expo-av 之前完成「去广告」改写（早期版本）。
 *
 * 为什么必须放在这一层
 * --------------------
 * `expo-av` 的 `<Video source={{ uri }} />` 由原生播放器（ExoPlayer / AVPlayer）
 * 直接解析 m3u8，JS 层拿不到播放中的分片，无法「边播边跳过」。因此唯一可行的
 * 介入点是**把 URL 交给播放器之前**：先由 JS 拉取播放列表、删除广告分片、
 * 写成一份新的播放列表文件，再让播放器播放这份文件。
 *
 * 这样做的收益：
 *   - 广告分片根本不会被请求，既没有画面也没有声音，属于「物理删除」而非遮挡；
 *   - 播放器看到的是连续时间轴，不会在广告边界处重新缓冲，卡顿与中断明显减少；
 *   - 分片地址仍指向原 CDN，清晰度、带宽、拖动行为与原来完全一致。
 *
 * 缓存复用（本轮新增）：
 *   - 清洗后的播放列表（以及「本集无广告」的结论）按集持久化缓存 24 小时，
 *     再次播放 / 预取命中时直接使用本地文件，无需等待网络；
 *   - 观看当前集时由 useVideoCachePrefetch 后台预取下一集，切集不再黑屏等待。
 *
 * 失败兜底：任何一步出错（网络、解析、落盘）都回退到原始 URL，
 * 保证「去广告坏了也不能让片子播不了」。本地缓存文件播放出错时，页面会调用
 * invalidate() 清掉坏缓存，本次直接按原始 URL 播放。
 */
export function useAdFilteredUrl({ url, source, id, episodeIndex }: UseAdFilteredUrlParams) {
  const enabled = useAdBlockStore((s) => s.enabled);
  const hydrated = useAdBlockStore((s) => s.hydrated);
  const [filteredUrl, setFilteredUrl] = useState<string | undefined>(undefined);
  const [pending, setPending] = useState(false);
  // 本地缓存播放失败后本次会话跳过缓存，直接用原始地址，避免反复命中坏文件
  const [bypassKey, setBypassKey] = useState<string | null>(null);

  const isM3u8 = !!url && /\.m3u8(\?|$)/i.test(url);
  const key = useMemo(
    () => buildVideoPlaylistCacheKey(source || '', id || '', episodeIndex, url || ''),
    [source, id, episodeIndex, url]
  );

  useEffect(() => {
    // 未水合完成前先不动，避免刚进页面时用默认值误判
    if (!hydrated) return;

    // 关闭去广告：直接用原始地址，不需要任何请求
    if (!enabled) {
      setFilteredUrl(undefined);
      setPending(false);
      useAdBlockStore.getState().setPreparing(false);
      useAdBlockStore.getState().setStats({ ...EMPTY_STATS }, false);
      return;
    }

    if (!url) {
      setFilteredUrl(undefined);
      return;
    }

    // 非 m3u8（例如 mp4 直链、直播源）不做处理
    if (!isM3u8) {
      setFilteredUrl(undefined);
      return;
    }

    if (bypassKey === key) {
      // 本集缓存播放失败过一次：本次直接走原始地址
      setFilteredUrl(undefined);
      setPending(false);
      useAdBlockStore.getState().setPreparing(false);
      return;
    }

    let cancelled = false;

    const applyResult = (
      stats: typeof EMPTY_STATS,
      changed: boolean,
      localUri?: string
    ) => {
      useAdBlockStore.getState().setStats(stats, changed && !!localUri);
      setFilteredUrl(changed && localUri ? localUri : undefined);
    };

    const run = async () => {
      try {
        // 1) 先查本地持久化缓存：命中直接复用，不等待网络、也不阻塞播放器挂载
        const cached = await getFilteredPlaylist(key);
        if (cancelled) return;
        if (cached) {
          logger.info(`[AdBlock] playlist cache hit (changed=${cached.changed})`);
          if (cached.changed && cached.uri) {
            applyResult(cached.stats, true, cached.uri);
          } else {
            applyResult(cached.stats, false);
          }
          setPending(false);
          useAdBlockStore.getState().setPreparing(false);
          return;
        }

        // 2) 未命中：拉取并清洗
        setPending(true);
        useAdBlockStore.getState().setPreparing(true);

        // 超时压到 3.5s：首帧不能被去广告拖太久。宁可这次不处理，
        // 也不能让用户对着黑屏等 8 秒——3.5s 内拿不到播放列表就按原始地址播。
        const result = await fetchAndFilterPlaylist(url, 3500);
        if (cancelled) return;

        if (!result) {
          // 拉取失败：回退原始地址，不影响播放
          logger.info('[AdBlock] fetch failed, fallback to original url');
          applyResult({ ...EMPTY_STATS }, false);
          return;
        }

        if (!result.stats.changed) {
          // 没检测到广告：缓存「无广告」结论，播放原始地址
          await saveFilteredPlaylist(key, {
            sourceUrl: url,
            stats: result.stats,
            kind: result.kind,
            changed: false,
          });
          if (cancelled) return;
          applyResult(result.stats, false);
          return;
        }

        const localUri = await saveFilteredPlaylist(key, {
          sourceUrl: url,
          stats: result.stats,
          kind: result.kind,
          changed: true,
          text: result.text,
        });
        if (cancelled) return;

        if (!localUri) {
          logger.info('[AdBlock] write failed, fallback to original url');
          applyResult(result.stats, false);
          return;
        }

        logger.info(
          `[AdBlock] applied: removed ${result.stats.removedSegments} segments / ` +
            `${result.stats.removedVariants} variants`
        );
        applyResult(result.stats, true, localUri);
      } catch (error) {
        if (!cancelled) {
          logger.info(`[AdBlock] unexpected error: ${String(error)}`);
          setFilteredUrl(undefined);
        }
      } finally {
        if (!cancelled) {
          setPending(false);
          useAdBlockStore.getState().setPreparing(false);
        }
      }
    };

    run();

    return () => {
      cancelled = true;
    };
  }, [url, enabled, hydrated, key, isM3u8, bypassKey]);

  // 关闭开关时清掉去广告播放列表缓存文件，避免缓存目录膨胀
  useEffect(() => {
    if (hydrated && !enabled) {
      clearPlaylistCache();
      clearFilteredPlaylistCache();
      setBypassKey(null);
    }
  }, [enabled, hydrated]);

  /**
   * 本地清洗后的播放列表播放失败时调用：
   * 删掉该集缓存文件，并在本次会话跳过缓存，直接回退原始地址播放。
   */
  const invalidate = useCallback(async () => {
    if (!url || !isM3u8) return;
    setFilteredUrl(undefined);
    setBypassKey(key);
    useAdBlockStore.getState().setStats({ ...EMPTY_STATS }, false);
    try {
      await removeFilteredPlaylist(key);
    } catch {
      /* ignore */
    }
  }, [url, isM3u8, key]);

  return { filteredUrl, pending, invalidate };
}

export default useAdFilteredUrl;
