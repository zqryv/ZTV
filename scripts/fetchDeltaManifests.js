#!/usr/bin/env node
/* eslint-env node */
/**
 * 在 Pages 构建阶段，把最新 Release 上的增量清单下载到站点目录（v2.8.1）。
 *
 * 用法：
 *   node scripts/fetchDeltaManifests.js <web-build 目录>
 *
 * 输出：<web-build>/deltas/ZTV-v<版本>-android.delta.json 等。
 * 客户端会优先从 `https://zqryv.github.io/ZTV/deltas/` 获取清单
 * （Pages 国内可达、无 GitHub Release 的 403/404 问题），取不到时再退回
 * Release 资产直链及国内镜像。
 *
 * 设计原则：这一步失败不能让整次 Pages 部署失败 —— 站点本身仍要更新，
 * 最坏情况只是本次增量清单稍晚一些生效（客户端会退回整包更新）。
 */
const fs = require("fs");
const path = require("path");

const REPO = process.env.GITHUB_REPOSITORY || "zqryv/ZTV";
const TOKEN = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || "";
const outDir = path.resolve(process.cwd(), process.argv[2] || "web-build");
const deltasDir = path.join(outDir, "deltas");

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
      console.warn(`[delta-fetch] 读取 Release 失败：${url} (${String(error)})`);
    }
  }
  return [];
}

async function downloadAsset(asset, dest) {
  const res = await fetch(asset.url || asset.browser_download_url, {
    headers: { ...headers, Accept: "application/octet-stream" },
    redirect: "follow",
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const text = await res.text();
  JSON.parse(text); // 只接受合法 JSON，避免把错误页写进站点
  fs.writeFileSync(dest, text, "utf8");
}

async function main() {
  try {
    if (!fs.existsSync(outDir)) {
      console.warn(`[delta-fetch] 输出目录不存在: ${outDir}`);
      return;
    }
    const assets = await fetchLatestReleaseAssets();
    const manifests = assets.filter((a) => /\.delta\.json$/i.test(a.name || ""));
    if (manifests.length === 0) {
      console.warn("[delta-fetch] Release 中没有增量清单，跳过（客户端将使用整包更新）");
      return;
    }
    fs.rmSync(deltasDir, { recursive: true, force: true });
    fs.mkdirSync(deltasDir, { recursive: true });
    for (const asset of manifests) {
      const dest = path.join(deltasDir, path.basename(asset.name));
      try {
        await downloadAsset(asset, dest);
        console.log(`[delta-fetch] ${asset.name} -> deltas/${path.basename(asset.name)}`);
      } catch (error) {
        console.warn(`[delta-fetch] 下载 ${asset.name} 失败：${String(error)}`);
      }
    }
  } catch (error) {
    console.warn(`[delta-fetch] 跳过增量清单：${String(error)}`);
  }
}

main();
