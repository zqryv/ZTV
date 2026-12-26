/**
 * 在线音乐页（v2.8.1 MUSIC-UI-R2 重建）。
 *
 * 本轮按反馈重做界面与输入链路，同时保留原有全部核心能力
 * （搜索 / 推荐 / 榜单 / 收藏 / 最近 / 我的音源、多曲库取流、歌词、音质、音量）：
 *
 *  1) 输入修复：搜索框与「添加音源」弹窗全部改用「先 blur 再延迟 focus」的
 *     `focusInput()` / `openKeyboard()` 路径 —— Android TV 上 TextInput 仍持有
 *     焦点时再次 focus() 是 no-op，键盘不会再弹出；每次打开都重新走
 *     「失焦 → 聚焦 → 弹出输入法」，并额外提供「键盘」按钮随时唤出输入法。
 *  2) 添加音源新增「分类」字段（可选快捷标签），名称 / 艺术家 / 分类 / 地址
 *     四个输入框都可被遥控器 OK 激活输入，键盘回车依次跳转。
 *  3) 播放器瘦身：取消原来占满左栏的大封面播放器，改为底部紧凑迷你播放条
 *     （封面缩略图 + 歌名 + 上一首/播放/下一首/展开），点开后才展开完整播放器
 *     （中等封面 + 进度 + 五键控制 + 音量 + 歌词）。
 *  4) 全宽单列布局：与搜索页 R5 一致，搜索结果不再被挤到右侧 —— 顶部搜索栏，
 *     下方 `resultsMain` 占满全部可用宽度，卡片按可用宽度自适应 2~4 列。
 *  5) 遥控器焦点：所有可交互项使用 FocusablePressable，统一翡翠绿粗描边 +
 *     半透明底色 + 发光阴影 + 轻微放大；当前播放项有「播放中」角标与高亮边框，
 *     首项带 hasTVPreferredFocus，10-foot 距离一眼可辨当前选中项。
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
  Keyboard,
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
  Keyboard as KeyboardIcon,
  ChevronUp,
  ChevronDown,
} from "lucide-react-native";
import Toast from "react-native-toast-message";
import { useLocalSearchParams, useRouter } from "expo-router";
import { ThemedView } from "@/components/ThemedView";
import { ThemedText } from "@/components/ThemedText";
import { SearchInput } from "@/components/SearchInput";
import { FocusablePressable } from "@/components/FocusablePressable";
import { FocusableTextInput } from "@/components/FocusableTextInput";
import { loadMusicCore, preparePlayback, recordMusicFailure, restoreMusicQuery } from "./musicCore";
import { getMusicGrid, getMusicMetrics, MusicMetrics } from "./musicLayout";
import { Colors } from "@/constants/Colors";
import { useResponsiveLayout } from "@/hooks/useResponsiveLayout";
import { useCompactLayout } from "@/utils/DesignTokens";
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
import { APP_DISPLAY_VERSION } from "@/constants/UpdateConfig";
import Logger from "@/utils/Logger";

const logger = Logger.withTag("MusicScreen");

const formatTime = (ms: number) => {
  if (!ms || ms < 0) return "00:00";
  const total = Math.floor(ms / 1000);
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
};

/**
 * 先失焦、再延迟聚焦。
 *
 * Android TV 上输入框仍持有焦点时再次调用 focus() 是 no-op，软键盘不会重新
 * 弹出（表现为「输入过一次后再也调不出键盘」）。先 blur 把失焦同步给原生，
 * 再 focus 才会重新走「获得焦点 → 弹出输入法」；220ms 的二次兜底覆盖慢设备。
 */
const focusInput = (ref: React.RefObject<TextInput>, delay = 60) => {
  const input = ref.current;
  if (!input) return;
  try {
    input.blur();
  } catch {
    /* 未挂载 / 不支持 blur 时忽略 */
  }
  setTimeout(() => {
    try {
      ref.current?.focus();
    } catch {
      /* ignore */
    }
  }, delay);
  setTimeout(() => {
    try {
      ref.current?.focus();
    } catch {
      /* ignore */
    }
  }, 220);
};

/** 板块：推荐 / 搜索 / 榜单 / 收藏 / 最近 */
type Board = "discover" | "search" | "charts" | "favorites" | "history";

const BOARDS: { id: Board; label: string }[] = [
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
  const baseMetrics = useCompactLayout();
  const metrics = useMemo(() => getMusicMetrics(baseMetrics), [baseMetrics]);
  const { isWide, isTVLike } = metrics;
  const router = useRouter();
  // 从搜索页点歌曲跳转过来时携带 q（检索词）/ play（要直接播放的歌名）/ artist
  const routeParams = useLocalSearchParams<{ q?: string; play?: string; artist?: string }>();
  const routeQuery = typeof routeParams.q === "string" ? routeParams.q.trim() : "";
  const routePlay = typeof routeParams.play === "string" ? routeParams.play.trim() : "";
  const routeArtist = typeof routeParams.artist === "string" ? routeParams.artist.trim() : "";

  /**
   * 全宽结果区列数（v2.8.1 MUSIC-UI-R3）：
   * 大屏按「目标卡片宽度（随分辨率收敛）反推列数」，1080p 约 7 列 × 261px，
   * 4K 不再把卡片放大成巨幅；宽屏 2~4 列，手机单列。卡片宽度由可用宽度均分，
   * 封面保持 1:1 方形比例。
   */
  const { columns: gridColumns, cardWidth: gridCardWidth } = useMemo(
    () => getMusicGrid(metrics, isWide),
    [metrics, isWide],
  );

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
  const [playerOpen, setPlayerOpen] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newArtist, setNewArtist] = useState("");
  const [newGenre, setNewGenre] = useState("");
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
  // 筛选面板默认收起：首屏直接展示曲目网格，不再被筛选条挤到屏幕下方
  const [discoverOpen, setDiscoverOpen] = useState(false);
  const [lyricsVisible, setLyricsVisible] = useState(false);
  const [volumeVisible, setVolumeVisible] = useState(false);

  const lyricsRef = useRef<ScrollView>(null);
  const searchInputRef = useRef<TextInput>(null);
  const searchFocusedRef = useRef(false);
  const titleInputRef = useRef<TextInput>(null);
  const artistInputRef = useRef<TextInput>(null);
  const genreInputRef = useRef<TextInput>(null);
  const urlInputRef = useRef<TextInput>(null);

  useEffect(() => {
    // 无感记忆：重进页面恢复上次检索词
    void restoreMusicQuery().then((query) => {
      if (query) setSearchText(query);
    });
  }, []);

  /** 收起键盘并释放搜索框焦点（提交搜索 / 返回键都用这条路径） */
  const releaseInputFocus = useCallback(() => {
    Keyboard.dismiss();
    try {
      searchInputRef.current?.blur();
    } catch {
      /* ignore */
    }
    searchFocusedRef.current = false;
  }, []);

  /** 任何时刻都能重新把搜索框的输入法弹出来 */
  const openKeyboard = useCallback(() => {
    focusInput(searchInputRef, 60);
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

  /** 最近一次真正写入 state 的播放状态：用于节流高频进度回调 */
  const lastPlaybackRef = useRef<AudioPlaybackState>(INITIAL_AUDIO_STATE);

  /**
   * 播放状态回推：播放 / 暂停 / 缓冲 / 时长等状态变化立即生效，
   * 仅进度（positionMs）前进时按 500ms 节流 —— 系统状态回调频率很高，
   * 若每次都 setState 会整页重渲染，遥控器方向 / OK 键随之出现明显延迟。
   */
  const applyPlayback = useCallback((next: AudioPlaybackState) => {
    const prev = lastPlaybackRef.current;
    const statusSame =
      prev.isPlaying === next.isPlaying &&
      prev.isLoading === next.isLoading &&
      prev.durationMs === next.durationMs &&
      prev.didFinish === next.didFinish &&
      prev.error === next.error;
    const delta = next.positionMs - prev.positionMs;
    if (statusSame && next.isPlaying && delta >= 0 && delta < 500) return;
    lastPlaybackRef.current = next;
    setPlayback(next);
  }, []);

  /** 失焦立即停止并释放播放器（Stack 中离开页面不会卸载组件） */
  useFocusEffect(
    useCallback(() => {
      audioPlayer.setListener(applyPlayback);
      return () => {
        audioPlayer.setListener(null);
        void audioPlayer.stop();
        lastPlaybackRef.current = INITIAL_AUDIO_STATE;
        setPlayback(INITIAL_AUDIO_STATE);
      };
    }, [applyPlayback]),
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
   * 这是 早期版本 缺失的关键一步（旧实现直接把空 url 交给播放器）。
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

  const handleToggle = useCallback(async () => {
    if (!currentTrack) {
      await startTrack(displayTracks[0] ?? null);
      return;
    }
    if (!audioPlayer.hasActiveSound()) {
      await startTrack(currentTrack);
      return;
    }
    await audioPlayer.toggle();
  }, [currentTrack, displayTracks, startTrack]);

  const handleSearch = useCallback(() => {
    const term = searchText.trim();
    if (!term) {
      Toast.show({ type: "info", text1: "请输入歌名、歌手或专辑" });
      openKeyboard();
      return;
    }
    releaseInputFocus();
    setBoard("search");
    setSourceMode("latest");
    void loadSource("latest", term, genre, provider);
  }, [searchText, genre, provider, loadSource, openKeyboard, releaseInputFocus]);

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

  const refreshCurrent = useCallback(() => {
    if (loading) return;
    if (board === "charts") {
      void loadChartBoard(chartId);
      return;
    }
    if (sourceMode === "builtin") {
      setError(null);
      return;
    }
    void loadSource(sourceMode, board === "search" ? searchText.trim() : "", genre, provider, true);
  }, [loading, board, chartId, sourceMode, searchText, genre, provider, loadSource, loadChartBoard]);

  /**
   * 首屏自动加载推荐内容。
   * 早期版本 首次进入音乐页是空白页，必须手动点「刷新」才有内容 ——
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

  const closeAddModal = useCallback(() => {
    Keyboard.dismiss();
    [titleInputRef, artistInputRef, genreInputRef, urlInputRef].forEach((ref) => {
      try {
        ref.current?.blur();
      } catch {
        /* ignore */
      }
    });
    setAddModalVisible(false);
  }, []);

  /** 遥控器：只保留媒体键与返回键，方向/OK 交给焦点引擎 */
  const handleTVEvent = useCallback(
    (event: any) => {
      const type = event?.eventType;
      if (type === "back") {
        if (playerOpen) {
          setPlayerOpen(false);
          return;
        }
        if (addModalVisible) {
          closeAddModal();
          return;
        }
        if (qualityModalVisible) {
          setQualityModalVisible(false);
          return;
        }
        if (searchFocusedRef.current) {
          releaseInputFocus();
          return;
        }
        router.back();
        return;
      }
      if (addModalVisible || qualityModalVisible) return;
      if (type === "playPause") {
        void handleToggle();
        return;
      }
      if (playerOpen && type === "left") {
        void handlePrev();
        return;
      }
      if (playerOpen && type === "right") {
        void handleNext();
      }
    },
    [
      playerOpen,
      addModalVisible,
      qualityModalVisible,
      closeAddModal,
      releaseInputFocus,
      router,
      handleToggle,
      handlePrev,
      handleNext,
    ],
  );
  useSafeTVEventHandler(handleTVEvent);

  const openAddModal = useCallback(() => {
    // 先打开弹窗，再等原生视图挂载后走「blur → focus」弹出输入法（TV 上必须显式 focus）
    setAddModalVisible(true);
    setTimeout(() => focusInput(titleInputRef, 0), 80);
  }, []);

  const handleAddSource = async () => {
    const raw = newUrl.trim();
    const url = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
    if (!/^https?:\/\/\S+\.\S+/i.test(url)) {
      Toast.show({ type: "error", text1: "请填写有效的音频地址" });
      focusInput(urlInputRef, 60);
      return;
    }
    const track = await addCustomTrack(newTitle, newArtist, url, newGenre);
    closeAddModal();
    setNewTitle("");
    setNewArtist("");
    setNewGenre("");
    setNewUrl("");
    setSourceMode("builtin");
    setBoard("discover");
    await startTrack(track);
    Toast.show({ type: "success", text1: "已添加，正在播放" });
  };

  const handleDelete = useCallback(
    (track: MusicTrack) => {
      Alert.alert("删除曲目", `确定从「我的音乐」移除「${track.title}」吗？`, [
        { text: "取消", style: "cancel" },
        { text: "删除", style: "destructive", onPress: () => removeCustomTrack(track.id) },
      ]);
    },
    [removeCustomTrack],
  );

  const handleFavorite = async (track: MusicTrack) => {
    const added = await toggleFavorite(track);
    Toast.show({ type: "info", text1: added ? "已收藏" : "已取消收藏" });
  };

  const dyn = useMemo(() => createStyles(metrics, spacing, gridCardWidth), [metrics, spacing, gridCardWidth]);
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
  /** 封面尺寸取统一标尺，并限制在合理上限内，避免展开播放器体积过大 */
  const coverSize = metrics.coverSize;
  const playerCover = Math.min(coverSize, 220);

  /** 歌词高亮：按播放进度找到当前行 */
  const lyricLines = useMemo(() => currentTrack?.lyricTimed ?? [], [currentTrack]);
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
    lyricsRef.current?.scrollTo({ y: Math.max(0, activeLyricIndex * 22 - 60), animated: true });
  }, [activeLyricIndex, lyricsVisible]);

  /**
   * 曲目行渲染：依赖里不含播放进度（positionMs），进度刷新时 renderItem 引用不变，
   * FlatList 可跳过单元格重渲染；只有当前曲目 / 解析态 / 播放态 / 收藏变化时才更新。
   */
  const renderTrack = useCallback(
    ({ item, index }: { item: MusicTrack; index: number }) => {
      const isCurrent = item.id === currentTrackId;
      const isResolving = resolvingId === item.id;
      const isCustom = !item.provider && !item.isLive && !item.id.startsWith("channel-");
      const meta = [item.artist, item.album, item.source].filter(Boolean).join(" · ");
      const isGrid = gridColumns > 1;
      const isFav = favorites.some((f) => f.id === item.id);

    const coverInner = item.cover ? (
      <Image source={{ uri: item.cover }} style={isGrid ? dyn.gridCover : dyn.trackCover} resizeMode="cover" />
    ) : (
      <LinearGradient colors={[item.accent, `${item.accent}55`]} style={isGrid ? dyn.gridCover : dyn.trackCover}>
        <Music2 size={isGrid ? metrics.body + 8 : metrics.body + 2} color="#fff" />
      </LinearGradient>
    );

    const stateBadge = isResolving ? (
      <ThemedText style={isGrid ? dyn.gridMeta : dyn.trackArtist}>解析中…</ThemedText>
    ) : item.isLive ? (
      <View style={dyn.liveChip}>
        <ThemedText style={dyn.liveChipText}>LIVE</ThemedText>
      </View>
    ) : (
      <ThemedText style={isGrid ? dyn.gridMeta : dyn.trackArtist}>{item.durationLabel ?? "--:--"}</ThemedText>
    );

    if (isGrid) {
      return (
        <FocusablePressable
          style={[dyn.gridCard, isCurrent && dyn.gridCardActive]}
          onPress={() => void startTrack(item)}
          hasTVPreferredFocus={isTVLike && index === 0}
          hitSlop={{ top: 8, bottom: 8, left: 4, right: 4 }}
          focusStyle={dyn.gridCardFocused}
          accessibilityLabel={`${item.title}${item.artist ? ` - ${item.artist}` : ""}`}
        >
          {({ focused }) => (
            <>
              <View style={dyn.gridCoverWrap}>
                {coverInner}
                {isCurrent && (
                  <View style={dyn.playingBadge}>
                    <Play size={11} color={Colors.brand.onAccent} fill={Colors.brand.onAccent} />
                    <ThemedText style={dyn.playingBadgeText}>
                      {isResolving || playback.isLoading ? "解析中" : playback.isPlaying ? "播放中" : "已暂停"}
                    </ThemedText>
                  </View>
                )}
                {focused && (
                  <View style={dyn.focusBadge}>
                    <ThemedText style={dyn.focusBadgeText}>▶ 已选中</ThemedText>
                  </View>
                )}
              </View>
              <ThemedText
                style={[dyn.gridTitle, isCurrent && dyn.gridTitleActive, focused && dyn.gridTitleFocused]}
                numberOfLines={1}
              >
                {item.title}
              </ThemedText>
              <ThemedText style={dyn.gridMeta} numberOfLines={1}>
                {meta || item.album || "我的音乐"}
              </ThemedText>
              <View style={dyn.gridBadgeRow}>
                {stateBadge}
                {isFav && <Heart size={12} color={Colors.brand.live} fill={Colors.brand.live} />}
                {isCustom && (
                  <TouchableOpacity
                    onPress={() => handleDelete(item)}
                    style={dyn.gridDelete}
                    hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                    accessibilityLabel={`删除 ${item.title}`}
                  >
                    <Trash2 size={13} color={Colors.text.tertiary} />
                  </TouchableOpacity>
                )}
              </View>
            </>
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
        accessibilityLabel={`${item.title}${item.artist ? ` - ${item.artist}` : ""}`}
      >
        {({ focused }) => (
          <>
            {coverInner}
            <View style={dyn.trackInfo}>
              <ThemedText
                style={[dyn.trackTitle, isCurrent && dyn.trackTitleActive, focused && dyn.trackTitleFocused]}
                numberOfLines={1}
              >
                {item.title}
              </ThemedText>
              <ThemedText style={dyn.trackArtist} numberOfLines={1}>
                {meta || item.album || "我的音乐"}
              </ThemedText>
            </View>
            {focused && (
              <View style={dyn.rowFocusBadge}>
                <ThemedText style={dyn.focusBadgeText}>▶ 已选中</ThemedText>
              </View>
            )}
            {isFav && <Heart size={13} color={Colors.brand.live} fill={Colors.brand.live} />}
            {stateBadge}
            {isCustom && (
              <TouchableOpacity
                onPress={() => handleDelete(item)}
                style={dyn.deleteBtn}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                accessibilityLabel={`删除 ${item.title}`}
              >
                <Trash2 size={15} color={Colors.text.tertiary} />
              </TouchableOpacity>
            )}
          </>
        )}
      </FocusablePressable>
    );
    },
    [
      dyn,
      favorites,
      gridColumns,
      isTVLike,
      metrics.body,
      currentTrackId,
      resolvingId,
      playback.isLoading,
      playback.isPlaying,
      startTrack,
      handleDelete,
    ],
  );

  const emptyText = loading
    ? "正在加载在线曲库…"
    : board === "favorites"
      ? "还没有收藏，点曲目右侧的 ♥ 收藏"
      : board === "history"
        ? "还没有播放记录"
        : sourceMode === "builtin"
          ? "暂无自定义音源，可点右上角「+」添加"
          : "暂无内容，试试切换曲库或关键词";

  // ── 页头 ────────────────────────────────────────────────────────────────
  const pageHeader = (
    <View style={dyn.pageHeader}>
      {metrics.deviceType === "tv" ? (
        <View style={dyn.pageTitleRow}>
          <View style={dyn.badge}>
            <Music2 size={metrics.body + 4} color={Colors.brand.onAccent} />
          </View>
          <View style={dyn.pageTitleText}>
            <ThemedText style={dyn.pageTitle}>在线音乐</ThemedText>
            <ThemedText style={dyn.pageSubtitle} numberOfLines={1}>
              ZTV MUSIC · v{APP_DISPLAY_VERSION} · {sourceDescription}
            </ThemedText>
          </View>
        </View>
      ) : (
        <View style={dyn.pageTitleText}>
          <ThemedText style={dyn.pageSubtitle} numberOfLines={1}>
            ZTV MUSIC · v{APP_DISPLAY_VERSION} · {sourceDescription}
          </ThemedText>
        </View>
      )}
      <View style={dyn.headerActions}>
        <FocusablePressable
          style={dyn.roundButton}
          onPress={() => setQualityModalVisible(true)}
          accessibilityLabel="切换音质"
          focusStyle={dyn.roundButtonFocused}
        >
          <ThemedText style={dyn.qualityBadge}>{quality === "999" ? "SQ" : `${quality}K`}</ThemedText>
        </FocusablePressable>
        <FocusablePressable
          style={[dyn.roundButton, discoverOpen && dyn.roundButtonActive]}
          onPress={() => setDiscoverOpen((v) => !v)}
          accessibilityLabel={discoverOpen ? "收起筛选" : "展开筛选"}
          focusStyle={dyn.roundButtonFocused}
        >
          <ListMusic size={metrics.body + 4} color={Colors.text.primary} />
        </FocusablePressable>
        <FocusablePressable
          style={[dyn.roundButton, dyn.roundButtonAccent]}
          onPress={openAddModal}
          accessibilityLabel="添加音源"
          focusStyle={dyn.roundButtonAccentFocused}
        >
          <Plus size={metrics.body + 4} color={Colors.brand.onAccent} />
        </FocusablePressable>
      </View>
    </View>
  );

  // ── 搜索栏（全宽） ──────────────────────────────────────────────────────
  const searchRow = (
    <View style={dyn.searchRow}>
      <SearchInput
        inputRef={searchInputRef}
        value={searchText}
        onChangeText={setSearchText}
        onSubmit={handleSearch}
        onClear={() => {
          setSearchText("");
          openKeyboard();
        }}
        onFocusChange={(focused) => {
          searchFocusedRef.current = focused;
        }}
        placeholder="搜索歌名 / 歌手 / 专辑"
        style={dyn.searchInputWrap}
        dense={isTVLike}
      />
      <FocusablePressable
        style={dyn.keyboardButton}
        onPress={openKeyboard}
        accessibilityLabel="唤出键盘"
        focusStyle={dyn.roundButtonFocused}
      >
        <KeyboardIcon size={metrics.body + 2} color={Colors.brand.accent} />
        <ThemedText style={dyn.keyboardButtonText}>键盘</ThemedText>
      </FocusablePressable>
      <FocusablePressable
        style={dyn.smallButton}
        onPress={handleSearch}
        accessibilityLabel="搜索"
        focusStyle={dyn.smallButtonFocused}
      >
        <ThemedText style={dyn.smallButtonText}>{loading ? "…" : "搜索"}</ThemedText>
      </FocusablePressable>
    </View>
  );

  /** 板块切换 */
  const boardBar = (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={dyn.boardBar}>
      {BOARDS.map((item) => {
        const active = board === item.id;
        return (
          <FocusablePressable
            key={item.id}
            onPress={() => {
              setBoard(item.id);
              if (item.id === "charts" && !loading) void loadChartBoard(chartId);
              if (item.id === "discover" && sourceMode !== "builtin" && displayTracks.length === 0) {
                void loadSource(sourceMode, "", genre, provider, true);
              }
            }}
            style={[dyn.boardChip, active && dyn.boardChipActive]}
            focusStyle={active ? dyn.boardChipFocusedActive : dyn.boardChipFocused}
            accessibilityLabel={`${item.label}板块`}
          >
            {({ focused }) => (
              <View style={dyn.boardChipInner}>
                {active && <View style={dyn.boardActiveDot} />}
                <ThemedText
                  style={[
                    dyn.boardText,
                    active && dyn.boardTextActive,
                    focused && !active && dyn.boardTextFocused,
                  ]}
                >
                  {item.label}
                </ThemedText>
              </View>
            )}
          </FocusablePressable>
        );
      })}
    </ScrollView>
  );

  const errorBanner = error ? (
    <View style={dyn.errorBanner}>
      <RefreshCw size={13} color="#FFB86B" />
      <ThemedText style={dyn.errorBannerText} numberOfLines={2}>
        {error}
      </ThemedText>
    </View>
  ) : null;

  /** 筛选胶囊：选中态实心翡翠绿，聚焦态高亮描边 + 发光 + 轻微放大（不与选中态混淆） */
  const renderPill = (
    key: string,
    label: string,
    selected: boolean,
    onPress: () => void,
    accessibilityLabel?: string,
  ) => (
    <FocusablePressable
      key={key}
      onPress={onPress}
      style={[dyn.pill, selected && dyn.pillActive]}
      focusStyle={selected ? dyn.pillFocusedActive : dyn.pillFocused}
      accessibilityLabel={accessibilityLabel ?? label}
    >
      {({ focused }) => (
        <ThemedText
          style={[dyn.pillText, selected && dyn.pillTextActive, focused && !selected && dyn.pillTextFocused]}
        >
          {label}
        </ThemedText>
      )}
    </FocusablePressable>
  );

  // ── 筛选面板（可折叠） ───────────────────────────────────────────────────
  const filterPanel = discoverOpen ? (
    <ScrollView
      style={dyn.discoverPanel}
      showsVerticalScrollIndicator={false}
      nestedScrollEnabled
      keyboardShouldPersistTaps="handled"
    >
      <ThemedText style={dyn.fieldLabel}>音源</ThemedText>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={dyn.filterBar}>
        {MUSIC_SOURCES.map((s) =>
          renderPill(s.id, s.name, sourceMode === s.id, () => switchSource(s.id), `音源 ${s.name}`),
        )}
      </ScrollView>

      {sourceMode === "latest" && (
        <>
          <ThemedText style={dyn.fieldLabel}>曲库</ThemedText>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={dyn.filterBar}>
            {renderPill("provider-all", "全部曲库", provider === "all", () => switchProvider("all"))}
            {MUSIC_PROVIDERS.map((p) =>
              renderPill(p.id, p.name, provider === p.id, () => switchProvider(p.id), `曲库 ${p.name}`),
            )}
          </ScrollView>

          <ThemedText style={dyn.fieldLabel}>风格</ThemedText>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={dyn.filterBar}>
            {MUSIC_GENRES.map((g) =>
              renderPill(g, g, genre === g, () => switchGenre(g), `风格 ${g}`),
            )}
          </ScrollView>
        </>
      )}

      {board === "charts" && (
        <>
          <ThemedText style={dyn.fieldLabel}>榜单</ThemedText>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={dyn.filterBar}>
            {MUSIC_CHARTS.map((chart) =>
              renderPill(
                chart.id,
                chart.name,
                chartId === chart.id,
                () => {
                  setChartId(chart.id);
                  void loadChartBoard(chart.id);
                },
                `榜单 ${chart.name}`,
              ),
            )}
          </ScrollView>
        </>
      )}

      {sourceMode === "builtin" && (
        <>
          <ThemedText style={dyn.fieldLabel}>歌单</ThemedText>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={dyn.filterBar}>
            {playlists
              .filter((p) => p.id !== "playlist-online")
              .map((p) =>
                renderPill(
                  p.id,
                  `${p.name} (${p.trackIds.length})`,
                  activePlaylistId === p.id,
                  () => setActivePlaylist(p.id),
                  `歌单 ${p.name}`,
                ),
              )}
          </ScrollView>
        </>
      )}
    </ScrollView>
  ) : null;

  // ── 结果标题行 ───────────────────────────────────────────────────────────
  const boardTitle =
    board === "favorites"
      ? "我的收藏"
      : board === "history"
        ? "最近播放"
        : board === "charts"
          ? `榜单 · ${MUSIC_CHARTS.find((c) => c.id === chartId)?.name ?? ""}`
          : board === "search"
            ? "搜索结果"
            : "发现音乐";
  const boardSubtitle = [
    board === "search" && searchText.trim() ? `「${searchText.trim()}」` : null,
    sourceMode === "builtin" ? "我的音源" : sourceMode === "channels" ? "音乐电台" : "在线曲库",
    `${displayTracks.length} 首`,
    loading ? "加载中…" : null,
  ]
    .filter(Boolean)
    .join(" · ");

  const listTitle = (
    <View style={dyn.panelHeader}>
      <View style={dyn.panelTitleWrap}>
        <ThemedText style={dyn.panelTitle} numberOfLines={1}>
          {boardTitle}
        </ThemedText>
        <ThemedText style={dyn.panelHint} numberOfLines={1}>
          {boardSubtitle}
        </ThemedText>
      </View>
      {board === "history" && history.length > 0 ? (
        <FocusablePressable
          onPress={() => void clearHistory()}
          style={dyn.headerMiniButton}
          focusStyle={dyn.modalBtnFocused}
          accessibilityLabel="清空播放记录"
        >
          <ThemedText style={dyn.textActionMuted}>清空</ThemedText>
        </FocusablePressable>
      ) : (
        <FocusablePressable
          onPress={refreshCurrent}
          style={dyn.headerMiniButton}
          focusStyle={dyn.modalBtnFocused}
          accessibilityLabel="刷新当前列表"
        >
          <RefreshCw size={metrics.body} color={Colors.text.secondary} />
          <ThemedText style={dyn.textActionMuted}>刷新</ThemedText>
        </FocusablePressable>
      )}
    </View>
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
          <FocusablePressable
            key={chart.id}
            style={[dyn.playlistCard, chartId === chart.id && dyn.playlistCardActive]}
            onPress={() => {
              setChartId(chart.id);
              setBoard("charts");
              void loadChartBoard(chart.id);
            }}
            focusStyle={dyn.playlistCardFocused}
            accessibilityLabel={`打开榜单 ${chart.name}`}
          >
            <LinearGradient
              colors={[`${["#00E6A8", "#7C8CFF", "#FFB86B", "#C792EA"][i % 4]}AA`, "#151B24"]}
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
          </FocusablePressable>
        ))}
      </ScrollView>
    </View>
  ) : null;

  const keyExtractor = useCallback((item: MusicTrack) => item.id, []);

  const trackGrid = (
    <FlatList
      key={`music-grid-${gridColumns}`}
      data={displayTracks}
      renderItem={renderTrack}
      keyExtractor={keyExtractor}
      numColumns={gridColumns}
      columnWrapperStyle={gridColumns > 1 ? dyn.gridRow : undefined}
      showsVerticalScrollIndicator={false}
      contentContainerStyle={dyn.resultsContent}
      keyboardShouldPersistTaps="handled"
      ListEmptyComponent={<ThemedText style={dyn.emptyText}>{emptyText}</ThemedText>}
      ListFooterComponent={chartCards}
    />
  );

  // ── 底部迷你播放条（紧凑，不占内容区） ────────────────────────────────────
  const miniPlayer = currentTrack ? (
    <View style={dyn.miniPlayer}>
      <View style={dyn.miniProgressTrack}>
        <View style={[dyn.miniProgressFill, { width: `${progressPercent}%`, backgroundColor: accent }]} />
      </View>
      <View style={dyn.miniRow}>
        <View style={[dyn.miniCover, { backgroundColor: accent }]}>
          {currentTrack.cover ? (
            <Image source={{ uri: currentTrack.cover }} style={dyn.miniCoverImg} resizeMode="cover" />
          ) : (
            <Music2 size={18} color="#fff" />
          )}
        </View>
        <FocusablePressable
          style={dyn.miniInfo}
          onPress={() => setPlayerOpen(true)}
          focusStyle={dyn.miniInfoFocused}
          accessibilityLabel="展开播放器"
        >
          <ThemedText style={dyn.miniTitle} numberOfLines={1}>
            {currentTrack.title}
          </ThemedText>
          <ThemedText style={dyn.miniArtist} numberOfLines={1}>
            {currentTrack.artist}
            {currentTrack.isLive
              ? " · LIVE"
              : ` · ${stateLabel} · ${formatTime(playback.positionMs)} / ${
                  playback.durationMs ? formatTime(playback.durationMs) : currentTrack.durationLabel ?? "--:--"
                }`}
          </ThemedText>
        </FocusablePressable>
        <FocusablePressable
          style={dyn.miniCtrl}
          onPress={() => void handlePrev()}
          focusStyle={dyn.miniCtrlFocused}
          accessibilityLabel="上一首"
        >
          <SkipBack size={metrics.body + 2} color={Colors.text.primary} />
        </FocusablePressable>
        <FocusablePressable
          style={[dyn.miniCtrl, dyn.miniPlay]}
          onPress={() => void handleToggle()}
          focusStyle={dyn.miniPlayFocused}
          accessibilityLabel="播放或暂停"
        >
          {resolvingId || playback.isLoading ? (
            <RefreshCw size={metrics.body + 2} color={Colors.brand.onAccent} />
          ) : playback.isPlaying ? (
            <Pause size={metrics.body + 2} color={Colors.brand.onAccent} />
          ) : (
            <Play size={metrics.body + 2} color={Colors.brand.onAccent} />
          )}
        </FocusablePressable>
        <FocusablePressable
          style={dyn.miniCtrl}
          onPress={() => void handleNext()}
          focusStyle={dyn.miniCtrlFocused}
          accessibilityLabel="下一首"
        >
          <SkipForward size={metrics.body + 2} color={Colors.text.primary} />
        </FocusablePressable>
        <FocusablePressable
          style={dyn.miniCtrl}
          onPress={() => setPlayerOpen(true)}
          focusStyle={dyn.miniCtrlFocused}
          accessibilityLabel="展开完整播放器"
        >
          <ChevronUp size={metrics.body + 2} color={Colors.brand.accent} />
        </FocusablePressable>
      </View>
    </View>
  ) : null;

  // ── 展开播放器（按需打开，尺寸受控） ─────────────────────────────────────
  const playerModal = currentTrack ? (
    <Modal visible={playerOpen} transparent animationType="fade" onRequestClose={() => setPlayerOpen(false)}>
      <View style={dyn.modalOverlay}>
        <View style={dyn.playerSheet}>
          <View style={dyn.modalHeader}>
            <View style={dyn.playerHeadText}>
              <ThemedText style={dyn.modalTitle}>正在播放</ThemedText>
              <ThemedText style={dyn.playerState} numberOfLines={1}>
                {stateLabel}
                {currentTrack.source ? ` · ${currentTrack.source}` : ""}
              </ThemedText>
            </View>
            <FocusablePressable
              onPress={() => setPlayerOpen(false)}
              accessibilityLabel="收起播放器"
              style={dyn.playerClose}
              focusStyle={dyn.modalIconFocused}
            >
              <ChevronDown size={20} color={Colors.text.secondary} />
            </FocusablePressable>
          </View>

          <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
            <View style={[dyn.playerBody, isWide && dyn.playerBodyWide]}>
              {currentTrack.cover ? (
                <Image
                  source={{ uri: currentTrack.cover }}
                  style={[
                    dyn.playerCover,
                    { width: playerCover, height: playerCover, borderRadius: Math.round(playerCover * 0.09) },
                  ]}
                  resizeMode="cover"
                />
              ) : (
                <LinearGradient
                  colors={[accent, `${accent}55`, Colors.surface.raised]}
                  start={{ x: 0, y: 0 }}
                  end={{ x: 1, y: 1 }}
                  style={[
                    dyn.playerCover,
                    { width: playerCover, height: playerCover, borderRadius: Math.round(playerCover * 0.09) },
                  ]}
                >
                  <Music2 size={Math.round(playerCover * 0.3)} color="rgba(255,255,255,0.9)" />
                </LinearGradient>
              )}

              <View style={dyn.playerInfo}>
                <ThemedText style={dyn.playerTrackTitle} numberOfLines={1}>
                  {currentTrack.title}
                </ThemedText>
                <ThemedText style={dyn.playerTrackArtist} numberOfLines={1}>
                  {[currentTrack.artist, currentTrack.album].filter(Boolean).join(" · ") || "未知艺术家"}
                </ThemedText>

                {currentTrack.isLive ? (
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
                        {playback.durationMs ? formatTime(playback.durationMs) : currentTrack.durationLabel ?? "--:--"}
                      </ThemedText>
                    </View>
                  </>
                )}

                {/* 五键控制：随机 / 上一首 / 播放 / 下一首 / 循环 */}
                <View style={dyn.controls}>
                  <FocusablePressable
                    onPress={toggleShuffle}
                    style={dyn.ctrlSide}
                    focusStyle={dyn.ctrlFocused}
                    accessibilityLabel="随机播放"
                  >
                    <Shuffle size={metrics.body + 4} color={shuffle ? Colors.brand.accent : Colors.text.secondary} />
                  </FocusablePressable>
                  <FocusablePressable
                    onPress={() => void handlePrev()}
                    style={dyn.ctrlBtn}
                    focusStyle={dyn.ctrlFocused}
                    accessibilityLabel="上一首"
                  >
                    <SkipBack size={metrics.body + 6} color="#fff" />
                  </FocusablePressable>
                  <FocusablePressable
                    style={dyn.playBtn}
                    onPress={() => void handleToggle()}
                    focusStyle={dyn.playBtnFocused}
                    accessibilityLabel="播放或暂停"
                  >
                    {resolvingId || playback.isLoading ? (
                      <RefreshCw size={metrics.body + 8} color={Colors.brand.onAccent} />
                    ) : playback.isPlaying ? (
                      <Pause size={metrics.body + 10} color={Colors.brand.onAccent} />
                    ) : (
                      <Play size={metrics.body + 10} color={Colors.brand.onAccent} />
                    )}
                  </FocusablePressable>
                  <FocusablePressable
                    onPress={() => void handleNext()}
                    style={dyn.ctrlBtn}
                    focusStyle={dyn.ctrlFocused}
                    accessibilityLabel="下一首"
                  >
                    <SkipForward size={metrics.body + 6} color="#fff" />
                  </FocusablePressable>
                  <FocusablePressable
                    onPress={cycleRepeat}
                    style={dyn.ctrlSide}
                    focusStyle={dyn.ctrlFocused}
                    accessibilityLabel="循环模式"
                  >
                    {repeatMode === "one" ? (
                      <Repeat1 size={metrics.body + 4} color={Colors.brand.accent} />
                    ) : (
                      <Repeat
                        size={metrics.body + 4}
                        color={repeatMode === "off" ? Colors.text.secondary : Colors.brand.accent}
                      />
                    )}
                  </FocusablePressable>
                </View>

                {/* 工具行：歌词 / 音量 / 收藏 / 停止 */}
                <View style={dyn.toolRow}>
                  <FocusablePressable
                    onPress={() => setLyricsVisible((v) => !v)}
                    style={[dyn.toolButton, lyricsVisible && dyn.toolButtonActive]}
                    focusStyle={lyricsVisible ? dyn.toolButtonFocusedActive : dyn.toolButtonFocused}
                    accessibilityLabel="歌词"
                  >
                    <Mic2 size={metrics.body + 2} color={lyricsVisible ? Colors.brand.accent : Colors.text.secondary} />
                    <ThemedText style={[dyn.toolLabel, lyricsVisible && dyn.toolLabelActive]}>歌词</ThemedText>
                  </FocusablePressable>
                  <FocusablePressable
                    onPress={() => setVolumeVisible((v) => !v)}
                    style={[dyn.toolButton, volumeVisible && dyn.toolButtonActive]}
                    focusStyle={volumeVisible ? dyn.toolButtonFocusedActive : dyn.toolButtonFocused}
                    accessibilityLabel="音量"
                  >
                    <Volume2 size={metrics.body + 2} color={volumeVisible ? Colors.brand.accent : Colors.text.secondary} />
                    <ThemedText style={[dyn.toolLabel, volumeVisible && dyn.toolLabelActive]}>音量</ThemedText>
                  </FocusablePressable>
                  <FocusablePressable
                    onPress={() => void handleFavorite(currentTrack)}
                    style={dyn.toolButton}
                    focusStyle={dyn.toolButtonFocused}
                    accessibilityLabel="收藏当前曲目"
                  >
                    <Heart
                      size={metrics.body + 2}
                      color={favorites.some((f) => f.id === currentTrack.id) ? Colors.brand.live : Colors.text.secondary}
                      fill={favorites.some((f) => f.id === currentTrack.id) ? Colors.brand.live : "transparent"}
                    />
                    <ThemedText style={dyn.toolLabel}>
                      {favorites.some((f) => f.id === currentTrack.id) ? "已收藏" : "收藏"}
                    </ThemedText>
                  </FocusablePressable>
                  <FocusablePressable
                    onPress={() => void handleStop()}
                    style={dyn.toolButton}
                    focusStyle={dyn.toolButtonFocused}
                    accessibilityLabel="停止播放"
                  >
                    <Square size={metrics.body + 2} color={Colors.text.secondary} />
                    <ThemedText style={dyn.toolLabel}>停止</ThemedText>
                  </FocusablePressable>
                </View>

                {volumeVisible && (
                  <View style={dyn.volumeRow}>
                    {[0.25, 0.5, 0.75, 1].map((v) => (
                      <FocusablePressable
                        key={v}
                        onPress={() => {
                          setVolume(v);
                          void audioPlayer.setVolume(v);
                        }}
                        style={[dyn.volumeChip, volume === v && dyn.volumeChipActive]}
                        focusStyle={volume === v ? dyn.volumeChipFocusedActive : dyn.volumeChipFocused}
                        accessibilityLabel={`音量 ${Math.round(v * 100)}%`}
                      >
                        <ThemedText style={[dyn.volumeText, volume === v && dyn.volumeTextActive]}>
                          {Math.round(v * 100)}%
                        </ThemedText>
                      </FocusablePressable>
                    ))}
                  </View>
                )}

                {!!playback.error && <ThemedText style={dyn.errorText}>{playback.error}</ThemedText>}

                {lyricsVisible && (
                  <View style={dyn.lyricsBox}>
                    <ThemedText style={dyn.lyricsTitle}>{lyricLines.length > 0 ? "歌词" : "歌词 / 说明"}</ThemedText>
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
                        (currentTrack.lyrics ?? ["暂无歌词", "—— ZTV 在线音乐"]).map((line, i) => (
                          <ThemedText key={i} style={dyn.lyricsLine}>
                            {line}
                          </ThemedText>
                        ))
                      )}
                    </ScrollView>
                  </View>
                )}
              </View>
            </View>
          </ScrollView>
        </View>
      </View>
    </Modal>
  ) : null;

  // ── 弹窗：添加音源（名称 / 艺术家 / 分类 / 地址 全部可输入） ──────────────
  const addSourceModal = (
    <Modal visible={addModalVisible} transparent animationType="fade" onRequestClose={closeAddModal}>
      <View style={dyn.modalOverlay}>
        <View style={[dyn.modalCard, dyn.modalCardWide]}>
          <View style={dyn.modalHeader}>
            <ThemedText style={dyn.modalTitle}>添加在线音源</ThemedText>
            <FocusablePressable
              onPress={closeAddModal}
              accessibilityLabel="关闭添加音源弹窗"
              focusStyle={dyn.modalIconFocused}
            >
              <X size={18} color={Colors.text.secondary} />
            </FocusablePressable>
          </View>
          <ThemedText style={dyn.modalHint}>
            遥控器移到任意字段按 OK 即可输入；填入可直连的 mp3 / m4a / m3u8 音频地址
          </ThemedText>

          <ThemedText style={dyn.fieldLabelInline}>名称</ThemedText>
          <FocusableTextInput
            inputRef={titleInputRef}
            placeholder="名称（如：我的歌单 01）"
            value={newTitle}
            onChangeText={setNewTitle}
            autoFocus={addModalVisible}
            selectTextOnFocus
            returnKeyType="next"
            onSubmitEditing={() => focusInput(artistInputRef, 0)}
          />

          <ThemedText style={dyn.fieldLabelInline}>艺术家</ThemedText>
          <FocusableTextInput
            inputRef={artistInputRef}
            placeholder="艺术家（选填）"
            value={newArtist}
            onChangeText={setNewArtist}
            returnKeyType="next"
            onSubmitEditing={() => focusInput(genreInputRef, 0)}
          />

          <ThemedText style={dyn.fieldLabelInline}>分类</ThemedText>
          <FocusableTextInput
            inputRef={genreInputRef}
            placeholder="分类（如：流行 / 轻音乐，选填）"
            value={newGenre}
            onChangeText={setNewGenre}
            returnKeyType="next"
            onSubmitEditing={() => focusInput(urlInputRef, 0)}
          />
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            style={dyn.genreChips}
            keyboardShouldPersistTaps="handled"
          >
            {MUSIC_GENRES.filter((g) => g !== "全部").map((g) => (
              <FocusablePressable
                key={g}
                onPress={() => setNewGenre(g)}
                style={[dyn.genreChip, newGenre === g && dyn.genreChipActive]}
                focusStyle={newGenre === g ? dyn.genreChipFocusedActive : dyn.genreChipFocused}
                accessibilityLabel={`选择分类 ${g}`}
              >
                <ThemedText style={[dyn.genreChipText, newGenre === g && dyn.genreChipTextActive]}>{g}</ThemedText>
              </FocusablePressable>
            ))}
          </ScrollView>

          <ThemedText style={dyn.fieldLabelInline}>地址</ThemedText>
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
              onPress={closeAddModal}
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
              focusStyle={dyn.modalBtnPrimaryFocused}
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
              focusStyle={dyn.qualityRowFocused}
              accessibilityLabel={`音质 ${QUALITY_LABELS[q]}`}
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
      <View style={dyn.contentFrame}>
        {pageHeader}
        {searchRow}
        {boardBar}
        {errorBanner}
        {filterPanel}
        <View style={dyn.resultsMain}>
          {listTitle}
          {trackGrid}
        </View>
        {miniPlayer}
      </View>
      {addSourceModal}
      {qualityModal}
      {playerModal}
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

/** 胶囊圆角，避免在每个样式里重复魔法数字 */
const RadiusChip = 18;

/**
 * 统一焦点环（v2.8.1 MUSIC-UI-R3）：4px 亮薄荷色描边 + 翡翠绿发光 + 抬高层级。
 *
 * 旧焦点环把 `backgroundColor` 一并覆盖成半透明深绿，落在「主按钮 / 选中胶囊」
 * 这类本来就是实心翡翠绿的控件上时，深色文字和图标会变成「深色叠深色」，
 * 聚焦后反而看不清 —— 这就是遥控器操作时「不知道当前选中谁」的直接原因。
 * 现在焦点环只负责描边 / 发光 / 层级，底色由 focusTint（普通控件）与
 * focusOnAccent（主按钮保留实心底 + 白色亮边）分别处理。
 */
const focusRing = (m: MusicMetrics) => ({
  borderWidth: m.focusBorderWidth,
  borderColor: "#9CFFE4",
  shadowColor: Colors.brand.accent,
  shadowOpacity: 1,
  shadowRadius: 16,
  shadowOffset: { width: 0, height: 0 },
  elevation: 14,
  zIndex: 12,
});

/** 普通深色控件聚焦时的提亮底色 */
const focusTint = { backgroundColor: "rgba(0,230,168,0.24)" };

/** 主按钮 / 选中胶囊聚焦：保留实心翡翠绿底，改用白色亮边 + 白色发光 */
const focusOnAccent = {
  borderColor: "#FFFFFF",
  shadowColor: "#FFFFFF",
  shadowOpacity: 0.95,
  shadowRadius: 14,
};

const createStyles = (m: MusicMetrics, spacing: number, gridCardWidth: number) =>
  StyleSheet.create({
    container: {
      flex: 1,
      minHeight: 0,
      paddingTop: m.isTVLike ? Math.min(14, spacing * 0.9) : 0,
      paddingHorizontal: spacing,
      paddingBottom: spacing / 2,
    },
    /** 大屏内容限宽居中：4K / 超宽屏不再把卡片和标题拉成巨幅 */
    contentFrame: {
      flex: 1,
      minHeight: 0,
      width: "100%",
      maxWidth: m.frameWidth,
      alignSelf: "center",
    },
    pageHeader: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      marginBottom: m.gapSm,
      marginTop: m.isTVLike ? m.gapSm : m.gap / 2,
      gap: 8,
    },
    pageTitleRow: { flexDirection: "row", alignItems: "center", gap: 8, flex: 1, minWidth: 0 },
    pageTitleText: { flexShrink: 1, minWidth: 0 },
    badge: {
      width: m.headerHeight,
      height: m.headerHeight,
      borderRadius: Math.round(m.headerHeight * 0.3),
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: Colors.brand.accent,
    },
    pageTitle: { fontSize: m.pageTitle, fontWeight: "bold" },
    pageSubtitle: { fontSize: m.caption, color: Colors.text.tertiary, marginTop: 2 },
    headerActions: { flexDirection: "row", alignItems: "center", gap: 6 },
    roundButton: {
      width: m.headerHeight,
      height: m.headerHeight,
      borderRadius: m.headerHeight / 2,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: Colors.surface.overlay,
      borderWidth: 1,
      borderColor: Colors.surface.border,
    },
    roundButtonActive: { borderColor: Colors.brand.accent, backgroundColor: "rgba(0,230,168,0.14)" },
    roundButtonFocused: { ...focusRing(m), ...focusTint, transform: [{ scale: 1.06 }] },
    roundButtonAccent: { backgroundColor: Colors.brand.accent, borderColor: Colors.brand.accent },
    roundButtonAccentFocused: { ...focusRing(m), ...focusOnAccent, transform: [{ scale: 1.06 }] },
    qualityBadge: { fontSize: m.caption, fontWeight: "800", color: Colors.brand.accent },

    // 全宽搜索栏
    searchRow: { flexDirection: "row", alignItems: "center", gap: m.gapSm, marginBottom: m.gapSm },
    searchInputWrap: { flex: 1, minWidth: 0 },
    keyboardButton: {
      flexDirection: "row",
      alignItems: "center",
      gap: 5,
      paddingHorizontal: 10,
      height: m.headerHeight,
      borderRadius: RadiusChip,
      backgroundColor: Colors.surface.overlay,
      borderWidth: 1,
      borderColor: Colors.surface.border,
    },
    keyboardButtonText: { fontSize: m.caption, fontWeight: "700", color: Colors.brand.accent },
    smallButton: {
      borderRadius: RadiusChip,
      paddingHorizontal: 16,
      height: m.headerHeight,
      justifyContent: "center",
      backgroundColor: Colors.brand.accent,
      borderWidth: 1,
      borderColor: Colors.brand.accent,
    },
    smallButtonFocused: { ...focusRing(m), ...focusOnAccent, transform: [{ scale: 1.05 }] },
    smallButtonText: { fontSize: m.caption + 1, fontWeight: "800", color: Colors.brand.onAccent },

    boardBar: { flexGrow: 0, marginBottom: m.gapSm },
    boardChip: {
      paddingHorizontal: 12,
      paddingVertical: 4,
      borderRadius: RadiusChip,
      marginRight: 6,
      backgroundColor: Colors.surface.raised,
      borderWidth: 1,
      borderColor: Colors.surface.border,
      minHeight: Math.round(m.keyHeight * 0.82),
      justifyContent: "center",
    },
    boardChipInner: { flexDirection: "row", alignItems: "center", gap: 5 },
    boardActiveDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: Colors.brand.onAccent },
    boardChipActive: { backgroundColor: Colors.brand.accent, borderColor: Colors.brand.accent },
    boardChipFocused: { ...focusRing(m), ...focusTint, transform: [{ scale: 1.06 }] },
    boardChipFocusedActive: { ...focusRing(m), ...focusOnAccent, transform: [{ scale: 1.06 }] },
    boardText: { fontSize: m.caption + 1, fontWeight: "600", color: Colors.text.secondary },
    boardTextActive: { color: Colors.brand.onAccent, fontWeight: "800" },
    boardTextFocused: { color: "#EFFFFA", fontWeight: "800" },

    // 筛选
    discoverPanel: {
      backgroundColor: Colors.surface.raised,
      borderRadius: m.radiusSm,
      borderWidth: 1,
      borderColor: Colors.surface.border,
      paddingHorizontal: m.cardPadding,
      paddingVertical: m.gapSm,
      marginBottom: m.gapSm,
      maxHeight: Math.round(m.contentHeight * 0.32),
    },
    fieldLabel: { fontSize: m.caption, color: Colors.text.tertiary, marginBottom: 3, marginTop: 2 },
    filterBar: { flexGrow: 0, marginBottom: 4 },
    pill: {
      borderRadius: RadiusChip,
      marginRight: 6,
      paddingHorizontal: 12,
      minHeight: Math.round(m.keyHeight * 0.82),
      justifyContent: "center",
      backgroundColor: Colors.surface.overlay,
      borderWidth: 1,
      borderColor: Colors.surface.border,
    },
    pillActive: { backgroundColor: Colors.brand.accent, borderColor: Colors.brand.accent },
    pillFocused: { ...focusRing(m), ...focusTint, transform: [{ scale: 1.05 }] },
    pillFocusedActive: { ...focusRing(m), ...focusOnAccent, transform: [{ scale: 1.05 }] },
    pillText: { fontSize: m.caption + 1, color: Colors.text.secondary, fontWeight: "600" },
    pillTextActive: { color: Colors.brand.onAccent, fontWeight: "800" },
    pillTextFocused: { color: "#EFFFFA", fontWeight: "800" },

    errorBanner: {
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
      paddingHorizontal: 10,
      paddingVertical: 6,
      borderRadius: m.radiusSm,
      backgroundColor: "rgba(255,184,107,0.12)",
      borderWidth: 1,
      borderColor: "rgba(255,184,107,0.4)",
      marginBottom: m.gapSm,
    },
    errorBannerText: { fontSize: m.caption, color: "#FFB86B", flex: 1 },

    // 全宽结果主区域
    resultsMain: { flex: 1, minHeight: 0, width: "100%", maxHeight: m.contentHeight },
    panelHeader: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: 8,
      marginBottom: m.gapSm,
    },
    panelTitleWrap: { flex: 1, minWidth: 0 },
    panelTitle: { fontSize: m.sectionTitle, fontWeight: "bold" },
    panelHint: { fontSize: m.caption, color: Colors.text.tertiary, marginTop: 2 },
    headerMiniButton: {
      flexDirection: "row",
      alignItems: "center",
      gap: 4,
      paddingHorizontal: 10,
      minHeight: Math.max(34, Math.round(m.minTouchTarget * 0.62)),
      borderRadius: RadiusChip,
      backgroundColor: Colors.surface.overlay,
      borderWidth: 1,
      borderColor: Colors.surface.border,
    },
    textActionMuted: { fontSize: m.caption, color: Colors.text.secondary },
    resultsContent: { flexGrow: 1, paddingBottom: m.gap * 2 },

    // 曲目网格（全宽自适应）
    gridRow: { gap: m.gapSm, justifyContent: "flex-start", marginBottom: m.gapSm },
    gridCard: {
      width: gridCardWidth,
      borderRadius: m.radius,
      padding: Math.round(m.cardPadding * 0.7),
      backgroundColor: Colors.surface.raised,
      borderWidth: 1,
      borderColor: Colors.surface.border,
      gap: 4,
    },
    gridCardActive: { borderWidth: 2, borderColor: Colors.brand.accent, backgroundColor: "rgba(0,230,168,0.10)" },
    gridCardFocused: { ...focusRing(m), ...focusTint, transform: [{ scale: 1.045 }] },
    gridCoverWrap: { borderRadius: m.radiusSm, overflow: "hidden", position: "relative" },
    gridCover: {
      width: "100%",
      // 专辑封面按 1:1 正方形展示，旧值 1.7 会把封面拉成扁长条
      aspectRatio: 1,
      alignItems: "center",
      justifyContent: "center",
    },
    /** 聚焦时覆盖在封面右上角的「已选中」角标：遥控器操作时明确当前焦点 */
    focusBadge: {
      position: "absolute",
      top: 6,
      right: 6,
      flexDirection: "row",
      alignItems: "center",
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: 10,
      backgroundColor: "#9CFFE4",
      borderWidth: 1,
      borderColor: "#FFFFFF",
    },
    focusBadgeText: { fontSize: Math.max(10, m.caption - 2), fontWeight: "900", color: "#04140F" },
    rowFocusBadge: {
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: 10,
      backgroundColor: "#9CFFE4",
      borderWidth: 1,
      borderColor: "#FFFFFF",
    },
    playingBadge: {
      position: "absolute",
      top: 6,
      left: 6,
      flexDirection: "row",
      alignItems: "center",
      gap: 4,
      paddingHorizontal: 7,
      paddingVertical: 3,
      borderRadius: 10,
      backgroundColor: Colors.brand.accent,
    },
    playingBadgeText: { fontSize: 11, fontWeight: "800", color: Colors.brand.onAccent },
    gridTitle: { fontSize: m.body, fontWeight: "700", color: Colors.text.primary },
    gridTitleActive: { color: Colors.brand.accent },
    gridTitleFocused: { color: "#EFFFFA" },
    gridMeta: { fontSize: m.caption, color: Colors.text.tertiary },
    gridBadgeRow: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 18 },
    gridDelete: { marginLeft: "auto", padding: 3 },
    liveChip: {
      paddingHorizontal: 5,
      paddingVertical: 1,
      borderRadius: 4,
      backgroundColor: Colors.brand.live,
    },
    liveChipText: { fontSize: 10, fontWeight: "800", color: "#fff" },

    // 列表行（手机单列）
    trackRow: {
      flexDirection: "row",
      alignItems: "center",
      gap: 10,
      padding: 10,
      borderRadius: m.radiusSm,
      backgroundColor: Colors.surface.raised,
      borderWidth: 1,
      borderColor: Colors.surface.border,
      marginBottom: m.gapSm,
      minHeight: Math.max(56, m.minTouchTarget),
    },
    trackRowActive: { borderWidth: 2, borderColor: Colors.brand.accent, backgroundColor: "rgba(0,230,168,0.10)" },
    trackRowFocused: { ...focusRing(m), ...focusTint, transform: [{ scale: 1.02 }] },
    trackCover: { width: 46, height: 46, borderRadius: m.radiusSm, alignItems: "center", justifyContent: "center" },
    trackInfo: { flex: 1, minWidth: 0 },
    trackTitle: { fontSize: m.body, fontWeight: "700" },
    trackTitleActive: { color: Colors.brand.accent },
    trackTitleFocused: { color: "#EFFFFA" },
    trackArtist: { fontSize: m.caption, color: Colors.text.tertiary, marginTop: 2 },
    deleteBtn: { padding: 4 },

    emptyText: { fontSize: m.body, color: Colors.text.tertiary, textAlign: "center", paddingVertical: m.gap * 3 },

    // 精选榜单
    playlistSection: { marginTop: m.gap },
    playlistHeader: { flexDirection: "row", alignItems: "center", gap: 6, marginBottom: m.gapSm },
    playlistTitle: { fontSize: m.sectionTitle, fontWeight: "bold" },
    playlistCard: {
      width: Math.min(190, Math.max(140, Math.round(gridCardWidth * 0.6))),
      marginRight: m.gapSm,
      padding: Math.round(m.cardPadding * 0.6),
      borderRadius: m.radiusSm,
      backgroundColor: Colors.surface.raised,
      borderWidth: 1,
      borderColor: Colors.surface.border,
      gap: 4,
    },
    playlistCardActive: { borderWidth: 2, borderColor: Colors.brand.accent },
    playlistCardFocused: { ...focusRing(m), ...focusTint, transform: [{ scale: 1.04 }] },
    playlistCover: {
      width: "100%",
      // 榜单封面同样保持 1:1 正方形，与专辑卡片比例统一
      aspectRatio: 1,
      borderRadius: m.radiusSm,
      alignItems: "center",
      justifyContent: "center",
      marginBottom: 4,
    },
    playlistName: { fontSize: m.caption + 1, fontWeight: "700", color: Colors.text.primary },
    playlistDesc: { fontSize: m.caption - 1, color: Colors.text.tertiary },

    // 底部迷你播放条
    miniPlayer: {
      marginTop: m.gapSm,
      borderRadius: m.radius,
      backgroundColor: Colors.surface.raised,
      borderWidth: 1,
      borderColor: Colors.surface.border,
      overflow: "hidden",
    },
    miniProgressTrack: { height: 3, backgroundColor: Colors.surface.overlay, width: "100%" },
    miniProgressFill: { height: "100%" },
    miniRow: {
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      paddingHorizontal: 10,
      paddingVertical: 8,
      minHeight: Math.max(58, m.minTouchTarget),
    },
    miniCover: {
      width: 42,
      height: 42,
      borderRadius: m.radiusSm,
      alignItems: "center",
      justifyContent: "center",
      overflow: "hidden",
    },
    miniCoverImg: { width: "100%", height: "100%" },
    miniInfo: {
      flex: 1,
      minWidth: 0,
      borderRadius: m.radiusSm,
      paddingHorizontal: 8,
      paddingVertical: 4,
      justifyContent: "center",
      minHeight: Math.round(m.minTouchTarget * 0.8),
      borderWidth: 1,
      borderColor: "transparent",
    },
    miniInfoFocused: { ...focusRing(m), ...focusTint },
    miniTitle: { fontSize: m.body, fontWeight: "700", color: Colors.text.primary },
    miniArtist: { fontSize: m.caption, color: Colors.text.tertiary, marginTop: 1 },
    miniCtrl: {
      width: Math.round(m.roundControl * 0.95),
      height: Math.round(m.roundControl * 0.95),
      borderRadius: RadiusChip,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: Colors.surface.overlay,
      borderWidth: 1,
      borderColor: Colors.surface.border,
    },
    miniCtrlFocused: { ...focusRing(m), ...focusTint, transform: [{ scale: 1.06 }] },
    miniPlay: { backgroundColor: Colors.brand.accent, borderColor: Colors.brand.accent },
    miniPlayFocused: { ...focusRing(m), ...focusOnAccent, transform: [{ scale: 1.08 }] },

    // 弹窗
    modalOverlay: {
      flex: 1,
      backgroundColor: "rgba(0,0,0,0.72)",
      alignItems: "center",
      justifyContent: "center",
      padding: spacing,
    },
    modalCard: {
      width: "100%",
      maxWidth: 480,
      maxHeight: m.contentHeight,
      borderRadius: m.radius,
      backgroundColor: Colors.surface.base,
      borderWidth: 1,
      borderColor: Colors.surface.border,
      padding: m.cardPadding + 4,
    },
    modalCardWide: { maxWidth: 560 },
    modalHeader: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      marginBottom: 6,
      gap: 8,
    },
    modalTitle: { fontSize: m.sectionTitle, fontWeight: "bold", color: Colors.text.primary },
    modalHint: { fontSize: m.caption, color: Colors.text.tertiary, marginBottom: m.gapSm },
    modalIconFocused: {
      borderWidth: Math.max(3, m.focusBorderWidth - 1),
      borderColor: "#9CFFE4",
      borderRadius: RadiusChip,
      padding: 4,
      shadowColor: Colors.brand.accent,
      shadowOpacity: 0.9,
      shadowRadius: 10,
      shadowOffset: { width: 0, height: 0 },
      elevation: 10,
    },
    fieldLabelInline: { fontSize: m.caption, color: Colors.text.tertiary, marginTop: 4 },
    genreChips: { flexGrow: 0, marginTop: 2 },
    genreChip: {
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: RadiusChip,
      marginRight: 6,
      backgroundColor: Colors.surface.overlay,
      borderWidth: 1,
      borderColor: Colors.surface.border,
      minHeight: Math.max(32, Math.round(m.minTouchTarget * 0.56)),
      justifyContent: "center",
    },
    genreChipActive: { backgroundColor: Colors.brand.accent, borderColor: Colors.brand.accent },
    genreChipFocused: { ...focusRing(m), ...focusTint, transform: [{ scale: 1.05 }] },
    genreChipFocusedActive: { ...focusRing(m), ...focusOnAccent, transform: [{ scale: 1.05 }] },
    genreChipText: { fontSize: m.caption, fontWeight: "600", color: Colors.text.secondary },
    genreChipTextActive: { color: Colors.brand.onAccent, fontWeight: "800" },
    modalActions: { flexDirection: "row", justifyContent: "flex-end", gap: 8, marginTop: m.gap },
    modalBtn: {
      paddingHorizontal: 16,
      minHeight: Math.max(44, Math.round(m.minTouchTarget * 0.8)),
      borderRadius: RadiusChip,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: Colors.surface.overlay,
      borderWidth: 1,
      borderColor: Colors.surface.border,
    },
    modalBtnFocused: { ...focusRing(m), ...focusTint, transform: [{ scale: 1.04 }] },
    modalBtnPrimary: { backgroundColor: Colors.brand.accent, borderColor: Colors.brand.accent },
    modalBtnPrimaryFocused: { ...focusRing(m), ...focusOnAccent, transform: [{ scale: 1.05 }] },
    modalBtnText: { fontSize: m.body, color: Colors.text.primary, fontWeight: "600" },
    modalBtnPrimaryText: { fontSize: m.body, color: Colors.brand.onAccent, fontWeight: "800" },
    qualityRow: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      paddingHorizontal: 12,
      minHeight: Math.max(44, Math.round(m.minTouchTarget * 0.74)),
      borderRadius: m.radiusSm,
      borderWidth: 1,
      borderColor: Colors.surface.border,
      backgroundColor: Colors.surface.overlay,
      marginBottom: 6,
    },
    qualityRowActive: { borderColor: Colors.brand.accent, backgroundColor: "rgba(0,230,168,0.10)" },
    qualityRowFocused: { ...focusRing(m), ...focusTint, transform: [{ scale: 1.02 }] },
    qualityLabel: { fontSize: m.body, color: Colors.text.primary },
    qualityCheck: { fontSize: m.caption, color: Colors.brand.accent, fontWeight: "700" },

    // 展开播放器（按需打开）
    playerSheet: {
      width: "100%",
      maxWidth: 760,
      maxHeight: m.contentHeight,
      borderRadius: m.radius,
      backgroundColor: Colors.surface.base,
      borderWidth: 1,
      borderColor: Colors.surface.border,
      padding: m.cardPadding,
    },
    playerHeadText: { flex: 1, minWidth: 0 },
    playerState: { fontSize: m.caption, color: Colors.text.tertiary, marginTop: 2 },
    playerClose: {
      width: Math.round(m.roundControl * 0.9),
      height: Math.round(m.roundControl * 0.9),
      borderRadius: RadiusChip,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: Colors.surface.overlay,
      borderWidth: 1,
      borderColor: Colors.surface.border,
    },
    playerBody: { alignItems: "center", gap: m.gap, paddingTop: m.gapSm },
    playerBodyWide: { flexDirection: "row", alignItems: "flex-start" },
    playerCover: { alignItems: "center", justifyContent: "center", overflow: "hidden" },
    playerInfo: { flex: 1, minWidth: 0, width: "100%" },
    playerTrackTitle: { fontSize: m.sectionTitle + 2, fontWeight: "bold", color: Colors.text.primary },
    playerTrackArtist: { fontSize: m.caption + 1, color: Colors.text.tertiary, marginTop: 3 },
    liveRow: { flexDirection: "row", alignItems: "center", gap: 5, marginTop: m.gapSm },
    liveDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: Colors.brand.live },
    liveRowText: { fontSize: m.caption, color: Colors.text.secondary },
    progressTrack: {
      flexDirection: "row",
      width: "100%",
      height: 6,
      borderRadius: 3,
      backgroundColor: Colors.surface.overlay,
      marginTop: m.gap,
    },
    progressFill: { height: "100%", backgroundColor: Colors.brand.accent, borderRadius: 3 },
    progressKnob: {
      position: "absolute",
      top: -4,
      width: 14,
      height: 14,
      marginLeft: -7,
      borderRadius: 7,
      backgroundColor: Colors.brand.accent,
    },
    timeRow: { flexDirection: "row", justifyContent: "space-between", marginTop: 6 },
    timeText: { fontSize: m.caption, color: Colors.text.tertiary },
    controls: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      gap: 12,
      marginTop: m.gap,
    },
    ctrlSide: {
      width: Math.round(m.roundControl * 1.05),
      height: Math.round(m.roundControl * 1.05),
      borderRadius: RadiusChip,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: Colors.surface.overlay,
      borderWidth: 1,
      borderColor: Colors.surface.border,
    },
    ctrlBtn: {
      width: Math.round(m.roundControl * 1.2),
      height: Math.round(m.roundControl * 1.2),
      borderRadius: RadiusChip,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: Colors.surface.overlay,
      borderWidth: 1,
      borderColor: Colors.surface.border,
    },
    ctrlFocused: { ...focusRing(m), ...focusTint, transform: [{ scale: 1.06 }] },
    playBtn: {
      width: m.playButton,
      height: m.playButton,
      borderRadius: m.playButton / 2,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: Colors.brand.accent,
    },
    playBtnFocused: { ...focusRing(m), ...focusOnAccent, transform: [{ scale: 1.08 }] },
    toolRow: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, marginTop: m.gap },
    toolButton: {
      flexDirection: "row",
      alignItems: "center",
      gap: 5,
      paddingHorizontal: 10,
      minHeight: Math.max(38, Math.round(m.minTouchTarget * 0.66)),
      borderRadius: RadiusChip,
      backgroundColor: Colors.surface.overlay,
      borderWidth: 1,
      borderColor: Colors.surface.border,
    },
    toolButtonActive: { borderColor: Colors.brand.accent, backgroundColor: "rgba(0,230,168,0.10)" },
    toolButtonFocused: { ...focusRing(m), ...focusTint, transform: [{ scale: 1.05 }] },
    toolButtonFocusedActive: { ...focusRing(m), ...focusTint, transform: [{ scale: 1.05 }] },
    toolLabel: { fontSize: m.caption, color: Colors.text.secondary, fontWeight: "600" },
    toolLabelActive: { color: Colors.brand.accent },
    volumeRow: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, marginTop: m.gapSm },
    volumeChip: {
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: RadiusChip,
      backgroundColor: Colors.surface.overlay,
      borderWidth: 1,
      borderColor: Colors.surface.border,
      minHeight: Math.max(34, Math.round(m.minTouchTarget * 0.56)),
      justifyContent: "center",
    },
    volumeChipActive: { borderColor: Colors.brand.accent, backgroundColor: "rgba(0,230,168,0.12)" },
    volumeChipFocused: { ...focusRing(m), ...focusTint, transform: [{ scale: 1.05 }] },
    volumeChipFocusedActive: { ...focusRing(m), ...focusTint, transform: [{ scale: 1.05 }] },
    volumeText: { fontSize: m.caption, color: Colors.text.secondary },
    volumeTextActive: { color: Colors.brand.accent, fontWeight: "700" },
    errorText: { fontSize: m.caption, color: "#FFB86B", marginTop: m.gapSm },
    lyricsBox: {
      marginTop: m.gap,
      maxHeight: 180,
      borderRadius: m.radiusSm,
      backgroundColor: Colors.surface.raised,
      borderWidth: 1,
      borderColor: Colors.surface.border,
      padding: 10,
    },
    lyricsTitle: { fontSize: m.caption, color: Colors.text.tertiary, marginBottom: 6 },
    lyricsLine: { fontSize: m.caption + 1, color: Colors.text.secondary, lineHeight: 22 },
    lyricsLineActive: { color: Colors.brand.accent, fontWeight: "700" },
  });
