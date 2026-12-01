/**
 * 在线音乐 / 收音机 的内容类型与筛选常量。
 *
 * 内置曲目 / 内置电台数据已按要求全部移除：
 * - BUILTIN_TRACKS / BUILTIN_RADIO_STATIONS 恒为空数组；
 * - BUILTIN_PLAYLISTS 只保留歌单框架（不携带任何曲目）；
 * - 列表内容只来自「用户自定义音源」与运行时在线检索结果。
 *
 * 保留接口与歌单框架，保证添加源、管理源、在线检索等既有功能不受影响。
 */

/** 单首曲目 / 一条连续音乐流 */
export interface MusicTrack {
  id: string;
  title: string;
  artist: string;
  album?: string;
  /** 主音频地址（mp3 / m4a / aac / 网络流均可） */
  url: string;
  /** 备用的等价音频地址，主地址失败时依次尝试 */
  fallbackUrls?: string[];
  /** 封面主色（用渐变占位，避免外链图片加载失败） */
  accent: string;
  /** 歌词行 */
  lyrics?: string[];
  durationLabel?: string;
  /** 音乐风格分类 */
  genre?: string;
  /** 地区（中国大陆 / 中国台湾 / 美国 / 日本 / 韩国 / 欧洲） */
  country?: string;
  /** 封面图地址（在线搜索结果可能带封面） */
  cover?: string;
  /** 发行年份 */
  year?: string;
  /** 音源名称，用于界面标注来源 */
  source?: string;
  /** 连续直播流（无时长 / 不可 seek） */
  isLive?: boolean;
}

/** 歌单 */
export interface MusicPlaylist {
  id: string;
  name: string;
  description: string;
  accent: string;
  trackIds: string[];
}

/** 网络电台 */
export interface RadioStation {
  id: string;
  name: string;
  category: string;
  description: string;
  url: string;
  /** 备用流地址 */
  fallbackUrls?: string[];
  accent: string;
  /** 地区 */
  country?: string;
  /** 编码 / 码率，用于界面标注 */
  codec?: string;
  /** 音源名称 */
  source?: string;
}

/** 音乐风格分类 */
export const MUSIC_GENRES = [
  "全部",
  "流行",
  "摇滚",
  "电子",
  "古典",
  "爵士",
  "轻音乐",
  "民谣",
  "说唱",
] as const;

/** 音乐 / 电台 地区（均为地区口径，非国家列表） */
export const MUSIC_COUNTRIES = [
  "全部",
  "中国大陆",
  "中国台湾",
  "美国",
  "日本",
  "韩国",
  "欧洲",
] as const;

/**
 * 音乐页可切换的音源模式。
 * "mine" 沿用历史 id "builtin" 以保证本地配置兼容，但不再包含任何内置曲目，
 * 只展示用户自己添加的音源。
 */
export const MUSIC_SOURCES = [
  { id: "latest", name: "最新单曲", description: "iTunes 全球新歌试听 · 30~90 秒" },
  { id: "channels", name: "音乐电台", description: "radio-browser 24 小时不间断音乐流" },
  { id: "builtin", name: "我的音源", description: "仅显示自己添加的音源" },
] as const;

export type MusicSourceId = (typeof MUSIC_SOURCES)[number]["id"];

/** 音乐页常用搜索词（遥控器一键填入，不属于内置音源数据） */
export const MUSIC_QUICK_TERMS = [
  "周杰伦",
  "邓紫棋",
  "陈奕迅",
  "Taylor Swift",
  "华语",
  "流行",
  "古典",
  "爵士",
  "轻音乐",
  "电子",
];

/** 内置曲目：已清空，首次启动为空列表 */
export const BUILTIN_TRACKS: MusicTrack[] = [];

/**
 * 歌单框架：仅保留「全部曲目 / 在线搜索」两个动态歌单，trackIds 由 store 维护。
 * 不再包含任何预置歌单或预置曲目。
 */
export const BUILTIN_PLAYLISTS: MusicPlaylist[] = [
  {
    id: "playlist-all",
    name: "全部曲目",
    description: "所有可用曲目",
    accent: "#00E6A8",
    trackIds: [],
  },
  {
    id: "playlist-online",
    name: "在线搜索",
    description: "在线检索结果",
    accent: "#7C8CFF",
    trackIds: [],
  },
];

/** 内置电台：已清空，首次启动为空列表 */
export const BUILTIN_RADIO_STATIONS: RadioStation[] = [];

export const RADIO_CATEGORIES = [
  "全部",
  "音乐",
  "新闻",
  "流行",
  "古典",
  "爵士",
  "轻音乐",
  "怀旧",
  "节奏",
] as const;

/** 电台地区（在线加载与用户自定义共用） */
export const RADIO_COUNTRIES = [
  "全部",
  "中国大陆",
  "中国台湾",
  "美国",
  "日本",
  "韩国",
  "欧洲",
] as const;
