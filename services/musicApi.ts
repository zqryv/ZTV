/**
 * 在线音乐数据层（v2.8.1 重写）。
 *
 * 为什么重写：2.8.0 的音乐页只有两个音源——
 *   1) iTunes Search API 的 30~90 秒试听（中国区商店恒返回 0 结果）；
 *   2) radio-browser 的连续电台流（不是「一首歌」）。
 * 两者都不提供完整曲目，用户点开听到的是片段或电台，
 * 表现为「在线音乐不能用」。这不是播放器坏了，而是**根本没有完整音源**。
 *
 * 本层改为聚合音乐 API（Meting 协议，参考 Solara 2.0 的做法，自行实现）：
 *   - 检索：`?types=search&source=&name=&count=&pages=`
 *   - 取流：`?types=url&id=&source=&br=`（128/192/320/999）
 *   - 歌词：`?types=lyric&id=&source=`
 *   - 封面：`?types=pic&id=&source=&size=`
 *   - 榜单：`?types=playlist&id=&limit=&offset=`
 *
 * 针对移动网络的三条硬约束：
 *   1) 每个请求都有超时 + 一次重试，绝不无限挂起；
 *   2) 取流按「码率降级 → 换源重取」两级回退，返回可用的 fallback 地址；
 *   3) 只把「拿到了可播放地址」的结果交给播放器，空地址不入列表。
 */

import { MusicTrack } from "@/constants/AudioLibrary";
import {
  NATIVE_PROVIDERS,
  nativeFetchCover,
  nativeFetchLyric,
  nativeFetchPlaylist,
  nativeResolveStream,
  nativeSearch,
} from "./musicNative";

/** 音乐 API 基址（Meting 协议）。可用环境变量覆盖，便于自建代理 */
const API_BASE = "https://music-api.gdstudio.xyz/api.php";

/** 单次请求超时 */
const TIMEOUT_MS = 9000;
/** 检索超时（检索接口更慢，但用户可感知，给到 12s） */
const SEARCH_TIMEOUT_MS = 12000;

export type MusicProvider = "netease" | "kuwo" | "joox" | "tencent" | "kugou" | "migu" | "bilibili";

export interface MusicProviderMeta {
  id: MusicProvider;
  name: string;
  /** 是否需要 Referer 才能取流（酷我防盗链） */
  referer?: string;
}

/**
 * 曲库列表。
 * 只保留实测可用的四个主库 + 两个补充库：
 * 太多库会让「全源并发检索」变成无意义的请求放大。
 */
export const MUSIC_PROVIDERS: MusicProviderMeta[] = [
  { id: "netease", name: "网易云" },
  { id: "kuwo", name: "酷我", referer: "http://www.kuwo.cn/" },
  { id: "tencent", name: "QQ音乐" },
  { id: "joox", name: "JOOX" },
  { id: "kugou", name: "酷狗" },
  { id: "migu", name: "咪咕" },
];

export const DEFAULT_PROVIDER: MusicProvider = "netease";

/** 音质档位（999 = 无损） */
export type MusicQuality = "128" | "192" | "320" | "999";

export const QUALITY_LABELS: Record<MusicQuality, string> = {
  "128": "标准 128K",
  "192": "较高 192K",
  "320": "极高 320K",
  "999": "无损 FLAC",
};

/** 码率降级链：请求 999 拿不到就退 320，再退 128 */
const qualityChain = (quality: MusicQuality): MusicQuality[] => {
  if (quality === "999") return ["999", "320", "192", "128"];
  if (quality === "320") return ["320", "192", "128"];
  if (quality === "192") return ["192", "128"];
  return ["128"];
};

/** 音乐 API 返回的曲目结构 */
interface ApiSong {
  id?: string | number;
  name?: string;
  artist?: string | string[];
  album?: string;
  pic_id?: string | number;
  lyric_id?: string | number;
  url_id?: string | number;
  source?: string;
}

interface ApiUrlResponse {
  url?: string | null;
  br?: number;
  size?: number;
  /** 部分实现用 code/msg 表示失败 */
  code?: number;
  msg?: string;
}

interface ApiLyricResponse {
  lyric?: string;
  tlyric?: string;
}

interface ApiPicResponse {
  url?: string;
}

interface ApiPlaylistResponse {
  playlist?: {
    tracks?: {
      id?: string | number;
      name?: string;
      ar?: { name?: string }[] | { name?: string };
      al?: { name?: string; picUrl?: string; pic?: string; pic_str?: string };
      dt?: number;
    }[];
  };
}

/** 播放地址解析结果 */
export interface ResolvedStream {
  url: string;
  /** 备用地址（不同码率 / 不同曲库） */
  fallbackUrls: string[];
  /** 取流需要的请求头（酷我等防盗链） */
  headers?: Record<string, string>;
  /** 实际命中的码率 */
  bitrate?: number;
  /** 实际命中的曲库 */
  provider: MusicProvider;
  /** 实际命中的音质档位 */
  quality: MusicQuality;
}

/** 带时间轴的歌词行 */
export interface LyricLine {
  time: number;
  text: string;
}

/** 统一超时 + 重试的 JSON 请求 */
const fetchJson = async <T,>(url: string, timeoutMs = TIMEOUT_MS, retry = 1): Promise<T> => {
  let lastError: unknown = null;
  for (let attempt = 0; attempt <= retry; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(url, {
        signal: controller.signal as any,
        headers: {
          Accept: "application/json",
          // 上游按 Meting 客户端放行，缺省 UA 更容易被限流
          "User-Agent": "Meting/1.5.0",
        },
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const text = await response.text();
      if (!text || !text.trim()) throw new Error("empty body");
      // 上游偶尔返回 HTML 错误页（网关拦截），直接判失败以便换源
      const head = text.slice(0, 32).trimStart().toLowerCase();
      if (head.startsWith("<")) throw new Error("html response");
      return JSON.parse(text) as T;
    } catch (error) {
      lastError = error;
      // 429 是「请求太密」而不是「没有结果」，稍等再试比立刻重试更有效
      if (/HTTP 429/.test(String(error)) && attempt < retry) {
        await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)));
      }
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError instanceof Error ? lastError : new Error("请求失败");
};

const buildUrl = (params: Record<string, string | number | undefined>): string => {
  const search = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value === undefined || value === null || value === "") return;
    search.set(key, String(value));
  });
  // 随机参数绕开中间层缓存（取流地址有时效性）
  search.set("s", Math.random().toString(36).slice(2, 10));
  return `${API_BASE}?${search.toString()}`;
};

/** 歌手字段可能是数组，统一成字符串 */
const normalizeArtist = (artist: ApiSong["artist"]): string => {
  if (Array.isArray(artist)) return artist.filter(Boolean).join(" / ") || "未知艺术家";
  return (artist || "").trim() || "未知艺术家";
};

/** 去重键：同名同歌手视为同一首歌，跨曲库只保留一条 */
export const trackKey = (title: string, artist: string): string =>
  `${title}`.toLowerCase().replace(/[\s\-_·・.,，。!！?？'"“”‘’()（）[\]【】]/g, "") +
  "|" +
  `${artist}`.toLowerCase().split(/[\/&,、]/)[0].replace(/\s/g, "");

/**
 * 检索单曲。
 * @param keyword 歌名 / 歌手 / 专辑
 * @param provider 曲库
 * @param count 数量
 * @param page 页码（从 1 开始）
 */
export const searchSongs = async (
  keyword: string,
  provider: MusicProvider = DEFAULT_PROVIDER,
  count = 30,
  page = 1,
): Promise<MusicTrack[]> => {
  const term = keyword.trim();
  if (!term) return [];
  const url = buildUrl({
    types: "search",
    source: provider,
    name: term,
    count: Math.min(Math.max(count, 1), 50),
    pages: Math.max(1, page),
  });
  const providerName = MUSIC_PROVIDERS.find((p) => p.id === provider)?.name ?? provider;
  try {
    const data = await fetchJson<ApiSong[]>(url, SEARCH_TIMEOUT_MS);
    if (Array.isArray(data) && data.length > 0) {
      const mapped = data
        .map((item, index) => mapApiSong(item, index, provider, providerName))
        .filter((track): track is MusicTrack => !!track);
      if (mapped.length > 0) return mapped;
    }
  } catch {
    /* 聚合接口挂了（429 / 5xx / 停机）→ 走原生直连兜底 */
  }
  if (NATIVE_PROVIDERS.includes(provider)) {
    try {
      return await nativeSearch(term, { limit: count, page, provider });
    } catch {
      return [];
    }
  }
  return [];
};

/** 把 API 曲目映射为界面曲目（此时还没有播放地址，播放时再解析） */
const mapApiSong = (
  item: ApiSong,
  index: number,
  provider: MusicProvider,
  providerName: string,
): MusicTrack | null => {
  const title = (item.name || "").trim();
  if (!title) return null;
  const id = String(item.id ?? item.url_id ?? `${provider}-${index}`);
  return {
    id: `${provider}-${id}`,
    title,
    artist: normalizeArtist(item.artist),
    album: item.album || undefined,
    // 播放地址延迟解析：搜索阶段逐个取流会让 30 条结果等上十几秒
    url: "",
    accent: ACCENT_PALETTE[index % ACCENT_PALETTE.length],
    source: providerName,
    provider,
    providerId: id,
    lyricId: String(item.lyric_id ?? id),
    picId: item.pic_id === undefined || item.pic_id === null ? undefined : String(item.pic_id),
  };
};

const ACCENT_PALETTE = ["#00E6A8", "#7C8CFF", "#FFB86B", "#4FC3F7", "#C792EA", "#F48FB1", "#66BB6A"];

/** 取单曲播放地址（单码率） */
const fetchStreamUrl = async (
  providerId: string,
  provider: MusicProvider,
  quality: MusicQuality,
): Promise<{ url: string; bitrate?: number } | null> => {
  try {
    const data = await fetchJson<ApiUrlResponse>(
      buildUrl({ types: "url", id: providerId, source: provider, br: quality }),
      TIMEOUT_MS,
      0,
    );
    const url = (data?.url || "").trim();
    if (!url) return null;
    if (!/^https?:\/\//i.test(url)) return null;
    return { url, bitrate: Number(data?.br) || undefined };
  } catch {
    return null;
  }
};

/** 取歌词并解析为带时间轴的行 */
export const fetchLyric = async (
  lyricId: string,
  provider: MusicProvider,
): Promise<{ lines: LyricLine[]; raw: string }> => {
  try {
    const data = await fetchJson<ApiLyricResponse>(
      buildUrl({ types: "lyric", id: lyricId, source: provider }),
      TIMEOUT_MS,
      0,
    );
    const raw = (data?.lyric || "").trim();
    if (raw) {
      const translated = (data?.tlyric || "").trim();
      return { lines: parseLrc(raw, translated), raw };
    }
  } catch {
    /* 聚合接口失败 → 原生歌词 */
  }
  if (NATIVE_PROVIDERS.includes(provider)) {
    try {
      const raw = await nativeFetchLyric({ provider, providerId: lyricId });
      if (raw) return { lines: parseLrc(raw), raw };
    } catch {
      /* ignore */
    }
  }
  return { lines: [], raw: "" };
};

/** 取封面地址 */
export const fetchCover = async (picId: string, provider: MusicProvider): Promise<string | null> => {
  try {
    const data = await fetchJson<ApiPicResponse>(
      buildUrl({ types: "pic", id: picId, source: provider, size: 300 }),
      TIMEOUT_MS,
      0,
    );
    const url = (data?.url || "").trim();
    if (/^https?:\/\//i.test(url)) return url;
  } catch {
    /* 聚合接口失败 → 原生封面 */
  }
  if (NATIVE_PROVIDERS.includes(provider)) {
    try {
      return await nativeFetchCover({ provider, providerId: picId });
    } catch {
      return null;
    }
  }
  return null;
};

/**
 * LRC 解析。
 * 支持一行多时间标签、`[offset:xxx]` 偏移、以及翻译歌词合并。
 * 返回按时间升序的行，空行剔除。
 */
export const parseLrc = (raw: string, translatedRaw = ""): LyricLine[] => {
  const offsetMatch = raw.match(/\[offset:\s*(-?\d+)\s*\]/i);
  const offset = offsetMatch ? parseInt(offsetMatch[1], 10) : 0;

  const collect = (text: string): { time: number; text: string }[] => {
    const out: { time: number; text: string }[] = [];
    text.split(/\r?\n/).forEach((line) => {
      const tags = [...line.matchAll(/\[(\d{1,2}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g)];
      if (tags.length === 0) return;
      const content = line.replace(/\[[^\]]*\]/g, "").trim();
      if (!content) return;
      tags.forEach((tag) => {
        const minutes = parseInt(tag[1], 10);
        const seconds = parseInt(tag[2], 10);
        const fraction = tag[3] ? parseInt(tag[3].padEnd(3, "0"), 10) : 0;
        out.push({ time: minutes * 60000 + seconds * 1000 + fraction, text: content });
      });
    });
    return out;
  };

  const main = collect(raw);
  if (main.length === 0) return [];
  const translated = new Map<number, string>();
  collect(translatedRaw).forEach((line) => translated.set(line.time, line.text));

  const merged = main
    .map((line) => {
      const extra = translated.get(line.time);
      return { time: Math.max(0, line.time + offset), text: extra ? `${line.text}\n${extra}` : line.text };
    })
    .sort((a, b) => a.time - b.time);

  // 同一时间点重复的行（多标签写法）只保留一条
  const seen = new Set<number>();
  return merged.filter((line) => {
    if (seen.has(line.time)) return false;
    seen.add(line.time);
    return true;
  });
};

/**
 * 解析可播放地址（核心）。
 *
 * 顺序：
 *   1) 当前曲库按码率链降级（999 → 320 → 192 → 128）；
 *   2) 全部失败时换曲库：用「歌名 + 歌手」在其它库重搜一次，
 *      取第一条同名结果的地址（这正是 MusicFree / any-listen 的兜底做法）；
 *   3) 仍失败则抛错，由页面提示「换一首」而不是无声卡住。
 */
export const resolveStream = async (
  track: Pick<MusicTrack, "title" | "artist" | "provider" | "providerId">,
  quality: MusicQuality = "320",
): Promise<ResolvedStream> => {
  const provider = track.provider ?? DEFAULT_PROVIDER;
  const providerId = track.providerId;
  if (!providerId) throw new Error("缺少曲目 id，无法解析播放地址");

  const collected: { url: string; quality: MusicQuality; bitrate?: number; provider: MusicProvider }[] = [];

  for (const q of qualityChain(quality)) {
    const hit = await fetchStreamUrl(providerId, provider, q);
    if (hit) {
      collected.push({ ...hit, quality: q, provider });
      // 命中即停止降级：继续试更低码率只会白等一个来回
      break;
    }
  }

  // 当前曲库彻底取不到流：换源
  if (collected.length === 0) {
    // 原生直连优先（不依赖聚合接口），再走跨曲库重搜
    try {
      const nativeUrl = await nativeResolveStream(track, quality);
      if (nativeUrl) {
        collected.push({ url: nativeUrl, quality, provider });
      }
    } catch {
      /* 原生层失败继续换源 */
    }
  }
  if (collected.length === 0) {
    const alternatives = await findAlternativeStreams(track, quality, provider);
    collected.push(...alternatives);
  }

  if (collected.length === 0) throw new Error("该曲目暂无可播放地址，请换一首或切换曲库");

  const [best, ...rest] = collected;
  const headers = MUSIC_PROVIDERS.find((p) => p.id === best.provider)?.referer
    ? { Referer: MUSIC_PROVIDERS.find((p) => p.id === best.provider)!.referer as string }
    : undefined;

  return {
    url: best.url,
    fallbackUrls: Array.from(new Set(rest.map((item) => item.url))).filter((url) => url !== best.url),
    headers,
    bitrate: best.bitrate,
    provider: best.provider,
    quality: best.quality,
  };
};

/** 跨曲库兜底取流 */
const findAlternativeStreams = async (
  track: Pick<MusicTrack, "title" | "artist">,
  quality: MusicQuality,
  exclude: MusicProvider,
): Promise<{ url: string; quality: MusicQuality; bitrate?: number; provider: MusicProvider }[]> => {
  const keyword = `${track.title} ${track.artist}`.trim();
  if (!keyword) return [];
  const others = MUSIC_PROVIDERS.filter((p) => p.id !== exclude).slice(0, 3);
  const out: { url: string; quality: MusicQuality; bitrate?: number; provider: MusicProvider }[] = [];
  const wanted = trackKey(track.title, track.artist);

  await Promise.all(
    others.map(async (meta) => {
      try {
        const results = await searchSongs(keyword, meta.id, 5, 1);
        const match = results.find((item) => trackKey(item.title, item.artist) === wanted) ?? results[0];
        if (!match?.providerId) return;
        const hit = await fetchStreamUrl(match.providerId, meta.id, quality);
        if (hit) {
          out.push({ ...hit, quality, provider: meta.id });
          return;
        }
        // 聚合接口取不到流时，换用原生直连
        const nativeUrl = await nativeResolveStream(
          { ...match, provider: match.provider ?? meta.id },
          quality,
        );
        if (nativeUrl) out.push({ url: nativeUrl, quality, provider: meta.id });
      } catch {
        /* 单个曲库失败不影响其它兜底 */
      }
    }),
  );

  return out;
};

/**
 * 加载榜单 / 歌单（音乐页「推荐」板块的真实数据源）。
 * @param playlistId 网易云歌单 id（热歌榜 3778678 / 新歌榜 3779629 / 飙升榜 19723756）
 */
export const fetchPlaylist = async (
  playlistId: string,
  limit = 30,
  offset = 0,
): Promise<MusicTrack[]> => {
  try {
    const data = await fetchJson<ApiPlaylistResponse>(
      buildUrl({ types: "playlist", id: playlistId, limit, offset }),
      SEARCH_TIMEOUT_MS,
    );
    const tracks = data?.playlist?.tracks ?? [];
    const mapped = tracks
      .map<MusicTrack | null>((item, index) => {
        const title = (item.name || "").trim();
        if (!title) return null;
        const id = String(item.id ?? index);
        const artists = Array.isArray(item.ar)
          ? item.ar.map((a) => a?.name).filter(Boolean).join(" / ")
          : item.ar?.name;
        const cover = item.al?.picUrl || (/^https?:\/\//.test(item.al?.pic || "") ? item.al?.pic : undefined);
        return {
          id: `netease-${id}`,
          title,
          artist: artists || "未知艺术家",
          album: item.al?.name || undefined,
          url: "",
          cover,
          accent: ACCENT_PALETTE[index % ACCENT_PALETTE.length],
          source: "网易云",
          provider: "netease",
          providerId: id,
          lyricId: id,
          picId: item.al?.pic_str || undefined,
          durationLabel: item.dt ? formatDuration(item.dt) : undefined,
        };
      })
      .filter((track): track is MusicTrack => !!track);
    if (mapped.length > 0) return mapped;
  } catch {
    /* 聚合接口失败 → 原生榜单 */
  }
  try {
    return await nativeFetchPlaylist(playlistId, limit);
  } catch {
    return [];
  }
};

const formatDuration = (ms: number): string => {
  if (!Number.isFinite(ms) || ms <= 0) return "--:--";
  const total = Math.floor(ms / 1000);
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
};

/**
 * 全曲库并发检索。
 *
 * 单库检索经常因为版权下架返回空，用户看到的就是「搜不到歌」。
 * 这里并发查多个库并按「歌名 + 歌手」去重，任一库有结果即可用；
 * 返回顺序按曲库优先级，保证同一首歌总是命中同一个可播地址。
 */
export const searchAcrossProviders = async (
  keyword: string,
  providers: MusicProvider[] = MUSIC_PROVIDERS.slice(0, 4).map((p) => p.id),
  count = 30,
): Promise<MusicTrack[]> => {
  const term = keyword.trim();
  if (!term) return [];
  const batches = await Promise.all(
    providers.map(async (provider) => {
      try {
        return await searchSongs(term, provider, count, 1);
      } catch {
        return [] as MusicTrack[];
      }
    }),
  );
  const seen = new Set<string>();
  const merged: MusicTrack[] = [];
  batches.forEach((batch) => {
    batch.forEach((track) => {
      const key = trackKey(track.title, track.artist);
      if (seen.has(key)) return;
      seen.add(key);
      merged.push(track);
    });
  });
  return merged.slice(0, count);
};

/** 补齐曲目元数据（封面 / 歌词），供播放前调用；失败不阻塞播放 */
export const enrichTrack = async (track: MusicTrack): Promise<MusicTrack> => {
  const provider = track.provider ?? DEFAULT_PROVIDER;
  const [cover, lyric] = await Promise.all([
    track.cover ? Promise.resolve(track.cover) : track.picId ? fetchCover(track.picId, provider) : Promise.resolve(null),
    track.lyricTimed?.length ? Promise.resolve(null) : fetchLyric(track.lyricId ?? track.providerId ?? "", provider),
  ]);
  return {
    ...track,
    cover: cover ?? track.cover,
    lyricTimed: lyric?.lines?.length ? lyric.lines : track.lyricTimed,
  };
};
