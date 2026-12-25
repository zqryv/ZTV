/**
 * 直播源（TV / MUSIC）相关的类型与常量定义（v2.8.1 第十四轮：移植 ck_tv 可用电视源）。
 *
 * - 新增内置精选源 preset-tv-cktv：频道快照本地随包生成（builtin://tv-cktv），
 *   默认绑定到首页「电视」入口，频道列表不受远程清单托管限制。
 * - 用户自定义源的增删改查保持不变；历史已下线源（builtin-tv-cn / builtin-mtv-intl
 *   及 builtin-* 前缀）仍会被过滤，不会被重新注入。
 * - 用户主动删除内置精选源时记录到 disabledBuiltinIds，重启不会自动复活；
 *   可在「设置 → TV 源设置」一键恢复内置源。
 */
import { BUILTIN_TV_M3U_URL, BUILTIN_TV_SOURCE_ID } from "./LiveChannelSources";
import { LIVE_TV_CHANNELS } from "./LiveChannelSources";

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
  /** 本地存储结构版本（schema version，非应用版本号；应用版本恒为 2.8.1） */
  version: 1;
  sources: M3uSource[];
  /** key 为槽位，value 为源的 id；null 表示该槽位尚未绑定 */
  bindings: Record<LiveSourceSlot, string | null>;
  /** 用户主动删除、不希望下次启动再自动注入的内置源 id */
  disabledBuiltinIds?: string[];
}

/** 测试连接的返回结果 */
export interface M3uTestResult {
  ok: boolean;
  channelCount: number;
  error?: string;
  durationMs: number;
}

export const LIVE_SOURCE_SLOTS: LiveSourceSlot[] = ["tv", "mtv"];

export { BUILTIN_TV_SOURCE_ID, BUILTIN_TV_M3U_URL };

/** 历史已下线源 id：仅用于过滤旧配置，不再作为可注入的默认数据 */
export const LEGACY_BUILTIN_TV_SOURCE_ID = "builtin-tv-cn";
export const LEGACY_BUILTIN_MTV_SOURCE_ID = "builtin-mtv-intl";

const LEGACY_BUILTIN_IDS = new Set(["builtin-tv-cn", "builtin-mtv-intl"]);
const isLegacyOrOldBuiltinLiveSourceId = (id: string): boolean =>
  LEGACY_BUILTIN_IDS.has(id) || id.startsWith("builtin-");

/** 槽位显示名（内部键仍为 mtv 以兼容既有存储；展示名已更名为 ok台） */
export const LIVE_SLOT_LABELS: Record<LiveSourceSlot, string> = {
  tv: "电视",
  mtv: "ok台",
};

export const LIVE_SLOT_DESCRIPTIONS: Record<LiveSourceSlot, string> = {
  tv: "首页「电视」入口使用的直播源",
  mtv: "首页「ok台」卡拉OK入口（内置卡拉OK曲源与自动维护，无需绑定 M3U）",
};

/** 内置精选电视源（快照随包、60 台实测可播，含 25 个官方动态取流频道） */
export const BUILTIN_TV_PRESET_SOURCE: M3uSource = {
  id: BUILTIN_TV_SOURCE_ID,
  name: `内置精选电视（ck_tv 移植 · ${LIVE_TV_CHANNELS.length} 台实测）`,
  url: BUILTIN_TV_M3U_URL,
  createdAt: 0,
};

export const PRESET_LIVE_SOURCES: M3uSource[] = [BUILTIN_TV_PRESET_SOURCE];
const PRESET_IDS = new Set(PRESET_LIVE_SOURCES.map((s) => s.id));

/** 默认配置：内置精选源绑定电视入口；mtv 槽位已升级为卡拉OK「ok台」（无需 M3U 绑定） */
export const DEFAULT_LIVE_SOURCES: LiveSourcesConfig = {
  version: 1,
  sources: [BUILTIN_TV_PRESET_SOURCE],
  bindings: { tv: BUILTIN_TV_SOURCE_ID, mtv: null },
  disabledBuiltinIds: [],
};

/** 判断是否为内置精选源 id */
export const isPresetLiveSourceId = (id: string): boolean => PRESET_IDS.has(id);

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

/** 清洗 / 容错解析 + 合并内置精选源（尊重 disabledBuiltinIds） */
export const normalizeLiveSourcesConfig = (raw: unknown): LiveSourcesConfig => {
  const isObject = !!raw && typeof raw === "object";
  const input = (isObject ? raw : {}) as Partial<LiveSourcesConfig>;
  const rawBindings = ((input.bindings ?? {}) as Record<string, unknown>) || {};

  const disabledBuiltinIds = Array.isArray(input.disabledBuiltinIds)
    ? Array.from(
        new Set(
          input.disabledBuiltinIds.filter(
            (id): id is string => typeof id === "string" && PRESET_IDS.has(id)
          )
        )
      )
    : [];
  const disabledSet = new Set(disabledBuiltinIds);

  const activePresets = PRESET_LIVE_SOURCES.filter((p) => !disabledSet.has(p.id));

  // 用户自定义源：去掉历史废弃内置 id、去掉与预设同 id 的旧副本（预设始终用最新定义）、按 id/url 去重
  const seenIds = new Set<string>(activePresets.map((p) => p.id));
  const seenUrls = new Set<string>(activePresets.map((p) => p.url));
  const userSources: M3uSource[] = [];
  if (Array.isArray(input.sources)) {
    for (const item of input.sources) {
      if (
        !item ||
        typeof item !== "object" ||
        typeof item.id !== "string" ||
        isLegacyOrOldBuiltinLiveSourceId(item.id) ||
        PRESET_IDS.has(item.id) ||
        typeof item.url !== "string" ||
        !item.url.trim()
      ) {
        continue;
      }
      const url = item.url.trim();
      if (seenIds.has(item.id) || seenUrls.has(url)) continue;
      seenIds.add(item.id);
      seenUrls.add(url);
      userSources.push({
        id: item.id,
        name: typeof item.name === "string" && item.name ? item.name : "未命名直播源",
        url,
        createdAt: typeof item.createdAt === "number" ? item.createdAt : Date.now(),
      });
    }
  }

  const sources = [...activePresets, ...userSources];
  const validIds = new Set(sources.map((s) => s.id));

  // 首次安装或旧版「空配置」（无任何源、绑定全空）自动绑定内置精选源到电视入口；
  // 非空配置中用户显式把 tv 绑定设为 null（点「清除」）则尊重用户选择。
  const hadOnlyLegacySources =
    Array.isArray(input.sources) &&
    input.sources.length > 0 &&
    input.sources.every(
      (item) =>
        item &&
        typeof item === "object" &&
        typeof (item as M3uSource).id === "string" &&
        isLegacyOrOldBuiltinLiveSourceId((item as M3uSource).id)
    );
  const wasUnseeded =
    !isObject ||
    !Array.isArray(input.sources) ||
    input.sources.length === 0 ||
    hadOnlyLegacySources ||
    !input.bindings ||
    !("tv" in rawBindings);

  const bindings: Record<LiveSourceSlot, string | null> = { tv: null, mtv: null };
  LIVE_SOURCE_SLOTS.forEach((slot) => {
    const id = rawBindings[slot];
    if (typeof id === "string" && validIds.has(id)) {
      bindings[slot] = id;
    } else if (slot === "tv" && wasUnseeded && !disabledSet.has(BUILTIN_TV_SOURCE_ID)) {
      bindings[slot] = BUILTIN_TV_SOURCE_ID;
    }
  });

  return {
    version: 1,
    sources,
    bindings,
    disabledBuiltinIds,
  };
};
