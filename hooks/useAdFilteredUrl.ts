import { useEffect, useState } from 'react';
import Logger from '@/utils/Logger';
import { useAdBlockStore } from "@/stores/adBlockStore";
import {
  buildCacheKey,
  clearPlaylistCache,
  fetchAndFilterPlaylist,
  writePlaylistToLocalFile,
} from '@/services/hlsAdFilter';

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
 * 在把 URL 交给 expo-av 之前完成「去广告」改写（v2.7.0）。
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
 * 失败兜底：任何一步出错（网络、解析、落盘）都回退到原始 URL，
 * 保证「去广告坏了也不能让片子播不了」。
 */
export function useAdFilteredUrl({ url, source, id, episodeIndex }: UseAdFilteredUrlParams) {
  const enabled = useAdBlockStore((s) => s.enabled);
  const hydrated = useAdBlockStore((s) => s.hydrated);
  const [filteredUrl, setFilteredUrl] = useState<string | undefined>(undefined);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    // 未水合完成前先不动，避免刚进页面时用默认值误判
    if (!hydrated) return;

    // 关闭去广告：直接用原始地址，不需要任何请求
    if (!enabled) {
      setFilteredUrl(undefined);
      useAdBlockStore.getState().setStats(
        { removedSegments: 0, removedVariants: 0, durationDelta: 0, changed: false },
        false
      );
      return;
    }

    if (!url) {
      setFilteredUrl(undefined);
      return;
    }

    // 非 m3u8（例如 mp4 直链、直播源）不做处理
    if (!/\.m3u8(\?|$)/i.test(url)) {
      setFilteredUrl(undefined);
      return;
    }

    let cancelled = false;
    const key = buildCacheKey(source || '', id || '', episodeIndex, url);

    const run = async () => {
      setPending(true);
      useAdBlockStore.getState().setPreparing(true);
      try {
        // 超时压到 3.5s：首帧不能被去广告拖太久。宁可这次不处理，
        // 也不能让用户对着黑屏等 8 秒——3.5s 内拿不到播放列表就按原始地址播。
        const result = await fetchAndFilterPlaylist(url, 3500);
        if (cancelled) return;

        if (!result) {
          // 拉取失败：回退原始地址，不影响播放
          logger.info('[AdBlock] fetch failed, fallback to original url');
          setFilteredUrl(undefined);
          useAdBlockStore.getState().setStats(
            { removedSegments: 0, removedVariants: 0, durationDelta: 0, changed: false },
            false
          );
          return;
        }

        if (!result.stats.changed) {
          // 没检测到广告：直接用原始地址，省一次落盘
          setFilteredUrl(undefined);
          useAdBlockStore.getState().setStats(result.stats, false);
          return;
        }

        const localUri = await writePlaylistToLocalFile(result.text, key);
        if (cancelled) return;

        if (!localUri) {
          logger.info('[AdBlock] write failed, fallback to original url');
          setFilteredUrl(undefined);
          useAdBlockStore.getState().setStats(result.stats, false);
          return;
        }

        logger.info(
          `[AdBlock] applied: removed ${result.stats.removedSegments} segments / ` +
            `${result.stats.removedVariants} variants`
        );
        setFilteredUrl(localUri);
        useAdBlockStore.getState().setStats(result.stats, true);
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
  }, [url, enabled, hydrated, source, id, episodeIndex]);

  // 关闭开关时清掉本地缓存文件，避免缓存目录膨胀
  useEffect(() => {
    if (hydrated && !enabled) {
      clearPlaylistCache();
    }
  }, [enabled, hydrated]);

  return { filteredUrl, pending };
}

export default useAdFilteredUrl;
