#!/usr/bin/env node
/* eslint-env node */
/**
 * 为 Release 里的 Android 安装包生成增量更新清单（v2.8.1）。
 *
 * 用法：
 *   node scripts/writeDeltaManifests.js [输入目录=artifacts] [输出目录=输入目录]
 *
 * 输入目录中应包含 `ZTV-v<版本>-android.apk` / `ZTV-v<版本>-android-tv.apk`
 * （由 release.yml 的 Android 任务产出并汇总到 artifacts/）。
 * 输出：
 *   <输出目录>/ZTV-v<版本>-android.delta.json
 *   <输出目录>/ZTV-v<版本>-android-tv.delta.json
 *
 * 清单会随其它 Release 资产一起上传（softprops files: artifacts/*），
 * 同时由 pages.yml 拉取后发布到 https://zqryv.github.io/ZTV/deltas/ 下，
 * 供客户端在下载更新前获取。
 */
const fs = require("fs");
const path = require("path");
const { buildManifest, validateManifest, manifestNameForAsset } = require("./deltaManifest");

const ROOT = path.resolve(__dirname, "..");
const inputDir = path.resolve(process.cwd(), process.argv[2] || "artifacts");
const outputDir = path.resolve(process.cwd(), process.argv[3] || process.argv[2] || "artifacts");

const readBuildInfo = () => {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, "build-info.json"), "utf8"));
  } catch {
    return {};
  }
};

const readVersion = () => {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version || "0.0.0";
  } catch {
    return "0.0.0";
  }
};

const main = () => {
  if (!fs.existsSync(inputDir)) {
    console.error(`[delta] 输入目录不存在: ${inputDir}`);
    process.exit(1);
  }
  const buildInfo = readBuildInfo();
  const version = buildInfo.version || readVersion();
  const buildId = buildInfo.buildId || process.env.BUILD_ID || "";
  const builtAt = buildInfo.builtAt || new Date().toISOString();

  const assets = fs
    .readdirSync(inputDir)
    .filter((name) => /^ZTV-v.+-(android|android-tv)\.apk$/i.test(name))
    .sort();

  if (assets.length === 0) {
    // 不当作错误：某个平台可能构建失败，Release 仍会发布其它平台的包
    console.warn(`[delta] ${inputDir} 下没有 Android 安装包，跳过清单生成`);
    return;
  }

  fs.mkdirSync(outputDir, { recursive: true });
  for (const asset of assets) {
    const abs = path.join(inputDir, asset);
    const buffer = fs.readFileSync(abs);
    const manifest = buildManifest(buffer, { asset, version, buildId, builtAt });
    if (!validateManifest(manifest)) {
      console.error(`[delta] 清单自检失败: ${asset}`);
      process.exit(1);
    }
    const outName = manifestNameForAsset(asset);
    const outAbs = path.join(outputDir, outName);
    // 紧凑输出：清单会被频繁下载，空白字符纯属浪费
    fs.writeFileSync(outAbs, `${JSON.stringify(manifest)}\n`, "utf8");
    const kb = (fs.statSync(outAbs).size / 1024).toFixed(1);
    console.log(
      `[delta] ${asset}: ${manifest.chunkCount} 块 / ${manifest.size} 字节 / 清单 ${kb}KB -> ${outName}`
    );
  }
};

main();
