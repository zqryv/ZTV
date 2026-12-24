/**
 * 内置电视直播：本地 M3U 快照、多线路候选组装、央视网官方 HTML5 接口动态取流。
 *
 * 取流与动态解析思路移植自 ck_tv（src/app/api/live/route.ts），做了两点 TV 适配：
 * 1. React Native 原生 fetch 无浏览器 CORS 限制，不需要把跨域头当成可用性硬条件；
 * 2. ck_tv 对 pa:// 频道默认退到纯音频（kind: 'audio'），本项目的 LivePlayer 是视频播放器，
 *    因此这里只保留 pathname 含 .m3u8 的非 /audio/ 视频流，并校验可信 CDN 后缀。
 */
import {
  BUILTIN_TV_M3U_URL,
  BUILTIN_TV_SOURCE_ID,
  LIVE_TV_CHANNELS,
  LiveChannelSourceEntry,
} from "@/constants/LiveChannelSources";

export { BUILTIN_TV_M3U_URL, BUILTIN_TV_SOURCE_ID };

export const isBuiltinLiveUrl = (url: string): boolean =>
  typeof url === "string" && url.startsWith("builtin://");

const M3U_HEADER = "#EXTM3U";

/** 由内置频道表生成标准 M3U 文本（tvg-id 用于稳定关联备用线路与溯源信息） */
export const buildLiveTvM3u = (
  entries: LiveChannelSourceEntry[] = LIVE_TV_CHANNELS,
): string => {
  const lines: string[] = [M3U_HEADER];
  for (const item of entries) {
    const url = item.url || item.urls[0];
    if (!url || !item.name) continue;
    const safeId = String(item.tvgId).replace(/"/g, "");
    const safeGroup = String(item.group || "其他").replace(/"/g, "");
    lines.push(`#EXTINF:-1 tvg-id="${safeId}" group-title="${safeGroup}",${item.name}`);
    lines.push(url);
  }
  return `${lines.join("\n")}\n`;
};

/** 根据源地址（builtin://tv-cktv 或源 id）取本地快照 M3U；非内置地址返回 null */
export const getBuiltinLiveM3u = (sourceUrl: string): string | null => {
  if (sourceUrl === BUILTIN_TV_M3U_URL || sourceUrl === BUILTIN_TV_SOURCE_ID) {
    return buildLiveTvM3u();
  }
  return null;
};

/** 按稳定 tvgId 或已知流地址查找频道的溯源与线路记录 */
export const findChannelSourceEntry = (
  channel: { id?: string; url?: string },
): LiveChannelSourceEntry | undefined => {
  const id = channel.id || "";
  if (id) {
    const byId = LIVE_TV_CHANNELS.find((item) => item.tvgId === id);
    if (byId) return byId;
  }
  const u = channel.url || "";
  if (u) return LIVE_TV_CHANNELS.find((item) => item.urls.includes(u));
  return undefined;
};

/**
 * 静态候选线路：首选 channel.url，其后接注册表内同频道其它备用线路（去重）。
 */
export const getStaticStreamCandidates = (channel: {
  id?: string;
  url: string;
}): string[] => {
  const entry = findChannelSourceEntry(channel);
  const pool = [channel.url, ...((entry && entry.urls) || [])].filter(
    (u): u is string => typeof u === "string" && /^https?:\/\//i.test(u),
  );
  return Array.from(new Set(pool));
};

/** 央视网/央视频官方 HTML5 接口（与 ck_tv CNTV_PATHS 一致） */
export const CNTV_API_ENDPOINTS = [
  "https://vdn.live.cntv.cn/api2/liveHtml5.do",
  "https://vdn.live.cntv.cn/api2/live.do",
] as const;

/** 允许接收的 CDN 后缀（只允许可信直播分发域名，拒绝接口被篡改时指向任意主机） */
export const CNTV_ALLOWED_PLAY_HOSTS = [
  "cctv.com",
  "cntv.cn",
  "cctvplus.com",
  "cgtn.com",
  "myalicdn.com",
  "alicdn.com",
  "liveplay.myqcloud.com",
  "wscdns.com",
  "kcdnvip.com",
] as const;

/** 校验动态取流返回的地址：仅 https、无凭据、非非标端口、pathname 含 .m3u8、非音频流、可信 CDN */
export const isSafeCntvPlayUrl = (raw: unknown): raw is string => {
  if (typeof raw !== "string" || !raw.startsWith("https://")) return false;
  // 用纯正则解析，兼容电视盒子较旧的 Hermes URL 实现
  const m = /^https:\/\/([^/?#]+)(\/[^?#]*)?(?:\?[^#]*)?$/i.exec(raw.trim());
  if (!m) return false;
  const authority = m[1];
  if (authority.includes("@")) return false;
  const host = authority.split(":")[0].toLowerCase();
  const port = authority.includes(":") ? authority.split(":")[1] : "";
  if (port && port !== "443") return false;
  const path = (m[2] || "/").toLowerCase();
  if (!path.includes(".m3u8") || path.includes("/audio/")) return false;
  return CNTV_ALLOWED_PLAY_HOSTS.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
};

/**
 * 解析央视 liveHtml5.do / live.do 返回（JSONP 风格：var html5VideoData = '{...}';）。
 * 导出为纯函数，便于离线单测与溯源核对。
 */
export const extractCntvHlsUrls = (text: string): string[] => {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return [];
  let payload: Record<string, unknown>;
  try {
    const parsed = JSON.parse(text.slice(start, end + 1));
    if (!parsed || typeof parsed !== "object") return [];
    payload = parsed as Record<string, unknown>;
  } catch {
    return [];
  }
  const hls = payload.hls_url;
  if (!hls || typeof hls !== "object") return [];
  const out: string[] = [];
  for (const key of Object.keys(hls as Record<string, unknown>).sort()) {
    const value = (hls as Record<string, unknown>)[key];
    if (isSafeCntvPlayUrl(value) && !out.includes(value)) out.push(value);
  }
  return out;
};

export const isValidCntvCode = (code: string): boolean =>
  /^pa:\/\/cctv_p2p_hd[a-z0-9]+$/.test(code || "");

/**
 * 运行时向央视官方接口现取最新 HLS 地址（双接口并发，超时/异常一律返回 []，不向上抛错）。
 * 注意：pa:// 不能 URL 编码，编码后官方接口会当成不存在的频道。
 */
export const fetchCntvLiveUrls = async (
  code: string,
  timeoutMs = 5000,
  fetchImpl: typeof fetch = fetch,
): Promise<string[]> => {
  if (!isValidCntvCode(code)) return [];
  const run = async (endpoint: string): Promise<string[]> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const resp = await fetchImpl(
        `${endpoint}?channel=${code}&client=html5`,
        {
          signal: controller.signal,
          headers: {
            "User-Agent": "Mozilla/5.0",
            Referer: "https://tv.cctv.com/",
            Accept: "*/*",
          },
        },
      );
      if (!resp.ok) return [];
      return extractCntvHlsUrls(await resp.text());
    } catch {
      return [];
    } finally {
      clearTimeout(timer);
    }
  };
  const batches = await Promise.all(CNTV_API_ENDPOINTS.map(run));
  return Array.from(new Set(batches.flat())).slice(0, 6);
};
