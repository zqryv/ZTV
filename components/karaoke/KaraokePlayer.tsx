/**
 * K歌 KTV 专用播放器：
 * - 原唱 MV 模式：expo-av Video 全屏播放 MP4（多直链回退 + 签名失效自动重取）。
 * - 伴奏 K 歌模式：expo-av Audio.Sound 独立实例（不占用音乐页单例）播放伴奏 MP3，
 *   大屏滚动 LRC 歌词（当前句高亮放大）+ 播放进度 + 原唱/伴奏一键切换。
 * - MV 取流失败/播放失败自动降级伴奏模式并提示原因；卸载或切歌完整释放资源。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  AppState,
  Image,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { Video, ResizeMode, Audio, AVPlaybackStatus } from "expo-av";
import { useKeepAwake } from "expo-keep-awake";
import { useSafeTVEventHandler } from "@/hooks/useSafeTVEventHandler";
import {
  KaraokeMode,
  KaraokePlayable,
  KaraokeTrack,
} from "@/constants/KaraokeConfig";
import {
  LrcLine,
  fetchKaraokeLyrics,
  findAccompanimentForTrack,
  formatKaraokeDuration,
  resolveKaraokePlayable,
} from "@/services/karaoke";

const VIDEO_LOAD_TIMEOUT_MS = 16000;
const AUDIO_LOAD_TIMEOUT_MS = 15000;
const MAX_AUTO_REFRESH = 2;
/** 起播后 6 秒自动隐藏底部播放栏；任意遥控按键 / 触摸 / 键盘操作立即唤回 */
const CONTROL_BAR_AUTO_HIDE_MS = 6000;

export interface KaraokePlayerProps {
  track: KaraokeTrack;
  initialMode: KaraokeMode;
  /** 外部每次点歌自增的会话标识：仅当它变化时才整曲重启，内部切原唱/伴奏不触发重复加载 */
  sessionKey: string | number;
  queue: KaraokeTrack[];
  onClose: () => void;
  onPlayNextTrack: (track: KaraokeTrack) => void;
  onModeChange?: (mode: KaraokeMode) => void;
}

interface KaraokeControlButtonProps {
  text: string;
  onPress: () => void;
  selected?: boolean;
  accent?: boolean;
  disabled?: boolean;
  testID?: string;
  focusRef?: React.Ref<View>;
  onInteract?: () => void;
}

function KaraokeControlButton({
  text,
  onPress,
  selected = false,
  accent = false,
  disabled = false,
  testID,
  focusRef,
  onInteract,
}: KaraokeControlButtonProps) {
  return (
    <Pressable
      ref={focusRef}
      testID={testID}
      focusable={!disabled}
      disabled={disabled}
      onPress={() => {
        onInteract?.();
        onPress();
      }}
      style={({ focused }) => [
        styles.ctrlButton,
        selected && styles.ctrlButtonSelected,
        accent && styles.ctrlButtonAccent,
        disabled && styles.ctrlButtonDisabled,
        focused && styles.ctrlButtonFocused,
      ]}
    >
      {({ focused }) => (
        <Text
          style={[
            styles.ctrlButtonText,
            (selected || accent) && !focused && styles.ctrlButtonTextAccent,
            focused && styles.ctrlButtonTextStrong,
          ]}
          numberOfLines={1}
        >
          {text}
        </Text>
      )}
    </Pressable>
  );
}

export default function KaraokePlayer({
  track,
  initialMode,
  sessionKey,
  queue,
  onClose,
  onPlayNextTrack,
  onModeChange,
}: KaraokePlayerProps) {
  useKeepAwake();

  const [activeTrack, setActiveTrack] = useState<KaraokeTrack>(track);
  const [playable, setPlayable] = useState<KaraokePlayable | null>(null);
  const [videoIndex, setVideoIndex] = useState(0);
  const [effectiveMode, setEffectiveMode] = useState<KaraokeMode>(initialMode);
  const [loading, setLoading] = useState(true);
  const [isPlaying, setIsPlaying] = useState(false);
  const [positionMs, setPositionMs] = useState(0);
  const [durationMs, setDurationMs] = useState((track.durationSec || 0) * 1000);
  const [notice, setNotice] = useState<string | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [lyrics, setLyrics] = useState<LrcLine[]>([]);
  const [lyricLoading, setLyricLoading] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);

  const videoRef = useRef<Video>(null);
  const soundRef = useRef<Audio.Sound | null>(null);
  const tokenRef = useRef(0);
  const urlIndexRef = useRef(0);
  const refreshCountRef = useRef(0);
  const activeTrackRef = useRef(activeTrack);
  const effectiveModeRef = useRef(effectiveMode);
  const onNextRef = useRef<() => void>(() => {});
  const onModeChangeRef = useRef(onModeChange);
  onModeChangeRef.current = onModeChange;
  const playPauseRef = useRef<View>(null);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const barTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isPlayingRef = useRef(isPlaying);
  const loadingRef = useRef(loading);
  const errorRef = useRef(errorText);

  activeTrackRef.current = activeTrack;
  effectiveModeRef.current = effectiveMode;
  isPlayingRef.current = isPlaying;
  loadingRef.current = loading;
  errorRef.current = errorText;

  const showNotice = useCallback((text: string | null, ms = 5000) => {
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    setNotice(text);
    if (text) {
      noticeTimerRef.current = setTimeout(() => setNotice(null), ms);
    }
  }, []);

  const clearBarTimer = useCallback(() => {
    if (barTimerRef.current) {
      clearTimeout(barTimerRef.current);
      barTimerRef.current = null;
    }
  }, []);

  /** 起播 / 交互后重新开始 6 秒倒计时；仅在真正播放中才隐藏，暂停或出错时保持可见 */
  const scheduleBarHide = useCallback(() => {
    clearBarTimer();
    barTimerRef.current = setTimeout(() => {
      barTimerRef.current = null;
      if (isPlayingRef.current && !loadingRef.current && !errorRef.current) {
        setControlsVisible(false);
      }
    }, CONTROL_BAR_AUTO_HIDE_MS);
  }, [clearBarTimer]);

  const revealControls = useCallback(() => {
    setControlsVisible(true);
    if (isPlayingRef.current && !loadingRef.current && !errorRef.current) {
      scheduleBarHide();
    }
    if (Platform.isTV) {
      setTimeout(() => {
        try {
          playPauseRef.current?.focus?.();
        } catch { /* ignore */ }
      }, 30);
    }
  }, [scheduleBarHide]);

  // 起播状态变化时启动 / 取消自动隐藏；进度回调不参与依赖，避免倒计时被不断重置
  useEffect(() => {
    if (isPlaying && !loading && !errorText) {
      setControlsVisible(true);
      scheduleBarHide();
    } else {
      clearBarTimer();
      setControlsVisible(true);
    }
  }, [isPlaying, loading, errorText, scheduleBarHide, clearBarTimer]);

  // 遥控器任意按键立即唤回播放栏，但不消费事件，不影响返回/快进等既有交互
  useSafeTVEventHandler(useCallback(() => {
    revealControls();
  }, [revealControls]));

  // Web 端方向键 / 回车 / 空格不进入 TV 广播，额外监听键盘唤回
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const onKeyDown = () => revealControls();
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [revealControls]);

  const disposeSound = useCallback(async () => {
    const sound = soundRef.current;
    soundRef.current = null;
    if (!sound) return;
    try {
      sound.setOnPlaybackStatusUpdate(null);
    } catch { /* ignore */ }
    try {
      await sound.stopAsync();
    } catch { /* ignore */ }
    try {
      await sound.unloadAsync();
    } catch { /* ignore */ }
  }, []);

  const loadLyricsForTrack = useCallback((target: KaraokeTrack, token: number) => {
    setLyricLoading(true);
    fetchKaraokeLyrics(target)
      .then((res) => {
        if (tokenRef.current !== token) return;
        setLyrics(res.lines);
        setLyricLoading(false);
      })
      .catch(() => {
        if (tokenRef.current !== token) return;
        setLyrics([]);
        setLyricLoading(false);
      });
  }, []);

  const advanceAudioRef = useRef<
    (urls: string[], headers: Record<string, string> | undefined, token: number) => void
  >(() => undefined);

  const loadAudioUrls = useCallback(
    async (urls: string[], headers: Record<string, string> | undefined, startIdx: number, token: number) => {
      await disposeSound();
      if (tokenRef.current !== token || urls.length === 0) return false;

      for (let i = startIdx; i < urls.length; i++) {
        if (tokenRef.current !== token) return false;
        urlIndexRef.current = i;
        setLoading(true);
        let soundInstance: Audio.Sound | null = null;
        try {
          await Audio.setAudioModeAsync({
            playsInSilentModeIOS: true,
            staysActiveInBackground: false,
            shouldDuckAndroid: true,
          });
          const loadPromise = Audio.Sound.createAsync(
            { uri: urls[i], ...(headers ? { headers } : {}) },
            { shouldPlay: true, progressUpdateIntervalMillis: 500 },
            (status: AVPlaybackStatus) => {
              if (tokenRef.current !== token) return;
              if (!status.isLoaded) {
                if ("error" in status && status.error) {
                  advanceAudioRef.current(urls, headers, token);
                }
                return;
              }
              setIsPlaying(status.isPlaying);
              setPositionMs(status.positionMillis || 0);
              if (status.durationMillis) setDurationMs(status.durationMillis);
              setLoading(status.isBuffering && !status.isPlaying);
              if (status.didJustFinish && !status.isLooping) {
                onNextRef.current();
              }
            }
          );
          const timeoutPromise = new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error("伴奏加载超时")), AUDIO_LOAD_TIMEOUT_MS)
          );
          const result = await Promise.race([loadPromise, timeoutPromise]);
          if (tokenRef.current !== token) {
            try {
              await result.sound.unloadAsync();
            } catch { /* ignore */ }
            return false;
          }
          soundInstance = result.sound;
          soundRef.current = soundInstance;
          setLoading(false);
          setIsPlaying(true);
          setErrorText(null);
          return true;
        } catch {
          if (soundInstance) {
            try {
              await soundInstance.unloadAsync();
            } catch { /* ignore */ }
          }
        }
      }
      return false;
    },
    [disposeSound]
  );

  const advanceAudioLine = useCallback(
    async (urls: string[], headers: Record<string, string> | undefined, token: number) => {
      const nextIdx = urlIndexRef.current + 1;
      if (nextIdx < urls.length) {
        const ok = await loadAudioUrls(urls, headers, nextIdx, token);
        if (ok) return;
      }
      // 所有候选失败：现取新签名直链重试（防止签名过期）
      const currentTrack = activeTrackRef.current;
      if (refreshCountRef.current < MAX_AUTO_REFRESH && tokenRef.current === token && currentTrack.rid) {
        refreshCountRef.current += 1;
        showNotice(`正在自动更换伴奏线路（第 ${refreshCountRef.current} 次）…`);
        try {
          const fresh = await resolveKaraokePlayable(currentTrack, "accompaniment");
          if (tokenRef.current !== token) return;
          if (fresh.urls.length > 0) {
            const ok = await loadAudioUrls(fresh.urls, fresh.headers, 0, token);
            if (ok) {
              showNotice("已自动切换新伴奏地址", 3000);
              return;
            }
          }
        } catch { /* ignore */ }
      }
      if (tokenRef.current === token) {
        setLoading(false);
        setIsPlaying(false);
        setErrorText("伴奏线路暂时无法播放，请点「重唱」重试或返回选其它歌曲");
      }
    },
    [loadAudioUrls, showNotice]
  );

  useEffect(() => {
    advanceAudioRef.current = (urls, headers, token) => {
      void advanceAudioLine(urls, headers, token);
    };
  }, [advanceAudioLine]);

  const startPlayback = useCallback(
    async (targetTrack: KaraokeTrack, targetMode: KaraokeMode) => {
      const token = ++tokenRef.current;
      setLoading(true);
      setErrorText(null);
      setPositionMs(0);
      setPlayable(null);
      setActiveTrack(targetTrack);
      setEffectiveMode(targetMode);
      setDurationMs((targetTrack.durationSec || 0) * 1000);
      refreshCountRef.current = 0;
      clearBarTimer();
      setControlsVisible(true);
      void disposeSound();
      void videoRef.current?.unloadAsync().catch(() => undefined);
      loadLyricsForTrack(targetTrack, token);

      try {
        const resolved = await resolveKaraokePlayable(targetTrack, targetMode);
        if (tokenRef.current !== token) return;
        setPlayable(resolved);
        setActiveTrack(resolved.track);
        setEffectiveMode(resolved.mode);
        onModeChangeRef.current?.(resolved.mode);
        activeTrackRef.current = resolved.track;
        effectiveModeRef.current = resolved.mode;
        setDurationMs((resolved.track.durationSec || targetTrack.durationSec || 0) * 1000);

        setVideoIndex(0);
        if (resolved.fallbackReason) {
          showNotice(resolved.fallbackReason, 6000);
          loadLyricsForTrack(resolved.track, token);
        }

        if (resolved.kind === "audio") {
          const ok = await loadAudioUrls(resolved.urls, resolved.headers, 0, token);
          if (!ok && tokenRef.current === token) {
            await advanceAudioLine(resolved.urls, resolved.headers, token);
          }
        } else {
          // Video 组件渲染后自动播放，由 onLoad / 超时看门狗确认起播
          setLoading(true);
        }
      } catch (err) {
        if (tokenRef.current !== token) return;
        setLoading(false);
        setErrorText(err instanceof Error ? err.message : "音源加载失败，请稍后重试");
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [advanceAudioLine, clearBarTimer, disposeSound, loadAudioUrls, loadLyricsForTrack, showNotice]
  );

  // 歌曲列表切换（上一首 / 下一首 / 外部换歌）时按当前模式重新起播
  useEffect(() => {
    void startPlayback(track, initialMode);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionKey]);

  // 卸载释放全部资源
  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      if (state !== "active") {
        if (soundRef.current) void soundRef.current.pauseAsync().catch(() => undefined);
        if (videoRef.current) void videoRef.current.pauseAsync().catch(() => undefined);
        setIsPlaying(false);
      }
    });
    const videoNode = videoRef.current;
    return () => {
      tokenRef.current += 1;
      sub.remove();
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
      clearBarTimer();
      void disposeSound();
      void videoNode?.unloadAsync().catch(() => undefined);
    };
  }, [clearBarTimer, disposeSound]);

  // MV 起播超时看门狗：超时切下一条直链或自动重取
  useEffect(() => {
    if (!playable || playable.kind !== "video" || !loading) return;
    const token = tokenRef.current;
    const timer = setTimeout(() => {
      if (tokenRef.current !== token) return;
      void handleVideoFailure();
    }, VIDEO_LOAD_TIMEOUT_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playable, videoIndex, loading]);

  const handleVideoFailure = async () => {
    const currentPlayable = playable;
    if (!currentPlayable || currentPlayable.kind !== "video") return;
    if (videoIndex + 1 < currentPlayable.urls.length) {
      setVideoIndex(videoIndex + 1);
      setLoading(true);
      setErrorText(null);
      return;
    }
    if (refreshCountRef.current < MAX_AUTO_REFRESH && activeTrack.rid) {
      refreshCountRef.current += 1;
      showNotice("MV 线路自动重取新地址…");
      try {
        const fresh = await resolveKaraokePlayable(activeTrack, "mv");
        if (fresh.kind === "video" && fresh.urls.length > 0) {
          setVideoIndex(0);
          setPlayable(fresh);
          setLoading(true);
          return;
        }
      } catch { /* ignore */ }
    }
    // MV 彻底不可用：自动切伴奏模式（带原因提示）
    showNotice("该 MV 播放线路暂时不可用，已自动切换伴奏模式", 6000);
    await startPlayback(activeTrack, "accompaniment");
  };

  const togglePlay = async () => {
    if (loading) return;
    if (playable?.kind === "video") {
      if (videoRef.current) {
        if (isPlaying) await videoRef.current.pauseAsync();
        else await videoRef.current.playAsync();
      }
      return;
    }
    const sound = soundRef.current;
    if (!sound) return;
    if (isPlaying) await sound.pauseAsync();
    else await sound.playAsync();
  };

  const seekBy = async (deltaMs: number) => {
    const target = Math.max(0, Math.min(durationMs || Infinity, positionMs + deltaMs));
    if (playable?.kind === "video") {
      await videoRef.current?.setPositionAsync(target);
    } else if (soundRef.current) {
      await soundRef.current.setPositionAsync(target);
    }
    setPositionMs(target);
  };

  const restart = async () => {
    setPositionMs(0);
    if (playable?.kind === "video") {
      await videoRef.current?.setPositionAsync(0);
      await videoRef.current?.playAsync();
    } else if (soundRef.current) {
      await soundRef.current.setPositionAsync(0);
      await soundRef.current.playAsync();
    } else {
      void startPlayback(activeTrack, effectiveMode);
    }
  };

  const handleSwitchMode = async (nextMode: KaraokeMode) => {
    if (nextMode === effectiveMode || loading) return;
    if (nextMode === "mv" && activeTrack.isAccompaniment) {
      // startPlayback -> resolveKaraokePlayable 内部会现搜原唱 MV 曲目
      await startPlayback(activeTrack, "mv");
    } else if (nextMode === "accompaniment" && !activeTrack.isAccompaniment) {
      const accTrack = await findAccompanimentForTrack(activeTrack);
      await startPlayback(accTrack, "accompaniment");
    } else {
      await startPlayback(activeTrack, nextMode);
    }
  };

  const currentQueueIndex = useMemo(
    () => queue.findIndex((t) => t.id === activeTrack.id || (activeTrack.rid && t.rid === activeTrack.rid)),
    [queue, activeTrack]
  );

  const stepTrack = (dir: 1 | -1) => {
    if (queue.length === 0) return;
    const base = currentQueueIndex >= 0 ? currentQueueIndex : 0;
    const next = (base + dir + queue.length) % queue.length;
    onPlayNextTrack(queue[next]);
  };

  onNextRef.current = () => stepTrack(1);

  const lyricIndex = useMemo(() => {
    if (lyrics.length === 0) return -1;
    let idx = -1;
    for (let i = 0; i < lyrics.length; i++) {
      if (lyrics[i].timeMs <= positionMs + 250) idx = i;
      else break;
    }
    return idx;
  }, [lyrics, positionMs]);

  const progress = durationMs > 0 ? Math.min(1, Math.max(0, positionMs / durationMs)) : 0;
  const isVideo = playable?.kind === "video";

  return (
    <View style={styles.root} testID="karaoke-player" onTouchStart={revealControls}>
      {isVideo && playable ? (
        <Video
          key={`video-${videoIndex}-${playable.urls[videoIndex]}`}
          ref={videoRef}
          style={StyleSheet.absoluteFill}
          source={{ uri: playable.urls[videoIndex] || playable.urls[0], ...(playable.headers ? { headers: playable.headers } : {}) }}
          resizeMode={ResizeMode.CONTAIN}
          shouldPlay
          useNativeControls={false}
          progressUpdateIntervalMillis={500}
          onLoad={() => setLoading(false)}
          onReadyForDisplay={() => {
            setLoading(false);
            setIsPlaying(true);
          }}
          onError={() => void handleVideoFailure()}
          onPlaybackStatusUpdate={(status: AVPlaybackStatus) => {
            if (!status.isLoaded) {
              if ("error" in status && status.error) void handleVideoFailure();
              return;
            }
            setIsPlaying(status.isPlaying);
            setPositionMs(status.positionMillis || 0);
            if (status.durationMillis) setDurationMs(status.durationMillis);
            if (status.didJustFinish && !status.isLooping) stepTrack(1);
          }}
        />
      ) : (
        <View style={styles.audioStage}>
          <View style={styles.audioHeaderCard}>
            {activeTrack.cover ? (
              <Image source={{ uri: activeTrack.cover }} style={styles.cover} />
            ) : (
              <View style={styles.coverPlaceholder}>
                <Text style={styles.coverPlaceholderText}>OK</Text>
              </View>
            )}
            <View style={styles.audioMeta}>
              <Text style={styles.songTitle} numberOfLines={1}>{activeTrack.title}</Text>
              <Text style={styles.songArtist} numberOfLines={1}>
                {activeTrack.artist} · 伴奏 K 歌模式
              </Text>
            </View>
          </View>

          <View style={styles.lyricBox}>
            {lyrics.length > 0 ? (
              [-2, -1, 0, 1, 2].map((offset) => {
                const index = (lyricIndex < 0 ? 0 : lyricIndex) + offset;
                if (index < 0 || index >= lyrics.length) {
                  return <View key={`empty-${offset}`} style={styles.lyricSpacer} />;
                }
                const active = lyricIndex >= 0 && index === lyricIndex;
                const near = Math.abs(offset) === 1;
                return (
                  <Text
                    key={`lrc-${index}-${lyrics[index].timeMs}`}
                    style={[
                      styles.lyricLine,
                      near && styles.lyricLineNear,
                      active && styles.lyricLineActive,
                    ]}
                    numberOfLines={1}
                  >
                    {lyrics[index].text}
                  </Text>
                );
              })
            ) : (
              <Text style={styles.lyricEmpty}>
                {lyricLoading ? "歌词加载中…" : "本曲暂无逐行歌词，跟着伴奏一起唱吧"}
              </Text>
            )}
          </View>
        </View>
      )}

      {loading ? (
        <View style={styles.loadingOverlay} pointerEvents="none">
          <ActivityIndicator size="large" color="#00E6A8" />
          <Text style={styles.loadingText}>
            {effectiveMode === "mv" ? "正在连接 MV 高清线路…" : "正在加载 KTV 伴奏…"}
          </Text>
        </View>
      ) : null}

      {notice ? (
        <View style={styles.noticeBar} pointerEvents="none">
          <Text style={styles.noticeText} numberOfLines={2}>{notice}</Text>
        </View>
      ) : null}

      {controlsVisible ? (
        <View style={styles.bottomBar} testID="karaoke-control-bar">
          <View style={styles.progressRow}>
            <Text style={styles.timeText}>{formatKaraokeDuration(positionMs / 1000)}</Text>
            <View style={styles.progressTrack}>
              <View style={[styles.progressFill, { flex: Math.max(progress, 0.001) }]} />
              <View style={{ flex: Math.max(1 - progress, 0.001) }} />
            </View>
            <Text style={styles.timeText}>{formatKaraokeDuration(durationMs / 1000)}</Text>
          </View>

          <View style={styles.songBarRow}>
            <View style={styles.nowPlayingTextWrap}>
              <Text style={styles.nowPlayingTitle} numberOfLines={1}>
                {activeTrack.title} · {activeTrack.artist}
              </Text>
              <Text style={styles.nowPlayingSub} numberOfLines={1}>
                {effectiveMode === "mv" ? "原唱 MV" : "伴奏 K 歌"} · 来源：{activeTrack.sourceLabel}
              </Text>
            </View>
            <View style={styles.controlsRow}>
              <KaraokeControlButton
                text="返回点歌"
                onPress={onClose}
                onInteract={revealControls}
                testID="karaoke-close-player"
              />
              <KaraokeControlButton
                text="上一首"
                onPress={() => stepTrack(-1)}
                onInteract={revealControls}
                disabled={queue.length <= 1}
              />
              <KaraokeControlButton
                text={loading ? "加载中" : isPlaying ? "暂停" : "播放"}
                onPress={() => void togglePlay()}
                onInteract={revealControls}
                accent={isPlaying}
                testID="karaoke-toggle-play"
                focusRef={Platform.isTV ? playPauseRef : undefined}
              />
              <KaraokeControlButton
                text="下一首"
                onPress={() => stepTrack(1)}
                onInteract={revealControls}
                disabled={queue.length <= 1}
                testID="karaoke-next-track"
              />
              <KaraokeControlButton text="重唱" onPress={() => void restart()} onInteract={revealControls} />
              <KaraokeControlButton text="快退10s" onPress={() => void seekBy(-10000)} onInteract={revealControls} />
              <KaraokeControlButton text="快进10s" onPress={() => void seekBy(10000)} onInteract={revealControls} />
              <KaraokeControlButton
                text={effectiveMode === "mv" ? "切伴奏" : "原唱MV"}
                onPress={() => void handleSwitchMode(effectiveMode === "mv" ? "accompaniment" : "mv")}
                onInteract={revealControls}
                selected
                disabled={loading}
                testID="karaoke-switch-mode"
              />
            </View>
          </View>
        </View>
      ) : null}

      {errorText ? (
        <View style={styles.errorBox}>
          <Text style={styles.errorText} numberOfLines={3}>{errorText}</Text>
          <View style={styles.errorActions}>
            <KaraokeControlButton text="重试本曲" accent onPress={() => void startPlayback(activeTrack, effectiveMode)} onInteract={revealControls} />
            <KaraokeControlButton text="返回点歌" onPress={onClose} onInteract={revealControls} />
          </View>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: "#05070B",
  },
  audioStage: {
    flex: 1,
    paddingHorizontal: 48,
    paddingTop: 48,
    paddingBottom: 190,
    alignItems: "center",
    justifyContent: "flex-start",
  },
  audioHeaderCard: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "rgba(26,33,43,0.72)",
    borderRadius: 18,
    padding: 16,
    marginBottom: 28,
    minWidth: 420,
    maxWidth: "90%",
    borderWidth: 1,
    borderColor: "rgba(0,230,168,0.22)",
  },
  cover: {
    width: 88,
    height: 88,
    borderRadius: 10,
    marginRight: 18,
  },
  coverPlaceholder: {
    width: 88,
    height: 88,
    borderRadius: 10,
    marginRight: 18,
    backgroundColor: "rgba(0,230,168,0.16)",
    alignItems: "center",
    justifyContent: "center",
  },
  coverPlaceholderText: {
    color: "#00E6A8",
    fontSize: 28,
    fontWeight: "bold",
  },
  audioMeta: {
    flexShrink: 1,
    minWidth: 240,
  },
  songTitle: {
    color: "#FFFFFF",
    fontSize: 26,
    fontWeight: "bold",
  },
  songArtist: {
    color: "#B9C4D2",
    fontSize: 16,
    marginTop: 6,
  },
  lyricBox: {
    alignItems: "center",
    justifyContent: "center",
    width: "100%",
    minHeight: 280,
  },
  lyricLine: {
    fontSize: 24,
    color: "rgba(255,255,255,0.32)",
    marginVertical: 8,
    textAlign: "center",
  },
  lyricLineNear: {
    fontSize: 28,
    color: "rgba(255,255,255,0.68)",
  },
  lyricLineActive: {
    fontSize: 36,
    fontWeight: "bold",
    color: "#00E6A8",
    marginVertical: 12,
  },
  lyricSpacer: {
    height: 38,
  },
  lyricEmpty: {
    fontSize: 24,
    color: "#8793A5",
  },
  loadingOverlay: {
    position: "absolute",
    top: "42%",
    alignSelf: "center",
    alignItems: "center",
    backgroundColor: "rgba(11,14,19,0.78)",
    paddingHorizontal: 28,
    paddingVertical: 18,
    borderRadius: 14,
  },
  loadingText: {
    color: "#ECEDEE",
    fontSize: 15,
    marginTop: 10,
  },
  noticeBar: {
    position: "absolute",
    bottom: 156,
    alignSelf: "center",
    maxWidth: "86%",
    backgroundColor: "rgba(0,230,168,0.16)",
    borderWidth: 1,
    borderColor: "#00E6A8",
    borderRadius: 10,
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  noticeText: {
    color: "#00E6A8",
    fontSize: 14,
    textAlign: "center",
  },
  bottomBar: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: "rgba(11,14,19,0.90)",
    paddingHorizontal: 24,
    paddingTop: 10,
    paddingBottom: 14,
  },
  progressRow: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: 8,
  },
  timeText: {
    color: "#B9C4D2",
    fontSize: 13,
    width: 44,
    textAlign: "center",
  },
  progressTrack: {
    flex: 1,
    height: 5,
    backgroundColor: "#2A3342",
    borderRadius: 3,
    flexDirection: "row",
    overflow: "hidden",
    marginHorizontal: 8,
  },
  progressFill: {
    backgroundColor: "#00E6A8",
    height: "100%",
  },
  songBarRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: 8,
  },
  nowPlayingTextWrap: {
    maxWidth: "28%",
    minWidth: 180,
  },
  nowPlayingTitle: {
    color: "#FFFFFF",
    fontSize: 15,
    fontWeight: "600",
  },
  nowPlayingSub: {
    color: "#8793A5",
    fontSize: 12,
    marginTop: 2,
  },
  controlsRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    flexShrink: 1,
  },
  ctrlButton: {
    paddingHorizontal: 14,
    paddingVertical: 10,
    minHeight: 44,
    borderRadius: 8,
    borderWidth: 2,
    borderColor: "#262F3B",
    backgroundColor: "#1A212B",
    alignItems: "center",
    justifyContent: "center",
  },
  ctrlButtonSelected: {
    borderColor: "rgba(0,230,168,0.6)",
    backgroundColor: "rgba(0,230,168,0.12)",
  },
  ctrlButtonAccent: {
    backgroundColor: "rgba(0,230,168,0.22)",
    borderColor: "#00E6A8",
  },
  ctrlButtonDisabled: {
    opacity: 0.4,
  },
  ctrlButtonFocused: {
    borderColor: "#00E6A8",
    borderWidth: 3,
    backgroundColor: "#00E6A8",
    elevation: 8,
  },
  ctrlButtonText: {
    color: "#FFFFFF",
    fontSize: 14,
    fontWeight: "500",
  },
  ctrlButtonTextAccent: {
    color: "#00E6A8",
  },
  ctrlButtonTextStrong: {
    color: "#04201A",
  },
  errorBox: {
    position: "absolute",
    alignSelf: "center",
    top: "34%",
    backgroundColor: "rgba(20,24,32,0.96)",
    borderColor: "#FF6B6B",
    borderWidth: 1,
    borderRadius: 14,
    padding: 20,
    width: "80%",
    maxWidth: 560,
  },
  errorText: {
    color: "#FF8A8A",
    fontSize: 16,
    textAlign: "center",
    lineHeight: 24,
  },
  errorActions: {
    flexDirection: "row",
    justifyContent: "center",
    gap: 12,
    marginTop: 14,
  },
});
