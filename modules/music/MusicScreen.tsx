/**
 * 在线音乐页（v2.8.1 重写）。
 *
 * 重写原因：2.8.0 的音乐页只有一个「试听」音源，且播放器把空地址直接交给
 * expo-av，用户点任何一首歌都只会看到「无法连接该音频源」。本版从数据层到
 * 播放器整条链路重做：
 *
 *  1) 数据层：多曲库聚合（网易云 / 酷我 / QQ / JOOX / 酷狗 / 咪咕），
 *     支持关键词检索、榜单、风格浏览、完整曲目；
 *  2) 播放链路：`preparePlayback()` 先解析真实取流地址（含码率降级、换源、
 *     防盗链请求头），再交给 `audioPlayer`，失败会给出可读原因；
 *  3) 播放器：进度拖动、上一首/下一首、循环/随机、音量、音质切换、
 *     封面 + 主色氛围、带时间轴的歌词逐行高亮；
 *  4) 内容组织：推荐 / 搜索 / 榜单 / 收藏 / 最近 五个板块，
 *     收藏与最近播放持久化，重启后仍在。
 *
 * 布局沿用「左栏正在播放 + 右栏内容」的大屏分栏与统一紧凑标尺，
 * 手机端为单列（左栏折叠到顶部），所有尺寸来自 useCompactLayout。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  View,
  StyleSheet,
  FlatList,
  TouchableOpacity,
  ScrollView,
  TextInput,
  Modal,
  Alert,
  Image,
} from "react-native";
import { useFocusEffect } from "@react-navigation/native";
import { LinearGradient } from "expo-linear-gradient";
import {
  Music2,
  Play,
  Pause,
  SkipBack,
  SkipForward,
  Repeat,
  Repeat1,
  Shuffle,
  Plus,
  Volume2,
  ListMusic,
  Trash2,
  X,
  RefreshCw,
  Heart,
  Mic2,
  Disc3,
  BarChart3,
  Clock,
  Square,
  Radio,
} from "lucide-react-native";
import Toast from "react-native-toast-message";
import { useLocalSearchParams, useRouter } from "expo-router";
import { ThemedView } from "@/components/ThemedView";
import { ThemedText } from "@/components/ThemedText";
import { StyledButton } from "@/components/StyledButton";
import { SearchInput } from "@/components/SearchInput";
import { FocusablePressable } from "@/components/FocusablePressable";
import { FocusableTextInput } from "@/components/FocusableTextInput";
import { loadMusicCore, preparePlayback, recordMusicFailure, restoreMusicQuery } from "./musicCore";
import { Colors } from "@/constants/Colors";
import { useResponsiveLayout } from "@/hooks/useResponsiveLayout";
import { useCompactLayout, CompactMetrics } from "@/utils/DesignTokens";
import { useSafeTVEventHandler } from "@/hooks/useSafeTVEventHandler";
import { getCommonResponsiveStyles } from "@/utils/ResponsiveStyles";
import ResponsiveNavigation from "@/components/navigation/ResponsiveNavigation";
import ResponsiveHeader from "@/components/navigation/ResponsiveHeader";
import { useAudioStore, QualitySetting } from "@/stores/audioStore";
import { audioPlayer, INITIAL_AUDIO_STATE, AudioPlaybackState } from "@/services/audioPlayer";
import {
  MusicTrack,
  MusicSourceId,
  MUSIC_GENRES,
  MUSIC_SOURCES,
} from "@/constants/AudioLibrary";
import { MUSIC_PROVIDERS, MusicProvider, QUALITY_LABELS } from "@/services/musicApi";
import { MUSIC_CHARTS, loadChart } from "@/services/onlineMusic";
import Logger from "@/utils/Logger";

const logger = Logger.withTag("MusicScreen");

const formatTime = (ms: number) => {
  if (!ms || ms < 0) return "00:00";
  const total = Math.floor(ms / 1000);
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
};

/** 板块：推荐 / 搜索 / 榜单 / 收藏 / 最近 */
type Board = "discover" | "search" | "charts" | "favorites" | "history";

const BOARDS: Array<{ id: Board; label: string }> = [
  { id: "discover", label: "推荐" },
  { id: "search", label: "搜索" },
  { id: "charts", label: "榜单" },
  { id: "favorites", label: "收藏" },
  { id: "history", label: "最近" },
];

export default function MusicScreen() {
  const responsiveConfig = useResponsiveLayout();
  const commonStyles = getCommonResponsiveStyles(responsiveConfig);
  const { spacing } = responsiveConfig;
  const metrics = useCompactLayout();
  const { isWide, isTVLike } = metrics;
  const router = useRouter();
  // 从搜索页点歌曲跳转过来时携带 q（检索词）/ play（要直接播放的歌名）/ artist
  const routeParams = useLocalSearchParams<{ q?: string; play?: string; artist?: string }>();
  const routeQuery = typeof routeParams.q === "string" ? routeParams.q.trim() : "";
  const routePlay = typeof routeParams.play === "string" ? routeParams.play.trim() : "";
  const routeArtist = typeof routeParams.artist === "string" ? routeParams.artist.trim() : "";
  // 按扣除侧栏 / 顶栏后的真实可用宽度推导右栏，避免 Web 大屏被侧栏挤压
  const rightWidth = isWide
    ? Math.max(240, Math.round(metrics.contentWidth - metrics.leftWidth - metrics.gap * 1.5))
    : Math.max(240, metrics.contentWidth);
  const gridColumns = isWide ? Math.min(3, metrics.columns) : 1;

  const {
    tracks,
    playlists,
    currentTrackId,
    activePlaylistId,
    repeatMode,
    shuffle,
    volume,
    favorites,
    history,
    quality,
    loadCustomSources,
    addCustomTrack,
    removeCustomTrack,
    setCurrentTrack,
    setActivePlaylist,
    cycleRepeat,
    toggleShuffle,
    setVolume,
    setQuality,
    toggleFavorite,
    pushHistory,
    clearHistory,
    getPlaylistTracks,
    getNextTrackId,
    getPrevTrackId,
    setOnlineTracks,
  } = useAudioStore();

  const [playback, setPlayback] = useState<AudioPlaybackState>(INITIAL_AUDIO_STATE);
  /** 已解析过取流地址的当前曲目（含封面 / 歌词），与 store 里的检索结果分离 */
  const [nowPlaying, setNowPlaying] = useState<MusicTrack | null>(null);
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [autoNext, setAutoNext] = useState(true);
  const [addModalVisible, setAddModalVisible] = useState(false);
  const [qualityModalVisible, setQualityModalVisible] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newArtist, setNewArtist] = useState("");
  const [newUrl, setNewUrl] = useState("");
  const [progressWidth, setProgressWidth] = useState(0);

  const [board, setBoard] = useState<Board>("discover");
  const [sourceMode, setSourceMode] = useState<MusicSourceId>("latest");
  const [provider, setProvider] = useState<MusicProvider | "all">("all");
  const [chartId, setChartId] = useState<string>(MUSIC_CHARTS[0].id);
  const [searchText, setSearchText] = useState("");
  const [genre, setGenre] = useState<string>("全部");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [discoverOpen, setDiscoverOpen] = useState(isWide);
  const [listVisible, setListVisible] = useState(true);
  const [lyricsVisible, setLyricsVisible] = useState(false);
  const [volumeVisible, setVolumeVisible] = useState(false);

  const lyricsRef = useRef<ScrollView>(null);
  const titleInputRef = useRef<TextInput>(null);
  const artistInputRef = useRef<TextInput>(null);
  const urlInputRef = useRef<TextInput>(null);

  useEffect(() => {
    // 无感记忆：重进页面恢复上次检索词
    void restoreMusicQuery().then((query) => {
      if (query) setSearchText(query);
    });
  }, []);

  /** 列表数据源：按板块决定 */
  const displayTracks: MusicTrack[] = useMemo(() => {
    if (board === "favorites") return favorites;
    if (board === "history") return history;
    if (board === "discover" && sourceMode === "builtin") {
      const q = searchText.trim().toLowerCase();
      return tracks.filter((t) => {
        if (genre !== "全部" && t.genre !== genre) return false;
        if (q && !`${t.title} ${t.artist} ${t.album || ""}`.toLowerCase().includes(q)) return false;
        return true;
      });
    }
    return getPlaylistTracks();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [board, favorites, history, sourceMode, tracks, genre, searchText, getPlaylistTracks, activePlaylistId]);

  /** 当前曲目：优先用已解析的 nowPlaying，其次用列表里的检索结果 */
  const currentTrack = useMemo(() => {
    if (nowPlaying && nowPlaying.id === currentTrackId) return nowPlaying;
    return tracks.find((t) => t.id === currentTrackId) ?? favorites.find((t) => t.id === currentTrackId) ?? null;
  }, [nowPlaying, currentTrackId, tracks, favorites]);

  useEffect(() => {
    void loadCustomSources();
  }, [loadCustomSources]);

  /** 失焦立即停止并释放播放器（Stack 中离开页面不会卸载组件） */
  useFocusEffect(
    useCallback(() => {
      audioPlayer.setListener(setPlayback);
      return () => {
        audioPlayer.setListener(null);
        void audioPlayer.stop();
        setPlayback(INITIAL_AUDIO_STATE);
      };
    }, []),
  );

  /** 统一加载音源（曲库检索 / 榜单 / 电台） */
  const loadSource = useCallback(
    async (mode: MusicSourceId, kw: string, g: string, p: MusicProvider | "all", quiet = false) => {
      if (mode === "builtin") {
        setOnlineTracks([]);
        setActivePlaylist("playlist-all");
        setError(null);
        return;
      }
      setLoading(true);
      setError(null);
      try {
        const core = await loadMusicCore(mode, kw, g, p);
        if (core.tracks.length === 0) throw new Error("empty result");
        setOnlineTracks(core.tracks);
        if (!quiet) {
          Toast.show({
            type: "success",
            text1: `已加载 ${core.tracks.length} 首${core.fromCache ? "（缓存）" : ""}`,
          });
        }
      } catch (err) {
        recordMusicFailure();
        logger.info("loadSource failed:", err);
        setOnlineTracks([]);
        setError("在线曲库暂时不可用，可切换曲库、换关键词，或稍后重试");
      } finally {
        setLoading(false);
      }
    },
    [setOnlineTracks, setActivePlaylist],
  );

  /** 加载榜单 */
  const loadChartBoard = useCallback(
    async (id: string) => {
      setLoading(true);
      setError(null);
      try {
        const results = await loadChart(id, 40);
        if (results.length === 0) throw new Error("empty chart");
        setOnlineTracks(results);
      } catch (err) {
        logger.info("loadChart failed:", err);
        setError("榜单加载失败，请检查网络后重试");
      } finally {
        setLoading(false);
      }
    },
    [setOnlineTracks],
  );

  /**
   * 播放一首歌：解析取流地址 → 播放 → 记录历史。
   * 这是 2.8.0 缺失的关键一步（旧实现直接把空 url 交给播放器）。
   */
  const startTrack = useCallback(
    async (track: MusicTrack | null) => {
      if (!track) return;
      setCurrentTrack(track.id);
      setAutoNext(true);
      setResolvingId(track.id);
      setError(null);
      try {
        const prepared = await preparePlayback(track, quality);
        setNowPlaying(prepared.track);
        const ok = await audioPlayer.play(prepared.url, prepared.fallbackUrls, {
          headers: prepared.headers,
        });
        await audioPlayer.setVolume(volume);
        if (!ok) {
          setError("该曲目暂时无法播放，已尝试备用地址，请换一首或切换曲库");
          return;
        }
        void pushHistory(prepared.track);
      } catch (err) {
        const message = err instanceof Error ? err.message : "取流失败";
        logger.info("preparePlayback failed:", message);
        setError(message);
      } finally {
        setResolvingId(null);
      }
    },
    [quality, volume, setCurrentTrack, pushHistory],
  );

  const startById = useCallback(
    (id: string | null) => {
      if (!id) return;
      const track =
        tracks.find((t) => t.id === id) ??
        favorites.find((t) => t.id === id) ??
        history.find((t) => t.id === id) ??
        null;
      void startTrack(track);
    },
    [tracks, favorites, history, startTrack],
  );
  const handleNext = useCallback(async () => {
    const next = getNextTrackId();
    if (next) startById(next);
    else setPlayback((p) => ({ ...p, isPlaying: false }));
  }, [getNextTrackId, startById]);

  const handlePrev = useCallback(async () => {
    if (playback.positionMs > 3000) {
      await audioPlayer.seekTo(0);
      return;
    }
    const prev = getPrevTrackId();
    if (prev) startById(prev);
  }, [playback.positionMs, getPrevTrackId, startById]);

  /** 明确的「停止」：停止播放 + 卸载 Sound + 复位音频会话 */
  const handleStop = useCallback(async () => {
    setAutoNext(false);
    await audioPlayer.stop();
  }, []);

  // 播完自动下一首 / 单曲循环
  useEffect(() => {
    if (!playback.didFinish || !autoNext) return;
    if (repeatMode === "one" && currentTrack) {
      void startTrack(currentTrack);
      return;
    }
    const next = getNextTrackId();
    if (next) startById(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playback.didFinish]);

  const handleToggle = async () => {
    if (!currentTrack) {
      await startTrack(displayTracks[0] ?? null);
      return;
    }
    if (!audioPlayer.hasActiveSound()) {
      await startTrack(currentTrack);
      return;
    }
    await audioPlayer.toggle();
  };

  const handleSearch = useCallback(() => {
    setBoard("search");
    setSourceMode("latest");
    void loadSource("latest", searchText.trim(), genre, provider);
  }, [searchText, genre, provider, loadSource]);

  const switchSource = useCallback(
    (mode: MusicSourceId) => {
      setSourceMode(mode);
      setSearchText("");
      setBoard("discover");
      void loadSource(mode, "", genre, provider);
    },
    [genre, provider, loadSource],
  );

  const switchProvider = useCallback(
    (p: MusicProvider | "all") => {
      setProvider(p);
      if (sourceMode !== "builtin" && board !== "charts") {
        void loadSource(sourceMode, searchText.trim(), genre, p, true);
      }
    },
    [sourceMode, board, searchText, genre, loadSource],
  );

  const switchGenre = useCallback(
    (g: string) => {
      setGenre(g);
      setBoard("discover");
      if (sourceMode !== "builtin") {
        void loadSource(sourceMode, searchText.trim(), g, provider, true);
      }
    },
    [sourceMode, searchText, provider, loadSource],
  );

  /**
   * 首屏自动加载推荐内容。
   * 2.8.0 首次进入音乐页是空白页，必须手动点「刷新」才有内容 ——
   * 用户的第一印象就是「在线音乐坏了」。这里改为进页面即加载。
   */
  const bootstrappedRef = useRef(false);
  useEffect(() => {
    if (bootstrappedRef.current) return;
    // 带检索词从搜索页跳转过来时由下方专用 effect 负责加载，不先加载默认榜单
    if (routeQuery) {
      bootstrappedRef.current = true;
      return;
    }
    if (tracks.length > 0) {
      bootstrappedRef.current = true;
      return;
    }
    bootstrappedRef.current = true;
    void loadSource("latest", "", "全部", "all", true);
  }, [routeQuery, tracks.length, loadSource]);

  /**
   * 搜索页点歌曲 → 携带 q/play/artist 进入本页：自动检索并直接播放对应曲目。
   * 用签名去重，避免同一组参数在状态更新时反复触发。
   */
  const consumedRouteRef = useRef<string | null>(null);
  useEffect(() => {
    if (!routeQuery) return;
    const signature = `${routeQuery}|${routePlay}|${routeArtist}`;
    if (consumedRouteRef.current === signature) return;
    consumedRouteRef.current = signature;
    bootstrappedRef.current = true;
    setSearchText(routeQuery);
    setBoard("search");
    setSourceMode("latest");
    setGenre("全部");
    setProvider("all");
    void (async () => {
      setLoading(true);
      setError(null);
      try {
        const core = await loadMusicCore("latest", routeQuery, "全部", "all");
        if (core.tracks.length === 0) throw new Error("empty result");
        setOnlineTracks(core.tracks);
        if (routePlay) {
          const wantedTitle = routePlay.toLowerCase();
          const wantedArtist = (routeArtist.split(/[\/,&、]/)[0] || routeArtist).trim().toLowerCase();
          const hit =
            core.tracks.find(
              (t) =>
                t.title.trim().toLowerCase() === wantedTitle &&
                (!wantedArtist || t.artist.toLowerCase().includes(wantedArtist)),
            ) ??
            core.tracks.find((t) => t.title.trim().toLowerCase() === wantedTitle) ??
            (wantedArtist
              ? core.tracks.find((t) => t.artist.toLowerCase().includes(wantedArtist))
              : undefined) ??
            core.tracks[0];
          if (hit) void startTrack(hit);
        }
      } catch (err) {
        recordMusicFailure();
        logger.info("route search failed:", err);
        setError("在线曲库暂时不可用，可切换曲库或稍后重试");
      } finally {
        setLoading(false);
      }
    })();
    // 只认路由参数变化；startTrack 等回调由最新闭包提供
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeQuery, routePlay, routeArtist]);

  /** 遥控器：只保留媒体键与返回键，方向/OK 交给焦点引擎 */
  const handleTVEvent = useCallback(
    (event: any) => {
      const type = event?.eventType;
      if (type === "back") {
        if (addModalVisible) {
          setAddModalVisible(false);
          return;
        }
        if (qualityModalVisible) {
          setQualityModalVisible(false);
          return;
        }
        router.back();
        return;
      }
      if (addModalVisible || qualityModalVisible) return;
      if (type === "playPause") void audioPlayer.toggle();
    },
    [addModalVisible, qualityModalVisible, router],
  );
  useSafeTVEventHandler(handleTVEvent);

  const openAddModal = useCallback(() => {
    setAddModalVisible(true);
    setTimeout(() => titleInputRef.current?.focus(), 0);
  }, []);

  const handleAddSource = async () => {
    const raw = newUrl.trim();
    const url = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
    if (!/^https?:\/\/\S+\.\S+/i.test(url)) {
      Toast.show({ type: "error", text1: "请填写有效的音频地址" });
      return;
    }
    const track = await addCustomTrack(newTitle, newArtist, url);
    setAddModalVisible(false);
    setNewTitle("");
    setNewArtist("");
    setNewUrl("");
    setSourceMode("builtin");
    setBoard("discover");
    await startTrack(track);
    Toast.show({ type: "success", text1: "已添加，正在播放" });
  };

  const handleDelete = (track: MusicTrack) => {
    Alert.alert("删除曲目", `确定从「我的音乐」移除「${track.title}」吗？`, [
      { text: "取消", style: "cancel" },
      { text: "删除", style: "destructive", onPress: () => removeCustomTrack(track.id) },
    ]);
  };

  const handleFavorite = async (track: MusicTrack) => {
    const added = await toggleFavorite(track);
    Toast.show({ type: "info", text1: added ? "已收藏" : "已取消收藏" });
  };

  const dyn = useMemo(() => createStyles(metrics, spacing, rightWidth), [metrics, spacing, rightWidth]);
  const progress = playback.durationMs > 0 ? playback.positionMs / playback.durationMs : 0;
  const progressPercent = Math.min(100, Math.max(0, progress * 100));
  const stateLabel = resolvingId
    ? "解析音源"
    : playback.isLoading
      ? "缓冲中"
      : playback.isPlaying
        ? "正在播放"
        : currentTrack
          ? "已暂停"
          : "待播放";
  const sourceDescription = MUSIC_SOURCES.find((s) => s.id === sourceMode)?.description ?? "";
  const accent = currentTrack?.accent ?? Colors.brand.accent;
  const coverSize = metrics.coverSize;

  /** 歌词高亮：按播放进度找到当前行 */
  const lyricLines = currentTrack?.lyricTimed ?? [];
  const activeLyricIndex = useMemo(() => {
    if (lyricLines.length === 0) return -1;
    const t = playback.positionMs;
    for (let i = lyricLines.length - 1; i >= 0; i -= 1) {
      if (lyricLines[i].time <= t) return i;
    }
    return 0;
  }, [lyricLines, playback.positionMs]);

  useEffect(() => {
    if (!lyricsVisible || activeLyricIndex < 0) return;
    lyricsRef.current?.scrollTo({ y: Math.max(0, activeLyricIndex * 20 - 60), animated: true });
  }, [activeLyricIndex, lyricsVisible]);

  const renderTrack = ({ item, index }: { item: MusicTrack; index: number }) => {
    const isCurrent = item.id === currentTrackId;
    const isResolving = resolvingId === item.id;
    const isCustom = !item.provider && !item.isLive && !item.id.startsWith("channel-");
    const meta = [item.artist, item.album, item.source].filter(Boolean).join(" · ");
    const isGrid = gridColumns > 1;
    const isFav = favorites.some((f) => f.id === item.id);

    const artwork = item.cover ? (
      <Image source={{ uri: item.cover }} style={isGrid ? dyn.gridCover : dyn.trackCover} resizeMode="cover" />
    ) : (
      <LinearGradient colors={[item.accent, `${item.accent}55`]} style={isGrid ? dyn.gridCover : dyn.trackCover}>
        <Music2 size={isGrid ? metrics.body + 8 : metrics.body + 2} color="#fff" />
      </LinearGradient>
    );

    const badge = isResolving ? (
      <ThemedText style={dyn.trackDuration}>…</ThemedText>
    ) : item.isLive ? (
      <View style={dyn.liveChip}>
        <ThemedText style={dyn.liveChipText}>LIVE</ThemedText>
      </View>
    ) : (
      <ThemedText style={dyn.trackDuration}>{item.durationLabel ?? "--:--"}</ThemedText>
    );

    if (isGrid) {
      return (
        <FocusablePressable
          style={[dyn.gridCard, isCurrent && dyn.gridCardActive]}
          onPress={() => void startTrack(item)}
          hasTVPreferredFocus={isTVLike && index === 0}
          hitSlop={{ top: 8, bottom: 8, left: 4, right: 4 }}
          focusStyle={dyn.gridCardFocused}
        >
          {artwork}
          <ThemedText style={[dyn.gridTitle, isCurrent && dyn.gridTitleActive]} numberOfLines={1}>
            {item.title}
          </ThemedText>
          <ThemedText style={dyn.gridMeta} numberOfLines={1}>
            {meta || item.album || "我的音乐"}
          </ThemedText>
          <View style={dyn.gridBadgeRow}>
            {badge}
            {isFav && <Heart size={11} color={Colors.brand.live} fill={Colors.brand.live} />}
          </View>
          {isCustom && (
            <TouchableOpacity
              onPress={() => handleDelete(item)}
              style={dyn.gridDelete}
              hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
            >
              <Trash2 size={13} color={Colors.text.tertiary} />
            </TouchableOpacity>
          )}
        </FocusablePressable>
      );
    }

    return (
      <FocusablePressable
        style={[dyn.trackRow, isCurrent && dyn.trackRowActive]}
        onPress={() => void startTrack(item)}
        hasTVPreferredFocus={isTVLike && index === 0}
        hitSlop={{ top: 8, bottom: 8, left: 4, right: 4 }}
        focusStyle={dyn.trackRowFocused}
      >
        {artwork}
        <View style={dyn.trackInfo}>
          <ThemedText style={[dyn.trackTitle, isCurrent && dyn.trackTitleActive]} numberOfLines={1}>
            {item.title}
          </ThemedText>
          <ThemedText style={dyn.trackArtist} numberOfLines={1}>
            {meta || item.album || "我的音乐"}
          </ThemedText>
        </View>
        {isFav && <Heart size={12} color={Colors.brand.live} fill={Colors.brand.live} />}
        {badge}
        {isCustom && (
          <TouchableOpacity
            onPress={() => handleDelete(item)}
            style={dyn.deleteBtn}
            hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
          >
            <Trash2 size={14} color={Colors.text.tertiary} />
          </TouchableOpacity>
        )}
      </FocusablePressable>
    );
  };

  const emptyText = loading
    ? "正在加载在线曲库…"
    : board === "favorites"
      ? "还没有收藏，点曲目右侧的 ♥ 收藏"
      : board === "history"
        ? "还没有播放记录"
        : sourceMode === "builtin"
          ? "暂无自定义音源，可点右上角添加"
          : "暂无内容，试试切换曲库或关键词";

  // ── 页头 ────────────────────────────────────────────────────────────────
  const pageHeader = (
    <View style={dyn.pageHeader}>
      <View style={dyn.pageTitleRow}>
        <LinearGradient colors={["#00E6A8", "#00B884"]} style={dyn.badge}>
          <Music2 size={metrics.body + 4} color={Colors.brand.onAccent} />
        </LinearGradient>
        <View style={dyn.pageTitleText}>
          <ThemedText style={dyn.pageTitle}>在线音乐</ThemedText>
          <ThemedText style={dyn.pageSubtitle} numberOfLines={1}>
            ZTV MUSIC · {sourceDescription}
          </ThemedText>
        </View>
      </View>
      <View style={dyn.headerActions}>
        <FocusablePressable
          style={dyn.roundButton}
          onPress={() => setQualityModalVisible(true)}
          accessibilityLabel="切换音质"
        >
          <ThemedText style={dyn.qualityBadge}>{quality === "999" ? "SQ" : `${quality}K`}</ThemedText>
        </FocusablePressable>
        <FocusablePressable
          style={dyn.roundButton}
          onPress={() => setDiscoverOpen((v) => !v)}
          accessibilityLabel={discoverOpen ? "收起筛选" : "展开筛选"}
        >
          <ListMusic size={metrics.body + 4} color={Colors.text.primary} />
        </FocusablePressable>
        <FocusablePressable
          style={[dyn.roundButton, dyn.roundButtonAccent]}
          onPress={openAddModal}
          accessibilityLabel="添加音源"
        >
          <Plus size={metrics.body + 4} color={Colors.brand.onAccent} />
        </FocusablePressable>
      </View>
    </View>
  );

  // ── 搜索栏 ──────────────────────────────────────────────────────────────
  const searchRow = (
    <View style={dyn.searchRow}>
      <SearchInput
        value={searchText}
        onChangeText={setSearchText}
        onSubmit={handleSearch}
        onClear={() => setSearchText("")}
        placeholder="搜索歌曲 / 歌手 / 专辑"
        style={{ flex: 1 }}
      />
      <StyledButton
        text={loading ? "…" : "搜索"}
        variant="primary"
        onPress={handleSearch}
        disabled={loading}
        style={dyn.smallButton}
        textStyle={dyn.pillText}
      />
    </View>
  );

  /** 板块切换 */
  const boardBar = (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={dyn.boardBar}>
      {BOARDS.map((item) => (
        <FocusablePressable
          key={item.id}
          onPress={() => {
            setBoard(item.id);
            if (item.id === "charts" && !loading) void loadChartBoard(chartId);
            if (item.id === "discover" && sourceMode !== "builtin" && displayTracks.length === 0) {
              void loadSource(sourceMode, "", genre, provider, true);
            }
          }}
          style={[dyn.boardChip, board === item.id && dyn.boardChipActive]}
          focusStyle={dyn.boardChipFocused}
        >
          <ThemedText style={[dyn.boardText, board === item.id && dyn.boardTextActive]}>{item.label}</ThemedText>
        </FocusablePressable>
      ))}
    </ScrollView>
  );

  const errorBanner = error ? (
    <View style={dyn.errorBanner}>
      <RefreshCw size={12} color="#FFB86B" />
      <ThemedText style={dyn.errorBannerText} numberOfLines={2}>
        {error}
      </ThemedText>
    </View>
  ) : null;

  // ── 左栏：正在播放 ──────────────────────────────────────────────────────
  const hero = (
    <LinearGradient
      colors={[`${accent}2E`, `${accent}0D`, Colors.surface.base]}
      start={{ x: 0, y: 0 }}
      end={{ x: 0, y: 1 }}
      style={dyn.heroBackdrop}
    >
      <View
        style={[
          dyn.coverGlow,
          {
            width: coverSize * 1.2,
            height: coverSize * 1.2,
            borderRadius: coverSize * 0.6,
            marginLeft: -coverSize * 0.6,
            backgroundColor: `${accent}26`,
          },
        ]}
      />

      <View style={dyn.heroTopRow}>
        <View style={dyn.stateBadge}>
          <View
            style={[
              dyn.stateDot,
              { backgroundColor: playback.isPlaying ? Colors.brand.accent : Colors.text.disabled },
            ]}
          />
          <ThemedText style={dyn.stateText}>{stateLabel}</ThemedText>
        </View>
        <ThemedText style={dyn.heroSource} numberOfLines={1}>
          {currentTrack?.source ?? "ZTV MUSIC"}
        </ThemedText>
      </View>

      {currentTrack?.cover ? (
        <Image
          source={{ uri: currentTrack.cover }}
          style={[dyn.heroCover, { width: coverSize, height: coverSize, borderRadius: Math.round(coverSize * 0.09) }]}
          resizeMode="cover"
        />
      ) : (
        <LinearGradient
          colors={[accent, `${accent}55`, Colors.surface.raised]}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={[dyn.heroCover, { width: coverSize, height: coverSize, borderRadius: Math.round(coverSize * 0.09) }]}
        >
          <Music2 size={Math.round(coverSize * 0.26)} color="rgba(255,255,255,0.9)" />
        </LinearGradient>
      )}

      <View style={dyn.nowRow}>
        <View style={dyn.nowText}>
          <ThemedText style={dyn.nowTitle} numberOfLines={1}>
            {currentTrack?.title ?? "选择一首曲目"}
          </ThemedText>
          <ThemedText style={dyn.nowArtist} numberOfLines={1}>
            {currentTrack
              ? [currentTrack.artist, currentTrack.album].filter(Boolean).join(" · ")
              : "点击右侧曲目即可播放"}
          </ThemedText>
        </View>
        {currentTrack && (
          <TouchableOpacity
            onPress={() => void handleFavorite(currentTrack)}
            style={dyn.stopRound}
            accessibilityLabel="收藏当前曲目"
            activeOpacity={0.75}
          >
            <Heart
              size={14}
              color={favorites.some((f) => f.id === currentTrack.id) ? Colors.brand.live : Colors.brand.accent}
              fill={favorites.some((f) => f.id === currentTrack.id) ? Colors.brand.live : "transparent"}
            />
          </TouchableOpacity>
        )}
        <TouchableOpacity onPress={() => void handleStop()} style={dyn.stopRound} accessibilityLabel="停止播放" activeOpacity={0.75}>
          <Square size={14} color={Colors.brand.accent} />
        </TouchableOpacity>
      </View>

      {currentTrack?.isLive ? (
        <View style={dyn.liveRow}>
          <View style={dyn.liveDot} />
          <ThemedText style={dyn.liveRowText}>LIVE · 连续音乐流，进度不可用</ThemedText>
        </View>
      ) : (
        <>
          <TouchableOpacity
            style={dyn.progressTrack}
            activeOpacity={1}
            onLayout={(e) => setProgressWidth(e.nativeEvent.layout.width)}
            onPress={(e) => {
              if (!playback.durationMs || progressWidth <= 0) return;
              const ratio = Math.min(1, Math.max(0, e.nativeEvent.locationX / progressWidth));
              void audioPlayer.seekTo(ratio * playback.durationMs);
            }}
          >
            <View style={[dyn.progressFill, { width: `${progressPercent}%` }]} />
            <View style={[dyn.progressKnob, { left: `${progressPercent}%` }]} />
          </TouchableOpacity>
          <View style={dyn.timeRow}>
            <ThemedText style={dyn.timeText}>{formatTime(playback.positionMs)}</ThemedText>
            <ThemedText style={dyn.timeText}>
              {playback.durationMs ? formatTime(playback.durationMs) : currentTrack?.durationLabel ?? "--:--"}
            </ThemedText>
          </View>
        </>
      )}

      {/* 五键控制：随机 / 上一首 / 播放 / 下一首 / 循环 */}
      <View style={dyn.controls}>
        <TouchableOpacity onPress={toggleShuffle} style={dyn.ctrlSide} accessibilityLabel="随机播放" activeOpacity={0.75}>
          <Shuffle size={metrics.body + 5} color={shuffle ? Colors.brand.accent : Colors.text.secondary} />
        </TouchableOpacity>
        <TouchableOpacity onPress={() => void handlePrev()} style={dyn.ctrlBtn} accessibilityLabel="上一首" activeOpacity={0.75}>
          <SkipBack size={metrics.body + 8} color="#fff" />
        </TouchableOpacity>
        <TouchableOpacity style={dyn.playBtn} onPress={() => void handleToggle()} accessibilityLabel="播放或暂停" activeOpacity={0.8}>
          {resolvingId || playback.isLoading ? (
            <RefreshCw size={metrics.body + 10} color={Colors.brand.onAccent} />
          ) : playback.isPlaying ? (
            <Pause size={metrics.body + 12} color={Colors.brand.onAccent} />
          ) : (
            <Play size={metrics.body + 12} color={Colors.brand.onAccent} />
          )}
        </TouchableOpacity>
        <TouchableOpacity onPress={() => void handleNext()} style={dyn.ctrlBtn} accessibilityLabel="下一首" activeOpacity={0.75}>
          <SkipForward size={metrics.body + 8} color="#fff" />
        </TouchableOpacity>
        <TouchableOpacity onPress={cycleRepeat} style={dyn.ctrlSide} accessibilityLabel="循环模式" activeOpacity={0.75}>
          {repeatMode === "one" ? (
            <Repeat1 size={metrics.body + 5} color={Colors.brand.accent} />
          ) : (
            <Repeat size={metrics.body + 5} color={repeatMode === "off" ? Colors.text.secondary : Colors.brand.accent} />
          )}
        </TouchableOpacity>
      </View>

      {/* 工具行：列表 / 歌词 / 音量 / 刷新 */}
      <View style={dyn.toolRow}>
        {(
          [
            {
              label: "列表",
              active: listVisible,
              onPress: () => setListVisible((v) => !v),
              icon: <ListMusic size={metrics.body + 5} color={listVisible ? Colors.brand.accent : Colors.text.secondary} />,
            },
            {
              label: "歌词",
              active: lyricsVisible,
              onPress: () => setLyricsVisible((v) => !v),
              icon: <Mic2 size={metrics.body + 5} color={lyricsVisible ? Colors.brand.accent : Colors.text.secondary} />,
            },
            {
              label: "音量",
              active: volumeVisible,
              onPress: () => setVolumeVisible((v) => !v),
              icon: <Volume2 size={metrics.body + 5} color={volumeVisible ? Colors.brand.accent : Colors.text.secondary} />,
            },
            {
              label: "刷新",
              active: false,
              onPress: () => (board === "charts" ? void loadChartBoard(chartId) : switchSource(sourceMode)),
              icon: <RefreshCw size={metrics.body + 5} color={Colors.text.secondary} />,
            },
          ] as const
        ).map((t) => (
          <TouchableOpacity
            key={t.label}
            onPress={t.onPress}
            style={[dyn.toolButton, t.active && dyn.toolButtonActive]}
            accessibilityLabel={t.label}
            activeOpacity={0.75}
          >
            {t.icon}
            <ThemedText style={[dyn.toolLabel, t.active && dyn.toolLabelActive]}>{t.label}</ThemedText>
          </TouchableOpacity>
        ))}
      </View>

      {volumeVisible && (
        <View style={dyn.volumeRow}>
          {[0.25, 0.5, 0.75, 1].map((v) => (
            <TouchableOpacity
              key={v}
              onPress={() => {
                setVolume(v);
                void audioPlayer.setVolume(v);
              }}
              style={[dyn.volumeChip, volume === v && dyn.volumeChipActive]}
            >
              <ThemedText style={dyn.volumeText}>{Math.round(v * 100)}%</ThemedText>
            </TouchableOpacity>
          ))}
        </View>
      )}

      {!!playback.error && <ThemedText style={dyn.errorText}>{playback.error}</ThemedText>}

      {lyricsVisible && (
        <View style={dyn.lyricsBox}>
          <ThemedText style={dyn.lyricsTitle}>
            {lyricLines.length > 0 ? "歌词" : "歌词 / 说明"}
          </ThemedText>
          <ScrollView ref={lyricsRef} showsVerticalScrollIndicator={false}>
            {lyricLines.length > 0 ? (
              lyricLines.map((line, i) => (
                <ThemedText
                  key={`${line.time}-${i}`}
                  style={[dyn.lyricsLine, i === activeLyricIndex && dyn.lyricsLineActive]}
                >
                  {line.text}
                </ThemedText>
              ))
            ) : (
              (currentTrack?.lyrics ?? ["选择曲目后显示歌词", "—— ZTV 在线音乐"]).map((line, i) => (
                <ThemedText key={i} style={dyn.lyricsLine}>
                  {line}
                </ThemedText>
              ))
            )}
          </ScrollView>
        </View>
      )}
    </LinearGradient>
  );

  // ── 右栏：筛选 + 内容 ───────────────────────────────────────────────────
  const filterPanel = discoverOpen ? (
    <View style={dyn.discoverPanel}>
      <ThemedText style={dyn.fieldLabel}>音源</ThemedText>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={dyn.filterBar}>
        {MUSIC_SOURCES.map((s) => (
          <StyledButton
            key={s.id}
            text={s.name}
            isSelected={sourceMode === s.id}
            variant="default"
            onPress={() => switchSource(s.id)}
            style={dyn.pill}
            textStyle={dyn.pillText}
          />
        ))}
      </ScrollView>

      {sourceMode === "latest" && (
        <>
          <ThemedText style={dyn.fieldLabel}>曲库</ThemedText>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={dyn.filterBar}>
            <StyledButton
              text="全部曲库"
              isSelected={provider === "all"}
              variant="default"
              onPress={() => switchProvider("all")}
              style={dyn.pill}
              textStyle={dyn.pillText}
            />
            {MUSIC_PROVIDERS.map((p) => (
              <StyledButton
                key={p.id}
                text={p.name}
                isSelected={provider === p.id}
                variant="default"
                onPress={() => switchProvider(p.id)}
                style={dyn.pill}
                textStyle={dyn.pillText}
              />
            ))}
          </ScrollView>

          <ThemedText style={dyn.fieldLabel}>风格</ThemedText>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={dyn.filterBar}>
            {MUSIC_GENRES.map((g) => (
              <StyledButton
                key={g}
                text={g}
                isSelected={genre === g}
                variant="default"
                onPress={() => switchGenre(g)}
                style={dyn.pill}
                textStyle={dyn.pillText}
              />
            ))}
          </ScrollView>
        </>
      )}

      {board === "charts" && (
        <>
          <ThemedText style={dyn.fieldLabel}>榜单</ThemedText>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={dyn.filterBar}>
            {MUSIC_CHARTS.map((chart) => (
              <StyledButton
                key={chart.id}
                text={chart.name}
                isSelected={chartId === chart.id}
                variant="default"
                onPress={() => {
                  setChartId(chart.id);
                  void loadChartBoard(chart.id);
                }}
                style={dyn.pill}
                textStyle={dyn.pillText}
              />
            ))}
          </ScrollView>
        </>
      )}

      {sourceMode === "builtin" && (
        <>
          <ThemedText style={dyn.fieldLabel}>歌单</ThemedText>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={dyn.filterBar}>
            {playlists
              .filter((p) => p.id !== "playlist-online")
              .map((p) => (
                <StyledButton
                  key={p.id}
                  text={`${p.name} (${p.trackIds.length})`}
                  isSelected={activePlaylistId === p.id}
                  variant="default"
                  onPress={() => setActivePlaylist(p.id)}
                  style={dyn.pill}
                  textStyle={dyn.pillText}
                />
              ))}
          </ScrollView>
        </>
      )}
    </View>
  ) : null;

  const listTitle = (
    <View style={dyn.panelHeader}>
      <ThemedText style={dyn.panelTitle}>
        {board === "favorites" ? "我的收藏" : board === "history" ? "最近播放" : board === "charts" ? "榜单" : "发现音乐"}
      </ThemedText>
      <ThemedText style={dyn.panelHint}>
        {sourceMode === "builtin" ? "我的音源" : sourceMode === "channels" ? "音乐电台" : "在线曲库"} · {displayTracks.length} 首
      </ThemedText>
      {board === "history" && history.length > 0 ? (
        <TouchableOpacity onPress={() => void clearHistory()} style={dyn.textAction}>
          <ThemedText style={dyn.textActionMuted}>清空</ThemedText>
        </TouchableOpacity>
      ) : (
        <ThemedText style={dyn.panelHint}>{loading ? "加载中…" : "点击即播"}</ThemedText>
      )}
    </View>
  );

  const trackGrid = (
    <FlatList
      data={displayTracks}
      renderItem={renderTrack}
      keyExtractor={(item) => item.id}
      numColumns={gridColumns}
      columnWrapperStyle={gridColumns > 1 ? dyn.gridRow : undefined}
      showsVerticalScrollIndicator={false}
      contentContainerStyle={dyn.listContent}
      ListEmptyComponent={<ThemedText style={dyn.emptyText}>{emptyText}</ThemedText>}
    />
  );

  /** 推荐板块底部的「精选榜单」入口 */
  const chartCards = board === "discover" ? (
    <View style={dyn.playlistSection}>
      <View style={dyn.playlistHeader}>
        <BarChart3 size={metrics.body + 2} color={Colors.brand.accent} />
        <ThemedText style={dyn.playlistTitle}>精选榜单</ThemedText>
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false}>
        {MUSIC_CHARTS.map((chart, i) => (
          <TouchableOpacity
            key={chart.id}
            style={[dyn.playlistCard, chartId === chart.id && dyn.playlistCardActive]}
            onPress={() => {
              setChartId(chart.id);
              setBoard("charts");
              void loadChartBoard(chart.id);
            }}
            activeOpacity={0.75}
          >
            <LinearGradient
              colors={[`${["#00E6A8", "#7C8CFF", "#FFB86B", "#C792EA"][i % 4]}AA`, `#151B24`]}
              style={dyn.playlistCover}
            >
              {i === 0 ? (
                <Disc3 size={metrics.body + 6} color="#fff" />
              ) : i === 1 ? (
                <Clock size={metrics.body + 6} color="#fff" />
              ) : i === 2 ? (
                <BarChart3 size={metrics.body + 6} color="#fff" />
              ) : (
                <Radio size={metrics.body + 6} color="#fff" />
              )}
            </LinearGradient>
            <ThemedText style={dyn.playlistName} numberOfLines={1}>
              {chart.name}
            </ThemedText>
            <ThemedText style={dyn.playlistDesc} numberOfLines={1}>
              {chart.description}
            </ThemedText>
          </TouchableOpacity>
        ))}
      </ScrollView>
    </View>
  ) : null;

  const rightColumn = (
    <View style={[dyn.rightColumn, isWide && dyn.rightColumnWide]}>
      {boardBar}
      {errorBanner}
      {filterPanel}
      {listTitle}
      {listVisible ? trackGrid : null}
      {chartCards}
    </View>
  );

  // ── 弹窗：添加音源 / 音质 ───────────────────────────────────────────────
  const modal = (
    <Modal visible={addModalVisible} transparent animationType="fade" onRequestClose={() => setAddModalVisible(false)}>
      <View style={dyn.modalOverlay}>
        <View style={dyn.modalCard}>
          <View style={dyn.modalHeader}>
            <ThemedText style={dyn.modalTitle}>添加在线音源</ThemedText>
            <FocusablePressable
              onPress={() => setAddModalVisible(false)}
              accessibilityLabel="关闭添加音源弹窗"
              focusStyle={dyn.modalIconFocused}
            >
              <X size={18} color={Colors.text.secondary} />
            </FocusablePressable>
          </View>
          <ThemedText style={dyn.modalHint}>填入可直连的 mp3 / m4a / m3u8 音频地址</ThemedText>
          <FocusableTextInput
            inputRef={titleInputRef}
            placeholder="名称（如：我的歌单 01）"
            value={newTitle}
            onChangeText={setNewTitle}
            autoFocus={addModalVisible}
            selectTextOnFocus
            returnKeyType="next"
            onSubmitEditing={() => artistInputRef.current?.focus()}
          />
          <FocusableTextInput
            inputRef={artistInputRef}
            placeholder="艺术家（选填）"
            value={newArtist}
            onChangeText={setNewArtist}
            returnKeyType="next"
            onSubmitEditing={() => urlInputRef.current?.focus()}
          />
          <FocusableTextInput
            inputRef={urlInputRef}
            prefix="https://"
            placeholder="example.com/music.mp3"
            value={newUrl}
            onChangeText={setNewUrl}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            returnKeyType="done"
            onSubmitEditing={() => void handleAddSource()}
          />
          <View style={dyn.modalActions}>
            <FocusablePressable
              onPress={() => setAddModalVisible(false)}
              accessibilityLabel="取消添加音源"
              style={dyn.modalBtn}
              focusStyle={dyn.modalBtnFocused}
            >
              <ThemedText style={dyn.modalBtnText}>取消</ThemedText>
            </FocusablePressable>
            <FocusablePressable
              onPress={() => void handleAddSource()}
              accessibilityLabel="保存并播放新音源"
              style={[dyn.modalBtn, dyn.modalBtnPrimary]}
              focusStyle={dyn.modalBtnFocused}
              hasTVPreferredFocus
            >
              <ThemedText style={dyn.modalBtnPrimaryText}>添加并播放</ThemedText>
            </FocusablePressable>
          </View>
        </View>
      </View>
    </Modal>
  );

  const qualityModal = (
    <Modal
      visible={qualityModalVisible}
      transparent
      animationType="fade"
      onRequestClose={() => setQualityModalVisible(false)}
    >
      <View style={dyn.modalOverlay}>
        <View style={dyn.modalCard}>
          <View style={dyn.modalHeader}>
            <ThemedText style={dyn.modalTitle}>播放音质</ThemedText>
            <FocusablePressable
              onPress={() => setQualityModalVisible(false)}
              accessibilityLabel="关闭音质弹窗"
              focusStyle={dyn.modalIconFocused}
            >
              <X size={18} color={Colors.text.secondary} />
            </FocusablePressable>
          </View>
          <ThemedText style={dyn.modalHint}>高音质会消耗更多流量；取流失败会自动降级</ThemedText>
          {(["128", "192", "320", "999"] as QualitySetting[]).map((q) => (
            <FocusablePressable
              key={q}
              onPress={() => {
                setQuality(q);
                setQualityModalVisible(false);
              }}
              style={[dyn.qualityRow, quality === q && dyn.qualityRowActive]}
              focusStyle={dyn.modalBtnFocused}
            >
              <ThemedText style={dyn.qualityLabel}>{QUALITY_LABELS[q]}</ThemedText>
              {quality === q && <ThemedText style={dyn.qualityCheck}>当前</ThemedText>}
            </FocusablePressable>
          ))}
        </View>
      </View>
    </Modal>
  );

  const content = (
    <ThemedView style={[commonStyles.container, dyn.container]}>
      {pageHeader}
      {searchRow}
      <View style={[dyn.columns, isWide && dyn.columnsWide]}>
        <ScrollView
          style={[dyn.leftColumn, isWide && dyn.leftColumnWide]}
          contentContainerStyle={dyn.leftColumnContent}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          nestedScrollEnabled
        >
          {hero}
        </ScrollView>
        {rightColumn}
      </View>
      {modal}
      {qualityModal}
    </ThemedView>
  );

  if (metrics.deviceType === "tv") return content;
  return (
    <ResponsiveNavigation>
      <ResponsiveHeader title="在线音乐" showBackButton />
      {content}
    </ResponsiveNavigation>
  );
}

const createStyles = (m: CompactMetrics, spacing: number, rightWidth: number) =>
  StyleSheet.create({
    container: {
      flex: 1,
      minHeight: 0,
      paddingTop: m.isTVLike ? Math.min(24, spacing * 1.5) : 0,
      paddingHorizontal: spacing,
      paddingBottom: spacing / 2,
    },
    pageHeader: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      marginBottom: m.gapSm,
      marginTop: m.isTVLike ? m.gap : m.gap / 2,
      gap: 8,
    },
    pageTitleRow: { flexDirection: "row", alignItems: "center", gap: 8, flex: 1 },
    pageTitleText: { flexShrink: 1 },
    badge: {
      width: Math.max(Math.round(m.minTouchTarget * 0.8), m.headerHeight - 4),
      height: Math.max(Math.round(m.minTouchTarget * 0.8), m.headerHeight - 4),
      borderRadius: m.radiusSm - 2,
      alignItems: "center",
      justifyContent: "center",
    },
    pageTitle: { fontSize: m.pageTitle, fontWeight: "bold" },
    pageSubtitle: { fontSize: m.caption, color: Colors.text.tertiary, marginTop: 2 },
    headerActions: { flexDirection: "row", alignItems: "center", gap: 6 },
    roundButton: {
      width: Math.max(Math.round(m.minTouchTarget * 0.8), m.headerHeight - 4),
      height: Math.max(Math.round(m.minTouchTarget * 0.8), m.headerHeight - 4),
      borderRadius: m.headerHeight,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: Colors.surface.overlay,
      borderWidth: 1,
      borderColor: Colors.surface.border,
    },
    roundButtonAccent: { backgroundColor: Colors.brand.accent, borderColor: Colors.brand.accent },
    qualityBadge: { fontSize: m.caption, fontWeight: "800", color: Colors.brand.accent },

    searchRow: { flexDirection: "row", alignItems: "center", gap: m.gapSm, marginBottom: m.gapSm },
    smallButton: {
      borderRadius: 18,
      paddingHorizontal: 12,
      height: Math.max(Math.round(m.minTouchTarget * 0.8), m.headerHeight - 4),
      justifyContent: "center",
    },

    boardBar: { flexGrow: 0, marginBottom: m.gapSm },
    boardChip: {
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: 16,
      marginRight: 6,
      backgroundColor: Colors.surface.raised,
      borderWidth: 1,
      borderColor: Colors.surface.border,
      minHeight: Math.round(m.minTouchTarget * 0.62),
      justifyContent: "center",
    },
    boardChipActive: { backgroundColor: Colors.brand.accent, borderColor: Colors.brand.accent },
    boardChipFocused: {
      borderWidth: m.focusBorderWidth,
      borderColor: Colors.brand.accent,
      backgroundColor: "rgba(0,230,168,0.18)",
    },
    boardText: { fontSize: m.caption + 1, fontWeight: "600", color: Colors.text.secondary },
    boardTextActive: { color: Colors.brand.onAccent, fontWeight: "800" },

    columns: { flex: 1, flexDirection: "column", minHeight: 0 },
    columnsWide: { flexDirection: "row", gap: m.gap * 1.5 },
    leftColumn: { flexShrink: 0, maxHeight: m.contentHeight },
    leftColumnWide: { width: m.leftWidth, flexShrink: 0, maxHeight: m.contentHeight },
    leftColumnContent: { flexGrow: 1, paddingBottom: m.gap },
    rightColumn: { flex: 1, minWidth: 0, minHeight: 0, maxHeight: m.contentHeight, marginTop: m.gap },
    rightColumnWide: { flex: 1, marginTop: 0 },

    heroBackdrop: {
      borderRadius: m.radius,
      padding: m.cardPadding,
      alignItems: "center",
      overflow: "hidden",
      position: "relative",
      borderWidth: 1,
      borderColor: Colors.surface.border,
    },
    coverGlow: { position: "absolute", top: 8, left: "50%" },
    heroTopRow: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      width: "100%",
      gap: 8,
      zIndex: 1,
    },
    stateBadge: {
      flexDirection: "row",
      alignItems: "center",
      gap: 5,
      paddingHorizontal: 8,
      paddingVertical: 4,
      borderRadius: 10,
      backgroundColor: "rgba(0,0,0,0.28)",
    },
    stateDot: { width: 6, height: 6, borderRadius: 3 },
    stateText: { fontSize: m.caption, fontWeight: "600", color: "#fff" },
    heroSource: { fontSize: m.caption, color: "rgba(255,255,255,0.72)", flexShrink: 1, textAlign: "right" },
    heroCover: {
      alignItems: "center",
      justifyContent: "center",
      overflow: "hidden",
      marginTop: m.gap,
      marginBottom: m.gap,
      zIndex: 1,
    },
    nowRow: { flexDirection: "row", alignItems: "center", width: "100%", gap: 8, zIndex: 1 },
    nowText: { flex: 1, minWidth: 0 },
    nowTitle: { fontSize: m.sectionTitle + 2, fontWeight: "bold", color: "#fff" },
    nowArtist: { fontSize: m.caption, color: Colors.text.secondary, marginTop: 3 },
    stopRound: {
      width: m.roundControl - 6,
      height: m.roundControl - 6,
      borderRadius: (m.roundControl - 6) / 2,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: "rgba(0,0,0,0.28)",
      borderWidth: 1,
      borderColor: "rgba(255,255,255,0.35)",
    },
    liveRow: { flexDirection: "row", alignItems: "center", gap: 5, marginTop: m.gap, zIndex: 1 },
    liveDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: Colors.brand.live },
    liveRowText: { fontSize: m.caption, color: Colors.text.secondary },
    progressTrack: {
      flexDirection: "row",
      width: "100%",
      height: 5,
      borderRadius: 3,
      backgroundColor: Colors.surface.overlay,
      marginTop: m.gap,
      zIndex: 1,
    },
    progressFill: { height: "100%", backgroundColor: Colors.brand.accent, borderRadius: 3 },
    progressKnob: {
      position: "absolute",
      top: -2,
      width: 9,
      height: 9,
      marginLeft: -4,
      borderRadius: 5,
      backgroundColor: "#fff",
    },
    timeRow: { flexDirection: "row", justifyContent: "space-between", width: "100%", marginTop: 5, zIndex: 1 },
    timeText: { fontSize: m.caption, color: Colors.text.tertiary },
    controls: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      width: "100%",
      maxWidth: 360,
      marginTop: m.gap,
      zIndex: 1,
    },
    ctrlSide: {
      width: m.roundControl - 6,
      height: m.roundControl - 6,
      borderRadius: (m.roundControl - 6) / 2,
      alignItems: "center",
      justifyContent: "center",
    },
    ctrlBtn: {
      width: m.roundControl,
      height: m.roundControl,
      borderRadius: m.roundControl / 2,
      alignItems: "center",
      justifyContent: "center",
    },
    playBtn: {
      width: m.playButton,
      height: m.playButton,
      borderRadius: m.playButton / 2,
      backgroundColor: Colors.brand.accent,
      alignItems: "center",
      justifyContent: "center",
      shadowColor: Colors.brand.accent,
      shadowOpacity: 0.35,
      shadowRadius: 10,
      shadowOffset: { width: 0, height: 0 },
    },
    toolRow: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      width: "100%",
      maxWidth: 360,
      marginTop: m.gap,
      zIndex: 1,
      gap: 6,
    },
    toolButton: {
      flex: 1,
      alignItems: "center",
      justifyContent: "center",
      gap: 2,
      minHeight: Math.max(m.minTouchTarget, m.roundControl),
      borderRadius: m.radiusSm,
      backgroundColor: "rgba(255,255,255,0.06)",
      borderWidth: 1,
      borderColor: Colors.surface.border,
    },
    toolButtonActive: { backgroundColor: "rgba(0,230,168,0.12)", borderColor: "rgba(0,230,168,0.45)" },
    toolLabel: { fontSize: m.caption, color: Colors.text.tertiary },
    toolLabelActive: { color: Colors.brand.accent },
    volumeRow: {
      flexDirection: "row",
      alignItems: "center",
      gap: 5,
      marginTop: m.gapSm,
      flexWrap: "wrap",
      justifyContent: "center",
      zIndex: 1,
    },
    volumeChip: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 10, backgroundColor: Colors.surface.overlay },
    volumeChipActive: { backgroundColor: "rgba(0,230,168,0.2)", borderWidth: 1, borderColor: Colors.brand.accent },
    volumeText: { fontSize: m.caption },
    errorText: { color: "#ff6b6b", fontSize: m.caption + 1, marginTop: 6, textAlign: "center", zIndex: 1 },
    lyricsBox: {
      width: "100%",
      marginTop: m.gap,
      paddingTop: m.gapSm,
      borderTopWidth: 1,
      borderTopColor: Colors.surface.border,
      maxHeight: 96,
      zIndex: 1,
    },
    lyricsTitle: { fontSize: m.caption + 1, fontWeight: "600", marginBottom: 4, color: Colors.brand.accent },
    lyricsLine: {
      fontSize: m.caption + 1,
      color: Colors.text.tertiary,
      textAlign: "center",
      lineHeight: 20,
      paddingVertical: 2,
    },
    lyricsLineActive: { color: "#fff", fontWeight: "700" },

    discoverPanel: {
      borderRadius: m.radiusSm,
      borderWidth: 1,
      borderColor: Colors.surface.border,
      backgroundColor: Colors.surface.raised,
      padding: m.gapSm + 2,
      marginBottom: m.gapSm,
    },
    fieldLabel: { fontSize: m.caption, color: Colors.text.tertiary, marginBottom: 5 },
    filterBar: { marginBottom: m.gapSm, flexGrow: 0 },
    pill: {
      borderRadius: 16,
      paddingHorizontal: 11,
      paddingVertical: 5,
      marginRight: 6,
      minHeight: Math.round(m.minTouchTarget * 0.6),
      justifyContent: "center",
    },
    pillText: { fontSize: m.caption + 1 },
    errorBanner: {
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
      padding: 8,
      marginBottom: m.gapSm,
      borderRadius: m.radiusSm - 2,
      backgroundColor: "rgba(255,184,107,0.10)",
      borderWidth: 1,
      borderColor: "rgba(255,184,107,0.28)",
    },
    errorBannerText: { flex: 1, color: "#FFB86B", fontSize: m.caption + 1 },
    panelHeader: { flexDirection: "row", alignItems: "center", gap: 7, marginBottom: m.gapSm },
    panelTitle: { fontSize: m.sectionTitle, fontWeight: "700" },
    panelHint: { fontSize: m.caption, color: Colors.text.tertiary, marginLeft: "auto" },
    textAction: { paddingHorizontal: 6, paddingVertical: 2 },
    textActionMuted: { fontSize: m.caption, color: Colors.text.tertiary },
    listContent: { paddingBottom: m.gapSm },

    gridRow: { gap: m.gapSm },
    gridCard: {
      flex: 1,
      maxWidth: `${100 / Math.max(1, Math.min(3, m.columns)) - 2}%`,
      borderRadius: m.radiusSm,
      borderWidth: 1,
      borderColor: Colors.surface.border,
      backgroundColor: Colors.surface.raised,
      padding: m.gapSm,
      marginBottom: m.gapSm,
      position: "relative",
    },
    gridCardActive: { borderColor: Colors.brand.accent, backgroundColor: "rgba(0,230,168,0.10)" },
    gridCardFocused: {
      borderWidth: m.focusBorderWidth,
      borderColor: Colors.brand.accent,
      backgroundColor: "rgba(0,230,168,0.18)",
      shadowColor: Colors.brand.accent,
      shadowOpacity: 0.7,
      shadowRadius: 10,
      shadowOffset: { width: 0, height: 0 },
      elevation: 7,
    },
    gridCover: {
      width: "100%",
      aspectRatio: 1,
      borderRadius: m.radiusSm - 3,
      alignItems: "center",
      justifyContent: "center",
      overflow: "hidden",
      marginBottom: 6,
    },
    gridTitle: { fontSize: m.body, fontWeight: "600" },
    gridTitleActive: { color: Colors.brand.accent },
    gridMeta: { fontSize: m.caption, color: Colors.text.tertiary, marginTop: 2 },
    gridBadgeRow: { flexDirection: "row", alignItems: "center", gap: 5, marginTop: 4 },
    gridDelete: { position: "absolute", top: m.gapSm + 2, right: m.gapSm + 2, padding: 3 },
    trackRow: {
      flexDirection: "row",
      alignItems: "center",
      paddingVertical: 6,
      paddingHorizontal: 7,
      borderRadius: m.radiusSm - 2,
      marginBottom: 3,
      minHeight: Math.max(44, Math.round(m.minTouchTarget * 0.9)),
      gap: 6,
    },
    trackRowActive: { backgroundColor: "rgba(0,230,168,0.12)" },
    trackRowFocused: {
      borderWidth: m.focusBorderWidth,
      borderColor: Colors.brand.accent,
      backgroundColor: "rgba(0,230,168,0.18)",
      shadowColor: Colors.brand.accent,
      shadowOpacity: 0.6,
      shadowRadius: 8,
      shadowOffset: { width: 0, height: 0 },
      elevation: 6,
    },
    trackCover: {
      width: m.roundControl - 4,
      height: m.roundControl - 4,
      borderRadius: 7,
      alignItems: "center",
      justifyContent: "center",
      overflow: "hidden",
    },
    trackInfo: { flex: 1, marginLeft: m.gapSm - 2, minWidth: 0 },
    trackTitle: { fontSize: m.body, fontWeight: "600" },
    trackTitleActive: { color: Colors.brand.accent },
    trackArtist: { fontSize: m.caption, color: Colors.text.tertiary, marginTop: 1 },
    trackDuration: { fontSize: m.caption, color: Colors.text.tertiary },
    liveChip: { paddingHorizontal: 6, paddingVertical: 2, borderRadius: 7, backgroundColor: "rgba(255,59,71,0.15)" },
    liveChipText: { fontSize: m.caption, fontWeight: "700", color: Colors.brand.live },
    deleteBtn: { marginLeft: 2, padding: 3 },
    emptyText: { fontSize: m.body, color: Colors.text.tertiary, textAlign: "center", padding: 16 },

    playlistSection: { marginTop: m.gapSm },
    playlistHeader: { flexDirection: "row", alignItems: "center", gap: 6, marginBottom: m.gapSm },
    playlistTitle: { fontSize: m.body + 1, fontWeight: "700" },
    playlistCard: {
      width: Math.max(96, Math.min(150, rightWidth / 3.4)),
      marginRight: m.gapSm,
      padding: m.gapSm - 1,
      borderRadius: m.radiusSm,
      backgroundColor: Colors.surface.raised,
      borderWidth: 1,
      borderColor: Colors.surface.border,
    },
    playlistCardActive: { borderColor: Colors.brand.accent },
    playlistCover: {
      width: "100%",
      aspectRatio: 1.25,
      borderRadius: m.radiusSm - 3,
      alignItems: "center",
      justifyContent: "center",
      marginBottom: 5,
    },
    playlistName: { fontSize: m.body, fontWeight: "600" },
    playlistDesc: { fontSize: m.caption, color: Colors.text.tertiary, marginTop: 2 },

    modalOverlay: {
      flex: 1,
      backgroundColor: Colors.surface.scrim,
      alignItems: "center",
      justifyContent: "center",
      padding: 20,
    },
    modalCard: {
      width: "100%",
      maxWidth: 480,
      backgroundColor: Colors.surface.raised,
      borderRadius: m.radius,
      borderWidth: 1,
      borderColor: Colors.surface.border,
      padding: 18,
    },
    modalHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
    modalTitle: { fontSize: m.sectionTitle + 1, fontWeight: "bold" },
    modalHint: { fontSize: m.caption + 1, color: Colors.text.tertiary, marginTop: 5, marginBottom: 12 },
    modalIconFocused: {
      borderRadius: 8,
      borderWidth: m.focusBorderWidth,
      borderColor: Colors.brand.accent,
      backgroundColor: "rgba(0,230,168,0.14)",
    },
    modalActions: { flexDirection: "row", justifyContent: "flex-end", gap: 8, marginTop: 4 },
    modalBtn: {
      borderRadius: 18,
      paddingHorizontal: 16,
      minHeight: Math.round(m.minTouchTarget * 0.8),
      justifyContent: "center",
      alignItems: "center",
      borderWidth: 1,
      borderColor: Colors.surface.border,
    },
    modalBtnPrimary: { backgroundColor: Colors.brand.accent, borderColor: Colors.brand.accent },
    modalBtnFocused: {
      borderWidth: m.focusBorderWidth,
      borderColor: Colors.brand.accent,
      backgroundColor: "rgba(0,230,168,0.18)",
      shadowColor: Colors.brand.accent,
      shadowOpacity: 0.7,
      shadowRadius: 8,
      elevation: 6,
    },
    modalBtnText: { fontSize: m.body, color: Colors.text.primary },
    modalBtnPrimaryText: { fontSize: m.body, color: Colors.brand.onAccent, fontWeight: "700" },

    qualityRow: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      paddingVertical: 10,
      paddingHorizontal: 12,
      borderRadius: m.radiusSm,
      borderWidth: 1,
      borderColor: Colors.surface.border,
      marginBottom: 6,
      minHeight: m.minTouchTarget,
    },
    qualityRowActive: { borderColor: Colors.brand.accent, backgroundColor: "rgba(0,230,168,0.10)" },
    qualityLabel: { fontSize: m.body },
    qualityCheck: { fontSize: m.caption, color: Colors.brand.accent, fontWeight: "700" },
  });
