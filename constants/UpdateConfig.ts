/**
 * ZTV 更新配置（v2.8.1 · 国内优先重建版）。
 *
 * 设计目标：检查一次小 JSON、下载一个直链，国内用户秒开更新。
 *
 * 旧机制的问题：版本检查并发 20+ 个 GitHub 镜像、下载开 8 路分块池、
 * 叠加增量清单 / 源健康分 / 冷却 / 回滚，既慢又容易在某一个环节卡住。
 * 现在全部收敛到自有 GitHub Pages（Fastly CDN，国内可达、支持 Range 206）：
 *   - `update.json`：唯一权威更新清单，版本号 + 构建指纹 + 安装包直链 / 体积 / SHA-256；
 *   - `downloads/*.apk`：由 Pages 托管，国内直连下载，不经 github.com 302 与限流。
 * 仅当 Pages 不可达时才回退 GitHub raw / Release API（海外网络兜底）。
 */
const GITHUB_OWNER = "zqryv";
const GITHUB_REPO = "ZTV";
const GITHUB_API_BASE = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}`;
const GITHUB_RAW_BASE = `https://raw.githubusercontent.com/${GITHUB_OWNER}/${GITHUB_REPO}`;
const GITHUB_RELEASE_BASE = `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases`;

/** 自有 Pages 站点：随 Release 同步发布 update.json 与 downloads/*.apk */
export const PAGES_BASE = `https://${GITHUB_OWNER.toLowerCase()}.github.io/${GITHUB_REPO}`;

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
  // 优先用自有 Pages 镜像（国内直连、无 302），而不是第三方代理
  const name = clean.split("/").pop() || "";
  return `${PAGES_BASE}/downloads/${encodeURIComponent(name)}`;
}

/** 统一更新清单 update.json 的结构 */
export interface UpdateAssetInfo {
  name: string;
  url: string;
  size: number;
  sha256: string;
}

export interface UpdateJson {
  schema: number;
  version: string;
  buildId: string;
  builtAt?: string;
  notes?: string;
  assets: Record<string, UpdateAssetInfo>;
}

export const UPDATE_CONFIG = {
  AUTO_CHECK: true,

  // 6 小时自动检查一次
  CHECK_INTERVAL: 6 * 60 * 60 * 1000,

  /** 单个清单请求超时（自有 Pages 通常 1~2 秒内返回） */
  CHECK_TIMEOUT_MS: 6000,

  /** 检查成功后的内存缓存有效期 */
  CACHE_TTL_MS: 5 * 60 * 1000,

  /** 安装包最小合法体积，用于识别代理返回的 HTML 错误页 */
  MIN_ASSET_BYTES: 64 * 1024,

  GITHUB_API_URL: `${GITHUB_API_BASE}/releases/latest`,

  /** 检查更新的候选地址：自有 Pages 绝对优先，其余仅在 Pages 不可达时兜底 */
  getUpdateJsonUrls(): string[] {
    const t = Date.now();
    return [
      `${PAGES_BASE}/update.json?t=${t}`,
      `${PAGES_BASE}/version.json?t=${t}`,
      `https://fastly.jsdelivr.net/gh/${GITHUB_OWNER}/${GITHUB_REPO}@main/update.json?t=${t}`,
      `${GITHUB_RAW_BASE}/main/update.json?t=${t}`,
    ];
  },

  /** 安装包下载地址：自有 Pages 置顶，GitHub 官方 Asset API 与代理作为兜底 */
  getDownloadUrls(assetName: string, releaseTag = "v2.8.1"): string[] {
    const name = String(assetName || "").trim();
    if (!name) return [];
    const direct = `${GITHUB_RELEASE_BASE}/download/${releaseTag}/${encodeURIComponent(name)}`;
    return [
      `${PAGES_BASE}/downloads/${encodeURIComponent(name)}`,
      `https://gh-proxy.com/${direct}`,
      direct,
    ];
  },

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
    if (!assetName) return this.getReleasePageUrl(version);
    return `${PAGES_BASE}/downloads/${encodeURIComponent(assetName)}`;
  },

  getUpdateJsonAssetUrl(): string {
    return `${PAGES_BASE}/update.json`;
  },
};
