/**
 * 直播源（电视 / K歌）相关的类型与常量定义（v2.8.1）。
 *
 * 设计说明：
 * - 已移除 CK-TV 移植绑定的内置电视台源（preset-tv-cktv / builtin://tv-cktv），
 *   电视入口不再预置任何频道快照，改由用户自行添加 M3U 直播源（行为对齐 OrionTV
 *   最新版的「直播源地址」配置：用户提供一个 M3U 地址即可加载频道）。
 * - 用户自定义源支持增删改查、测试连接与入口绑定；历史已下线源
 *   （builtin-tv-cn / builtin-mtv-intl 及 builtin-* 前缀）仍会被过滤，不会重新注入。
 * - 「ok台」已更名为「K歌」，以 KTV 歌曲为主要内容（内置 KTV 曲库 + 酷我搜索，
 *   无需绑定 M3U）。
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

/** 历史已下线源 id：仅用于过滤旧配置，不再作为可注入的默认数据 */
export const LEGACY_BUILTIN_TV_SOURCE_ID = "builtin-tv-cn";
export const LEGACY_BUILTIN_MTV_SOURCE_ID = "builtin-mtv-intl";

const LEGACY_BUILTIN_IDS = new Set(["builtin-tv-cn", "builtin-mtv-intl"]);
const isLegacyOrOldBuiltinLiveSourceId = (id: string): boolean =>
  LEGACY_BUILTIN_IDS.has(id) || id.startsWith("builtin-");

/**
 * CK-TV 移植绑定源的残留痕迹：旧版本保存的配置里可能出现
 * id 为 preset-tv-cktv 或地址为 builtin:// 前缀的源，移除内置源后统一过滤，
 * 避免旧绑定把已不存在的快照源继续带给用户。
 */
const CKTV_REMOVED_SOURCE_ID = "preset-tv-cktv";
const isRemovedCktvLiveSource = (item: { id: string; url: string }): boolean =>
  item.id === CKTV_REMOVED_SOURCE_ID || item.url.startsWith("builtin://");

/** 槽位显示名（内部键仍为 mtv 以兼容既有存储；展示名已更名为 K歌） */
export const LIVE_SLOT_LABELS: Record<LiveSourceSlot, string> = {
  tv: "电视",
  mtv: "K歌",
};

export const LIVE_SLOT_DESCRIPTIONS: Record<LiveSourceSlot, string> = {
  tv: "首页「电视」入口使用的直播源（添加 M3U 地址后即可加载频道）",
  mtv: "首页「K歌」入口（KTV 歌曲搜索与点播，内置 KTV 曲库，无需绑定 M3U）",
};

/**
 * 内置精选源列表：CK-TV 移植绑定源已移除，当前不再预置任何内置电视台源，
 * 电视入口由用户添加自己的 M3U 直播源（与 OrionTV 最新版行为一致）。
 */
export const PRESET_LIVE_SOURCES: M3uSource[] = [];
const PRESET_IDS = new Set(PRESET_LIVE_SOURCES.map((s) => s.id));

/** 默认配置：不预置任何源、两个入口均未绑定；用户添加源后可自行绑定 */
export const DEFAULT_LIVE_SOURCES: LiveSourcesConfig = {
  version: 1,
  sources: [],
  bindings: { tv: null, mtv: null },
  disabledBuiltinIds: [],
};

/** 判断是否为内置精选源 id（当前内置源列表为空，恒为 false；保留以兼容存储层调用） */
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
        !item.url.trim() ||
        isRemovedCktvLiveSource({ id: item.id, url: item.url.trim() })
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

  // 仅保留配置中仍然有效的绑定；当前无内置源，默认两个入口均未绑定。
  const bindings: Record<LiveSourceSlot, string | null> = { tv: null, mtv: null };
  LIVE_SOURCE_SLOTS.forEach((slot) => {
    const id = rawBindings[slot];
    if (typeof id === "string" && validIds.has(id)) {
      bindings[slot] = id;
    }
  });

  return {
    version: 1,
    sources,
    bindings,
    disabledBuiltinIds,
  };
};