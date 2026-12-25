/**
 * ok台 卡拉OK 主界面（替代原「音乐台」入口）。
 *
 * - 搜索：酷我主/备双搜索 + 远程/缓存卡拉OK曲库 + 自定义兼容 API；热词胶囊一键点歌（电视免打字）。
 * - 播放：点击歌曲行按当前选定模式（伴奏K歌 / 原唱MV）播放；行内另有「伴奏」「MV」直达按钮。
 * - 源自动维护：挂载立即检测 + 每 5 分钟周期检测 + 回前台检测 + 手动「源检测/维护」按钮；
 *   曲库多镜像热更新、首选镜像自动替换、失效节点自动冷却并在到期后自愈。
 */
import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  AppState,
  FlatList,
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
import { useSafeTVEventHandler } from "@/hooks/useSafeTVEventHandler";
import { SearchInput } from "@/components/SearchInput";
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
  searchKaraokeTracks,
} from "@/services/karaoke";
import KaraokePlayer from "./KaraokePlayer";

interface SongRowProps {
  item: KaraokeTrack;
  preferredMode: KaraokeMode;
  onPlay: (track: KaraokeTrack, mode: KaraokeMode) => void;
}

function SongRow({ item, preferredMode, onPlay }: SongRowProps) {
  return (
    <View style={styles.songRow}>
      <Pressable
        testID={`karaoke-song-row-${item.id}`}
        focusable
        onPress={() => onPlay(item, preferredMode)}
        style={({ focused }) => [styles.songMain, focused && styles.songMainFocused]}
      >
        {({ focused }) => (
          <>
            <View style={styles.songTitleLine}>
              <Text
                style={[styles.songTitle, focused && styles.songTitleFocused]}
                numberOfLines={1}
              >
                {item.title}
              </Text>
              {item.isAccompaniment ? (
                <Text style={styles.badgeAcc}>伴奏</Text>
              ) : null}
              {item.hasMv && !item.isAccompaniment ? (
                <Text style={styles.badgeMv}>MV</Text>
              ) : null}
            </View>
            <Text style={styles.songMeta} numberOfLines={1}>
              {item.artist} · {formatKaraokeDuration(item.durationSec)} · {item.sourceLabel}
            </Text>
          </>
        )}
      </Pressable>
      <View style={styles.rowActions}>
        <Pressable
          testID={`karaoke-play-acc-${item.id}`}
          focusable
          onPress={() => onPlay(item, "accompaniment")}
          style={({ focused }) => [styles.miniBtn, focused && styles.miniBtnFocused]}
        >
          {({ focused }) => <Text style={[styles.miniBtnText, focused && styles.miniBtnTextFocused]}>伴奏</Text>}
        </Pressable>
        <Pressable
          testID={`karaoke-play-mv-${item.id}`}
          focusable
          onPress={() => onPlay(item, "mv")}
          style={({ focused }) => [styles.miniBtn, focused && styles.miniBtnFocused]}
        >
          {({ focused }) => <Text style={[styles.miniBtnText, focused && styles.miniBtnTextFocused]}>MV</Text>}
        </Pressable>
      </View>
    </View>
  );
}

export default function KaraokeScreen() {
  const router = useRouter();
  const [keyword, setKeyword] = useState("");
  const [preferredMode, setPreferredMode] = useState<KaraokeMode>("accompaniment");
  const [tracks, setTracks] = useState<KaraokeTrack[]>(() => buildBuiltinKaraokeTracks(true));
  const [catalog, setCatalog] = useState<KaraokeTrack[]>([]);
  const [searching, setSearching] = useState(false);
  const [resultHint, setResultHint] = useState("内置精选卡拉OK曲目 · 可直接点唱或输入歌名/歌手搜索");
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
  const playingRef = useRef(playing);
  playingRef.current = playing;
  const panelOpenRef = useRef(showSourcePanel);
  panelOpenRef.current = showSourcePanel;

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
      setCatalog(refreshed.tracks);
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
      clearInterval(interval);
      appSub.remove();
    };
  }, [runHealthCheck]);

  const handleManualMaintain = async () => {
    if (maintaining) return;
    setMaintaining(true);
    try {
      const status = await checkKaraokeSourceHealth({ force: true });
      const refreshed = await refreshKaraokeCatalog({ force: true });
      setCatalog(refreshed.tracks);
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
      setSearching(true);
      setKeyword(q);
      setResultHint(`正在搜索「${q}」的卡拉OK${prefer === "accompaniment" ? "伴奏" : "原唱 MV"}…`);
      try {
        const res = await searchKaraokeTracks(q, { limit: 50, prefer });
        if (searchSeqRef.current !== seq) return;
        if (res.tracks.length > 0) {
          setTracks(res.tracks);
          setResultHint(`找到 ${res.tracks.length} 首「${q}」相关曲目 · 来源：${res.sources.join("、") || "卡拉OK曲库"}`);
        } else {
          // 搜索全失败时尝试从本地曲库匹配
          setTracks([]);
          setResultHint(`未找到「${q}」相关曲目，请换个关键词或点击热门词试试`);
        }
      } catch (err) {
        if (searchSeqRef.current !== seq) return;
        setResultHint(`搜索失败：${err instanceof Error ? err.message : "网络异常"}，请稍后重试`);
      } finally {
        if (searchSeqRef.current === seq) setSearching(false);
      }
    },
    [preferredMode]
  );

  const handleSwitchPreferredMode = (mode: KaraokeMode) => {
    setPreferredMode(mode);
    if (keyword.trim()) {
      void runSearch(keyword, mode);
    } else {
      const builtin = buildBuiltinKaraokeTracks(mode === "accompaniment");
      setTracks(builtin);
      setResultHint(
        mode === "accompaniment"
          ? "已切换为「伴奏K歌」模式（纯伴奏音频 + 滚动歌词）"
          : "已切换为「原唱MV」模式（原唱 MV 视频，无 MV 时自动退伴奏）"
      );
    }
  };

  const openPlayer = (track: KaraokeTrack, mode: KaraokeMode) => {
    Keyboard.dismiss();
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
      setCatalog(refreshed.tracks);
      setSourceConfigMsg(
        `已保存曲源配置，当前曲库 ${refreshed.tracks.length} 首（来源：${refreshed.origin}）`
      );
    } catch {
      setSourceConfigMsg("曲源配置保存失败，请检查地址格式");
    }
  };

  const resetToBuiltin = (mode: KaraokeMode) => {
    searchSeqRef.current += 1;
    setKeyword("");
    setSearching(false);
    setTracks(buildBuiltinKaraokeTracks(mode === "accompaniment"));
    setResultHint(`已返回内置精选曲库（${mode === "accompaniment" ? "伴奏K歌" : "原唱MV"}）`);
  };

  return (
    <View style={styles.root} testID="karaoke-screen">
      {/* 顶部标题与模式、源维护工具栏 */}
      <View style={styles.headerRow}>
        <Pressable
          focusable
          onPress={() => router.back()}
          style={({ focused }) => [styles.topButton, focused && styles.topButtonFocused]}
          accessibilityLabel="返回首页"
        >
          {({ focused }) => <Text style={[styles.topButtonText, focused && styles.topButtonTextFocused]}>‹ 返回</Text>}
        </Pressable>
        <Text style={styles.title}>ok台 · 卡拉OK</Text>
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
                  focused && styles.topButtonFocused,
                ]}
              >
                {({ focused }) => (
                  <Text
                    style={[
                      styles.tabButtonText,
                      (selected || focused) && styles.tabButtonTextSelected,
                      focused && styles.topButtonTextFocused,
                    ]}
                  >
                    {m === "accompaniment" ? "伴奏K歌" : "原唱MV"}
                  </Text>
                )}
              </Pressable>
            );
          })}
        </View>
      </View>

      {/* 源状态与定期维护 */}
      <View style={styles.healthRow}>
        <View style={[styles.healthDot, { backgroundColor: health.checkedAt === 0 ? "#FFC53D" : health.healthy ? "#00E6A8" : health.searchOk || health.audioOk ? "#FFC53D" : "#FF6B6B" }]} />
        <Text style={styles.healthText} numberOfLines={1}>
          源维护：{health.label}
        </Text>
        <Pressable
          testID="karaoke-maintain-button"
          focusable
          disabled={maintaining}
          onPress={() => void handleManualMaintain()}
          style={({ focused }) => [styles.linkButton, focused && styles.topButtonFocused]}
        >
          {({ focused }) => (
            <Text style={[styles.linkButtonText, focused && styles.topButtonTextFocused]}>
              {maintaining ? "检测中…" : "检测/维护源"}
            </Text>
          )}
        </Pressable>
        <Pressable
          testID="karaoke-source-config-toggle"
          focusable
          onPress={() => setShowSourcePanel((v) => !v)}
          style={({ focused }) => [styles.linkButton, focused && styles.topButtonFocused]}
        >
          {({ focused }) => (
            <Text style={[styles.linkButtonText, focused && styles.topButtonTextFocused]}>曲源设置</Text>
          )}
        </Pressable>
      </View>

      {showSourcePanel ? (
        <View style={styles.sourcePanel}>
          <Text style={styles.sourcePanelTitle}>
            自定义曲库与音源（兼容麦动 maidong-ktv / 俊耀 junyao-ktv 协议，留空使用内置多镜像自动维护）
          </Text>
          <TextInput
            testID="karaoke-custom-catalog-input"
            style={styles.sourceInput}
            value={customCatalogUrl}
            onChangeText={setCustomCatalogUrl}
            placeholder="自定义曲库 catalog.json 地址（https://...）"
            placeholderTextColor="#6F7B8B"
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
            placeholderTextColor="#6F7B8B"
            autoCapitalize="none"
            autoCorrect={false}
            focusable
          />
          <View style={styles.sourcePanelButtons}>
            <Pressable
              testID="karaoke-save-source-config"
              focusable
              onPress={() => void handleSaveSourceConfig()}
              style={({ focused }) => [styles.primarySmallButton, focused && styles.topButtonFocused]}
            >
              {({ focused }) => <Text style={[styles.primarySmallText, focused && styles.topButtonTextFocused]}>保存并刷新曲库</Text>}
            </Pressable>
            <Pressable
              focusable
              onPress={() => setShowSourcePanel(false)}
              style={({ focused }) => [styles.linkButton, focused && styles.topButtonFocused]}
            >
              {({ focused }) => <Text style={[styles.linkButtonText, focused && styles.topButtonTextFocused]}>收起</Text>}
            </Pressable>
          </View>
          {sourceConfigMsg ? <Text style={styles.sourceConfigMsg}>{sourceConfigMsg}</Text> : null}
          <Text style={styles.provenanceText} numberOfLines={2}>
            协议与曲库来源参考 GitHub：{KARAOKE_UPSTREAM.map((u) => u.repo).join(" / ")}
          </Text>
        </View>
      ) : null}

      {/* 搜索栏 */}
      <View style={styles.searchRow}>
        <View style={styles.searchInputWrap}>
          <SearchInput
            value={keyword}
            onChangeText={setKeyword}
            onSubmit={() => void runSearch(keyword)}
            onClear={() => resetToBuiltin(preferredMode)}
            placeholder="输入歌名或歌手搜卡拉OK（如：稻香 伴奏 / 张学友）"
            dense
            style={styles.searchInput}
          />
        </View>
        <Pressable
          testID="karaoke-search-button"
          focusable
          onPress={() => void runSearch(keyword)}
          style={({ focused }) => [styles.searchButton, focused && styles.topButtonFocused]}
        >
          {({ focused }) => (
            <Text style={[styles.searchButtonText, focused && styles.topButtonTextFocused]}>
              {searching ? "搜索中…" : "搜索"}
            </Text>
          )}
        </Pressable>
        <Pressable
          testID="karaoke-reset-hot-button"
          focusable
          onPress={() => resetToBuiltin(preferredMode)}
          style={({ focused }) => [styles.topButton, focused && styles.topButtonFocused]}
        >
          {({ focused }) => <Text style={[styles.topButtonText, focused && styles.topButtonTextFocused]}>精选热榜</Text>}
        </Pressable>
      </View>

      {/* 热门关键词与分类胶囊 */}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.chipsScroll}
        contentContainerStyle={styles.chipsContent}
        keyboardShouldPersistTaps="handled"
      >
        {KARAOKE_HOT_KEYWORDS.map((kw) => (
          <Pressable
            key={`hot-${kw}`}
            testID={`karaoke-hot-${kw}`}
            focusable
            onPress={() => void runSearch(kw)}
            style={({ focused }) => [styles.chip, focused && styles.chipFocused]}
          >
            {({ focused }) => <Text style={[styles.chipText, focused && styles.chipTextFocused]}>{kw}</Text>}
          </Pressable>
        ))}
      </ScrollView>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.chipsScroll}
        contentContainerStyle={styles.chipsContent}
        keyboardShouldPersistTaps="handled"
      >
        {KARAOKE_CATEGORIES.map((cat) => (
          <Pressable
            key={`cat-${cat.label}`}
            focusable
            onPress={() => void runSearch(cat.query)}
            style={({ focused }) => [styles.chipCategory, focused && styles.chipFocused]}
          >
            {({ focused }) => <Text style={[styles.chipCategoryText, focused && styles.chipTextFocused]}>{cat.label}</Text>}
          </Pressable>
        ))}
      </ScrollView>

      <Text style={styles.resultHint} numberOfLines={1}>
        {resultHint}（卡拉OK曲库已缓存/内置 {catalog.length || tracks.length} 首）
      </Text>

      {/* 歌曲列表 */}
      <FlatList
        data={tracks}
        keyExtractor={(item) => item.id}
        style={styles.list}
        contentContainerStyle={styles.listContent}
        keyboardShouldPersistTaps="handled"
        renderItem={({ item }) => (
          <SongRow item={item} preferredMode={preferredMode} onPlay={openPlayer} />
        )}
        ListEmptyComponent={
          <View style={styles.emptyBox}>
            <Text style={styles.emptyText}>
              {searching ? "正在检索卡拉OK曲库…" : "暂无匹配曲目，试试上方热门歌曲或歌手名"}
            </Text>
          </View>
        }
      />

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

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: "#0B0E13",
    paddingHorizontal: 24,
    paddingTop: 18,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 12,
    marginBottom: 8,
  },
  title: {
    color: "#FFFFFF",
    fontSize: 24,
    fontWeight: "bold",
    marginRight: "auto",
  },
  modeTabs: {
    flexDirection: "row",
    gap: 8,
  },
  tabButton: {
    paddingHorizontal: 16,
    paddingVertical: 9,
    borderRadius: 8,
    backgroundColor: "#1A212B",
    borderWidth: 2,
    borderColor: "#262F3B",
  },
  tabButtonSelected: {
    backgroundColor: "rgba(0,230,168,0.16)",
    borderColor: "#00E6A8",
  },
  tabButtonText: {
    color: "#B9C4D2",
    fontSize: 15,
    fontWeight: "600",
  },
  tabButtonTextSelected: {
    color: "#00E6A8",
  },
  healthRow: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 10,
    marginBottom: 10,
  },
  healthDot: {
    width: 9,
    height: 9,
    borderRadius: 5,
  },
  healthText: {
    color: "#B9C4D2",
    fontSize: 13,
    flexShrink: 1,
    maxWidth: "72%",
  },
  linkButton: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 6,
    backgroundColor: "#1A212B",
    borderWidth: 1,
    borderColor: "#2A3544",
  },
  linkButtonText: {
    color: "#00E6A8",
    fontSize: 13,
  },
  sourcePanel: {
    backgroundColor: "#151B24",
    borderWidth: 1,
    borderColor: "#2A3544",
    borderRadius: 10,
    padding: 12,
    marginBottom: 10,
  },
  sourcePanelTitle: {
    color: "#B9C4D2",
    fontSize: 12,
    marginBottom: 8,
  },
  sourceInput: {
    height: 40,
    borderRadius: 7,
    backgroundColor: "#0F141B",
    borderWidth: 1,
    borderColor: "#334052",
    color: "#FFFFFF",
    paddingHorizontal: 10,
    fontSize: 13,
    marginBottom: 8,
  },
  sourcePanelButtons: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  primarySmallButton: {
    backgroundColor: "rgba(0,230,168,0.18)",
    borderWidth: 1,
    borderColor: "#00E6A8",
    borderRadius: 7,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  primarySmallText: {
    color: "#00E6A8",
    fontSize: 13,
    fontWeight: "600",
  },
  sourceConfigMsg: {
    color: "#00E6A8",
    fontSize: 12,
    marginTop: 8,
  },
  provenanceText: {
    color: "#6F7B8B",
    fontSize: 11,
    marginTop: 6,
  },
  searchRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginBottom: 8,
  },
  searchInputWrap: {
    flex: 1,
  },
  searchInput: {
    flex: 1,
  },
  searchButton: {
    backgroundColor: "#00E6A8",
    paddingHorizontal: 22,
    paddingVertical: 11,
    borderRadius: 8,
    minHeight: 42,
    justifyContent: "center",
  },
  searchButtonText: {
    color: "#04201A",
    fontSize: 15,
    fontWeight: "bold",
  },
  topButton: {
    paddingHorizontal: 14,
    paddingVertical: 9,
    minHeight: 40,
    borderRadius: 8,
    backgroundColor: "#1A212B",
    borderWidth: 2,
    borderColor: "#2A3544",
    justifyContent: "center",
    alignItems: "center",
  },
  topButtonText: {
    color: "#FFFFFF",
    fontSize: 14,
    fontWeight: "500",
  },
  topButtonFocused: {
    borderColor: "#00E6A8",
    borderWidth: 2,
    backgroundColor: "#00E6A8",
  },
  topButtonTextFocused: {
    color: "#04201A",
  },
  chipsScroll: {
    flexGrow: 0,
    marginBottom: 6,
  },
  chipsContent: {
    gap: 8,
    paddingRight: 12,
  },
  chip: {
    paddingHorizontal: 13,
    paddingVertical: 7,
    borderRadius: 16,
    backgroundColor: "#1A212B",
    borderWidth: 1,
    borderColor: "#2A3544",
  },
  chipCategory: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 14,
    backgroundColor: "rgba(0,230,168,0.08)",
    borderWidth: 1,
    borderColor: "rgba(0,230,168,0.25)",
  },
  chipFocused: {
    backgroundColor: "#00E6A8",
    borderColor: "#00E6A8",
  },
  chipText: {
    color: "#ECEDEE",
    fontSize: 14,
  },
  chipCategoryText: {
    color: "#00E6A8",
    fontSize: 13,
  },
  chipTextFocused: {
    color: "#04201A",
    fontWeight: "600",
  },
  resultHint: {
    color: "#8793A5",
    fontSize: 13,
    marginTop: 2,
    marginBottom: 8,
  },
  list: {
    flex: 1,
  },
  listContent: {
    paddingBottom: 28,
  },
  songRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginBottom: 6,
  },
  songMain: {
    flex: 1,
    backgroundColor: "#151B24",
    borderWidth: 2,
    borderColor: "#1E2632",
    borderRadius: 10,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  songMainFocused: {
    borderColor: "#00E6A8",
    backgroundColor: "rgba(0,230,168,0.12)",
  },
  songTitleLine: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  songTitle: {
    color: "#FFFFFF",
    fontSize: 17,
    fontWeight: "600",
    flexShrink: 1,
  },
  songTitleFocused: {
    color: "#00E6A8",
  },
  badgeAcc: {
    fontSize: 11,
    color: "#00E6A8",
    backgroundColor: "rgba(0,230,168,0.14)",
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
    overflow: "hidden",
  },
  badgeMv: {
    fontSize: 11,
    color: "#7CC4FF",
    backgroundColor: "rgba(124,196,255,0.14)",
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
    overflow: "hidden",
  },
  songMeta: {
    color: "#8793A5",
    fontSize: 13,
    marginTop: 4,
  },
  rowActions: {
    flexDirection: "row",
    gap: 6,
  },
  miniBtn: {
    minWidth: 54,
    paddingHorizontal: 10,
    paddingVertical: 10,
    borderRadius: 8,
    backgroundColor: "#1A212B",
    borderWidth: 2,
    borderColor: "#2A3544",
    alignItems: "center",
  },
  miniBtnFocused: {
    backgroundColor: "#00E6A8",
    borderColor: "#00E6A8",
  },
  miniBtnText: {
    color: "#ECEDEE",
    fontSize: 13,
  },
  miniBtnTextFocused: {
    color: "#04201A",
    fontWeight: "bold",
  },
  emptyBox: {
    paddingVertical: 50,
    alignItems: "center",
  },
  emptyText: {
    color: "#8793A5",
    fontSize: 16,
  },
});
