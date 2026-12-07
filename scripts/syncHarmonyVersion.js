#!/usr/bin/env node
/**
 * 把版本号同步到鸿蒙工程（v2.8.1）。
 *
 * ## 为什么需要这个脚本
 *
 * 鸿蒙工程的版本号分散在三个文件：
 *   harmony/AppScope/app.json5     -> versionName / versionCode
 *   harmony/oh-package.json5       -> version
 *   harmony/entry/oh-package.json5 -> version
 *
 * 手工同步容易漏，而且 `versionCode` 是整数（不能写 2.8.1），
 * 需要一条确定的换算规则。这里用 `MAJOR*1_000_000 + MINOR*1_000 + PATCH`：
 *
 *   2.8.0 -> 2008000
 *   2.8.1 -> 2008001
 *   2.9.0 -> 2009000
 *
 * 规则保证「版本号越大，versionCode 越大」，满足鸿蒙的升级判定；
 * 同时在 2.10.0 之后依然单调递增（2.10.0 -> 2010000）。
 *
 * 用法：
 *   node scripts/syncHarmonyVersion.js          # 从 package.json 读取并写入
 *   node scripts/syncHarmonyVersion.js --check  # 只校验，不一致则退出码 1
 */
const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "..");
const readJson = (rel) => JSON.parse(fs.readFileSync(path.resolve(root, rel), "utf8"));
const readText = (rel) => fs.readFileSync(path.resolve(root, rel), "utf8");
const writeText = (rel, text) => fs.writeFileSync(path.resolve(root, rel), text);

const CHECK = process.argv.includes("--check");

const version = readJson("package.json").version;
const parts = version.split(".").map((n) => Number.parseInt(n, 10) || 0);
if (parts.length < 3) {
  console.error(`[harmony-version] 版本号格式无法解析: ${version}`);
  process.exit(1);
}
const [major, minor, patch] = parts;
const versionCode = major * 1000000 + minor * 1000 + patch;

/** 只替换已有字段，保留 json5 的注释与排版 */
const patchJson5 = (rel, replacers) => {
  const before = readText(rel);
  let after = before;
  for (const [pattern, replacement] of replacers) {
    after = after.replace(pattern, replacement);
  }
  if (after === before) return { rel, changed: false, before };
  if (!CHECK) writeText(rel, after);
  return { rel, changed: true, before };
};

const edits = [
  patchJson5("harmony/AppScope/app.json5", [
    [/"versionName":\s*"[\d.]+"/, `"versionName": "${version}"`],
    [/"versionCode":\s*\d+/, `"versionCode": ${versionCode}`],
  ]),
  patchJson5("harmony/oh-package.json5", [[/"version":\s*"[\d.]+"/, `"version": "${version}"`]]),
  patchJson5("harmony/entry/oh-package.json5", [
    [/"version":\s*"[\d.]+"/, `"version": "${version}"`],
  ]),
];

const changed = edits.filter((e) => e.changed);

if (CHECK) {
  if (changed.length) {
    console.error(`[harmony-version] 不一致: ${changed.map((e) => e.rel).join(", ")}`);
    console.error(`[harmony-version] 期望 versionName=${version} versionCode=${versionCode}`);
    process.exit(1);
  }
  console.log(`[harmony-version] OK ${version} (versionCode ${versionCode})`);
} else {
  console.log(
    `[harmony-version] ${version} -> versionCode ${versionCode}，更新 ${changed.length} 个文件` +
      (changed.length ? `: ${changed.map((e) => e.rel).join(", ")}` : ""),
  );
}
