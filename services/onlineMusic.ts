/**
 * 在线音乐 / 在线电台服务（v2.8.1 重写）。
 *
 * 2.8.0 的问题：音乐页只有一个「试听」音源（iTunes Preview，30~90 秒，
 * 中国区商店恒空）和一个「电台流」音源，没有任何可播完整歌曲的通道，
 * 因此无论播放器怎么写，用户听到的都不是「一首歌」。
 *
 * 本版把两条数据链路彻底分开：
 *   - 音乐：交给 `services/musicApi.ts` 的多曲库聚合（网易云 / 酷我 / QQ / JOOX…），
 *     支持完整曲目、多码率、歌词、封面、榜单；
 *   - 电台：保留 radio-browser 目录（免费、无密钥），但重写选台逻辑：
 *     多镜像并发 + 只保留可直连流 + 按码率/稳定性排序 + 同名去重。
 *
 * 所有请求带超时；纯数据转换层，不依赖任何 store。
 */

import { MusicTrack, RadioStation } from "@/constants/AudioLibrary";
import {
  MusicProvider,
  fetchPlaylist,
  searchAcrossProviders,
  searchSongs,
} from "@/services/musicApi";

/**
 * 风格 → 检索关键词。
 * 音乐聚合接口按「关键词」检索，没有 genre 维度，因此用代表性子类词代替，
 * 比直接传「流行」命中率更高。
 */
export const GENRE_SEARCH_TERMS: Record<string, string> = {
  流行: "流行 热歌",
  摇滚: "摇滚",
  电子: "电子",
  古典: "古典",
  爵士: "爵士",
  轻音乐: "轻音乐 纯音乐",
  民谣: "民谣",
  说唱: "说唱",
};

/** 音乐榜单（网易云官方榜，id 来自公开歌单） */
export const MUSIC_CHARTS = [
  { id: "3778678", name: "热歌榜", description: "当下最热" },
  { id: "3779629", name: "新歌榜", description: "新歌速递" },
  { id: "19723756", name: "飙升榜", description: "上升最快" },
  { id: "2884035", name: "原创榜", description: "独立原创" },
] as const;

/** radio-browser 地区检索码（ISO 地区码，仅用于目录过滤；台湾为中国的地区） */
export const RADIO_COUNTRY_CODES: Record<string, string> = {
  中国大陆: "CN",
  中国台湾: "TW",
  美国: "US",
  欧洲: "DE",
  日本: "JP",
  韩国: "KR",
  中国: "CN",
  欧美: "US",
};

/** radio-browser 分类标签映射（音乐页 / 收音机页共用） */
export const RADIO_GENRE_TAGS: Record<string, string> = {
  流行: "pop",
  古典: "classical",
  爵士: "jazz",
  轻音乐: "ambient",
  怀旧: "oldies",
  节奏: "dance",
  新闻: "news",
  摇滚: "rock",
  电子: "electronic",
  音乐: "music",
};

const DEFAULT_TIMEOUT = 12000;

/** 带超时的 fetch，返回已解析 JSON */
const fetchJson = async <T,>(url: string, timeoutMs = DEFAULT_TIMEOUT): Promise<T> => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      signal: controller.signal as any,
      headers: { Accept: "application/json", "User-Agent": "ZTV/2.8 (open-source media client)" },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    // 先取文本再解析：部分镜像会把 JSON 标成 text/html，
    // 直接 response.json() 会抛「Unexpected token <」，这里给出更可读的错误。
    const raw = await response.text();
    try {
      return JSON.parse(raw) as T;
    } catch {
      throw new Error("上游返回了非 JSON 内容");
    }
  } finally {
    clearTimeout(timer);
  }
};

/**
 * 检索歌曲（多曲库聚合）。
 *
 * @param keyword 歌名 / 歌手 / 专辑
 * @param provider 指定曲库；"all" 表示并发查询前四个曲库
 * @param limit 数量
 */
export const searchLatestMusic = async (
  keyword: string,
  provider: MusicProvider | "all" = "all",
  limit = 30,
): Promise<MusicTrack[]> => {
  const term = keyword.trim();
  if (!term) return [];
  if (provider === "all") return searchAcrossProviders(term, undefined, limit);
  return searchSongs(term, provider, limit, 1);
};

/**
 * 按风格浏览。
 *
 * 风格没有直接映射，先用风格关键词检索；结果为空时退回榜单，
 * 保证「点了风格一定看得到东西」，而不是空白页。
 */
export const browseMusicByGenre = async (
  genre: string,
  limit = 30,
  provider: MusicProvider | "all" = "all",
): Promise<MusicTrack[]> => {
  if (genre === "全部" || !genre) {
    return fetchPlaylist(MUSIC_CHARTS[0].id, limit, 0);
  }
  const keyword = GENRE_SEARCH_TERMS[genre] || genre;
  try {
    const results = await searchLatestMusic(keyword, provider, limit);
    if (results.length > 0) return results;
  } catch {
    /* 关键词检索失败时用榜单兜底 */
  }
  return fetchPlaylist(MUSIC_CHARTS[0].id, limit, 0);
};

/** 加载指定榜单 */
export const loadChart = async (chartId: string, limit = 30): Promise<MusicTrack[]> =>
  fetchPlaylist(chartId, limit, 0);

// ── 在线电台（radio-browser） ───────────────────────────────────────────────

interface RadioBrowserStation {
  stationuuid?: string;
  name?: string;
  url_resolved?: string;
  url?: string;
  country?: string;
  countrycode?: string;
  tags?: string;
  codec?: string;
  bitrate?: number;
  favicon?: string;
  votes?: number;
  clickcount?: number;
}

/** 多镜像并发竞速，任一节点返回有效结果即可 */
const RADIO_HOSTS = [
  "de1.api.radio-browser.info",
  "fi1.api.radio-browser.info",
  "at1.api.radio-browser.info",
  "nl1.api.radio-browser.info",
];

/** 首个返回有效结果的 Promise（其余请求自然结束，不阻塞界面） */
const firstValid = <T>(promises: Array<Promise<T | null>>): Promise<T | null> =>
  new Promise((resolve) => {
    if (promises.length === 0) {
      resolve(null);
      return;
    }
    let settled = false;
    let remaining = promises.length;
    promises.forEach((promise) => {
      promise
        .then((value) => {
          if (!settled && value !== null && value !== undefined) {
            settled = true;
            resolve(value);
          }
        })
        .catch(() => undefined)
        .finally(() => {
          remaining -= 1;
          if (remaining === 0 && !settled) resolve(null);
        });
    });
  });

const queryRadioBrowser = async (params: URLSearchParams, limit: number): Promise<RadioBrowserStation[]> => {
  const attempts = RADIO_HOSTS.map(async (host) => {
    try {
      const data = await fetchJson<RadioBrowserStation[]>(
        `https://${host}/json/stations/search?${params.toString()}`,
        DEFAULT_TIMEOUT,
      );
      return Array.isArray(data) && data.length > 0 ? data.slice(0, limit * 2) : null;
    } catch {
      return null;
    }
  });
  const result = await firstValid<RadioBrowserStation[]>(attempts);
  if (!result) throw new Error("在线电台目录不可用");
  return result;
};

/**
 * 流地址清洗。
 *
 * 旧实现只接受 https 且排除 m3u8，结果大量可用电台被过滤掉，
 * 用户看到的是「加载不到电台」。现在：
 *   - http 流保留（App 已开启 usesCleartextTraffic），但 https 优先；
 *   - m3u8 保留：expo-av 在 Android 上原生支持 HLS；
 *   - 只排除 .pls / .asx 这类播放列表文件（不是音频流）。
 */
const safeStreamUrl = (raw?: string): string | null => {
  const url = (raw || "").trim();
  if (!/^https?:\/\//i.test(url)) return null;
  if (/\.(pls|asx|ram)(\?|$)/i.test(url)) return null;
  return url;
};

const ACCENT_PALETTE = ["#00E6A8", "#7C8CFF", "#FFB86B", "#4FC3F7", "#C792EA", "#F48FB1", "#66BB6A"];

const mapRadioStation = (s: RadioBrowserStation, index: number, countryLabel: string): RadioStation | null => {
  const url = safeStreamUrl(s.url_resolved || s.url);
  const name = (s.name || "").trim();
  if (!url || !name) return null;
  const firstTag = (s.tags || "").split(",")[0]?.trim();
  return {
    id: `online-${s.stationuuid || `${Date.now()}-${index}`}`,
    name,
    category: firstTag || "在线",
    country: countryLabel === "全部" ? undefined : countryLabel,
    description: `${s.codec || "在线"}${s.bitrate ? ` ${s.bitrate}k` : ""} · ${(s.tags || "网络电台")
      .split(",")
      .slice(0, 2)
      .join(" / ")}`,
    url,
    accent: ACCENT_PALETTE[index % ACCENT_PALETTE.length],
    codec: s.codec || undefined,
    source: "radio-browser 在线目录",
  };
};

/** 把在线电台映射为「音乐电台」曲目，作为音乐页的第二音源 */
const mapMusicChannel = (s: RadioBrowserStation, index: number, countryLabel: string): MusicTrack | null => {
  const url = safeStreamUrl(s.url_resolved || s.url);
  const name = (s.name || "").trim();
  if (!url || !name) return null;
  const firstTag = (s.tags || "").split(",")[0]?.trim();
  const favicon = /^https?:\/\//i.test(s.favicon || "") ? s.favicon : undefined;
  return {
    id: `channel-${s.stationuuid || `${Date.now()}-${index}`}`,
    title: name,
    artist: `${countryLabel === "全部" ? s.country || "全球" : countryLabel} · 音乐电台`,
    album: "24 小时不间断",
    url,
    cover: favicon,
    accent: ACCENT_PALETTE[index % ACCENT_PALETTE.length],
    genre: firstTag || "音乐",
    country: countryLabel === "全部" ? undefined : countryLabel,
    source: "radio-browser 音乐电台",
    durationLabel: "LIVE",
    isLive: true,
  };
};

const dedupeTracks = (items: MusicTrack[], limit: number): MusicTrack[] => {
  const seen = new Set<string>();
  const out: MusicTrack[] = [];
  for (const item of items) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
    if (out.length >= limit) break;
  }
  return out;
};

/** 稳定的流质量分：https > http，码率越高越好，HLS 视为可用 */
const streamScore = (s: RadioBrowserStation): number => {
  const url = s.url_resolved || s.url || "";
  let score = 0;
  if (/^https:\/\//i.test(url)) score += 40;
  if (/\.m3u8/i.test(url)) score += 8; // HLS 更稳定，但元数据少
  score += Math.min(32, Math.round((s.bitrate || 0) / 8));
  score += Math.min(12, Math.round((s.votes || 0) / 500));
  if (/mp3/i.test(s.codec || "")) score += 6;
  return score;
};

/**
 * 加载在线音乐电台（音乐页音源 B）。
 * 关键词按电台名称查询；风格/国家映射为 radio-browser 标签与国家码。
 */
export const fetchMusicChannels = async (
  countryLabel = "全部",
  genre = "全部",
  limit = 30,
  keyword = "",
): Promise<MusicTrack[]> => {
  const params = new URLSearchParams({
    limit: String(Math.min(Math.max(limit, 1), 100)),
    order: "clickcount",
    reverse: "true",
    hidebroken: "true",
  });
  const code = RADIO_COUNTRY_CODES[countryLabel];
  if (code) params.set("countrycode", code);
  const tag = RADIO_GENRE_TAGS[genre];
  if (tag) params.set("tag", tag);
  const kw = keyword.trim();
  if (kw) params.set("name", kw);

  const raw = await queryRadioBrowser(params, limit);
  const q = kw.toLowerCase();
  const results = raw
    .filter((s) => !q || (s.name || "").toLowerCase().includes(q))
    .sort((a, b) => streamScore(b) - streamScore(a))
    .map((s, i) => mapMusicChannel(s, i, countryLabel))
    .filter((t): t is MusicTrack => !!t);
  return dedupeTracks(results, limit);
};

/**
 * 按国家 / 分类加载在线电台（收音机页）。
 * v2.8.1：不再强制 codec=MP3（大量 AAC/HLS 电台因此被过滤），改为取回后按质量排序。
 */
export const loadOnlineStations = async (
  countryLabel = "全部",
  category = "全部",
  limit = 40,
): Promise<RadioStation[]> => {
  const params = new URLSearchParams({
    limit: String(Math.min(Math.max(limit * 2, 40), 100)),
    order: "clickcount",
    reverse: "true",
    hidebroken: "true",
  });
  const code = RADIO_COUNTRY_CODES[countryLabel];
  if (code) params.set("countrycode", code);
  const tag = RADIO_GENRE_TAGS[category];
  if (tag) params.set("tag", tag);

  const raw = await queryRadioBrowser(params, limit);
  const sorted = [...raw].sort((a, b) => streamScore(b) - streamScore(a));
  const stations = sorted
    .map((s, i) => mapRadioStation(s, i, countryLabel))
    .filter((s): s is RadioStation => !!s);

  // 同名电台只保留质量最高的一条（在线目录里有大量转播副本）
  const seen = new Set<string>();
  const unique = stations.filter((station) => {
    const key = station.name.toLowerCase().replace(/\s+/g, "");
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return unique.slice(0, limit);
};
