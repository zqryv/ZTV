/**
 * 搜索模块的类型约定（v2.8.1 重建）。
 *
 * 这一层只放「跨文件共享的形状」，不含任何实现，方便 normalize / group /
 * aggregator / 界面各自依赖类型而不互相耦合。
 *
 * 与旧实现的差别：旧版把 `SearchResult` 直接当界面模型用，于是「一个源一条」
 * 的结构被原样摊到屏幕上，同名片重复十几遍。新版在类型层就区分清楚：
 *   - `SourceHit`  —— 一个源返回的一条记录（原始粒度，可重复）
 *   - `TitleGroup` —— 一部片的合并视图（界面粒度，唯一）
 * 界面只消费 `TitleGroup`，因此「重复」在数据层就被吸收掉了。
 */
import type { SearchResult } from "@/services/api";

/** 单个采集源在本次检索中的状态 */
export type SourceStatus = "pending" | "ok" | "empty" | "error" | "timeout" | "canceled";

/** 单个采集源的实时状态（用于结果区顶部的源状态条） */
export interface SourceState {
  /** 源的唯一标识（接口里的 resource key） */
  key: string;
  /** 展示名 */
  name: string;
  status: SourceStatus;
  /** 该源返回的条目数 */
  count: number;
  /** 该源耗时（毫秒） */
  ms: number;
  /** 失败原因，仅 status 为 error / timeout 时有值 */
  error?: string;
}

/**
 * 一部片的合并视图。
 *
 * `items` 保留全部源的同名片条目 —— 用户需要「这个片哪个源能播」，
 * 而不是被去重成一条后无法换源。界面上用 `sourceCount` 做角标。
 */
export interface TitleGroup {
  /** 合并键（归一化标题 + 年份），稳定且可用于 React key */
  key: string;
  /** 展示用标题（取相关度最高那条的原始标题，保留「第二季」这类信息） */
  title: string;
  /** 归一化后的标题，用于判重与排序 */
  normalized: string;
  /** 年份，缺失时为空字符串 */
  year: string;
  /** 分类（电影 / 剧集等），缺失时为空字符串 */
  className: string;
  /** 封面 */
  poster: string;
  /** 该片的全部源条目，按相关度降序 */
  items: SearchResult[];
  /** 源数量（角标用），等于 items 里不同 source 的数量 */
  sourceCount: number;
  /** 组内相关度最高分，用于全局排序 */
  score: number;
  /** 主条目（相关度最高的那条），进详情页时优先用它 */
  primary: SearchResult;
}

/** 聚合检索的累计结果 */
export interface AggregateResult {
  /** 已按相关度排序的合并分组 */
  groups: TitleGroup[];
  /** 每个源的实时状态 */
  sources: SourceState[];
  /** 已完成的源数量 */
  done: number;
  /** 源总数 */
  total: number;
  /** 是否退回了后端聚合接口（源列表不可用时） */
  fallback: boolean;
}

/** 聚合检索的可选项 */
export interface SearchOptions {
  /** 外部取消信号：切关键词 / 退出页面时调用 */
  signal?: AbortSignal;
  /** 单源超时（毫秒） */
  timeoutMs?: number;
  /** 并发上限 */
  concurrency?: number;
  /** 增量回调：每完成一个源调用一次，界面据此边搜边出结果 */
  onPartial?: (result: AggregateResult) => void;
}

/** 检索过程中的阶段，界面据此决定展示加载 / 结果 / 空态 / 错误 */
export type SearchPhase = "idle" | "loading" | "ready" | "empty" | "error";

/** 歌曲检索阶段（与影视检索并行且互不阻塞） */
export type SongPhase = "idle" | "loading" | "ready" | "empty" | "error";
