#!/usr/bin/env node
/* eslint-env node */
/**
 * 统一更新发布脚本（v2.8.1 国内优先重建版）。
 *
 * 两种模式：
 *  1) 本地模式（release.yml）：node scripts/publishUpdate.js --local artifacts artifacts
 *     按 build-info.json 与已构建安装包生成 artifacts/update.json，随 Release 发布；
 *     版本号、构建指纹、安装包体积与 SHA-256 全部来自同一次构建，绝不串包。
 *  2) Pages 模式（pages.yml）：node scripts/publishUpdate.js web-build
 *     从最新 Release 拉取 update.json（兼容旧的 update-manifest.json），
 *     按 SHA-256 校验后把 Android APK 镜像到 web-build/downloads/，
 *     再写出与 downloads/ 严格一致的 web-build/update.json、version.json。
 *
 * 这样客户端只请求自有 Pages 的 update.json + downloads/*.apk：
 * 国内直连 Fastly CDN、支持 Range、无 github.com 302 与限流；
 * 且 buildId 与安装包字节永远同源，彻底消除「Pages 先于 Release 部署」的竞态。
 */
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { Readable } = require("stream");

const ROOT = path.resolve(__dirname, "..");
const REPO = process.env.GITHUB_REPOSITORY || "zqryv/ZTV";
const TOKEN = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || "";
const PAGES_BASE = `https://${REPO.split("/")[0].toLowerCase()}.github.io/${REPO.split("/")[1] || "ZTV"}`;
const HOSTED_KEYS = ["android-tv", "android"];
const MAX_HOST_BYTES = 400 * 1024 * 1024;

const readJson = (abs, fallback = null) => {
  try {
    return JSON.parse(fs.readFileSync(abs, "utf8"));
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

const assetKeyFor = (name) => {
  if (/-android-tv\.apk$/i.test(name)) return "android-tv";
  if (/-android\.apk$/i.test(name)) return "android";
  if (/-harmony-web\.zip$/i.test(name)) return "harmony-web";
  if (/-windows-setup\.exe$/i.test(name)) return "windows";
  if (/-macos-universal\.dmg$/i.test(name)) return "macos";
  if (/-linux-amd64\.deb$/i.test(name)) return "linux";
  if (/-ios\.ipa$/i.test(name)) return "ios";
  return null;
};

const headers = {
  Accept: "application/vnd.github+json",
  "User-Agent": "ZTV-Pages-Build",
  ...(TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {}),
};

async function getJson(url) {
  const res = await fetch(url, { headers });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
  return res.json();
}

async function downloadVerified(asset, expectedSize, expectedSha, dest) {
  if (!Number.isInteger(expectedSize) || expectedSize <= 0 || expectedSize > MAX_HOST_BYTES) {
    throw new Error(`体积不合法: ${expectedSize}`);
  }
  if (!/^[0-9a-f]{64}$/.test(String(expectedSha || "").toLowerCase())) {
    throw new Error("缺少合法 SHA-256");
  }
  const res = await fetch(asset.url || asset.browser_download_url, {
    headers: { ...headers, Accept: "application/octet-stream" },
    redirect: "follow",
  });
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
  const tmp = `${dest}.part`;
  const hash = crypto.createHash("sha256");
  let bytes = 0;
  try {
    await new Promise((resolve, reject) => {
      const out = fs.createWriteStream(tmp);
      const body = Readable.fromWeb(res.body);
      body.on("data", (chunk) => {
        bytes += chunk.length;
        hash.update(chunk);
      });
      body.on("error", reject);
      out.on("error", reject);
      out.on("finish", resolve);
      body.pipe(out);
    });
    const digest = hash.digest("hex");
    if (bytes !== expectedSize) throw new Error(`体积不符: 期望 ${expectedSize}，实际 ${bytes}`);
    if (digest !== expectedSha.toLowerCase()) throw new Error("SHA-256 不符");
    fs.renameSync(tmp, dest);
    return bytes;
  } catch (error) {
    fs.rmSync(tmp, { force: true });
    throw error;
  }
}

/** 本地模式：从 artifacts/ 与 build-info.json 生成 update.json */
async function generateLocal(inputDir, outputDir) {
  const buildInfo = readJson(path.join(ROOT, "build-info.json"), {});
  const pkg = readJson(path.join(ROOT, "package.json"), {});
  const version = buildInfo.version || pkg.version || "";
  const buildId = String(buildInfo.buildId || "");
  if (!version || !buildId) throw new Error("缺少 version 或 buildId，请先运行 writeBuildInfo.js");

  const assets = {};
  for (const name of fs.readdirSync(inputDir).sort()) {
    const key = assetKeyFor(name);
    if (!key || assets[key]) continue;
    const abs = path.join(inputDir, name);
    const stat = fs.statSync(abs);
    if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_HOST_BYTES) continue;
    assets[key] = {
      name,
      url: `${PAGES_BASE}/downloads/${encodeURIComponent(name)}`,
      size: stat.size,
      sha256: await sha256File(abs),
    };
  }
  if (!Object.keys(assets).length) throw new Error(`${inputDir} 下没有可识别的安装包`);

  const manifest = {
    schema: 1,
    version,
    buildId,
    builtAt: buildInfo.builtAt || new Date().toISOString(),
    notes: `ZTV v${version} 国内高速更新`,
    assets,
  };
  fs.mkdirSync(outputDir, { recursive: true });
  fs.writeFileSync(path.join(outputDir, "update.json"), `${JSON.stringify(manifest)}\n`, "utf8");
  console.log(`[publishUpdate] 本地清单 v${version} buildId=${buildId} 平台=${Object.keys(assets).join(",")}`);
}

/** Pages 模式：从最新 Release 镜像 APK 并写出与 downloads/ 一致的 update.json */
async function publishToPages(outDir) {
  if (!fs.existsSync(outDir)) {
    console.warn(`[publishUpdate] 输出目录不存在: ${outDir}`);
    return;
  }
  const release = await getJson(`https://api.github.com/repos/${REPO}/releases/latest`);
  const releaseAssets = Array.isArray(release.assets) ? release.assets : [];
  const byName = new Map(releaseAssets.map((a) => [a.name, a]));
  const manifestAsset = byName.get("update.json") || byName.get("update-manifest.json");
  if (!manifestAsset) {
    console.warn("[publishUpdate] Release 缺少 update.json，跳过更新产物托管");
    return;
  }
  const res = await fetch(manifestAsset.url || manifestAsset.browser_download_url, {
    headers: { ...headers, Accept: "application/octet-stream" },
    redirect: "follow",
  });
  if (!res.ok) throw new Error(`读取 Release 清单失败 HTTP ${res.status}`);
  const raw = await res.json();
  // 兼容旧版 update-manifest.json（schema 2）与新版 update.json（schema 1）
  const version = String(raw.version || "").replace(/^v/i, "");
  const buildId = String(raw.buildId || "");
  const sourceAssets = raw.assets || {};
  if (!version || !buildId || !Object.keys(sourceAssets).length) {
    throw new Error("Release 清单缺少 version / buildId / assets");
  }

  const downloadsDir = path.join(outDir, "downloads");
  fs.mkdirSync(downloadsDir, { recursive: true });
  const hosted = {};
  for (const key of HOSTED_KEYS) {
    const item = sourceAssets[key];
    if (!item || !item.name) continue;
    const releaseAsset = byName.get(item.name);
    if (!releaseAsset) {
      console.warn(`[publishUpdate] Release 缺少 ${item.name}，不写入清单`);
      continue;
    }
    const dest = path.join(downloadsDir, path.basename(item.name));
    try {
      const bytes = await downloadVerified(releaseAsset, item.size, item.sha256, dest);
      hosted[key] = {
        name: item.name,
        url: `${PAGES_BASE}/downloads/${encodeURIComponent(path.basename(item.name))}`,
        size: bytes,
        sha256: String(item.sha256).toLowerCase(),
      };
      console.log(`[publishUpdate] ${key}: ${item.name} ${(bytes / 1048576).toFixed(2)}MB 校验通过 -> downloads/`);
    } catch (error) {
      console.warn(`[publishUpdate] 镜像 ${item.name} 失败：${String(error)}`);
    }
  }

  if (!Object.keys(hosted).length) {
    console.warn("[publishUpdate] 没有校验通过的安装包，保留站点现有 update.json 不动");
    return;
  }

  const manifest = {
    schema: 1,
    version,
    buildId,
    builtAt: raw.builtAt || "",
    notes: raw.notes || `ZTV v${version} 国内高速更新`,
    assets: hosted,
  };
  fs.writeFileSync(path.join(outDir, "update.json"), `${JSON.stringify(manifest)}\n`, "utf8");
  fs.writeFileSync(
    path.join(outDir, "version.json"),
    `${JSON.stringify({ version, appVersion: version, buildId, updatedAt: new Date().toISOString() })}\n`,
    "utf8",
  );
  console.log(`[publishUpdate] Pages 清单 v${version} buildId=${buildId} 已发布（${Object.keys(hosted).join(",")}）`);
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv[0] === "--local") {
    const inputDir = path.resolve(process.cwd(), argv[1] || "artifacts");
    const outputDir = path.resolve(process.cwd(), argv[2] || argv[1] || "artifacts");
    await generateLocal(inputDir, outputDir);
  } else {
    await publishToPages(path.resolve(process.cwd(), argv[0] || "web-build"));
  }
}

main().catch((error) => {
  // Pages 构建阶段失败只告警，不阻断站点部署
  console.warn(`[publishUpdate] 跳过更新产物发布：${error && error.stack ? error.stack : String(error)}`);
});
