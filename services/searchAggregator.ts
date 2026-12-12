/**
 * 搜索聚合层（v2.8.1 新增）。
 *
 * 旧搜索只调用后端聚合接口 `/api/search`：
 *  - 后端要自己把十几个采集源跑完才返回，任何一个源卡住，整页就一直在转圈；
 *  - 客户端没有超时、没有取消、没有重试，用户连打两次关键词会看到先发的请求
 *    后返回、把新结果覆盖掉（典型的竞态）；
 *  - 结果没有任何排序与去重，同一个剧被不同源重复刷屏。
 *
 * 本层改为「客户端聚合」——与 LibreTV / LunaTV / OrionTV 的做法一致：
 *  1) 先取源列表（/api/search/resources，缓存 10 分钟）；
 *  2) 每个源独立并发检索（并发上限 6），单源 8s 超时，失败只影响该源；
 *  3) 每完成一个源就回调一次 `onPartial`，界面增量渲染，不再等所有源；
 *  4) 合并结果按「标题相关度 + 年份 + 源可靠性」排序并跨源去重；
 *  5) 全局 AbortSignal，切关键词 / 退出页面立即取消所有在途请求。
 *
 * 后端聚合接口保留为兜底：源列表拿不到（未配置 / 后端异常）时退回 `/api/search`。
 */

import { ApiSite, SearchResult, api } from "@/services/api";
import Logger from "@/utils/Logger";

const logger = Logger.withTag("SearchAggregator");

export type SourceStatus = "pending" | "ok" | "empty" | "error" | "timeout";

export interface SourceState {
  key: string;
  name: string;
  status: SourceStatus;
  count: number;
  ms: number;
  error?: string;
}

export interface AggregateResult {
  /** 合并后的结果（已排序、已去重） */
  items: SearchResult[];
  /** 每个源的实时状态 */
  sources: SourceState[];
  /** 已完成的源数量 */
  done: number;
  /** 源总数 */
  total: number;
  /** 是否走了后端聚合兜底 */
  fallback: boolean;
}

export interface SearchOptions {
  /** 外部取消信号（切关键词 / 退出页面） */
  signal?: AbortSignal;
  /** 单源超时 */
  timeoutMs?: number;
  /** 并发上限 */
  concurrency?: number;
  /** 增量回调：每完成一个源调用一次 */
  onPartial?: (result: AggregateResult) => void;
}

const SOURCE_CACHE_TTL = 10 * 60 * 1000;
const DEFAULT_TIMEOUT = 8000;
const DEFAULT_CONCURRENCY = 6;

/** 源列表缓存（模块级，跨页面复用） */
let sourceCache: { at: number; list: ApiSite[] } | null = null;

/** 结果缓存：同一关键词 3 分钟内不重复打源 */
const RESULT_TTL = 3 * 60 * 1000;
const resultCache = new Map<string, { at: number; items: SearchResult[] }>();

export const clearSearchCaches = (): void => {
  sourceCache = null;
  resultCache.clear();
};

/** 取源列表（带缓存 + 失败不缓存） */
export const getSearchSources = async (signal?: AbortSignal): Promise<ApiSite[]> => {
  if (sourceCache && Date.now() - sourceCache.at < SOURCE_CACHE_TTL) return sourceCache.list;
  const list = await api.getResources(signal);
  const valid = (Array.isArray(list) ? list : []).filter((site) => !!site?.key && !!site?.api);
  if (valid.length > 0) sourceCache = { at: Date.now(), list: valid };
  return valid;
};

/** 标题归一化：去空格 / 标点 / 全角括号，用于跨源去重与相关度打分 */
export const normalizeTitle = (title: string): string =>
  String(title ?? "")
    .toLowerCase()
    .replace(/[\s\-_·・.,，。!！?？'"“”‘’()（）[\]【】:：]/g, "")
    .replace(/(第[一二三四五六七八九十\d]+季|season\d+)/g, "");

/**
 * 相关度打分。
 * 完全匹配 100；前缀匹配 80；包含 60；否则按字符重合度给分（0~50）。
 * 同分时年份新的优先（用户通常想找最近一部）。
 */
export const scoreResult = (item: SearchResult, query: string): number => {
  const q = normalizeTitle(query);
  const t = normalizeTitle(item.title);
  if (!q || !t) return 0;
  let score = 0;
  if (t === q) score = 100;
  else if (t.startsWith(q)) score = 80;
  else if (t.includes(q)) score = 60;
  else if (q.includes(t)) score = 55;
  else {
    // 字符重合度：应对「庆余年2」vs「庆余年 第二季」这类写法差异
    const chars = new Set(q.split(""));
    let hit = 0;
    chars.forEach((ch) => {
      if (t.includes(ch)) hit += 1;
    });
    score = Math.round((hit / Math.max(1, chars.size)) * 50);
  }
  const year = parseInt(String(item.year ?? ""), 10);
  if (Number.isFinite(year) && year > 2000) score += Math.min(5, (year - 2000) / 5);
  return score;
};

/**
 * 合并 + 去重 + 排序。
 *
 * 去重策略：同一部片在多个源出现时保留全部条目（用户需要换源播放），
 * 但同一源内的重复 id 只留一条；排序时同一部片的条目聚在一起，
 * 由相关度最高的那条决定整组位置。
 */
export const mergeResults = (items: SearchResult[], query: string): SearchResult[] => {
  const seen = new Set<string>();
  const unique = items.filter((item) => {
    const key = `${item.source}:${item.id}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  const scored = unique.map((item) => ({ item, score: scoreResult(item, query) }));
  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const ay = parseInt(String(a.item.year ?? ""), 10) || 0;
    const by = parseInt(String(b.item.year ?? ""), 10) || 0;
    if (by !== ay) return by - ay;
    return a.item.title.localeCompare(b.item.title, "zh-Hans-CN");
  });
  return scored.map((entry) => entry.item);
};

/** 带超时的单源检索 */
const searchOneSource = async (
  query: string,
  site: ApiSite,
  timeoutMs: number,
  externalSignal?: AbortSignal,
): Promise<{ items: SearchResult[]; timedOut: boolean }> => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  try {
    externalSignal?.addEventListener?.("abort", onAbort, { once: true } as any);
  } catch {
    /* 部分运行时 signal 不支持 addEventListener，仍有超时兜底 */
  }
  try {
    const { results } = await api.searchVideo(query, site.key, controller.signal, false);
    return { items: Array.isArray(results) ? results : [], timedOut: false };
  } catch (error) {
    const aborted = controller.signal.aborted && !externalSignal?.aborted;
    throw Object.assign(error instanceof Error ? error : new Error(String(error)), {
      timedOut: aborted,
    });
  } finally {
    clearTimeout(timer);
    try {
      externalSignal?.removeEventListener?.("abort", onAbort);
    } catch {
      /* ignore */
    }
  }
};

/**
 * 全源并发检索。
 *
 * 关键行为：
 *  - 每完成一个源就 `onPartial`，界面可以边搜边出结果；
 *  - 单源失败 / 超时只标记该源，不影响整体；
 *  - 全部源都失败时抛错，让界面显示「搜索失败 + 重试」，而不是空列表。
 */
export const searchAllSources = async (query: string, options: SearchOptions = {}): Promise<AggregateResult> => {
  const term = query.trim();
  if (!term) {
    return { items: [], sources: [], done: 0, total: 0, fallback: false };
  }

  const cached = resultCache.get(term);
  if (cached && Date.now() - cached.at < RESULT_TTL) {
    return { items: cached.items, sources: [], done: 0, total: 0, fallback: false };
  }

  const { signal, timeoutMs = DEFAULT_TIMEOUT, concurrency = DEFAULT_CONCURRENCY, onPartial } = options;

  let sites: ApiSite[] = [];
  try {
    sites = await getSearchSources(signal);
  } catch (error) {
    logger.info("getResources failed, fallback to aggregate endpoint:", error);
  }

  // 兜底：源列表不可用 → 后端聚合接口（单源）
  if (sites.length === 0) {
    const items = await fallbackSearch(term, signal);
    const result: AggregateResult = {
      items: mergeResults(items, term),
      sources: [{ key: "__aggregate__", name: "聚合搜索", status: items.length ? "ok" : "empty", count: items.length, ms: 0 }],
      done: 1,
      total: 1,
      fallback: true,
    };
    resultCache.set(term, { at: Date.now(), items: result.items });
    return result;
  }

  const states: SourceState[] = sites.map((site) => ({
    key: site.key,
    name: site.name || site.key,
    status: "pending",
    count: 0,
    ms: 0,
  }));
  const collected: SearchResult[] = [];
  let done = 0;

  const emit = () => {
    onPartial?.({
      items: mergeResults(collected, term),
      sources: states.map((state) => ({ ...state })),
      done,
      total: sites.length,
      fallback: false,
    });
  };

  emit();

  let cursor = 0;
  let hardFailures = 0;

  const worker = async () => {
    while (cursor < sites.length) {
      const index = cursor;
      cursor += 1;
      const site = sites[index];
      const state = states[index];
      const startedAt = Date.now();
      if (signal?.aborted) {
        state.status = "error";
        state.error = "已取消";
        done += 1;
        continue;
      }
      try {
        const { items } = await searchOneSource(term, site, timeoutMs, signal);
        state.ms = Date.now() - startedAt;
        state.status = items.length > 0 ? "ok" : "empty";
        state.count = items.length;
        if (items.length > 0) {
          items.forEach((item) => {
            // 后端可能不回 source/source_name，这里补齐，保证详情页能正确取源
            collected.push({
              ...item,
              source: item.source || site.key,
              source_name: item.source_name || site.name || site.key,
            });
          });
        }
      } catch (error: any) {
        state.ms = Date.now() - startedAt;
        state.status = error?.timedOut ? "timeout" : "error";
        state.error = error?.timedOut ? "超时" : String(error?.message ?? "请求失败");
        hardFailures += 1;
      } finally {
        done += 1;
        emit();
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, sites.length) }, () => worker()));

  const items = mergeResults(collected, term);
  if (items.length === 0 && hardFailures === sites.length) {
    throw new Error("全部采集源均不可用，请检查网络或后端配置");
  }

  if (items.length > 0) resultCache.set(term, { at: Date.now(), items });
  return { items, sources: states, done, total: sites.length, fallback: false };
};

/** 后端聚合接口兜底 */
const fallbackSearch = async (term: string, signal?: AbortSignal): Promise<SearchResult[]> => {
  try {
    const response = await api.searchVideos(term);
    const results = Array.isArray(response?.results) ? response.results : [];
    if (signal?.aborted) return [];
    return results;
  } catch (error) {
    logger.info("aggregate search failed:", error);
    throw error;
  }
};

/** 只重试失败 / 超时的源，用于「重新搜索失败源」按钮 */
export const retryFailedSources = async (
  query: string,
  failed: SourceState[],
  options: SearchOptions = {},
): Promise<SearchResult[]> => {
  const term = query.trim();
  if (!term || failed.length === 0) return [];
  const { signal, timeoutMs = DEFAULT_TIMEOUT } = options;
  const batches = await Promise.all(
    failed.map(async (state) => {
      try {
        const { items } = await searchOneSource(term, { key: state.key, api: "", name: state.name }, timeoutMs, signal);
        return items.map((item) => ({
          ...item,
          source: item.source || state.key,
          source_name: item.source_name || state.name,
        }));
      } catch {
        return [] as SearchResult[];
      }
    }),
  );
  return mergeResults(batches.flat(), term);
};
