/**
 * ZTV 自动更新配置（更新稳定性重构）。
 *
 * 早期版本的更新链路（Releases API 优先 + 按设备形态选包 + 浏览器兜底）设计正确，
 * 但 旧版暴露出两个问题：
 *  1) 版本检查是「API 8s → 镜像 6s × 3」的串行等待，最坏要等 26s 才出结果；
 *     且 raw 镜像路径写成了 /refs/heads/main/...（恒 404），时间戳在模块加载时就固定了；
 *  2) 下载大安装包时中断只能从头再来，重试仅 2 次，没有停滞检测与备用下载源。
 *
 * 本版修复：并发竞速 + 短超时、正确的镜像地址与请求时时间戳、结果缓存、
 * 多下载源 + 停滞检测 + 完整性校验；平台资源映射与浏览器兜底保持不变。
 */
const GITHUB_OWNER = "zqryv";
const GITHUB_REPO = "ZTV";
const GITHUB_API_BASE = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}`;
const GITHUB_RAW_BASE = `https://raw.githubusercontent.com/${GITHUB_OWNER}/${GITHUB_REPO}`;
const GITHUB_RELEASE_BASE = `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases`;

/** 更新目标平台（与具体设备形态解耦，便于 TV / 机顶盒 / 鸿蒙共用） */
export type UpdateTarget =
  | "android-tv"
  | "android"
  | "harmony-android"
  | "harmony-next"
  /** 鸿蒙原生 App（ArkTS 工程，v2.8.1 起由 Web 套壳改为 APP 模式） */
  | "harmony-app"
  | "ios"
  | "windows"
  | "macos"
  | "linux";

/** Release 资源后缀，需与 .github/workflows/release.yml 中产物命名保持一致 */
const ASSET_SUFFIX: Record<UpdateTarget, string | null> = {
  "android-tv": "android-tv.apk",
  android: "android.apk",
  "harmony-android": "android.apk",
  "harmony-next": "harmony-web.zip",
  /**
   * 鸿蒙原生 App 没有可直接分发的单文件安装包：
   * .hap 必须在 DevEco Studio 中用开发者证书签名，CI 里没有签名材料，
   * 因此这里返回 null，让 `getDownloadUrl` 退化为「打开 Release 页面」。
   *
   * 这样做是为了不给出一个必然 404 的下载地址——宁可少一个按钮，
   * 也不让用户点下去才发现下不了。
   */
  "harmony-app": null,
  ios: "ios.ipa",
  windows: "windows-setup.exe",
  macos: "macos-universal.dmg",
  linux: "linux-amd64.deb",
};

/** 目标平台是否支持应用内下载 + 安装（APK） */
export const IN_APP_INSTALL_TARGETS: UpdateTarget[] = [
  "android-tv",
  "android",
  "harmony-android",
];

/** 目标平台的可读名称，用于更新弹窗提示 */
export const TARGET_LABELS: Record<UpdateTarget, string> = {
  "android-tv": "Android TV / 电视",
  android: "Android 手机 / 平板",
  "harmony-android": "HarmonyOS（兼容 Android 应用）",
  "harmony-next": "HarmonyOS NEXT（Web 包）",
  "harmony-app": "HarmonyOS NEXT（App）",
  ios: "iPhone / iPad",
  windows: "Windows",
  macos: "macOS",
  linux: "Linux",
};

/**
 * 版本清单候选（实测重排）。
 *
 * 实测结论（国内家宽 / 公司网络）：raw.githubusercontent.com、
 * cdn.jsdelivr.net、ghproxy.net 均连接失败；能连的只有
 * api.github.com、Pages 站点与 fastly / gcore 两个 jsDelivr 边缘，
 * 而后两者对 `@main` 有 CDN 缓存滞后，会返回旧版本号。
 *
 * 因此把自有 Pages 的 version.json 放在首位 —— 它随发布同批更新、无缓存滞后。
 */
const PAGES_BASE = `https://${GITHUB_OWNER.toLowerCase()}.github.io/${GITHUB_REPO}`;

const DOMESTIC_VERSION_MIRRORS: Array<() => string> = [
  () => `${PAGES_BASE}/version.json?t=${Date.now()}`,
  () => `https://fastly.jsdelivr.net/gh/${GITHUB_OWNER}/${GITHUB_REPO}@main/package.json?t=${Date.now()}`,
  () => `https://gcore.jsdelivr.net/gh/${GITHUB_OWNER}/${GITHUB_REPO}@main/package.json?t=${Date.now()}`,
  () => `https://cdn.jsdelivr.net/gh/${GITHUB_OWNER}/${GITHUB_REPO}@main/package.json?t=${Date.now()}`,
  () => `https://ghproxy.net/${GITHUB_RAW_BASE}/main/package.json?t=${Date.now()}`,
  () => `https://ghfast.top/${GITHUB_RAW_BASE}/main/package.json?t=${Date.now()}`,
  () => `https://gh-proxy.com/${GITHUB_RAW_BASE}/main/package.json?t=${Date.now()}`,
  () => `https://ghproxy.cc/${GITHUB_RAW_BASE}/main/package.json?t=${Date.now()}`,
  () => `https://gh-proxy.net/${GITHUB_RAW_BASE}/main/package.json?t=${Date.now()}`,
  () => `https://github.moeyy.xyz/${GITHUB_RAW_BASE}/main/package.json?t=${Date.now()}`,
  () => `https://hub.gitmirror.com/${GITHUB_RAW_BASE}/main/package.json?t=${Date.now()}`,
];

const OVERSEAS_VERSION_MIRRORS: Array<() => string> = [
  () => `${GITHUB_RAW_BASE}/main/package.json?t=${Date.now()}`,
  () => `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/raw/refs/heads/main/package.json?t=${Date.now()}`,
  () => `${PAGES_BASE}/version.json?t=${Date.now()}`,
];

/** 交错排列，保证并发竞速时国内与海外端点都有机会先返回 */
const VERSION_MIRROR_BUILDERS: Array<() => string> = [];
for (let i = 0; i < Math.max(DOMESTIC_VERSION_MIRRORS.length, OVERSEAS_VERSION_MIRRORS.length); i += 1) {
  if (DOMESTIC_VERSION_MIRRORS[i]) VERSION_MIRROR_BUILDERS.push(DOMESTIC_VERSION_MIRRORS[i]);
  if (OVERSEAS_VERSION_MIRRORS[i]) VERSION_MIRROR_BUILDERS.push(OVERSEAS_VERSION_MIRRORS[i]);
}

/**
 * 安装包下载镜像：直连 + 国内加速代理（当前软件版本统一为 2.8.1）。
 *
 * 说明：镜像可用性随时间波动，初始顺序参考近期实测吞吐（edgeone.gh-proxy.com、
 * gh-proxy.com 等前置），真正的排序由 `updateChannels.getReleaseAssetUrls`
 * 按用户所在通道重排，且下载器按实测吞吐、健康分与失败冷却动态调整并发占比。
 */

export const DOWNLOAD_MIRROR_PREFIXES = [
  // 当前版本（2.8.1）更新引擎：前置实测支持 206 Range 且返回真实 APK 分片的加速通道；
  // 已剔除实测返回 HTML 落地页的 ghproxy.cn、401 未授权的 gitproxy.click、TLS 握手失败的 gh.llkk.cc，
  // 补充实测 206 可用的 ghproxy.monkeyray.net 参与多连接带宽聚合。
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

/** 应用唯一展示版本号（全端固定 2.8.1） */
export const APP_DISPLAY_VERSION = "2.8.1";

/**
 * 把远端标签（如自动发版序号标签 v2.8.1-5）或带前缀版本字符串归一为核心三段版本号。
 * 展示给用户时只显示 `2.8.1`，绝不出现 `2.8.1-5` 之类的序号后缀。
 */
export function normalizeAppVersion(value: unknown): string {
  const match = String(value ?? "").trim().replace(/^v/i, "").match(/\d+\.\d+\.\d+/);
  return match ? match[0] : "";
}

/** 面向国内用户的浏览器直链加速地址（国内打不开 GitHub 网页时可直接下载安装包） */
export function getAcceleratedBrowserDownloadUrl(directDownloadUrl: string): string {
  const clean = String(directDownloadUrl || "").trim();
  if (!clean.includes("github.com/") || !clean.includes("/releases/download/")) return clean;
  return `${DOWNLOAD_MIRROR_PREFIXES[0]}${clean}`;
}

export const UPDATE_CONFIG = {
  AUTO_CHECK: true,

  // 12 小时自动检查一次
  CHECK_INTERVAL: 12 * 60 * 60 * 1000,

  /** 单个候选请求超时：并发执行，不再串行累加 */
  CHECK_TIMEOUT_MS: 3500,

  /**
   * 整轮检查全部失败后的重试轮数（v2.8.1，参考 OrionTV 的更新重试）。
   * 国内网络首轮常因 DNS / TLS 冷启动或镜像瞬时限流而全灭，
   * 退避后重试能明显提高一次「检查更新」的成功率。
   */
  CHECK_RETRY_ATTEMPTS: 3,

  /** 重试退避基数：第 n 轮失败后等待 n * 该值（1.5s / 3s） */
  CHECK_RETRY_BASE_DELAY_MS: 1500,

  /** 检查成功后的内存缓存有效期，避免反复请求拖慢启动 */
  CACHE_TTL_MS: 5 * 60 * 1000,

  /** 下载进度停滞多久判定为中断（现由分块超时接管，保留供兼容） */
  DOWNLOAD_STALL_MS: 18000,

  /** 下载最大尝试次数（含换源）；现由分块引擎逐源遍历，此值仅作参考 */
  DOWNLOAD_MAX_RETRIES: 4,

  /** 安装包最小合法体积（字节），用于识别代理返回的 HTML 错误页 */
  MIN_ASSET_BYTES: 64 * 1024,

  GITHUB_API_URL: `${GITHUB_API_BASE}/releases/latest`,

  /** 每次调用都重新生成时间戳，真正绕开 CDN 缓存 */
  getVersionMirrorUrls(): string[] {
    return VERSION_MIRROR_BUILDERS.map((build) => build());
  },

  /**
   * 构建清单候选地址。
   *
   * 更新判定不再只看版本号：只要源码 / 数据有改动，build-info.json 里的
   * buildId 就会变化。Pages 站点上的该文件随发布同批更新、没有 CDN 缓存滞后，
   * 因此排在首位；其余端点作为兜底。
   */
  getBuildInfoUrls(): string[] {
    const stamp = Date.now();
    const file = "build-info.json";
    return [
      `${PAGES_BASE}/${file}?t=${stamp}`,
      `https://fastly.jsdelivr.net/gh/${GITHUB_OWNER}/${GITHUB_REPO}@main/${file}?t=${stamp}`,
      `https://gcore.jsdelivr.net/gh/${GITHUB_OWNER}/${GITHUB_REPO}@main/${file}?t=${stamp}`,
      `https://cdn.jsdelivr.net/gh/${GITHUB_OWNER}/${GITHUB_REPO}@main/${file}?t=${stamp}`,
      `https://ghproxy.net/${GITHUB_RAW_BASE}/main/${file}?t=${stamp}`,
      `https://ghfast.top/${GITHUB_RAW_BASE}/main/${file}?t=${stamp}`,
      `https://gh-proxy.com/${GITHUB_RAW_BASE}/main/${file}?t=${stamp}`,
      `https://ghproxy.cc/${GITHUB_RAW_BASE}/main/${file}?t=${stamp}`,
      `https://gh-proxy.net/${GITHUB_RAW_BASE}/main/${file}?t=${stamp}`,
      `https://github.moeyy.xyz/${GITHUB_RAW_BASE}/main/${file}?t=${stamp}`,
      `https://hub.gitmirror.com/${GITHUB_RAW_BASE}/main/${file}?t=${stamp}`,
      `${GITHUB_RAW_BASE}/main/${file}?t=${stamp}`,
    ];
  },

  /** 兼容旧调用方：返回一组静态镜像地址 */
  GITHUB_RAW_URLS: VERSION_MIRROR_BUILDERS.map((build) => build()),

  getReleasePageUrl(version: string): string {
    return `${GITHUB_RELEASE_BASE}/tag/v${version}`;
  },

  getReleaseTag(version: string): string {
    return `v${version}`;
  },

  getAssetName(target: UpdateTarget, version: string): string {
    const suffix = ASSET_SUFFIX[target];
    return suffix ? `ZTV-v${version}-${suffix}` : "";
  },

  getDownloadUrl(version: string, target: UpdateTarget): string {
    const assetName = this.getAssetName(target, version);
    return assetName
      ? `${GITHUB_RELEASE_BASE}/download/v${version}/${assetName}`
      : this.getReleasePageUrl(version);
  },

  /**
   * 增量更新清单文件名：ZTV-v2.8.1-android.apk -> ZTV-v2.8.1-android.delta.json
   * 命名规则必须与 `scripts/deltaManifest.js` 的 manifestNameForAsset 一致。
   */
  getDeltaManifestName(assetName: string): string {
    return `${String(assetName || "").replace(/\.apk$/i, "")}.delta.json`;
  },

  /**
   * 增量更新清单候选地址（v2.8.1）。
   *
   * 顺序：
   *  1) 自有 Pages 站点 `deltas/`：随 Pages 部署发布，国内可达，且不会出现
   *     GitHub Release 资产的 403 限流 / 404 问题；
   *  2) Release 资产直链 + 国内加速镜像：Pages 尚未部署新清单时的兜底；
   *  3) GitHub 直连。
   * 清单只有几 KB，下载失败会自动退回整包更新，不影响可用性。
   */
  getDeltaManifestUrls(version: string, assetName: string, domesticOnly = false): string[] {
    // 增量清单只针对 Android APK（应用内可安装的资产）
    if (!/\.apk$/i.test(String(assetName || ""))) return [];
    const name = this.getDeltaManifestName(assetName);
    if (!name || name === ".delta.json") return [];
    const stamp = Date.now();
    const direct = `${GITHUB_RELEASE_BASE}/download/v${version}/${name}`;
    const mirrors = DOWNLOAD_MIRROR_PREFIXES.filter((prefix) => prefix.length > 0).map(
      (prefix) => `${prefix}${direct}`
    );
    // 国内更新模式：只走自有 Pages 与国内镜像，不请求 GitHub 直连
    const urls = domesticOnly
      ? [`${PAGES_BASE}/deltas/${name}?t=${stamp}`, ...mirrors]
      : [`${PAGES_BASE}/deltas/${name}?t=${stamp}`, ...mirrors, `${direct}?t=${stamp}`];
    return Array.from(new Set(urls));
  },

  /**
   * 统一更新清单候选地址（v2.8.1 更新引擎 v3）。
   *
   * 清单 `update-manifest.json` 一次给出：版本号、构建指纹、各平台安装包的
   * 文件名 / 体积 / SHA-256，以及增量清单信息 —— 检查更新从「同时请求
   * 20 个版本端点 + 1 个构建清单端点」缩减为「一次小 JSON 请求」，
   * 也不再出现 build-info 与 Release 资产不同步导致的漏更新 / 404。
   *
   * 顺序：自有 Pages（随发布部署、国内可达、支持 ETag 条件请求）→ Release
   * 资产直链 → 国内镜像。服务层采用「主源优先 + 延迟对冲」而不是全部并发。
   */
  getUpdateManifestUrls(domesticOnly = false): string[] {
    const stamp = Date.now();
    const direct = `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases/latest/download/update-manifest.json`;
    const mirrors = DOWNLOAD_MIRROR_PREFIXES.filter((prefix) => prefix.length > 0).map(
      (prefix) => `${prefix}${direct}`,
    );
    // 国内更新模式：自有 Pages 置顶 + 国内镜像，不再探测 GitHub 直连
    const urls = domesticOnly
      ? [`${PAGES_BASE}/update-manifest.json?t=${stamp}`, ...mirrors.map((url) => `${url}?t=${stamp}`)]
      : [
          `${PAGES_BASE}/update-manifest.json?t=${stamp}`,
          `${direct}?t=${stamp}`,
          ...mirrors.map((url) => `${url}?t=${stamp}`),
        ];
    return Array.from(new Set(urls));
  },

  /**
   * Pages 托管的安装包地址（v2.8.1 更新引擎 v3）。
   *
   * Pages 构建阶段会把最新 Release 的 APK 校验 SHA-256 后放到站点的
   * `downloads/` 下，它由 Fastly CDN 提供、支持 Range、没有 GitHub Release
   * 的 302 跳转与限流，是当前网络环境下最稳定的一路自有下载源。
   * 用 `v=<buildId>` 作为查询参数绕开 CDN 对同名文件的旧缓存。
   */
  getPagesAssetUrl(assetName: string, buildId: string): string {
    const name = String(assetName || "").trim();
    if (!name) return "";
    const tag = String(buildId || "").trim();
    return `${PAGES_BASE}/downloads/${encodeURIComponent(name)}${tag ? `?v=${encodeURIComponent(tag)}` : ""}`;
  },

  /** 同一个安装包的多个下载地址，供下载失败时换源重试 */
  getDownloadCandidates(version: string, target: UpdateTarget): string[] {
    const direct = this.getDownloadUrl(version, target);
    if (!direct.includes("/releases/download/")) return [direct];
    return DOWNLOAD_MIRROR_PREFIXES.map((prefix) => `${prefix}${direct}`);
  },
};
