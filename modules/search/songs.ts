/**
 * 歌曲统一检索（v2.8.1 · 搜索页接入在线音乐）。
 *
 * 背景：搜索页此前只检索影视采集源，用户输入歌名 / 歌手时自然「什么都搜不到」。
 * 在线音乐模块本身已有完整的多曲库检索（`services/musicApi.searchAcrossProviders`：
 * 网易云 / 酷我 / QQ / JOOX 并发，失败还会走原生直连兜底），这里把它接进统一搜索：
 *
 *   1) 并发调用多曲库检索，按「歌名 + 歌手」去重；
 *   2) 自身再做一次超时与取消兜底 —— 不依赖底层 fetch 是否响应 abort，
 *      任一曲库卡住都不会让搜索页一直转圈；
 *   3) 相关度过滤与排序：歌名精确命中 > 歌名前缀 > 歌名包含 > 歌手命中 > 专辑命中，
 *      过滤掉与原关键词毫无关系的推荐结果（曲库接口有时会返回热门兜底曲目）。
 *
 * 本文件不碰 React，方便单测钉死行为。
 */
import type { MusicTrack } from "@/constants/AudioLibrary";
import { MusicProvider, searchAcrossProviders } from "@/services/musicApi";
import { normalizeTitle } from "./normalize";

/** 歌曲检索整体超时：比影视单源略短，避免音乐接口抖动拖住首屏 */
export const SONG_SEARCH_TIMEOUT_MS = 10000;
/** 一次搜索展示的歌曲数量上限 */
export const SONG_SEARCH_LIMIT = 30;

export interface SongSearchOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  providers?: MusicProvider[];
  count?: number;
}

/** 歌手名归一化：去空白与常见分隔符，便于「周杰伦」命中「周杰伦 / 方文山」 */
const normalizeArtist = (artist: string): string =>
  String(artist ?? "")
    .toLowerCase()
    .replace(/[\s\-_·・.,，。!！?？'"“”‘’()（）[\]【】/&、|+]/g, "");

/**
 * 单曲相关度打分（0 表示无关）。
 * 与影视不同，歌曲允许命中「歌手」与「专辑」——用户搜「周杰伦」时
 * 歌名里不带这三个字，但歌手字段命中就是他要的结果。
 */
export const scoreSong = (track: MusicTrack, query: string): number => {
  const rawQuery = String(query ?? "").trim().toLowerCase();
  const q = normalizeTitle(query);
  if (!rawQuery || !track) return 0;
  const title = normalizeTitle(track.title ?? "");
  const artist = normalizeArtist(track.artist ?? "");
  const album = normalizeTitle(track.album ?? "");
  const qArtist = normalizeArtist(query);

  let score = 0;
  if (title && q && title === q) {
    score = 100;
  } else if (title && q && title.startsWith(q)) {
    score = 85;
  } else if (title && q && title.includes(q)) {
    score = 70;
  } else if (title && q && q.includes(title)) {
    score = 60;
  } else if (artist && qArtist && artist.includes(qArtist)) {
    // 按歌手搜：歌手名完全相等 / 包含
    score = artist === qArtist ? 56 : 50;
  } else if (album && q && album.includes(q)) {
    score = 42;
  } else {
    // 字符重合度兜底：应对「晴天周杰伦」这类歌名+歌手连写
    const chars = Array.from(new Set(Array.from(q || rawQuery)));
    const hay = `${title} ${artist} ${album}`;
    let hit = 0;
    chars.forEach((ch) => {
      if (hay.includes(ch)) hit += 1;
    });
    const ratio = hit / Math.max(1, chars.length);
    if (ratio >= 0.5) score = Math.round(ratio * 50);
    else if (rawQuery.length >= 2 && hay.includes(rawQuery)) score = 45;
  }
  return score;
};

/**
 * 过滤无关歌曲并按相关度稳定排序。
 *
 * 保守兜底：若所有歌曲得分都是 0（例如曲库只按拼音 / 外文别名命中），
 * 保留原始顺序，宁可多给几条也不清空用户的结果。
 */
export const filterRelevantSongs = (tracks: MusicTrack[], query: string): MusicTrack[] => {
  if (!Array.isArray(tracks) || tracks.length === 0) return [];
  const scored = tracks
    .filter((track) => !!track && !!String(track.title ?? "").trim())
    .map((track, index) => ({ track, index, score: scoreSong(track, query) }));
  if (scored.length === 0) return [];
  const relevant = scored.filter((entry) => entry.score > 0);
  const pool = relevant.length > 0 ? relevant : scored;
  return pool
    .slice()
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((entry) => entry.track);
};

/**
 * 并发多曲库检索歌曲，带整体超时与取消。
 *
 * 任何异常（全部曲库失败 / 超时 / 被取消）都降级为 `[]`，
 * 由搜索页决定显示「暂无歌曲结果」而不是让整页报错。
 */
export const searchSongHits = async (
  query: string,
  options: SongSearchOptions = {},
): Promise<MusicTrack[]> => {
  const term = String(query ?? "").trim();
  if (!term) return [];
  const {
    signal,
    timeoutMs = SONG_SEARCH_TIMEOUT_MS,
    providers,
    count = SONG_SEARCH_LIMIT,
  } = options;
  if (signal?.aborted) return [];

  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("songs timeout")), Math.max(1, timeoutMs));
  });

  try {
    const request = searchAcrossProviders(term, providers, count);
    const raw = await Promise.race([request, timeout]);
    if (signal?.aborted) return [];
    const list = Array.isArray(raw) ? raw : [];
    return filterRelevantSongs(list, term);
  } catch {
    return [];
  } finally {
    if (timer) clearTimeout(timer);
  }
};
