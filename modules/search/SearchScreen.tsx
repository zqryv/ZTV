/**
 * 搜索页（v2.8.1 重写）。
 *
 * 旧实现的四个硬伤：
 *  1) 只调用后端聚合接口，后端要等所有采集源返回，任何一个源卡住整页都在转圈；
 *  2) 没有取消、没有超时，连续搜索时先发的请求后返回，会把新结果覆盖掉；
 *  3) 结果不排序不去重，同一部剧被多个源刷屏，用户找不到想要的；
 *  4) 搜索失败只有一句「请稍后重试」，没有源级状态，无法判断是网络问题还是源挂了。
 *
 * 新实现（参考 LibreTV / LunaTV / OrionTV 的客户端聚合思路）：
 *  - 逐源并发检索，**边搜边出结果**，源级状态实时可见（成功/空/超时/失败）；
 *  - 每次搜索前取消上一轮在途请求，彻底消除竞态；
 *  - 结果按标题相关度 + 年份排序，同源去重，同剧不同源聚在一起；
 *  - 支持「只重试失败源」、搜索历史、首字母检索、热搜榜、扫码输入。
 *
 * 输入方式仍是「系统 / 遥控器自带键盘」：搜索框整体可聚焦，
 * 遥控器 OK 会显式 focus() 到 TextInput —— 这是 TV 端唤出输入法的唯一可靠路径。
 */
import React, { useState, useRef, useEffect, useMemo, useCallback } from "react";
import {
  View,
  TextInput,
  Pressable,
  StyleSheet,
  Alert,
  Keyboard,
  TouchableOpacity,
  ScrollView,
} from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { ThemedView } from "@/components/ThemedView";
import { ThemedText } from "@/components/ThemedText";
import VideoCard from "@/components/VideoCard";
import VideoLoadingAnimation from "@/components/VideoLoadingAnimation";
import { api, SearchResult } from "@/services/api";
import { Search, QrCode, Flame, ChevronRight, X, RefreshCw, History, WifiOff } from "lucide-react-native";
import { StyledButton } from "@/components/StyledButton";
import { useRemoteControlStore } from "@/stores/remoteControlStore";
import { RemoteControlModal } from "@/components/RemoteControlModal";
import { useSettingsStore } from "@/stores/settingsStore";
import { useRouter } from "expo-router";
import { Colors } from "@/constants/Colors";
import CustomScrollView from "@/components/CustomScrollView";
import { useResponsiveLayout } from "@/hooks/useResponsiveLayout";
import { useSafeTVEventHandler } from "@/hooks/useSafeTVEventHandler";
import { useCompactLayout, CompactMetrics } from "@/utils/DesignTokens";
import { getCommonResponsiveStyles } from "@/utils/ResponsiveStyles";
import ResponsiveNavigation from "@/components/navigation/ResponsiveNavigation";
import ResponsiveHeader from "@/components/navigation/ResponsiveHeader";
import { DeviceUtils } from "@/utils/DeviceUtils";
import Logger from "@/utils/Logger";
import { HOT_SEARCH_ITEMS, HOT_LETTERS, HOT_TOP_ITEMS } from "@/constants/HotSearch";
import { matchesInitials, isInitialsQuery } from "@/utils/pinyin";
import { FocusablePressable } from "@/components/FocusablePressable";
import { AggregateResult, SourceState, retryFailedSources, searchAllSources } from "@/services/searchAggregator";

const logger = Logger.withTag("SearchScreen");
const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("");
/** 超长关键词会拖慢接口，前端先截断 */
const MAX_KEYWORD_LENGTH = 40;
const HISTORY_KEY = "ztv_search_history";
const HISTORY_LIMIT = 10;

export default function SearchScreen() {
  const [keyword, setKeyword] = useState("");
  const [results, setResults] = useState<SearchResult[]>([]);
  const [sources, setSources] = useState<SourceState[]>([]);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeLetter, setActiveLetter] = useState<string | null>(null);
  const [inputFocused, setInputFocused] = useState(false);
  const [history, setHistory] = useState<string[]>([]);
  const [searchedTerm, setSearchedTerm] = useState("");
  const textInputRef = useRef<TextInput>(null);
  /** 当前在途搜索的取消器：每次搜索前取消上一轮 */
  const abortRef = useRef<AbortController | null>(null);
  const { showModal: showRemoteModal, lastMessage, targetPage, clearMessage } = useRemoteControlStore();
  const { remoteInputEnabled } = useSettingsStore();
  const router = useRouter();

  const responsiveConfig = useResponsiveLayout();
  const commonStyles = getCommonResponsiveStyles(responsiveConfig);
  const metrics = useCompactLayout();
  const { deviceType, deviceForm, foldState, spacing, isHarmonyOS } = responsiveConfig;
  const { isWide, isTVLike } = metrics;

  /** 搜索历史（本地持久化，最多 10 条） */
  useEffect(() => {
    void (async () => {
      try {
        const raw = await AsyncStorage.getItem(HISTORY_KEY);
        if (raw) setHistory(JSON.parse(raw));
      } catch {
        /* 历史读取失败不影响搜索 */
      }
    })();
  }, []);

  const rememberHistory = useCallback(async (term: string) => {
    const next = [term, ...history.filter((item) => item !== term)].slice(0, HISTORY_LIMIT);
    setHistory(next);
    try {
      await AsyncStorage.setItem(HISTORY_KEY, JSON.stringify(next));
    } catch {
      /* ignore */
    }
  }, [history]);

  const clearHistory = useCallback(async () => {
    setHistory([]);
    try {
      await AsyncStorage.removeItem(HISTORY_KEY);
    } catch {
      /* ignore */
    }
  }, []);

  /** 页面卸载时取消在途请求，避免异步结果写回已卸载组件 */
  useEffect(() => () => abortRef.current?.abort(), []);

  useEffect(() => {
    if (lastMessage && targetPage === "search") {
      logger.debug("Received remote input:", lastMessage);
      const realMessage = lastMessage.split("_")[0];
      setKeyword(realMessage);
      void handleSearch(realMessage);
      clearMessage();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastMessage, targetPage]);

  /** 首字母建议：输入过程中按影片名或首字母匹配热搜词条 */
  const suggestions = useMemo(() => {
    const q = keyword.trim();
    if (!q) return [];
    return HOT_SEARCH_ITEMS.filter(
      (item) =>
        item.title.toLowerCase().includes(q.toLowerCase()) ||
        (isInitialsQuery(q) && matchesInitials(item.title, q)),
    ).slice(0, 8);
  }, [keyword]);

  /** 热搜列表：按选中字母筛选，未选字母时展示全部 */
  const visibleHot = useMemo(() => {
    if (!activeLetter) return HOT_SEARCH_ITEMS;
    return HOT_SEARCH_ITEMS.filter((item) => item.initials.startsWith(activeLetter));
  }, [activeLetter]);

  /**
   * 执行搜索。
   *
   * 与旧实现的关键差别：先 abort 上一轮，再开新的一轮；
   * 结果通过 onPartial 增量回填，用户不用等全部源都返回。
   */
  const handleSearch = async (searchText?: string) => {
    let term = (typeof searchText === "string" ? searchText : keyword).trim();
    if (!term) {
      Keyboard.dismiss();
      return;
    }
    // 首字母检索：纯字母输入若能匹配到影片名，就用影片名发起搜索
    if (isInitialsQuery(term)) {
      const matched = HOT_SEARCH_ITEMS.filter((item) => matchesInitials(item.title, term));
      if (matched.length > 0) {
        term = matched[0].title;
        setKeyword(term);
      }
    }
    Keyboard.dismiss();

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setLoading(true);
    setError(null);
    setResults([]);
    setSources([]);
    setProgress({ done: 0, total: 0 });
    setSearchedTerm(term);
    void rememberHistory(term);

    try {
      const result: AggregateResult = await searchAllSources(term, {
        signal: controller.signal,
        onPartial: (partial) => {
          if (controller.signal.aborted) return;
          setResults(partial.items);
          setSources(partial.sources);
          setProgress({ done: partial.done, total: partial.total });
        },
      });
      if (controller.signal.aborted) return;
      setResults(result.items);
      setSources(result.sources);
      setProgress({ done: result.done, total: result.total });
      if (result.items.length === 0) setError("没有找到相关内容");
    } catch (err) {
      if (controller.signal.aborted) return;
      logger.info("Search failed:", err);
      setError(err instanceof Error ? err.message : "搜索失败，请稍后重试。");
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  };

  /** 只重试失败 / 超时的源，把结果并入现有列表 */
  const handleRetryFailed = useCallback(async () => {
    const failed = sources.filter((s) => s.status === "error" || s.status === "timeout");
    if (failed.length === 0 || !searchedTerm) return;
    setLoading(true);
    try {
      const more = await retryFailedSources(searchedTerm, failed);
      if (more.length > 0) {
        setResults((prev) => {
          const seen = new Set(prev.map((item) => `${item.source}:${item.id}`));
          return [...prev, ...more.filter((item) => !seen.has(`${item.source}:${item.id}`))];
        });
      }
      setSources((prev) =>
        prev.map((state) =>
          failed.some((f) => f.key === state.key)
            ? { ...state, status: more.length > 0 ? "ok" : "empty", count: more.length }
            : state,
        ),
      );
    } catch (err) {
      logger.info("retryFailedSources failed:", err);
    } finally {
      setLoading(false);
    }
  }, [sources, searchedTerm]);

  const onSearchPress = () => void handleSearch();

  /** 点击热搜 / 建议 / 历史：直接把片名填入并发起搜索 */
  const quickSearch = (title: string) => {
    setKeyword(title);
    setActiveLetter(null);
    void handleSearch(title);
  };

  /** 清空：正文、结果、错误、字母筛选一次性复位 */
  const handleClear = () => {
    abortRef.current?.abort();
    setKeyword("");
    setResults([]);
    setSources([]);
    setProgress({ done: 0, total: 0 });
    setError(null);
    setActiveLetter(null);
    setLoading(false);
    setSearchedTerm("");
  };

  /**
   * 遥控器 OK / 点击输入框任意位置 → 显式 focus。
   * Android TV 上方向键聚焦 TextInput 只是「有焦点」，不会进入编辑态，
   * 只有显式 focus() 才会触发输入法。
   */
  const activateInput = useCallback(() => {
    textInputRef.current?.focus();
  }, []);

  const handleQrPress = () => {
    if (!remoteInputEnabled) {
      Alert.alert("远程输入未启用", "请先在设置页面中启用远程输入功能", [
        { text: "取消", style: "cancel" },
        { text: "去设置", onPress: () => router.push("/settings") },
      ]);
      return;
    }
    showRemoteModal("search");
  };

  /** 返回键：输入框还在编辑态时先收键盘，再按一次才退出页面 */
  const handleTVEvent = useCallback(
    (event: any) => {
      if (event?.eventType !== "back") return;
      if (inputFocused) {
        Keyboard.dismiss();
        textInputRef.current?.blur();
        return;
      }
      router.back();
    },
    [inputFocused, router],
  );
  useSafeTVEventHandler(handleTVEvent);

  const renderItem = ({ item }: { item: SearchResult; index: number }) => (
    <VideoCard
      id={item.id.toString()}
      source={item.source}
      title={item.title}
      poster={item.poster}
      year={item.year}
      sourceName={item.source_name}
      api={api}
    />
  );

  const dyn = useMemo(() => createStyles(metrics, spacing), [metrics, spacing]);
  const hasResults = results.length > 0;
  const formLabel = DeviceUtils.getFormLabel(deviceForm ?? DeviceUtils.getDeviceForm());
  const failedCount = sources.filter((s) => s.status === "error" || s.status === "timeout").length;
  const okCount = sources.filter((s) => s.status === "ok").length;

  // ── 搜索框 ──────────────────────────────────────────────────────────────
  const searchRow = (
    <View style={dyn.searchContainer}>
      <Pressable
        onPress={activateInput}
        accessibilityLabel="搜索输入框，按 OK 开始输入"
        style={[
          dyn.inputContainer,
          {
            borderColor: inputFocused ? Colors.brand.accent : Colors.surface.border,
            borderWidth: inputFocused ? Math.max(2, metrics.focusBorderWidth) : 1,
            backgroundColor: inputFocused ? "rgba(0,230,168,0.10)" : Colors.surface.overlay,
          },
        ]}
      >
        <Search size={metrics.body + 2} color={Colors.brand.accent} />
        <TextInput
          ref={textInputRef}
          style={dyn.input}
          placeholder="输入片名或首字母（如 庆余年 / QYN）"
          placeholderTextColor="#888"
          value={keyword}
          onChangeText={(text) => setKeyword(text.slice(0, MAX_KEYWORD_LENGTH))}
          onSubmitEditing={onSearchPress}
          onFocus={() => setInputFocused(true)}
          onBlur={() => setInputFocused(false)}
          returnKeyType="search"
          autoCapitalize="none"
          autoCorrect={false}
          blurOnSubmit={false}
          editable
          focusable
          showSoftInputOnFocus
          accessibilityLabel="搜索关键词"
        />
        {keyword.length > 0 && (
          <TouchableOpacity
            onPress={handleClear}
            accessibilityLabel="清空输入"
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            style={dyn.clearBtn}
          >
            <X size={metrics.body} color={Colors.text.tertiary} />
          </TouchableOpacity>
        )}
      </Pressable>

      <StyledButton style={dyn.iconSquare} onPress={onSearchPress}>
        <Search size={metrics.body + 4} color="white" />
      </StyledButton>
      {deviceType !== "mobile" && (
        <StyledButton style={dyn.iconSquare} onPress={handleQrPress}>
          <QrCode size={metrics.body + 4} color="white" />
        </StyledButton>
      )}
    </View>
  );

  /** 源级状态条：让用户看到「搜了几个源、几个成功、几个超时」 */
  const sourceBar =
    sources.length > 0 ? (
      <View style={dyn.sourceBar}>
        <View style={dyn.sourceSummary}>
          <ThemedText style={dyn.sourceSummaryText}>
            {`${okCount}/${sources.length} 源有结果 · 共 ${results.length} 部`}
          </ThemedText>
          {loading && (
            <ThemedText style={dyn.sourceProgress}>
              {progress.total > 0 ? `搜索中 ${progress.done}/${progress.total}` : "搜索中…"}
            </ThemedText>
          )}
          {failedCount > 0 && !loading && (
            <TouchableOpacity onPress={() => void handleRetryFailed()} style={dyn.retryChip} activeOpacity={0.75}>
              <RefreshCw size={11} color="#FFB86B" />
              <ThemedText style={dyn.retryChipText}>{`重试 ${failedCount} 个失败源`}</ThemedText>
            </TouchableOpacity>
          )}
        </View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={dyn.sourceChips}>
          {sources.map((s) => (
            <View
              key={s.key}
              style={[
                dyn.sourceChip,
                s.status === "ok" && dyn.sourceChipOk,
                (s.status === "error" || s.status === "timeout") && dyn.sourceChipFail,
              ]}
            >
              <ThemedText style={dyn.sourceChipText} numberOfLines={1}>
                {`${s.name}${s.status === "ok" ? ` ${s.count}` : s.status === "pending" ? " …" : s.status === "empty" ? " 空" : " ×"}`}
              </ThemedText>
            </View>
          ))}
        </ScrollView>
      </View>
    ) : null;

  const suggestionBox =
    suggestions.length > 0 ? (
      <View style={dyn.suggestBox}>
        <ThemedText style={dyn.suggestLabel}>匹配影片 · 点击直接搜索</ThemedText>
        <ScrollView horizontal showsHorizontalScrollIndicator={false}>
          {suggestions.map((item) => (
            <FocusablePressable key={item.title} style={dyn.suggestChip} onPress={() => quickSearch(item.title)}>
              <ThemedText style={dyn.suggestChipText}>{item.title}</ThemedText>
              <ThemedText style={dyn.suggestInitials}>{item.initials}</ThemedText>
            </FocusablePressable>
          ))}
        </ScrollView>
      </View>
    ) : null;

  /** 搜索历史 */
  const historyBox =
    history.length > 0 ? (
      <View style={dyn.historyBox}>
        <View style={dyn.historyHeader}>
          <History size={12} color={Colors.brand.accent} />
          <ThemedText style={dyn.suggestLabel}>搜索历史</ThemedText>
          <TouchableOpacity onPress={() => void clearHistory()} style={dyn.historyClear}>
            <ThemedText style={dyn.historyClearText}>清空</ThemedText>
          </TouchableOpacity>
        </View>
        <View style={dyn.historyRow}>
          {history.map((item) => (
            <FocusablePressable key={item} style={dyn.historyChip} onPress={() => quickSearch(item)}>
              <ThemedText style={dyn.historyChipText} numberOfLines={1}>
                {item}
              </ThemedText>
            </FocusablePressable>
          ))}
        </View>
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
      {searchRow}
      <View style={dyn.metaRow}>
        <ThemedText style={dyn.formText} numberOfLines={1}>
          {`${formLabel}${foldState !== "single" ? ` · ${foldState}` : ""}${isHarmonyOS ? " · 鸿蒙" : ""} · ${metrics.width}px`}
        </ThemedText>
        <ThemedText style={dyn.keyboardHint}>{isTVLike ? "按 OK 唤出输入法" : "点击搜索框即可输入"}</ThemedText>
      </View>
      {suggestionBox}
      {!hasResults && historyBox}
      {!isWide && (
        <View style={dyn.hotWordsRow}>
          {HOT_TOP_ITEMS.slice(0, 3).map((item) => (
            <FocusablePressable key={item.title} style={dyn.hotWordChip} onPress={() => quickSearch(item.title)}>
              <ThemedText style={dyn.hotWordText} numberOfLines={1}>
                {`热门: ${item.title}`}
              </ThemedText>
            </FocusablePressable>
          ))}
        </View>
      )}
    </ScrollView>
  );

  // ── 右栏：热搜 TOP5 + 结果 / 完整榜单 + 猜你想搜 ─────────────────────────
  const topFive = (
    <View style={dyn.topSection}>
      <View style={dyn.sectionHeader}>
        <Flame size={metrics.body + 3} color={Colors.brand.live} />
        <ThemedText style={dyn.sectionTitle}>热搜影视榜</ThemedText>
        <ThemedText style={dyn.sectionHint}>TOP 10 · 共 {HOT_SEARCH_ITEMS.length} 条</ThemedText>
      </View>
      <View style={dyn.topGrid}>
        {HOT_TOP_ITEMS.slice(0, 5).map((item) => (
          <FocusablePressable key={`top-${item.title}`} style={dyn.topItem} onPress={() => quickSearch(item.title)}>
            <ThemedText style={[dyn.topRank, item.rank <= 3 && dyn.topRankHot]}>
              {String(item.rank).padStart(2, "0")}
            </ThemedText>
            <ThemedText style={dyn.topName} numberOfLines={1}>
              {item.title}
            </ThemedText>
          </FocusablePressable>
        ))}
      </View>
    </View>
  );

  const fullHotList = (
    <ScrollView style={dyn.scrollPanel} contentContainerStyle={dyn.scrollContent} showsVerticalScrollIndicator={false}>
      <View style={dyn.letterRow}>
        <FocusablePressable
          onPress={() => setActiveLetter(null)}
          style={[dyn.letterChip, !activeLetter && dyn.letterChipActive]}
        >
          <ThemedText style={[dyn.letterText, !activeLetter && dyn.letterTextActive]}>全部</ThemedText>
        </FocusablePressable>
        {LETTERS.map((letter) => {
          const available = HOT_LETTERS.includes(letter);
          const active = activeLetter === letter;
          return (
            <FocusablePressable
              key={letter}
              disabled={!available}
              onPress={() => setActiveLetter(active ? null : letter)}
              style={[dyn.letterChip, active && dyn.letterChipActive, !available && dyn.letterChipDisabled]}
            >
              <ThemedText style={[dyn.letterText, active && dyn.letterTextActive]}>{letter}</ThemedText>
            </FocusablePressable>
          );
        })}
      </View>
      {activeLetter && (
        <ThemedText style={dyn.filterHint}>
          正在按首字母「{activeLetter}」筛选 · 共 {visibleHot.length} 条
        </ThemedText>
      )}
      <View style={dyn.hotList}>
        {visibleHot.map((item, idx) => (
          <FocusablePressable key={item.title} style={dyn.hotItem} onPress={() => quickSearch(item.title)}>
            <ThemedText style={[dyn.hotRank, item.rank <= 3 && dyn.hotRankTop]}>
              {String(idx + 1).padStart(2, "0")}
            </ThemedText>
            <View style={dyn.hotItemBody}>
              <ThemedText style={dyn.hotName} numberOfLines={1}>
                {item.title}
              </ThemedText>
              <ThemedText style={dyn.hotInitials}>首字母 {item.initials}</ThemedText>
            </View>
            {item.tag && (
              <View style={dyn.hotTag}>
                <ThemedText style={dyn.hotTagText}>{item.tag}</ThemedText>
              </View>
            )}
            <ChevronRight size={14} color={Colors.text.tertiary} />
          </FocusablePressable>
        ))}
      </View>
    </ScrollView>
  );

  const resultPanel = loading && !hasResults ? (
    <VideoLoadingAnimation showProgressBar={false} />
  ) : hasResults ? (
    <CustomScrollView data={results} renderItem={renderItem} loading={loading} error={null} emptyMessage="输入关键词开始搜索" />
  ) : error ? (
    <View style={dyn.placeholder}>
      <WifiOff size={metrics.body + 10} color="#FFB86B" />
      <ThemedText style={dyn.errorText}>{error}</ThemedText>
      <ThemedText style={dyn.placeholderHint}>可点击热搜词条，或重新输入关键词</ThemedText>
      {searchedTerm.length > 0 && (
        <StyledButton
          text="重新搜索"
          variant="primary"
          onPress={() => void handleSearch(searchedTerm)}
          style={dyn.retryButton}
          textStyle={dyn.pillText}
        />
      )}
    </View>
  ) : (
    fullHotList
  );

  const guessChips = (
    <View style={dyn.guessSection}>
      <ThemedText style={dyn.guessTitle}>猜你想搜 · 热门搜索词</ThemedText>
      <View style={dyn.guessRow}>
        {HOT_TOP_ITEMS.slice(3, 13).map((item) => (
          <FocusablePressable key={`guess-${item.title}`} style={dyn.guessChip} onPress={() => quickSearch(item.title)}>
            <ThemedText style={dyn.guessChipText} numberOfLines={1}>
              {item.title}
            </ThemedText>
          </FocusablePressable>
        ))}
      </View>
    </View>
  );

  const rightColumn = (
    <View style={[dyn.rightColumn, isWide && dyn.rightColumnWide]}>
      {isWide && topFive}
      <View style={dyn.resultHeadingRow}>
        <ThemedText style={dyn.resultHeading}>
          {hasResults ? `搜索结果 · ${searchedTerm || keyword || "关键词"}` : "完整榜单 · 点击即搜"}
        </ThemedText>
        {hasResults && <ThemedText style={dyn.sectionHint}>找到 {results.length} 部</ThemedText>}
      </View>
      {sourceBar}
      <View style={dyn.mainPanel}>{resultPanel}</View>
      {guessChips}
    </View>
  );

  const content = (
    <ThemedView style={[commonStyles.container, dyn.container]}>
      <View style={dyn.pageHeader}>
        <View style={dyn.pageTitleText}>
          <ThemedText style={dyn.pageTitle}>搜索</ThemedText>
          <ThemedText style={dyn.pageSubtitle} numberOfLines={1}>
            多源聚合 · 边搜边出{isTVLike ? " · 遥控器或手机扫码输入" : ""}
          </ThemedText>
        </View>
        {deviceType === "mobile" && (
          <TouchableOpacity onPress={handleQrPress} style={dyn.qrChip} activeOpacity={0.7}>
            <QrCode size={14} color={Colors.brand.accent} />
            <ThemedText style={dyn.qrChipText}>手机扫码输入</ThemedText>
          </TouchableOpacity>
        )}
      </View>
      <View style={[dyn.columns, isWide && dyn.columnsWide]}>
        {leftColumn}
        {rightColumn}
      </View>
      <RemoteControlModal />
    </ThemedView>
  );

  if (deviceType === "tv") return content;

  return (
    <ResponsiveNavigation>
      <ResponsiveHeader title="搜索" showBackButton />
      {content}
    </ResponsiveNavigation>
  );
}

const createStyles = (m: CompactMetrics, spacing: number) => {
  const minTouch = DeviceUtils.getMinTouchTargetSize();

  return StyleSheet.create({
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
      gap: m.gap,
      marginTop: m.isTVLike ? m.gap : m.gap / 2,
      marginBottom: m.gap,
    },
    pageTitleText: { flexShrink: 1 },
    pageTitle: { fontSize: m.pageTitle, fontWeight: "bold" },
    pageSubtitle: { fontSize: m.caption, color: Colors.text.tertiary, marginTop: 2 },
    qrChip: {
      flexDirection: "row",
      alignItems: "center",
      gap: 5,
      paddingHorizontal: 10,
      paddingVertical: 6,
      borderRadius: 16,
      backgroundColor: Colors.surface.overlay,
      borderWidth: 1,
      borderColor: Colors.surface.border,
    },
    qrChipText: { fontSize: m.caption, color: Colors.brand.accent },

    columns: { flex: 1, flexDirection: "column", minHeight: 0 },
    columnsWide: { flexDirection: "row", gap: m.gap * 1.5 },
    leftColumn: { flexShrink: 0, maxHeight: m.contentHeight },
    leftColumnWide: { width: m.leftWidth, flexShrink: 0, maxHeight: m.contentHeight },
    leftColumnContent: { flexGrow: 1, paddingBottom: m.gap },
    rightColumn: { flex: 1, minWidth: 0, minHeight: 0, maxHeight: m.contentHeight, marginTop: m.gap },
    rightColumnWide: { flex: 1, marginTop: 0 },

    searchContainer: { flexDirection: "row", alignItems: "center", gap: m.gapSm, marginBottom: m.gapSm },
    inputContainer: {
      flex: 1,
      height: Math.max(minTouch, m.headerHeight),
      borderRadius: m.radiusSm,
      flexDirection: "row",
      alignItems: "center",
      paddingHorizontal: 10,
      gap: 6,
    },
    input: { flex: 1, color: "white", fontSize: m.body, height: "100%" },
    clearBtn: {
      padding: 4,
      minWidth: Math.round(m.minTouchTarget * 0.7),
      minHeight: Math.round(m.minTouchTarget * 0.7),
      alignItems: "center",
      justifyContent: "center",
    },
    iconSquare: {
      width: Math.max(m.minTouchTarget, m.headerHeight),
      height: Math.max(m.minTouchTarget, m.headerHeight),
      justifyContent: "center",
      alignItems: "center",
      borderRadius: m.radiusSm,
      backgroundColor: Colors.brand.accent,
    },
    metaRow: {
      flexDirection: "row",
      justifyContent: "space-between",
      alignItems: "center",
      gap: 8,
      marginBottom: 2,
    },
    formText: { fontSize: m.caption, color: Colors.text.tertiary, flex: 1 },
    keyboardHint: { fontSize: m.caption, color: Colors.brand.accent },
    suggestBox: { marginTop: m.gapSm },
    suggestLabel: { fontSize: m.caption, color: Colors.brand.accent, marginBottom: 6 },
    suggestChip: {
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: m.radiusSm,
      backgroundColor: Colors.surface.raised,
      borderWidth: 1,
      borderColor: "rgba(0,230,168,0.35)",
      marginRight: 6,
    },
    suggestChipText: { fontSize: m.body, fontWeight: "600" },
    suggestInitials: { fontSize: m.caption, color: Colors.brand.accent },

    historyBox: { marginTop: m.gap },
    historyHeader: { flexDirection: "row", alignItems: "center", gap: 5, marginBottom: 6 },
    historyClear: { marginLeft: "auto", paddingHorizontal: 6, paddingVertical: 2 },
    historyClearText: { fontSize: m.caption, color: Colors.text.tertiary },
    historyRow: { flexDirection: "row", flexWrap: "wrap", gap: m.gapSm },
    historyChip: {
      maxWidth: "100%",
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: m.radiusSm,
      backgroundColor: Colors.surface.overlay,
      borderWidth: 1,
      borderColor: Colors.surface.border,
    },
    historyChipText: { fontSize: m.caption + 1, color: Colors.text.secondary },

    hotWordsRow: { flexDirection: "row", flexWrap: "wrap", gap: m.gapSm, marginTop: m.gapSm },
    hotWordChip: {
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: m.radiusSm,
      backgroundColor: Colors.surface.overlay,
      borderWidth: 1,
      borderColor: Colors.surface.border,
    },
    hotWordText: { fontSize: m.caption, color: Colors.text.secondary },

    topSection: { marginBottom: m.gap },
    sectionHeader: { flexDirection: "row", alignItems: "center", gap: 7, marginBottom: m.gapSm },
    sectionTitle: { fontSize: m.sectionTitle, fontWeight: "bold" },
    sectionHint: { fontSize: m.caption, color: Colors.text.tertiary, marginLeft: "auto" },
    topGrid: { flexDirection: "row", gap: m.gapSm },
    topItem: {
      flex: 1,
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
      paddingHorizontal: 9,
      paddingVertical: m.gapSm,
      borderRadius: m.radiusSm,
      backgroundColor: Colors.surface.raised,
      borderWidth: 1,
      borderColor: Colors.surface.border,
    },
    topRank: { fontSize: m.caption + 1, fontWeight: "800", color: Colors.text.tertiary, minWidth: 18 },
    topRankHot: { color: Colors.brand.live },
    topName: { flex: 1, fontSize: m.caption + 1, fontWeight: "600" },

    resultHeadingRow: { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: m.gapSm },
    resultHeading: { fontSize: m.body + 1, fontWeight: "700" },

    sourceBar: { marginBottom: m.gapSm, gap: 5 },
    sourceSummary: { flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" },
    sourceSummaryText: { fontSize: m.caption, color: Colors.text.secondary },
    sourceProgress: { fontSize: m.caption, color: Colors.brand.accent },
    retryChip: {
      flexDirection: "row",
      alignItems: "center",
      gap: 4,
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: 10,
      backgroundColor: "rgba(255,184,107,0.12)",
      borderWidth: 1,
      borderColor: "rgba(255,184,107,0.32)",
    },
    retryChipText: { fontSize: m.caption, color: "#FFB86B" },
    sourceChips: { flexGrow: 0 },
    sourceChip: {
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: 9,
      marginRight: 5,
      backgroundColor: Colors.surface.raised,
      borderWidth: 1,
      borderColor: Colors.surface.border,
    },
    sourceChipOk: { borderColor: "rgba(0,230,168,0.35)" },
    sourceChipFail: { borderColor: "rgba(255,184,107,0.35)" },
    sourceChipText: { fontSize: m.caption - 1, color: Colors.text.tertiary },

    mainPanel: { flex: 1, minHeight: 0 },
    scrollPanel: { flex: 1 },
    scrollContent: { paddingBottom: m.gap },
    letterRow: { flexDirection: "row", flexWrap: "wrap", gap: 4, marginBottom: m.gapSm },
    letterChip: {
      minWidth: m.isTVLike ? 32 : 24,
      height: Math.max(m.isTVLike ? 30 : 24, Math.round(m.minTouchTarget * 0.65)),
      paddingHorizontal: 5,
      borderRadius: m.radiusSm - 2,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: Colors.surface.raised,
      borderWidth: 1,
      borderColor: Colors.surface.border,
    },
    letterChipActive: { backgroundColor: Colors.brand.accent, borderColor: Colors.brand.accent },
    letterChipDisabled: { opacity: 0.3 },
    letterText: { fontSize: m.caption, fontWeight: "600" },
    letterTextActive: { color: Colors.brand.onAccent },
    filterHint: { fontSize: m.caption, color: Colors.text.tertiary, marginBottom: 6 },
    hotList: { flexDirection: m.isWide ? "row" : "column", flexWrap: m.isWide ? "wrap" : "nowrap", gap: m.gapSm },
    hotItem: {
      width: m.isWide ? "49%" : "100%",
      flexDirection: "row",
      alignItems: "center",
      minHeight: Math.round(m.minTouchTarget * 0.8),
      paddingVertical: m.gapSm,
      paddingHorizontal: 10,
      borderRadius: m.radiusSm,
      backgroundColor: Colors.surface.raised,
      borderWidth: 1,
      borderColor: Colors.surface.border,
      gap: 8,
    },
    hotRank: { fontSize: m.body, fontWeight: "700", color: Colors.text.tertiary, minWidth: 22 },
    hotRankTop: { color: Colors.brand.live },
    hotItemBody: { flex: 1, minWidth: 0 },
    hotName: { fontSize: m.body, fontWeight: "600" },
    hotInitials: { fontSize: m.caption, color: Colors.text.tertiary, marginTop: 1 },
    hotTag: {
      paddingHorizontal: 6,
      paddingVertical: 2,
      borderRadius: 8,
      backgroundColor: "rgba(255,59,71,0.15)",
      borderWidth: 1,
      borderColor: "rgba(255,59,71,0.4)",
    },
    hotTagText: { fontSize: m.caption, color: Colors.brand.live },
    placeholder: { flex: 1, gap: 8, justifyContent: "center", alignItems: "center" },
    placeholderHint: { fontSize: m.caption, color: Colors.text.tertiary, textAlign: "center", paddingHorizontal: 12 },
    errorText: { color: "#ff6b6b", fontSize: m.body, textAlign: "center" },
    retryButton: { marginTop: 6, borderRadius: 18, paddingHorizontal: 16 },
    pillText: { fontSize: m.caption + 1 },

    guessSection: { marginTop: m.gap },
    guessTitle: { fontSize: m.body + 1, fontWeight: "700", marginBottom: m.gapSm },
    guessRow: { flexDirection: "row", flexWrap: "wrap", gap: m.gapSm },
    guessChip: {
      minHeight: Math.round(m.minTouchTarget * 0.7),
      justifyContent: "center",
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: 18,
      backgroundColor: Colors.surface.raised,
      borderWidth: 1,
      borderColor: Colors.surface.border,
    },
    guessChipText: { fontSize: m.caption + 1, color: Colors.text.secondary },
  });
};
