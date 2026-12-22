/**
 * 统一更新清单（v2.8.1 更新引擎 v3）。
 *
 * 背景
 * ----
 * 旧链路的版本信息与构建指纹来自两套端点（package.json / version.json /
 * build-info.json / Releases API），检查一次要同时请求近 20 个地址：
 *  - 国内大量镜像已经失效，却每次都要等 3.5s 超时；
 *  - build-info.json 与 Release 资产不同步时，会出现「看到新构建但安装包 404」
 *    或「版本号相同但构建指纹没取到 → 判定无更新」的漏更新。
 *
 * 现在 CI 在发布时生成一份 `update-manifest.json`，把「版本号 + 构建指纹 +
 * 各平台安装包（文件名 / 体积 / SHA-256 / 增量清单）」放在同一个几 KB 的
 * JSON 里，随 Release 资产与 Pages 站点一起发布。客户端只需一次请求就能
 * 拿到检查更新与校验安装包所需的全部信息。
 *
 * 本文件只做纯解析与校验，不触碰网络与文件系统，便于单元测试。
 */

export const UPDATE_MANIFEST_SCHEMA = 2;

export interface ManifestDeltaRef {
  /** 增量清单文件名，如 ZTV-v2.8.1-android.delta.json */
  name: string;
  size: number;
  sha256: string;
}

export interface ManifestAsset {
  /** 安装包文件名 */
  name: string;
  /** 安装包字节数 */
  size: number;
  /** 整包 SHA-256（小写十六进制，64 位） */
  sha256: string;
  /** 可选的增量清单引用（仅 Android APK） */
  delta?: ManifestDeltaRef;
}

export interface UpdateManifest {
  schema: number;
  version: string;
  buildId: string;
  builtAt: string;
  generatedAt?: string;
  assets: Record<string, ManifestAsset>;
}

/** 清单里的资产键（与 scripts/writeUpdateManifest.js 保持一致） */
export type ManifestAssetKey =
  | "android-tv"
  | "android"
  | "harmony-web"
  | "ios"
  | "windows"
  | "macos"
  | "linux";

/**
 * 设备更新目标 → 清单资产键。
 * 鸿蒙原生 App（harmony-app）没有单文件安装包，返回 null。
 */
export function manifestKeyForTarget(target: string): ManifestAssetKey | null {
  switch (target) {
    case "android-tv":
      return "android-tv";
    case "android":
    case "harmony-android":
      return "android";
    case "harmony-next":
      return "harmony-web";
    case "ios":
      return "ios";
    case "windows":
      return "windows";
    case "macos":
      return "macos";
    case "linux":
      return "linux";
    default:
      return null;
  }
}

const MAX_ASSET_BYTES = 2 * 1024 * 1024 * 1024;
const SHA256_RE = /^[0-9a-f]{64}$/;
const VERSION_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/;

const isPositiveInt = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value > 0 && value <= MAX_ASSET_BYTES;

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0;

function parseDeltaRef(raw: unknown): ManifestDeltaRef | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  if (!isNonEmptyString(rec.name) || !isPositiveInt(rec.size)) return null;
  if (typeof rec.sha256 !== "string" || !SHA256_RE.test(rec.sha256.toLowerCase())) return null;
  return { name: rec.name, size: rec.size, sha256: rec.sha256.toLowerCase() };
}

/**
 * 严格解析并校验清单。任何字段缺失、哈希格式不对、体积越界都返回 null，
 * 调用方应忽略该候选继续尝试其它来源（或回退到旧检查链路）。
 */
export function parseUpdateManifest(raw: unknown): UpdateManifest | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  if (record.schema !== UPDATE_MANIFEST_SCHEMA) return null;
  if (typeof record.version !== "string" || !VERSION_RE.test(record.version)) return null;
  if (!isNonEmptyString(record.buildId)) return null;
  if (!record.assets || typeof record.assets !== "object" || Array.isArray(record.assets)) return null;

  const assets: Record<string, ManifestAsset> = {};
  for (const [key, value] of Object.entries(record.assets as Record<string, unknown>)) {
    if (!value || typeof value !== "object") return null;
    const item = value as Record<string, unknown>;
    if (!isNonEmptyString(item.name) || !isPositiveInt(item.size)) return null;
    if (typeof item.sha256 !== "string" || !SHA256_RE.test(item.sha256.toLowerCase())) return null;
    const asset: ManifestAsset = {
      name: item.name,
      size: item.size,
      sha256: item.sha256.toLowerCase(),
    };
    if (item.delta !== undefined && item.delta !== null) {
      const delta = parseDeltaRef(item.delta);
      if (!delta) return null;
      asset.delta = delta;
    }
    assets[key] = asset;
  }
  if (Object.keys(assets).length === 0) return null;

  return {
    schema: UPDATE_MANIFEST_SCHEMA,
    version: record.version,
    buildId: record.buildId.trim(),
    builtAt: typeof record.builtAt === "string" ? record.builtAt : "",
    generatedAt: typeof record.generatedAt === "string" ? record.generatedAt : undefined,
    assets,
  };
}

/** 按设备目标取对应安装包；清单里没有该平台时返回 null */
export function pickManifestAsset(manifest: UpdateManifest, target: string): ManifestAsset | null {
  const key = manifestKeyForTarget(target);
  if (!key) return null;
  const asset = manifest.assets[key];
  return asset ?? null;
}
