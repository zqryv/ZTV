/**
 * 模块配置常量（v2.8.0 移除模块独立升级后固化）。
 *
 * v2.5.0 曾把搜索 / 在线音乐 / 收音机的可调参数放进 `module-packs/<id>.json`，
 * 允许「只下发几 KB 配置就升级模块」。该机制需要一个额外的模块清单、
 * 校验和与独立更新入口，维护成本远超收益，而且配置本身极少变动，
 * 因此 v2.8.0 将其删除，参数回归到编译期常量。
 *
 * 改动行为时直接修改本文件即可 —— 配置随 App 一起发布，
 * 不再有「远端配置与本地不一致」的隐蔽问题。
 */

/** 搜索模块参数 */
export const SEARCH_MODULE_CONFIG = {
  /** 关键词最大长度，超长会拖慢接口 */
  maxKeywordLength: 40,
  /** 匹配到的影片建议条数上限 */
  candidateLimit: 8,
  /** 热搜榜 TOP 数量 */
  topCount: 10,
  /** 「猜你想搜」取第 4~13 名 */
  guessStart: 3,
  guessEnd: 13,
};

/** 在线音乐模块参数 */
export const MUSIC_MODULE_CONFIG = {
  /** 有效搜索结果缓存有效期 */
  cacheTtlMs: 30 * 60 * 1000,
  /** 缓存条数上限 */
  cacheMaxEntries: 60,
  /** 输入防抖 */
  debounceMs: 320,
  /** 连续失败多少次触发熔断 */
  circuitThreshold: 3,
  /** 熔断冷却时间 */
  circuitCooldownMs: 60 * 1000,
  /** 是否记住上次检索词 */
  rememberQuery: true,
  /** 榜单雷达参数 */
  radar: { chartSize: 20, injectCount: 6, excludeRecent: true },
  qualityPreference: "320",
  /** 切换曲库不自动触发请求，只有显式搜索才发网络调用 */
  sourceSwitchAutoSearch: false,
};

/** 收音机模块参数 */
export const RADIO_MODULE_CONFIG = {
  /** 离线缓存配额（MB） */
  cacheQuotaMB: 256,
  /** 自动预缓存条数 */
  preloadCount: 3,
  /** 断网时自动回退到本地缓存 */
  autoFallbackToCached: true,
  /** 并发下载上限 */
  maxConcurrentDownloads: 2,
  categories: ["全部", "直播", "离线"],
  /** 内置离线节目已清空：首次启动为空列表，不注入任何预置节目 */
  offlinePrograms: [] as Array<{
    id: string;
    name: string;
    category: string;
    country: string;
    description: string;
    url: string;
    license: string;
    source: string;
    durationSec: number;
    estimatedMB: number;
    kind: "offline";
  }>,
};
