/**
 * 搜索页（v2.8.1 · 第五次重构，界面版本 SEARCH-UI-R5）。
 *
 * 这一版按反馈重排界面：
 *   1) 「只显示与搜索相关的内容」：删除猜你想搜 / 榜单索引 / 热门榜单 /
 *      匹配影片 / 历史面板等探索区，以及页头的界面版本徽章与版本信息卡；
 *      首屏只留搜索框与一句输入引导，历史记录仅在输入框聚焦时下拉出现。
 *   2) 「结果占据画面主区域」：取消左右分栏，改为「顶部搜索栏 + 下方全宽结果区」
 *      的单列布局，影视卡片按可用宽度自适应成 2~4 列网格，电视 / 投影仪上
 *      不会再因为左侧探索栏挤压而显示不全。
 *   3) 保留并继续修复搜索能力：
 *        - 影视多源聚合与在线歌曲检索并发，影视 / 歌曲分区与 tab 切换；
 *        - TextInput 直接聚焦，提交后显式 blur，「唤出键盘」按钮可随时重新聚焦；
 *        - 常驻「清空搜索框」按钮，清空后复位全部状态并回到可输入态；
 *        - 历史下拉（聚焦展开、输入过滤、单条删除、清空可撤销）、手机扫码输入。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  Keyboard,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from "react-native";
import { useRouter } from "expo-router";
import {
  ArrowDownUp,
  History,
  Info,
  Keyboard as KeyboardIcon,
  Layers,
  Music2,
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
import { HOT_SEARCH_ITEMS } from "@/constants/HotSearch";
import type { MusicTrack } from "@/constants/AudioLibrary";
import { useCompactLayout, CompactMetrics } from "@/utils/DesignTokens";
import { getCommonResponsiveStyles } from "@/utils/ResponsiveStyles";
import { useResponsiveLayout } from "@/hooks/useResponsiveLayout";
import { useSafeTVEventHandler } from "@/hooks/useSafeTVEventHandler";
import { useRemoteControlStore } from "@/stores/remoteControlStore";
import { useSettingsStore } from "@/stores/settingsStore";
import Logger from "@/utils/Logger";

import type { SearchPhase, SongPhase, SourceState, TitleGroup } from "./types";
import { matchesInitials, isInitialsQuery } from "./normalize";
import { mergeIntoGroups, summarizeGroups } from "./group";
import { retryFailedSources, searchAllSources } from "./aggregator";
import { searchSongHits } from "./songs";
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

/** 超长关键词会拖慢采集源，前端先截断（与 LibreTV slice(0, 100) 同理） */
const MAX_KEYWORD_LENGTH = 40;
/** 输入停顿后自动触发搜索的防抖时长（毫秒）：打完一个词稍停即出结果，无需退出输入或点按钮 */
const SEARCH_DEBOUNCE_MS = 800;
/** 结果分批渲染：一次 60 部，避免十几个源上百条同时挂载拖垮电视端 */
const RESULT_PAGE_SIZE = 60;

/** 分类筛选项。className 来自各源，用词不统一，匹配时走宽松规则 */
const CLASS_FILTERS = ["全部", "电影", "剧集", "综艺", "动漫"] as const;
type ClassFilter = (typeof CLASS_FILTERS)[number];
type SortBy = "relevance" | "year" | "sources";
type ResultTab = "all" | "video" | "song";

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
  const { spacing, deviceType } = responsive;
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
  /** 歌曲检索（与影视并行，互不阻塞） */
  const [songs, setSongs] = useState<MusicTrack[]>([]);
  const [songPhase, setSongPhase] = useState<SongPhase>("idle");
  const [history, setHistory] = useState<string[]>([]);
  /** 清空历史前的快照：显示「撤销」入口，避免误清空无法恢复 */
  const [historyUndo, setHistoryUndo] = useState<string[] | null>(null);
  const [inputFocused, setInputFocused] = useState(false);
  /** 历史下拉是否展开：独立于输入框焦点，焦点移入历史列表时不会因输入框失焦而卸载 */
  const [historyOpen, setHistoryOpen] = useState(false);
  /** 历史下拉里键盘 ↑/↓ 高亮的下标，-1 表示没有高亮 */
  const [activeHistoryIndex, setActiveHistoryIndex] = useState(-1);
  /** 空关键词提交 / 输入受限时的即时提示（对齐 LibreTV 的「请输入搜索内容」） */
  const [inputNotice, setInputNotice] = useState<string | null>(null);
  /** 已展开源列表的剧（key），null 表示都收起 */
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  /** 分类筛选 / 排序 / 内容切换 */
  const [classFilter, setClassFilter] = useState<ClassFilter>("全部");
  const [sortBy, setSortBy] = useState<SortBy>("relevance");
  const [tab, setTab] = useState<ResultTab>("all");
  /** 分批渲染：当前展示到第几部 */
  const [visibleCount, setVisibleCount] = useState(RESULT_PAGE_SIZE);

  const inputRef = useRef<TextInput>(null);
  /** 输入框是否处于聚焦态（用于「唤出键盘」的延迟重试判断） */
  const inputFocusedRef = useRef(false);
  /** 在途检索的取消器：影视与歌曲各自独立，换关键词 / 离开页面都要 abort */
  const abortRef = useRef<AbortController | null>(null);
  const songAbortRef = useRef<AbortController | null>(null);
  /** 自动搜索防抖定时器：连续输入时只触发最后一次；卸载 / 清空 / 手动提交都要清掉 */
  const autoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 本轮连续输入中自动记住的历史词：后续自动搜索命中前缀时替换它，避免历史里塞满半截词 */
  const autoRememberRef = useRef<string | null>(null);
  /** 始终指向最新一次渲染的 runSearch，供防抖回调拿到最新关键词与状态 */
  const runSearchRef = useRef<
    ((raw?: string, options?: { keepFocus?: boolean; auto?: boolean }) => void) | null
  >(null);
  /** 输入框失焦后延迟收起历史的定时器：焦点移入历史行时会被取消 */
  const historyCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 当前焦点 / 按压是否落在历史面板内（是则输入框失焦不收起下拉） */
  const historyInsideRef = useRef(false);

  const dyn = useMemo(() => createStyles(metrics, spacing), [metrics, spacing]);

  /**
   * 显式唤出输入法。
   *
   * 关键：**先 blur 再延迟 focus**。搜索提交后如果只调用了 `Keyboard.dismiss()`，
   * TextInput 本身仍然持有焦点；此时再次调用 `focus()` 在 Android 上是 no-op，
   * 软键盘不会重新弹出 —— 用户看到的就是「输入过一次后再也调不出键盘」。
   * 先失焦、等桥接层把失焦同步给原生，再 focus，系统才会重新走
   * 「获得焦点 → 弹出输入法」这条路径。
   */
  const openKeyboard = useCallback(() => {
    const input = inputRef.current;
    if (!input) return;
    try {
      input.blur();
    } catch {
      /* 未挂载 / 不支持 blur 时忽略 */
    }
    setTimeout(() => {
      try {
        inputRef.current?.focus();
      } catch {
        /* 输入框已卸载或当前运行时不支持 focus */
      }
    }, 60);
    // 个别 Android TV 机型失焦同步较慢，再补一次（已聚焦时不会再重复弹）
    setTimeout(() => {
      if (inputFocusedRef.current) return;
      try {
        inputRef.current?.focus();
      } catch {
        /* ignore */
      }
    }, 220);
  }, []);

  // ── 历史 ────────────────────────────────────────────────────────────────
  useEffect(() => {
    void loadHistory().then(setHistory);
  }, []);

  const remember = useCallback(async (term: string) => {
    autoRememberRef.current = null;
    setHistory((prev) => {
      const next = pushHistory(prev, term);
      void saveHistory(next);
      return next;
    });
    setHistoryUndo(null);
  }, []);

  /**
   * 自动搜索专用的历史记录：连续输入时用最终词替换掉上一轮自动记住的前缀词，
   * 例如依次自动搜过「庆」「庆余」「庆余年」，历史里只保留「庆余年」。
   */
  const rememberAuto = useCallback((term: string) => {
    setHistory((prev) => {
      const prevAuto = autoRememberRef.current;
      const base =
        prevAuto && prevAuto !== term && (term.startsWith(prevAuto) || prevAuto.startsWith(term))
          ? removeHistory(prev, prevAuto)
          : prev;
      autoRememberRef.current = term;
      const next = pushHistory(base, term);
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
    autoRememberRef.current = null;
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

  /** 取消「延迟收起历史下拉」的定时器（焦点回到输入框或移入历史行时调用） */
  const cancelHistoryClose = useCallback(() => {
    if (historyCloseTimerRef.current) {
      clearTimeout(historyCloseTimerRef.current);
      historyCloseTimerRef.current = null;
    }
  }, []);

  /** 离开输入框 / 历史面板后稍作延迟再收起下拉，给焦点在二者之间切换留出时间 */
  const scheduleHistoryClose = useCallback(() => {
    cancelHistoryClose();
    historyCloseTimerRef.current = setTimeout(() => {
      historyCloseTimerRef.current = null;
      if (historyInsideRef.current) return;
      setHistoryOpen(false);
    }, 300);
  }, [cancelHistoryClose]);

  /** 卸载时取消在途请求与防抖定时器，避免结果写回已卸载组件 */
  useEffect(
    () => () => {
      abortRef.current?.abort();
      songAbortRef.current?.abort();
      if (autoTimerRef.current) {
        clearTimeout(autoTimerRef.current);
        autoTimerRef.current = null;
      }
      if (historyCloseTimerRef.current) {
        clearTimeout(historyCloseTimerRef.current);
        historyCloseTimerRef.current = null;
      }
    },
    [],
  );

  /** 收起键盘并释放输入框焦点（提交搜索 / 返回键都用这条路径） */
  const releaseInputFocus = useCallback(() => {
    Keyboard.dismiss();
    try {
      inputRef.current?.blur();
    } catch {
      /* ignore */
    }
    inputFocusedRef.current = false;
    historyInsideRef.current = false;
    cancelHistoryClose();
    setInputFocused(false);
    setHistoryOpen(false);
  }, [cancelHistoryClose]);

  /**
   * 执行搜索：影视与歌曲**并发**，任何一方先回来都先渲染。
   *
   * 每次搜索先 abort 上一轮 —— 连打两次关键词时，先发的请求若后返回
   * 会把新结果覆盖掉，这是必须防住的乱序问题（OrionTV / LibreTV 同样处理）。
   */
  const runSearch = useCallback(
    async (raw?: string, options?: { keepFocus?: boolean; auto?: boolean }) => {
      // 任何一次显式 / 自动搜索都先取消尚未触发的防抖，避免同一输入搜两遍
      if (autoTimerRef.current) {
        clearTimeout(autoTimerRef.current);
        autoTimerRef.current = null;
      }
      const auto = options?.auto === true;
      const keepFocus = auto || options?.keepFocus === true;
      let term = (typeof raw === "string" ? raw : keyword).trim().slice(0, MAX_KEYWORD_LENGTH);
      if (!term) {
        releaseInputFocus();
        setInputNotice("请输入搜索内容");
        openKeyboard();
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
      // 自动搜索（输入停顿触发）不退出输入模式：键盘保持打开，结果直接在下方刷新
      if (!keepFocus) releaseInputFocus();
      // 自动触发搜索说明用户正在连续输入，收起历史下拉把结果区域让出来
      else if (auto) {
        historyInsideRef.current = false;
        cancelHistoryClose();
        setHistoryOpen(false);
      }

      abortRef.current?.abort();
      songAbortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const songController = new AbortController();
      songAbortRef.current = songController;

      setPhase("loading");
      setSongPhase("loading");
      setError(null);
      setGroups([]);
      setSongs([]);
      setSources([]);
      setProgress({ done: 0, total: 0 });
      setSearchedTerm(term);
      setExpandedKey(null);
      setClassFilter("全部");
      setSortBy("relevance");
      setTab("all");
      setVisibleCount(RESULT_PAGE_SIZE);
      setActiveHistoryIndex(-1);
      if (auto) rememberAuto(term);
      else void remember(term);

      // 歌曲：多曲库聚合 + 超时兜底；失败 / 超时降级为空列表，不影响影视结果
      const songsTask = searchSongHits(term, { signal: songController.signal })
        .then((list) => {
          if (songController.signal.aborted) return;
          setSongs(list);
          setSongPhase(list.length > 0 ? "ready" : "empty");
        })
        .catch((err) => {
          if (songController.signal.aborted) return;
          logger.info("歌曲搜索失败:", err);
          setSongs([]);
          setSongPhase("error");
        });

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
      await songsTask;
    },
    [cancelHistoryClose, keyword, openKeyboard, releaseInputFocus, remember, rememberAuto],
  );
  runSearchRef.current = runSearch;

  const onSearchPress = useCallback(() => void runSearch(), [runSearch]);

  /** 点热搜 / 历史 / 建议：填词并立即搜 */
  const quickSearch = useCallback(
    (title: string) => {
      historyInsideRef.current = false;
      cancelHistoryClose();
      setHistoryOpen(false);
      setKeyword(title);
      setInputNotice(null);
      void runSearch(title);
    },
    [cancelHistoryClose, runSearch],
  );

  /**
   * 清空搜索框：正文、结果、状态一次性复位，回到探索态。
   * 清空按钮对触屏与遥控器都可达（FocusablePressable），清空后直接回到可输入状态。
   */
  const clearKeyword = useCallback(() => {
    abortRef.current?.abort();
    songAbortRef.current?.abort();
    if (autoTimerRef.current) {
      clearTimeout(autoTimerRef.current);
      autoTimerRef.current = null;
    }
    autoRememberRef.current = null;
    historyInsideRef.current = false;
    cancelHistoryClose();
    setHistoryOpen(false);
    setKeyword("");
    setGroups([]);
    setSongs([]);
    setSources([]);
    setProgress({ done: 0, total: 0 });
    setError(null);
    setPhase("idle");
    setSongPhase("idle");
    setSearchedTerm("");
    setExpandedKey(null);
    setClassFilter("全部");
    setSortBy("relevance");
    setTab("all");
    setVisibleCount(RESULT_PAGE_SIZE);
    setInputNotice(null);
    setActiveHistoryIndex(-1);
    openKeyboard();
  }, [cancelHistoryClose, openKeyboard]);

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
      // 返回键分段消费：展开的源 → 键盘 → 退页
      if (expandedKey) {
        setExpandedKey(null);
        return;
      }
      if (inputFocusedRef.current || inputFocused) {
        releaseInputFocus();
        return;
      }
      // 焦点落在历史列表 / 下拉仍展开时，返回键先收起历史，不直接退出页面
      if (historyOpen || historyInsideRef.current) {
        historyInsideRef.current = false;
        cancelHistoryClose();
        setHistoryOpen(false);
        return;
      }
      router.back();
    },
    [cancelHistoryClose, expandedKey, historyOpen, inputFocused, releaseInputFocus, router],
  );
  useSafeTVEventHandler(onTVEvent);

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

  /** 歌曲点击：带着歌名与歌手跳到音乐页，由音乐页检索并自动播放该曲 */
  const playSong = useCallback(
    (track: MusicTrack) => {
      router.push({
        pathname: "/music",
        params: {
          q: track.title,
          play: track.title,
          artist: track.artist,
          source: track.source ?? "",
        },
      });
    },
    [router],
  );

  // ── 派生数据 ────────────────────────────────────────────────────────────
  const hasVideo = groups.length > 0;
  const hasSongs = songs.length > 0;
  const hasResults = hasVideo || hasSongs;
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

  /** 结果网格列数：电视 / 投影按标尺列数铺满全宽，窄屏单列 */
  const gridColumns = isTVLike ? Math.max(2, Math.min(metrics.columns, 4)) : isWide ? 3 : 1;
  const gridCardWidth = Math.max(
    160,
    Math.floor(
      (metrics.contentWidth - spacing * 2 - metrics.gapSm * Math.max(0, gridColumns - 1)) /
        gridColumns,
    ),
  );

  /** 历史下拉：按当前输入过滤（LibreTV useSearchHistory 同款） */
  const historyMatches = useMemo(() => filterHistory(history, keyword), [history, keyword]);
  /** 显隐只由 historyOpen 控制：输入框失焦后焦点可继续移入历史列表并直接选择 */
  const historyDropdownVisible = historyOpen && shouldShowHistoryDropdown(historyMatches, keyword);

  /**
   * 输入变化：更新关键词并做 800ms 防抖，停顿后自动触发搜索（不退出输入模式）。
   * 连续输入时只保留最后一个定时器；清空输入则取消待触发的搜索。
   */
  const onChangeText = useCallback(
    (text: string) => {
      const next = text.slice(0, MAX_KEYWORD_LENGTH);
      setKeyword(next);
      setInputNotice(null);
      setActiveHistoryIndex(-1);
      if (autoTimerRef.current) {
        clearTimeout(autoTimerRef.current);
        autoTimerRef.current = null;
      }
      if (next.trim()) {
        cancelHistoryClose();
        setHistoryOpen(true);
        autoTimerRef.current = setTimeout(() => {
          autoTimerRef.current = null;
          runSearchRef.current?.(next, { auto: true });
        }, SEARCH_DEBOUNCE_MS);
      } else {
        autoRememberRef.current = null;
      }
    },
    [cancelHistoryClose],
  );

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
        releaseInputFocus();
      }
    },
    [historyMatches, keyword, releaseInputFocus],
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

  const onInputFocus = useCallback(() => {
    inputFocusedRef.current = true;
    cancelHistoryClose();
    setInputFocused(true);
    setHistoryOpen(true);
  }, [cancelHistoryClose]);

  const onInputBlur = useCallback(() => {
    inputFocusedRef.current = false;
    setInputFocused(false);
    // 焦点可能正移向历史列表：延迟收起，若历史行拿到焦点会取消这次收起
    if (historyInsideRef.current) {
      cancelHistoryClose();
    } else {
      scheduleHistoryClose();
    }
  }, [cancelHistoryClose, scheduleHistoryClose]);

  /** 历史行获得 / 失去焦点：获得时保持下拉展开，离开后延迟收起 */
  const onHistoryItemFocusChange = useCallback(
    (focused: boolean) => {
      historyInsideRef.current = focused;
      if (focused) {
        cancelHistoryClose();
        setHistoryOpen(true);
      } else {
        scheduleHistoryClose();
      }
    },
    [cancelHistoryClose, scheduleHistoryClose],
  );

  /** 点「唤出键盘」按钮：任何时刻都能重新把输入法弹出来 */
  const onKeyboardPress = useCallback(() => openKeyboard(), [openKeyboard]);

  // ── 页头：只留搜索标题，不再显示界面版本 / 构建指纹等更新信息 ──────────
  const pageHeader = (
    <View style={dyn.pageHeader}>
      <View style={dyn.pageTitleRow}>
        <View style={dyn.badge}>
          <Search size={metrics.body + 4} color={Colors.brand.onAccent} />
        </View>
        <ThemedText style={dyn.pageTitle}>搜索</ThemedText>
      </View>
    </View>
  );

  // ── 输入台（TextInput 直接作为焦点目标，触摸与遥控器都能直接聚焦）────────
  const searchRow = (
    <View style={dyn.searchRow}>
      <View
        style={[
          dyn.inputBox,
          inputFocused && dyn.inputBoxFocused,
          historyDropdownVisible && dyn.inputBoxAttached,
          { minHeight: Math.max(metrics.minTouchTarget, 44) },
        ]}
      >
        <View pointerEvents="none" style={dyn.inputIcon}>
          <Search size={metrics.body + 2} color={Colors.brand.accent} />
        </View>
        <TextInput
          ref={inputRef}
          style={dyn.input}
          value={keyword}
          onChangeText={onChangeText}
          onSubmitEditing={onSubmitEditing}
          onKeyPress={onInputKeyPress}
          onFocus={onInputFocus}
          onBlur={onInputBlur}
          placeholder="搜索电影、剧集、歌曲、歌手…"
          placeholderTextColor={Colors.text.disabled}
          returnKeyType="search"
          autoCapitalize="none"
          autoCorrect={false}
          blurOnSubmit
          editable
          focusable
          showSoftInputOnFocus
          accessibilityLabel="搜索关键词"
        />
        {keyword.length > 0 && (
          <FocusablePressable
            style={dyn.inputAction}
            onPress={clearKeyword}
            accessibilityLabel="清空搜索框"
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          >
            <X size={metrics.body} color={Colors.text.tertiary} />
          </FocusablePressable>
        )}
        <FocusablePressable
          style={dyn.inputAction}
          onPress={onKeyboardPress}
          accessibilityLabel="唤出键盘"
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
        >
          <KeyboardIcon size={metrics.body} color={Colors.text.secondary} />
        </FocusablePressable>
      </View>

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
          onPressIn={() => cancelHistoryClose()}
          onFocusedChange={onHistoryItemFocusChange}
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
            onPressIn={() => cancelHistoryClose()}
            onFocusedChange={onHistoryItemFocusChange}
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
            onPressIn={() => cancelHistoryClose()}
            onFocusedChange={onHistoryItemFocusChange}
            accessibilityLabel={`删除历史 ${item}`}
          >
            <X size={metrics.caption + 1} color={Colors.text.disabled} />
          </FocusablePressable>
        </View>
      ))}
    </View>
  );

  /** 未搜索时首屏直接展示最近搜索：不聚焦输入框、不手动输入也能用遥控器直接选 */
  const recentPanel = history.length > 0 && (
    <View style={dyn.recentPanel} accessibilityLabel="最近搜索面板">
      <View style={dyn.recentHead}>
        <History size={metrics.caption + 2} color={Colors.brand.accent} />
        <ThemedText style={dyn.panelTitle}>最近搜索</ThemedText>
        <ThemedText style={dyn.sectionNote} numberOfLines={1}>
          按确认键直接搜索
        </ThemedText>
        <FocusablePressable
          style={dyn.historyHeadBtn}
          onPress={() => void onClearHistory()}
          accessibilityLabel="清空最近搜索"
        >
          <ThemedText style={dyn.panelAction}>清空</ThemedText>
        </FocusablePressable>
      </View>
      <View style={dyn.recentChips}>
        {history.map((item) => (
          <FocusablePressable
            key={`recent-${item}`}
            style={dyn.recentChip}
            onPress={() => quickSearch(item)}
            accessibilityLabel={`最近搜索 ${item}`}
          >
            <History size={metrics.caption} color={Colors.text.tertiary} />
            <ThemedText style={dyn.recentChipText} numberOfLines={1}>
              {item}
            </ThemedText>
          </FocusablePressable>
        ))}
      </View>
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

  // ── 结果筛选条：内容切换（全部 / 影视 / 歌曲）+ 影视分类 + 排序 ──────────
  const filterBar = hasResults && (
    <View style={dyn.filterBar}>
      <View style={dyn.filterRow}>
        {(
          [
            ["all", "全部"],
            ["video", "影视"],
            ["song", "歌曲"],
          ] as const
        ).map(([key, label]) => {
          const count =
            key === "all" ? summary.titles + songs.length : key === "video" ? summary.titles : songs.length;
          const on = tab === key;
          return (
            <FocusablePressable
              key={key}
              style={[dyn.tabChip, on && dyn.tabChipOn]}
              onPress={() => {
                setTab(key);
                setExpandedKey(null);
              }}
              accessibilityLabel={`切换 ${label}`}
            >
              <ThemedText style={[dyn.tabChipText, on && dyn.tabChipTextOn]}>
                {`${label}${count > 0 ? ` ${count}` : ""}`}
              </ThemedText>
            </FocusablePressable>
          );
        })}
      </View>
      {hasVideo && tab !== "song" && (
        <>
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
              <FocusablePressable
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
              </FocusablePressable>
            ))}
          </View>
        </>
      )}
    </View>
  );

  // ── 搜索结果区（全宽主区域，不再有左侧探索栏）─────────────────────────
  // ── 失败源告警条（LibreTV FailedSourcesBar）──────────────────────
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
          {`${okCount}/${sources.length} 源有结果 · ${summary.titles} 部影视${hasSongs ? ` · ${songs.length} 首歌曲` : ""}`}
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

  // ── 右栏：影视结果卡 ────────────────────────────────────────────────────
  const renderCard = (group: TitleGroup, index: number) => {
    const expanded = expandedKey === group.key;
    const year = group.year ? group.year.slice(0, 4) : "";
    return (
      <View key={group.key} style={[dyn.cardWrap, { width: gridCardWidth }]}>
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

  /** 影视结果区：统计头 + 卡片网格 + 分批加载 */
  const videoSection = hasVideo && tab !== "song" && (
    <View style={dyn.section}>
      <View style={dyn.sectionHead}>
        <Layers size={metrics.caption + 3} color={Colors.brand.accent} />
        <ThemedText style={dyn.sectionTitle}>影视</ThemedText>
        <ThemedText style={dyn.sectionNote} numberOfLines={1}>
          {phase === "loading"
            ? `检索中 ${progress.done}/${progress.total || sources.length || "…"} 个源`
            : `${summary.titles} 部 · ${summary.entries} 条`}
        </ThemedText>
      </View>
      {visibleGroups.length === 0 ? (
        <View style={dyn.inlineEmpty}>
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
      ) : (
        <View style={dyn.cardGrid}>
          {pagedGroups.map((group, index) => renderCard(group, index))}
        </View>
      )}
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
    </View>
  );

  /** 歌曲结果区：点整行即跳转音乐页播放 */
  const songSection = tab !== "video" && (hasSongs || songPhase === "loading") && (
    <View style={dyn.section}>
      <View style={dyn.sectionHead}>
        <Music2 size={metrics.caption + 3} color={Colors.brand.accent} />
        <ThemedText style={dyn.sectionTitle}>歌曲</ThemedText>
        <ThemedText style={dyn.sectionNote} numberOfLines={1}>
          {songPhase === "loading"
            ? "正在检索歌曲…"
            : `${songs.length} 首 · 点击即播`}
        </ThemedText>
      </View>
      {hasSongs ? (
        songs.map((track) => (
          <FocusablePressable
            key={`song-${track.id}`}
            style={dyn.songRow}
            onPress={() => playSong(track)}
            accessibilityLabel={`播放歌曲 ${track.title}`}
          >
            <View style={dyn.songArt}>
              <Music2 size={metrics.body} color={Colors.brand.onAccent} />
            </View>
            <View style={dyn.songInfo}>
              <ThemedText style={dyn.songTitle} numberOfLines={1}>
                {track.title}
              </ThemedText>
              <ThemedText style={dyn.songMeta} numberOfLines={1}>
                {[track.artist, track.album, track.source].filter(Boolean).join(" · ")}
              </ThemedText>
            </View>
            <View style={dyn.songPlay}>
              <Play size={12} color={Colors.brand.onAccent} />
            </View>
          </FocusablePressable>
        ))
      ) : (
        <View style={dyn.inlineNote}>
          <ActivityDots color={Colors.brand.accent} />
          <ThemedText style={dyn.inlineNoteText}>正在检索在线曲库…</ThemedText>
        </View>
      )}
    </View>
  );

  const searching = phase === "loading" || songPhase === "loading";
  const showResultHeader = phase !== "idle" || searchedTerm.length > 0 || hasSongs;
  const resultMeta = useMemo(() => {
    if (!showResultHeader) return "";
    const parts: string[] = [];
    if (phase === "loading") {
      const total = progress.total || sources.length;
      parts.push(total > 0 ? `影视已就绪 ${progress.done}/${total} 个源…` : "正在检索影视源…");
    } else if (hasVideo) {
      parts.push(`${summary.titles} 部影片 · ${summary.entries} 条结果`);
    } else if (phase === "error") {
      parts.push("影视检索失败");
    } else if (phase === "empty") {
      parts.push(failedCount > 0 ? `影视 ${failedCount} 个源失败` : `${sources.length} 个影视源已检索`);
    }
    if (songPhase === "loading") parts.push("正在检索歌曲…");
    else if (hasSongs) parts.push(`${songs.length} 首歌曲`);
    else if (songPhase === "error") parts.push("歌曲服务暂不可用");
    else if (songPhase === "empty") parts.push("暂无歌曲");
    if (failedCount > 0 && hasVideo) parts.push(`${failedCount} 个源失败`);
    return parts.join(" · ");
  }, [
    failedCount,
    hasSongs,
    hasVideo,
    phase,
    progress.done,
    progress.total,
    showResultHeader,
    songPhase,
    songs.length,
    sources.length,
    summary.entries,
    summary.titles,
  ]);

  const resultHeader = showResultHeader && (
    <View style={dyn.resultHeader}>
      <View style={dyn.resultHeaderText}>
        <ThemedText style={dyn.resultTitle} numberOfLines={1}>
          {`“${searchedTerm}” 的搜索结果`}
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
    <View style={dyn.cardGrid}>
      {Array.from({ length: 6 }).map((_, index) => (
        <View key={`skeleton-${index}`} style={[dyn.skeletonCard, { width: gridCardWidth }]}>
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
    // 1) 未搜索：只给搜索引导，不再展示榜单 / 猜你想搜等非搜索内容
    if (!showResultHeader) {
      return (
        <View style={dyn.idleWrap}>
          {recentPanel}
          <View style={dyn.placeholder}>
            <Search size={metrics.body + 18} color={Colors.text.disabled} />
            <ThemedText style={dyn.placeholderText}>输入片名、剧集、歌曲或歌手开始搜索</ThemedText>
            <ThemedText style={dyn.placeholderHint}>
              支持拼音首字母（如 QYN → 庆余年），输入停顿后自动搜索，也可直接选择最近搜索
            </ThemedText>
          </View>
        </View>
      );
    }

    // 2) 首屏加载（影视与歌曲都没有任何结果）：骨架屏 + 进度文案
    const firstLoading = !hasResults && phase !== "error" && searching;
    if (firstLoading) {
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

    const showEmptyPlaceholder =
      !hasResults &&
      !searching &&
      (phase === "empty" || songPhase === "empty" || phase === "error" || songPhase === "error");
    const noVideoSource = phase === "empty" && sources.length === 0 && progress.total === 0;

    return (
      <ScrollView
        style={dyn.resultScroll}
        contentContainerStyle={dyn.resultContent}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        {phase === "error" && (
          <View style={dyn.errorBanner}>
            <WifiOff size={metrics.body + 2} color={Colors.brand.rating} />
            <View style={dyn.errorBannerText}>
              <ThemedText style={dyn.errorBannerTitle}>{error ?? "影视搜索失败"}</ThemedText>
              <ThemedText style={dyn.placeholderHint}>
                {hasSongs ? "歌曲结果仍可播放；影视可点右侧重试" : "可重新搜索，或直接点左侧榜单词条"}
              </ThemedText>
            </View>
            {searchedTerm.length > 0 && (
              <FocusablePressable
                style={dyn.retryBtn}
                onPress={() => void runSearch(searchedTerm)}
                accessibilityLabel="重新搜索"
              >
                <RefreshCw size={11} color={Colors.brand.onAccent} />
                <ThemedText style={dyn.retryBtnText}>重新搜索</ThemedText>
              </FocusablePressable>
            )}
          </View>
        )}

        {videoSection}

        {tab !== "song" && !hasVideo && phase === "loading" && (
          <View style={dyn.inlineNote}>
            <ActivityDots color={Colors.brand.accent} />
            <ThemedText style={dyn.inlineNoteText}>正在检索影视源…</ThemedText>
          </View>
        )}
        {tab !== "song" && !hasVideo && phase === "empty" && hasSongs && (
          <View style={dyn.inlineNote}>
            <Info size={metrics.caption + 1} color={Colors.text.tertiary} />
            <ThemedText style={dyn.inlineNoteText}>{`影视源未命中「${searchedTerm}」，可查看下方歌曲结果`}</ThemedText>
          </View>
        )}

        {songSection}

        {tab !== "video" && songPhase === "error" && (
          <View style={dyn.inlineNote}>
            <Info size={metrics.caption + 1} color={Colors.text.tertiary} />
            <ThemedText style={dyn.inlineNoteText}>歌曲服务暂不可用，可稍后重试或改用在线音乐页搜索</ThemedText>
          </View>
        )}

        {showEmptyPlaceholder && (
          <View style={dyn.placeholder}>
            <Search size={metrics.body + 12} color={Colors.text.disabled} />
            <ThemedText style={dyn.placeholderText}>{`没有找到「${searchedTerm}」`}</ThemedText>
            <ThemedText style={dyn.placeholderHint}>
              {noVideoSource
                ? "未获取到可用点播源：请到设置检查服务器地址与点播源配置"
                : "请尝试其他关键词、歌手、首字母，或更换点播源 / 曲库"}
            </ThemedText>
            <View style={dyn.emptyActions}>
              {noVideoSource && (
                <StyledButton
                  text="去设置添加源"
                  variant="primary"
                  onPress={() => router.push("/settings")}
                  style={dyn.retryButton}
                  textStyle={dyn.retryButtonText}
                />
              )}
              <StyledButton
                text="清空重搜"
                variant="ghost"
                onPress={clearKeyword}
                style={dyn.retryButton}
                textStyle={dyn.retryButtonTextAlt}
              />
            </View>
          </View>
        )}
      </ScrollView>
    );
  };

  // ── 页面：顶部搜索栏 + 下方全宽结果主区域（单列，不再左右分栏）──────────
  const body = (
    <ThemedView style={[commonStyles.container, dyn.container]}>
      {pageHeader}
      <View style={dyn.searchStack}>
        {searchRow}
        {historyDropdown}
      </View>
      {inputNoticeRow}
      {undoRow}
      <View style={dyn.resultsMain}>
        {resultHeader}
        {filterBar}
        {failureBanner}
        {sourceBar}
        <View style={dyn.resultPanel}>{renderResultBody()}</View>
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

    // 页头（只保留搜索标题，不显示版本 / 构建信息）
    pageHeader: {
      flexDirection: "row",
      alignItems: "center",
      marginBottom: m.gapSm,
      marginTop: m.isTVLike ? m.gap / 2 : 0,
      gap: 8,
    },
    pageTitleRow: { flexDirection: "row", alignItems: "center", gap: 8 },
    badge: {
      width: Math.max(Math.round(m.minTouchTarget * 0.72), m.headerHeight - 8),
      height: Math.max(Math.round(m.minTouchTarget * 0.72), m.headerHeight - 8),
      borderRadius: m.radiusSm - 2,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: Colors.brand.accent,
    },
    pageTitle: { fontSize: m.pageTitle, fontWeight: "bold", color: Colors.text.primary },

    // 主布局：搜索栏在上，结果区占满下方全部可用区域（电视 / 投影仪不再被左栏挤压）
    searchStack: { position: "relative", zIndex: 20 },
    resultsMain: { flex: 1, minHeight: 0, width: "100%", marginTop: m.gapSm },
    idleWrap: { flex: 1, minHeight: 0, width: "100%" },

    // 输入台（胶囊）
    searchRow: { flexDirection: "row", alignItems: "center", gap: m.gapSm },
    inputBox: {
      flex: 1,
      minWidth: 0,
      flexDirection: "row",
      alignItems: "center",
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
    inputIcon: {
      position: "absolute",
      left: 12,
      top: 0,
      bottom: 0,
      justifyContent: "center",
      alignItems: "center",
    },
    input: {
      flex: 1,
      minWidth: 0,
      color: Colors.text.primary,
      fontSize: m.body,
      paddingVertical: 0,
      paddingLeft: 36,
      paddingRight: 6,
      minHeight: Math.max(38, Math.round(m.minTouchTarget * 0.9)),
    },
    inputAction: {
      width: Math.max(34, Math.round(m.minTouchTarget * 0.8)),
      height: Math.max(34, Math.round(m.minTouchTarget * 0.8)),
      borderRadius: 999,
      alignItems: "center",
      justifyContent: "center",
      marginRight: 2,
    },

    // 历史下拉（绝对定位浮在结果区上方，展开时不挤压结果布局）
    historyDropdown: {
      position: "absolute",
      left: 0,
      right: 0,
      top: "100%",
      marginTop: 4,
      zIndex: 30,
      elevation: 8,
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

    // 首屏最近搜索面板（非下拉，常驻在输入引导上方，遥控器可直接移入选择）
    recentPanel: {
      borderRadius: m.radius,
      borderWidth: 1,
      borderColor: Colors.surface.border,
      backgroundColor: Colors.surface.raised,
      paddingHorizontal: 10,
      paddingVertical: 8,
      gap: 8,
    },
    recentHead: { flexDirection: "row", alignItems: "center", gap: 6 },
    recentChips: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
    recentChip: {
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
      maxWidth: "46%",
      paddingHorizontal: 10,
      paddingVertical: 6,
      minHeight: Math.max(36, Math.round(m.minTouchTarget * 0.8)),
      borderRadius: 999,
      borderWidth: 1,
      borderColor: Colors.surface.border,
      backgroundColor: Colors.surface.overlay,
    },
    recentChipText: { fontSize: m.caption + 1, color: Colors.text.primary, flexShrink: 1 },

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

    // 结果头
    resultHeader: { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 6 },
    resultHeaderText: { flex: 1, minWidth: 0 },
    resultTitle: { fontSize: m.sectionTitle, fontWeight: "700", color: Colors.text.primary },
    resultCount: { fontSize: m.caption, color: Colors.text.tertiary, marginTop: 2 },

    // 内容切换 / 分类 / 排序
    filterBar: { gap: 6, marginBottom: 6 },
    filterRow: { flexDirection: "row", flexWrap: "wrap", gap: 5 },
    tabChip: {
      paddingHorizontal: 12,
      paddingVertical: 5,
      borderRadius: 999,
      backgroundColor: Colors.surface.overlay,
      borderWidth: 1,
      borderColor: Colors.surface.border,
    },
    tabChipOn: { backgroundColor: Colors.brand.accent, borderColor: Colors.brand.accent },
    tabChipText: { fontSize: m.caption, color: Colors.text.secondary, fontWeight: "600" },
    tabChipTextOn: { color: Colors.brand.onAccent },
    filterChip: {
      paddingHorizontal: 10,
      paddingVertical: 4,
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

    panelHeader: { flexDirection: "row", alignItems: "center", gap: 6 },
    panelTitle: { fontSize: m.body, fontWeight: "600", color: Colors.text.primary },
    panelAction: { fontSize: m.caption, color: Colors.brand.accent, fontWeight: "600" },

    // 失败源告警条
    failBanner: {
      borderRadius: m.radiusSm,
      borderWidth: 1,
      borderColor: "rgba(255,197,61,0.35)",
      backgroundColor: "rgba(255,197,61,0.08)",
      paddingHorizontal: 10,
      paddingVertical: 8,
      gap: 6,
      marginBottom: 6,
    },
    failBannerHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
    failBannerTitle: { fontSize: m.caption + 1, fontWeight: "600", color: Colors.brand.rating },
    retryChip: {
      flexDirection: "row",
      alignItems: "center",
      gap: 4,
      paddingHorizontal: 8,
      paddingVertical: 4,
      borderRadius: 999,
      backgroundColor: "rgba(255,197,61,0.16)",
      borderWidth: 1,
      borderColor: "rgba(255,197,61,0.4)",
    },
    retryChipText: { fontSize: m.caption, color: Colors.brand.rating, fontWeight: "600" },
    failChipRow: { flexDirection: "row", flexWrap: "wrap", gap: 5 },
    failChip: {
      paddingHorizontal: 7,
      paddingVertical: 3,
      borderRadius: 8,
      borderWidth: 1,
      maxWidth: "100%",
    },
    failChipTimeout: { borderColor: "rgba(255,197,61,0.45)", backgroundColor: "rgba(255,197,61,0.10)" },
    failChipError: { borderColor: "rgba(255,59,71,0.45)", backgroundColor: "rgba(255,59,71,0.10)" },
    failChipText: { fontSize: m.caption, color: Colors.text.secondary },

    // 源状态条
    sourceBar: {
      backgroundColor: Colors.surface.raised,
      borderRadius: m.radiusSm,
      borderWidth: 1,
      borderColor: Colors.surface.border,
      paddingHorizontal: 10,
      paddingVertical: 8,
      gap: 6,
      marginBottom: 6,
    },
    sourceSummaryRow: { flexDirection: "row", alignItems: "center", gap: 6 },
    sourceSummaryText: { flex: 1, fontSize: m.caption, color: Colors.text.secondary },
    sourceProgressText: { fontSize: m.caption, color: Colors.brand.accent },
    sourceRail: { flexDirection: "row", gap: 3, flexWrap: "wrap" },
    sourceLight: { width: 14, height: 6, borderRadius: 3, backgroundColor: Colors.surface.border },
    sourceLightOk: { backgroundColor: Colors.brand.accent },
    sourceLightEmpty: { backgroundColor: Colors.text.disabled },
    sourceLightFail: { backgroundColor: Colors.brand.live },
    progressTrack: { height: 4, borderRadius: 2, backgroundColor: Colors.surface.overlay, overflow: "hidden" },
    progressFill: { height: 4, borderRadius: 2, backgroundColor: Colors.brand.accent },
    sourceChipRow: { gap: 6, paddingRight: 4 },
    sourceChip: {
      paddingHorizontal: 7,
      paddingVertical: 3,
      borderRadius: 8,
      backgroundColor: Colors.surface.overlay,
      borderWidth: 1,
      borderColor: Colors.surface.border,
    },
    sourceChipOk: { borderColor: "rgba(0,230,168,0.4)" },
    sourceChipFail: { borderColor: "rgba(255,59,71,0.45)" },
    sourceChipText: { fontSize: m.caption, color: Colors.text.secondary },

    // 结果面板
    resultPanel: { flex: 1, minHeight: 0 },
    resultScroll: { flex: 1 },
    resultContent: { paddingBottom: spacing, gap: 8 },
    section: { gap: 8 },
    sectionHead: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 2 },
    sectionTitle: { fontSize: m.body, fontWeight: "700", color: Colors.text.primary },
    sectionNote: { flex: 1, fontSize: m.caption, color: Colors.text.tertiary },
    inlineNote: {
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      paddingHorizontal: 10,
      paddingVertical: 8,
      borderRadius: m.radiusSm,
      backgroundColor: Colors.surface.raised,
      borderWidth: 1,
      borderColor: Colors.surface.border,
    },
    inlineNoteText: { flex: 1, fontSize: m.caption, color: Colors.text.secondary },
    inlineEmpty: {
      alignItems: "center",
      paddingVertical: 18,
      gap: 6,
      borderRadius: m.radiusSm,
      backgroundColor: Colors.surface.raised,
      borderWidth: 1,
      borderColor: Colors.surface.border,
    },

    // 影视卡片：按可用宽度铺满全宽网格
    cardGrid: { flexDirection: "row", flexWrap: "wrap", gap: m.gapSm },
    cardWrap: {},
    card: {
      flexDirection: "row",
      gap: m.gapSm,
      padding: m.cardPadding,
      borderRadius: m.radius,
      backgroundColor: Colors.surface.raised,
      borderWidth: 1,
      borderColor: Colors.surface.border,
    },
    cardOn: { borderColor: Colors.brand.accent },
    posterBox: {
      width: Math.max(58, Math.round(m.coverSize * 0.62)),
      height: Math.max(82, Math.round(m.coverSize * 0.86)),
      borderRadius: m.radiusSm,
      overflow: "hidden",
      backgroundColor: Colors.surface.overlay,
    },
    poster: { width: "100%", height: "100%" },
    badgeSource: {
      position: "absolute",
      top: 4,
      left: 4,
      flexDirection: "row",
      alignItems: "center",
      gap: 2,
      paddingHorizontal: 5,
      paddingVertical: 2,
      borderRadius: 999,
      backgroundColor: Colors.brand.accent,
    },
    badgeSourceText: { fontSize: 10, fontWeight: "700", color: Colors.brand.onAccent },
    badgeYear: {
      position: "absolute",
      right: 3,
      bottom: 3,
      paddingHorizontal: 5,
      paddingVertical: 1,
      borderRadius: 6,
      backgroundColor: Colors.surface.scrim,
    },
    badgeYearText: { fontSize: 9, color: Colors.text.primary },
    cardBody: { flex: 1, minWidth: 0, justifyContent: "center", gap: 4 },
    cardTitle: { fontSize: m.body, fontWeight: "600", color: Colors.text.primary },
    cardMeta: { fontSize: m.caption, color: Colors.text.tertiary },
    cardActionRow: { flexDirection: "row", alignItems: "center", gap: 4 },
    cardAction: { fontSize: m.caption, color: Colors.brand.accent, fontWeight: "600" },
    sourceList: { marginTop: 6, gap: 5 },
    sourceItem: {
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      paddingHorizontal: 10,
      paddingVertical: 7,
      borderRadius: m.radiusSm,
      backgroundColor: Colors.surface.overlay,
      borderWidth: 1,
      borderColor: Colors.surface.border,
    },
    sourceDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: Colors.brand.accent },
    sourceItemText: { flex: 1, fontSize: m.caption + 1, color: Colors.text.primary },
    sourceItemYear: { fontSize: m.caption, color: Colors.text.disabled },
    loadMore: {
      alignItems: "center",
      paddingVertical: 10,
      borderRadius: m.radiusSm,
      backgroundColor: Colors.surface.overlay,
      borderWidth: 1,
      borderColor: Colors.surface.border,
    },
    loadMoreText: { fontSize: m.caption + 1, color: Colors.brand.accent, fontWeight: "600" },

    // 歌曲列表
    songRow: {
      flexDirection: "row",
      alignItems: "center",
      gap: 10,
      paddingHorizontal: 10,
      paddingVertical: 8,
      borderRadius: m.radiusSm,
      backgroundColor: Colors.surface.raised,
      borderWidth: 1,
      borderColor: Colors.surface.border,
    },
    songArt: {
      width: Math.max(36, Math.round(m.minTouchTarget * 0.8)),
      height: Math.max(36, Math.round(m.minTouchTarget * 0.8)),
      borderRadius: m.radiusSm,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: "rgba(0,230,168,0.16)",
    },
    songInfo: { flex: 1, minWidth: 0, gap: 2 },
    songTitle: { fontSize: m.body, fontWeight: "600", color: Colors.text.primary },
    songMeta: { fontSize: m.caption, color: Colors.text.tertiary },
    songPlay: {
      width: 28,
      height: 28,
      borderRadius: 14,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: Colors.brand.accent,
    },

    // 错误 / 空态
    errorBanner: {
      flexDirection: "row",
      alignItems: "center",
      gap: 10,
      padding: 10,
      borderRadius: m.radiusSm,
      backgroundColor: "rgba(255,59,71,0.08)",
      borderWidth: 1,
      borderColor: "rgba(255,59,71,0.35)",
    },
    errorBannerText: { flex: 1, minWidth: 0, gap: 2 },
    errorBannerTitle: { fontSize: m.caption + 1, fontWeight: "600", color: Colors.text.primary },
    retryBtn: {
      flexDirection: "row",
      alignItems: "center",
      gap: 4,
      paddingHorizontal: 10,
      paddingVertical: 6,
      borderRadius: 999,
      backgroundColor: Colors.brand.accent,
    },
    retryBtnText: { fontSize: m.caption, fontWeight: "700", color: Colors.brand.onAccent },
    placeholder: {
      alignItems: "center",
      justifyContent: "center",
      paddingVertical: 28,
      paddingHorizontal: 16,
      gap: 8,
      flex: 1,
    },
    placeholderText: { fontSize: m.body, fontWeight: "600", color: Colors.text.primary, textAlign: "center" },
    placeholderHint: { fontSize: m.caption, color: Colors.text.tertiary, textAlign: "center" },
    errorText: { fontSize: m.body, color: Colors.brand.live, textAlign: "center" },
    emptyActions: { flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" },
    retryButton: { minWidth: 96 },
    retryButtonText: { fontSize: m.caption + 1 },
    retryButtonTextAlt: { fontSize: m.caption + 1 },

    // 骨架屏
    skeletonGrid: { gap: m.gapSm },
    skeletonHead: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 6 },
    skeletonHeadText: { flex: 1, gap: 2 },
    skeletonCard: {
      flexDirection: "row",
      gap: m.gapSm,
      padding: m.cardPadding,
      borderRadius: m.radius,
      backgroundColor: Colors.surface.raised,
      borderWidth: 1,
      borderColor: Colors.surface.border,
    },
    skeletonPoster: {
      width: Math.max(58, Math.round(m.coverSize * 0.62)),
      height: Math.max(82, Math.round(m.coverSize * 0.86)),
      borderRadius: m.radiusSm,
      backgroundColor: Colors.surface.overlay,
    },
    skeletonBody: { flex: 1, justifyContent: "center", gap: 6 },
    skeletonLineWide: { height: 12, width: "72%", borderRadius: 6, backgroundColor: Colors.surface.overlay },
    skeletonLine: { height: 10, width: "48%", borderRadius: 5, backgroundColor: Colors.surface.overlay },
    skeletonLineShort: { height: 10, width: "30%", borderRadius: 5, backgroundColor: Colors.surface.overlay },
  });
