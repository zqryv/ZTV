#!/usr/bin/env node
/**
 * 音频源可用性校验（开发/发版前执行）：node scripts/verifyAudioSources.js
 *
 * 内置曲目 / 电台已全部移除，因此本脚本只校验：
 *  - iTunes 浏览 / 中文搜索地区回退 / 音乐电台兜底 / radio-browser 在线目录；
 *  - 内置数组为空，确认首启没有预置内容；
 *  - 用户自定义音源的持久化路径仍在（新增 / 删除函数存在）。
 */
const ts = require("typescript");
const Module = require("module");
const path = require("path");
const fs = require("fs");

const root = path.resolve(__dirname, "..");
const read = (rel) => fs.readFileSync(path.resolve(root, rel), "utf8");
const HTTPS = (u) => typeof u === "string" && u.startsWith("https://");

/** 极简 TS 加载器：支持 @/ 别名，便于在 Node 里直接跑纯 TS 数据/服务层 */
function loadTs(rel) {
  const file = path.resolve(root, rel);
  const src = read(rel);
  const out = ts.transpileModule(src, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;
  const mod = new Module(file, module);
  mod.filename = file;
  mod.paths = Module._nodeModulePaths(path.dirname(file));
  const originalRequire = mod.require.bind(mod);
  mod.require = (id) => (id.startsWith("@/") ? loadTs(id.slice(2) + ".ts") : originalRequire(id));
  mod._compile(out, file);
  return mod.exports;
}

const results = [];
function check(name, ok, detail = "") {
  results.push(Boolean(ok));
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " | " + detail : ""}`);
}

(async () => {
  const service = loadTs("services/onlineMusic.ts");
  const library = loadTs("constants/AudioLibrary.ts");

  try {
    const latest = await service.browseMusicByGenre("流行", "全部", 8);
    check("iTunes 浏览最新单曲", latest.length > 0, `${latest.length} 首，首条 ${latest[0]?.title || "-"}`);
    check("在线单曲地址均为 https", latest.every((t) => HTTPS(t.url)));
  } catch (e) {
    check("iTunes 浏览最新单曲", false, e.message);
  }

  try {
    const cn = await service.searchLatestMusic("周杰伦", "中国大陆", 8);
    check("中国大陆中文搜索地区回退", cn.length > 0, `${cn.length} 首，首条 ${cn[0]?.title || "-"}`);
  } catch (e) {
    check("中国区中文搜索地区回退", false, e.message);
  }

  try {
    const channels = await service.fetchMusicChannels("中国大陆", "全部", 8);
    check("音乐电台兜底音源", channels.length > 0, `${channels.length} 个，首条 ${channels[0]?.title || "-"}`);
    check("音乐电台标记为直播流", channels.every((t) => t.isLive === true && HTTPS(t.url)));
  } catch (e) {
    check("音乐电台兜底音源", false, e.message);
  }

  try {
    const stations = await service.loadOnlineStations("全部", "全部", 8);
    check("radio-browser 在线目录", stations.length > 0, `${stations.length} 个，首条 ${stations[0]?.name || "-"}`);
  } catch (e) {
    check("radio-browser 在线目录", false, e.message);
  }

  check("内置曲目已清空", library.BUILTIN_TRACKS.length === 0, `${library.BUILTIN_TRACKS.length} 项`);
  check("内置电台已清空", library.BUILTIN_RADIO_STATIONS.length === 0, `${library.BUILTIN_RADIO_STATIONS.length} 项`);
  check("歌单框架不含预置曲目",
    library.BUILTIN_PLAYLISTS.every((p) => p.trackIds.length === 0),
    `${library.BUILTIN_PLAYLISTS.length} 个歌单`);

  const liveSources = loadTs("constants/LiveSources.ts");
  check("内置直播源已清空", liveSources.DEFAULT_LIVE_SOURCES.sources.length === 0 &&
    liveSources.DEFAULT_LIVE_SOURCES.bindings.tv === null &&
    liveSources.DEFAULT_LIVE_SOURCES.bindings.mtv === null);
  const normalized = liveSources.normalizeLiveSourcesConfig({
    version: 1,
    sources: [{ id: "builtin-tv-cn", name: "旧内置源", url: "https://example.com/a.m3u8", createdAt: 0 }],
    bindings: { tv: "builtin-tv-cn", mtv: null },
  });
  check("旧内置直播源不会重新注入", normalized.sources.length === 0 && normalized.bindings.tv === null);

  const storeText = read("stores/audioStore.ts");
  check("用户自定义音源增删与持久化保留",
    storeText.includes("addCustomTrack") && storeText.includes("removeCustomTrack") &&
    storeText.includes("addCustomStation") && storeText.includes("removeCustomStation") &&
    storeText.includes("CUSTOM_TRACKS") && storeText.includes("CUSTOM_STATIONS"));

  const passed = results.filter(Boolean).length;
  console.log(`\nRESULT ${passed}/${results.length}`);
  process.exit(passed === results.length ? 0 : 1);
})().catch((e) => {
  console.error("FATAL", e);
  process.exit(1);
});
