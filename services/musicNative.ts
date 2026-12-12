/**
 * 原生直连音源（Meting 接口不可用时的兜底层）。
 *
 * 背景：Meting 类聚合接口都是「个人公益服务」，实测经常 429 / 521 / 502，
 * 一挂整页音乐就空白——这正是 2.8.0「在线音乐不能用」的真实原因之一。
 * 因此这里直接对接两家曲库的公开 Web 接口：
 *
 *   网易云  检索  https://music.163.com/api/search/get/web
 *           取流  https://music.163.com/song/media/outer/url?id=<id>.mp3
 *           歌词  https://music.163.com/api/song/lyric
 *   酷我    检索  http://search.kuwo.cn/r.s?rformat=json
 *           取流  http://antiserver.kuwo.cn/anti.s?type=convert_url
 *           歌词  http://m.kuwo.cn/newh5/singles/songinfoandlrc
 *
 * 这一层不依赖任何第三方聚合服务，只要曲库 Web 站点活着就能出歌，
 * 代价是字段较少（无码率档位），因此只作为兜底，不替代 Meting 主链路。
 */

import type { MusicTrack } from "@/constants/AudioLibrary";
import type { MusicQuality, MusicProvider } from "./musicApi";

const NET_EASE_HEADERS = {
  Accept: "application/json, text/plain, */*",
  Referer: "https://music.163.com/",
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36",
};

const KUWO_HEADERS = {
  Accept: "application/json, text/plain, */*",
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36",
};

const TIMEOUT_MS = 9000;

/** 带超时的文本请求 */
const fetchText = async (
  url: string,
  headers: Record<string, string>,
  timeoutMs = TIMEOUT_MS,
): Promise<string> => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { signal: controller.signal as any, headers });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.text();
  } finally {
    clearTimeout(timer);
  }
};

/** HTML 实体与 nbsp 还原（酷我返回的是网页转义文本） */
const decodeEntities = (input?: string): string =>
  (input || "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/\s+/g, " ")
    .trim();

const ACCENTS = ["#00E6A8", "#7C8CFF", "#FFB86B", "#C792EA", "#4FC3F7", "#FF8A9B"];

const accentFor = (seed: string): string => {
  let sum = 0;
  for (const ch of seed) sum += ch.charCodeAt(0);
  return ACCENTS[sum % ACCENTS.length];
};

const durationLabel = (seconds: number): string | undefined => {
  if (!Number.isFinite(seconds) || seconds <= 0) return undefined;
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
};

// ── 网易云 ────────────────────────────────────────────────────────────────

interface NetEaseSong {
  id?: number;
  name?: string;
  fee?: number;
  duration?: number;
  artists?: { name?: string }[];
  album?: { name?: string; picId?: number };
}

const searchNetEase = async (keyword: string, limit: number, page: number): Promise<MusicTrack[]> => {
  const url =
    `https://music.163.com/api/search/get/web?s=${encodeURIComponent(keyword)}` +
    `&type=1&limit=${limit}&offset=${(page - 1) * limit}`;
  const text = await fetchText(url, NET_EASE_HEADERS);
  const data = JSON.parse(text) as { result?: { songs?: NetEaseSong[] } };
  const songs = data.result?.songs ?? [];
  return songs
    .filter((song) => !!song.id && !!song.name)
    .map<MusicTrack | null>((song) => {
      const artist = (song.artists ?? [])
        .map((a) => decodeEntities(a?.name))
        .filter(Boolean)
        .join(" / ") || "未知艺术家";
      const title = decodeEntities(song.name);
      return {
        id: `netease-${song.id}`,
        title,
        artist,
        album: decodeEntities(song.album?.name) || undefined,
        url: "",
        accent: accentFor(title + artist),
        durationLabel: durationLabel((song.duration ?? 0) / 1000),
        source: "网易云",
        provider: "netease" as MusicProvider,
        providerId: String(song.id),
        // 付费标记只影响取流成功率，先照常展示，播放时再兜底
        isLive: false,
      };
    })
    .filter((track): track is MusicTrack => track !== null);
};

/** 网易云外链：302 到真实 mp3，失效时跳到 /404 */
const resolveNetEase = async (songId: string): Promise<string | null> => {
  const url = `https://music.163.com/song/media/outer/url?id=${encodeURIComponent(songId)}.mp3`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      signal: controller.signal as any,
      headers: { ...NET_EASE_HEADERS, Range: "bytes=0-1024" },
    });
    if (!response.ok) return null;
    // 跟随重定向后的最终地址才是真实音频；拿不到最终地址视为不可用
    const finalUrl = response.url || "";
    if (!/^https?:\/\//i.test(finalUrl)) return null;
    // 不可播放的曲目会被重定向到 404 页面
    if (/\/404(\?|$)/.test(finalUrl)) return null;
    const contentType = (response.headers?.get?.("content-type") || "").toLowerCase();
    if (contentType && !/(audio|video|octet-stream|mpeg)/.test(contentType)) return null;
    return finalUrl;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
};

const fetchNetEaseLyric = async (songId: string): Promise<string | null> => {
  try {
    const text = await fetchText(
      `https://music.163.com/api/song/lyric?id=${encodeURIComponent(songId)}&lv=1&kv=1&tv=-1`,
      NET_EASE_HEADERS,
    );
    const data = JSON.parse(text) as { lrc?: { lyric?: string } };
    return data.lrc?.lyric?.trim() || null;
  } catch {
    return null;
  }
};

const fetchNetEaseCover = async (songId: string): Promise<string | null> => {
  try {
    const text = await fetchText(
      `https://music.163.com/api/song/detail?ids=[${encodeURIComponent(songId)}]`,
      NET_EASE_HEADERS,
    );
    const data = JSON.parse(text) as { songs?: { album?: { picUrl?: string } }[] };
    return data.songs?.[0]?.album?.picUrl || null;
  } catch {
    return null;
  }
};

// ── 酷我 ──────────────────────────────────────────────────────────────────

/**
 * 酷我返回的是「伪 JSON」（单引号、未转义）。
 * 直接替换单引号会在含撇号的歌名上炸掉，因此先尝试整体解析，
 * 失败再用逐条正则兜底。
 */
const parseKuwoLoose = (raw: string): Record<string, string>[] => {
  const fixed = raw.replace(/'/g, '"');
  try {
    const data = JSON.parse(fixed) as { abslist?: Record<string, string>[] };
    if (Array.isArray(data.abslist)) return data.abslist;
  } catch {
    /* 落到正则兜底 */
  }
  const rows: Record<string, string>[] = [];
  const blocks = raw.split(/\},\s*\{/);
  blocks.forEach((block) => {
    const pick = (key: string) => {
      const match = block.match(new RegExp(`"?'?${key}"?'?\\s*:\\s*"([^"]*)"`, "i"));
      return match?.[1] ?? "";
    };
    const rid = pick("MUSICRID");
    if (!rid) return;
    rows.push({
      MUSICRID: rid,
      SONGNAME: pick("SONGNAME"),
      ARTIST: pick("ARTIST"),
      ALBUM: pick("ALBUM"),
      DURATION: pick("DURATION"),
      web_albumpic_short: pick("web_albumpic_short"),
    });
  });
  return rows;
};

const searchKuwo = async (keyword: string, limit: number, page: number): Promise<MusicTrack[]> => {
  const url =
    `http://search.kuwo.cn/r.s?all=${encodeURIComponent(keyword)}&ft=music&itemset=web_2013` +
    `&client=kt&pn=${page - 1}&rn=${limit}&rformat=json&encoding=utf8`;
  const text = await fetchText(url, KUWO_HEADERS);
  const rows = parseKuwoLoose(text);
  return rows
    .map<MusicTrack | null>((row) => {
      const rid = (row.MUSICRID || "").replace(/^MUSIC_/i, "");
      if (!rid) return null;
      const title = decodeEntities(row.SONGNAME);
      if (!title) return null;
      const artist = decodeEntities(row.ARTIST) || "未知艺术家";
      const cover = decodeEntities(row.web_albumpic_short);
      return {
        id: `kuwo-${rid}`,
        title,
        artist,
        album: decodeEntities(row.ALBUM) || undefined,
        url: "",
        accent: accentFor(title + artist),
        durationLabel: durationLabel(Number(row.DURATION)),
        source: "酷我",
        provider: "kuwo" as MusicProvider,
        providerId: rid,
        cover: cover ? `https://img1.kuwo.cn/star/albumcover/${cover}` : undefined,
        isLive: false,
      };
    })
    .filter((track): track is MusicTrack => track !== null);
};

/** 酷我 anti 接口：返回纯文本直链 */
const resolveKuwo = async (rid: string, quality: MusicQuality): Promise<string | null> => {
  const format = quality === "999" ? "flac" : "mp3";
  const url =
    `http://antiserver.kuwo.cn/anti.s?type=convert_url&format=${format}` +
    `&response=url&rid=MUSIC_${encodeURIComponent(rid)}`;
  try {
    const text = (await fetchText(url, KUWO_HEADERS)).trim();
    return /^https?:\/\//i.test(text) ? text : null;
  } catch {
    return null;
  }
};

const fetchKuwoLyric = async (rid: string): Promise<string | null> => {
  try {
    const text = await fetchText(
      `http://m.kuwo.cn/newh5/singles/songinfoandlrc?musicId=${encodeURIComponent(rid)}`,
      KUWO_HEADERS,
    );
    const data = JSON.parse(text) as {
      data?: { lrclist?: { lineLyric?: string; time?: string }[] };
    };
    const list = data.data?.lrclist ?? [];
    if (list.length === 0) return null;
    return list
      .map((line) => {
        const seconds = Number(line.time ?? 0);
        if (!Number.isFinite(seconds)) return null;
        const m = Math.floor(seconds / 60);
        const s = (seconds % 60).toFixed(2).padStart(5, "0");
        return `[${String(m).padStart(2, "0")}:${s}]${decodeEntities(line.lineLyric)}`;
      })
      .filter(Boolean)
      .join("\n");
  } catch {
    return null;
  }
};

// ── 对外接口 ──────────────────────────────────────────────────────────────

export interface NativeSearchOptions {
  limit?: number;
  page?: number;
  /** 只查某一个曲库；缺省两家都查 */
  provider?: MusicProvider;
}

/** 原生检索：网易云 + 酷我并发，任一成功即可用 */
export const nativeSearch = async (
  keyword: string,
  options: NativeSearchOptions = {},
): Promise<MusicTrack[]> => {
  const term = keyword.trim();
  if (!term) return [];
  const limit = Math.max(1, Math.min(50, options.limit ?? 20));
  const page = Math.max(1, options.page ?? 1);

  const tasks: Promise<MusicTrack[]>[] = [];
  if (!options.provider || options.provider === "netease") {
    tasks.push(searchNetEase(term, limit, page));
  }
  if (!options.provider || options.provider === "kuwo") {
    tasks.push(searchKuwo(term, limit, page));
  }
  if (tasks.length === 0) return [];

  const settled = await Promise.allSettled(tasks);
  const merged: MusicTrack[] = [];
  const seen = new Set<string>();
  settled.forEach((result) => {
    if (result.status !== "fulfilled") return;
    result.value.forEach((track) => {
      const key = `${track.title.toLowerCase()}|${track.artist.toLowerCase()}`;
      if (seen.has(key)) return;
      seen.add(key);
      merged.push(track);
    });
  });
  return merged.slice(0, limit);
};

/** 原生取流：按曲库走对应接口 */
export const nativeResolveStream = async (
  track: Pick<MusicTrack, "provider" | "providerId" | "title" | "artist">,
  quality: MusicQuality = "320",
): Promise<string | null> => {
  const provider = track.provider;
  const providerId = (track.providerId || "").replace(/^[a-z]+-/i, "");
  if (!providerId) return null;
  if (provider === "netease") return resolveNetEase(providerId);
  if (provider === "kuwo") return resolveKuwo(providerId, quality);
  return null;
};

/** 原生歌词 */
export const nativeFetchLyric = async (
  track: Pick<MusicTrack, "provider" | "providerId">,
): Promise<string | null> => {
  const providerId = (track.providerId || "").replace(/^[a-z]+-/i, "");
  if (!providerId) return null;
  if (track.provider === "netease") return fetchNetEaseLyric(providerId);
  if (track.provider === "kuwo") return fetchKuwoLyric(providerId);
  return null;
};

/** 原生封面 */
export const nativeFetchCover = async (
  track: Pick<MusicTrack, "provider" | "providerId">,
): Promise<string | null> => {
  const providerId = (track.providerId || "").replace(/^[a-z]+-/i, "");
  if (!providerId) return null;
  if (track.provider === "netease") return fetchNetEaseCover(providerId);
  return null;
};

interface NetEasePlaylistTrack {
  id?: number;
  name?: string;
  dt?: number;
  ar?: { name?: string }[];
  artists?: { name?: string }[];
  al?: { name?: string; picUrl?: string };
  album?: { name?: string; picUrl?: string };
}

/** 原生榜单：网易云歌单详情接口，返回完整曲目列表 */
export const nativeFetchPlaylist = async (playlistId: string, limit = 30): Promise<MusicTrack[]> => {
  const text = await fetchText(
    `https://music.163.com/api/playlist/detail?id=${encodeURIComponent(playlistId)}&n=${limit}&s=0`,
    NET_EASE_HEADERS,
    12000,
  );
  const data = JSON.parse(text) as { result?: { tracks?: NetEasePlaylistTrack[] } };
  const tracks = (data.result?.tracks ?? []).slice(0, limit);
  return tracks
    .map<MusicTrack | null>((item, index) => {
      const title = decodeEntities(item.name);
      if (!title || !item.id) return null;
      const artist =
        (item.ar ?? item.artists ?? []).map((a) => decodeEntities(a?.name)).filter(Boolean).join(" / ") ||
        "未知艺术家";
      const album = item.al ?? item.album;
      return {
        id: `netease-${item.id}`,
        title,
        artist,
        album: decodeEntities(album?.name) || undefined,
        url: "",
        cover: album?.picUrl,
        accent: ACCENTS[index % ACCENTS.length],
        durationLabel: durationLabel((item.dt ?? 0) / 1000),
        source: "网易云",
        provider: "netease" as MusicProvider,
        providerId: String(item.id),
        lyricId: String(item.id),
      };
    })
    .filter((track): track is MusicTrack => track !== null);
};

/** 原生层覆盖的曲库 */
export const NATIVE_PROVIDERS: MusicProvider[] = ["netease", "kuwo"];
