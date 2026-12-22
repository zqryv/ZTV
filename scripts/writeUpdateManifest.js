#!/usr/bin/env node
/* eslint-env node */
/**
 * 生成统一更新清单 update-manifest.json（v2.8.1 更新引擎 v3）。
 *
 * 用法：
 *   node scripts/writeUpdateManifest.js [输入目录=artifacts] [输出目录=输入目录]
 *
 * 输入目录中应包含本次 Release 的安装包产物（由 release.yml 汇总到 artifacts/）：
 *   ZTV-v<版本>-android-tv.apk / ZTV-v<版本>-android.apk /
 *   ZTV-v<版本>-harmony-web.zip / ZTV-v<版本>-ios.ipa /
 *   ZTV-v<版本>-windows-setup.exe / ZTV-v<版本>-macos-universal.dmg /
 *   ZTV-v<版本>-linux-amd64.deb
 * 以及 writeDeltaManifests.js 生成的 *.delta.json。
 *
 * 输出：
 *   <输出目录>/update-manifest.json（schema 2）
 *   {
 *     "schema": 2, "version": "2.8.1", "buildId": "...", "builtAt": "...",
 *     "assets": {
 *       "android": { "name", "size", "sha256", "delta": { "name", "size", "sha256" } },
 *       ...
 *     }
 *   }
 *
 * 客户端只需一次请求即可同时拿到版本号、构建指纹、各平台安装包体积与
 * SHA-256，用于检查更新、校验安装包与增量更新引用。清单随 Release 资产
 * 上传（softprops files: artifacts/*），并由 Pages 构建阶段拉取后发布到
 * 站点根目录，供国内网络优先读取。
 *
 * 注意：资产键与体积 / 哈希格式必须与 services/updateManifest.ts 的
 * parseUpdateManifest 保持一致。
 */
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const inputDir = path.resolve(process.cwd(), process.argv[2] || "artifacts");
const outputDir = path.resolve(process.cwd(), process.argv[3] || process.argv[2] || "artifacts");

const SCHEMA = 2;
const MAX_ASSET_BYTES = 2 * 1024 * 1024 * 1024;

/** 资产键与文件后缀的对应关系；android-tv 必须排在 android 之前 */
const ASSET_MATCHERS = [
  { key: "android-tv", pattern: /-android-tv\.apk$/i },
  { key: "android", pattern: /-android\.apk$/i },
  { key: "harmony-web", pattern: /-harmony-web\.zip$/i },
  { key: "ios", pattern: /-ios\.ipa$/i },
  { key: "windows", pattern: /-windows-setup\.exe$/i },
  { key: "macos", pattern: /-macos-universal\.dmg$/i },
  { key: "linux", pattern: /-linux-amd64\.deb$/i },
];

const DELTA_KEYS = new Set(["android", "android-tv"]);

const readJson = (rel, fallback) => {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, rel), "utf8"));
  } catch {
    return fallback;
  }
};

const sha256File = (abs) =>
  new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    const stream = fs.createReadStream(abs);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });

const keyForAssetName = (name) => {
  for (const matcher of ASSET_MATCHERS) {
    if (matcher.pattern.test(name)) return matcher.key;
  }
  return null;
};

async function main() {
  if (!fs.existsSync(inputDir)) {
    console.error(`[manifest] 输入目录不存在: ${inputDir}`);
    process.exit(1);
  }

  const buildInfo = readJson("build-info.json", {});
  const pkg = readJson("package.json", {});
  const version = buildInfo.version || pkg.version || "0.0.0";
  const buildId = buildInfo.buildId || process.env.BUILD_ID || "";
  const builtAt = buildInfo.builtAt || new Date().toISOString();

  if (!buildId) {
    console.error("[manifest] 缺少 buildId（请先运行 node scripts/writeBuildInfo.js）");
    process.exit(1);
  }

  const files = fs
    .readdirSync(inputDir)
    .filter((name) => /^ZTV-v.+/.test(name) && !/\.delta\.json$/i.test(name))
    .sort();

  const assets = {};
  for (const name of files) {
    const key = keyForAssetName(name);
    if (!key || assets[key]) continue;
    const abs = path.join(inputDir, name);
    const stat = fs.statSync(abs);
    if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_ASSET_BYTES) {
      console.warn(`[manifest] 跳过体积不合法的产物: ${name} (${stat.size} 字节)`);
      continue;
    }
    const sha256 = await sha256File(abs);
    const asset = { name, size: stat.size, sha256 };

    if (DELTA_KEYS.has(key)) {
      const deltaName = `${name.replace(/\.apk$/i, "")}.delta.json`;
      const deltaAbs = path.join(inputDir, deltaName);
      if (fs.existsSync(deltaAbs)) {
        const deltaStat = fs.statSync(deltaAbs);
        if (deltaStat.isFile() && deltaStat.size > 0) {
          asset.delta = {
            name: deltaName,
            size: deltaStat.size,
            sha256: await sha256File(deltaAbs),
          };
        }
      } else {
        console.warn(`[manifest] ${name} 未找到增量清单 ${deltaName}，仅提供整包信息`);
      }
    }

    assets[key] = asset;
    const mb = (stat.size / (1024 * 1024)).toFixed(2);
    console.log(
      `[manifest] ${key}: ${name} ${mb}MB sha256=${sha256.slice(0, 12)}…${
        asset.delta ? ` delta=${asset.delta.name}` : ""
      }`,
    );
  }

  if (Object.keys(assets).length === 0) {
    console.warn(`[manifest] ${inputDir} 下没有可识别的安装包，跳过清单生成`);
    return;
  }

  const manifest = {
    schema: SCHEMA,
    version,
    buildId,
    builtAt,
    generatedAt: new Date().toISOString(),
    assets,
  };

  fs.mkdirSync(outputDir, { recursive: true });
  const outAbs = path.join(outputDir, "update-manifest.json");
  // 紧凑输出：清单会被客户端频繁请求
  fs.writeFileSync(outAbs, `${JSON.stringify(manifest)}\n`, "utf8");
  console.log(
    `[manifest] v${version} buildId=${buildId} 平台=${Object.keys(assets).join(",")} -> ${outAbs}`,
  );
}

main().catch((error) => {
  console.error(`[manifest] 生成失败: ${error && error.stack ? error.stack : String(error)}`);
  process.exit(1);
});
