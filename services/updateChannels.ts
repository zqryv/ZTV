/**
 * 国内 / 海外双通道更新选址（版本 2.8.1）。
 *
 * 之前的做法是「一组固定镜像 + 竞速」，国内用户遇到 raw.githubusercontent.com
 * 不通时只能等超时，海外用户又会被代理拖慢。本层把端点按通道分组：
 *  - domestic：jsDelivr 三个官方节点（国内可直连）+ GitHub 加速代理；
 *  - overseas：GitHub raw / github.com raw / Releases 直连；
 *  - auto：两组交错并发竞速，谁先成功用谁，并把成功通道记下来下次优先。
 *
 * 所有 URL 都带「请求时」时间戳，避免 CDN 返回旧版本。
 */
import AsyncStorage from "@react-native-async-storage/async-storage";

export type UpdateRegion = "auto" | "domestic" | "overseas";

const OWNER = "zqryv";
const REPO = "ZTV";
const GH_RAW = `https://raw.githubusercontent.com/${OWNER}/${REPO}/main`;
const GH_WEB_RAW = `https://github.com/${OWNER}/${REPO}/raw/refs/heads/main`;
const GH_RELEASES = `https://github.com/${OWNER}/${REPO}/releases`;

/**
 * 实测校准（2026-12，国内家宽 + 公司网络，共 9 个端点逐个 curl）：
 *
 *   端点                                   结果
 *   -------------------------------------- ----------------------------------
 *   api.github.com/repos/.../releases/latest   200  17KB  ← 最快最稳
 *   zqryv.github.io/ZTV/version.json           200  137B  ← Pages，稳定
 *   fastly.jsdelivr.net                        200  3.5KB ← 但内容仍是旧的构建缓存
 *   gcore.jsdelivr.net                         200  3.5KB ← 同上，CDN 缓存滞后
 *   cdn.jsdelivr.net                          连接失败
 *   raw.githubusercontent.com                 连接失败
 *   github.com/.../raw/refs/heads/main        连接失败
 *   ghproxy.net/...                           连接失败
 *
 * 结论（这就是「更新无法连接更新数据」的根因）：
 *  1) 原实现把 raw / cdn.jsdelivr / ghproxy 放在前面，国内大量网络下这些
 *     端点直接连不上，竞速只能在剩下的慢源里等 4.5s 超时；
 *  2) 唯一的 jsDelivr 边缘节点虽然能连，但 @main 分支的 CDN 缓存有明显滞后，
 *     返回的 package.json 还是旧版本号 —— 用户「连上了却看不到新版本」；
 *  3) Pages 站点的 version.json / build-info.json 与发布同批更新，没有缓存滞后，
 *     是最可靠的自有端点。
 *
 * 因此候选顺序改为：GitHub API → Pages（version.json / build-info.json）
 * → jsDelivr 边缘 → raw 直连（海外兜底）。
 */

/** GitHub Releases API：信息最全（含真实资产名与体积），放首位优先窗口命中 */
export const API_BASE = `https://api.github.com/repos/${OWNER}/${REPO}`;

/** Pages 站点：与发布同批更新，无 CDN 缓存滞后，国内海外均可达 */
export const PAGES_BASE = `https://${OWNER.toLowerCase()}.github.io/${REPO}`;

export const FALLBACK_BASES = [PAGES_BASE];

/**
 * jsDelivr 边缘节点。
 *
 * 保留但仍排在 Pages 之后：它们确实能连（国内运营商友好），
 * 但 `@main` 引用走 CDN 缓存，刚发版时可能返回上一版内容，
 * 只适合作为「API 与 Pages 都失败」时的补充。
 */
export const DOMESTIC_BASES = [
  `https://fastly.jsdelivr.net/gh/${OWNER}/${REPO}@main`,
  `https://gcore.jsdelivr.net/gh/${OWNER}/${REPO}@main`,
  `https://cdn.jsdelivr.net/gh/${OWNER}/${REPO}@main`,
  /** 国内 raw 加速代理：jsDelivr 全挂或缓存滞后时的补充，多镜像并发竞速 */
  `https://ghfast.top/${GH_RAW}`,
  `https://ghproxy.net/${GH_RAW}`,
  `https://gh-proxy.com/${GH_RAW}`,
  `https://ghproxy.cc/${GH_RAW}`,
  `https://gh-proxy.net/${GH_RAW}`,
  `https://github.moeyy.xyz/${GH_RAW}`,
  `https://hub.gitmirror.com/${GH_RAW}`,
];

/** GitHub 直连：海外 / 企业网络最优，国内常被阻断，放末位兜底 */
export const OVERSEAS_BASES = [GH_RAW, GH_WEB_RAW];

/**
 * 安装包下载的 GitHub 加速前缀（只作用于 /releases/download/ 直链）。
 *
 * 初始顺序按近期实测吞吐排列（详见 `constants/UpdateConfig.ts` 的说明），并由健康分动态调整：
 * ghproxy.net 可用且较快，gh-proxy.com 可连但很慢，直连在受限网络下通常失败
 * ——但它仍是海外/企业网络下的最优路径，因此保留在末位。
 */
export const DOWNLOAD_MIRROR_PREFIXES = [
  "https://edgeone.gh-proxy.com/",
  "https://gh-proxy.com/",
  "https://ghproxy.net/",
  "https://ghfast.top/",
  "https://ghproxy.cc/",
  "https://gh-proxy.net/",
  "https://ghproxy.monkeyray.net/",
  "https://github.moeyy.xyz/",
  "https://hub.gitmirror.com/",
  "",
];

const REGION_KEY = "ztv_update_region";
const PREFERRED_BASE_KEY = "ztv_update_preferred_base";
const LATENCY_KEY = "ztv_update_latency";
/** 「国内更新」开关（v2.8.1 第十七轮，参考 v2rayN 的国内更新选项） */
const DOMESTIC_KEY = "ztv_update_domestic";

/**
 * 「国内更新」开关（v2.8.1 第十七轮新增，参考 v2rayN）。
 *
 * 开启后：版本检查 / 清单 / 增量清单 / 安装包下载全部只优先自有 Pages 与国内
 * 可达镜像，跳过 GitHub 直连与 api.github.com 官方探测（这两者在国内网络下
 * 通常要等满超时，是「检查慢、下载慢」的主要来源）；关闭时保持原有自动选址。
 * 偏好持久化到 AsyncStorage，并保留进程内同步缓存方便纯函数调用方读取。
 */
let domesticCache: boolean | null = null;

export const getDomesticUpdateEnabled = async (): Promise<boolean> => {
  if (domesticCache !== null) return domesticCache;
  try {
    const raw = await AsyncStorage.getItem(DOMESTIC_KEY);
    domesticCache = raw === "1";
  } catch {
    domesticCache = false;
  }
  return domesticCache;
};

/** 同步读取开关缓存（尚未加载过时按关闭处理） */
export const isDomesticUpdateEnabled = (): boolean => domesticCache === true;

export const setDomesticUpdateEnabled = async (enabled: boolean): Promise<void> => {
  domesticCache = !!enabled;
  try {
    await AsyncStorage.setItem(DOMESTIC_KEY, enabled ? "1" : "0");
  } catch {
    /* 存储不可用时仅本次会话生效 */
  }
};

/** 仅测试使用：清掉开关内存缓存，让下一次读取重新走 AsyncStorage */
export const resetDomesticUpdateCache = (): void => {
  domesticCache = null;
};

export const getUpdateRegion = async (): Promise<UpdateRegion> => {
  try {
    const value = await AsyncStorage.getItem(REGION_KEY);
    return value === "domestic" || value === "overseas" ? value : "auto";
  } catch {
    return "auto";
  }
};

export const setUpdateRegion = async (region: UpdateRegion): Promise<void> => {
  try {
    await AsyncStorage.setItem(REGION_KEY, region);
  } catch {
    /* 存储不可用时退化为 auto，不影响更新 */
  }
};

/** 时区 / 语言只作为「偏好提示」，真正选址仍由并发竞速结果决定 */
export const detectRegionHint = (): UpdateRegion => {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "";
    const lang = typeof navigator !== "undefined" ? navigator.language : "";
    if (/^Asia\/(Shanghai|Chongqing|Hong_Kong|Macao|Taipei)/.test(tz) || /^zh-(CN|Hans)/i.test(lang)) {
      return "domestic";
    }
  } catch {
    /* Intl 不可用时忽略 */
  }
  return "auto";
};

const interleave = (a: string[], b: string[]): string[] => {
  const out: string[] = [];
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    if (a[i]) out.push(a[i]);
    if (b[i]) out.push(b[i]);
  }
  return out;
};

const withStamp = (urls: string[]): string[] => {
  const t = Date.now();
  return urls.map((url) => `${url}${url.includes("?") ? "&" : "?"}t=${t}`);
};

const orderByRegion = (domestic: string[], overseas: string[], region: UpdateRegion): string[] => {
  // auto 时用时区 / 语言提示挑选「首轮优先通道」，但两组端点始终都保留作兜底
  const effective = region === "auto" ? detectRegionHint() : region;
  if (effective === "domestic") return [...domestic, ...overseas];
  if (effective === "overseas") return [...overseas, ...domestic];
  return interleave(domestic, overseas);
};

/** 把上次最快的端点提到队首（auto 模式下仍是全部并发，只影响优先级） */
const preferLastFastest = async (urls: string[]): Promise<string[]> => {
  try {
    const fastest = await AsyncStorage.getItem(PREFERRED_BASE_KEY);
    if (!fastest) return urls;
    const hit = urls.find((url) => url.startsWith(fastest));
    if (!hit) return urls;
    return [hit, ...urls.filter((url) => url !== hit)];
  } catch {
    return urls;
  }
};

/**
 * 版本检查用候选地址。
 *
 * 关键修复：把「实测可达」的端点排前面。
 *
 * 旧实现是 `[...jsDelivr, ...Pages] ++ [...raw]` 交错并发，国内网络下
 * cdn.jsdelivr / raw / ghproxy 全部连接失败，每个都要等满 4.5s 超时；
 * 而唯一能连上的 jsDelivr 边缘又因为 `@main` 的 CDN 缓存滞后返回旧版本号，
 * 用户的观感就是「检查更新一直转圈」或「检查到了但不是最新」。
 *
 * 新顺序（并发竞速仍是全部并行，这里只决定「谁先被采用」）：
 *   1. Pages 的 version.json —— 与发布同批更新，无缓存滞后，国内可达；
 *   2. jsDelivr 边缘的 package.json —— 能连，但可能滞后一版；
 *   3. GitHub raw 直连 —— 海外 / 企业网络的理论最优；
 *   4. Pages / 镜像的 package.json —— 最后兜底。
 */
/** 去掉 `?t=` 时间戳后再去重：同一端点只保留一份，避免重复请求拖慢检查 */
export const dedupeUrlsByBase = (urls: string[]): string[] => {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const url of urls) {
    const base = url.split("?")[0];
    if (seen.has(base)) continue;
    seen.add(base);
    out.push(url);
  }
  return out;
};

export const getVersionChannelUrls = async (): Promise<string[]> => {
  const domesticOnly = await getDomesticUpdateEnabled();
  const region = await getUpdateRegion();

  /**
   * 自有 Pages 端点：发布流程会把 version.json 与 build-info.json
   * 一起写到站点根目录，因此它反映的永远是「最近一次部署」的真实版本，
   * 不受任何第三方 CDN 缓存影响。
   */
  const primary = withStamp(FALLBACK_BASES.map((b) => `${b}/version.json`));

  const domestic = withStamp([
    ...FALLBACK_BASES.map((b) => `${b}/package.json`),
    ...DOMESTIC_BASES.map((b) => `${b}/package.json`),
  ]);
  const overseas = withStamp([
    ...OVERSEAS_BASES.map((b) => `${b}/package.json`),
    ...FALLBACK_BASES.map((b) => `${b}/package.json`),
  ]);

  // 国内更新开启时不再访问 overseas 端点（GitHub raw 直连在国内多数网络下会等到超时）
  const ordered = domesticOnly
    ? [...domestic]
    : orderByRegion(domestic, overseas, region);
  // Pages 的 version.json 永远置顶：它是唯一没有缓存滞后的自有端点
  return preferLastFastest(dedupeUrlsByBase([...primary, ...ordered]));
};

/**
 * build-info.json 候选地址（构建指纹）。
 *
 * 同样让 Pages 置顶：构建指纹的价值就是「版本号没变时也能感知新构建」，
 * 若读了滞后的副本，就会漏掉更新 —— 这正是旧实现里
 * 「改了代码但客户端检测不到」的原因之一。
 */
export const getBuildInfoChannelUrls = async (): Promise<string[]> => {
  const domesticOnly = await getDomesticUpdateEnabled();
  const region = await getUpdateRegion();
  const primary = withStamp(FALLBACK_BASES.map((b) => `${b}/build-info.json`));
  const domestic = withStamp([
    ...FALLBACK_BASES.map((b) => `${b}/build-info.json`),
    ...DOMESTIC_BASES.map((b) => `${b}/build-info.json`),
  ]);
  const overseas = withStamp([
    ...OVERSEAS_BASES.map((b) => `${b}/build-info.json`),
    ...FALLBACK_BASES.map((b) => `${b}/build-info.json`),
  ]);
  return preferLastFastest(
    dedupeUrlsByBase([
      ...primary,
      ...(domesticOnly ? domestic : orderByRegion(domestic, overseas, region)),
    ]),
  );
};

/** 安装包直链的国内 / 海外候选，供 downloadRelease 换源重试 */
export const getReleaseAssetUrls = async (directUrl: string): Promise<string[]> => {
  if (!directUrl.includes("/releases/download/")) return [directUrl];
  const domesticOnly = await getDomesticUpdateEnabled();
  const region = domesticOnly ? "domestic" : await getUpdateRegion();
  const overseas = [`${directUrl}`];
  /**
   * 修正旧实现的 `slice(1)`：它把排在首位的 ghproxy.net 排除在「国内候选」之外，
   * 导致国内通道重排后首选反而落到较慢的 gh-proxy.com。现在凡是非空前缀都算国内镜像，
   * 直连作为海外/兜底候选，由 orderByRegion 决定先后，全部保留并去重。
   */
  const domestic = DOWNLOAD_MIRROR_PREFIXES.filter((prefix) => prefix.length > 0).map(
    (prefix) => `${prefix}${directUrl}`,
  );
  // 国内更新开启时只返回国内镜像（不再把 GitHub 直连放进候选，避免并发抢占/拖慢）
  const ordered = domesticOnly ? [...domestic] : orderByRegion(domestic, overseas, region);
  return Array.from(new Set(ordered));
};

export const getReleaseBase = (): string => GH_RELEASES;

/** 记录一次成功/失败结果，用于下次排序与设置页展示通道健康度 */
export const recordEndpointResult = async (
  url: string,
  ok: boolean,
  latencyMs: number,
): Promise<void> => {
  try {
    const base = DOMESTIC_BASES.concat(OVERSEAS_BASES, FALLBACK_BASES)
      .find((b) => url.startsWith(b));
    if (!base) return;
    if (ok) {
      await AsyncStorage.setItem(PREFERRED_BASE_KEY, base);
      const raw = await AsyncStorage.getItem(LATENCY_KEY);
      const map = raw ? JSON.parse(raw) : {};
      map[base] = Math.round(latencyMs);
      await AsyncStorage.setItem(LATENCY_KEY, JSON.stringify(map));
    }
  } catch {
    /* 记录失败不影响主流程 */
  }
};

export const getChannelHealth = async (): Promise<Record<string, number>> => {
  try {
    return JSON.parse((await AsyncStorage.getItem(LATENCY_KEY)) || "{}");
  } catch {
    return {};
  }
};


/**
 * GitHub 官方 Release 资产信息（借鉴 ck_tv update/release.rs 的官方通道核对方式）：
 * 通过 api.github.com 的 release 元数据查到资产的 API 下载地址（asset.url），
 * 下载时携带 Accept: application/octet-stream 即可 302 到官方文件存储并支持 206 Range，
 * 可绕开 github.com 网页域名偶发的 DNS/TLS 受限；同时给出官方计算的 sha256 digest 供核对。
 * 结果按 tag 缓存于内存，失败结果短缓存 30s，避免每轮分块重复查询浪费 API 配额。
 */
export interface GithubOfficialAssetInfo {
  apiUrl: string;
  sha256: string;
  size: number;
  tag: string;
}

const officialAssetCache = new Map<string, { value: GithubOfficialAssetInfo | null; at: number }>();
const OFFICIAL_CACHE_TTL_OK = 30 * 60 * 1000;
const OFFICIAL_CACHE_TTL_FAIL = 30 * 1000;

export const getGithubOfficialAssetInfo = async (
  directUrl: string,
  timeoutMs = 3500,
): Promise<GithubOfficialAssetInfo | null> => {
  const prefix = "https://github.com/zqryv/ZTV/releases/download/";
  const clean = (directUrl || "").split("?")[0];
  if (!clean.startsWith(prefix)) return null;
  const parts = clean.slice(prefix.length).split("/");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  const tag = decodeURIComponent(parts[0]);
  const name = decodeURIComponent(parts[1]);
  const key = `${tag}/${name}`;
  const hit = officialAssetCache.get(key);
  if (hit && Date.now() - hit.at < (hit.value ? OFFICIAL_CACHE_TTL_OK : OFFICIAL_CACHE_TTL_FAIL)) {
    return hit.value;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(
      `https://api.github.com/repos/zqryv/ZTV/releases/tags/${encodeURIComponent(tag)}`,
      {
        signal: controller.signal,
        headers: {
          Accept: "application/vnd.github+json",
          "Cache-Control": "no-cache",
        },
      },
    );
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const data: any = await resp.json();
    if (data?.tag_name !== tag || data?.draft === true || data?.prerelease === true || !Array.isArray(data.assets)) {
      throw new Error("非正式发布或标签不一致");
    }
    const asset = data.assets.find((a: any) => a && a.name === name);
    const digestRaw = typeof asset?.digest === "string" ? asset.digest : "";
    const sha256 = digestRaw.toLowerCase().startsWith("sha256:")
      ? digestRaw.slice(7).toLowerCase()
      : "";
    const valid =
      asset &&
      asset.state === "uploaded" &&
      Number.isSafeInteger(asset.id) &&
      asset.id > 0 &&
      asset.browser_download_url === `https://github.com/zqryv/ZTV/releases/download/${tag}/${name}` &&
      typeof asset.url === "string" &&
      asset.url === `https://api.github.com/repos/zqryv/ZTV/releases/assets/${asset.id}`;
    const info: GithubOfficialAssetInfo | null =
      valid && /^[0-9a-f]{64}$/.test(sha256)
        ? { apiUrl: asset.url, sha256, size: Number(asset.size) || 0, tag }
        : null;
    officialAssetCache.set(key, { value: info, at: Date.now() });
    return info;
  } catch {
    officialAssetCache.set(key, { value: null, at: Date.now() });
    return null;
  } finally {
    clearTimeout(timer);
  }
};
