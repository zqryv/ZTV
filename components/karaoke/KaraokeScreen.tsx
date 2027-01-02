/**
 * K歌 KTV 点歌主界面（原「ok台」入口更名而来，以 KTV 歌曲为主要内容）。
 *
 * - 搜索：酷我主/备双搜索 + 远程/缓存 KTV 曲库 + 自定义兼容 API；热词胶囊一键点歌（电视免打字）。
 * - 播放：点击歌曲行按当前选定模式（伴奏K歌 / 原唱MV）播放；行内另有「伴奏」「MV」直达按钮。
 * - 源自动维护：挂载立即检测 + 每 5 分钟周期检测 + 回前台检测 + 手动「源检测/维护」按钮；
 *   曲库多镜像热更新、首选镜像自动替换、失效节点自动冷却并在到期后自愈。
 */
import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  AppState,
  FlatList,
  Image,
  Keyboard,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  HWEvent,
} from "react-native";
import { useRouter } from "expo-router";
import { Mic2, RefreshCw, Settings, X } from "lucide-react-native";
import { useSafeTVEventHandler } from "@/hooks/useSafeTVEventHandler";
import { SearchInput } from "@/components/SearchInput";
import { ScreenHeader } from "@/components/ui/ScreenHeader";
import { Colors } from "@/constants/Colors";
import { APP_DISPLAY_VERSION } from "@/constants/UpdateConfig";
import { useResponsiveLayout } from "@/hooks/useResponsiveLayout";
import {
  KARAOKE_CATEGORIES,
  KARAOKE_HOT_KEYWORDS,
  KARAOKE_UPSTREAM,
  KaraokeMode,
  KaraokeSourceStatus,
  KaraokeTrack,
  buildBuiltinKaraokeTracks,
} from "@/constants/KaraokeConfig";
import {
  checkKaraokeSourceHealth,
  ensureKaraokeStateLoaded,
  formatKaraokeDuration,
  getKaraokeSourceConfig,
  getKaraokeSourceStatus,
  refreshKaraokeCatalog,
  saveKaraokeSourceConfig,
  searchCatalogTracks,
  searchKaraokeTracks,
} from "@/services/karaoke";
import KaraokePlayer from "./KaraokePlayer";

/** 在线搜索最长等待时间：超时后立即以已渲染的本地匹配结果为准，不让列表一直空白 */
const ONLINE_SEARCH_TIMEOUT_MS = 6000;

/** 合并预存曲库（catalog.json 热更新）与内置种子，去重并按当前模式排序 */
export function buildKaraokeDefaultTracks(
  catalog: KaraokeTrack[],
  mode: KaraokeMode,
): KaraokeTrack[] {
  const seeds = buildBuiltinKaraokeTracks(mode === "accompaniment");
  const seen = new Set<string>();
  const merged: KaraokeTrack[] = [];
  const add = (track: KaraokeTrack) => {
    const key = `${track.rid || track.directUrl || track.id}-${track.isAccompaniment ? "acc" : "orig"}`;
    if (seen.has(key)) return;
    seen.add(key);
    merged.push(track);
  };
  for (const track of catalog) add(track);
  for (const track of seeds) add(track);
  const rank = (track: KaraokeTrack) =>
    mode === "accompaniment"
      ? track.isAccompaniment
        ? 0
        : 1
      : !track.isAccompaniment && track.hasMv
        ? 0
        : 1;
  return merged.sort((a, b) => rank(a) - rank(b));
}

interface SongRowProps {
  item: KaraokeTrack;
  preferredMode: KaraokeMode;
  selected?: boolean;
  isTV?: boolean;
  /** 列表序号：卡片左上角展示，便于快速定位与口述点歌 */
  index?: number;
  /** 海报网格（多列）或横向卡片（单列） */
  layout?: "poster" | "row";
  cardWidth?: number;
  onPlay: (track: KaraokeTrack, mode: KaraokeMode) => void;
  onFocusItem?: (track: KaraokeTrack) => void;
}

/** 无封面曲目的占位海报底色：按 id 稳定散列，保证同一首歌每次颜色一致 */
const POSTER_TINTS = ["#12352B", "#1B2A4A", "#3A1F3D", "#3B2A16", "#16303A", "#2B1B3A"];

export function posterTintOf(id: string): string {
  let hash = 0;
  const key = String(id || "karaoke");
  for (let i = 0; i < key.length; i += 1) {
    hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  }
  return POSTER_TINTS[hash % POSTER_TINTS.length];
}

/** 生成歌曲完整详情，用于无障碍朗读与电视端聚焦详情条，避免用户盲选 */
export function describeKaraokeTrack(item: KaraokeTrack): string {
  return [
    `歌名：${item.title}`,
    `歌手：${item.artist}`,
    item.album ? `专辑：${item.album}` : "",
    `时长：${formatKaraokeDuration(item.durationSec)}`,
    `来源：${item.sourceLabel}`,
    item.isAccompaniment ? "伴奏" : "原唱",
    item.hasMv ? "支持原唱MV" : "无原唱MV",
  ]
    .filter(Boolean)
    .join(" · ");
}

function TrackPoster({
  item,
  compact,
  focused,
}: {
  item: KaraokeTrack;
  compact?: boolean;
  focused?: boolean;
}) {
  const hasCover = typeof item.cover === "string" && /^https?:\/\//i.test(item.cover);
  const initial = String(item.title || "K").trim().charAt(0).toUpperCase() || "K";
  return (
    <View
      style={[
        styles.poster,
        compact && styles.posterCompact,
        { backgroundColor: posterTintOf(item.id) },
        focused && styles.posterFocused,
      ]}
    >
      {hasCover ? (
        <Image
          source={{ uri: item.cover }}
          style={styles.posterImage}
          resizeMode="cover"
          accessibilityLabel={`${item.title} 封面`}
        />
      ) : (
        <View style={styles.posterFallback}>
          <Mic2 size={compact ? 16 : 24} color={Colors.brand.accent} />
          <Text
            style={[styles.posterInitial, compact && styles.posterInitialCompact]}
            numberOfLines={1}
          >
            {initial}
          </Text>
        </View>
      )}
    </View>
  );
}

function SongRow({
  item,
  preferredMode,
  selected,
  isTV,
  index,
  layout = "row",
  cardWidth,
  onPlay,
  onFocusItem,
}: SongRowProps) {
  const isPoster = layout === "poster";
  const infoNode = (focused: boolean) => (
    <View style={[styles.songInfo, isPoster && styles.songInfoPoster]}>
      <Text
        testID={`karaoke-song-title-${item.id}`}
        style={[
          styles.songTitle,
          isTV && styles.songTitleTv,
          (focused || selected) && styles.songTitleFocused,
        ]}
        numberOfLines={2}
      >
        {item.title}
      </Text>
      <Text style={[styles.songMetaPrimary, isTV && styles.songMetaTv]} numberOfLines={1}>
        歌手：{item.artist} · 时长：{formatKaraokeDuration(item.durationSec)}
      </Text>
      <Text style={[styles.songMetaSecondary, isTV && styles.songMetaTv]} numberOfLines={1}>
        来源：{item.sourceLabel}
        {item.album ? ` · 专辑：${item.album}` : ""}
      </Text>
      <View style={styles.songBadgeLine}>
        {item.isAccompaniment ? <Text style={styles.badgeAcc}>伴奏</Text> : null}
        {item.hasMv && !item.isAccompaniment ? <Text style={styles.badgeMv}>MV</Text> : null}
        <Text style={styles.songCapabilityText} numberOfLines={1}>
          {item.hasMv ? "支持原唱MV" : "无原唱MV"} · 按 OK 点唱
        </Text>
        {focused ? (
          <View style={styles.rowFocusBadge}>
            <Text style={styles.rowFocusBadgeText}>▶ 已选中</Text>
          </View>
        ) : selected ? (
          <View style={styles.rowFocusBadge}>
            <Text style={styles.rowFocusBadgeText}>正在点唱</Text>
          </View>
        ) : null}
      </View>
    </View>
  );

  const actionsNode = (
    <View style={[styles.rowActions, isPoster && styles.rowActionsPoster]}>
      <Pressable
        testID={`karaoke-play-acc-${item.id}`}
        focusable
        onPress={() => onPlay(item, "accompaniment")}
        style={({ focused }) => [
          styles.miniBtn,
          isTV && styles.miniBtnTv,
          isPoster && styles.miniBtnPoster,
          focused && styles.miniBtnFocused,
        ]}
      >
        {({ focused }) => (
          <Text style={[styles.miniBtnText, focused && styles.miniBtnTextFocused]}>伴奏</Text>
        )}
      </Pressable>
      <Pressable
        testID={`karaoke-play-mv-${item.id}`}
        focusable
        onPress={() => onPlay(item, "mv")}
        style={({ focused }) => [
          styles.miniBtn,
          styles.miniBtnAccent,
          isTV && styles.miniBtnTv,
          isPoster && styles.miniBtnPoster,
          focused && styles.miniBtnFocused,
        ]}
      >
        {({ focused }) => (
          <Text style={[styles.miniBtnText, styles.miniBtnAccentText, focused && styles.miniBtnTextFocused]}>
            MV
          </Text>
        )}
      </Pressable>
    </View>
  );

  return (
    <View
      style={[
        styles.songRow,
        isPoster && styles.songRowPoster,
        cardWidth ? { width: cardWidth } : null,
      ]}
    >
      <Pressable
        testID={`karaoke-song-row-${item.id}`}
        focusable
        accessibilityRole="button"
        accessibilityLabel={`点唱 ${item.title} - ${item.artist}`}
        accessibilityHint={describeKaraokeTrack(item)}
        onFocus={() => onFocusItem?.(item)}
        onPress={() => {
          onFocusItem?.(item);
          onPlay(item, preferredMode);
        }}
        style={({ focused }) => [
          styles.songMain,
          isPoster && styles.songMainPoster,
          isTV && styles.songMainTv,
          (focused || selected) && styles.songMainFocused,
        ]}
      >
        {({ focused }) => (
          <>
            <View style={[styles.posterWrap, isPoster && styles.posterWrapPoster]}>
              <TrackPoster item={item} compact={!isPoster} focused={focused || selected} />
              {typeof index === "number" ? (
                <View style={styles.posterIndexBadge}>
                  <Text style={styles.posterIndexText}>{index + 1}</Text>
                </View>
              ) : null}
              <View style={styles.posterDurationBadge}>
                <Text style={styles.posterDurationText}>
                  {formatKaraokeDuration(item.durationSec)}
                </Text>
              </View>
              {item.isAccompaniment ? (
                <View style={styles.posterModeBadge}>
                  <Text style={styles.posterModeBadgeText}>伴奏</Text>
                </View>
              ) : item.hasMv ? (
                <View style={[styles.posterModeBadge, styles.posterModeBadgeMv]}>
                  <Text style={styles.posterModeBadgeText}>MV</Text>
                </View>
              ) : null}
            </View>
            {infoNode(focused)}
          </>
        )}
      </Pressable>
      {actionsNode}
    </View>
  );
}

export default function KaraokeScreen() {
  const router = useRouter();
  const { deviceType, spacing, screenWidth } = useResponsiveLayout();
  const isTV = deviceType === "tv";
  const isMobile = deviceType === "mobile";
  /** 结果区列数：手机单列横向卡片，平板两列，大屏/电视三列，超宽屏四列 */
  const columns = isMobile ? 1 : deviceType === "tablet" ? 2 : screenWidth >= 2000 ? 4 : 3;
  const gridGap = 10;
  const contentWidth = Math.max(280, (screenWidth || 1280) - spacing * 2);
  const cardWidth =
    columns > 1
      ? Math.floor((contentWidth - gridGap * (columns - 1)) / columns)
      : contentWidth;
  const [keyword, setKeyword] = useState("");
  const [preferredMode, setPreferredMode] = useState<KaraokeMode>("accompaniment");
  const [tracks, setTracks] = useState<KaraokeTrack[]>(() =>
    buildKaraokeDefaultTracks([], "accompaniment"),
  );
  const [catalog, setCatalog] = useState<KaraokeTrack[]>([]);
  const [selectedTrackId, setSelectedTrackId] = useState<string | null>(null);
  const [focusedTrack, setFocusedTrack] = useState<KaraokeTrack | null>(null);
  const [searching, setSearching] = useState(false);
  const [resultHint, setResultHint] = useState("预存精选 KTV 曲目 · 可直接点唱或输入歌名/歌手搜索");
  const [health, setHealth] = useState<KaraokeSourceStatus>(() => getKaraokeSourceStatus());
  const [maintaining, setMaintaining] = useState(false);
  const [showSourcePanel, setShowSourcePanel] = useState(false);
  const [customCatalogUrl, setCustomCatalogUrl] = useState("");
  const [customApiBase, setCustomApiBase] = useState("");
  const [sourceConfigMsg, setSourceConfigMsg] = useState<string | null>(null);

  const [playing, setPlaying] = useState<{
    key: number;
    track: KaraokeTrack;
    mode: KaraokeMode;
  } | null>(null);

  const searchSeqRef = useRef(0);
  const searchAbortRef = useRef<AbortController | null>(null);
  const searchingRef = useRef(false);
  const catalogRef = useRef<KaraokeTrack[]>([]);
  const keywordRef = useRef(keyword);
  keywordRef.current = keyword;
  const preferredModeRef = useRef(preferredMode);
  preferredModeRef.current = preferredMode;
  const searchInputRef = useRef<TextInput>(null);
  const playingRef = useRef(playing);
  playingRef.current = playing;
  const panelOpenRef = useRef(showSourcePanel);
  panelOpenRef.current = showSourcePanel;

  /** 曲库加载 / 热更新后同步预存列表：用户正在搜索时不打断当前结果 */
  const applyCatalog = useCallback((items: KaraokeTrack[]) => {
    catalogRef.current = items;
    setCatalog(items);
    if (!keywordRef.current.trim() && !searchingRef.current) {
      setTracks(buildKaraokeDefaultTracks(items, preferredModeRef.current));
    }
  }, []);

  // 定期检测（5 分钟节流）+ 曲库自动热更新 + 回前台自动复检
  const runHealthCheck = useCallback(async (force: boolean) => {
    const status = await checkKaraokeSourceHealth({ force });
    setHealth(status);
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      await ensureKaraokeStateLoaded();
      const cfg = getKaraokeSourceConfig();
      if (cancelled) return;
      setCustomCatalogUrl(cfg.customCatalogUrl);
      setCustomApiBase(cfg.customApiBase);
      setHealth(cfg.lastHealthSummary || getKaraokeSourceStatus());

      const refreshed = await refreshKaraokeCatalog({ force: false });
      if (cancelled) return;
      applyCatalog(refreshed.tracks);
    })();

    void runHealthCheck(false);

    const interval = setInterval(() => {
      void runHealthCheck(false);
    }, 5 * 60 * 1000);
    const appSub = AppState.addEventListener("change", (nextState) => {
      if (nextState === "active") void runHealthCheck(false);
    });

    return () => {
      cancelled = true;
      searchAbortRef.current?.abort();
      searchingRef.current = false;
      clearInterval(interval);
      appSub.remove();
    };
  }, [runHealthCheck, applyCatalog]);

  const handleManualMaintain = async () => {
    if (maintaining) return;
    setMaintaining(true);
    try {
      const status = await checkKaraokeSourceHealth({ force: true });
      const refreshed = await refreshKaraokeCatalog({ force: true });
      applyCatalog(refreshed.tracks);
      setHealth(status);
      setResultHint(`源维护完成：${status.label}`);
    } finally {
      setMaintaining(false);
    }
  };

  const runSearch = useCallback(
    async (queryText: string, modeOverride?: KaraokeMode) => {
      const q = queryText.trim();
      if (!q) return;
      const seq = ++searchSeqRef.current;
      const prefer = modeOverride || preferredMode;

      // 同步标记搜索态，防止曲库热更新回调把默认列表写回覆盖搜索结果
      keywordRef.current = q;
      searchingRef.current = true;
      searchAbortRef.current?.abort();
      const controller = new AbortController();
      searchAbortRef.current = controller;
      let timeoutId: ReturnType<typeof setTimeout> | null = null;

      // 搜索发起即先渲染预存曲库命中，避免在线链路慢 / 失败时列表长时间空白
      Keyboard.dismiss();
      const localPool = [
        ...catalogRef.current,
        ...buildBuiltinKaraokeTracks(false),
        ...buildBuiltinKaraokeTracks(true),
      ];
      const localHits = searchCatalogTracks(localPool, q, 50);
      setKeyword(q);
      setTracks(localHits);
      setSearching(true);
      setResultHint(
        localHits.length > 0
          ? `已显示预存曲库 ${localHits.length} 首「${q}」匹配，正在联网补充 KTV ${prefer === "accompaniment" ? "伴奏" : "原唱 MV"}…`
          : `正在搜索「${q}」的 KTV ${prefer === "accompaniment" ? "伴奏" : "原唱 MV"}…`
      );

      const timeoutPromise = new Promise<never>((_, reject) => {
        timeoutId = setTimeout(() => {
          controller.abort();
          reject(new Error("在线搜索超时"));
        }, ONLINE_SEARCH_TIMEOUT_MS);
      });

      try {
        const res = await Promise.race([
          searchKaraokeTracks(q, { limit: 50, prefer, signal: controller.signal }),
          timeoutPromise,
        ]);
        if (searchSeqRef.current !== seq) return;
        if (res.tracks.length > 0 || localHits.length > 0) {
          // 在线结果与本地命中合并去重，保证多曲源下的搜索结果都能渲染
          const seen = new Set<string>();
          const merged: KaraokeTrack[] = [];
          for (const t of [...res.tracks, ...localHits]) {
            const key = t.rid
              ? `rid-${t.rid}-${t.isAccompaniment ? "acc" : "orig"}`
              : t.id;
            if (seen.has(key)) continue;
            seen.add(key);
            merged.push(t);
          }
          setTracks(merged.slice(0, 50));
          if (res.tracks.length > 0) {
            setResultHint(
              `找到 ${Math.min(merged.length, 50)} 首「${q}」相关曲目 · 来源：${res.sources.join("、") || "KTV 曲库"}`
            );
          } else {
            setResultHint(`在线搜索暂无结果，已从预存曲库匹配 ${localHits.length} 首「${q}」`);
          }
        } else {
          setTracks([]);
          setResultHint(`未找到「${q}」相关曲目，请换个关键词或点击热门词试试`);
        }
      } catch (err) {
        if (searchSeqRef.current !== seq) return;
        if (localHits.length > 0) {
          setTracks(localHits);
          setResultHint(`在线搜索失败，已显示预存曲库 ${localHits.length} 首「${q}」匹配`);
        } else {
          setResultHint(`搜索失败：${err instanceof Error ? err.message : "网络异常"}，请稍后重试`);
        }
      } finally {
        if (timeoutId) clearTimeout(timeoutId);
        if (searchSeqRef.current === seq) {
          searchingRef.current = false;
          searchAbortRef.current = null;
          setSearching(false);
        }
      }
    },
    [preferredMode]
  );

  const handleSwitchPreferredMode = (mode: KaraokeMode) => {
    setPreferredMode(mode);
    if (keyword.trim()) {
      void runSearch(keyword, mode);
    } else {
      setTracks(buildKaraokeDefaultTracks(catalogRef.current, mode));
      setResultHint(
        mode === "accompaniment"
          ? "已切换为「伴奏K歌」模式（纯伴奏音频 + 滚动歌词）"
          : "已切换为「原唱MV」模式（原唱 MV 视频，无 MV 时自动退伴奏）"
      );
    }
  };

  const openPlayer = (track: KaraokeTrack, mode: KaraokeMode) => {
    Keyboard.dismiss();
    setSelectedTrackId(track.id);
    setPlaying((prev) => ({
      key: (prev?.key ?? 0) + 1,
      track,
      mode,
    }));
  };

  const handleTVEvent = useCallback(
    (event: HWEvent) => {
      if (event.eventType !== "back") return;
      if (Keyboard.isVisible()) {
        Keyboard.dismiss();
        return;
      }
      if (playingRef.current) {
        setPlaying(null);
        return;
      }
      if (panelOpenRef.current) {
        setShowSourcePanel(false);
        return;
      }
      router.back();
    },
    [router]
  );

  useSafeTVEventHandler(handleTVEvent);

  const handleSaveSourceConfig = async () => {
    try {
      await saveKaraokeSourceConfig({
        customCatalogUrl: customCatalogUrl.trim(),
        customApiBase: customApiBase.trim(),
      });
      const refreshed = await refreshKaraokeCatalog({
        force: true,
        customUrl: customCatalogUrl.trim(),
      });
      applyCatalog(refreshed.tracks);
      setSourceConfigMsg(
        `已保存曲源配置，当前曲库 ${refreshed.tracks.length} 首（来源：${refreshed.origin}）`
      );
    } catch {
      setSourceConfigMsg("曲源配置保存失败，请检查地址格式");
    }
  };

  const resetToBuiltin = (mode: KaraokeMode) => {
    searchSeqRef.current += 1;
    searchAbortRef.current?.abort();
    searchAbortRef.current = null;
    searchingRef.current = false;
    keywordRef.current = "";
    setKeyword("");
    setSearching(false);
    setTracks(buildKaraokeDefaultTracks(catalogRef.current, mode));
    setResultHint(`已返回预存精选曲库（${mode === "accompaniment" ? "伴奏K歌" : "原唱MV"}）`);
  };

  /** 当前聚焦曲目详情；遥控器尚未聚焦任何行时展示列表首条，保证详情始终可见 */
  const focusedDetailTrack = focusedTrack && tracks.some((t) => t.id === focusedTrack.id)
    ? focusedTrack
    : tracks[0] ?? null;

  const modeTabsNode = (
    <View style={styles.modeTabs}>
      {(["accompaniment", "mv"] as KaraokeMode[]).map((m) => {
        const selected = preferredMode === m;
        return (
          <Pressable
            key={m}
            testID={`karaoke-tab-${m}`}
            focusable
            onPress={() => handleSwitchPreferredMode(m)}
            style={({ focused }) => [
              styles.tabButton,
              selected && styles.tabButtonSelected,
              focused && styles.tabButtonFocused,
            ]}
          >
            {({ focused }) => (
              <Text
                style={[
                  styles.tabButtonText,
                  selected && styles.tabButtonTextSelected,
                  focused && styles.tabButtonTextFocused,
                ]}
              >
                {m === "accompaniment" ? "伴奏K歌" : "原唱MV"}
              </Text>
            )}
          </Pressable>
        );
      })}
    </View>
  );

  return (
    <View style={styles.root} testID="karaoke-screen">
      {/* 统一页头：返回 + 徽标 + 标题（版本） + 模式切换（窄屏放到下一行避免标题被挤压） */}
      <ScreenHeader
        onBack={() => router.back()}
        backLabel="返回首页"
        icon={<Mic2 size={isTV ? 22 : 18} color={Colors.brand.onAccent} />}
        title="K歌 · KTV点歌"
        subtitle={`KTV 歌曲搜索点唱 · 伴奏K歌 / 原唱MV · v${APP_DISPLAY_VERSION}`}
        style={{ paddingHorizontal: spacing }}
        right={isMobile ? undefined : modeTabsNode}
      />
      {isMobile ? (
        <View style={[styles.mobileModeRow, { paddingHorizontal: spacing }]}>{modeTabsNode}</View>
      ) : null}

      {/* 源状态与维护：合并为一行紧凑工具条 */}
      <View style={[styles.toolbarRow, { paddingHorizontal: spacing }]}>
        <View style={styles.healthWrap}>
          <View
            style={[
              styles.healthDot,
              {
                backgroundColor:
                  health.checkedAt === 0
                    ? Colors.brand.rating
                    : health.healthy
                      ? Colors.brand.accent
                      : health.searchOk || health.audioOk
                        ? Colors.brand.rating
                        : Colors.brand.live,
              },
            ]}
          />
          <Text style={styles.healthText} numberOfLines={1}>
            源维护：{health.label}
          </Text>
        </View>
        <View style={styles.toolbarActions}>
          <Pressable
            testID="karaoke-maintain-button"
            focusable
            disabled={maintaining}
            onPress={() => void handleManualMaintain()}
            style={({ focused }) => [styles.toolPill, focused && styles.toolPillFocused]}
            accessibilityLabel="检测/维护源"
          >
            {({ focused }) => (
              <>
                <RefreshCw size={13} color={focused ? Colors.brand.onAccent : Colors.brand.accent} />
                <Text style={[styles.toolPillText, focused && styles.toolPillTextFocused]}>
                  {maintaining ? "检测中…" : "检测/维护源"}
                </Text>
              </>
            )}
          </Pressable>
          <Pressable
            testID="karaoke-source-config-toggle"
            focusable
            onPress={() => setShowSourcePanel((v) => !v)}
            style={({ focused }) => [styles.toolPill, focused && styles.toolPillFocused]}
            accessibilityLabel="曲源设置"
          >
            {({ focused }) => (
              <>
                <Settings size={13} color={focused ? Colors.brand.onAccent : Colors.brand.accent} />
                <Text style={[styles.toolPillText, focused && styles.toolPillTextFocused]}>曲源设置</Text>
              </>
            )}
          </Pressable>
        </View>
      </View>

      {/* 搜索栏 */}
      <View style={[styles.searchRow, { paddingHorizontal: spacing }]}>
        <View style={styles.searchInputWrap}>
          <SearchInput
            value={keyword}
            onChangeText={(text) => {
              keywordRef.current = text;
              setKeyword(text);
            }}
            onSubmit={() => void runSearch(keywordRef.current)}
            onClear={() => resetToBuiltin(preferredMode)}
            inputRef={searchInputRef}
            testID="karaoke-search-input"
            placeholder="输入歌名或歌手搜 KTV 歌曲（如：稻香 伴奏 / 张学友）"
            dense
            style={styles.searchInput}
          />
        </View>
        <Pressable
          testID="karaoke-search-button"
          focusable
          onPress={() => void runSearch(keywordRef.current)}
          style={({ focused }) => [styles.searchButton, focused && styles.searchButtonFocused]}
        >
          <Text style={styles.searchButtonText}>{searching ? "搜索中…" : "搜索"}</Text>
        </Pressable>
        <Pressable
          testID="karaoke-reset-hot-button"
          focusable
          onPress={() => resetToBuiltin(preferredMode)}
          style={({ focused }) => [styles.ghostButton, focused && styles.ghostButtonFocused]}
        >
          {({ focused }) => (
            <Text style={[styles.ghostButtonText, focused && styles.toolPillTextFocused]}>精选热榜</Text>
          )}
        </Pressable>
      </View>

      {/* 热门关键词 + 分类胶囊：合并到同一行，减少顶部占位 */}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.chipsScroll}
        contentContainerStyle={[styles.chipsContent, { paddingHorizontal: spacing }]}
        keyboardShouldPersistTaps="handled"
      >
        <Text style={styles.chipsGroupLabel}>热门</Text>
        {KARAOKE_HOT_KEYWORDS.map((kw) => (
          <Pressable
            key={`hot-${kw}`}
            testID={`karaoke-hot-${kw}`}
            focusable
            onPress={() => void runSearch(kw)}
            style={({ focused }) => [styles.chip, focused && styles.chipFocused]}
          >
            {({ focused }) => (
              <Text style={[styles.chipText, focused && styles.chipTextFocused]}>{kw}</Text>
            )}
          </Pressable>
        ))}
        <View style={styles.chipsDivider} />
        <Text style={styles.chipsGroupLabel}>分类</Text>
        {KARAOKE_CATEGORIES.map((cat) => (
          <Pressable
            key={`cat-${cat.label}`}
            focusable
            onPress={() => void runSearch(cat.query)}
            style={({ focused }) => [styles.chipCategory, focused && styles.chipCategoryFocused]}
          >
            {({ focused }) => (
              <Text style={[styles.chipCategoryText, focused && styles.chipTextFocused]}>{cat.label}</Text>
            )}
          </Pressable>
        ))}
      </ScrollView>

      <View style={[styles.resultSummary, { paddingHorizontal: spacing }]} testID="karaoke-result-summary">
        <Text style={styles.resultHint} numberOfLines={2}>
          {resultHint}
        </Text>
        <Text style={styles.resultStats} numberOfLines={1}>
          {keyword ? `搜索词：「${keyword}」 · ` : ""}预存曲库 {catalog.length || tracks.length} 首 · 当前列表{" "}
          {tracks.length} 首
        </Text>
      </View>

      {/* 当前聚焦曲目完整详情：电视遥控器移动时同步展示，避免只看截断标题盲选 */}
      {focusedDetailTrack ? (
        <View
          style={[styles.focusDetailBar, { paddingHorizontal: spacing }]}
          testID="karaoke-focused-detail"
        >
          <View style={styles.focusDetailInner}>
            <View style={styles.focusDetailPoster}>
              <TrackPoster item={focusedDetailTrack} compact />
            </View>
            <View style={styles.focusDetailBody}>
              <Text style={styles.focusDetailLabel} numberOfLines={1}>
                当前曲目详情 · 方向键浏览 · OK 点唱
              </Text>
              <Text style={styles.focusDetailText} numberOfLines={3}>
                {describeKaraokeTrack(focusedDetailTrack)}
              </Text>
            </View>
          </View>
        </View>
      ) : null}

      {/* 搜索结果：海报网格（大屏多列 / 手机单列横向卡片） */}
      <FlatList
        key={`karaoke-results-${columns}`}
        data={tracks}
        numColumns={columns}
        columnWrapperStyle={columns > 1 ? { gap: gridGap } : undefined}
        keyExtractor={(item, index) => `${item.id || "karaoke-track"}-${index}`}
        style={styles.list}
        contentContainerStyle={[styles.listContent, { paddingHorizontal: spacing }]}
        keyboardShouldPersistTaps="handled"
        renderItem={({ item, index }) => (
          <SongRow
            item={item}
            preferredMode={preferredMode}
            selected={selectedTrackId === item.id}
            isTV={isTV}
            index={index}
            layout={columns > 1 ? "poster" : "row"}
            cardWidth={cardWidth}
            onPlay={openPlayer}
            onFocusItem={setFocusedTrack}
          />
        )}
        ListEmptyComponent={
          <View style={styles.emptyBox}>
            <View style={styles.emptyIcon}>
              <Mic2 size={28} color={Colors.brand.accent} />
            </View>
            <Text style={styles.emptyText}>
              {searching ? "正在检索 KTV 曲库…" : "暂无匹配曲目，试试上方热门歌曲或歌手名"}
            </Text>
          </View>
        }
      />

      {/* 曲源设置弹窗（替代原先会把列表挤下去的展开面板） */}
      <Modal
        visible={showSourcePanel}
        transparent
        animationType="fade"
        onRequestClose={() => setShowSourcePanel(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.sourcePanel}>
            <View style={styles.sourcePanelHeader}>
              <Text style={styles.sourcePanelTitle}>曲源设置</Text>
              <Pressable
                focusable
                onPress={() => setShowSourcePanel(false)}
                style={({ focused }) => [styles.modalClose, focused && styles.modalCloseFocused]}
                accessibilityLabel="关闭曲源设置"
              >
                <X size={18} color={Colors.text.secondary} />
              </Pressable>
            </View>
            <Text style={styles.sourcePanelHint}>
              自定义曲库与音源（兼容麦动 maidong-ktv / 俊耀 junyao-ktv 协议，留空使用内置多镜像自动维护）
            </Text>
            <TextInput
              testID="karaoke-custom-catalog-input"
              style={styles.sourceInput}
              value={customCatalogUrl}
              onChangeText={setCustomCatalogUrl}
              placeholder="自定义曲库 catalog.json 地址（https://...）"
              placeholderTextColor={Colors.text.tertiary}
              autoCapitalize="none"
              autoCorrect={false}
              focusable
            />
            <TextInput
              testID="karaoke-custom-api-input"
              style={styles.sourceInput}
              value={customApiBase}
              onChangeText={setCustomApiBase}
              placeholder="自定义取流 API 根地址（支持 /search?q= 与 /resolve?id=）"
              placeholderTextColor={Colors.text.tertiary}
              autoCapitalize="none"
              autoCorrect={false}
              focusable
            />
            <View style={styles.sourcePanelButtons}>
              <Pressable
                testID="karaoke-save-source-config"
                focusable
                onPress={() => void handleSaveSourceConfig()}
                style={({ focused }) => [styles.primarySmallButton, focused && styles.searchButtonFocused]}
              >
                <Text style={styles.primarySmallText}>保存并刷新曲库</Text>
              </Pressable>
              <Pressable
                focusable
                onPress={() => setShowSourcePanel(false)}
                style={({ focused }) => [styles.ghostButton, focused && styles.ghostButtonFocused]}
              >
                {({ focused }) => (
                  <Text style={[styles.ghostButtonText, focused && styles.toolPillTextFocused]}>收起</Text>
                )}
              </Pressable>
            </View>
            {sourceConfigMsg ? <Text style={styles.sourceConfigMsg}>{sourceConfigMsg}</Text> : null}
            <Text style={styles.provenanceText} numberOfLines={2}>
              协议与曲库来源参考 GitHub：{KARAOKE_UPSTREAM.map((u) => u.repo).join(" / ")}
            </Text>
          </View>
        </View>
      </Modal>

      <Modal
        visible={playing !== null}
        animationType="none"
        onRequestClose={() => setPlaying(null)}
        presentationStyle="fullScreen"
      >
        {playing ? (
          <KaraokePlayer
            track={playing.track}
            initialMode={playing.mode}
            sessionKey={playing.key}
            queue={tracks}
            onClose={() => setPlaying(null)}
            onModeChange={(m) => setPlaying((prev) => (prev ? { ...prev, mode: m } : prev))}
            onPlayNextTrack={(nextTrack) =>
              setPlaying((prev) =>
                prev
                  ? { key: prev.key + 1, track: nextTrack, mode: prev.mode }
                  : null
              )
            }
          />
        ) : null}
      </Modal>
    </View>
  );
}

const FOCUS_RING = {
  borderWidth: 4,
  borderColor: "#9CFFE4",
  shadowColor: Colors.brand.accent,
  shadowOpacity: 1,
  shadowRadius: 14,
  shadowOffset: { width: 0, height: 0 },
  elevation: 12,
} as const;

const FOCUS_ON_ACCENT = {
  borderWidth: 4,
  borderColor: "#FFFFFF",
  shadowColor: "#FFFFFF",
  shadowOpacity: 0.95,
  shadowRadius: 14,
  shadowOffset: { width: 0, height: 0 },
  elevation: 12,
} as const;

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: Colors.surface.base,
    paddingTop: 10,
  },

  // 页头模式切换
  mobileModeRow: {
    flexDirection: "row",
    justifyContent: "flex-start",
    marginBottom: 8,
  },
  modeTabs: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    padding: 3,
    borderRadius: 24,
    backgroundColor: Colors.surface.overlay,
    borderWidth: 1,
    borderColor: Colors.surface.border,
  },
  tabButton: {
    paddingHorizontal: 14,
    minHeight: 36,
    borderRadius: 20,
    justifyContent: "center",
    alignItems: "center",
    borderWidth: 1,
    borderColor: "transparent",
  },
  tabButtonSelected: {
    backgroundColor: Colors.brand.accent,
    borderColor: Colors.brand.accent,
  },
  tabButtonFocused: {
    ...FOCUS_RING,
    backgroundColor: "rgba(0,230,168,0.24)",
  },
  tabButtonText: {
    color: Colors.text.secondary,
    fontSize: 14,
    fontWeight: "700",
  },
  tabButtonTextSelected: {
    color: Colors.brand.onAccent,
    fontWeight: "800",
  },
  tabButtonTextFocused: {
    color: "#EFFFFA",
  },

  // 源状态工具条
  toolbarRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    marginBottom: 8,
    flexWrap: "wrap",
  },
  healthWrap: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flexShrink: 1,
    minWidth: 0,
  },
  healthDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  healthText: {
    color: Colors.text.secondary,
    fontSize: 12,
    flexShrink: 1,
  },
  toolbarActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  toolPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 11,
    minHeight: 36,
    borderRadius: 18,
    backgroundColor: Colors.surface.overlay,
    borderWidth: 1,
    borderColor: Colors.surface.border,
    justifyContent: "center",
  },
  toolPillFocused: {
    ...FOCUS_RING,
    backgroundColor: Colors.brand.accent,
    borderColor: Colors.brand.accent,
  },
  toolPillText: {
    color: Colors.brand.accent,
    fontSize: 12,
    fontWeight: "700",
  },
  toolPillTextFocused: {
    color: Colors.brand.onAccent,
  },

  // 搜索栏
  searchRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginBottom: 8,
  },
  searchInputWrap: {
    flex: 1,
    minWidth: 0,
  },
  searchInput: {
    flex: 1,
  },
  searchButton: {
    backgroundColor: Colors.brand.accent,
    paddingHorizontal: 20,
    minHeight: 42,
    borderRadius: 21,
    justifyContent: "center",
    alignItems: "center",
    borderWidth: 1,
    borderColor: Colors.brand.accent,
  },
  searchButtonFocused: {
    ...FOCUS_ON_ACCENT,
    backgroundColor: Colors.brand.accent,
    transform: [{ scale: 1.04 }],
  },
  searchButtonText: {
    color: Colors.brand.onAccent,
    fontSize: 15,
    fontWeight: "800",
  },
  ghostButton: {
    paddingHorizontal: 14,
    minHeight: 42,
    borderRadius: 21,
    backgroundColor: Colors.surface.overlay,
    borderWidth: 1,
    borderColor: Colors.surface.border,
    justifyContent: "center",
    alignItems: "center",
  },
  ghostButtonFocused: {
    ...FOCUS_RING,
    backgroundColor: "rgba(0,230,168,0.24)",
    transform: [{ scale: 1.04 }],
  },
  ghostButtonText: {
    color: Colors.text.primary,
    fontSize: 13,
    fontWeight: "600",
  },

  // 胶囊行
  chipsScroll: {
    flexGrow: 0,
    marginBottom: 6,
  },
  chipsContent: {
    alignItems: "center",
    gap: 8,
    paddingVertical: 3,
  },
  chipsGroupLabel: {
    color: Colors.text.tertiary,
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 0.5,
    marginRight: 2,
  },
  chipsDivider: {
    width: 1,
    height: 18,
    backgroundColor: Colors.surface.border,
    marginHorizontal: 4,
  },
  chip: {
    paddingHorizontal: 13,
    minHeight: 36,
    borderRadius: 18,
    justifyContent: "center",
    backgroundColor: Colors.surface.overlay,
    borderWidth: 1,
    borderColor: Colors.surface.border,
  },
  chipCategory: {
    paddingHorizontal: 12,
    minHeight: 36,
    borderRadius: 18,
    justifyContent: "center",
    backgroundColor: "rgba(0,230,168,0.08)",
    borderWidth: 1,
    borderColor: "rgba(0,230,168,0.28)",
  },
  chipFocused: {
    ...FOCUS_ON_ACCENT,
    backgroundColor: Colors.brand.accent,
    transform: [{ scale: 1.05 }],
  },
  chipCategoryFocused: {
    ...FOCUS_ON_ACCENT,
    backgroundColor: Colors.brand.accent,
    transform: [{ scale: 1.05 }],
  },
  chipText: {
    color: Colors.text.primary,
    fontSize: 14,
  },
  chipCategoryText: {
    color: Colors.brand.accent,
    fontSize: 13,
    fontWeight: "600",
  },
  chipTextFocused: {
    color: Colors.brand.onAccent,
    fontWeight: "800",
  },
  resultSummary: {
    marginTop: 2,
    marginBottom: 6,
  },
  resultHint: {
    color: Colors.text.secondary,
    fontSize: 13,
    lineHeight: 19,
  },
  resultStats: {
    color: Colors.text.tertiary,
    fontSize: 12,
    marginTop: 2,
  },
  focusDetailBar: {
    backgroundColor: "rgba(0,230,168,0.08)",
    borderWidth: 1,
    borderColor: "rgba(0,230,168,0.28)",
    borderRadius: 10,
    paddingVertical: 8,
    marginBottom: 8,
  },
  focusDetailInner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  focusDetailPoster: {
    borderRadius: 10,
    overflow: "hidden",
    flexShrink: 0,
  },
  focusDetailBody: {
    flex: 1,
    minWidth: 0,
  },
  focusDetailLabel: {
    color: Colors.brand.accent,
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 0.5,
    marginBottom: 2,
  },
  focusDetailText: {
    color: Colors.text.primary,
    fontSize: 13,
    lineHeight: 19,
  },

  // 搜索结果（海报网格 / 横向卡片）
  list: {
    flex: 1,
  },
  listContent: {
    paddingBottom: 24,
    gap: 10,
  },
  songRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  songRowPoster: {
    flexDirection: "column",
    alignItems: "stretch",
    gap: 8,
  },
  songMain: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    backgroundColor: Colors.surface.raised,
    borderWidth: 1,
    borderColor: Colors.surface.border,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    minHeight: 96,
  },
  songMainPoster: {
    flexGrow: 0,
    flexShrink: 1,
    flexBasis: "auto",
    width: "100%",
    flexDirection: "column",
    alignItems: "stretch",
    paddingHorizontal: 10,
    paddingVertical: 10,
  },
  songMainTv: {
    minHeight: 112,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  songMainFocused: {
    ...FOCUS_RING,
    backgroundColor: "rgba(0,230,168,0.20)",
    transform: [{ scale: 1.01 }],
  },
  poster: {
    width: "100%",
    aspectRatio: 16 / 10,
    borderRadius: 10,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: Colors.surface.border,
  },
  posterCompact: {
    width: 84,
    height: 84,
    aspectRatio: 1,
  },
  posterFocused: {
    borderColor: "#9CFFE4",
    borderWidth: 2,
  },
  posterImage: {
    width: "100%",
    height: "100%",
  },
  posterFallback: {
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
  },
  posterInitial: {
    color: Colors.text.primary,
    fontSize: 30,
    fontWeight: "900",
    opacity: 0.9,
  },
  posterInitialCompact: {
    fontSize: 18,
  },
  posterWrap: {
    position: "relative",
    flexShrink: 0,
  },
  posterWrapPoster: {
    width: "100%",
  },
  posterIndexBadge: {
    position: "absolute",
    top: 6,
    left: 6,
    minWidth: 22,
    height: 22,
    paddingHorizontal: 5,
    borderRadius: 11,
    backgroundColor: "rgba(0,0,0,0.66)",
    alignItems: "center",
    justifyContent: "center",
  },
  posterIndexText: {
    color: "#FFFFFF",
    fontSize: 11,
    fontWeight: "800",
  },
  posterDurationBadge: {
    position: "absolute",
    top: 6,
    right: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    backgroundColor: "rgba(0,0,0,0.66)",
  },
  posterDurationText: {
    color: "#FFFFFF",
    fontSize: 11,
    fontWeight: "700",
  },
  posterModeBadge: {
    position: "absolute",
    bottom: 6,
    left: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    backgroundColor: "rgba(0,230,168,0.92)",
  },
  posterModeBadgeMv: {
    backgroundColor: "rgba(124,196,255,0.92)",
  },
  posterModeBadgeText: {
    color: "#04140F",
    fontSize: 11,
    fontWeight: "800",
  },
  songInfo: {
    flex: 1,
    minWidth: 0,
  },
  songInfoPoster: {
    flexGrow: 0,
    flexShrink: 1,
    flexBasis: "auto",
    width: "100%",
  },
  songTitle: {
    color: Colors.text.primary,
    fontSize: 17,
    fontWeight: "800",
    lineHeight: 23,
  },
  songTitleTv: {
    fontSize: 19,
    lineHeight: 26,
  },
  songTitleFocused: {
    color: "#EFFFFA",
  },
  songBadgeLine: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 6,
    marginTop: 5,
  },
  rowFocusBadge: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 9,
    backgroundColor: "#9CFFE4",
    borderWidth: 1,
    borderColor: "#FFFFFF",
  },
  rowFocusBadgeText: {
    fontSize: 10,
    fontWeight: "900",
    color: "#04140F",
  },
  badgeAcc: {
    fontSize: 11,
    fontWeight: "700",
    color: Colors.brand.accent,
    backgroundColor: "rgba(0,230,168,0.14)",
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 5,
    overflow: "hidden",
  },
  badgeMv: {
    fontSize: 11,
    fontWeight: "700",
    color: "#7CC4FF",
    backgroundColor: "rgba(124,196,255,0.14)",
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 5,
    overflow: "hidden",
  },
  songCapabilityText: {
    color: Colors.text.tertiary,
    fontSize: 11,
    flexShrink: 1,
  },
  songMetaPrimary: {
    color: Colors.text.secondary,
    fontSize: 13,
    lineHeight: 19,
    marginTop: 3,
  },
  songMetaSecondary: {
    color: Colors.text.secondary,
    fontSize: 12,
    lineHeight: 18,
    marginTop: 1,
  },
  songMetaTv: {
    fontSize: 14,
    lineHeight: 20,
  },
  rowActions: {
    flexDirection: "row",
    gap: 6,
    alignItems: "center",
  },
  rowActionsPoster: {
    justifyContent: "space-between",
  },
  miniBtn: {
    minWidth: 56,
    minHeight: 44,
    paddingHorizontal: 10,
    borderRadius: 12,
    backgroundColor: Colors.surface.overlay,
    borderWidth: 1,
    borderColor: Colors.surface.border,
    alignItems: "center",
    justifyContent: "center",
  },
  miniBtnTv: {
    minWidth: 64,
    minHeight: 48,
  },
  miniBtnPoster: {
    flex: 1,
  },
  miniBtnAccent: {
    borderColor: "rgba(0,230,168,0.45)",
    backgroundColor: "rgba(0,230,168,0.10)",
  },
  miniBtnFocused: {
    ...FOCUS_ON_ACCENT,
    backgroundColor: Colors.brand.accent,
    transform: [{ scale: 1.05 }],
  },
  miniBtnText: {
    color: Colors.text.primary,
    fontSize: 13,
    fontWeight: "600",
  },
  miniBtnAccentText: {
    color: Colors.brand.accent,
    fontWeight: "800",
  },
  miniBtnTextFocused: {
    color: Colors.brand.onAccent,
    fontWeight: "800",
  },
  emptyBox: {
    paddingVertical: 48,
    alignItems: "center",
    gap: 12,
  },
  emptyIcon: {
    width: 56,
    height: 56,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(0,230,168,0.12)",
  },
  emptyText: {
    color: Colors.text.tertiary,
    fontSize: 15,
    textAlign: "center",
  },

  // 曲源设置弹窗
  modalOverlay: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.72)",
    alignItems: "center",
    justifyContent: "center",
    padding: 16,
  },
  sourcePanel: {
    width: "100%",
    maxWidth: 560,
    backgroundColor: Colors.surface.base,
    borderWidth: 1,
    borderColor: Colors.surface.border,
    borderRadius: 16,
    padding: 16,
  },
  sourcePanelHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 8,
  },
  sourcePanelTitle: {
    color: Colors.text.primary,
    fontSize: 20,
    fontWeight: "800",
  },
  modalClose: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: Colors.surface.overlay,
    borderWidth: 1,
    borderColor: Colors.surface.border,
  },
  modalCloseFocused: {
    ...FOCUS_RING,
    backgroundColor: "rgba(0,230,168,0.24)",
  },
  sourcePanelHint: {
    color: Colors.text.secondary,
    fontSize: 12,
    lineHeight: 18,
    marginBottom: 10,
  },
  sourceInput: {
    minHeight: 42,
    borderRadius: 10,
    backgroundColor: Colors.surface.overlay,
    borderWidth: 1,
    borderColor: Colors.surface.border,
    color: Colors.text.primary,
    paddingHorizontal: 12,
    fontSize: 13,
    marginBottom: 8,
  },
  sourcePanelButtons: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  primarySmallButton: {
    backgroundColor: Colors.brand.accent,
    borderWidth: 1,
    borderColor: Colors.brand.accent,
    borderRadius: 20,
    paddingHorizontal: 16,
    minHeight: 42,
    justifyContent: "center",
    alignItems: "center",
  },
  primarySmallText: {
    color: Colors.brand.onAccent,
    fontSize: 14,
    fontWeight: "800",
  },
  sourceConfigMsg: {
    color: Colors.brand.accent,
    fontSize: 12,
    marginTop: 8,
  },
  provenanceText: {
    color: Colors.text.tertiary,
    fontSize: 11,
    marginTop: 6,
  },
});
