#!/usr/bin/env node
/**
 * 全项目应用版本号一致性校验（当前唯一版本号：2.8.1）。
 * 用法：node scripts/verifyAppVersion.js
 *
 * 说明：本脚本校验软件自身在各平台配置与更新逻辑中的版本号字段。
 * 第三方依赖版本（package.json dependencies / yarn.lock）与本地存储 schema 版本
 * 属于外部组件或结构版本，不属于本软件版本号。
 */
/* eslint-env node */
const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "..");
const EXPECTED = "2.8.1";
const EXPECTED_CODE = 2008001;

const results = [];
function check(name, ok, detail = "") {
  results.push(Boolean(ok));
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " | " + detail : ""}`);
}

const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
const readJson = (rel) => JSON.parse(read(rel));

check("package.json version = 2.8.1", readJson("package.json").version === EXPECTED);
check("app.json expo.version = 2.8.1", readJson("app.json").expo.version === EXPECTED);
check("desktop/package.json version = 2.8.1", readJson("desktop/package.json").version === EXPECTED);

const hRootPkg = read("harmony/oh-package.json5");
const hEntryPkg = read("harmony/entry/oh-package.json5");
check("鸿蒙 oh-package.json5 version = 2.8.1",
  hRootPkg.includes(`"version": "${EXPECTED}"`) && hEntryPkg.includes(`"version": "${EXPECTED}"`));

const hApp = read("harmony/AppScope/app.json5");
check("鸿蒙 AppScope versionName = 2.8.1 且 versionCode = 2008001",
  hApp.includes(`"versionName": "${EXPECTED}"`) && hApp.includes(`"versionCode": ${EXPECTED_CODE}`));

const buildInfo = readJson("build-info.json");
check("build-info.json version / appVersion = 2.8.1",
  buildInfo.version === EXPECTED && buildInfo.appVersion === EXPECTED);

const updateFiles = [
  "constants/UpdateConfig.ts",
  "services/updateService.ts",
  "services/updateChannels.ts",
  "services/updateDownloader.ts",
  "stores/updateStore.ts",
  "components/UpdateModal.tsx",
  "components/settings/UpdateSection.tsx",
  "app/update.tsx",
  "constants/KaraokeConfig.ts",
  "services/karaoke.ts",
  "components/karaoke/KaraokePlayer.tsx",
  "components/karaoke/KaraokeScreen.tsx",
];
for (const rel of updateFiles) {
  const text = read(rel);
  // 匹配语义化版本字面量 x.y.z（忽略第三方组件版本不存在于这些文件）
  const versions = Array.from(new Set(text.match(/\b\d+\.\d+\.\d+\b/g) || []));
  check(`更新逻辑与界面 ${rel} 中出现的版本号仅为 2.8.1`,
    versions.every((v) => v === EXPECTED),
    versions.join(", ") || "无字面量");
}

const eas = readJson("eas.json");
check("eas.json 不含其它应用 version 覆盖",
  !JSON.stringify(eas).includes('"version":') || !/"\d+\.\d+\.\d+"/.test(JSON.stringify(eas)));

const passed = results.filter(Boolean).length;
console.log(`\nRESULT ${passed}/${results.length}`);
process.exit(passed === results.length ? 0 : 1);
