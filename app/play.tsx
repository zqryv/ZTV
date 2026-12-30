import React, { useEffect, useRef, useCallback, memo, useMemo, useState } from "react";
import { StyleSheet, TouchableOpacity, BackHandler, AppState, AppStateStatus, View, Text } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { Video } from "expo-av";
import { useKeepAwake } from "expo-keep-awake";
import { ThemedView } from "@/components/ThemedView";
import { PlayerControls } from "@/components/PlayerControls";
import { AdBlockButton } from "@/components/AdBlockButton";
import { EpisodeSelectionModal } from "@/components/EpisodeSelectionModal";
import { SourceSelectionModal } from "@/components/SourceSelectionModal";
import { SpeedSelectionModal } from "@/components/SpeedSelectionModal";
import { SeekingBar } from "@/components/SeekingBar";
// import { NextEpisodeOverlay } from "@/components/NextEpisodeOverlay";
import VideoLoadingAnimation from "@/components/VideoLoadingAnimation";
import useDetailStore from "@/stores/detailStore";
import { useTVRemoteHandler } from "@/hooks/useTVRemoteHandler";
import Toast from "react-native-toast-message";
import usePlayerStore, { selectCurrentEpisode } from "@/stores/playerStore";
import { useResponsiveLayout } from "@/hooks/useResponsiveLayout";
import { useVideoHandlers } from "@/hooks/useVideoHandlers";
import { useAdFilteredUrl } from "@/hooks/useAdFilteredUrl";
import { useVideoCache } from "@/hooks/useVideoCache";
import { useVideoCachePrefetch } from "@/hooks/useVideoCachePrefetch";
import { useAdBlockStore } from "@/stores/adBlockStore";
import Logger from '@/utils/Logger';

const logger = Logger.withTag('PlayScreen');

// 优化的加载动画组件
const LoadingContainer = memo(
  ({ style, currentEpisode }: { style: any; currentEpisode: { url: string; title: string } | undefined }) => {
    logger.info(
      `[PERF] Video component NOT rendered - waiting for valid URL. currentEpisode: ${!!currentEpisode}, url: ${
        currentEpisode?.url ? "exists" : "missing"
      }`
    );
    return (
      <View style={style}>
        <VideoLoadingAnimation showProgressBar />
      </View>
    );
  }
);

LoadingContainer.displayName = "LoadingContainer";

// 移到组件外部避免重复创建
const createResponsiveStyles = (deviceType: string) => {
  const isMobile = deviceType === "mobile";
  const isTablet = deviceType === "tablet";

  return StyleSheet.create({
    container: {
      flex: 1,
      backgroundColor: "black",
      // 移动端和平板端可能需要状态栏处理
      ...(isMobile || isTablet ? { paddingTop: 0 } : {}),
    },
    videoContainer: {
      ...StyleSheet.absoluteFillObject,
      // 为触摸设备添加更多的交互区域
      ...(isMobile || isTablet ? { zIndex: 1 } : {}),
    },
    videoPlayer: {
      ...StyleSheet.absoluteFillObject,
    },
    loadingContainer: {
      ...StyleSheet.absoluteFillObject,
      backgroundColor: "rgba(0, 0, 0, 0.8)",
      justifyContent: "center",
      alignItems: "center",
      zIndex: 10,
    },
    loadingHint: {
      marginTop: 12,
      paddingHorizontal: 14,
      paddingVertical: 6,
      borderRadius: 14,
      backgroundColor: "rgba(0, 230, 168, 0.14)",
      color: "#9CFFE4",
      fontSize: 13,
    },
    cacheHintBadge: {
      position: "absolute",
      left: 20,
      bottom: 20,
      paddingHorizontal: 14,
      paddingVertical: 8,
      borderRadius: 16,
      backgroundColor: "rgba(0, 0, 0, 0.68)",
      borderWidth: 1,
      borderColor: "rgba(0, 230, 168, 0.55)",
      zIndex: 8,
    },
    cacheHintText: {
      color: "#9CFFE4",
      fontSize: 13,
      fontWeight: "600",
    },
  });
};

export default function PlayScreen() {
  const videoRef = useRef<Video>(null);
  const router = useRouter();
  useKeepAwake();

  // 响应式布局配置
  const { deviceType } = useResponsiveLayout();

  const {
    episodeIndex: episodeIndexStr,
    position: positionStr,
    source: sourceStr,
    id: videoId,
    title: videoTitle,
  } = useLocalSearchParams<{
    episodeIndex: string;
    position?: string;
    source?: string;
    id?: string;
    title?: string;
  }>();
  const episodeIndex = parseInt(episodeIndexStr || "0", 10);
  const position = positionStr ? parseInt(positionStr, 10) : undefined;

  const { detail } = useDetailStore();
  const source = sourceStr || detail?.source;
  const id = videoId || detail?.id.toString();
  const title = videoTitle || detail?.title;
  /**
   * 逐项订阅播放状态：旧实现 `usePlayerStore()` 不带选择器，会订阅整个 store，
   * 导致每次原生播放进度回调（status 每秒更新多次）都整页重渲染，包括 <Video>
   * 与全部弹窗，JS 线程持续繁忙，是播放中遥控器/进度条卡顿的直接原因之一。
   */
  const isLoading = usePlayerStore((s) => s.isLoading);
  const showControls = usePlayerStore((s) => s.showControls);
  const initialPosition = usePlayerStore((s) => s.initialPosition);
  const introEndTime = usePlayerStore((s) => s.introEndTime);
  const playbackRate = usePlayerStore((s) => s.playbackRate);
  const setVideoRef = usePlayerStore((s) => s.setVideoRef);
  const handlePlaybackStatusUpdate = usePlayerStore((s) => s.handlePlaybackStatusUpdate);
  const setShowControls = usePlayerStore((s) => s.setShowControls);
  const reset = usePlayerStore((s) => s.reset);
  const loadVideo = usePlayerStore((s) => s.loadVideo);
  const episodes = usePlayerStore((s) => s.episodes);
  const currentEpisodeIndex = usePlayerStore((s) => s.currentEpisodeIndex);
  const currentEpisode = usePlayerStore(selectCurrentEpisode);

  // 去广告：在把地址交给原生播放器之前完成 m3u8 清洗（命中本地缓存则零等待）
  const adBlockEnabled = useAdBlockStore((s) => s.enabled);
  const {
    filteredUrl,
    pending: adFilterPending,
    invalidate: invalidateFiltered,
  } = useAdFilteredUrl({
    url: currentEpisode?.url,
    source,
    id,
    episodeIndex,
  });

  // 直链视频缓存：命中本地 file:// 缓存时直接播放，未命中保持远程地址
  const { cachedUri, invalidate: invalidateVideoCache } = useVideoCache({
    url: currentEpisode?.url,
    source,
    id,
    episodeIndex,
  });

  const isPlaying = usePlayerStore((s) => !!(s.status && s.status.isLoaded && s.status.isPlaying));

  // 观看当前集时后台预取下一集（清洗播放列表 / 直链视频）；
  // 当前集边看边缓存只在稳定播放后进行，避免起播抢带宽
  const { prefetching, nextCached } = useVideoCachePrefetch({
    episodes,
    currentEpisodeIndex,
    source,
    id,
    playing: isPlaying,
  });

  const localPlaybackUrl = filteredUrl || cachedUri;
  const usingLocalCache =
    !!localPlaybackUrl && /^(file:|blob:|\/)/i.test(localPlaybackUrl);

  // 轻量缓存观感提示：命中本地缓存或下一集预取完成时短暂展示，3 秒自动消失，不遮挡画面
  const [cacheHint, setCacheHint] = useState<string | null>(null);
  useEffect(() => {
    const message = usingLocalCache
      ? "已启用本地缓存 · 秒开更流畅"
      : nextCached
        ? "下一集已缓存 · 切换无需等待"
        : null;
    if (!message) {
      setCacheHint(null);
      return;
    }
    setCacheHint(message);
    const timer = setTimeout(() => setCacheHint(null), 3000);
    return () => clearTimeout(timer);
  }, [usingLocalCache, nextCached, currentEpisodeIndex]);

  const onLocalCacheError = useCallback(() => {
    if (filteredUrl) {
      void invalidateFiltered();
    } else if (cachedUri) {
      void invalidateVideoCache();
    }
  }, [filteredUrl, cachedUri, invalidateFiltered, invalidateVideoCache]);

  /**
   * 去广告开着、且本集正在清洗时，暂缓挂载播放器。
   *
   * 为什么不能「先播原始地址、清洗完再切」：原生播放器一旦开始解析原始
   * 播放列表，前贴广告就已经进解码队列了，此时换源会触发一次 seek + 重建
   * 解码器——用户会先看到 2~3 秒广告再黑屏重来，体验比等 0.5 秒更差。
   * 因此这里短暂等待（上限 3.5s，由 hook 内部的超时兜底），清洗完再挂载。
   *
   * 例外：`filteredUrl` 已就绪、或去广告关闭、或还没拿到地址时都不等待，
   * 保证关掉开关的用户零延迟起播。
   */
  const holdForAdFilter =
    adBlockEnabled && adFilterPending && !!currentEpisode?.url && !filteredUrl && !cachedUri;

  // 使用Video事件处理hook
  const { videoProps } = useVideoHandlers({
    videoRef,
    currentEpisode,
    initialPosition,
    introEndTime,
    playbackRate,
    handlePlaybackStatusUpdate,
    deviceType,
    detail: detail || undefined,
    playbackUrl: localPlaybackUrl,
    onLocalCacheError,
  });

  // TV遥控器处理 - 总是调用hook，但根据设备类型决定是否使用结果
  const tvRemoteHandler = useTVRemoteHandler();

  // 优化的动态样式 - 使用useMemo避免重复计算
  const dynamicStyles = useMemo(() => createResponsiveStyles(deviceType), [deviceType]);

  // 去广告开关需要在首帧前从磁盘读出，否则会先按默认值渲染一次再跳变
  const hydrateAdBlock = useAdBlockStore((s) => s.hydrate);
  useEffect(() => {
    hydrateAdBlock();
  }, [hydrateAdBlock]);

  useEffect(() => {
    const perfStart = performance.now();
    logger.info(`[PERF] PlayScreen useEffect START - source: ${source}, id: ${id}, title: ${title}`);

    setVideoRef(videoRef);
    if (source && id && title) {
      logger.info(`[PERF] Calling loadVideo with episodeIndex: ${episodeIndex}, position: ${position}`);
      loadVideo({ source, id, episodeIndex, position, title });
    } else {
      logger.info(`[PERF] Missing required params - source: ${!!source}, id: ${!!id}, title: ${!!title}`);
    }

    const perfEnd = performance.now();
    logger.info(`[PERF] PlayScreen useEffect END - took ${(perfEnd - perfStart).toFixed(2)}ms`);

    return () => {
      logger.info(`[PERF] PlayScreen unmounting - calling reset()`);
      reset(); // Reset state when component unmounts
    };
  }, [episodeIndex, source, position, setVideoRef, reset, loadVideo, id, title]);

  // 优化的屏幕点击处理
  const onScreenPress = useCallback(() => {
    if (deviceType === "tv") {
      tvRemoteHandler.onScreenPress();
    } else {
      setShowControls(!showControls);
    }
  }, [deviceType, tvRemoteHandler, setShowControls, showControls]);

  useEffect(() => {
    const handleAppStateChange = (nextAppState: AppStateStatus) => {
      if (nextAppState === "background" || nextAppState === "inactive") {
        videoRef.current?.pauseAsync();
      }
    };

    const subscription = AppState.addEventListener("change", handleAppStateChange);

    return () => {
      subscription.remove();
    };
  }, []);

  useEffect(() => {
    const backAction = () => {
      if (showControls) {
        setShowControls(false);
        return true;
      }
      router.back();
      return true;
    };

    const backHandler = BackHandler.addEventListener("hardwareBackPress", backAction);

    return () => backHandler.remove();
  }, [showControls, setShowControls, router]);

  useEffect(() => {
    let timeoutId: NodeJS.Timeout | null = null;

    if (isLoading) {
      timeoutId = setTimeout(() => {
        if (usePlayerStore.getState().isLoading) {
          usePlayerStore.setState({ isLoading: false });
          Toast.show({ type: "error", text1: "播放超时，请重试" });
        }
      }, 60000); // 1 minute
    }

    return () => {
      if (timeoutId) {
        clearTimeout(timeoutId);
      }
    };
  }, [isLoading]);

  if (!detail) {
    return <VideoLoadingAnimation showProgressBar />;
  }

  return (
    <ThemedView focusable style={dynamicStyles.container}>
      <TouchableOpacity
        activeOpacity={1}
        style={dynamicStyles.videoContainer}
        onPress={onScreenPress}
        disabled={deviceType !== "tv" && showControls} // 移动端和平板端在显示控制条时禁用触摸
      >
        {/* 条件渲染Video组件：只有在有有效URL、且去广告清洗完成时才渲染 */}
        {currentEpisode?.url && !holdForAdFilter ? (
          <Video ref={videoRef} style={dynamicStyles.videoPlayer} {...videoProps} />
        ) : (
          <LoadingContainer style={dynamicStyles.loadingContainer} currentEpisode={currentEpisode} />
        )}

        {showControls && deviceType === "tv" && (
          <PlayerControls showControls={showControls} setShowControls={setShowControls} />
        )}

        {/* 非 TV 端没有自绘控制条，去广告开关用悬浮按钮常驻，保证各端都能开启 */}
        {deviceType !== "tv" && <AdBlockButton />}

        <SeekingBar />

        {/* 缓存观感提示：命中本地缓存 / 下一集预取完成后短暂展示，不抢焦点、不遮挡控制条 */}
        {!!cacheHint && !isLoading && (
          <View style={dynamicStyles.cacheHintBadge} pointerEvents="none">
            <Text style={dynamicStyles.cacheHintText}>{cacheHint}</Text>
          </View>
        )}

        {/* 只在Video组件存在且正在加载时显示加载动画覆盖层 */}
        {currentEpisode?.url && isLoading && (
          <View style={dynamicStyles.loadingContainer}>
            <VideoLoadingAnimation showProgressBar />
            <Text style={dynamicStyles.loadingHint}>
              {prefetching
                ? "正在缓冲 · 后台缓存加速中…"
                : "已启用播放缓存 · 正在为你加速加载…"}
            </Text>
          </View>
        )}

        {/* <NextEpisodeOverlay visible={showNextEpisodeOverlay} onCancel={() => setShowNextEpisodeOverlay(false)} /> */}
      </TouchableOpacity>

      <EpisodeSelectionModal />
      <SourceSelectionModal />
      <SpeedSelectionModal />
    </ThemedView>
  );
}
