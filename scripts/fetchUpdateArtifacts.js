#!/usr/bin/env node
/* eslint-env node */
/**
 * 在 Pages 构建阶段，从最新 Release 拉取统一更新清单并把 Android 安装包
 * 镜像到站点 downloads/ 目录（v2.8.1 更新引擎 v3）。
 *
 * 用法：
 *   node scripts/fetchUpdateArtifacts.js <web-build 目录>
 *
 * 产出：
 *   <web-build>/update-manifest.json
 *   <web-build>/downloads/ZTV-v<版本>-android.apk
 *   <web-build>/downloads/ZTV-v<版本>-android-tv.apk
 *
 * 为什么要把 APK 放到 Pages：
 *  - GitHub Release 资产在国内经常被限速 / TLS 重置，镜像代理又普遍不稳定；
 *  - Pages 站点由 Fastly CDN 提供，国内可达、支持 Range 分块请求、没有
 *    Release 的 302 跳转，是最稳定的一路自有下载源；
 *  - 下载前按清单里的 size + sha256 逐一校验，校验不过绝不发布，避免把
 *    半截包 / 错误页挂到站点上导致客户端「校验失败」。
 *
 * 设计原则：失败只告警不中断 Pages 部署 —— 站点本身仍要更新，最坏情况
 * 只是本次 downloads/ 缺失（客户端会回退到 Release 直链与其它镜像）。
 */
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { Readable } = require("stream");

const REPO = process.env.GITHUB_REPOSITORY || "zqryv/ZTV";
const TOKEN = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || "";
const outDir = path.resolve(process.cwd(), process.argv[2] || "web-build");
const downloadsDir = path.join(outDir, "downloads");
const manifestOut = path.join(outDir, "update-manifest.json");

/** 只托管应用内更新真正会用到的 Android 安装包 */
const HOSTED_KEYS = ["android", "android-tv"];
/** 单包体积上限：超过则不往 Pages 放，避免触发站点容量限制 */
const MAX_HOST_BYTES = 400 * 1024 * 1024;

const readVersion = () => {
  try {
    return JSON.parse(fs.readFileSync(path.join(process.cwd(), "package.json"), "utf8")).version || "";
  } catch {
    return "";
  }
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

async function fetchLatestReleaseAssets() {
  const candidates = [
    `https://api.github.com/repos/${REPO}/releases/latest`,
    `https://api.github.com/repos/${REPO}/releases/tags/v${readVersion()}`,
  ];
  for (const url of candidates) {
    try {
      const release = await getJson(url);
      if (release && Array.isArray(release.assets)) return release.assets;
    } catch (error) {
      console.warn(`[update-artifacts] 读取 Release 失败：${url} (${String(error)})`);
    }
  }
  return [];
}

function isValidManifest(value) {
  if (!value || typeof value !== "object") return false;
  if (value.schema !== 2) return false;
  if (typeof value.version !== "string" || !/^\d+\.\d+\.\d+/.test(value.version)) return false;
  if (typeof value.buildId !== "string" || !value.buildId.trim()) return false;
  if (!value.assets || typeof value.assets !== "object" || Array.isArray(value.assets)) return false;
  return true;
}

async function downloadManifest(asset) {
  const res = await fetch(asset.url || asset.browser_download_url, {
    headers: { ...headers, Accept: "application/octet-stream" },
    redirect: "follow",
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const text = await res.text();
  const parsed = JSON.parse(text);
  if (!isValidManifest(parsed)) throw new Error("清单格式不合法");
  return { parsed, text };
}

async function downloadVerified(asset, manifestAsset, dest) {
  const expectedSize = manifestAsset.size;
  const expectedSha = String(manifestAsset.sha256 || "").toLowerCase();
  if (!Number.isInteger(expectedSize) || expectedSize <= 0 || expectedSize > MAX_HOST_BYTES) {
    throw new Error(`体积超出 Pages 托管上限或非法: ${expectedSize}`);
  }
  if (!/^[0-9a-f]{64}$/.test(expectedSha)) throw new Error("清单缺少合法 sha256");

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
    if (bytes !== expectedSize) {
      throw new Error(`体积不符: 期望 ${expectedSize}，实际 ${bytes}`);
    }
    if (digest !== expectedSha) {
      throw new Error(`SHA-256 不符: 期望 ${expectedSha.slice(0, 12)}…，实际 ${digest.slice(0, 12)}…`);
    }
    fs.renameSync(tmp, dest);
    return bytes;
  } catch (error) {
    fs.rmSync(tmp, { force: true });
    throw error;
  }
}

async function main() {
  try {
    if (!fs.existsSync(outDir)) {
      console.warn(`[update-artifacts] 输出目录不存在: ${outDir}`);
      return;
    }
    const releaseAssets = await fetchLatestReleaseAssets();
    const manifestAsset = releaseAssets.find((a) => a.name === "update-manifest.json");
    if (!manifestAsset) {
      console.warn("[update-artifacts] Release 中没有 update-manifest.json，跳过（客户端将使用旧检查链路）");
      return;
    }

    let manifest;
    try {
      const downloaded = await downloadManifest(manifestAsset);
      manifest = downloaded.parsed;
      fs.writeFileSync(manifestOut, `${JSON.stringify(manifest)}\n`, "utf8");
      console.log(`[update-artifacts] update-manifest.json v${manifest.version} -> 站点根目录`);
    } catch (error) {
      console.warn(`[update-artifacts] 获取 update-manifest.json 失败：${String(error)}`);
      return;
    }

    const byName = new Map(releaseAssets.map((a) => [a.name, a]));
    fs.mkdirSync(downloadsDir, { recursive: true });
    for (const key of HOSTED_KEYS) {
      const item = manifest.assets && manifest.assets[key];
      if (!item || !item.name) continue;
      const releaseAsset = byName.get(item.name);
      if (!releaseAsset) {
        console.warn(`[update-artifacts] Release 缺少 ${item.name}，跳过托管`);
        continue;
      }
      const dest = path.join(downloadsDir, path.basename(item.name));
      try {
        const bytes = await downloadVerified(releaseAsset, item, dest);
        console.log(
          `[update-artifacts] ${key}: ${item.name} ${(bytes / (1024 * 1024)).toFixed(2)}MB 校验通过 -> downloads/`,
        );
      } catch (error) {
        console.warn(`[update-artifacts] 托管 ${item.name} 失败：${String(error)}`);
      }
    }
  } catch (error) {
    console.warn(`[update-artifacts] 跳过更新产物托管：${String(error)}`);
  }
}

main();
