/**
 * 电视直播通用辅助：M3U 文本组装、候选线路与央视官方 HTML5 接口动态取流。
 *
 * 说明（v2.8.1）：
 * - CK-TV 移植绑定的内置电视台源（频道快照 / builtin:// 本地源）已移除；
 *   电视入口的频道完全来自用户自行添加的 M3U 直播源（行为对齐 OrionTV 最新版）。
 * - 本模块只保留与具体频道数据无关的通用能力：
 *   1) 把频道条目组装成标准 M3U 文本（tvg-id 稳定关联分组与备用线路）；
 *   2) 候选线路去重（用户源地址可作为多线路自动切换的起点）；
 *   3) 央视官方 liveHtml5.do / live.do 动态取流（pa:// 频道号 → 最新 HLS 地址），
 *      并对返回地址做安全校验（https、可信 CDN、非音频流、pathname 含 .m3u8）。
 */

export interface LiveTvChannelLike {
  /** 稳定频道编号（写入 M3U tvg-id） */
  tvgId?: string;
  id?: string;
  name: string;
  /** 频道分组（央视 / 卫视 / 地方 / 国际） */
  group?: string;
  /** 首选 HLS 地址 */
  url?: string;
  /** 同频道备用地址（可选） */
  urls?: string[];
}

const M3U_HEADER = "#EXTM3U";

/** 由频道条目列表生成标准 M3U 文本（tvg-id 用于稳定关联备用线路与分组信息） */
export const buildLiveTvM3u = (entries: LiveTvChannelLike[] = []): string => {
  const lines: string[] = [M3U_HEADER];
  for (const item of entries) {
    const url = item.url || (item.urls && item.urls[0]) || "";
    if (!url || !item.name) continue;
    const safeId = String(item.tvgId || item.id || "").replace(/"/g, "");
    const safeGroup = String(item.group || "其他").replace(/"/g, "");
    lines.push(`#EXTINF:-1 tvg-id="${safeId}" group-title="${safeGroup}",${item.name}`);
    lines.push(url);
  }
  return `${lines.join("\n")}\n`;
};

/**
 * 静态候选线路：首选 channel.url，其后接同频道备用地址（去重）。
 * 用户 M3U 源没有注册表时退化为单地址，多线路切换逻辑仍然可用。
 */
export const getStaticStreamCandidates = (channel: {
  id?: string;
  url: string;
  urls?: string[];
}): string[] => {
  const pool = [channel.url, ...((channel.urls as string[]) || [])].filter(
    (u): u is string => typeof u === "string" && /^https?:\/\//i.test(u),
  );
  return Array.from(new Set(pool));
};

/** 央视官方 HTML5 直播接口（动态取流通道） */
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
