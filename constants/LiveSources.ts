/**
 * 直播源（TV / MUSIC）相关的类型与常量定义。
 *
 * 内置直播源已按要求全部移除：DEFAULT_LIVE_SOURCES 为空配置，
 * normalizeLiveSourcesConfig 会过滤历史内置源 id，保证清空后不会被重新生成。
 * 用户自己添加 / 编辑 / 删除直播源的功能保持原样。
 */

/** 首页直播入口槽位 */
export type LiveSourceSlot = "tv" | "mtv";

/** 单个 M3U 直播源 */
export interface M3uSource {
  id: string;
  name: string;
  url: string;
  createdAt: number;
}

/** 持久化到 AsyncStorage 的完整配置 */
export interface LiveSourcesConfig {
  version: 1;
  sources: M3uSource[];
  /** key 为槽位，value 为源的 id；null 表示该槽位尚未绑定 */
  bindings: Record<LiveSourceSlot, string | null>;
}

/** 测试连接的返回结果 */
export interface M3uTestResult {
  ok: boolean;
  channelCount: number;
  error?: string;
  durationMs: number;
}

export const LIVE_SOURCE_SLOTS: LiveSourceSlot[] = ["tv", "mtv"];

/** 历史内置源 id：仅用于过滤旧配置，不再作为可注入的默认数据 */
export const BUILTIN_TV_SOURCE_ID = "builtin-tv-cn";
export const BUILTIN_MTV_SOURCE_ID = "builtin-mtv-intl";

const LEGACY_BUILTIN_IDS = new Set([BUILTIN_TV_SOURCE_ID, BUILTIN_MTV_SOURCE_ID]);
const isBuiltinLiveSourceId = (id: string): boolean =>
  LEGACY_BUILTIN_IDS.has(id) || id.startsWith("builtin-");

/** 槽位显示名 */
export const LIVE_SLOT_LABELS: Record<LiveSourceSlot, string> = {
  tv: "电视",
  mtv: "音乐台",
};

export const LIVE_SLOT_DESCRIPTIONS: Record<LiveSourceSlot, string> = {
  tv: "首页「电视」入口使用的直播源",
  mtv: "首页「音乐台」入口使用的直播源",
};

/** 空配置：首次启动没有任何内置 / 预设直播源 */
export const DEFAULT_LIVE_SOURCES: LiveSourcesConfig = {
  version: 1,
  sources: [],
  bindings: { tv: null, mtv: null },
};

/** 生成源 id（不依赖 crypto，兼容旧版 Android TV 的 Hermes 运行时） */
export const createSourceId = (): string =>
  `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

/** 判断字符串是否为合法的直播槽位 */
export const isLiveSourceSlot = (value: unknown): value is LiveSourceSlot =>
  value === "tv" || value === "mtv";

/** 从配置中取出某个槽位绑定的源 */
export const getBoundSource = (
  config: LiveSourcesConfig,
  slot: LiveSourceSlot
): M3uSource | null => {
  const id = config.bindings[slot];
  if (!id) return null;
  return config.sources.find((source) => source.id === id) ?? null;
};

/** 清洗 / 容错解析：损坏数据一律回到空配置，且丢弃历史内置源 */
export const normalizeLiveSourcesConfig = (raw: unknown): LiveSourcesConfig => {
  if (!raw || typeof raw !== "object") return { version: 1, sources: [], bindings: { tv: null, mtv: null } };
  const input = raw as Partial<LiveSourcesConfig>;

  const sources: M3uSource[] = Array.isArray(input.sources)
    ? input.sources
        .filter(
          (item): item is M3uSource =>
            !!item &&
            typeof item === "object" &&
            typeof (item as M3uSource).id === "string" &&
            !isBuiltinLiveSourceId((item as M3uSource).id) &&
            typeof (item as M3uSource).url === "string"
        )
        .map((item) => ({
          id: item.id,
          name: typeof item.name === "string" && item.name ? item.name : "未命名直播源",
          url: item.url,
          createdAt: typeof item.createdAt === "number" ? item.createdAt : Date.now(),
        }))
    : [];

  const validIds = new Set(sources.map((s) => s.id));
  const bindings: Record<LiveSourceSlot, string | null> = { tv: null, mtv: null };
  const rawBindings = (input.bindings ?? {}) as Record<string, unknown>;
  LIVE_SOURCE_SLOTS.forEach((slot) => {
    const id = rawBindings[slot];
    bindings[slot] = typeof id === "string" && validIds.has(id) && !isBuiltinLiveSourceId(id) ? id : null;
  });

  return { version: 1, sources, bindings };
};
