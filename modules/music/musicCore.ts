/**
 * 在线音乐核心逻辑（v2.8.1 重写）。
 *
 * 与 2.8.0 的差别：
 *  - 数据源从「iTunes 试听」换成多曲库聚合（services/musicApi），可以播完整曲目；
 *  - 「国家」维度不再适用于曲库检索，改为「曲库（provider）」维度；
 *  - 播放前统一走 `preparePlayback()`：解析取流地址 → 补齐封面/歌词 → 返回可播曲目，
 *    页面不再关心码率降级、防盗链请求头、换源这些细节。
 *
 * 保留 2.5.0 引入的三条稳定性设计：
 *  - 只缓存有效结果（空结果 / 错误不入库）；
 *  - 榜单雷达去重注入；
 *  - 请求熔断，避免免费接口波动时反复白等超时。
 */
import { MusicTrack } from "@/constants/AudioLibrary";
import { MUSIC_MODULE_CONFIG } from "@/constants/ModuleConfig";
import {
  MusicProvider,
  MusicQuality,
  enrichTrack,
  resolveStream,
} from "@/services/musicApi";
import { browseMusicByGenre, fetchMusicChannels, loadChart, searchLatestMusic } from "@/services/onlineMusic";
import { musicResultCache, isValidResult } from "./musicCache";
import { CircuitBreaker, buildRadar, DEFAULT_RADAR } from "./musicDiscovery";

export interface MusicCoreResult {
  tracks: MusicTrack[];
  fromCache: boolean;
  note?: string;
}

const breaker = new CircuitBreaker();

/**
 * 统一检索入口：缓存 → 多源 → 雷达注入 → 有效结果校验 → 写缓存。
 *
 * @param mode latest=曲库检索 / channels=音乐电台 / builtin=我的音源（不走网络）
 * @param provider 曲库；"all" 并发查询多个曲库
 */
export const loadMusicCore = async (
  mode: "latest" | "channels" | "builtin",
  keyword: string,
  genre: string,
  provider: MusicProvider | "all" = "all",
  force = false,
): Promise<MusicCoreResult> => {
  const config = MUSIC_MODULE_CONFIG;

  if (breaker.isOpen(config.circuitThreshold ?? 3, config.circuitCooldownMs ?? 60_000)) {
    throw new Error("音乐服务熔断中，请稍后重试");
  }

  const key = `${mode}|${keyword.trim()}|${genre}|${provider}`;
  if (!force) {
    const cached = await musicResultCache.get<MusicTrack>(key, config.cacheTtlMs ?? 30 * 60 * 1000);
    if (cached && cached.length) return { tracks: cached, fromCache: true, note: "命中有效结果缓存" };
  }

  let results: MusicTrack[] = [];
  if (mode === "channels") {
    results = await fetchMusicChannels("全部", genre, 40, keyword);
  } else if (keyword.trim()) {
    results = await searchLatestMusic(keyword, provider, 40);
  } else if (genre !== "全部") {
    results = await browseMusicByGenre(genre, 40, provider);
  } else {
    // 无关键词、无风格：给默认榜单，并混入电台作为「新发现」
    const primary = await loadChart("3778678", 30);
    let secondary: MusicTrack[] = [];
    try {
      secondary = await fetchMusicChannels("全部", "全部", 12, "");
    } catch {
      /* 第二来源失败不影响主结果 */
    }
    const radar = buildRadar(
      [primary, secondary],
      primary.map((track) => track.id),
      config.radar ?? DEFAULT_RADAR,
    );
    results = [...primary, ...radar];
  }

  // Solara 式硬约束：空结果 / 坏数据绝不进缓存，也不当作成功返回
  if (!isValidResult(results)) throw new Error("empty or invalid result");

  const cached = await musicResultCache.set(key, results, mode, config.cacheMaxEntries ?? 60);
  breaker.recordSuccess();
  if (config.rememberQuery !== false) await musicResultCache.rememberQuery(keyword);
  return {
    tracks: results,
    fromCache: false,
    note: cached ? "已缓存有效结果" : undefined,
  };
};

/** 在线源失败时由页面调用，累计到阈值后进入熔断冷却 */
export const recordMusicFailure = (): void => breaker.recordFailure();

export const restoreMusicQuery = (): Promise<string> => musicResultCache.restoreQuery();
export const getMusicCacheStats = () => musicResultCache.stats();
export const clearMusicCache = () => musicResultCache.clear();

/** 播放准备结果 */
export interface PreparedPlayback {
  track: MusicTrack;
  /** 解析到的可播地址（含防盗链请求头） */
  url: string;
  fallbackUrls: string[];
  headers?: Record<string, string>;
  /** 实际码率（用于界面标注） */
  bitrate?: number;
  quality: MusicQuality;
}

/**
 * 播放前准备：解析取流地址 + 补齐封面 / 歌词。
 *
 * 这是「点了能响」的关键一步。2.8.0 直接把空 url 交给播放器，
 * 播放器只能报「无法连接该音频源」；现在先拿到真实地址再播。
 */
export const preparePlayback = async (
  track: MusicTrack,
  quality: MusicQuality = "320",
): Promise<PreparedPlayback> => {
  // 用户自定义音源 / 电台流：已有直链，不需要解析
  if (track.url && !track.provider) {
    const enriched = await enrichTrack(track);
    return {
      track: enriched,
      url: track.url,
      fallbackUrls: track.fallbackUrls ?? [],
      headers: track.headers,
      quality,
    };
  }

  const stream = await resolveStream(track, quality);
  const enriched = await enrichTrack({
    ...track,
    url: stream.url,
    headers: stream.headers,
    provider: stream.provider,
  });

  return {
    track: enriched,
    url: stream.url,
    fallbackUrls: stream.fallbackUrls,
    headers: stream.headers,
    bitrate: stream.bitrate,
    quality: stream.quality,
  };
};
