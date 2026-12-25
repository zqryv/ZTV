/**
 * ok台（卡拉OK）曲源服务。
 *
 * 纯 TypeScript 实现（不 import react-native / expo-av），便于 Jest 与 Node 校验脚本直接加载测试。
 *
 * 能力：
 * 1. 酷我卡拉OK搜索（主接口 www.kuwo.cn JSON + 备用接口 search.kuwo.cn 单引号伪 JSON）
 *    + 本地/远程曲库 catalog 检索 + 可选自定义 Maidong/junyao 兼容 API 检索。
 * 2. 伴奏取流三层兜底（antiserver convert_url → nmobi convert_url_with_sign → playUrl music），
 *    所有酷我媒体地址统一升级为 https，避免明文拦截与 Web 混合内容问题。
 * 3. 原唱 MV 双通道取流（playUrl type=mv → anymatch get_url_by_vid KV 解析），
 *    MV 下线或取流失败时自动降级为伴奏音频并给出提示。
 * 4. 滚动 LRC 歌词（酷我 LRC 主通道 + 网易云歌词兜底，自动去掉「(伴奏)」等后缀再搜原唱歌词）。
 * 5. 源地址自动维护：AsyncStorage 持久化主机健康分与冷却时间、定期健康检测（5 分钟节流）、
 *    曲库多镜像热更新与缓存回退、失败节点自动沉底冷却并在冷却后自愈。
 */

import {
  BUILTIN_KARAOKE_SEEDS,
  KARAOKE_CATALOG_MIRRORS,
  KARAOKE_KUWO_HOSTS,
  KUWO_ANDROID_CLIENT_VER,
  KUWO_CDN_HEADERS,
  KUWO_LEGACY_SIGN_VER,
  KUWO_MOBILE_UA,
  KUWO_WEB_COOKIE,
  KUWO_WEB_SECRET,
  KUWO_WEB_UA,
  KaraokeMode,
  KaraokePlayable,
  KaraokeSourceStatus,
  KaraokeTrack,
  buildBuiltinKaraokeTracks,
} from "../constants/KaraokeConfig";

declare const require: any;

type FetchLike = (
  url: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    signal?: any;
  }
) => Promise<{
  ok: boolean;
  status: number;
  text: () => Promise<string>;
}>;

export interface LrcLine {
  timeMs: number;
  text: string;
}

interface KaraokePersistedState {
  hostScores: Record<string, number>;
  cooldowns: Record<string, number>;
  customCatalogUrl: string;
  customApiBase: string;
  preferredCatalogUrl: string;
  lastHealthCheck: number;
  lastCatalogRefresh: number;
  lastHealthSummary: KaraokeSourceStatus | null;
}

interface CachedCatalogPayload {
  tracks: KaraokeTrack[];
  fetchedAt: number;
  origin: string;
}

const STORAGE_STATE_KEY = "ztv_karaoke_source_state_v1";
const STORAGE_CATALOG_KEY = "ztv_karaoke_catalog_v1";
const HEALTH_INTERVAL_MS = 5 * 60 * 1000;
const CATALOG_CACHE_TTL_MS = 30 * 60 * 1000;
const HOST_COOLDOWN_MS = 90 * 1000;
const DEFAULT_TIMEOUT_MS = 9000;

const defaultState = (): KaraokePersistedState => ({
  hostScores: {},
  cooldowns: {},
  customCatalogUrl: "",
  customApiBase: "",
  preferredCatalogUrl: "",
  lastHealthCheck: 0,
  lastCatalogRefresh: 0,
  lastHealthSummary: null,
});

let state: KaraokePersistedState = defaultState();
let stateLoaded = false;
let stateLoadPromise: Promise<void> | null = null;
let catalogCache: CachedCatalogPayload | null = null;
let catalogCacheKey = "";
const memoryKV: Record<string, string> = {};
let asyncStorageRef: { getItem(k: string): Promise<string | null>; setItem(k: string, v: string): Promise<void> } | null | undefined;

const getAsyncStorage = () => {
  if (asyncStorageRef !== undefined) return asyncStorageRef;
  try {
    const mod = require("@react-native-async-storage/async-storage");
    asyncStorageRef = mod?.default || mod || null;
  } catch {
    asyncStorageRef = null;
  }
  return asyncStorageRef;
};

const storageGet = async (key: string): Promise<string | null> => {
  const store = getAsyncStorage();
  if (store) {
    try {
      const value = await store.getItem(key);
      if (typeof value === "string") memoryKV[key] = value;
      return value ?? memoryKV[key] ?? null;
    } catch {
      // 原生模块不可用（如 Web 降级或 Jest 环境）时使用内存镜像
    }
  }
  return memoryKV[key] ?? null;
};

const storageSet = async (key: string, value: string): Promise<void> => {
  memoryKV[key] = value;
  const store = getAsyncStorage();
  if (store) {
    try {
      await store.setItem(key, value);
    } catch {
      // 忽略持久化失败，内存缓存仍可支撑本次运行
    }
  }
};

export const ensureKaraokeStateLoaded = async (forceReload = false): Promise<void> => {
  if (stateLoaded && !forceReload) return;
  if (stateLoadPromise && !forceReload) return stateLoadPromise;
  stateLoadPromise = (async () => {
    try {
      const rawState = await storageGet(STORAGE_STATE_KEY);
      if (rawState) {
        const parsed = JSON.parse(rawState) as Partial<KaraokePersistedState>;
        state = { ...defaultState(), ...parsed };
      }
      const rawCatalog = await storageGet(STORAGE_CATALOG_KEY);
      if (rawCatalog) {
        const parsedCat = JSON.parse(rawCatalog) as CachedCatalogPayload;
        if (parsedCat && Array.isArray(parsedCat.tracks) && parsedCat.tracks.length > 0) {
          catalogCache = parsedCat;
        }
      }
    } catch {
      // 解析损坏时回退默认状态
    } finally {
      stateLoaded = true;
      stateLoadPromise = null;
    }
  })();
  return stateLoadPromise;
};

const persistState = async (): Promise<void> => {
  await storageSet(STORAGE_STATE_KEY, JSON.stringify(state));
};

/** 仅供测试重置内存状态与缓存 */
export const __resetKaraokeForTests = (): void => {
  state = defaultState();
  stateLoaded = false;
  stateLoadPromise = null;
  catalogCache = null;
  catalogCacheKey = "";
  asyncStorageRef = null;
  for (const k of Object.keys(memoryKV)) delete memoryKV[k];
};

/** 是否为浏览器环境（浏览器禁止 Cookie 头且自定义 Secret 会触发 CORS 预检） */
export const isKaraokeWebBrowser = (): boolean => {
  try {
    return (
      typeof navigator !== "undefined" &&
      (navigator as { product?: string }).product !== "ReactNative" &&
      typeof (globalThis as { document?: unknown }).document !== "undefined"
    );
  } catch {
    return false;
  }
};

const getFetch = (custom?: FetchLike): FetchLike => {
  if (custom) return custom;
  return (globalThis.fetch as unknown as FetchLike);
};

const fetchText = async (
  url: string,
  headers: Record<string, string>,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  fetchImpl?: FetchLike,
  signal?: any
): Promise<string> => {
  const f = getFetch(fetchImpl);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener?.("abort", onAbort, { once: true });
  }
  try {
    const res = await f(url, { headers, signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener?.("abort", onAbort);
  }
};

/** 原生端带完整防盗链与签名头；Web 端只带安全头，避免预检直接失败 */
const kuwoWebHeaders = (withSign = true): Record<string, string> => {
  if (isKaraokeWebBrowser()) {
    return { Accept: "application/json, text/plain, */*" };
  }
  return {
    Accept: "application/json, text/plain, */*",
    Referer: "https://kuwo.cn/",
    "User-Agent": KUWO_WEB_UA,
    ...(withSign ? { Secret: KUWO_WEB_SECRET, Cookie: KUWO_WEB_COOKIE } : {}),
  };
};

const kuwoMobileHeaders = (): Record<string, string> =>
  isKaraokeWebBrowser()
    ? { Accept: "*/*" }
    : { "User-Agent": KUWO_MOBILE_UA, Accept: "*/*" } as Record<string, string>;

/** 传给播放器的 CDN 头（Web 端返回 undefined，避免非法自定义头触发 CORS） */
export const getKaraokePlaybackHeaders = (): Record<string, string> | undefined =>
  isKaraokeWebBrowser() ? undefined : { ...KUWO_CDN_HEADERS };

/** 酷我媒体 CDN 强制 https，规避 Android 明文限制与 Web mixed content */
export const toHttpsUrl = (raw: string): string => {
  const trimmed = raw.trim();
  if (/^https?:\/\//i.test(trimmed) && /\.kuwo\.cn(?::\d+)?\//i.test(trimmed)) {
    return trimmed.replace(/^http:\/\//i, "https://");
  }
  return trimmed;
};

export const decodeEntities = (input?: string): string =>
  (input || "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/\s+/g, " ")
    .trim();

export const cleanKaraokeTitle = (title: string): string =>
  decodeEntities(title)
    .replace(/[（(【\[]\s*(伴奏|纯伴奏|原版伴奏|无人声|instrumental|karaoke|ktv版)[^\)）\]】]*[)）\]】]/gi, "")
    .replace(/[-_\s]*(伴奏|纯伴奏|原版伴奏)\s*$/i, "")
    .replace(/\s+/g, " ")
    .trim();

export const isAccompanimentTitle = (title: string): boolean =>
  /(伴奏|伴唱|无人声|纯音乐|karaoke|instrumental)/i.test(title);

export const formatKaraokeDuration = (seconds: number): string => {
  if (!Number.isFinite(seconds) || seconds <= 0) return "--:--";
  const total = Math.round(seconds);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
};

// ── 主机健康分与自动冷却（自动维护失效地址并支持自愈） ─────────────────────

const hostOf = (url: string): string => {
  try {
    return new URL(url).host || url;
  } catch {
    const m = url.match(/^[a-z]+:\/\/([^/]+)/i);
    return m ? m[1] : url;
  }
};

const markKeyResult = (key: string, ok: boolean): void => {
  const prev = state.hostScores[key] ?? 70;
  if (ok) {
    state.hostScores[key] = Math.min(100, prev + 10);
    delete state.cooldowns[key];
  } else {
    state.hostScores[key] = Math.max(0, prev - 25);
    state.cooldowns[key] = Date.now() + HOST_COOLDOWN_MS;
  }
};

export const markKaraokeEndpointResult = (urlOrKey: string, ok: boolean): void => {
  markKeyResult(hostOf(urlOrKey), ok);
  void persistState();
};

const isKeyCooling = (key: string): boolean => {
  const until = state.cooldowns[key] || 0;
  if (until > Date.now()) return true;
  if (until > 0 && until <= Date.now()) {
    // 冷却到期自动清除，实现自愈
    delete state.cooldowns[key];
  }
  return false;
};

/** 按健康分与冷却状态排序（冷却中的排最后但不彻底丢弃，确保全部冷却时仍有机会自愈） */
const orderByHealth = <T,>(items: T[], keyOf: (item: T) => string): T[] =>
  items
    .map((item, idx) => {
      const key = keyOf(item);
      const cooling = isKeyCooling(key) ? 1 : 0;
      const score = state.hostScores[key] ?? 70;
      return { item, idx, cooling, score };
    })
    .sort((a, b) => a.cooling - b.cooling || b.score - a.score || a.idx - b.idx)
    .map((x) => x.item);

// ── 搜索与曲库解析 ──────────────────────────────────────────────────────────

export const normalizeKuwoRow = (row: Record<string, any>): KaraokeTrack | null => {
  const musicRid = String(row.MUSICRID || row.rid || "");
  const rid = musicRid.replace(/^MUSIC_/i, "").trim();
  if (!/^\d+$/.test(rid)) return null;
  const title = decodeEntities(row.SONGNAME || row.title || row.name || "");
  if (!title) return null;
  const artist = decodeEntities(row.ARTIST || row.artist || row.singer || "未知歌手");
  let mvVid: string | undefined;
  const info = row.mvpayinfo;
  if (info && typeof info === "object" && info.vid !== undefined && info.vid !== null) {
    const v = String(info.vid).trim();
    if (v && v !== "0") mvVid = v;
  } else if (row.vid && String(row.vid) !== "0") {
    mvVid = String(row.vid).trim();
  }
  const rawPic = decodeEntities(row.hts_MVPIC || row.MVPIC || row.web_albumpic_short || row.cover || "");
  const cover = rawPic
    ? /^https?:\/\//i.test(rawPic)
      ? rawPic
      : `https://img1.kuwo.cn/star/albumcover/${rawPic}`
    : undefined;
  const isAcc = isAccompanimentTitle(title);
  const mvFlag = row.MVFLAG === "1" || row.MVFLAG === 1;
  return {
    id: `kuwo-${rid}`,
    source: "kuwo",
    rid,
    title,
    artist,
    album: decodeEntities(row.ALBUM || row.album) || undefined,
    durationSec: Number(row.DURATION || row.duration || 0) || 0,
    cover,
    mvVid,
    hasMv: Boolean(mvVid) || mvFlag,
    isAccompaniment: isAcc,
    sourceLabel: isAcc ? "酷我伴奏" : "酷我",
  };
};

/** 解析酷我 r.s 单引号伪 JSON */
export const parseKuwoLoose = (text: string): Record<string, string>[] => {
  const start = text.indexOf("abslist");
  const body = start >= 0 ? text.slice(start) : text;
  const blocks = body.match(/\{[^{}]*\}/g) || [];
  const out: Record<string, string>[] = [];
  for (const block of blocks) {
    if (!/MUSICRID|SONGNAME/.test(block)) continue;
    const row: Record<string, string> = {};
    const re = /['"]?([A-Za-z_0-9]+)['"]?\s*:\s*'([^']*)'/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(block)) !== null) row[m[1]] = m[2];
    if (row.MUSICRID || row.SONGNAME) out.push(row);
  }
  return out;
};

/** 兼容 Maidong / junyao catalog.json：数组、{songs:[]}、{data:[]}、{tracks:[]} */
export const parseCatalogPayload = (payload: unknown): KaraokeTrack[] => {
  let list: any[] = [];
  if (Array.isArray(payload)) list = payload;
  else if (payload && typeof payload === "object") {
    const obj = payload as Record<string, unknown>;
    for (const key of ["songs", "tracks", "data", "list"]) {
      if (Array.isArray(obj[key])) {
        list = obj[key] as any[];
        break;
      }
    }
  }
  const seen = new Set<string>();
  const out: KaraokeTrack[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const title = decodeEntities(String(item.title || item.name || item.songName || "")).trim();
    if (!title) continue;
    const artist = decodeEntities(String(item.singer || item.artist || item.author || "未知歌手")).trim();
    const rawRid = String(item.kuwoRid || item.rid || "").replace(/^MUSIC_/i, "").trim();
    const rid = /^\d+$/.test(rawRid) ? rawRid : undefined;
    const directUrl =
      typeof item.url === "string" && /^https?:\/\//i.test(item.url) && !item.url.includes("/resolve")
        ? item.url
        : undefined;
    if (!rid && !directUrl && !item.id) continue;
    const vidRaw = item.vid || item.mvVid ? String(item.vid || item.mvVid) : "";
    const mvVid = vidRaw && vidRaw !== "0" ? vidRaw : undefined;
    const isAcc =
      item.kind === "accompaniment" ||
      item.type === "accompaniment" ||
      (item.isAccompaniment === true ? true : isAccompanimentTitle(title));
    const id = `catalog-${rid || directUrl || String(item.id || `${title}-${artist}`)}-${isAcc ? "acc" : "orig"}`;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      source: "catalog",
      rid,
      title: isAcc && !isAccompanimentTitle(title) ? `${title} (伴奏)` : title,
      artist,
      album: item.category || item.album ? String(item.category || item.album) : undefined,
      durationSec: Number(item.durationSec || item.duration || 0) || 0,
      cover: typeof item.cover === "string" && item.cover.startsWith("http") ? item.cover : undefined,
      mvVid,
      hasMv: Boolean(mvVid) || Boolean(item.hasMv) || (!isAcc && Boolean(rid)),
      isAccompaniment: isAcc,
      directUrl,
      sourceLabel: "卡拉OK曲库",
    });
  }
  return out;
};

export const searchCatalogTracks = (
  catalog: KaraokeTrack[],
  query: string,
  limit = 30
): KaraokeTrack[] => {
  const q = query.trim().toLowerCase();
  if (!q) return catalog.slice(0, limit);
  const terms = q.split(/\s+/).filter(Boolean);
  return catalog
    .filter((t) => {
      const hay = `${t.title} ${t.artist} ${t.album || ""}`.toLowerCase();
      return terms.every((term) => hay.includes(term));
    })
    .slice(0, limit);
};

/** 结果打分：伴奏模式优先「(伴奏)」并压 DJ/剪辑；MV 模式优先带 MV 的非伴奏原唱 */
export const scoreKaraokeResult = (
  track: KaraokeTrack,
  prefer: KaraokeMode | "search" = "accompaniment"
): number => {
  let score = 0;
  if (track.isAccompaniment) score += prefer === "accompaniment" ? 120 : prefer === "mv" ? -60 : 0;
  else score += prefer === "accompaniment" ? 10 : prefer === "mv" ? 80 : 0;

  if (prefer !== "accompaniment" && track.hasMv) score += 60;
  if (track.mvVid) score += 15;

  if (/DJ|Remix|remix|舞曲|慢摇|车载|加快|变速|片段|剪辑/i.test(track.title)) {
    score -= 90;
  }
  if (track.durationSec > 0 && track.durationSec < 70) score -= 60;
  if (track.durationSec >= 120) score += 8;
  if (track.directUrl) score += 20;
  if (track.rid) score += 10;
  return score;
};

const mapKuwoSearchJson = (json: unknown): KaraokeTrack[] => {
  const root = json as { abslist?: unknown } | null;
  if (!root || !Array.isArray(root.abslist)) return [];
  return root.abslist
    .map((row) => (row && typeof row === "object" ? normalizeKuwoRow(row as Record<string, any>) : null))
    .filter((t): t is KaraokeTrack => Boolean(t));
};

const searchKuwoPrimary = async (
  query: string,
  limit: number,
  fetchImpl?: FetchLike,
  signal?: any
): Promise<KaraokeTrack[]> => {
  const params =
    `vipver=1&client=kt&ft=music&cluster=0&strategy=2012&encoding=utf8` +
    `&rformat=json&mobi=1&issubtitle=1&show_copyright_off=1&pn=0&rn=${limit}&all=${encodeURIComponent(query)}`;
  const text = await fetchText(
    `https://${KARAOKE_KUWO_HOSTS.searchMain}/search/searchMusicBykeyWord?${params}`,
    kuwoWebHeaders(true),
    10000,
    fetchImpl,
    signal
  );
  return mapKuwoSearchJson(JSON.parse(text));
};

const searchKuwoBackup = async (
  query: string,
  limit: number,
  fetchImpl?: FetchLike,
  signal?: any
): Promise<KaraokeTrack[]> => {
  const url =
    `https://${KARAOKE_KUWO_HOSTS.searchBackup}/r.s?all=${encodeURIComponent(query)}` +
    `&ft=music&itemset=web_2013&client=kt&pn=0&rn=${limit}&rformat=json&encoding=utf8`;
  const text = await fetchText(url, kuwoWebHeaders(false), 9000, fetchImpl, signal);
  return parseKuwoLoose(text)
    .map((row) => normalizeKuwoRow(row))
    .filter((t): t is KaraokeTrack => Boolean(t));
};

/** 自定义兼容 Maidong / junyao 的 API 搜索：GET {base}/search?q=..&page=1 */
export const searchCustomKaraokeApi = async (
  apiBase: string,
  query: string,
  fetchImpl?: FetchLike
): Promise<KaraokeTrack[]> => {
  const base = apiBase.trim().replace(/\/+$/, "");
  if (!base || !/^https?:\/\//i.test(base)) return [];
  const text = await fetchText(
    `${base}/search?q=${encodeURIComponent(query)}&page=1`,
    { Accept: "application/json" },
    8000,
    fetchImpl
  );
  const json = JSON.parse(text);
  const list: any[] = Array.isArray(json) ? json : Array.isArray(json?.songs) ? json.songs : Array.isArray(json?.data) ? json.data : [];
  return list
    .map<KaraokeTrack | null>((item) => {
      const title = String(item?.title || item?.name || "").trim();
      if (!title || item?.id === undefined) return null;
      const idStr = String(item.id);
      const url = typeof item.url === "string" && /^https?:\/\//i.test(item.url) ? item.url : undefined;
      return {
        id: `api-${encodeURIComponent(idStr)}`,
        source: "api",
        title,
        artist: String(item.singer || item.artist || "未知歌手"),
        durationSec: Number(item.duration || 0) || 0,
        cover: typeof item.cover === "string" ? item.cover : undefined,
        hasMv: true,
        isAccompaniment: isAccompanimentTitle(title),
        directUrl: url,
        mvVid: undefined,
        rid: undefined,
        sourceLabel: "自定义曲源",
      } as KaraokeTrack;
    })
    .filter((t): t is KaraokeTrack => Boolean(t));
};

const resolveCustomApiUrl = async (
  apiBase: string,
  track: KaraokeTrack,
  quality: string,
  fetchImpl?: FetchLike
): Promise<string | null> => {
  if (track.directUrl) return track.directUrl;
  const rawId = track.id.replace(/^api-/, "");
  const id = (() => {
    try {
      return decodeURIComponent(rawId);
    } catch {
      return rawId;
    }
  })();
  const base = apiBase.trim().replace(/\/+$/, "");
  const text = await fetchText(
    `${base}/resolve?id=${encodeURIComponent(id)}&quality=${encodeURIComponent(quality)}`,
    { Accept: "application/json" },
    10000,
    fetchImpl
  );
  const json = JSON.parse(text) as { url?: string; data?: { url?: string } };
  const url = json?.url || json?.data?.url || "";
  return /^https?:\/\//i.test(url) ? url : null;
};

export interface KaraokeSearchResult {
  tracks: KaraokeTrack[];
  sources: string[];
  errors: string[];
  catalog: KaraokeTrack[];
}

export const searchKaraokeTracks = async (
  query: string,
  options: {
    limit?: number;
    prefer?: KaraokeMode | "search";
    fetchImpl?: FetchLike;
    signal?: any;
    customApiBase?: string;
  } = {}
): Promise<KaraokeSearchResult> => {
  const limit = options.limit ?? 40;
  const prefer = options.prefer ?? "accompaniment";
  await ensureKaraokeStateLoaded();
  const customApi = options.customApiBase !== undefined ? options.customApiBase : state.customApiBase;

  const errors: string[] = [];
  const sources: string[] = [];
  const collected: KaraokeTrack[] = [];

  const [primaryRes, catalogList] = await Promise.all([
    searchKuwoPrimary(query, Math.max(limit, 30), options.fetchImpl, options.signal)
      .then((rows) => ({ ok: true as const, rows }))
      .catch((err) => ({ ok: false as const, err: err instanceof Error ? err.message : String(err) })),
    getKaraokeCatalogTracks(options.fetchImpl),
  ]);

  if (primaryRes.ok) {
    if (primaryRes.rows.length > 0) {
      sources.push("酷我主曲库");
      collected.push(...primaryRes.rows);
    } else {
      errors.push("酷我主搜索无结果");
    }
  } else {
    errors.push(`酷我主搜索失败：${primaryRes.err}`);
  }

  // 主搜索失败或无结果时自动启用备用搜索源
  if (collected.length === 0 && !options.signal?.aborted) {
    try {
      const backup = await searchKuwoBackup(query, limit, options.fetchImpl, options.signal);
      if (backup.length > 0) {
        sources.push("酷我备用搜索");
        collected.push(...backup);
      }
    } catch (err) {
      errors.push(`酷我备用搜索失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // 本地/远程卡拉OK曲库命中合并
  const catalogHits = searchCatalogTracks(catalogList, query, limit);
  if (catalogHits.length > 0) {
    sources.push("卡拉OK曲库");
    for (const hit of catalogHits) {
      if (!collected.some((t) => t.id === hit.id)) collected.push(hit);
    }
  }

  // 自定义 API 源（可选）：超时不阻塞整体结果
  if (customApi && customApi.trim()) {
    try {
      const customRows = await searchCustomKaraokeApi(customApi, query, options.fetchImpl);
      if (customRows.length > 0) {
        sources.push("自定义曲源");
        collected.push(...customRows);
      }
    } catch (err) {
      errors.push(`自定义曲源失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const seenIds = new Set<string>();
  const deduped: KaraokeTrack[] = [];
  for (const t of collected) {
    const key = t.rid ? `rid-${t.rid}-${t.isAccompaniment}` : t.id;
    if (seenIds.has(key)) continue;
    seenIds.add(key);
    deduped.push(t);
  }
  deduped.sort((a, b) => scoreKaraokeResult(b, prefer) - scoreKaraokeResult(a, prefer));

  return {
    tracks: deduped.slice(0, limit),
    sources,
    errors,
    catalog: catalogList,
  };
};

// ── 曲库远程热更新与缓存兜底 ─────────────────────────────────────────────────

const fetchCatalogFromUrl = async (url: string, fetchImpl?: FetchLike): Promise<KaraokeTrack[]> => {
  const text = await fetchText(url, { Accept: "application/json, */*" }, 7500, fetchImpl);
  return parseCatalogPayload(JSON.parse(text));
};

export const getCachedKaraokeCatalog = (): KaraokeTrack[] =>
  catalogCache?.tracks?.length ? catalogCache.tracks : buildBuiltinKaraokeTracks(false);

/** 仅读取本地/缓存曲库（同步给首屏展示用；异步完整拉取走 getKaraokeCatalogTracks） */
export const getKaraokeCatalogTracks = async (fetchImpl?: FetchLike): Promise<KaraokeTrack[]> => {
  const res = await refreshKaraokeCatalog({ force: false, fetchImpl });
  return res.tracks;
};

export interface CatalogRefreshResult {
  tracks: KaraokeTrack[];
  origin: string;
  updatedAt: number;
  fromCache: boolean;
}

export const refreshKaraokeCatalog = async (
  opts: { force?: boolean; fetchImpl?: FetchLike; customUrl?: string } = {}
): Promise<CatalogRefreshResult> => {
  await ensureKaraokeStateLoaded();
  const now = Date.now();
  const effectiveCustom = (opts.customUrl !== undefined ? opts.customUrl : state.customCatalogUrl).trim();
  const cacheKey = effectiveCustom || "default";
  if (!opts.force && catalogCache && catalogCacheKey === cacheKey && now - catalogCache.fetchedAt < CATALOG_CACHE_TTL_MS) {
    return {
      tracks: catalogCache.tracks,
      origin: catalogCache.origin,
      updatedAt: catalogCache.fetchedAt,
      fromCache: true,
    };
  }

  const mirrorCandidates: string[] = [];
  if (effectiveCustom) mirrorCandidates.push(effectiveCustom);
  if (state.preferredCatalogUrl) mirrorCandidates.push(state.preferredCatalogUrl);
  for (const m of KARAOKE_CATALOG_MIRRORS) mirrorCandidates.push(m);
  const uniqueCandidates = Array.from(new Set(mirrorCandidates));
  const ordered = orderByHealth(uniqueCandidates, (u) => (u === effectiveCustom && effectiveCustom ? u : hostOf(u)));

  for (const url of ordered) {
    try {
      const tracks = await fetchCatalogFromUrl(url, opts.fetchImpl);
      const failKey = url === effectiveCustom && effectiveCustom ? url : hostOf(url);
      if (tracks.length === 0) {
        markKeyResult(failKey, false);
        continue;
      }
      markKeyResult(failKey, true);
      catalogCacheKey = cacheKey;
      catalogCache = { tracks, fetchedAt: now, origin: url };
      state.lastCatalogRefresh = now;
      if (KARAOKE_CATALOG_MIRRORS.includes(url)) state.preferredCatalogUrl = url;
      await persistState();
      await storageSet(STORAGE_CATALOG_KEY, JSON.stringify(catalogCache));
      return { tracks, origin: url, updatedAt: now, fromCache: false };
    } catch {
      markKeyResult(url === effectiveCustom && effectiveCustom ? url : hostOf(url), false);
    }
  }

  if (catalogCache && catalogCache.tracks.length > 0 && catalogCacheKey === cacheKey) {
    return {
      tracks: catalogCache.tracks,
      origin: catalogCache.origin,
      updatedAt: catalogCache.fetchedAt,
      fromCache: true,
    };
  }
  const builtin = buildBuiltinKaraokeTracks(false);
  catalogCacheKey = cacheKey;
  catalogCache = { tracks: builtin, fetchedAt: now, origin: "builtin-snapshot" };
  return { tracks: builtin, origin: "builtin-snapshot", updatedAt: now, fromCache: true };
};

export const getKaraokeSourceConfig = (): {
  customCatalogUrl: string;
  customApiBase: string;
  preferredCatalogUrl: string;
  lastHealthSummary: KaraokeSourceStatus | null;
  lastHealthCheck: number;
  lastCatalogRefresh: number;
} => ({
  customCatalogUrl: state.customCatalogUrl,
  customApiBase: state.customApiBase,
  preferredCatalogUrl: state.preferredCatalogUrl,
  lastHealthSummary: state.lastHealthSummary,
  lastHealthCheck: state.lastHealthCheck,
  lastCatalogRefresh: state.lastCatalogRefresh,
});

export const saveKaraokeSourceConfig = async (
  cfg: { customCatalogUrl?: string; customApiBase?: string }
): Promise<void> => {
  await ensureKaraokeStateLoaded();
  if (cfg.customCatalogUrl !== undefined) state.customCatalogUrl = cfg.customCatalogUrl.trim();
  if (cfg.customApiBase !== undefined) state.customApiBase = cfg.customApiBase.trim();
  await persistState();
};

// ── 伴奏与原唱 MV 取流 ───────────────────────────────────────────────────────

const extractJsonUrl = (text: string): string | null => {
  try {
    const root = JSON.parse(text) as { code?: number | string; data?: any };
    if (root.code !== undefined && String(root.code) !== "200") return null;
    const u = typeof root.data?.url === "string" ? root.data.url : "";
    return /^https?:\/\//i.test(u) ? toHttpsUrl(u) : null;
  } catch {
    return null;
  }
};

/** 伴奏/音频三层兜底并发取流，返回多个可用直链供播放器换线 */
export const resolveKuwoAudioUrls = async (
  ridInput: string,
  fetchImpl?: FetchLike
): Promise<string[]> => {
  const rid = ridInput.replace(/^MUSIC_/i, "").trim();
  if (!rid) return [];
  await ensureKaraokeStateLoaded();

  const clientTag = `kwplayer_ar_${KUWO_LEGACY_SIGN_VER.replace(/\./g, "")}_B_jiakong_vh.apk`;
  const endpoints = [
    {
      label: KARAOKE_KUWO_HOSTS.audioConvert,
      run: async (): Promise<string | null> => {
        const text = await fetchText(
          `https://${KARAOKE_KUWO_HOSTS.audioConvert}/anti.s?type=convert_url&format=mp3&response=url&rid=MUSIC_${encodeURIComponent(rid)}`,
          kuwoWebHeaders(false),
          8500,
          fetchImpl
        );
        const line = text.trim().split(/\r?\n/)[0]?.trim() || "";
        return /^https?:\/\//i.test(line) && !line.includes(" ") ? toHttpsUrl(line) : null;
      },
    },
    {
      label: KARAOKE_KUWO_HOSTS.audioNmobi,
      run: async (): Promise<string | null> => {
        const params =
          `br=&format=mp3&rid=${encodeURIComponent(rid)}&type=convert_url_with_sign` +
          `&source=${encodeURIComponent(clientTag)}&f=web`;
        const text = await fetchText(
          `https://${KARAOKE_KUWO_HOSTS.audioNmobi}/mobi.s?${params}`,
          kuwoMobileHeaders(),
          8500,
          fetchImpl
        );
        return extractJsonUrl(text);
      },
    },
    {
      label: KARAOKE_KUWO_HOSTS.playApi,
      run: async (): Promise<string | null> => {
        const text = await fetchText(
          `https://${KARAOKE_KUWO_HOSTS.playApi}/api/v1/www/music/playUrl?mid=${encodeURIComponent(rid)}&type=music&httpsStatus=1`,
          kuwoWebHeaders(true),
          8500,
          fetchImpl
        );
        return extractJsonUrl(text);
      },
    },
  ];

  const ordered = orderByHealth(endpoints, (e) => e.label);
  const results = await Promise.all(
    ordered.map(async (ep) => {
      try {
        const u = await ep.run();
        markKeyResult(ep.label, Boolean(u));
        return u;
      } catch {
        markKeyResult(ep.label, false);
        return null;
      }
    })
  );
  void persistState();
  const urls: string[] = [];
  for (const u of results) {
    if (u && !urls.includes(u)) urls.push(u);
  }
  return urls;
};

/** anymatch key=value 行文本解析（baiji-music parseKuwoMvResponse 同款协议） */
export const parseKuwoKvResponse = (body: string): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const rawLine of body.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || !line.includes("=")) continue;
    const idx = line.indexOf("=");
    const k = line.slice(0, idx).trim();
    const v = line.slice(idx + 1).trim();
    if (k) out[k] = v;
  }
  return out;
};

/** 原唱 MV 双通道取流：legacy playUrl(type=mv) + anymatch get_url_by_vid */
export const resolveKuwoMvUrls = async (
  ridInput: string,
  vid?: string,
  fetchImpl?: FetchLike
): Promise<string[]> => {
  const rid = ridInput.replace(/^MUSIC_/i, "").trim();
  if (!rid && !vid) return [];
  await ensureKaraokeStateLoaded();

  const endpoints: { label: string; run: () => Promise<string | null> }[] = [];

  if (vid && vid.trim() && vid.trim() !== "0") {
    endpoints.push({
      label: KARAOKE_KUWO_HOSTS.mvAnymatch,
      run: async () => {
        const queryPairs: [string, string][] = [
          ["f", "web"],
          ["prod", `kwplayer_ar_${KUWO_ANDROID_CLIENT_VER}`],
          ["corp", "kuwo"],
          ["newver", "3"],
          ["vipver", KUWO_ANDROID_CLIENT_VER],
          ["source", `kwplayer_ar_${KUWO_ANDROID_CLIENT_VER}_40.apk`],
          ["p2p", "1"],
          ["approval", "false"],
          ["allpay", "1"],
          ["notrace", "0"],
          ["vipMode", "0"],
          ["type", "get_url_by_vid"],
          ["vid", vid.trim()],
          ["quality", "MP4HV"],
          ["secureScreen", "1"],
          ["short_mv", "1"],
          ["p2pid", "1"],
          ["h265", "1"],
        ];
        const params = queryPairs.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&");
        const text = await fetchText(
          `https://${KARAOKE_KUWO_HOSTS.mvAnymatch}/mobi.s?${params}`,
          kuwoMobileHeaders(),
          8500,
          fetchImpl
        );
        const kv = parseKuwoKvResponse(text);
        const u = kv.url || "";
        return /^https?:\/\//i.test(u) ? toHttpsUrl(u) : null;
      },
    });
  }

  if (rid) {
    endpoints.push({
      label: KARAOKE_KUWO_HOSTS.playApi,
      run: async () => {
        const text = await fetchText(
          `https://${KARAOKE_KUWO_HOSTS.playApi}/api/v1/www/music/playUrl?mid=${encodeURIComponent(rid)}&type=mv&httpsStatus=1`,
          kuwoWebHeaders(true),
          8500,
          fetchImpl
        );
        return extractJsonUrl(text);
      },
    });
  }

  const ordered = orderByHealth(endpoints, (e) => e.label);
  const results = await Promise.all(
    ordered.map(async (ep) => {
      try {
        const u = await ep.run();
        // MV 返回 -1001 表示单曲 MV 下线，不是接口故障：区分单曲下线与 Host 不可用
        markKeyResult(ep.label, Boolean(u));
        return u;
      } catch {
        markKeyResult(ep.label, false);
        return null;
      }
    })
  );
  void persistState();
  const urls: string[] = [];
  for (const u of results) {
    if (u && !urls.includes(u)) urls.push(u);
  }
  return urls;
};

/** 按目标模式把曲目归一化为对应版本：切原唱 MV 时把伴奏 rid 换成原唱 rid，切伴奏时优先专用伴奏 rid */
export const resolveTrackForMode = async (
  track: KaraokeTrack,
  mode: KaraokeMode,
  fetchImpl?: FetchLike
): Promise<KaraokeTrack> => {
  const cleanTitle = cleanKaraokeTitle(track.title);
  if (mode === "accompaniment") {
    if (track.isAccompaniment && track.rid) return track;
    return findAccompanimentForTrack({ ...track, title: cleanTitle }, fetchImpl);
  }
  if (!track.isAccompaniment) return track;
  // 伴奏曲目切原唱 MV：现搜原唱曲目拿 MV 与 vid
  try {
    const rows = await searchKuwoPrimary(`${cleanTitle} ${track.artist}`.trim(), 20, fetchImpl);
    const candidates = rows
      .filter((r) => !r.isAccompaniment)
      .map((r) => {
        let bonus = 0;
        if (cleanKaraokeTitle(r.title) === cleanTitle) bonus += 80;
        if (r.artist.includes(track.artist) || track.artist.includes(r.artist)) bonus += 60;
        if (r.mvVid) bonus += 40;
        return { r, score: scoreKaraokeResult(r, "mv") + bonus };
      })
      .sort((a, b) => b.score - a.score);
    if (candidates.length > 0) return candidates[0].r;
  } catch {
    // 搜索失败则用原 rid 尝试
  }
  return { ...track, title: cleanTitle, isAccompaniment: false };
};

/** 统一播放解析：MV 失败自动退伴奏；伴奏曲目无 rid 时用自定义 API / directUrl */
export const resolveKaraokePlayable = async (
  inputTrack: KaraokeTrack,
  mode: KaraokeMode,
  fetchImpl?: FetchLike
): Promise<KaraokePlayable> => {
  const headers = getKaraokePlaybackHeaders();
  const track = await resolveTrackForMode(inputTrack, mode, fetchImpl);

  if (mode === "mv") {
    if (track.source === "api") {
      const cfgBase = state.customApiBase;
      try {
        const u = track.directUrl || (cfgBase ? await resolveCustomApiUrl(cfgBase, track, "mv", fetchImpl) : null);
        if (u) return { kind: "video", mode: "mv", urls: [u], headers, track };
      } catch {
        // 继续尝试 Kuwo 兜底
      }
    }
    if (track.directUrl && !track.isAccompaniment) {
      return { kind: "video", mode: "mv", urls: [track.directUrl], headers, track };
    }
    if (track.rid) {
      const mvUrls = await resolveKuwoMvUrls(track.rid, track.mvVid, fetchImpl);
      if (mvUrls.length > 0) {
        return { kind: "video", mode: "mv", urls: mvUrls, headers, track };
      }
    }
    // MV 已下线或获取失败：自动降级伴奏并给出明确原因
    const fallbackTrack = inputTrack.rid === track.rid ? track : await resolveTrackForMode(inputTrack, "accompaniment", fetchImpl);
    const audioUrls = await resolveKaraokeAudioCandidates(fallbackTrack, fetchImpl);
    if (audioUrls.length > 0) {
      return {
        kind: "audio",
        mode: "accompaniment",
        urls: audioUrls,
        headers,
        track: { ...fallbackTrack, isAccompaniment: true },
        fallbackReason: "该曲 MV 已下线或暂无可用 MV，已自动切换伴奏 K 歌模式",
      };
    }
    throw new Error("该歌曲的 MV 与伴奏源均暂不可用，请尝试其它曲目");
  }

  const audioUrls = await resolveKaraokeAudioCandidates(track, fetchImpl);
  if (audioUrls.length === 0) {
    throw new Error("伴奏取流暂时失败，请稍后重试或换一首歌曲");
  }
  return { kind: "audio", mode: "accompaniment", urls: audioUrls, headers, track };
};

const resolveKaraokeAudioCandidates = async (
  track: KaraokeTrack,
  fetchImpl?: FetchLike
): Promise<string[]> => {
  const urls: string[] = [];
  if (track.directUrl) urls.push(track.directUrl);
  if (track.rid) {
    const kwUrls = await resolveKuwoAudioUrls(track.rid, fetchImpl);
    for (const u of kwUrls) if (!urls.includes(u)) urls.push(u);
  }
  if (urls.length === 0 && track.source === "api" && state.customApiBase) {
    try {
      const u = await resolveCustomApiUrl(state.customApiBase, track, "320k", fetchImpl);
      if (u) urls.push(u);
    } catch {
      // 忽略
    }
  }
  return urls;
};

/** 把原唱曲目转为对应的伴奏曲目（用于 KTV 内一键「切伴奏」） */
export const findAccompanimentForTrack = async (
  track: KaraokeTrack,
  fetchImpl?: FetchLike
): Promise<KaraokeTrack> => {
  const cleanTitle = cleanKaraokeTitle(track.title);
  const seed = BUILTIN_KARAOKE_SEEDS.find((s) => cleanTitle.includes(s.title) && track.artist.includes(s.artist));
  if (seed?.accRid) {
    return {
      ...track,
      id: `kuwo-${seed.accRid}`,
      rid: seed.accRid,
      title: `${cleanTitle} (伴奏)`,
      mvVid: undefined,
      isAccompaniment: true,
      hasMv: false,
      directUrl: undefined,
      sourceLabel: "内置伴奏",
    };
  }
  try {
    const found = await searchKuwoPrimary(`${cleanTitle} ${track.artist} 伴奏`, 15, fetchImpl);
    const best = found
      .filter((t) => t.isAccompaniment)
      .sort((a, b) => scoreKaraokeResult(b, "accompaniment") - scoreKaraokeResult(a, "accompaniment"))[0];
    if (best) return best;
  } catch {
    // 下面统一兜底
  }
  // 找不到专用伴奏 rid 时，仍可用原曲 rid 尝试取伴奏音轨（部分酷我曲目的 rid 音轨即伴奏）
  return {
    ...track,
    title: `${cleanTitle} (伴奏)`,
    isAccompaniment: true,
  };
};

// ── 滚动 LRC 歌词（酷我主通道 + 网易云兜底） ─────────────────────────────────

const formatLrcTimestamp = (sec: number): string => {
  const safe = Math.max(0, sec);
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  const whole = Math.floor(s);
  const cs = Math.floor((s - whole) * 100 + 1e-6);
  return `${String(m).padStart(2, "0")}:${String(whole).padStart(2, "0")}.${String(cs).padStart(2, "0")}`;
};

export const parseLrc = (lrc: string): LrcLine[] => {
  if (!lrc) return [];
  const out: LrcLine[] = [];
  for (const rawLine of lrc.split(/\r?\n/)) {
    const matches = Array.from(rawLine.matchAll(/\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g));
    if (matches.length === 0) continue;
    const text = rawLine.replace(/\[[^\]]*\]/g, "").trim();
    if (!text || /^(ti|ar|al|by|offset|length):/i.test(text)) continue;
    for (const m of matches) {
      const min = Number(m[1]);
      const sec = Number(m[2]);
      let frac = m[3] || "0";
      if (frac.length === 3) frac = frac.slice(0, 2);
      const fraction = Number(frac) / 100;
      out.push({ timeMs: Math.round((min * 60 + sec + fraction) * 1000), text });
    }
  }
  out.sort((a, b) => a.timeMs - b.timeMs);
  return out;
};

const lrcFromKuwoList = (list: { lineLyric?: string; time?: string }[]): string => {
  const lines: string[] = [];
  for (const item of list) {
    const lyric = (item.lineLyric || "").trim();
    const t = Number(item.time);
    if (!lyric || /暂无字幕|暂无歌词/.test(lyric) || !Number.isFinite(t)) continue;
    lines.push(`[${formatLrcTimestamp(t)}]${lyric}`);
  }
  return lines.join("\n");
};

const fetchKuwoLrc = async (rid: string, fetchImpl?: FetchLike): Promise<string> => {
  const url = `https://${KARAOKE_KUWO_HOSTS.lyric}/newh5/singles/songinfoandlrc?musicId=${encodeURIComponent(rid)}`;
  const headers: Record<string, string> = isKaraokeWebBrowser()
    ? { Accept: "application/json" }
    : { Accept: "application/json", Referer: "https://www.kuwo.cn/", "User-Agent": KUWO_WEB_UA };
  const text = await fetchText(url, headers, 7000, fetchImpl);
  const json = JSON.parse(text) as { data?: { lrclist?: { lineLyric?: string; time?: string }[] } | null };
  const list = json?.data?.lrclist;
  if (!Array.isArray(list) || list.length === 0) return "";
  return lrcFromKuwoList(list);
};

const fetchNetEaseLyricText = async (query: string, fetchImpl?: FetchLike): Promise<string> => {
  const clean = cleanKaraokeTitle(query);
  const headers: Record<string, string> = isKaraokeWebBrowser()
    ? { Accept: "application/json" }
    : { Accept: "application/json", Referer: "https://music.163.com/", "User-Agent": KUWO_WEB_UA };
  const searchText = await fetchText(
    `https://music.163.com/api/search/get/web?s=${encodeURIComponent(clean)}&type=1&limit=5`,
    headers,
    7000,
    fetchImpl
  );
  const songs = (JSON.parse(searchText) as { result?: { songs?: { id: number }[] } })?.result?.songs || [];
  for (const song of songs.slice(0, 3)) {
    try {
      const lyricJson = await fetchText(
        `https://music.163.com/api/song/lyric?id=${song.id}&lv=1&kv=1&tv=-1`,
        headers,
        6000,
        fetchImpl
      );
      const lrc = (JSON.parse(lyricJson) as { lrc?: { lyric?: string } })?.lrc?.lyric || "";
      if (parseLrc(lrc).length >= 3) return lrc;
    } catch {
      // 下一首候选
    }
  }
  return "";
};

export interface KaraokeLyricsResult {
  lrc: string;
  lines: LrcLine[];
  source: "kuwo" | "netease" | "none";
}

export const fetchKaraokeLyrics = async (
  track: KaraokeTrack,
  fetchImpl?: FetchLike
): Promise<KaraokeLyricsResult> => {
  if (track.rid) {
    try {
      const lrc = await fetchKuwoLrc(track.rid, fetchImpl);
      const lines = parseLrc(lrc);
      if (lines.length >= 3) return { lrc, lines, source: "kuwo" };
    } catch {
      // 走网易云兜底
    }
  }
  // 伴奏 rid 常常没有歌词：用干净歌名 + 歌手搜原唱 LRC
  try {
    const query = `${cleanKaraokeTitle(track.title)} ${track.artist}`.trim();
    const lrc = await fetchNetEaseLyricText(query, fetchImpl);
    const lines = parseLrc(lrc);
    if (lines.length >= 3) return { lrc, lines, source: "netease" };
  } catch {
    // 无歌词不影响播放
  }
  return { lrc: "", lines: [], source: "none" };
};

// ── 源健康定期检测与自动维护 ─────────────────────────────────────────────────

const defaultStatus = (): KaraokeSourceStatus => ({
  healthy: true,
  searchOk: true,
  audioOk: true,
  mvOk: true,
  catalogOk: true,
  checkedAt: 0,
  label: "源检测中…",
  failing: [],
});

export const getKaraokeSourceStatus = (): KaraokeSourceStatus =>
  state.lastHealthSummary || defaultStatus();

export const checkKaraokeSourceHealth = async (
  opts: { force?: boolean; fetchImpl?: FetchLike } = {}
): Promise<KaraokeSourceStatus> => {
  await ensureKaraokeStateLoaded();
  const now = Date.now();
  if (!opts.force && state.lastHealthSummary && now - state.lastHealthCheck < HEALTH_INTERVAL_MS) {
    return state.lastHealthSummary;
  }

  const audioProbeRid = "504612977";
  const mvProbeRid = "157908";

  const probeSearch = async (): Promise<boolean> => {
    try {
      const rows = await searchKuwoPrimary("稻香 伴奏", 3, opts.fetchImpl);
      if (rows.length > 0) {
        markKeyResult(KARAOKE_KUWO_HOSTS.searchMain, true);
        return true;
      }
    } catch {
      markKeyResult(KARAOKE_KUWO_HOSTS.searchMain, false);
    }
    try {
      const rows = await searchKuwoBackup("稻香 伴奏", 3, opts.fetchImpl);
      if (rows.length > 0) {
        markKeyResult(KARAOKE_KUWO_HOSTS.searchBackup, true);
        return true;
      }
    } catch {
      markKeyResult(KARAOKE_KUWO_HOSTS.searchBackup, false);
    }
    return false;
  };

  const probeAudio = async (): Promise<boolean> => {
    try {
      const urls = await resolveKuwoAudioUrls(audioProbeRid, opts.fetchImpl);
      return urls.length > 0;
    } catch {
      return false;
    }
  };

  const probeMv = async (): Promise<boolean> => {
    try {
      const urls = await resolveKuwoMvUrls(mvProbeRid, undefined, opts.fetchImpl);
      return urls.length > 0;
    } catch {
      return false;
    }
  };

  const probeCatalog = async (): Promise<boolean> => {
    const ordered = orderByHealth(KARAOKE_CATALOG_MIRRORS, (u) => hostOf(u));
    for (const url of ordered) {
      try {
        const tracks = await fetchCatalogFromUrl(url, opts.fetchImpl);
        if (tracks.length > 0) {
          markKeyResult(hostOf(url), true);
          if (state.preferredCatalogUrl !== url) {
            state.preferredCatalogUrl = url;
          }
          return true;
        }
      } catch {
        markKeyResult(hostOf(url), false);
      }
    }
    return false;
  };

  const [searchOk, audioOk, mvOk, catalogOk] = await Promise.all([
    probeSearch(),
    probeAudio(),
    probeMv(),
    probeCatalog(),
  ]);

  const failing: string[] = [];
  if (!searchOk) failing.push("搜索源");
  if (!audioOk) failing.push("伴奏取流源");
  if (!mvOk) failing.push("MV 取流源");
  if (!catalogOk) failing.push("远程曲库镜像（已用内置快照/缓存兜底）");

  let label = "曲源正常 · 伴奏与 MV 通道可用";
  if (searchOk && audioOk && (!mvOk || !catalogOk)) {
    label = mvOk
      ? "伴奏与 MV 可用 · 远程曲库镜像部分异常（自动切换备用/缓存）"
      : "伴奏可用 · 部分 MV 源波动（MV 失败自动退伴奏）";
  } else if (searchOk && !audioOk) {
    label = "搜索正常 · 音频取流源异常（失败节点已自动冷却）";
  } else if (!searchOk && audioOk) {
    label = "主搜索异常 · 已启用备用搜索与内置卡拉OK曲库";
  } else if (!searchOk && !audioOk) {
    label = "在线主曲源暂不可用 · 已启用本地曲库与缓存兜底，将自动重试恢复";
  }

  const status: KaraokeSourceStatus = {
    healthy: searchOk && audioOk && mvOk,
    searchOk,
    audioOk,
    mvOk,
    catalogOk,
    checkedAt: now,
    label,
    failing,
  };
  state.lastHealthCheck = now;
  state.lastHealthSummary = status;
  await persistState();
  return status;
};
