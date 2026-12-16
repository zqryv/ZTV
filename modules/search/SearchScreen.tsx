/**
 * 搜索页（v2.8.1 · 第三次重构，界面版本 SEARCH-UI-R3）。
 *
 * ── 对齐的两个参考项目 ────────────────────────────────────────────────────
 * 界面与交互按 **LibreSpark/LibreTV** 的搜索页范式重构，并吸收
 * **orion-lib/OrionTV** 的输入 / 远程控制思路；数据层继续沿用本项目的
 * 多源并发聚合（aggregator），在此基础上补齐两项目里有而 ZTV 缺的部分：
 *
 *  LibreTV：
 *   - 胶囊输入框 + 清空按钮 + 聚焦即展开的历史下拉（按输入过滤、单条删除、
 *     清空可撤销、↑/↓ 键循环高亮、Esc 收起）；
 *   - 结果头：`“关键词” 的搜索结果` + 已就绪源进度 / 部数 · 条数 · 失败源数；
 *   - 失败源告警条：区分「⏱ 超时」与「✗ 失败」，一键只重试失败源；
 *   - 结果分批渲染（每批 60 部）+「加载更多（还有 N 部）」；
 *   - 加载骨架屏、空态区分「关键词无结果」与「没有可用点播源」并给出引导；
 *   - 相关度过滤（aggregator.filterRelevantResults）与精确命中置顶排序。
 *  OrionTV：
 *   - 输入区「搜索按钮 + 二维码远程输入」双入口；
 *   - 遥控器 / 电视端按 OK 显式 focus 到 TextInput，唤出系统键盘；
 *   - 首次进入无需输入即可直接点热搜榜单。
 *
 * ZTV 自有约定保持不变：
 *   - 宽屏左右分栏（左探索 / 右结果），窄屏单列；
 *   - 结果按剧合并（一部片一张卡，多源角标 sourceCount，多源先展开选源）；
 *   - 页头版本徽章可点开查看界面版本 / 构建指纹，用于确认装到的是新版。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  FlatList,
  Keyboard,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { useRouter } from "expo-router";
import {
  ArrowDownUp,
  Check,
  CornerDownLeft,
  Flame,
  History,
  Info,
  Layers,
  Play,
  QrCode,
  RefreshCw,
  Search,
  WifiOff,
  X,
} from "lucide-react-native";

import { ThemedView } from "@/components/ThemedView";
import { ThemedText } from "@/components/ThemedText";
import { StyledButton } from "@/components/StyledButton";
import { FocusablePressable } from "@/components/FocusablePressable";
import PosterImage from "@/components/PosterImage";
import ResponsiveNavigation from "@/components/navigation/ResponsiveNavigation";
import ResponsiveHeader from "@/components/navigation/ResponsiveHeader";
import { RemoteControlModal } from "@/components/RemoteControlModal";

import { api } from "@/services/api";
import { Colors } from "@/constants/Colors";
import { LOCAL_BUILD_INFO } from "@/constants/BuildInfo";
import { HOT_LETTERS, HOT_SEARCH_ITEMS, HOT_TOP_ITEMS } from "@/constants/HotSearch";
import { useCompactLayout, CompactMetrics } from "@/utils/DesignTokens";
import { getCommonResponsiveStyles } from "@/utils/ResponsiveStyles";
import { useResponsiveLayout } from "@/hooks/useResponsiveLayout";
import { useSafeTVEventHandler } from "@/hooks/useSafeTVEventHandler";
import { useRemoteControlStore } from "@/stores/remoteControlStore";
import { useSettingsStore } from "@/stores/settingsStore";
import { DeviceUtils } from "@/utils/DeviceUtils";
import Logger from "@/utils/Logger";

import type { SearchPhase, SourceState, TitleGroup } from "./types";
import { matchesInitials, isInitialsQuery } from "./normalize";
import { mergeIntoGroups, summarizeGroups } from "./group";
import { retryFailedSources, searchAllSources } from "./aggregator";
import {
  clearHistory,
  filterHistory,
  loadHistory,
  pushHistory,
  removeHistory,
  saveHistory,
  shouldShowHistoryDropdown,
} from "./history";

const logger = Logger.withTag("SearchScreen");

/** 界面版本：装到新版后可在页头版本徽章里直接看到，用于自查是否生效 */
const SEARCH_UI_VERSION = "SEARCH-UI-R3";
const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("");
/** 超长关键词会拖慢采集源，前端先截断（与 LibreTV slice(0, 100) 同理） */
const MAX_KEYWORD_LENGTH = 40;
/** 结果分批渲染：一次 60 部，避免十几个源上百条同时挂载拖垮电视端 */
const RESULT_PAGE_SIZE = 60;

/** 分类筛选项。className 来自各源，用词不统一，匹配时走宽松规则 */
const CLASS_FILTERS = ["全部", "电影", "剧集", "综艺", "动漫"] as const;
type ClassFilter = (typeof CLASS_FILTERS)[number];
type SortBy = "relevance" | "year" | "sources";

/** 各源的 class_name 写法差异很大，这里做宽松归类，宁可多算一类也不漏 */
const classMatches = (raw: string, filter: ClassFilter): boolean => {
  if (filter === "全部") return true;
  const text = String(raw ?? "");
  if (!text) return false;
  switch (filter) {
    case "电影":
      return /电影|影片|movie|film|单片/i.test(text);
    case "剧集":
      return /剧|电视|series|tv|连续/i.test(text);
    case "综艺":
      return /综艺|娱乐|variety|秀/i.test(text);
    case "动漫":
      return /动漫|动画|anime|cartoon|二次元/i.test(text);
    default:
      return true;
  }
};

export default function SearchScreen() {
  const router = useRouter();
  const responsive = useResponsiveLayout();
  const commonStyles = getCommonResponsiveStyles(responsive);
  const metrics = useCompactLayout();
  const { spacing, deviceType, deviceForm, foldState, isHarmonyOS } = responsive;
  const { isWide, isTVLike } = metrics;

  const { showModal: showRemoteModal, lastMessage, targetPage, clearMessage } = useRemoteControlStore();
  const { remoteInputEnabled } = useSettingsStore();

  // ── 状态 ────────────────────────────────────────────────────────────────
  const [keyword, setKeyword] = useState("");
  const [phase, setPhase] = useState<SearchPhase>("idle");
  const [groups, setGroups] = useState<TitleGroup[]>([]);
  const [sources, setSources] = useState<SourceState[]>([]);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [error, setError] = useState<string | null>(null);
  const [searchedTerm, setSearchedTerm] = useState("");
  const [history, setHistory] = useState<string[]>([]);
  /** 清空历史前的快照：显示「撤销」入口，避免误清空无法恢复 */
  const [historyUndo, setHistoryUndo] = useState<string[] | null>(null);
  const [activeLetter, setActiveLetter] = useState<string | null>(null);
  const [inputFocused, setInputFocused] = useState(false);
  /** 历史下拉里键盘 ↑/↓ 高亮的下标，-1 表示没有高亮 */
  const [activeHistoryIndex, setActiveHistoryIndex] = useState(-1);
  /** 空关键词提交 / 输入受限时的即时提示（对齐 LibreTV 的「请输入搜索内容」） */
  const [inputNotice, setInputNotice] = useState<string | null>(null);
  /** 已展开源列表的剧（key），null 表示都收起 */
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  /** 分类筛选 / 排序 */
  const [classFilter, setClassFilter] = useState<ClassFilter>("全部");
  const [sortBy, setSortBy] = useState<SortBy>("relevance");
  /** 分批渲染：当前展示到第几部 */
  const [visibleCount, setVisibleCount] = useState(RESULT_PAGE_SIZE);
  /** 版本徽章点开后展示构建指纹，供用户确认装到的是新版 */
  const [versionOpen, setVersionOpen] = useState(false);

  const inputRef = useRef<TextInput>(null);
  /** 在途检索的取消器：换关键词 / 离开页面都要 abort */
  const abortRef = useRef<AbortController | null>(null);

  const dyn = useMemo(() => createStyles(metrics, spacing), [metrics, spacing]);

  // ── 历史 ────────────────────────────────────────────────────────────────
  useEffect(() => {
    void loadHistory().then(setHistory);
  }, []);

  const remember = useCallback(async (term: string) => {
    setHistory((prev) => {
      const next = pushHistory(prev, term);
      void saveHistory(next);
      return next;
    });
    setHistoryUndo(null);
  }, []);

  const onClearHistory = useCallback(async () => {
    if (history.length === 0) return;
    setHistoryUndo(history);
    setHistory([]);
    setActiveHistoryIndex(-1);
    await clearHistory();
  }, [history]);

  const onUndoClearHistory = useCallback(async () => {
    if (!historyUndo) return;
    setHistory(historyUndo);
    setHistoryUndo(null);
    await saveHistory(historyUndo);
  }, [historyUndo]);

  const onRemoveHistory = useCallback(async (term: string) => {
    setHistory((prev) => {
      const next = removeHistory(prev, term);
      void saveHistory(next);
      return next;
    });
    setActiveHistoryIndex(-1);
  }, []);

  /** 卸载时取消在途请求，避免结果写回已卸载组件 */
  useEffect(() => () => abortRef.current?.abort(), []);

  /**
   * 执行搜索。
   * 每次搜索先 abort 上一轮 —— 连打两次关键词时，先发的请求若后返回
   * 会把新结果覆盖掉，这是必须防住的乱序问题（OrionTV / LibreTV 同样处理）。
   */
  const runSearch = useCallback(
    async (raw?: string) => {
      let term = (typeof raw === "string" ? raw : keyword).trim().slice(0, MAX_KEYWORD_LENGTH);
      if (!term) {
        Keyboard.dismiss();
        setInputNotice("请输入搜索内容");
        inputRef.current?.focus();
        return;
      }
      setInputNotice(null);

      // 纯首字母：若能对上某个片名，就用片名去搜
      if (isInitialsQuery(term)) {
        const hit = HOT_SEARCH_ITEMS.find((item) => matchesInitials(item.title, term));
        if (hit) {
          term = hit.title;
          setKeyword(term);
        }
      }
      Keyboard.dismiss();
      setInputFocused(false);

      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      setPhase("loading");
      setError(null);
      setGroups([]);
      setSources([]);
      setProgress({ done: 0, total: 0 });
      setSearchedTerm(term);
      setExpandedKey(null);
      setActiveLetter(null);
      setClassFilter("全部");
      setVisibleCount(RESULT_PAGE_SIZE);
      setActiveHistoryIndex(-1);
      setVersionOpen(false);
      void remember(term);

      try {
        const result = await searchAllSources(term, {
          signal: controller.signal,
          onPartial: (partial) => {
            if (controller.signal.aborted) return;
            // 每个源回来都重新分组：同名片随源返回逐步合并，角标数字会往上走
            setGroups(partial.groups);
            setSources(partial.sources);
            setProgress({ done: partial.done, total: partial.total });
            if (partial.groups.length > 0) setPhase("loading");
          },
        });

        if (controller.signal.aborted) return;
        setGroups(result.groups);
        setSources(result.sources);
        setProgress({ done: result.done, total: result.total });
        setPhase(result.groups.length > 0 ? "ready" : "empty");
      } catch (err) {
        if (controller.signal.aborted) return;
        logger.info("搜索失败:", err);
        setError(err instanceof Error ? err.message : "搜索失败，请稍后重试");
        setPhase("error");
      }
    },
    [keyword, remember],
  );

  const onSearchPress = useCallback(() => void runSearch(), [runSearch]);

  /** 点热搜 / 历史 / 建议：填词并立即搜 */
  const quickSearch = useCallback(
    (title: string) => {
      setKeyword(title);
      setInputNotice(null);
      void runSearch(title);
    },
    [runSearch],
  );

  /** 清空：正文、结果、状态一次性复位，回到探索态 */
  const reset = useCallback(() => {
    abortRef.current?.abort();
    setKeyword("");
    setGroups([]);
    setSources([]);
    setProgress({ done: 0, total: 0 });
    setError(null);
    setPhase("idle");
    setSearchedTerm("");
    setExpandedKey(null);
    setActiveLetter(null);
    setClassFilter("全部");
    setVisibleCount(RESULT_PAGE_SIZE);
    setInputNotice(null);
    setActiveHistoryIndex(-1);
  }, []);

  /** 只补失败 / 超时的源，不动已看到的结果 */
  const onRetryFailed = useCallback(async () => {
    const failed = sources.filter((s) => s.status === "error" || s.status === "timeout");
    if (failed.length === 0 || !searchedTerm) return;
    setPhase("loading");
    try {
      const { items, recovered } = await retryFailedSources(searchedTerm, failed);
      if (items.length > 0) {
        setGroups((prev) => mergeIntoGroups(prev, items, searchedTerm));
      }
      setSources((prev) =>
        prev.map((state) => recovered.find((item) => item.key === state.key) ?? state),
      );
      setPhase((prev) => (prev === "error" ? "ready" : prev));
    } catch (err) {
      logger.info("重试失败源出错:", err);
    } finally {
      setPhase((prev) => (prev === "loading" ? (groups.length > 0 ? "ready" : "error") : prev));
    }
  }, [sources, searchedTerm, groups.length]);

  // ── 遥控器 / 键盘事件 ───────────────────────────────────────────────────
  const onTVEvent = useCallback(
    (event: any) => {
      if (event?.eventType !== "back") return;
      // 返回键分段消费：版本卡 → 展开的源 → 键盘 → 退页
      if (versionOpen) {
        setVersionOpen(false);
        return;
      }
      if (expandedKey) {
        setExpandedKey(null);
        return;
      }
      if (inputFocused) {
        Keyboard.dismiss();
        inputRef.current?.blur();
        return;
      }
      router.back();
    },
    [expandedKey, inputFocused, router, versionOpen],
  );
  useSafeTVEventHandler(onTVEvent);

  /** 按 OK / 点击输入区 → 显式 focus，唤出输入法 */
  const activateInput = useCallback(() => inputRef.current?.focus(), []);

  const onQrPress = useCallback(() => {
    if (!remoteInputEnabled) {
      Alert.alert("远程输入未启用", "请先在设置页启用远程输入", [
        { text: "取消", style: "cancel" },
        { text: "去设置", onPress: () => router.push("/settings") },
      ]);
      return;
    }
    showRemoteModal("search");
  }, [remoteInputEnabled, router, showRemoteModal]);

  /** 手机扫码 / 远程输入回填：消息格式为 `关键词_时间戳` */
  useEffect(() => {
    if (!lastMessage || targetPage !== "search") return;
    const realMessage = lastMessage.split("_")[0];
    setKeyword(realMessage);
    void runSearch(realMessage);
    clearMessage();
    // runSearch 随 keyword 变化，这里只认「收到新消息」这一个触发条件
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastMessage, targetPage]);

  /** 进详情：detail 页会自行拉全部源，这里只带主条目的源与标题 */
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

  /** 卡片点击：单源直接进；多源先展开源列表（LibreTV 多源展开选源） */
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

  // ── 派生数据 ────────────────────────────────────────────────────────────
  const hasResults = groups.length > 0;
  const summary = useMemo(() => summarizeGroups(groups), [groups]);
  const failedSources = useMemo(
    () => sources.filter((s) => s.status === "error" || s.status === "timeout"),
    [sources],
  );
  const failedCount = failedSources.length;
  const okCount = useMemo(() => sources.filter((s) => s.status === "ok").length, [sources]);

  /** 分类筛选 + 排序：默认相关度，保持聚合层给出的原始顺序 */
  const visibleGroups = useMemo(() => {
    const filtered = classFilter === "全部"
      ? groups
      : groups.filter((g) => classMatches(g.className, classFilter));
    if (sortBy === "relevance") return filtered;
    return [...filtered].sort((a, b) => {
      if (sortBy === "year") {
        const ay = parseInt(String(a.year ?? "").slice(0, 4), 10) || 0;
        const by = parseInt(String(b.year ?? "").slice(0, 4), 10) || 0;
        if (ay !== by) return by - ay;
      } else {
        if (a.sourceCount !== b.sourceCount) return b.sourceCount - a.sourceCount;
      }
      return b.score - a.score;
    });
  }, [groups, classFilter, sortBy]);

  /** 分批渲染：只挂载前 visibleCount 部，剩余用「加载更多」翻页 */
  const pagedGroups = useMemo(
    () => visibleGroups.slice(0, visibleCount),
    [visibleGroups, visibleCount],
  );
  const remainingGroups = Math.max(0, visibleGroups.length - pagedGroups.length);

  /** 匹配建议：按片名或首字母匹配热搜词条 */
  const suggestions = useMemo(() => {
    const q = keyword.trim();
    if (!q) return [];
    return HOT_SEARCH_ITEMS.filter(
      (item) => item.title.toLowerCase().includes(q.toLowerCase()) || matchesInitials(item.title, q),
    ).slice(0, 6);
  }, [keyword]);

  /** 榜单：按字母筛选，未选字母时展示全部 */
  const visibleHot = useMemo(
    () =>
      activeLetter
        ? HOT_SEARCH_ITEMS.filter((item) => item.initials.startsWith(activeLetter))
        : HOT_SEARCH_ITEMS,
    [activeLetter],
  );

  /** 历史下拉：按当前输入过滤（LibreTV useSearchHistory 同款） */
  const historyMatches = useMemo(() => filterHistory(history, keyword), [history, keyword]);
  const historyDropdownVisible =
    inputFocused && shouldShowHistoryDropdown(historyMatches, keyword);

  const onChangeText = useCallback((text: string) => {
    setKeyword(text.slice(0, MAX_KEYWORD_LENGTH));
    setInputNotice(null);
    setActiveHistoryIndex(-1);
  }, []);

  /**
   * 输入框内键盘导航（桌面 / Web / 外接键盘）：
   * ↑/↓ 在历史匹配项间循环高亮，Esc 收起键盘；Enter 由 onSubmitEditing 处理。
   */
  const onInputKeyPress = useCallback(
    (event: any) => {
      const key = String(event?.nativeEvent?.key ?? "");
      if (!key) return;
      if (!shouldShowHistoryDropdown(historyMatches, keyword)) return;
      if (key === "ArrowDown") {
        setActiveHistoryIndex((prev) => (prev + 1) % historyMatches.length);
      } else if (key === "ArrowUp") {
        setActiveHistoryIndex((prev) => (prev <= 0 ? historyMatches.length - 1 : prev - 1));
      } else if (key === "Escape") {
        setInputFocused(false);
        Keyboard.dismiss();
      }
    },
    [historyMatches, keyword],
  );

  /** 回车：若历史下拉里高亮了某项则采用它，否则正常搜索 */
  const onSubmitEditing = useCallback(() => {
    if (
      historyDropdownVisible &&
      activeHistoryIndex >= 0 &&
      activeHistoryIndex < historyMatches.length
    ) {
      quickSearch(historyMatches[activeHistoryIndex]);
      return;
    }
    onSearchPress();
  }, [activeHistoryIndex, historyDropdownVisible, historyMatches, onSearchPress, quickSearch]);

  const formLabel = DeviceUtils.getFormLabel(deviceForm ?? DeviceUtils.getDeviceForm());
  const buildShort = (LOCAL_BUILD_INFO.buildId || "").slice(0, 8) || "未知";

  // ── 页头：渐变徽章 + 标题 + 副标题 + 版本徽章（对齐音乐 / 广播页范式）───
  const pageHeader = (
    <View style={dyn.pageHeader}>
      <View style={dyn.pageTitleRow}>
        <View style={dyn.badge}>
          <Search size={metrics.body + 4} color={Colors.brand.onAccent} />
        </View>
        <View style={dyn.pageTitleText}>
          <ThemedText style={dyn.pageTitle}>搜索</ThemedText>
          <ThemedText style={dyn.pageSubtitle} numberOfLines={1}>
            {`ZTV SEARCH · 多源并发 · 按剧合并${summary.sources ? ` · ${summary.sources} 源` : ""}`}
          </ThemedText>
        </View>
      </View>
      <View style={dyn.headerActions}>
        <FocusablePressable
          style={[dyn.versionChip, versionOpen && dyn.versionChipOn]}
          onPress={() => setVersionOpen((v) => !v)}
          accessibilityLabel="查看界面版本与构建指纹"
        >
          <Info size={metrics.caption + 1} color={Colors.brand.accent} />
          <ThemedText style={dyn.versionChipText}>v2.8.1 重构版</ThemedText>
        </FocusablePressable>
      </View>
    </View>
  );

  /** 版本详情卡：点页头徽章展开，用户可据此确认装到的是新版 */
  const versionCard = versionOpen && (
    <View style={dyn.versionCard}>
      <View style={dyn.versionCardRow}>
        <Check size={metrics.caption + 1} color={Colors.brand.accent} />
        <ThemedText style={dyn.versionCardTitle}>{`界面版本 ${SEARCH_UI_VERSION}`}</ThemedText>
      </View>
      <ThemedText style={dyn.versionCardText}>
        {`构建指纹 ${buildShort} · 已对齐 OrionTV / LibreTV：胶囊输入、历史下拉、逐源进度与失败告警、分批加载。`}
      </ThemedText>
    </View>
  );

  // ── 输入台 ──────────────────────────────────────────────────────────────
  const searchRow = (
    <View style={dyn.searchRow}>
      <Pressable
        onPress={activateInput}
        accessibilityRole="search"
        accessibilityLabel="搜索输入框，按 OK 开始输入"
        style={[
          dyn.inputBox,
          inputFocused && dyn.inputBoxFocused,
          historyDropdownVisible && dyn.inputBoxAttached,
          { minHeight: Math.max(metrics.minTouchTarget, 44) },
        ]}
      >
        <Search size={metrics.body + 2} color={Colors.brand.accent} />
        <TextInput
          ref={inputRef}
          style={dyn.input}
          value={keyword}
          onChangeText={onChangeText}
          onSubmitEditing={onSubmitEditing}
          onKeyPress={onInputKeyPress}
          onFocus={() => setInputFocused(true)}
          onBlur={() => setInputFocused(false)}
          placeholder="搜索电影、剧集、综艺、动漫…"
          placeholderTextColor={Colors.text.disabled}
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
            onPress={reset}
            accessibilityLabel="清空输入"
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
          >
            <X size={metrics.body} color={Colors.text.tertiary} />
          </TouchableOpacity>
        )}
      </Pressable>

      <FocusablePressable
        style={[dyn.actionButton, dyn.actionButtonPrimary]}
        onPress={onSearchPress}
        accessibilityLabel="开始搜索"
      >
        <Search size={metrics.body + 2} color={Colors.brand.onAccent} />
      </FocusablePressable>

      <FocusablePressable style={dyn.actionButton} onPress={onQrPress} accessibilityLabel="手机扫码输入">
        <QrCode size={metrics.body + 2} color={Colors.text.primary} />
      </FocusablePressable>
    </View>
  );

  /** 历史下拉：贴输入框下方展开，输入过滤 + 单条删除 + 清空 */
  const historyDropdown = historyDropdownVisible && (
    <View style={dyn.historyDropdown} accessibilityLabel="搜索历史下拉">
      <View style={dyn.historyDropdownHead}>
        <History size={metrics.caption + 1} color={Colors.brand.accent} />
        <ThemedText style={dyn.panelTitle}>最近搜索</ThemedText>
        <FocusablePressable
          style={dyn.historyHeadBtn}
          onPress={() => void onClearHistory()}
          accessibilityLabel="清空搜索历史"
        >
          <ThemedText style={dyn.panelAction}>清空</ThemedText>
        </FocusablePressable>
      </View>
      {historyMatches.map((item, index) => (
        <View
          key={`hist-${item}`}
          style={[dyn.historyRow, activeHistoryIndex === index && dyn.historyRowActive]}
        >
          <FocusablePressable
            style={dyn.historyRowMain}
            onPress={() => quickSearch(item)}
            accessibilityLabel={`搜索历史 ${item}`}
          >
            <History size={metrics.caption + 1} color={Colors.text.tertiary} />
            <ThemedText style={dyn.historyRowText} numberOfLines={1}>
              {item}
            </ThemedText>
          </FocusablePressable>
          <FocusablePressable
            style={dyn.historyRowDel}
            onPress={() => void onRemoveHistory(item)}
            accessibilityLabel={`删除历史 ${item}`}
          >
            <X size={metrics.caption + 1} color={Colors.text.disabled} />
          </FocusablePressable>
        </View>
      ))}
    </View>
  );

  /** 输入提示（空关键词提交等） */
  const inputNoticeRow = inputNotice && (
    <View style={dyn.noticeRow}>
      <Info size={metrics.caption + 1} color={Colors.brand.rating} />
      <ThemedText style={dyn.noticeText}>{inputNotice}</ThemedText>
    </View>
  );

  /** 清空历史后的撤销条 */
  const undoRow = historyUndo && (
    <View style={dyn.undoRow}>
      <ThemedText style={dyn.undoText}>已清空搜索历史</ThemedText>
      <FocusablePressable
        style={dyn.undoBtn}
        onPress={() => void onUndoClearHistory()}
        accessibilityLabel="撤销清空历史"
      >
        <ThemedText style={dyn.undoBtnText}>撤销</ThemedText>
      </FocusablePressable>
      <FocusablePressable
        style={dyn.undoBtn}
        onPress={() => setHistoryUndo(null)}
        accessibilityLabel="关闭撤销提示"
      >
        <ThemedText style={dyn.panelAction}>关闭</ThemedText>
      </FocusablePressable>
    </View>
  );

  /** 分类筛选 + 排序条：只在有结果时出现 */
  const filterBar = hasResults && (
    <View style={dyn.filterBar}>
      <View style={dyn.filterRow}>
        {CLASS_FILTERS.map((item) => (
          <FocusablePressable
            key={item}
            style={[dyn.filterChip, classFilter === item && dyn.filterChipOn]}
            onPress={() => {
              setClassFilter(item);
              setExpandedKey(null);
              setVisibleCount(RESULT_PAGE_SIZE);
            }}
            accessibilityLabel={`筛选 ${item}`}
          >
            <ThemedText style={[dyn.filterChipText, classFilter === item && dyn.filterChipTextOn]}>
              {item}
            </ThemedText>
          </FocusablePressable>
        ))}
      </View>
      <View style={dyn.sortRow}>
        <ArrowDownUp size={metrics.caption} color={Colors.text.tertiary} />
        {(
          [
            ["relevance", "相关度"],
            ["year", "年份"],
            ["sources", "来源数"],
          ] as const
        ).map(([key, label]) => (
          <TouchableOpacity
            key={key}
            onPress={() => {
              setSortBy(key);
              setVisibleCount(RESULT_PAGE_SIZE);
            }}
            accessibilityLabel={`按${label}排序`}
            style={dyn.sortChip}
          >
            <ThemedText style={[dyn.sortChipText, sortBy === key && dyn.sortChipTextOn]}>
              {label}
            </ThemedText>
          </TouchableOpacity>
        ))}
      </View>
    </View>
  );

  // ── 左栏：探索面板 ──────────────────────────────────────────────────────
  /**
   * 猜你想搜 TOP5：只在「还没搜过且输入框为空」时出现。
   * 这一刻用户最需要的是「能点什么」，而不是一片空白。
   */
  const topPicks = !hasResults && keyword.trim().length === 0 && (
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
            style={dyn.rankChip}
            onPress={() => quickSearch(item.title)}
            accessibilityLabel={`搜索 ${item.title}`}
          >
            <ThemedText style={dyn.rankChipNo}>{String(item.rank)}</ThemedText>
            <ThemedText style={dyn.rankChipText} numberOfLines={1}>
              {item.title}
            </ThemedText>
          </FocusablePressable>
        ))}
      </View>
    </View>
  );

  const historyPanel = history.length > 0 && (
    <View style={dyn.panel}>
      <View style={dyn.panelHeader}>
        <History size={metrics.caption + 1} color={Colors.brand.accent} />
        <ThemedText style={dyn.panelTitle}>最近搜索</ThemedText>
        <FocusablePressable
          style={dyn.historyHeadBtn}
          onPress={() => void onClearHistory()}
          accessibilityLabel="清空搜索历史"
        >
          <ThemedText style={dyn.panelAction}>清空</ThemedText>
        </FocusablePressable>
      </View>
      <View style={dyn.chipWrap}>
        {history.map((item) => (
          <FocusablePressable key={item} style={dyn.chip} onPress={() => quickSearch(item)}>
            <ThemedText style={dyn.chipText} numberOfLines={1}>
              {item}
            </ThemedText>
          </FocusablePressable>
        ))}
      </View>
    </View>
  );

  const suggestionsPanel = suggestions.length > 0 && (
    <View style={dyn.panel}>
      <View style={dyn.panelHeader}>
        <CornerDownLeft size={metrics.caption + 1} color={Colors.brand.accent} />
        <ThemedText style={dyn.panelTitle}>匹配影片</ThemedText>
      </View>
      {suggestions.map((item) => (
        <FocusablePressable key={item.title} style={dyn.suggestRow} onPress={() => quickSearch(item.title)}>
          <ThemedText style={dyn.suggestText} numberOfLines={1}>
            {item.title}
          </ThemedText>
          <ThemedText style={dyn.suggestInitials}>{item.initials}</ThemedText>
        </FocusablePressable>
      ))}
    </View>
  );

  const letterPanel = !hasResults && (
    <View style={dyn.panel}>
      <View style={dyn.panelHeader}>
        <Layers size={metrics.caption + 1} color={Colors.text.tertiary} />
        <ThemedText style={dyn.panelTitle}>榜单索引</ThemedText>
      </View>
      <View style={dyn.letterWrap}>
        <FocusablePressable
          onPress={() => setActiveLetter(null)}
          style={[dyn.letterChip, !activeLetter && dyn.letterChipOn]}
        >
          <ThemedText style={[dyn.letterText, !activeLetter && dyn.letterTextOn]}>全部</ThemedText>
        </FocusablePressable>
        {LETTERS.map((letter) => {
          const available = HOT_LETTERS.includes(letter);
          const on = activeLetter === letter;
          return (
            <FocusablePressable
              key={letter}
              disabled={!available}
              onPress={() => setActiveLetter(on ? null : letter)}
              style={[dyn.letterChip, on && dyn.letterChipOn, !available && dyn.letterChipOff]}
            >
              <ThemedText style={[dyn.letterText, on && dyn.letterTextOn]}>{letter}</ThemedText>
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
      {historyDropdown}
      {inputNoticeRow}
      {undoRow}
      <View style={dyn.metaRow}>
        <ThemedText style={dyn.metaText} numberOfLines={1}>
          {`${formLabel}${foldState !== "single" ? ` · ${foldState}` : ""}${isHarmonyOS ? " · 鸿蒙" : ""}`}
        </ThemedText>
        <ThemedText style={dyn.metaHint}>{isTVLike ? "按 OK 唤出输入法" : "点击即可输入"}</ThemedText>
      </View>
      {topPicks}
      {suggestionsPanel}
      {historyPanel}
      {letterPanel}
    </ScrollView>
  );

  // ── 右栏：失败源告警条（LibreTV FailedSourcesBar）──────────────────────
  const failureBanner = failedSources.length > 0 && phase !== "loading" && (
    <View style={dyn.failBanner}>
      <View style={dyn.failBannerHead}>
        <ThemedText style={dyn.failBannerTitle}>部分源未返回结果</ThemedText>
        <FocusablePressable
          style={dyn.retryChip}
          onPress={() => void onRetryFailed()}
          accessibilityLabel={`重试 ${failedCount} 个失败源`}
        >
          <RefreshCw size={11} color={Colors.brand.rating} />
          <ThemedText style={dyn.retryChipText}>{`重试 ${failedCount} 个失败源`}</ThemedText>
        </FocusablePressable>
      </View>
      <View style={dyn.failChipRow}>
        {failedSources.map((source) => (
          <View
            key={`fail-${source.key}`}
            style={[
              dyn.failChip,
              source.status === "timeout" ? dyn.failChipTimeout : dyn.failChipError,
            ]}
          >
            <ThemedText style={dyn.failChipText} numberOfLines={1}>
              {`${source.status === "timeout" ? "⏱" : "✗"} ${source.name}${
                source.status === "timeout" ? " 超时" : " 失败"
              }`}
            </ThemedText>
          </View>
        ))}
      </View>
    </View>
  );

  // ── 右栏：源状态条 ──────────────────────────────────────────────────────
  const sourceBar = sources.length > 0 && (
    <View style={dyn.sourceBar}>
      <View style={dyn.sourceSummaryRow}>
        <Layers size={metrics.caption + 1} color={Colors.brand.accent} />
        <ThemedText style={dyn.sourceSummaryText}>
          {`${okCount}/${sources.length} 源有结果 · ${summary.titles} 部`}
        </ThemedText>
        {phase === "loading" && progress.total > 0 && (
          <ThemedText style={dyn.sourceProgressText}>
            {`已就绪 ${progress.done}/${progress.total}`}
          </ThemedText>
        )}
      </View>
      {/* 源状态灯：每个源一个色块，成功 / 空 / 失败一眼可分 */}
      <View style={dyn.sourceRail} accessibilityLabel="源状态概览">
        {sources.map((source) => (
          <View
            key={source.key}
            style={[
              dyn.sourceLight,
              source.status === "ok" && dyn.sourceLightOk,
              source.status === "empty" && dyn.sourceLightEmpty,
              (source.status === "error" || source.status === "timeout") && dyn.sourceLightFail,
            ]}
          />
        ))}
      </View>
      {phase === "loading" && progress.total > 0 && (
        <View style={dyn.progressTrack}>
          <View
            style={[
              dyn.progressFill,
              {
                width: `${Math.round(
                  Math.min(100, (progress.done / Math.max(1, progress.total)) * 100),
                )}%`,
              },
            ]}
          />
        </View>
      )}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={dyn.sourceChipRow}>
        {sources.map((source) => (
          <View
            key={source.key}
            style={[
              dyn.sourceChip,
              source.status === "ok" && dyn.sourceChipOk,
              (source.status === "error" || source.status === "timeout") && dyn.sourceChipFail,
            ]}
          >
            <ThemedText style={dyn.sourceChipText} numberOfLines={1}>
              {`${statusSymbol(source)} ${source.name}${statusSuffix(source)}`}
            </ThemedText>
          </View>
        ))}
      </ScrollView>
    </View>
  );

  // ── 右栏：结果卡 ────────────────────────────────────────────────────────
  const renderCard = (group: TitleGroup, index: number) => {
    const expanded = expandedKey === group.key;
    const year = group.year ? group.year.slice(0, 4) : "";
    return (
      <View key={group.key} style={dyn.cardWrap}>
        <FocusablePressable
          style={[dyn.card, expanded && dyn.cardOn]}
          onPress={() => onCardPress(group)}
          hasTVPreferredFocus={isTVLike && index === 0 && !expandedKey}
          accessibilityLabel={`${group.title}，${group.sourceCount} 个来源`}
        >
          <View style={dyn.posterBox}>
            <PosterImage poster={group.poster} api={api} style={dyn.poster} />
            {group.sourceCount > 1 && (
              <View style={dyn.badgeSource}>
                <Layers size={9} color={Colors.brand.onAccent} />
                <ThemedText style={dyn.badgeSourceText}>{String(group.sourceCount)}</ThemedText>
              </View>
            )}
            {!!year && (
              <View style={dyn.badgeYear}>
                <ThemedText style={dyn.badgeYearText}>{year}</ThemedText>
              </View>
            )}
          </View>

          <View style={dyn.cardBody}>
            <ThemedText style={dyn.cardTitle} numberOfLines={2}>
              {group.title}
            </ThemedText>
            <ThemedText style={dyn.cardMeta} numberOfLines={1}>
              {[group.className, year].filter(Boolean).join(" · ") || "影视"}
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
                <ThemedText style={dyn.sourceItemText} numberOfLines={1}>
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

  /** 未搜索时的榜单（宽屏两列，免得一屏只有几行） */
  const hotList = (
    <FlatList
      data={visibleHot}
      keyExtractor={(item) => `hot-${item.title}`}
      numColumns={isWide ? 2 : 1}
      key={isWide ? "hot-2" : "hot-1"}
      columnWrapperStyle={isWide ? dyn.hotRow : undefined}
      contentContainerStyle={dyn.hotContent}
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
          {!!item.tag && (
            <View style={dyn.hotTag}>
              <ThemedText style={dyn.hotTagText}>{item.tag}</ThemedText>
            </View>
          )}
        </FocusablePressable>
      )}
    />
  );

  /** 结果头：LibreTV 范式「“关键词” 的搜索结果」+ 就绪进度 / 统计 */
  const showResultHeader = phase !== "idle" || hasResults || searchedTerm.length > 0;
  const resultMeta = useMemo(() => {
    if (phase === "loading") {
      const total = progress.total || sources.length;
      return total > 0 ? `已就绪 ${progress.done}/${total} 个源…` : "正在检索各源…";
    }
    if (hasResults) {
      return `${summary.titles} 部影片 · ${summary.entries} 条结果${
        failedCount > 0 ? `，${failedCount} 个源失败` : ""
      }`;
    }
    if (phase === "empty") {
      return failedCount > 0 ? `${failedCount} 个源失败` : `${sources.length} 个源已检索`;
    }
    return "";
  }, [failedCount, hasResults, phase, progress.done, progress.total, sources.length, summary.entries, summary.titles]);

  const resultHeader = (
    <View style={dyn.resultHeader}>
      <View style={dyn.resultHeaderText}>
        <ThemedText style={dyn.resultTitle} numberOfLines={1}>
          {showResultHeader ? `“${searchedTerm}” 的搜索结果` : "完整榜单 · 点击即搜"}
        </ThemedText>
        {!!resultMeta && (
          <ThemedText style={dyn.resultCount} numberOfLines={1}>
            {resultMeta}
          </ThemedText>
        )}
      </View>
    </View>
  );

  /** 加载骨架屏（LibreTV ResultsSkeleton 同款思路） */
  const skeletonCards = (
    <View style={[dyn.skeletonGrid, isWide && dyn.cardGrid]}>
      {Array.from({ length: 6 }).map((_, index) => (
        <View key={`skeleton-${index}`} style={dyn.skeletonCard}>
          <View style={dyn.skeletonPoster} />
          <View style={dyn.skeletonBody}>
            <View style={dyn.skeletonLineWide} />
            <View style={dyn.skeletonLine} />
            <View style={dyn.skeletonLineShort} />
          </View>
        </View>
      ))}
    </View>
  );

  const renderResultBody = () => {
    // 1) 有结果：边搜边显示，加载中也不清屏
    if (hasResults) {
      if (visibleGroups.length === 0) {
        return (
          <View style={dyn.placeholder}>
            <Layers size={metrics.body + 12} color={Colors.text.disabled} />
            <ThemedText style={dyn.placeholderText}>{`「${classFilter}」下暂时没有结果`}</ThemedText>
            <ThemedText style={dyn.placeholderHint}>切换到「全部」查看其余分类</ThemedText>
            <StyledButton
              text="查看全部"
              variant="ghost"
              onPress={() => {
                setClassFilter("全部");
                setVisibleCount(RESULT_PAGE_SIZE);
              }}
              style={dyn.retryButton}
              textStyle={dyn.retryButtonTextAlt}
            />
          </View>
        );
      }
      return (
        <ScrollView style={dyn.resultScroll} contentContainerStyle={dyn.resultContent} showsVerticalScrollIndicator={false}>
          <View style={isWide ? dyn.cardGrid : undefined}>
            {pagedGroups.map((group, index) => renderCard(group, index))}
          </View>
          {remainingGroups > 0 && (
            <FocusablePressable
              style={dyn.loadMore}
              onPress={() => setVisibleCount((prev) => prev + RESULT_PAGE_SIZE)}
              accessibilityLabel="加载更多结果"
            >
              <ThemedText style={dyn.loadMoreText}>
                {`加载更多（还有 ${remainingGroups} 部）`}
              </ThemedText>
            </FocusablePressable>
          )}
        </ScrollView>
      );
    }
    // 2) 首屏加载（还没出任何结果）：骨架屏 + 进度文案
    if (phase === "loading") {
      return (
        <ScrollView style={dyn.resultScroll} contentContainerStyle={dyn.resultContent} showsVerticalScrollIndicator={false}>
          <View style={dyn.skeletonHead}>
            <ActivityDots color={Colors.brand.accent} />
            <View style={dyn.skeletonHeadText}>
              <ThemedText style={dyn.placeholderText}>
                {progress.total > 0 ? `正在检索 ${progress.total} 个源…` : "正在检索各源…"}
              </ThemedText>
              <ThemedText style={dyn.placeholderHint}>结果会随各源返回陆续出现</ThemedText>
            </View>
          </View>
          {skeletonCards}
        </ScrollView>
      );
    }
    // 3) 出错
    if (phase === "error") {
      return (
        <View style={dyn.placeholder}>
          <WifiOff size={metrics.body + 12} color={Colors.brand.rating} />
          <ThemedText style={dyn.errorText}>{error ?? "搜索失败"}</ThemedText>
          <ThemedText style={dyn.placeholderHint}>可点左侧榜单词条，或换个关键词</ThemedText>
          {searchedTerm.length > 0 && (
            <StyledButton
              text="重新搜索"
              variant="primary"
              onPress={() => void runSearch(searchedTerm)}
              style={dyn.retryButton}
              textStyle={dyn.retryButtonText}
            />
          )}
        </View>
      );
    }
    // 4) 搜到了但没结果：区分「没有可用点播源」与「关键词无结果」
    if (phase === "empty") {
      const noSource = progress.total === 0 && sources.length === 0;
      if (noSource) {
        return (
          <View style={dyn.placeholder}>
            <Layers size={metrics.body + 12} color={Colors.text.disabled} />
            <ThemedText style={dyn.placeholderText}>还没有可用的点播源</ThemedText>
            <ThemedText style={dyn.placeholderHint}>
              请先在设置中添加点播源并勾选，再回来搜索
            </ThemedText>
            <View style={dyn.emptyActions}>
              <StyledButton
                text="去设置添加源"
                variant="primary"
                onPress={() => router.push("/settings")}
                style={dyn.retryButton}
                textStyle={dyn.retryButtonText}
              />
              <StyledButton
                text="重新搜索"
                variant="ghost"
                onPress={() => void runSearch(searchedTerm)}
                style={dyn.retryButton}
                textStyle={dyn.retryButtonTextAlt}
              />
            </View>
          </View>
        );
      }
      return (
        <View style={dyn.placeholder}>
          <Search size={metrics.body + 12} color={Colors.text.disabled} />
          <ThemedText style={dyn.placeholderText}>{`没有找到「${searchedTerm}」`}</ThemedText>
          <ThemedText style={dyn.placeholderHint}>
            请尝试其他关键词、首字母，或更换点播源
          </ThemedText>
          <StyledButton
            text="清空重搜"
            variant="ghost"
            onPress={reset}
            style={dyn.retryButton}
            textStyle={dyn.retryButtonTextAlt}
          />
          <View style={dyn.emptySuggestWrap}>
            {HOT_TOP_ITEMS.slice(0, 3).map((item) => (
              <FocusablePressable
                key={`empty-${item.title}`}
                style={dyn.chip}
                onPress={() => quickSearch(item.title)}
                accessibilityLabel={`搜索 ${item.title}`}
              >
                <ThemedText style={dyn.chipText} numberOfLines={1}>
                  {item.title}
                </ThemedText>
              </FocusablePressable>
            ))}
          </View>
        </View>
      );
    }
    // 5) 未搜索：直接给榜单，不要求先打字
    return hotList;
  };

  const rightColumn = (
    <View style={[dyn.rightColumn, isWide && dyn.rightColumnWide]}>
      {resultHeader}
      {filterBar}
      {failureBanner}
      {sourceBar}
      <View style={dyn.resultPanel}>{renderResultBody()}</View>
    </View>
  );

  // ── 页面 ────────────────────────────────────────────────────────────────
  const body = (
    <ThemedView style={[commonStyles.container, dyn.container]}>
      {pageHeader}
      {versionCard}
      <View style={[dyn.columns, isWide && dyn.columnsWide]}>
        {leftColumn}
        {rightColumn}
      </View>
      <RemoteControlModal />
    </ThemedView>
  );

  if (deviceType === "tv") return body;

  return (
    <ResponsiveNavigation>
      <ResponsiveHeader title="搜索" showBackButton />
      {body}
    </ResponsiveNavigation>
  );
}

/** 源状态符号（LibreTV 风格）：超时 ⏱ / 失败 ✗ / 成功 ✓ / 空 ○ / 等待 … */
const statusSymbol = (source: SourceState): string => {
  switch (source.status) {
    case "ok":
      return "✓";
    case "empty":
      return "○";
    case "pending":
      return "…";
    case "timeout":
      return "⏱";
    case "canceled":
      return "⊘";
    default:
      return "✗";
  }
};

/** 源状态后缀：让「N 源」这句话在状态条上可读，不用猜符号含义 */
const statusSuffix = (source: SourceState): string => {
  switch (source.status) {
    case "ok":
      return ` ${source.count}`;
    case "empty":
      return " 无结果";
    case "pending":
      return " …";
    case "timeout":
      return " 超时";
    case "canceled":
      return " 已取消";
    default:
      return " 失败";
  }
};

/** 轻量加载指示：三点脉冲，避免为一个小转圈引入新依赖 */
function ActivityDots({ color }: { color: string }) {
  return (
    <View style={{ flexDirection: "row", gap: 6 }}>
      {[0, 1, 2].map((i) => (
        <View
          key={i}
          style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: color, opacity: 0.35 + i * 0.22 }}
        />
      ))}
    </View>
  );
}

/**
 * 样式。
 *
 * 分栏高度必须钉在 `m.contentHeight` 上：只写 flex:1 时，左栏（输入条 + 四个面板）
 * 在 720p 这类低高度屏上会把内容撑到屏幕外，右栏被挤成一条缝。
 */
const createStyles = (m: CompactMetrics, spacing: number) =>
  StyleSheet.create({
    container: { flex: 1, paddingHorizontal: spacing, paddingTop: spacing },

    // 页头（与音乐 / 广播页同一范式：渐变徽章 + 标题 + 副标题 + 操作）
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
      backgroundColor: Colors.brand.accent,
    },
    pageTitle: { fontSize: m.pageTitle, fontWeight: "bold", color: Colors.text.primary },
    pageSubtitle: { fontSize: m.caption, color: Colors.text.tertiary, marginTop: 2 },
    headerActions: { flexDirection: "row", alignItems: "center", gap: 6 },
    versionChip: {
      flexDirection: "row",
      alignItems: "center",
      gap: 4,
      paddingHorizontal: 9,
      paddingVertical: 5,
      borderRadius: 14,
      backgroundColor: Colors.surface.overlay,
      borderWidth: 1,
      borderColor: Colors.surface.border,
    },
    versionChipOn: { borderColor: Colors.brand.accent, backgroundColor: "rgba(0,230,168,0.10)" },
    versionChipText: { fontSize: m.caption, color: Colors.brand.accent },

    // 版本详情卡：自查「装的是不是新版」
    versionCard: {
      paddingHorizontal: 10,
      paddingVertical: 8,
      marginBottom: m.gapSm,
      borderRadius: m.radiusSm,
      backgroundColor: Colors.surface.raised,
      borderWidth: 1,
      borderColor: Colors.brand.accent,
      gap: 4,
    },
    versionCardRow: { flexDirection: "row", alignItems: "center", gap: 6 },
    versionCardTitle: { fontSize: m.caption + 1, fontWeight: "600", color: Colors.text.primary },
    versionCardText: { fontSize: m.caption, color: Colors.text.secondary },

    // 分栏
    columns: { flex: 1, flexDirection: "column", minHeight: 0, gap: m.gap },
    columnsWide: { flexDirection: "row", gap: m.gap * 1.5 },
    leftColumn: { flexShrink: 0, maxHeight: m.contentHeight },
    leftColumnWide: { width: m.leftWidth, flexShrink: 0, maxHeight: m.contentHeight },
    leftColumnContent: { flexGrow: 1, paddingBottom: spacing, gap: m.gapSm },

    // 输入台（胶囊）
    searchRow: { flexDirection: "row", alignItems: "center", gap: m.gapSm },
    inputBox: {
      flex: 1,
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      paddingHorizontal: 14,
      borderRadius: 999,
      backgroundColor: Colors.surface.overlay,
      borderWidth: 1,
      borderColor: Colors.surface.border,
    },
    inputBoxFocused: {
      borderColor: Colors.brand.accent,
      borderWidth: Math.max(2, m.focusBorderWidth),
      backgroundColor: "rgba(0,230,168,0.10)",
    },
    /** 历史下拉展开时，输入框下缘改直，与下拉面板拼成一体（LibreTV 同款） */
    inputBoxAttached: { borderBottomLeftRadius: 6, borderBottomRightRadius: 6 },
    input: { flex: 1, color: Colors.text.primary, fontSize: m.body, paddingVertical: 0 },

    // 历史下拉
    historyDropdown: {
      marginTop: -m.gapSm + 4,
      borderRadius: m.radiusSm,
      borderWidth: 1,
      borderColor: Colors.brand.accent,
      backgroundColor: Colors.surface.raised,
      paddingHorizontal: 8,
      paddingVertical: 6,
      gap: 2,
    },
    historyDropdownHead: {
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
      paddingHorizontal: 4,
      paddingVertical: 4,
    },
    historyHeadBtn: { paddingHorizontal: 6, paddingVertical: 2, borderRadius: 8 },
    historyRow: {
      flexDirection: "row",
      alignItems: "center",
      borderRadius: m.radiusSm - 2,
      backgroundColor: "transparent",
    },
    historyRowActive: { backgroundColor: "rgba(0,230,168,0.12)" },
    historyRowMain: {
      flex: 1,
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      paddingHorizontal: 6,
      paddingVertical: 8,
      minHeight: Math.max(36, Math.round(m.minTouchTarget * 0.8)),
    },
    historyRowText: { flex: 1, fontSize: m.body, color: Colors.text.primary },
    historyRowDel: {
      width: Math.max(32, Math.round(m.minTouchTarget * 0.75)),
      height: Math.max(32, Math.round(m.minTouchTarget * 0.75)),
      alignItems: "center",
      justifyContent: "center",
      borderRadius: m.radiusSm - 2,
    },

    // 输入提示 / 清空撤销
    noticeRow: {
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
      paddingHorizontal: 8,
      paddingVertical: 6,
      borderRadius: m.radiusSm,
      backgroundColor: "rgba(255,197,61,0.12)",
    },
    noticeText: { fontSize: m.caption, color: Colors.brand.rating },
    undoRow: {
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      paddingHorizontal: 8,
      paddingVertical: 4,
      borderRadius: m.radiusSm,
      backgroundColor: Colors.surface.raised,
      borderWidth: 1,
      borderColor: Colors.surface.border,
    },
    undoText: { flex: 1, fontSize: m.caption, color: Colors.text.secondary },
    undoBtn: { paddingHorizontal: 8, paddingVertical: 4, borderRadius: 8 },
    undoBtnText: { fontSize: m.caption, color: Colors.brand.accent, fontWeight: "600" },

    actionButton: {
      width: Math.max(m.minTouchTarget, 44),
      height: Math.max(m.minTouchTarget, 44),
      borderRadius: 999,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: Colors.surface.overlay,
      borderWidth: 1,
      borderColor: Colors.surface.border,
    },
    actionButtonPrimary: { backgroundColor: Colors.brand.accent, borderColor: Colors.brand.accent },
    metaRow: { flexDirection: "row", justifyContent: "space-between", gap: 8, paddingHorizontal: 2 },
    metaText: { fontSize: m.caption, color: Colors.text.disabled, flexShrink: 1 },
    metaHint: { fontSize: m.caption, color: Colors.text.tertiary },

    // 分类 / 排序
    filterBar: { gap: 6 },
    filterRow: { flexDirection: "row", flexWrap: "wrap", gap: 5 },
    filterChip: {
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: 14,
      backgroundColor: Colors.surface.raised,
      borderWidth: 1,
      borderColor: Colors.surface.border,
    },
    filterChipOn: { backgroundColor: Colors.brand.accent, borderColor: Colors.brand.accent },
    filterChipText: { fontSize: m.caption, color: Colors.text.secondary },
    filterChipTextOn: { fontSize: m.caption, color: Colors.brand.onAccent, fontWeight: "600" },
    sortRow: { flexDirection: "row", alignItems: "center", gap: 8 },
    sortChip: { paddingHorizontal: 4, paddingVertical: 2 },
    sortChipText: { fontSize: m.caption, color: Colors.text.disabled },
    sortChipTextOn: { fontSize: m.caption, color: Colors.brand.accent, fontWeight: "600" },

    // 探索面板
    panel: {
      backgroundColor: Colors.surface.raised,
      borderRadius: m.radius,
      borderWidth: 1,
      borderColor: Colors.surface.border,
      padding: m.cardPadding,
      gap: 8,
    },
    panelHeader: { flexDirection: "row", alignItems: "center", gap: 6 },
    panelTitle: { flex: 1, fontSize: m.caption + 1, fontWeight: "600", color: Colors.text.primary },
    panelNote: { fontSize: m.caption - 1, color: Colors.text.disabled },
    panelAction: { fontSize: m.caption, color: Colors.text.tertiary },

    chipWrap: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
    chip: {
      maxWidth: "100%",
      paddingHorizontal: 10,
      paddingVertical: 6,
      borderRadius: 14,
      backgroundColor: Colors.surface.overlay,
    },
    chipText: { fontSize: m.caption, color: Colors.text.secondary },

    rankChip: {
      maxWidth: "100%",
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
      paddingHorizontal: 9,
      paddingVertical: 6,
      borderRadius: 10,
      backgroundColor: Colors.surface.overlay,
    },
    rankChipNo: { fontSize: m.caption - 1, fontWeight: "700", color: Colors.brand.live },
    rankChipText: { flexShrink: 1, fontSize: m.caption, color: Colors.text.primary },

    suggestRow: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: 8,
      paddingHorizontal: 8,
      paddingVertical: 7,
      borderRadius: m.radiusSm,
    },
    suggestText: { flex: 1, fontSize: m.body, color: Colors.text.primary },
    suggestInitials: { fontSize: m.caption, color: Colors.text.disabled },

    letterWrap: { flexDirection: "row", flexWrap: "wrap", gap: 4 },
    letterChip: {
      minWidth: 26,
      height: 26,
      paddingHorizontal: 5,
      borderRadius: 8,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: Colors.surface.overlay,
    },
    letterChipOn: { backgroundColor: Colors.brand.accent },
    letterChipOff: { opacity: 0.3 },
    letterText: { fontSize: m.caption - 1, color: Colors.text.secondary },
    letterTextOn: { color: Colors.brand.onAccent, fontWeight: "700" },

    // 右栏
    rightColumn: { flex: 1, minWidth: 0, minHeight: 0, maxHeight: m.contentHeight, gap: m.gapSm },
    rightColumnWide: { flex: 1 },
    resultHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
    resultHeaderText: { flex: 1, minWidth: 0 },
    resultTitle: { fontSize: m.sectionTitle, fontWeight: "700", color: Colors.text.primary },
    resultCount: { fontSize: m.caption, color: Colors.text.tertiary, marginTop: 2 },

    // 失败源告警条（LibreTV FailedSourcesBar）
    failBanner: {
      backgroundColor: "rgba(255,197,61,0.08)",
      borderRadius: m.radiusSm,
      borderWidth: 1,
      borderColor: "rgba(255,197,61,0.35)",
      paddingHorizontal: 10,
      paddingVertical: 7,
      gap: 6,
    },
    failBannerHead: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 },
    failBannerTitle: { flex: 1, fontSize: m.caption, color: Colors.brand.rating, fontWeight: "600" },
    failChipRow: { flexDirection: "row", flexWrap: "wrap", gap: 5 },
    failChip: {
      maxWidth: 180,
      paddingHorizontal: 7,
      paddingVertical: 2,
      borderRadius: 8,
    },
    failChipTimeout: { backgroundColor: "rgba(255,197,61,0.16)" },
    failChipError: { backgroundColor: "rgba(255,107,107,0.16)" },
    failChipText: { fontSize: m.caption - 1, color: Colors.text.secondary },

    sourceBar: {
      backgroundColor: Colors.surface.raised,
      borderRadius: m.radiusSm,
      borderWidth: 1,
      borderColor: Colors.surface.border,
      paddingHorizontal: 10,
      paddingVertical: 8,
      gap: 6,
    },
    sourceSummaryRow: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 },
    sourceSummaryText: { fontSize: m.caption, color: Colors.text.secondary },
    sourceProgressText: { fontSize: m.caption - 1, color: Colors.brand.accent },
    sourceRail: { flexDirection: "row", flexWrap: "wrap", gap: 3 },
    sourceLight: { width: 14, height: 5, borderRadius: 3, backgroundColor: Colors.text.disabled },
    sourceLightOk: { backgroundColor: Colors.brand.accent },
    sourceLightEmpty: { backgroundColor: Colors.text.tertiary },
    sourceLightFail: { backgroundColor: Colors.brand.live },
    progressTrack: {
      height: 4,
      borderRadius: 2,
      backgroundColor: Colors.surface.overlay,
      overflow: "hidden",
    },
    progressFill: { height: 4, borderRadius: 2, backgroundColor: Colors.brand.accent },
    retryChip: {
      flexDirection: "row",
      alignItems: "center",
      gap: 3,
      paddingHorizontal: 7,
      paddingVertical: 2,
      borderRadius: 10,
      backgroundColor: "rgba(255,197,61,0.14)",
    },
    retryChipText: { fontSize: m.caption - 1, color: Colors.brand.rating },
    sourceChipRow: { flexDirection: "row", gap: 4, paddingRight: 4 },
    sourceChip: {
      maxWidth: 160,
      paddingHorizontal: 7,
      paddingVertical: 3,
      borderRadius: 8,
      backgroundColor: Colors.surface.overlay,
    },
    sourceChipOk: { backgroundColor: "rgba(0,230,168,0.14)" },
    sourceChipFail: { backgroundColor: "rgba(255,107,107,0.14)" },
    sourceChipText: { fontSize: m.caption - 1, color: Colors.text.secondary },

    resultPanel: { flex: 1, minHeight: 120 },
    resultScroll: { flex: 1 },
    resultContent: { paddingTop: 2, paddingBottom: spacing },
    cardGrid: { flexDirection: "row", flexWrap: "wrap", gap: m.gapSm },

    // 结果卡
    cardWrap: { position: "relative" },
    card: {
      flexDirection: "row",
      alignItems: "center",
      gap: m.gapSm,
      marginBottom: m.gapSm,
      padding: m.cardPadding * 0.7,
      borderRadius: m.radius,
      backgroundColor: Colors.surface.raised,
      borderWidth: 1,
      borderColor: "transparent",
      width: m.isWide ? Math.max(260, m.contentWidth * 0.46) : "100%",
    },
    cardOn: { borderColor: Colors.brand.accent },
    posterBox: {
      width: m.coverSize * 0.55,
      height: m.coverSize * 0.78,
      borderRadius: m.radiusSm,
      overflow: "hidden",
      flexShrink: 0,
      backgroundColor: Colors.surface.overlay,
    },
    poster: { width: "100%", height: "100%" },
    badgeSource: {
      position: "absolute",
      top: 4,
      right: 4,
      flexDirection: "row",
      alignItems: "center",
      gap: 2,
      paddingHorizontal: 4,
      paddingVertical: 1,
      borderRadius: 6,
      backgroundColor: Colors.brand.accent,
    },
    badgeSourceText: { fontSize: 9, fontWeight: "700", color: Colors.brand.onAccent },
    badgeYear: {
      position: "absolute",
      left: 4,
      bottom: 4,
      paddingHorizontal: 4,
      paddingVertical: 1,
      borderRadius: 5,
      backgroundColor: "rgba(0,0,0,0.65)",
    },
    badgeYearText: { fontSize: 9, color: "#fff" },
    cardBody: { flex: 1, minWidth: 0, gap: 3 },
    cardTitle: { fontSize: m.body, fontWeight: "600", color: Colors.text.primary },
    cardMeta: { fontSize: m.caption, color: Colors.text.tertiary },
    cardActionRow: { flexDirection: "row", alignItems: "center", gap: 4, marginTop: 2 },
    cardAction: { fontSize: m.caption, color: Colors.brand.accent },

    sourceList: {
      marginTop: -m.gapSm + 4,
      marginBottom: m.gapSm,
      paddingHorizontal: 8,
      paddingVertical: 4,
      borderRadius: m.radiusSm,
      backgroundColor: Colors.surface.overlay,
      gap: 2,
    },
    sourceItem: {
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
      paddingHorizontal: 6,
      paddingVertical: 6,
      borderRadius: m.radiusSm - 2,
    },
    sourceDot: { width: 5, height: 5, borderRadius: 3, backgroundColor: Colors.brand.accent },
    sourceItemText: { flex: 1, fontSize: m.caption, color: Colors.text.primary },
    sourceItemYear: { fontSize: m.caption - 1, color: Colors.text.disabled },

    // 加载更多（LibreTV 分页按钮）
    loadMore: {
      alignSelf: "center",
      marginTop: 4,
      paddingHorizontal: 18,
      paddingVertical: 10,
      borderRadius: 999,
      backgroundColor: Colors.surface.raised,
      borderWidth: 1,
      borderColor: Colors.surface.border,
      minHeight: Math.max(40, Math.round(m.minTouchTarget * 0.8)),
      justifyContent: "center",
    },
    loadMoreText: { fontSize: m.caption + 1, color: Colors.brand.accent, fontWeight: "600" },

    // 骨架屏
    skeletonHead: {
      flexDirection: "row",
      alignItems: "center",
      gap: 10,
      marginBottom: m.gapSm,
      paddingVertical: 4,
    },
    skeletonHeadText: { flex: 1, gap: 2 },
    skeletonGrid: { gap: m.gapSm },
    skeletonCard: {
      flexDirection: "row",
      alignItems: "center",
      gap: m.gapSm,
      padding: m.cardPadding * 0.7,
      borderRadius: m.radius,
      backgroundColor: Colors.surface.raised,
      borderWidth: 1,
      borderColor: Colors.surface.border,
      width: m.isWide ? Math.max(260, m.contentWidth * 0.46) : "100%",
    },
    skeletonPoster: {
      width: m.coverSize * 0.55,
      height: m.coverSize * 0.78,
      borderRadius: m.radiusSm,
      backgroundColor: Colors.surface.overlay,
    },
    skeletonBody: { flex: 1, gap: 8 },
    skeletonLineWide: { height: 14, width: "75%", borderRadius: 6, backgroundColor: Colors.surface.overlay },
    skeletonLine: { height: 10, width: "55%", borderRadius: 5, backgroundColor: Colors.surface.overlay },
    skeletonLineShort: { height: 10, width: "35%", borderRadius: 5, backgroundColor: Colors.surface.overlay },

    // 榜单
    hotContent: { paddingTop: 2, paddingBottom: spacing, gap: 6 },
    hotRow: { gap: 6 },
    hotItem: {
      flex: 1,
      flexDirection: "row",
      alignItems: "center",
      gap: 10,
      paddingHorizontal: 10,
      paddingVertical: 8,
      borderRadius: m.radiusSm,
      backgroundColor: Colors.surface.raised,
    },
    hotRank: { width: 24, fontSize: m.body, fontWeight: "700", color: Colors.text.disabled },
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
    errorText: { fontSize: m.body, color: Colors.brand.rating, textAlign: "center" },
    retryButton: { marginTop: 8, paddingHorizontal: 20 },
    retryButtonText: { fontSize: m.body, color: Colors.brand.onAccent },
    retryButtonTextAlt: { fontSize: m.body, color: Colors.text.primary },
    emptyActions: { flexDirection: "row", flexWrap: "wrap", gap: 8, justifyContent: "center" },
    emptySuggestWrap: { flexDirection: "row", flexWrap: "wrap", gap: 6, justifyContent: "center", marginTop: 6 },
  });
