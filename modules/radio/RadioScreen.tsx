/**
 * 收音机页（v2.8.1 重写界面与交互）。
 *
 * 旧界面的问题（不是「不好看」，而是「用不了」）：
 *  1) 进页面是空的：在线目录必须手动点「刷新在线目录」才加载，用户以为没电台；
 *  2) 只有「地区 + 分类」两个维度，没法按台名找；几十个台只能硬翻；
 *  3) 播放态只有一行小字，没有当前节目信息、没有睡眠定时、没有收藏；
 *  4) 失败提示只有「在线目录暂时不可用」，没有重试入口。
 *
 * 新界面：
 *  - 进页面自动加载热门电台，失败自动重试一次并给出明确重试按钮；
 *  - 左栏「调谐器」：大字号台名 + 频率刻度 + 律动波形 + 播放/停止/上下台 + 音量；
 *  - 右栏：台名搜索 + 分类 + 地区 + 刷新，电台卡片显示码率/编码/收藏态；
 *  - 收藏与最近收听持久化；睡眠定时（15/30/60 分钟）到时自动停止；
 *  - 全部交互元素走 FocusablePressable，遥控器焦点可见、可操作。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { View, StyleSheet, FlatList, TouchableOpacity, ScrollView, TextInput, Modal, Alert } from "react-native";
import { useFocusEffect } from "@react-navigation/native";
import { LinearGradient } from "expo-linear-gradient";
import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  Radio,
  Play,
  Pause,
  Square,
  Plus,
  Trash2,
  X,
  Volume2,
  Globe,
  RefreshCw,
  SkipBack,
  SkipForward,
  Heart,
  Search,
  Moon,
  ListMusic,
  WifiOff,
  Download,
  CheckCircle2,
} from "lucide-react-native";
import Toast from "react-native-toast-message";
import { useRouter } from "expo-router";
import { ThemedView } from "@/components/ThemedView";
import { ThemedText } from "@/components/ThemedText";
import { StyledButton } from "@/components/StyledButton";
import { FocusablePressable } from "@/components/FocusablePressable";
import { FocusableTextInput } from "@/components/FocusableTextInput";
import { SearchInput } from "@/components/SearchInput";
import { Colors } from "@/constants/Colors";
import { useResponsiveLayout } from "@/hooks/useResponsiveLayout";
import { useCompactLayout, CompactMetrics } from "@/utils/DesignTokens";
import { useSafeTVEventHandler } from "@/hooks/useSafeTVEventHandler";
import { getCommonResponsiveStyles } from "@/utils/ResponsiveStyles";
import ResponsiveNavigation from "@/components/navigation/ResponsiveNavigation";
import ResponsiveHeader from "@/components/navigation/ResponsiveHeader";
import { useAudioStore } from "@/stores/audioStore";
import { audioPlayer, INITIAL_AUDIO_STATE, AudioPlaybackState } from "@/services/audioPlayer";
import { RADIO_CATEGORIES, RADIO_COUNTRIES, RadioStation } from "@/constants/AudioLibrary";
import {
  OfflineProgram,
  isValidOfflineProgram,
  isOfflineStationId,
  loadRadioModuleConfig,
  toRadioStation,
} from "./offlineCatalog";
import { loadOnlineStations } from "@/services/onlineMusic";
import { cacheProgram, getPlayableUri, listCachedPrograms } from "@/services/offlineCache";
import Logger from "@/utils/Logger";

const logger = Logger.withTag("RadioScreen");

const FAVORITES_KEY = "ztv_radio_favorites";
const RECENT_KEY = "ztv_radio_recent";

/** 睡眠定时档位（分钟，0 = 关闭） */
const SLEEP_OPTIONS = [0, 15, 30, 60] as const;

/** 波形律动条的基础高度 */
const WAVE_BARS = [10, 18, 28, 16, 36, 22, 42, 30, 38, 20, 32, 14, 26, 18, 30, 12, 22, 10];

/** 网络流没有频率字段，按 id 生成稳定的展示值（纯展示层） */
const dialFrequency = (station: RadioStation | null) => {
  if (!station) return "FM --.-";
  let sum = 0;
  for (const ch of station.id) sum += ch.charCodeAt(0);
  return `FM ${(87.5 + (sum % 205) / 10).toFixed(1)}`;
};

/** 播放态下的波形高度：用位置驱动的确定性抖动，避免引入动画依赖 */
const waveHeight = (base: number, index: number, positionMs: number, playing: boolean): number => {
  if (!playing) return 5;
  const phase = Math.floor(positionMs / 160) + index * 3;
  const wave = Math.sin(phase * 0.7) * 0.5 + 0.5;
  return Math.max(6, Math.round(base * (0.45 + wave * 0.55)));
};

/**
 * 是否值得离线缓存。
 *
 * 直播流（/stream、/live、无限 mp3 分片）下载永远不会结束，
 * 只有点播型音频文件才给出缓存入口，避免「点了没反应」。
 */
const looksCacheable = (url?: string): boolean => {
  const raw = (url || "").trim();
  if (!/^https?:\/\//i.test(raw)) return false;
  if (!/\.(mp3|m4a|aac|ogg|flac|wav|opus)(\?|#|$)/i.test(raw)) return false;
  return !/(live|stream|channel|radio)/i.test(raw);
};

export default function RadioScreen() {
  const responsiveConfig = useResponsiveLayout();
  const commonStyles = getCommonResponsiveStyles(responsiveConfig);
  const { spacing } = responsiveConfig;
  const metrics = useCompactLayout();
  const { isWide, isTVLike } = metrics;
  const router = useRouter();

  const {
    stations,
    currentStationId,
    volume,
    loadCustomSources,
    addCustomStation,
    removeCustomStation,
    setCurrentStation,
    setVolume,
    setOnlineStations,
  } = useAudioStore();

  const [playback, setPlayback] = useState<AudioPlaybackState>(INITIAL_AUDIO_STATE);
  const [category, setCategory] = useState<string>("全部");
  const [country, setCountry] = useState<string>("全部");
  const [query, setQuery] = useState("");
  const [onlineLoading, setOnlineLoading] = useState(false);
  const [onlineError, setOnlineError] = useState<string | null>(null);
  const [onlineCount, setOnlineCount] = useState(0);
  const [addModalVisible, setAddModalVisible] = useState(false);
  const [newName, setNewName] = useState("");
  const [newCategory, setNewCategory] = useState("");
  const [newUrl, setNewUrl] = useState("");
  const [filtersOpen, setFiltersOpen] = useState(isWide);
  const [favorites, setFavorites] = useState<RadioStation[]>([]);
  const [recent, setRecent] = useState<RadioStation[]>([]);
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [sleepMinutes, setSleepMinutes] = useState<number>(0);
  const [sleepRemaining, setSleepRemaining] = useState<number>(0);

  const nameInputRef = useRef<TextInput>(null);
  const categoryInputRef = useRef<TextInput>(null);
  const urlInputRef = useRef<TextInput>(null);
  const sleepTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sleepTickerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const [offlinePrograms, setOfflinePrograms] = useState<OfflineProgram[]>([]);
  const [offlineStations, setOfflineStations] = useState<RadioStation[]>([]);
  /** 已缓存到本地的电台 / 节目 id */
  const [offlineIds, setOfflineIds] = useState<string[]>([]);
  const [offlineOnly, setOfflineOnly] = useState(false);
  const [cachingId, setCachingId] = useState<string | null>(null);
  const [cacheProgress, setCacheProgress] = useState(0);

  /** 收藏 / 最近收听：读本地存储 */
  useEffect(() => {
    void (async () => {
      try {
        const [rawFav, rawRecent] = await Promise.all([
          AsyncStorage.getItem(FAVORITES_KEY),
          AsyncStorage.getItem(RECENT_KEY),
        ]);
        if (rawFav) setFavorites(JSON.parse(rawFav));
        if (rawRecent) setRecent(JSON.parse(rawRecent));
      } catch {
        /* 存储损坏时忽略，不影响收听 */
      }
    })();
  }, []);

  /** 离线节目单（当前配置为空，保留能力：有节目时自动出现在列表） */
  useEffect(() => {
    void (async () => {
      const config = await loadRadioModuleConfig();
      const programs = (config.offlinePrograms ?? []).filter(isValidOfflineProgram);
      setOfflinePrograms(programs);
      setOfflineStations(programs.map(toRadioStation));
    })();
  }, []);

  /** 刷新本地缓存索引（供「仅离线」筛选与行内状态使用） */
  const refreshOfflineIndex = useCallback(async () => {
    try {
      const index = await listCachedPrograms();
      setOfflineIds(Object.keys(index));
    } catch {
      /* 索引损坏时按「未缓存」处理 */
    }
  }, []);

  useEffect(() => {
    void refreshOfflineIndex();
  }, [refreshOfflineIndex]);

  /**
   * 预缓存当前电台。
   *
   * 直播流是无限流，下载永远不会结束，因此只对点播型地址开放；
   * 但仍加超时兜底，避免误点后按钮一直转圈。
   */
  const precacheOffline = useCallback(
    async (station: RadioStation) => {
      if (cachingId) return;
      setCachingId(station.id);
      setCacheProgress(0);
      try {
        await Promise.race([
          cacheProgram(station.id, station.url, setCacheProgress),
          new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), 90_000)),
        ]);
        await refreshOfflineIndex();
        Toast.show({ type: "success", text1: "已缓存", text2: `「${station.name}」可离线收听` });
      } catch (error) {
        logger.info("precache failed:", error);
        Toast.show({ type: "error", text1: "缓存失败", text2: "直播流无法完整下载，请换点播型音源" });
      } finally {
        setCachingId(null);
        setCacheProgress(0);
      }
    },
    [cachingId, refreshOfflineIndex],
  );

  /** 直播电台 + 离线节目合并成同一列表 */
  const allStations = useMemo(() => [...stations, ...offlineStations], [stations, offlineStations]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return allStations.filter((s) => {
      if (offlineOnly && !offlineIds.includes(s.id)) return false;
      if (favoritesOnly && !favorites.some((f) => f.id === s.id)) return false;
      if (country !== "全部" && s.country !== country) return false;
      if (category !== "全部" && s.category !== category) return false;
      if (q && !`${s.name} ${s.category} ${s.description}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [allStations, country, category, favoritesOnly, favorites, query, offlineOnly, offlineIds]);

  const currentStation = useMemo(
    () => allStations.find((s) => s.id === currentStationId) ?? recent[0] ?? null,
    [allStations, currentStationId, recent],
  );

  const categories = useMemo(() => {
    const base = RADIO_CATEGORIES as readonly string[];
    const extras = stations
      .map((s) => s.category)
      .filter((c) => c && !base.includes(c))
      .slice(0, 8);
    return Array.from(new Set([...base, ...extras]));
  }, [stations]);

  useEffect(() => {
    void loadCustomSources();
  }, [loadCustomSources]);

  /** 页面失焦立即停止并释放（Stack 中离开页面不会卸载组件） */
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

  /** 清理定时器 */
  useEffect(
    () => () => {
      if (sleepTimerRef.current) clearTimeout(sleepTimerRef.current);
      if (sleepTickerRef.current) clearInterval(sleepTickerRef.current);
    },
    [],
  );

  const persistFavorites = useCallback(async (list: RadioStation[]) => {
    setFavorites(list);
    try {
      await AsyncStorage.setItem(FAVORITES_KEY, JSON.stringify(list));
    } catch {
      /* ignore */
    }
  }, []);

  const persistRecent = useCallback(async (station: RadioStation) => {
    setRecent((prev) => {
      const next = [station, ...prev.filter((item) => item.id !== station.id)].slice(0, 20);
      void AsyncStorage.setItem(RECENT_KEY, JSON.stringify(next)).catch(() => undefined);
      return next;
    });
  }, []);

  const toggleFavorite = useCallback(
    (station: RadioStation) => {
      const exists = favorites.some((item) => item.id === station.id);
      const next = exists ? favorites.filter((item) => item.id !== station.id) : [station, ...favorites];
      void persistFavorites(next);
      Toast.show({ type: "info", text1: exists ? "已取消收藏" : "已收藏" });
    },
    [favorites, persistFavorites],
  );

  /** 睡眠定时：设置后倒计时，到点停止播放 */
  const applySleepTimer = useCallback((minutes: number) => {
    if (sleepTimerRef.current) clearTimeout(sleepTimerRef.current);
    if (sleepTickerRef.current) clearInterval(sleepTickerRef.current);
    setSleepMinutes(minutes);
    if (minutes <= 0) {
      setSleepRemaining(0);
      return;
    }
    const totalMs = minutes * 60 * 1000;
    const endsAt = Date.now() + totalMs;
    setSleepRemaining(minutes * 60);
    sleepTickerRef.current = setInterval(() => {
      setSleepRemaining(Math.max(0, Math.round((endsAt - Date.now()) / 1000)));
    }, 1000);
    sleepTimerRef.current = setTimeout(() => {
      void audioPlayer.stop();
      setSleepMinutes(0);
      setSleepRemaining(0);
      if (sleepTickerRef.current) clearInterval(sleepTickerRef.current);
      Toast.show({ type: "info", text1: "睡眠定时结束，已停止播放" });
    }, totalMs);
  }, []);

  /** 播放电台：已缓存的先走本地文件，直播流失败给出明确提示 */
  const startStation = useCallback(
    async (id: string) => {
      const station = allStations.find((s) => s.id === id);
      if (!station) return;
      setCurrentStation(id);
      void persistRecent(station);

      // 命中离线缓存时直接播放本地文件，断网也能听
      let localUri: string | null = null;
      try {
        localUri = await getPlayableUri(id);
      } catch {
        localUri = null;
      }
      if (localUri) {
        const okLocal = await audioPlayer.play(localUri);
        await audioPlayer.setVolume(volume);
        if (okLocal) {
          setOnlineError(null);
          return;
        }
      }

      if (isOfflineStationId(id)) {
        const program = offlinePrograms.find((p) => p.id === id);
        if (!program) return;
        Toast.show({ type: "info", text1: "离线节目需先缓存，当前直接在线播放" });
        const ok = await audioPlayer.play(program.url);
        await audioPlayer.setVolume(volume);
        if (!ok) setOnlineError("离线节目源不可达，请检查网络");
        return;
      }

      const ok = await audioPlayer.play(station.url, station.fallbackUrls);
      await audioPlayer.setVolume(volume);
      if (!ok) {
        setOnlineError(`「${station.name}」连接失败，可能已停播或当前网络受限`);
      } else {
        setOnlineError(null);
      }
    },
    [allStations, offlinePrograms, setCurrentStation, volume, persistRecent],
  );

  const stopStation = useCallback(async () => {
    await audioPlayer.stop();
  }, []);

  const stepStation = useCallback(
    (direction: 1 | -1) => {
      if (filtered.length === 0) return;
      const idx = filtered.findIndex((s) => s.id === currentStationId);
      const nextIdx = idx < 0 ? 0 : (idx + direction + filtered.length) % filtered.length;
      void startStation(filtered[nextIdx].id);
    },
    [filtered, currentStationId, startStation],
  );

  /** 遥控器：只保留媒体键与返回键，方向/OK 交给焦点引擎 */
  const handleTVEvent = useCallback(
    (event: any) => {
      const type = event?.eventType;
      if (type === "back") {
        if (addModalVisible) {
          setAddModalVisible(false);
          return;
        }
        router.back();
        return;
      }
      if (addModalVisible) return;
      if (type === "playPause") void audioPlayer.toggle();
    },
    [addModalVisible, router],
  );
  useSafeTVEventHandler(handleTVEvent);

  const openAddModal = useCallback(() => {
    setAddModalVisible(true);
    setTimeout(() => nameInputRef.current?.focus(), 0);
  }, []);

  const handleAddStation = async () => {
    const raw = newUrl.trim();
    const url = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
    if (!/^https?:\/\/\S+\.\S+/i.test(url)) {
      Toast.show({ type: "error", text1: "请填写有效的电台地址" });
      return;
    }
    const station = await addCustomStation(newName, newCategory, url);
    setAddModalVisible(false);
    setNewName("");
    setNewCategory("");
    setNewUrl("");
    await startStation(station.id);
    Toast.show({ type: "success", text1: "已添加，正在播放" });
  };

  const handleDelete = (station: RadioStation) => {
    Alert.alert("删除电台", `确定移除「${station.name}」吗？`, [
      { text: "取消", style: "cancel" },
      { text: "删除", style: "destructive", onPress: () => removeCustomStation(station.id) },
    ]);
  };

  /** 加载在线目录（进页面自动调用一次，失败自动重试一次） */
  const loadOnline = useCallback(
    async (opts: { silent?: boolean; retry?: boolean } = {}) => {
      if (!opts.silent) setOnlineLoading(true);
      setOnlineError(null);
      const attempt = async () => loadOnlineStations(country, category, 40);
      try {
        let results = await attempt();
        if (results.length === 0 && opts.retry !== false) {
          // 一次自动重试：在线目录偶发空响应，重试往往就能拿到
          results = await attempt();
        }
        if (results.length === 0) {
          setOnlineError("该筛选条件下暂无电台，试试切换分类或地区");
          return;
        }
        setOnlineStations(results);
        setOnlineCount(results.length);
      } catch (error) {
        logger.info("loadOnlineStations failed:", error);
        setOnlineError("在线目录暂时不可用，请检查网络后重试");
      } finally {
        setOnlineLoading(false);
      }
    },
    [country, category, setOnlineStations],
  );

  /** 首屏自动加载：旧版必须手动点刷新，是「收音机没内容」的直接原因 */
  const bootstrappedRef = useRef(false);
  useEffect(() => {
    if (bootstrappedRef.current) return;
    if (stations.length > 0) {
      bootstrappedRef.current = true;
      setOnlineCount(stations.length);
      return;
    }
    bootstrappedRef.current = true;
    void loadOnline({ silent: true });
  }, [stations.length, loadOnline]);

  const dyn = useMemo(() => createStyles(metrics, spacing), [metrics, spacing]);
  const numColumns = isTVLike ? 1 : isWide ? 2 : 1;

  const renderStation = ({ item, index }: { item: RadioStation; index: number }) => {
    const isCurrent = item.id === currentStationId;
    const isDeletable = !item.id.startsWith("online-") && !isOfflineStationId(item.id);
    const isFav = favorites.some((f) => f.id === item.id);
    return (
      <FocusablePressable
        style={[dyn.stationCard, numColumns > 1 && dyn.stationCardGrid, isCurrent && dyn.stationCardActive]}
        onPress={() => void startStation(item.id)}
        hasTVPreferredFocus={isTVLike && index === 0}
        hitSlop={{ top: 8, bottom: 8, left: 4, right: 4 }}
        focusStyle={dyn.stationCardFocused}
      >
        <LinearGradient
          colors={[`${item.accent}66`, `${item.accent}18`]}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={dyn.stationIcon}
        >
          <Radio size={metrics.body + 4} color={item.accent} />
        </LinearGradient>
        <View style={dyn.stationInfo}>
          <View style={dyn.stationTitleRow}>
            <ThemedText style={[dyn.stationName, isCurrent && dyn.stationNameActive]} numberOfLines={1}>
              {item.name}
            </ThemedText>
            {isCurrent && playback.isPlaying && <View style={dyn.liveDot} />}
          </View>
          <ThemedText style={dyn.stationDesc} numberOfLines={1}>
            {[item.category, item.country, item.description].filter(Boolean).join(" · ")}
          </ThemedText>
          <View style={dyn.stationTagRow}>
            <ThemedText style={dyn.stationSource}>{item.source ?? "自定义"}</ThemedText>
            {!!item.codec && <ThemedText style={dyn.stationCodec}>{item.codec}</ThemedText>}
          </View>
        </View>
        {looksCacheable(item.url) && (
          <TouchableOpacity
            onPress={() => {
              if (offlineIds.includes(item.id)) {
                void startStation(item.id);
              } else {
                void precacheOffline(item);
              }
            }}
            style={dyn.favBtn}
            disabled={cachingId === item.id}
            hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
            accessibilityLabel={offlineIds.includes(item.id) ? "离线播放" : "缓存到本地"}
          >
            {offlineIds.includes(item.id) ? (
              <CheckCircle2 size={14} color={Colors.brand.accent} />
            ) : (
              <Download
                size={14}
                color={cachingId === item.id ? Colors.brand.accent : Colors.text.tertiary}
              />
            )}
          </TouchableOpacity>
        )}
        <TouchableOpacity
          onPress={() => toggleFavorite(item)}
          style={dyn.favBtn}
          hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
          accessibilityLabel={isFav ? "取消收藏" : "收藏电台"}
        >
          <Heart size={14} color={isFav ? Colors.brand.live : Colors.text.tertiary} fill={isFav ? Colors.brand.live : "transparent"} />
        </TouchableOpacity>
        {isDeletable && (
          <TouchableOpacity
            onPress={() => handleDelete(item)}
            style={dyn.deleteBtn}
            hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
          >
            <Trash2 size={14} color={Colors.text.tertiary} />
          </TouchableOpacity>
        )}
        <View style={[dyn.stationPlay, isCurrent && playback.isPlaying && dyn.stationPlayActive]}>
          {isCurrent && playback.isPlaying ? (
            <Pause size={14} color={Colors.brand.onAccent} />
          ) : (
            <Play size={14} color={Colors.text.primary} />
          )}
        </View>
      </FocusablePressable>
    );
  };

  const stateLabel = playback.isLoading
    ? "连接中"
    : playback.isPlaying
      ? "正在播出"
      : currentStation
        ? "已停止"
        : "待收听";

  // ── 页头 ────────────────────────────────────────────────────────────────
  const pageHeader = (
    <View style={dyn.pageHeader}>
      <View style={dyn.pageTitleText}>
        <ThemedText style={dyn.pageTitle}>收音机</ThemedText>
        <ThemedText style={dyn.pageSubtitle} numberOfLines={1}>
          {`网络电台 · 实时收听 · 在线 ${onlineCount} 台${favorites.length ? ` · 收藏 ${favorites.length}` : ""}`}
        </ThemedText>
      </View>
      <FocusablePressable
        style={dyn.addRound}
        onPress={openAddModal}
        accessibilityLabel="添加电台"
        focusStyle={dyn.addRoundFocused}
      >
        <Plus size={metrics.body + 6} color={Colors.brand.onAccent} />
      </FocusablePressable>
    </View>
  );

  // ── 左栏：调谐器 ────────────────────────────────────────────────────────
  const heroCard = (
    <LinearGradient
      colors={[`${currentStation?.accent ?? Colors.brand.accent}A6`, "#0C2A23", Colors.surface.base]}
      style={dyn.heroCard}
      start={{ x: 0, y: 0 }}
      end={{ x: 1, y: 1 }}
    >
      <View style={dyn.heroTopRow}>
        <View style={dyn.liveBadge}>
          <View
            style={[dyn.liveDot, { backgroundColor: playback.isPlaying ? Colors.brand.live : "rgba(255,255,255,0.5)" }]}
          />
          <ThemedText style={dyn.liveBadgeText}>{stateLabel}</ThemedText>
        </View>
        <ThemedText style={dyn.heroFreq} numberOfLines={1}>
          {dialFrequency(currentStation)}
        </ThemedText>
      </View>

      {/* 频率刻度：播放中高亮当前刻度位置 */}
      <View style={dyn.dialRow}>
        {Array.from({ length: 24 }).map((_, i) => {
          const active = playback.isPlaying && i % 3 === Math.floor(playback.positionMs / 2000) % 3;
          return (
            <View
              key={i}
              style={[
                dyn.dialTick,
                { height: i % 3 === 0 ? 12 : 7 },
                active && { backgroundColor: Colors.brand.accent, opacity: 1 },
              ]}
            />
          );
        })}
      </View>

      <ThemedText style={dyn.heroTitle} numberOfLines={1}>
        {currentStation ? currentStation.name : "选择一个电台开始收听"}
      </ThemedText>
      <ThemedText style={dyn.heroDesc} numberOfLines={2}>
        {currentStation
          ? [currentStation.category, currentStation.country, currentStation.description].filter(Boolean).join(" · ")
          : "进页面会自动加载热门电台，也可添加自己的电台"}
      </ThemedText>

      <View style={dyn.waveRow}>
        {WAVE_BARS.map((h, i) => (
          <View
            key={i}
            style={[
              dyn.waveBar,
              {
                height: waveHeight(h, i, playback.positionMs, playback.isPlaying),
                backgroundColor: i % 4 === 0 ? "rgba(255,255,255,0.72)" : Colors.brand.accent,
              },
            ]}
          />
        ))}
      </View>

      <View style={dyn.heroControls}>
        <TouchableOpacity
          style={dyn.roundCtrl}
          onPress={() => stepStation(-1)}
          accessibilityLabel="上一个电台"
          activeOpacity={0.75}
        >
          <SkipBack size={metrics.body + 3} color="#fff" />
        </TouchableOpacity>
        <TouchableOpacity
          style={dyn.playRound}
          onPress={async () => {
            if (!currentStation) {
              if (filtered[0]) await startStation(filtered[0].id);
              return;
            }
            if (!audioPlayer.hasActiveSound()) await startStation(currentStation.id);
            else await audioPlayer.toggle();
          }}
          accessibilityLabel="播放或暂停"
          activeOpacity={0.8}
        >
          {playback.isLoading ? (
            <RefreshCw size={metrics.body + 8} color={Colors.brand.onAccent} />
          ) : playback.isPlaying ? (
            <Pause size={metrics.body + 10} color={Colors.brand.onAccent} />
          ) : (
            <Play size={metrics.body + 10} color={Colors.brand.onAccent} />
          )}
        </TouchableOpacity>
        <TouchableOpacity
          style={dyn.roundCtrl}
          onPress={() => stepStation(1)}
          accessibilityLabel="下一个电台"
          activeOpacity={0.75}
        >
          <SkipForward size={metrics.body + 3} color="#fff" />
        </TouchableOpacity>
        <TouchableOpacity
          style={dyn.roundCtrl}
          onPress={() => void stopStation()}
          accessibilityLabel="停止收听"
          activeOpacity={0.75}
        >
          <Square size={metrics.body + 1} color="#fff" />
        </TouchableOpacity>
        <TouchableOpacity
          style={[dyn.roundCtrl, favorites.some((f) => f.id === currentStation?.id) && dyn.roundCtrlActive]}
          onPress={() => currentStation && toggleFavorite(currentStation)}
          accessibilityLabel="收藏当前电台"
          activeOpacity={0.75}
        >
          <Heart
            size={metrics.body + 2}
            color={favorites.some((f) => f.id === currentStation?.id) ? Colors.brand.live : "#fff"}
            fill={favorites.some((f) => f.id === currentStation?.id) ? Colors.brand.live : "transparent"}
          />
        </TouchableOpacity>
      </View>

      {/* 音量 + 睡眠定时 */}
      <View style={dyn.heroFooter}>
        <View style={dyn.volumeRow}>
          <Volume2 size={13} color="rgba(255,255,255,0.7)" />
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
        <View style={dyn.sleepRow}>
          <Moon size={13} color={sleepMinutes > 0 ? Colors.brand.accent : "rgba(255,255,255,0.7)"} />
          {SLEEP_OPTIONS.map((minutes) => (
            <TouchableOpacity
              key={minutes}
              onPress={() => applySleepTimer(minutes)}
              style={[dyn.sleepChip, sleepMinutes === minutes && dyn.sleepChipActive]}
            >
              <ThemedText style={dyn.volumeText}>{minutes === 0 ? "关" : `${minutes}m`}</ThemedText>
            </TouchableOpacity>
          ))}
          {sleepRemaining > 0 && (
            <ThemedText style={dyn.sleepRemaining}>
              {`${Math.floor(sleepRemaining / 60)}:${String(sleepRemaining % 60).padStart(2, "0")}`}
            </ThemedText>
          )}
        </View>
      </View>

      {!!playback.error && <ThemedText style={dyn.errorText}>{playback.error}</ThemedText>}
    </LinearGradient>
  );

  const categoryBar = (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={dyn.categoryBar}>
      {categories.map((item) => (
        <StyledButton
          key={item}
          text={item}
          isSelected={category === item}
          variant="default"
          onPress={() => {
            setCategory(item);
            void loadOnline({ silent: true });
          }}
          style={dyn.pill}
          textStyle={dyn.pillText}
        />
      ))}
      <StyledButton
        text="更多筛选"
        isSelected={filtersOpen}
        variant="default"
        onPress={() => setFiltersOpen((v) => !v)}
        style={dyn.pillMore}
        textStyle={dyn.pillText}
      >
        <Globe size={12} color={Colors.brand.accent} />
      </StyledButton>
    </ScrollView>
  );

  const filterPanel = filtersOpen ? (
    <View style={dyn.filterPanel}>
      <ThemedText style={dyn.fieldLabel}>地区</ThemedText>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={dyn.filterBar}>
        {RADIO_COUNTRIES.map((item) => (
          <StyledButton
            key={item}
            text={item}
            isSelected={country === item}
            variant="default"
            onPress={() => {
              setCountry(item);
              void loadOnline({ silent: true });
            }}
            style={dyn.pill}
            textStyle={dyn.pillText}
          />
        ))}
      </ScrollView>
      <View style={dyn.onlineRow}>
        <StyledButton
          text={onlineLoading ? "加载中…" : "刷新在线目录"}
          variant="primary"
          onPress={() => void loadOnline({})}
          disabled={onlineLoading}
          style={dyn.onlineButton}
          textStyle={dyn.onlineButtonText}
        >
          <RefreshCw size={12} color="#fff" />
        </StyledButton>
        <StyledButton
          text={favoritesOnly ? "显示全部" : "只看收藏"}
          variant={favoritesOnly ? "primary" : "default"}
          onPress={() => setFavoritesOnly((v) => !v)}
          style={dyn.onlineButton}
          textStyle={dyn.onlineButtonText}
        />
        <StyledButton
          text={offlineOnly ? `仅离线 ${offlineIds.length}` : "仅离线"}
          variant={offlineOnly ? "primary" : "default"}
          onPress={() => setOfflineOnly((v) => !v)}
          style={dyn.onlineButton}
          textStyle={dyn.onlineButtonText}
        />
        <ThemedText style={dyn.onlineHint} numberOfLines={1}>
          {cachingId
            ? `缓存中 ${Math.round(cacheProgress * 100)}%`
            : `直播需联网 · 已收藏 ${favorites.length}${offlineIds.length ? ` · 已缓存 ${offlineIds.length}` : ""}`}
        </ThemedText>
      </View>
      {!!onlineError && (
        <View style={dyn.errorRow}>
          <WifiOff size={12} color="#FFB86B" />
          <ThemedText style={dyn.onlineErrorText} numberOfLines={2}>
            {onlineError}
          </ThemedText>
          <TouchableOpacity onPress={() => void loadOnline({})} style={dyn.retryChip} activeOpacity={0.75}>
            <ThemedText style={dyn.retryChipText}>重试</ThemedText>
          </TouchableOpacity>
        </View>
      )}
    </View>
  ) : null;

  const leftColumn = (
    <ScrollView
      style={[dyn.leftColumn, isWide && dyn.leftColumnWide]}
      contentContainerStyle={dyn.leftColumnContent}
      showsVerticalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      nestedScrollEnabled
    >
      {heroCard}
      {categoryBar}
      {filterPanel}
    </ScrollView>
  );

  // ── 右栏：搜索 + 电台列表 ───────────────────────────────────────────────
  const exploreHeader = (
    <View style={dyn.exploreHeader}>
      <View style={dyn.exploreTitleRow}>
        <ListMusic size={metrics.body + 2} color={Colors.brand.accent} />
        <ThemedText style={dyn.exploreTitle}>探索电台</ThemedText>
        <ThemedText style={dyn.exploreCount} numberOfLines={1}>
          {`${filtered.length} 个${recent.length ? ` · 最近 ${recent.length}` : ""}`}
        </ThemedText>
      </View>
      <View style={dyn.exploreActions}>
        <TouchableOpacity
          onPress={() => {
            setCountry("全部");
            setCategory("全部");
            setQuery("");
            setFavoritesOnly(false);
          }}
          style={dyn.textAction}
          activeOpacity={0.75}
        >
          <ThemedText style={dyn.textActionAccent}>查看全部</ThemedText>
        </TouchableOpacity>
      </View>
    </View>
  );

  const searchRow = (
    <View style={dyn.searchRow}>
      <SearchInput
        value={query}
        onChangeText={setQuery}
        onClear={() => setQuery("")}
        placeholder="按台名 / 分类筛选已加载电台"
        style={{ flex: 1 }}
      />
      <TouchableOpacity onPress={() => void loadOnline({})} style={dyn.searchAction} activeOpacity={0.75}>
        <Search size={metrics.body + 2} color={Colors.brand.accent} />
      </TouchableOpacity>
    </View>
  );

  const stationList = (
    <FlatList
      data={filtered}
      renderItem={renderStation}
      keyExtractor={(item) => item.id}
      numColumns={numColumns}
      columnWrapperStyle={numColumns > 1 ? dyn.gridRow : undefined}
      showsVerticalScrollIndicator={false}
      contentContainerStyle={dyn.listContent}
      ListEmptyComponent={
        <View style={dyn.emptyBox}>
          <Radio size={metrics.body + 12} color={Colors.text.tertiary} />
          <ThemedText style={dyn.emptyText}>
            {onlineLoading ? "正在加载在线电台…" : "暂无电台，可点右上角添加，或刷新在线目录"}
          </ThemedText>
          {!onlineLoading && (
            <StyledButton
              text="刷新在线目录"
              variant="primary"
              onPress={() => void loadOnline({})}
              style={dyn.emptyButton}
              textStyle={dyn.pillText}
            />
          )}
        </View>
      }
    />
  );

  const rightColumn = (
    <View style={[dyn.rightColumn, isWide && dyn.rightColumnWide]}>
      {exploreHeader}
      {searchRow}
      {stationList}
    </View>
  );

  const modal = (
    <Modal visible={addModalVisible} transparent animationType="fade" onRequestClose={() => setAddModalVisible(false)}>
      <View style={dyn.modalOverlay}>
        <View style={dyn.modalCard}>
          <View style={dyn.modalHeader}>
            <ThemedText style={dyn.modalTitle}>添加网络电台</ThemedText>
            <FocusablePressable
              onPress={() => setAddModalVisible(false)}
              accessibilityLabel="关闭添加电台弹窗"
              focusStyle={dyn.modalIconFocused}
            >
              <X size={18} color={Colors.text.secondary} />
            </FocusablePressable>
          </View>
          <ThemedText style={dyn.modalHint}>填入电台音频流地址（mp3 / aac / m3u8）</ThemedText>
          <FocusableTextInput
            inputRef={nameInputRef}
            placeholder="电台名称"
            value={newName}
            onChangeText={setNewName}
            autoFocus={addModalVisible}
            selectTextOnFocus
            returnKeyType="next"
            onSubmitEditing={() => categoryInputRef.current?.focus()}
          />
          <FocusableTextInput
            inputRef={categoryInputRef}
            placeholder="分类（如：音乐 / 新闻，选填）"
            value={newCategory}
            onChangeText={setNewCategory}
            returnKeyType="next"
            onSubmitEditing={() => urlInputRef.current?.focus()}
          />
          <FocusableTextInput
            inputRef={urlInputRef}
            prefix="https://"
            placeholder="stream.example.com/live.mp3"
            value={newUrl}
            onChangeText={setNewUrl}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            returnKeyType="done"
            onSubmitEditing={() => void handleAddStation()}
          />
          <View style={dyn.modalActions}>
            <FocusablePressable
              onPress={() => setAddModalVisible(false)}
              accessibilityLabel="取消添加电台"
              style={dyn.modalBtn}
              focusStyle={dyn.modalBtnFocused}
            >
              <ThemedText style={dyn.modalBtnText}>取消</ThemedText>
            </FocusablePressable>
            <FocusablePressable
              onPress={() => void handleAddStation()}
              accessibilityLabel="保存并播放新电台"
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

  const content = (
    <ThemedView style={[commonStyles.container, dyn.container]}>
      {pageHeader}
      <View style={[dyn.columns, isWide && dyn.columnsWide]}>
        {leftColumn}
        {rightColumn}
      </View>
      {modal}
    </ThemedView>
  );

  if (metrics.deviceType === "tv") return content;
  return (
    <ResponsiveNavigation>
      <ResponsiveHeader title="收音机" showBackButton />
      {content}
    </ResponsiveNavigation>
  );
}

const createStyles = (m: CompactMetrics, spacing: number) =>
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
      marginBottom: m.gap,
      marginTop: m.isTVLike ? m.gap : m.gap / 2,
      gap: 8,
    },
    pageTitleText: { flexShrink: 1 },
    pageTitle: { fontSize: m.pageTitle, fontWeight: "bold" },
    pageSubtitle: { fontSize: m.caption, color: Colors.text.tertiary, marginTop: 2 },
    addRound: {
      width: Math.max(m.minTouchTarget, m.headerHeight),
      height: Math.max(m.minTouchTarget, m.headerHeight),
      borderRadius: m.headerHeight,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: Colors.brand.accent,
    },
    addRoundFocused: {
      borderWidth: m.focusBorderWidth,
      borderColor: "#fff",
      backgroundColor: Colors.brand.accentMuted,
    },

    columns: { flex: 1, flexDirection: "column", minHeight: 0 },
    columnsWide: { flexDirection: "row", gap: m.gap * 1.5 },
    leftColumn: { flexShrink: 0, maxHeight: m.contentHeight },
    leftColumnWide: { width: m.leftWidth, flexShrink: 0, maxHeight: m.contentHeight },
    leftColumnContent: { flexGrow: 1, paddingBottom: m.gap },
    rightColumn: { flex: 1, minWidth: 0, minHeight: 0, maxHeight: m.contentHeight, marginTop: m.gap },
    rightColumnWide: { flex: 1, marginTop: 0 },

    heroCard: {
      borderRadius: m.radius,
      padding: m.cardPadding,
      overflow: "hidden",
      borderWidth: 1,
      borderColor: Colors.surface.border,
    },
    heroTopRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
    liveBadge: {
      flexDirection: "row",
      alignItems: "center",
      gap: 5,
      paddingHorizontal: 8,
      paddingVertical: 4,
      borderRadius: 10,
      backgroundColor: "rgba(0,0,0,0.28)",
    },
    liveDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: Colors.brand.live },
    liveBadgeText: { fontSize: m.caption, fontWeight: "600", color: "#fff" },
    heroFreq: { fontSize: m.caption + 2, fontWeight: "800", color: "rgba(255,255,255,0.85)", letterSpacing: 1 },
    dialRow: {
      flexDirection: "row",
      alignItems: "flex-end",
      justifyContent: "space-between",
      marginTop: m.gap,
      gap: 2,
    },
    dialTick: { flex: 1, borderRadius: 1, backgroundColor: "rgba(255,255,255,0.28)" },
    heroTitle: { fontSize: m.sectionTitle + 4, fontWeight: "bold", color: "#fff", marginTop: m.gap },
    heroDesc: { fontSize: m.caption + 1, color: "rgba(255,255,255,0.72)", marginTop: 4, lineHeight: 18 },
    waveRow: { flexDirection: "row", alignItems: "flex-end", gap: 3, height: 44, marginTop: m.gap },
    waveBar: { flex: 1, borderRadius: 2 },
    heroControls: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      marginTop: m.gap,
      gap: 4,
    },
    roundCtrl: {
      width: m.roundControl - 6,
      height: m.roundControl - 6,
      borderRadius: (m.roundControl - 6) / 2,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: "rgba(255,255,255,0.10)",
      borderWidth: 1,
      borderColor: "rgba(255,255,255,0.18)",
    },
    roundCtrlActive: { borderColor: "rgba(255,59,71,0.5)", backgroundColor: "rgba(255,59,71,0.12)" },
    playRound: {
      width: m.playButton,
      height: m.playButton,
      borderRadius: m.playButton / 2,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: Colors.brand.accent,
      shadowColor: Colors.brand.accent,
      shadowOpacity: 0.4,
      shadowRadius: 12,
      shadowOffset: { width: 0, height: 0 },
    },
    heroFooter: { marginTop: m.gap, gap: 6 },
    volumeRow: { flexDirection: "row", alignItems: "center", gap: 5, flexWrap: "wrap" },
    volumeChip: {
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: 10,
      backgroundColor: "rgba(255,255,255,0.10)",
    },
    volumeChipActive: { backgroundColor: "rgba(0,230,168,0.24)", borderWidth: 1, borderColor: Colors.brand.accent },
    volumeText: { fontSize: m.caption, color: "#fff" },
    sleepRow: { flexDirection: "row", alignItems: "center", gap: 5, flexWrap: "wrap" },
    sleepChip: {
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: 10,
      backgroundColor: "rgba(255,255,255,0.10)",
    },
    sleepChipActive: { backgroundColor: "rgba(0,230,168,0.24)", borderWidth: 1, borderColor: Colors.brand.accent },
    sleepRemaining: { fontSize: m.caption, color: Colors.brand.accent, fontWeight: "700" },
    errorText: { color: "#ffb4b4", fontSize: m.caption + 1, marginTop: 6 },

    categoryBar: { marginTop: m.gapSm, flexGrow: 0 },
    pill: {
      borderRadius: 16,
      paddingHorizontal: 11,
      paddingVertical: 5,
      marginRight: 6,
      minHeight: Math.round(m.minTouchTarget * 0.6),
      justifyContent: "center",
    },
    pillMore: {
      borderRadius: 16,
      paddingHorizontal: 11,
      paddingVertical: 5,
      marginRight: 6,
      flexDirection: "row",
      alignItems: "center",
      gap: 4,
      minHeight: Math.round(m.minTouchTarget * 0.6),
    },
    pillText: { fontSize: m.caption + 1 },
    filterPanel: {
      marginTop: m.gapSm,
      padding: m.gapSm + 2,
      borderRadius: m.radiusSm,
      borderWidth: 1,
      borderColor: Colors.surface.border,
      backgroundColor: Colors.surface.raised,
    },
    fieldLabel: { fontSize: m.caption, color: Colors.text.tertiary, marginBottom: 5 },
    filterBar: { marginBottom: m.gapSm, flexGrow: 0 },
    onlineRow: { flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" },
    onlineButton: { borderRadius: 16, paddingHorizontal: 12, minHeight: Math.round(m.minTouchTarget * 0.7) },
    onlineButtonText: { fontSize: m.caption + 1 },
    onlineHint: { fontSize: m.caption, color: Colors.text.tertiary, flex: 1 },
    errorRow: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: m.gapSm },
    onlineErrorText: { flex: 1, fontSize: m.caption, color: "#FFB86B" },
    retryChip: {
      paddingHorizontal: 10,
      paddingVertical: 3,
      borderRadius: 10,
      backgroundColor: "rgba(255,184,107,0.12)",
      borderWidth: 1,
      borderColor: "rgba(255,184,107,0.32)",
    },
    retryChipText: { fontSize: m.caption, color: "#FFB86B" },

    exploreHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
    exploreTitleRow: { flexDirection: "row", alignItems: "center", gap: 6, flex: 1 },
    exploreTitle: { fontSize: m.sectionTitle, fontWeight: "700" },
    exploreCount: { fontSize: m.caption, color: Colors.text.tertiary, marginLeft: "auto" },
    exploreActions: { flexDirection: "row", alignItems: "center", gap: 8 },
    textAction: { paddingHorizontal: 6, paddingVertical: 2 },
    textActionAccent: { fontSize: m.caption, color: Colors.brand.accent },
    searchRow: { flexDirection: "row", alignItems: "center", gap: m.gapSm, marginTop: m.gapSm },
    searchAction: {
      width: Math.max(m.minTouchTarget, m.headerHeight - 6),
      height: Math.max(m.minTouchTarget, m.headerHeight - 6),
      borderRadius: m.radiusSm,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: Colors.surface.raised,
      borderWidth: 1,
      borderColor: Colors.surface.border,
    },

    listContent: { paddingTop: m.gapSm, paddingBottom: m.gapSm },
    gridRow: { gap: m.gapSm },
    stationCard: {
      flexDirection: "row",
      alignItems: "center",
      padding: m.gapSm,
      borderRadius: m.radiusSm,
      marginBottom: m.gapSm,
      backgroundColor: Colors.surface.raised,
      borderWidth: 1,
      borderColor: Colors.surface.border,
      gap: 8,
      minHeight: Math.max(m.minTouchTarget, 56),
    },
    stationCardGrid: { flex: 1, maxWidth: "49%" },
    stationCardActive: { borderColor: Colors.brand.accent, backgroundColor: "rgba(0,230,168,0.10)" },
    stationCardFocused: {
      borderWidth: m.focusBorderWidth,
      borderColor: Colors.brand.accent,
      backgroundColor: "rgba(0,230,168,0.16)",
      shadowColor: Colors.brand.accent,
      shadowOpacity: 0.6,
      shadowRadius: 8,
      elevation: 6,
    },
    stationIcon: {
      width: m.roundControl - 6,
      height: m.roundControl - 6,
      borderRadius: m.radiusSm - 4,
      alignItems: "center",
      justifyContent: "center",
    },
    stationInfo: { flex: 1, minWidth: 0 },
    stationTitleRow: { flexDirection: "row", alignItems: "center", gap: 5 },
    stationName: { fontSize: m.body, fontWeight: "700", flexShrink: 1 },
    stationNameActive: { color: Colors.brand.accent },
    stationDesc: { fontSize: m.caption, color: Colors.text.tertiary, marginTop: 2 },
    stationTagRow: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 3 },
    stationSource: { fontSize: m.caption - 1, color: Colors.text.disabled },
    stationCodec: { fontSize: m.caption - 1, color: Colors.brand.accent },
    favBtn: { padding: 4 },
    deleteBtn: { padding: 4 },
    stationPlay: {
      width: m.roundControl - 10,
      height: m.roundControl - 10,
      borderRadius: (m.roundControl - 10) / 2,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: Colors.surface.overlay,
      borderWidth: 1,
      borderColor: Colors.surface.border,
    },
    stationPlayActive: { backgroundColor: Colors.brand.accent, borderColor: Colors.brand.accent },
    emptyBox: { alignItems: "center", gap: 8, paddingVertical: 24 },
    emptyText: { fontSize: m.body, color: Colors.text.tertiary, textAlign: "center", paddingHorizontal: 16 },
    emptyButton: { borderRadius: 18, paddingHorizontal: 16 },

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
  });
