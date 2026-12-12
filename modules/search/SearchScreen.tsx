/**
 * 搜索页（v2.8.1 重写 · 全新交互）。
 *
 * ── 为什么推倒重来 ────────────────────────────────────────────────────────
 * 上一版虽然加了并发与增量渲染，但**结果展示仍是平铺的**：多源聚合后同一部剧
 * 会在十几个源里各出现一次，用户看到一整屏重复海报，真正想要的那部被挤到
 * 第二屏之外。同时「热搜 / 历史 / 建议」三条信息带与「源状态」混在一起，
 * 界面既长又难扫读，遥控器焦点要穿过七八个区域才能到结果。
 *
 * ── 新交互（三段式，一屏解决） ───────────────────────────────────────────
 *   ① 顶部输入条：输入框 + 搜索按钮 + 扫码输入，始终可见、始终可聚焦；
 *   ② 左侧「探索栏」：搜索历史 / 匹配建议 / 编辑精选榜，只在未搜索时占位；
 *   ③ 右侧「结果区」：**一部片一张卡**（合并多源，角标显示「N 源」），
 *      顶部一行源状态（成功/空/超时/失败）+「重试失败源」。
 *
 * 与旧版的三处关键差别：
 *   - **按剧合并**：`grouping.ts` 把同名片合成一张卡，角标「N 源」，
 *     点击进入详情页再换源播放。结果从「几十条重复」变成「十几部片」。
 *   - **默认不刷屏**：结果区使用固定高度网格，滚动发生在结果区内部，
 *     顶部输入条与源状态条永远固定，遥控器不需要反复上下穿越长页面。
 *   - **空态即引导**：未搜索时右栏是完整榜单，左栏是历史与建议，
 *     不需要先打一个字才知道能搜什么。
 *
 * 输入方式仍是「系统 / 遥控器自带键盘」：搜索框整体可聚焦，遥控器 OK
 * 显式 `focus()` 到 TextInput —— 这是 TV 端唤出输入法的唯一可靠路径。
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
  FlatList,
} from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { ThemedView } from "@/components/ThemedView";
import { ThemedText } from "@/components/ThemedText";
import { api } from "@/services/api";
import {
  Search,
  QrCode,
  Flame,
  X,
  RefreshCw,
  History,
  WifiOff,
  Layers,
  Play,
  CornerDownLeft,
} from "lucide-react-native";
import { StyledButton } from "@/components/StyledButton";
import { useRemoteControlStore } from "@/stores/remoteControlStore";
import { RemoteControlModal } from "@/components/RemoteControlModal";
import { useSettingsStore } from "@/stores/settingsStore";
import { useRouter } from "expo-router";
import { Colors } from "@/constants/Colors";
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
import PosterImage from "@/components/PosterImage";
import { AggregateResult, SourceState, retryFailedSources, searchAllSources } from "@/services/searchAggregator";
import { TitleGroup, groupResults, summarizeGroups } from "./grouping";

const logger = Logger.withTag("SearchScreen");
const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("");
/** 超长关键词会拖慢接口，前端先截断 */
const MAX_KEYWORD_LENGTH = 40;
const HISTORY_KEY = "ztv_search_history";
const HISTORY_LIMIT = 8;

export default function SearchScreen() {
  const [keyword, setKeyword] = useState("");
  const [groups, setGroups] = useState<TitleGroup[]>([]);
  const [sources, setSources] = useState<SourceState[]>([]);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeLetter, setActiveLetter] = useState<string | null>(null);
  const [inputFocused, setInputFocused] = useState(false);
  const [history, setHistory] = useState<string[]>([]);
  const [searchedTerm, setSearchedTerm] = useState("");
  /** 当前展开的剧集（点卡后展开源列表，二次点击再进详情） */
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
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

  /** 搜索历史（本地持久化） */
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

  const rememberHistory = useCallback(
    async (term: string) => {
      const next = [term, ...history.filter((item) => item !== term)].slice(0, HISTORY_LIMIT);
      setHistory(next);
      try {
        await AsyncStorage.setItem(HISTORY_KEY, JSON.stringify(next));
      } catch {
        /* ignore */
      }
    },
    [history],
  );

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

  /** 手机扫码 / 远程输入回填 */
  useEffect(() => {
    if (lastMessage && targetPage === "search") {
      const realMessage = lastMessage.split("_")[0];
      setKeyword(realMessage);
      void handleSearch(realMessage);
      clearMessage();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastMessage, targetPage]);

  /** 匹配建议：输入过程中按片名或首字母匹配热搜词条 */
  const suggestions = useMemo(() => {
    const q = keyword.trim();
    if (!q) return [];
    return HOT_SEARCH_ITEMS.filter(
      (item) =>
        item.title.toLowerCase().includes(q.toLowerCase()) ||
        (isInitialsQuery(q) && matchesInitials(item.title, q)),
    ).slice(0, 6);
  }, [keyword]);

  /** 榜单：按选中字母筛选，未选字母时展示全部 */
  const visibleHot = useMemo(() => {
    if (!activeLetter) return HOT_SEARCH_ITEMS;
    return HOT_SEARCH_ITEMS.filter((item) => item.initials.startsWith(activeLetter));
  }, [activeLetter]);

  /**
   * 执行搜索。
   * 先 abort 上一轮再开新的一轮；结果通过 onPartial 增量回填并即时分组，
   * 因此用户能看着「结果数从 2 部涨到 15 部」，而不是干等。
   */
  const handleSearch = async (searchText?: string) => {
    let term = (typeof searchText === "string" ? searchText : keyword).trim();
    if (!term) {
      Keyboard.dismiss();
      return;
    }
    // 首字母检索：纯字母输入若能匹配到片名，就用片名发起搜索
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
    setGroups([]);
    setSources([]);
    setProgress({ done: 0, total: 0 });
    setSearchedTerm(term);
    setExpandedKey(null);
    void rememberHistory(term);

    try {
      const result: AggregateResult = await searchAllSources(term, {
        signal: controller.signal,
        onPartial: (partial) => {
          if (controller.signal.aborted) return;
          // 每次增量都重新分组：同名片会在后续源返回后自动合并、源数增加
          setGroups(groupResults(partial.items, term));
          setSources(partial.sources);
          setProgress({ done: partial.done, total: partial.total });
        },
      });
      if (controller.signal.aborted) return;
      setGroups(groupResults(result.items, term));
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

  /** 只重试失败 / 超时的源，把结果并入并按剧重新分组 */
  const handleRetryFailed = useCallback(async () => {
    const failed = sources.filter((s) => s.status === "error" || s.status === "timeout");
    if (failed.length === 0 || !searchedTerm) return;
    setLoading(true);
    try {
      const more = await retryFailedSources(searchedTerm, failed);
      if (more.length > 0) {
        // 从当前分组里摊平回条目，与新增结果合并后重新分组，保证角标同步更新
        setGroups((prev) => groupResults([...prev.flatMap((g) => g.items), ...more], searchedTerm));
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

  /** 点热搜 / 建议 / 历史：填入并发起搜索 */
  const quickSearch = (title: string) => {
    setKeyword(title);
    setActiveLetter(null);
    void handleSearch(title);
  };

  /** 清空：正文、结果、错误、字母筛选一次性复位 */
  const handleClear = () => {
    abortRef.current?.abort();
    setKeyword("");
    setGroups([]);
    setSources([]);
    setProgress({ done: 0, total: 0 });
    setError(null);
    setActiveLetter(null);
    setLoading(false);
    setSearchedTerm("");
    setExpandedKey(null);
  };

  /** 遥控器 OK / 点击输入框 → 显式 focus（TV 端唤出输入法的唯一可靠路径） */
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
      if (expandedKey) {
        setExpandedKey(null);
        return;
      }
      if (inputFocused) {
        Keyboard.dismiss();
        textInputRef.current?.blur();
        return;
      }
      router.back();
    },
    [inputFocused, expandedKey, router],
  );
  useSafeTVEventHandler(handleTVEvent);

  const dyn = useMemo(() => createStyles(metrics, spacing), [metrics, spacing]);
  const hasResults = groups.length > 0;
  const formLabel = DeviceUtils.getFormLabel(deviceForm ?? DeviceUtils.getDeviceForm());
  const failedCount = sources.filter((s) => s.status === "error" || s.status === "timeout").length;
  const okCount = sources.filter((s) => s.status === "ok").length;
  const summary = useMemo(() => summarizeGroups(groups), [groups]);

  /** 进入详情：detail 会自行拉全部源，因此这里只需带主条目的源与标题 */
  const openDetail = useCallback(
    (group: TitleGroup, sourceKey?: string) => {
      const target = sourceKey
        ? group.items.find((item) => item.source === sourceKey) ?? group.primary
        : group.primary;
      router.push({
        pathname: "/detail",
        params: { source: target.source, q: target.title, id: String(target.id) },
      });
    },
    [router],
  );

  /** 卡片点击语义：单源直接进详情；多源先展开源列表（二次选择） */
  const onCardPress = useCallback(
    (group: TitleGroup) => {
      if (group.items.length <= 1) {
        openDetail(group);
        return;
      }
      setExpandedKey((prev) => (prev === group.key ? null : group.key));
    },
    [openDetail],
  );

  // ── ① 顶部输入条（始终可见） ─────────────────────────────────────────────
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

      <FocusablePressable style={dyn.searchBtn} onPress={onSearchPress} accessibilityLabel="开始搜索">
        <Search size={metrics.body + 2} color={Colors.brand.onAccent} />
      </FocusablePressable>
      {deviceType !== "mobile" && (
        <FocusablePressable style={dyn.iconBtn} onPress={handleQrPress} accessibilityLabel="手机扫码输入">
          <QrCode size={metrics.body + 2} color={Colors.text.primary} />
        </FocusablePressable>
      )}
    </View>
  );

  /** 源状态条：一行讲清「搜了几个源 / 几个有结果 / 几个失败 + 重试」 */
  const sourceBar =
    sources.length > 0 ? (
      <View style={dyn.sourceBar}>
        <View style={dyn.sourceSummary}>
          <Layers size={metrics.caption + 1} color={Colors.brand.accent} />
          <ThemedText style={dyn.sourceSummaryText}>
            {`${okCount}/${sources.length} 源有结果 · ${summary.titles} 部`}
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
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={dyn.sourceChips}>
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
                {`${s.name}${
                  s.status === "ok"
                    ? ` ${s.count}`
                    : s.status === "pending"
                      ? " …"
                      : s.status === "empty"
                        ? " 空"
                        : " ×"
                }`}
              </ThemedText>
            </View>
          ))}
        </ScrollView>
      </View>
    ) : null;

  // ── ② 左栏：探索（历史 / 建议 / 榜单索引） ──────────────────────────────
  const suggestionBox =
    suggestions.length > 0 ? (
      <View style={dyn.panel}>
        <View style={dyn.panelHeader}>
          <CornerDownLeft size={metrics.caption + 1} color={Colors.brand.accent} />
          <ThemedText style={dyn.panelTitle}>匹配影片</ThemedText>
        </View>
        {suggestions.map((item) => (
          <FocusablePressable key={item.title} style={dyn.suggestRow} onPress={() => quickSearch(item.title)}>
            <ThemedText style={dyn.suggestRowText} numberOfLines={1}>
              {item.title}
            </ThemedText>
            <ThemedText style={dyn.suggestInitials}>{item.initials}</ThemedText>
          </FocusablePressable>
        ))}
      </View>
    ) : null;

  /**
   * 猜你想搜：免输入直达 TOP5。
   *
   * 只在「还没搜过 + 输入框为空」时出现 —— 这时用户最需要的是「点什么」，
   * 而不是一片空白。一旦有了关键词就走「匹配影片」，不再重复占位。
   */
  const topPicksBox =
    !hasResults && keyword.trim().length === 0 ? (
      <View style={dyn.panel}>
        <View style={dyn.panelHeader}>
          <Flame size={metrics.caption + 1} color={Colors.brand.live} />
          <ThemedText style={dyn.panelTitle}>猜你想搜</ThemedText>
          <ThemedText style={dyn.panelNote}>TOP5</ThemedText>
        </View>
        <View style={dyn.chipWrap}>
          {HOT_TOP_ITEMS.slice(0, 5).map((item) => (
            <FocusablePressable
              key={item.title}
              style={dyn.topPick}
              onPress={() => quickSearch(item.title)}
              accessibilityLabel={`搜索 ${item.title}`}
            >
              <ThemedText style={dyn.topPickRank}>{String(item.rank)}</ThemedText>
              <ThemedText style={dyn.topPickText} numberOfLines={1}>
                {item.title}
              </ThemedText>
            </FocusablePressable>
          ))}
        </View>
      </View>
    ) : null;

  const historyBox =
    history.length > 0 ? (
      <View style={dyn.panel}>
        <View style={dyn.panelHeader}>
          <History size={metrics.caption + 1} color={Colors.brand.accent} />
          <ThemedText style={dyn.panelTitle}>最近搜索</ThemedText>
          <TouchableOpacity onPress={() => void clearHistory()} style={dyn.panelAction} activeOpacity={0.7}>
            <ThemedText style={dyn.panelActionText}>清空</ThemedText>
          </TouchableOpacity>
        </View>
        <View style={dyn.chipWrap}>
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

  const letterIndex = (
    <View style={dyn.panel}>
      <View style={dyn.panelHeader}>
        <Flame size={metrics.caption + 1} color={Colors.brand.live} />
        <ThemedText style={dyn.panelTitle}>榜单索引</ThemedText>
      </View>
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
    </View>
  );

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
        <ThemedText style={dyn.metaText} numberOfLines={1}>
          {`${formLabel}${foldState !== "single" ? ` · ${foldState}` : ""}${isHarmonyOS ? " · 鸿蒙" : ""}`}
        </ThemedText>
        <ThemedText style={dyn.metaHint}>{isTVLike ? "按 OK 唤出输入法" : "点击即可输入"}</ThemedText>
      </View>
      {suggestionBox}
      {topPicksBox}
      {historyBox}
      {!hasResults && letterIndex}
    </ScrollView>
  );

  // ── ③ 结果卡（一部片一张，多源合并） ─────────────────────────────────────
  const renderCard = (group: TitleGroup, index: number) => {
    const expanded = expandedKey === group.key;
    const year = group.year ? String(group.year).slice(0, 4) : "";
    return (
      <View key={group.key} style={dyn.cardWrap}>
        <FocusablePressable
          style={[dyn.card, expanded && dyn.cardExpanded]}
          onPress={() => onCardPress(group)}
          hasTVPreferredFocus={isTVLike && index === 0 && !expandedKey}
          accessibilityLabel={`${group.title}，${group.sourceCount} 个源`}
        >
          <View style={dyn.posterBox}>
            <PosterImage poster={group.poster} api={api} style={dyn.poster} />
            {group.sourceCount > 1 && (
              <View style={dyn.sourceBadge}>
                <Layers size={9} color={Colors.brand.onAccent} />
                <ThemedText style={dyn.sourceBadgeText}>{`${group.sourceCount}`}</ThemedText>
              </View>
            )}
            {!!year && (
              <View style={dyn.yearBadge}>
                <ThemedText style={dyn.yearBadgeText}>{year}</ThemedText>
              </View>
            )}
          </View>
          <View style={dyn.cardInfo}>
            <ThemedText style={dyn.cardTitle} numberOfLines={2}>
              {group.title}
            </ThemedText>
            <ThemedText style={dyn.cardMeta} numberOfLines={1}>
              {[group.className, group.year].filter(Boolean).join(" · ") || "影视"}
            </ThemedText>
            <View style={dyn.cardActionRow}>
              <ThemedText style={dyn.cardAction}>
                {group.items.length <= 1
                  ? "查看详情"
                  : expanded
                    ? "收起来源"
                    : `选择来源 (${group.items.length})`}
              </ThemedText>
              <Play size={10} color={Colors.brand.accent} />
            </View>
          </View>
        </FocusablePressable>

        {/* 展开后的源列表：点哪个源就用哪个源进详情 */}
        {expanded && (
          <View style={dyn.sourceList}>
            {group.items.map((item) => (
              <FocusablePressable
                key={`${group.key}-${item.source}-${item.id}`}
                style={dyn.sourceItem}
                onPress={() => openDetail(group, item.source)}
                accessibilityLabel={`用 ${item.source_name || item.source} 播放`}
              >
                <View style={dyn.sourceDot} />
                <ThemedText style={dyn.sourceItemName} numberOfLines={1}>
                  {item.source_name || item.source}
                </ThemedText>
                {!!item.year && <ThemedText style={dyn.sourceItemYear}>{item.year}</ThemedText>}
              </FocusablePressable>
            ))}
          </View>
        )}
      </View>
    );
  };

  const resultHeader = (
    <View style={dyn.resultHeader}>
      <View style={dyn.resultTitleRow}>
        <ThemedText style={dyn.resultTitle}>
          {hasResults ? "搜索结果" : "完整榜单 · 点击即搜"}
        </ThemedText>
        {hasResults && (
          <ThemedText style={dyn.resultCount} numberOfLines={1}>
            {`「${searchedTerm || keyword}」· ${summary.titles} 部 / ${summary.entries} 条`}
          </ThemedText>
        )}
      </View>
    </View>
  );

  /** 未搜索时的榜单（固定两列，避免一屏只有五行） */
  const hotPanel = (
    <FlatList
      data={visibleHot}
      keyExtractor={(item) => `hot-${item.title}`}
      numColumns={isWide ? 2 : 1}
      key={isWide ? "hot-2" : "hot-1"}
      columnWrapperStyle={isWide ? dyn.hotRow : undefined}
      contentContainerStyle={dyn.hotListContent}
      showsVerticalScrollIndicator={false}
      renderItem={({ item, index }) => (
        <FocusablePressable style={dyn.hotItem} onPress={() => quickSearch(item.title)}>
          <ThemedText style={[dyn.hotRank, item.rank <= 3 && dyn.hotRankTop]}>
            {String(item.rank ?? index + 1).padStart(2, "0")}
          </ThemedText>
          <View style={dyn.hotBody}>
            <ThemedText style={dyn.hotName} numberOfLines={1}>
              {item.title}
            </ThemedText>
            <ThemedText style={dyn.hotInitials}>{`首字母 ${item.initials}`}</ThemedText>
          </View>
          {item.tag && (
            <View style={dyn.hotTag}>
              <ThemedText style={dyn.hotTagText}>{item.tag}</ThemedText>
            </View>
          )}
        </FocusablePressable>
      )}
    />
  );

  const resultPanel = loading && !hasResults ? (
    <View style={dyn.placeholder}>
      <ActivityDots color={Colors.brand.accent} />
      <ThemedText style={dyn.placeholderText}>
        {progress.total > 0 ? `正在检索 ${progress.total} 个源…` : "正在检索各源…"}
      </ThemedText>
      <ThemedText style={dyn.placeholderHint}>结果会随各源返回陆续出现</ThemedText>
    </View>
  ) : hasResults ? (
    <ScrollView
      style={dyn.resultScroll}
      contentContainerStyle={dyn.resultScrollContent}
      showsVerticalScrollIndicator={false}
    >
      <View style={isWide ? dyn.cardGrid : undefined}>
        {groups.map((group, index) => renderCard(group, index))}
      </View>
    </ScrollView>
  ) : error ? (
    <View style={dyn.placeholder}>
      <WifiOff size={metrics.body + 10} color="#FFB86B" />
      <ThemedText style={dyn.errorText}>{error}</ThemedText>
      <ThemedText style={dyn.placeholderHint}>可点击左侧榜单词条，或换个关键词</ThemedText>
      {searchedTerm.length > 0 && (
        <StyledButton
          text="重新搜索"
          variant="primary"
          onPress={() => void handleSearch(searchedTerm)}
          style={dyn.retryButton}
          textStyle={dyn.retryButtonText}
        />
      )}
    </View>
  ) : (
    hotPanel
  );

  const rightColumn = (
    <View style={[dyn.rightColumn, isWide && dyn.rightColumnWide]}>
      {resultHeader}
      {sourceBar}
      <View style={dyn.mainPanel}>{resultPanel}</View>
    </View>
  );

  // ── 页面 ────────────────────────────────────────────────────────────────
  const content = (
    <ThemedView style={[commonStyles.container, dyn.container]}>
      <View style={dyn.pageHeader}>
        <View style={dyn.pageTitleText}>
          <ThemedText style={dyn.pageTitle}>搜索</ThemedText>
          <ThemedText style={dyn.pageSubtitle} numberOfLines={1}>
            {`多源聚合 · 按剧合并${summary.sources ? ` · ${summary.sources} 个源` : ""}${
              isTVLike ? " · 遥控器 / 扫码输入" : ""
            }`}
          </ThemedText>
        </View>
        {deviceType === "mobile" && (
          <TouchableOpacity onPress={handleQrPress} style={dyn.qrChip} activeOpacity={0.7}>
            <QrCode size={14} color={Colors.brand.accent} />
            <ThemedText style={dyn.qrChipText}>扫码输入</ThemedText>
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

/** 轻量加载指示：三点脉冲，避免为一个转圈引入依赖 */
function ActivityDots({ color }: { color: string }) {
  return (
    <View style={{ flexDirection: "row", gap: 6 }}>
      {[0, 1, 2].map((i) => (
        <View
          key={i}
          style={{
            width: 8,
            height: 8,
            borderRadius: 4,
            backgroundColor: color,
            opacity: 0.35 + i * 0.22,
          }}
        />
      ))}
    </View>
  );
}

const createStyles = (m: CompactMetrics, spacing: number) =>
  StyleSheet.create({
    container: { flex: 1, paddingHorizontal: spacing, paddingTop: spacing },
    pageHeader: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      marginBottom: m.gapSm,
      gap: m.gapSm,
    },
    pageTitleText: { flexShrink: 1 },
    pageTitle: { fontSize: m.pageTitle, fontWeight: "700", color: Colors.text.primary },
    pageSubtitle: { fontSize: m.caption, color: Colors.text.tertiary, marginTop: 2 },
    qrChip: {
      flexDirection: "row",
      alignItems: "center",
      gap: 4,
      paddingHorizontal: 10,
      paddingVertical: 6,
      borderRadius: 14,
      backgroundColor: "rgba(0,230,168,0.12)",
    },
    qrChipText: { fontSize: m.caption, color: Colors.brand.accent },

    /**
     * 分栏：必须把每栏的最大高度钉在 `m.contentHeight` 上。
     *
     * 只写 flex: 1 时，左栏（输入条 + 三个面板）在 720p 这类低高度屏上
     * 会被内容撑到屏幕外，右栏结果区被挤成一条缝；限制 maxHeight 之后，
     * 超出部分在栏内滚动，输入条与结果区始终都在可视范围内。
     */
    columns: { flex: 1, flexDirection: "column", minHeight: 0, gap: m.gap },
    columnsWide: { flexDirection: "row", gap: m.gap * 1.5 },
    leftColumn: { flexShrink: 0, maxHeight: m.contentHeight },
    leftColumnWide: { width: m.leftWidth, flexShrink: 0, maxHeight: m.contentHeight },
    leftColumnContent: { flexGrow: 1, paddingBottom: spacing, gap: m.gapSm },

    // 输入条
    searchContainer: { flexDirection: "row", alignItems: "center", gap: m.gapSm },
    inputContainer: {
      flex: 1,
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      height: Math.max(m.minTouchTarget, 44),
      paddingHorizontal: 12,
      borderRadius: m.radiusSm + 4,
    },
    input: { flex: 1, color: Colors.text.primary, fontSize: m.body, padding: 0 },
    clearBtn: { padding: 2 },
    searchBtn: {
      width: Math.max(m.minTouchTarget, 44),
      height: Math.max(m.minTouchTarget, 44),
      borderRadius: m.radiusSm + 4,
      backgroundColor: Colors.brand.accent,
      alignItems: "center",
      justifyContent: "center",
    },
    iconBtn: {
      width: Math.max(m.minTouchTarget, 44),
      height: Math.max(m.minTouchTarget, 44),
      borderRadius: m.radiusSm + 4,
      backgroundColor: Colors.surface.overlay,
      borderWidth: 1,
      borderColor: Colors.surface.border,
      alignItems: "center",
      justifyContent: "center",
    },
    metaRow: { flexDirection: "row", justifyContent: "space-between", gap: 8, paddingHorizontal: 2 },
    metaText: { fontSize: m.caption, color: Colors.text.disabled, flexShrink: 1 },
    metaHint: { fontSize: m.caption, color: Colors.text.tertiary },

    // 左栏面板
    panel: {
      backgroundColor: Colors.surface.raised,
      borderRadius: m.radius,
      borderWidth: 1,
      borderColor: Colors.surface.border,
      padding: m.cardPadding,
      gap: 8,
    },
    panelHeader: { flexDirection: "row", alignItems: "center", gap: 6 },
    panelTitle: { fontSize: m.caption + 1, fontWeight: "600", color: Colors.text.primary, flex: 1 },
    panelAction: { paddingHorizontal: 6, paddingVertical: 2 },
    panelActionText: { fontSize: m.caption, color: Colors.text.tertiary },
    panelNote: { fontSize: m.caption - 1, color: Colors.text.disabled },

    topPick: {
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
      paddingHorizontal: 9,
      paddingVertical: 6,
      borderRadius: 10,
      backgroundColor: Colors.surface.overlay,
      maxWidth: "100%",
    },
    topPickRank: { fontSize: m.caption - 1, fontWeight: "700", color: Colors.brand.live },
    topPickText: { fontSize: m.caption, color: Colors.text.primary, flexShrink: 1 },

    suggestRow: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: 8,
      paddingVertical: 7,
      paddingHorizontal: 8,
      borderRadius: m.radiusSm,
    },
    suggestRowText: { fontSize: m.body, color: Colors.text.primary, flex: 1 },
    suggestInitials: { fontSize: m.caption, color: Colors.text.disabled },

    chipWrap: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
    historyChip: {
      paddingHorizontal: 10,
      paddingVertical: 6,
      borderRadius: 14,
      backgroundColor: Colors.surface.overlay,
      maxWidth: "100%",
    },
    historyChipText: { fontSize: m.caption, color: Colors.text.secondary },

    letterRow: { flexDirection: "row", flexWrap: "wrap", gap: 4 },
    letterChip: {
      minWidth: 26,
      height: 26,
      paddingHorizontal: 5,
      borderRadius: 8,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: Colors.surface.overlay,
    },
    letterChipActive: { backgroundColor: Colors.brand.accent },
    letterChipDisabled: { opacity: 0.3 },
    letterText: { fontSize: m.caption - 1, color: Colors.text.secondary },
    letterTextActive: { color: Colors.brand.onAccent, fontWeight: "700" },

    // 右栏
    rightColumn: { flex: 1, minWidth: 0, minHeight: 0, maxHeight: m.contentHeight, gap: m.gapSm },
    rightColumnWide: { flex: 1 },
    resultHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
    resultTitleRow: { flexDirection: "row", alignItems: "baseline", gap: 8, flexShrink: 1 },
    resultTitle: { fontSize: m.sectionTitle, fontWeight: "700", color: Colors.text.primary },
    resultCount: { fontSize: m.caption, color: Colors.text.tertiary, flexShrink: 1 },

    sourceBar: {
      backgroundColor: Colors.surface.raised,
      borderRadius: m.radiusSm,
      borderWidth: 1,
      borderColor: Colors.surface.border,
      paddingHorizontal: 10,
      paddingVertical: 8,
      gap: 6,
    },
    sourceSummary: { flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" },
    sourceSummaryText: { fontSize: m.caption, color: Colors.text.secondary },
    sourceProgress: { fontSize: m.caption, color: Colors.brand.accent },
    retryChip: {
      flexDirection: "row",
      alignItems: "center",
      gap: 3,
      paddingHorizontal: 7,
      paddingVertical: 2,
      borderRadius: 10,
      backgroundColor: "rgba(255,184,107,0.14)",
    },
    retryChipText: { fontSize: m.caption - 1, color: "#FFB86B" },
    sourceChips: { flexDirection: "row", gap: 4, paddingRight: 4 },
    sourceChip: {
      paddingHorizontal: 7,
      paddingVertical: 3,
      borderRadius: 8,
      backgroundColor: Colors.surface.overlay,
      maxWidth: 150,
    },
    sourceChipOk: { backgroundColor: "rgba(0,230,168,0.14)" },
    sourceChipFail: { backgroundColor: "rgba(255,107,107,0.14)" },
    sourceChipText: { fontSize: m.caption - 1, color: Colors.text.secondary },

    mainPanel: { flex: 1, minHeight: 120 },
    resultScroll: { flex: 1 },
    resultScrollContent: { paddingBottom: spacing, paddingTop: 2 },
    cardGrid: { flexDirection: "row", flexWrap: "wrap", gap: m.gapSm },

    // 结果卡
    cardWrap: { position: "relative" },
    card: {
      flexDirection: "row",
      alignItems: "center",
      gap: m.gapSm,
      padding: m.cardPadding * 0.7,
      borderRadius: m.radius,
      backgroundColor: Colors.surface.raised,
      borderWidth: 1,
      borderColor: "transparent",
      marginBottom: m.gapSm,
      width: m.isWide ? Math.max(260, m.contentWidth * 0.46) : "100%",
    },
    cardExpanded: { borderColor: Colors.brand.accent },
    posterBox: {
      width: m.coverSize * 0.55,
      height: m.coverSize * 0.78,
      borderRadius: m.radiusSm,
      overflow: "hidden",
      backgroundColor: Colors.surface.overlay,
      flexShrink: 0,
    },
    poster: { width: "100%", height: "100%" },
    sourceBadge: {
      position: "absolute",
      right: 4,
      top: 4,
      flexDirection: "row",
      alignItems: "center",
      gap: 2,
      paddingHorizontal: 4,
      paddingVertical: 1,
      borderRadius: 6,
      backgroundColor: Colors.brand.accent,
    },
    sourceBadgeText: { fontSize: 9, fontWeight: "700", color: Colors.brand.onAccent },
    yearBadge: {
      position: "absolute",
      left: 4,
      bottom: 4,
      paddingHorizontal: 4,
      paddingVertical: 1,
      borderRadius: 5,
      backgroundColor: "rgba(0,0,0,0.65)",
    },
    yearBadgeText: { fontSize: 9, color: "#fff" },
    cardInfo: { flex: 1, gap: 3, minWidth: 0 },
    cardTitle: { fontSize: m.body, fontWeight: "600", color: Colors.text.primary },
    cardMeta: { fontSize: m.caption, color: Colors.text.tertiary },
    cardActionRow: { flexDirection: "row", alignItems: "center", gap: 4, marginTop: 2 },
    cardAction: { fontSize: m.caption, color: Colors.brand.accent },

    sourceList: {
      marginTop: -m.gapSm + 4,
      marginBottom: m.gapSm,
      paddingVertical: 4,
      paddingHorizontal: 8,
      borderRadius: m.radiusSm,
      backgroundColor: Colors.surface.overlay,
      gap: 2,
    },
    sourceItem: {
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
      paddingVertical: 6,
      paddingHorizontal: 6,
      borderRadius: m.radiusSm - 2,
    },
    sourceDot: { width: 5, height: 5, borderRadius: 3, backgroundColor: Colors.brand.accent },
    sourceItemName: { fontSize: m.caption, color: Colors.text.primary, flex: 1 },
    sourceItemYear: { fontSize: m.caption - 1, color: Colors.text.disabled },

    // 榜单
    hotListContent: { paddingBottom: spacing, paddingTop: 2, gap: 6 },
    hotRow: { gap: 6 },
    hotItem: {
      flexDirection: "row",
      alignItems: "center",
      gap: 10,
      paddingHorizontal: 10,
      paddingVertical: 8,
      borderRadius: m.radiusSm,
      backgroundColor: Colors.surface.raised,
      flex: 1,
    },
    hotRank: { fontSize: m.body, fontWeight: "700", color: Colors.text.disabled, width: 24 },
    hotRankTop: { color: Colors.brand.live },
    hotBody: { flex: 1, minWidth: 0 },
    hotName: { fontSize: m.body, color: Colors.text.primary },
    hotInitials: { fontSize: m.caption - 1, color: Colors.text.disabled },
    hotTag: {
      paddingHorizontal: 6,
      paddingVertical: 1,
      borderRadius: 6,
      backgroundColor: "rgba(0,230,168,0.14)",
    },
    hotTagText: { fontSize: m.caption - 1, color: Colors.brand.accent },

    // 占位态
    placeholder: {
      flex: 1,
      alignItems: "center",
      justifyContent: "center",
      gap: 8,
      paddingVertical: spacing * 2,
    },
    placeholderText: { fontSize: m.body, color: Colors.text.secondary, textAlign: "center" },
    placeholderHint: { fontSize: m.caption, color: Colors.text.disabled, textAlign: "center" },
    errorText: { fontSize: m.body, color: "#FFB86B", textAlign: "center" },
    retryButton: { marginTop: 8, paddingHorizontal: 20 },
    retryButtonText: { fontSize: m.body, color: Colors.brand.onAccent },
  });
