/**
 * 模块内置默认资源包（v2.5.0）。
 *
 * 这是「随 App 发布」的兜底配置；线上同名文件在 module-packs/<id>.json，
 * 由 scripts/buildModulePacks.js 从本文件生成，保证两者的字段与取值一致。
 *
 * 注意：本文件被 Node 构建脚本直接转译加载，请勿 import 其他模块。
 * 内置节目 / 音源数据已全部清空，仅保留模块配置框架。
 */
export const APP_VERSION = "2.7.1";

export const BUNDLED_MODULE_META = {
  search: {
    version: "2.5.0",
    minAppVersion: "2.5.0",
    title: "搜索",
    entry: "modules/search/SearchScreen",
    changelog: ["输入框焦点修复", "中文拼音候选键盘", "删除 / 清空 / 回退语义统一"],
  },
  music: {
    version: "2.5.0",
    minAppVersion: "2.5.0",
    title: "在线音乐",
    entry: "modules/music/MusicScreen",
    changelog: ["输入框焦点修复", "有效结果缓存与关键词记忆", "榜单雷达与请求熔断"],
  },
  radio: {
    version: "2.5.0",
    minAppVersion: "2.5.0",
    title: "收音机",
    entry: "modules/radio/RadioScreen",
    changelog: ["离线节目单", "预缓存与断网回退播放", "缓存容量管理"],
  },
};

export const BUNDLED_PACKS = {
  search: {
    id: "search",
    version: "2.5.0",
    config: {
      maxKeywordLength: 40,
      imeEnabledByDefault: true,
      letterRows: ["QWERTYUIOP", "ASDFGHJKL", "ZXCVBNM"],
      numberRows: ["1234567890", "-/:;()@&\""],
      candidateLimit: 8,
      commitCompositionOnSearch: true,
      quickTerms: ["庆余年", "流浪地球", "三体", "繁花", "狂飙", "漫长的季节"],
      hints: ["输入拼音如 qingyu 选中文", "输入首字母 QYN 直达片名", "删除键先退拼音再退文字"],
    },
  },
  music: {
    id: "music",
    version: "2.5.0",
    config: {
      cacheTtlMs: 30 * 60 * 1000,
      cacheMaxEntries: 60,
      debounceMs: 320,
      circuitThreshold: 3,
      circuitCooldownMs: 60 * 1000,
      rememberQuery: true,
      radar: { chartSize: 20, injectCount: 6, excludeRecent: true },
      qualityPreference: "320",
      /** 切换曲库不自动触发请求，只有显式搜索才发出网络调用 */
      sourceSwitchAutoSearch: false,
      sources: ["latest", "channels", "builtin"],
      quickTerms: ["周杰伦", "邓紫棋", "陈奕迅", "Taylor Swift", "华语", "流行", "古典", "爵士", "轻音乐", "电子"],
    },
  },
  radio: {
    id: "radio",
    version: "2.5.0",
    config: {
      cacheQuotaMB: 256,
      preloadCount: 3,
      autoFallbackToCached: true,
      maxConcurrentDownloads: 2,
      categories: ["全部", "直播", "离线"],
      /** 内置离线节目已清空：首次启动为空列表，不注入任何预置节目 */
      offlinePrograms: [],
    },
  },
};
