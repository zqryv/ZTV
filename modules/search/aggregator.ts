/**
 * 多源聚合检索（v2.8.1 重建）。
 *
 * 旧实现（已删除）把聚合放在后端 `/api/search`：后端要自己跑完十几个采集源
 * 才返回，任何一个源卡住整页就一直转圈，客户端没有超时、没有取消，
 * 连打两次关键词还会出现「先发的后返回、把新结果覆盖掉」的竞态。
 *
 * 新版改为**客户端聚合**（与 LibreTV / LunaTV / OrionTV 的做法一致）：
 *   1) 先取源列表（失败才退回后端聚合接口）；
 *   2) 每个源独立并发（默认 6 路），单源 8s 超时，失败只影响该源；
 *   3) 每完成一个源就回调一次 `onPartial`，界面边搜边出结果；
 *   4) 全局 AbortSignal，切关键词 / 退出页面立即取消全部在途请求；
 *   5) 相同关键词 3 分钟内走结果缓存，避免反复捶采集源。
 *
 * 本文件不碰 React，全部是可单测的纯逻辑 + Promise 编排。
 */
import { ApiSite, SearchResult, api } from "@/services/api";
import Logger from "@/utils/Logger";
import type { AggregateResult, SearchOptions, SourceState } from "./types";
import { groupResults } from "./group";
import { scoreResult } from "./normalize";

const logger = Logger.withTag("SearchAggregator");

/** 单源默认超时：采集源普遍慢，8s 是「不误杀」与「不让用户干等」的折中 */
const DEFAULT_TIMEOUT = 8000;
/** 并发上限：太高会被采集源限流（429），太低则整体拖长 */
const DEFAULT_CONCURRENCY = 6;
/** 源列表缓存：源配置极少变动 */
const SOURCE_TTL = 10 * 60 * 1000;
/** 结果缓存：同一关键词短时间内不重复打源 */
const RESULT_TTL = 3 * 60 * 1000;

let sourceCache: { at: number; list: ApiSite[] } | null = null;
/** 结果缓存同时保留源状态：命中缓存时界面仍能正确显示源状态条 */
const resultCache = new Map<string, { at: number; items: SearchResult[]; sources: SourceState[] }>();

/**
 * 相关度过滤（对齐 LibreTV 的 `filterRelevantResults`）。
 *
 * 有的采集源会对关键词做模糊扩展，返回一堆与查询毫无关系的片名；
 * 它们既占满首屏，又让「没有找到」被误判成「找到了」。
 * 这里丢掉与查询没有任何字符重合（`scoreResult === 0`）的条目。
 *
 * 保守兜底：若过滤后一条不剩（常见于用户直接输入拼音首字母，
 * 例如「QYN」——采集源可能按其他字段命中了片名），保留原始结果，
 * 宁可多给几条也不把可能有用的结果清空。
 */
export const filterRelevantResults = (items: SearchResult[], query: string): SearchResult[] => {
  if (items.length === 0) return items;
  const relevant = items.filter((item) => scoreResult(item, query) > 0);
  return relevant.length > 0 ? relevant : items;
};

/** 清空缓存。测试与「手动刷新源」需要，界面一般不调用。 */
export const clearSearchCaches = (): void => {
  sourceCache = null;
  resultCache.clear();
};

/** 把响应里的列表摊平（兼容数组 / `{resources:[]}` / `{data:{list:[]}}` 等包装） */
const toList = (raw: unknown, keys: string[]): any[] => {
  if (Array.isArray(raw)) return raw;
  if (!raw || typeof raw !== "object") return [];
  const record = raw as Record<string, unknown>;
  for (const key of keys) {
    const value = record[key];
    if (Array.isArray(value)) return value;
    if (value && typeof value === "object") {
      const nested = toList(value, keys);
      if (nested.length > 0) return nested;
    }
  }
  return [];
};

/**
 * 规整源列表。
 *
 * 旧实现要求条目同时带 `key` 和 `api`，否则整个源被丢掉。但客户端逐源检索
 * 实际只需要 `resourceId=key`（`/api/search/one` 由后端按 key 找源），
 * 某些部署的 `/api/search/resources` 并不返回 `api` 字段——于是所有源被过滤掉，
 * 界面表现为「搜不到视频」。这里只要求 key 非空，其余字段缺了就补默认值。
 */
export const normalizeSiteList = (raw: unknown): ApiSite[] => {
  const list = toList(raw, ["resources", "sites", "list", "data", "results"]);
  const seen = new Set<string>();
  const out: ApiSite[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, any>;
    const key = String(record.key ?? record.id ?? record.source ?? "").trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push({
      key,
      api: String(record.api ?? record.apiUrl ?? record.url ?? ""),
      name: String(record.name ?? record.label ?? record.title ?? key),
      detail: record.detail,
    });
  }
  return out;
};

/** 取单源检索的条目数组（兼容 `{results}` 与裸数组） */
const readResults = (response: unknown): SearchResult[] => {
  if (Array.isArray(response)) return response as SearchResult[];
  const record = (response ?? {}) as Record<string, any>;
  return Array.isArray(record.results) ? record.results : [];
};

/**
 * 取采集源列表（带缓存）。
 *
 * 只过滤没有 key 的残项 —— 这类条目发出去必然失败。
 */
export const getSearchSources = async (signal?: AbortSignal): Promise<ApiSite[]> => {
  if (sourceCache && Date.now() - sourceCache.at < SOURCE_TTL) return sourceCache.list;
  const raw = await api.getResources(signal);
  const valid = normalizeSiteList(raw);
  // 只有非空才写缓存：一次网络抖动不该让「没有源」这个错误结果被缓存 10 分钟
  if (valid.length > 0) sourceCache = { at: Date.now(), list: valid };
  return valid;
};

/**
 * 单源检索，带超时与外部取消。
 *
 * 为什么用 `Promise.race` 而不是「只发 abort 信号等底层抛错」：
 * abort 只是「请求取消的通知」，能否真正结束等待取决于底层 fetch 实现。
 * RN 的某些网络栈（尤其电视端的 polyfill）在连接卡死时不会及时响应 abort，
 * 于是这个源会一直挂在 await 上 —— 整轮 `Promise.all` 永远不 resolve，
 * 用户看到的就是「一直转圈」。这里让超时/取消**自己**把等待判死，
 * 不依赖底层是否守约。abort 仍然发出去，用于尽早释放连接。
 */
const searchOneSource = async (
  term: string,
  site: ApiSite,
  timeoutMs: number,
  externalSignal?: AbortSignal,
): Promise<SearchResult[]> => {
  const controller = new AbortController();
  const forwardAbort = () => controller.abort();
  try {
    externalSignal?.addEventListener?.("abort", forwardAbort, { once: true });
  } catch {
    /* 部分运行时的 signal 不支持 addEventListener，仍有下面的超时兜底 */
  }

  /** 这一路「放弃等待」的信号：超时或外部取消时 settle */
  let settle: (reason: { timedOut: boolean; canceled: boolean }) => void = () => {};
  const giveUp = new Promise<never>((_, reject) => {
    settle = (reason) => reject(Object.assign(new Error("search aborted"), reason));
  });

  const timer = setTimeout(() => {
    controller.abort();
    settle({ timedOut: true, canceled: false });
  }, timeoutMs);

  const onExternalAbort = () => {
    controller.abort();
    settle({ timedOut: false, canceled: true });
  };
  try {
    externalSignal?.addEventListener?.("abort", onExternalAbort, { once: true });
  } catch {
    /* ignore */
  }

  // 已经取消的信号不必再发请求
  if (externalSignal?.aborted) {
    clearTimeout(timer);
    throw Object.assign(new Error("search canceled"), { timedOut: false, canceled: true });
  }

  try {
    const request = api
      .searchVideo(term, site.key, controller.signal, false)
      .then((response) => readResults(response));

    return await Promise.race([request, giveUp]);
  } catch (error: any) {
    // 区分「自身超时」与「被外部取消」，界面据此决定标记 timeout 还是静默丢弃
    if (error?.timedOut !== undefined) throw error;
    const selfTimedOut = controller.signal.aborted && !externalSignal?.aborted;
    throw Object.assign(error instanceof Error ? error : new Error(String(error)), {
      timedOut: selfTimedOut,
      canceled: !!externalSignal?.aborted,
    });
  } finally {
    clearTimeout(timer);
    try {
      externalSignal?.removeEventListener?.("abort", forwardAbort);
      externalSignal?.removeEventListener?.("abort", onExternalAbort);
    } catch {
      /* ignore */
    }
  }
};

/** 条目补齐 source / source_name：后端不一定回，缺了详情页就取不到源 */
const stampSource = (items: SearchResult[], site: { key: string; name?: string }): SearchResult[] =>
  items.map((item) => ({
    ...item,
    source: item.source || site.key,
    source_name: item.source_name || site.name || site.key,
  }));

/** 后端聚合兜底：源列表不可用，或逐源检索全部无结果（源列表过期 / 后端只实现聚合接口）时走 */
const fallbackSearch = async (term: string, signal?: AbortSignal): Promise<SearchResult[]> => {
  try {
    const response = await api.searchVideos(term, signal);
    if (signal?.aborted) return [];
    return readResults(response);
  } catch (error) {
    logger.info("聚合兜底接口也失败了:", error);
    throw error;
  }
};

/**
 * 全源并发检索。
 *
 * 抛错的唯一情形是「所有源都硬失败」——此时界面该显示错误与重试，
 * 而不是一个让人误以为「真的没有这部片」的空列表。
 */
export const searchAllSources = async (
  query: string,
  options: SearchOptions = {},
): Promise<AggregateResult> => {
  const term = query.trim();
  if (!term) return { groups: [], sources: [], done: 0, total: 0, fallback: false };

  const cached = resultCache.get(term);
  if (cached && Date.now() - cached.at < RESULT_TTL) {
    const cachedSources = cached.sources.map((state) => ({ ...state }));
    return {
      groups: groupResults(cached.items, term),
      sources: cachedSources,
      done: cachedSources.length,
      total: cachedSources.length,
      fallback: false,
    };
  }

  const { signal, timeoutMs = DEFAULT_TIMEOUT, concurrency = DEFAULT_CONCURRENCY, onPartial } = options;

  let sites: ApiSite[] = [];
  try {
    sites = await getSearchSources(signal);
  } catch (error) {
    logger.info("取源列表失败，退回后端聚合:", error);
  }

  // ── 兜底：一个源都拿不到 → 后端聚合接口 ────────────────────────────────
  if (sites.length === 0) {
    const rawItems = await fallbackSearch(term, signal);
    const merged = filterRelevantResults(rawItems, term);
    const fallbackSources: SourceState[] = [
      {
        key: "__aggregate__",
        name: "聚合搜索",
        status: merged.length > 0 ? "ok" : "empty",
        count: merged.length,
        ms: 0,
      },
    ];
    const result: AggregateResult = {
      groups: groupResults(merged, term),
      sources: fallbackSources,
      done: 1,
      total: 1,
      fallback: true,
    };
    if (merged.length > 0) {
      resultCache.set(term, { at: Date.now(), items: merged, sources: fallbackSources });
    }
    return result;
  }

  // ── 正常路径：每个源独立并发 ───────────────────────────────────────────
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
      groups: groupResults(collected, term),
      sources: states.map((state) => ({ ...state })),
      done,
      total: sites.length,
      fallback: false,
    });
  };

  // 先把「全是 pending」的状态推给界面，让用户立刻看到「正在搜 N 个源」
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
        state.status = "canceled";
        state.error = "已取消";
        done += 1;
        continue;
      }

      try {
        const items = await searchOneSource(term, site, timeoutMs, signal);
        state.ms = Date.now() - startedAt;
        state.status = items.length > 0 ? "ok" : "empty";
        state.count = items.length;
        if (items.length > 0) {
          collected.push(...filterRelevantResults(stampSource(items, site), term));
        }
      } catch (error: any) {
        state.ms = Date.now() - startedAt;
        if (error?.canceled) {
          state.status = "canceled";
          state.error = "已取消";
        } else if (error?.timedOut) {
          state.status = "timeout";
          state.error = "超时";
          hardFailures += 1;
        } else {
          state.status = "error";
          state.error = String(error?.message ?? "请求失败");
          hardFailures += 1;
        }
      } finally {
        done += 1;
        if (!signal?.aborted) emit();
      }
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(Math.max(1, concurrency), sites.length) }, () => worker()),
  );

  const groups = groupResults(collected, term);

  /**
   * 二次兜底：逐源检索一条结果都没有时，再试一次后端聚合接口。
   *
   * 逐源走 `/api/search/one` 依赖「资源列表里的 key 在后端确实存在」，
   * 一旦源列表过期、后端只实现了 `/api/search` 聚合接口、或所有源都被风控，
   * 用户看到的就是「输入关键词却什么都搜不到」。聚合接口能返回结果就并入，
   * 并把 `fallback` 置为 true 让界面标注来源。
   */
  if (groups.length === 0 && !signal?.aborted) {
    try {
      const rawItems = await fallbackSearch(term, signal);
      const merged = filterRelevantResults(
        rawItems.map((item) => ({
          ...item,
          source: item.source || "__aggregate__",
          source_name: item.source_name || "聚合搜索",
        })),
        term,
      );
      if (merged.length > 0) {
        const aggState: SourceState = {
          key: "__aggregate__",
          name: "聚合搜索",
          status: "ok",
          count: merged.length,
          ms: 0,
        };
        const mergedStates = [...states.map((state) => ({ ...state })), aggState];
        resultCache.set(term, { at: Date.now(), items: merged, sources: mergedStates });
        return {
          groups: groupResults(merged, term),
          sources: mergedStates,
          done: done + 1,
          total: sites.length + 1,
          fallback: true,
        };
      }
    } catch (error) {
      logger.info("逐源无结果且聚合兜底失败:", error);
    }
  }

  if (groups.length === 0 && hardFailures === sites.length) {
    throw new Error("全部采集源均不可用，请检查网络或后端配置");
  }

  if (collected.length > 0) {
    resultCache.set(term, {
      at: Date.now(),
      items: collected,
      sources: states.map((state) => ({ ...state })),
    });
  }
  return { groups, sources: states, done, total: sites.length, fallback: false };
};

/**
 * 只重试失败 / 超时的源。
 *
 * 与全量重搜的区别：不清空已有结果，只把缺的补进来。
 * 采集源抖动很常见（尤其 TV 端弱网），让用户点一下就能补，
 * 比「整页重来、已看到的结果全部消失」体验好得多。
 */
export const retryFailedSources = async (
  query: string,
  failed: SourceState[],
  options: SearchOptions = {},
): Promise<{ items: SearchResult[]; recovered: SourceState[] }> => {
  const term = query.trim();
  if (!term || failed.length === 0) return { items: [], recovered: [] };

  const { signal, timeoutMs = DEFAULT_TIMEOUT } = options;
  const recovered: SourceState[] = [];
  const items: SearchResult[] = [];

  const results = await Promise.all(
    failed.map(async (state) => {
      const startedAt = Date.now();
      try {
        const hits = await searchOneSource(
          term,
          { key: state.key, api: "", name: state.name },
          timeoutMs,
          signal,
        );
        return {
          state: {
            ...state,
            status: (hits.length > 0 ? "ok" : "empty") as SourceState["status"],
            count: hits.length,
            ms: Date.now() - startedAt,
            error: undefined,
          },
          hits: stampSource(hits, { key: state.key, name: state.name }),
        };
      } catch {
        // 二次失败保持原状态，不把「还是失败」变成「没有结果」
        return { state: { ...state, ms: Date.now() - startedAt }, hits: [] as SearchResult[] };
      }
    }),
  );

  for (const entry of results) {
    recovered.push(entry.state);
    items.push(...entry.hits);
  }

  return { items, recovered };
};
