#!/usr/bin/env node
/**
 * 音频源可用性校验（开发/发版前执行）：node scripts/verifyAudioSources.js
 *
 * 内置曲目 / 电台已全部移除，因此本脚本只校验：
 *  - 多曲库聚合检索 / 榜单 / 取流解析（v2.8.1 起替代 iTunes 试听）；
 *  - 音乐电台兜底音源 / radio-browser 在线目录；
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
  mod.require = (id) => {
    if (id.startsWith("@/")) return loadTs(id.slice(2) + ".ts");
    // 相对引用同样走 TS 加载器（服务层之间会互相 import）
    if (id.startsWith("./") || id.startsWith("../")) {
      const target = path.resolve(path.dirname(file), id);
      const rel = path.relative(root, target).replace(/\\/g, "/");
      if (fs.existsSync(target + ".ts")) return loadTs(rel + ".ts");
      if (fs.existsSync(path.join(target, "index.ts"))) return loadTs(rel + "/index.ts");
    }
    return originalRequire(id);
  };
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
  const musicApi = loadTs("services/musicApi.ts");
  const library = loadTs("constants/AudioLibrary.ts");
  const isStream = (u) => typeof u === "string" && /^https?:\/\//.test(u);

  /**
   * v2.8.1：音乐链路改为多曲库聚合。
   * 检索阶段只校验「拿到带曲库 id 的曲目」，播放地址由 resolveStream 单独校验，
   * 因为聚合接口的检索结果本身不带直链（旧断言 `every(url startsWith https)` 已不适用）。
   */
  try {
    const latest = await service.browseMusicByGenre("流行", 8, "all");
    check("在线曲库浏览", latest.length > 0, `${latest.length} 首，首条 ${latest[0]?.title || "-"}`);
    check("检索结果带曲库标识", latest.every((t) => !!t.provider && !!t.providerId),
      `${latest.filter((t) => t.providerId).length}/${latest.length}`);
  } catch (e) {
    check("在线曲库浏览", false, e.message);
  }

  try {
    const cn = await service.searchLatestMusic("周杰伦", "all", 8);
    check("中文歌手多曲库检索", cn.length > 0, `${cn.length} 首，首条 ${cn[0]?.title || "-"}`);
  } catch (e) {
    check("中文歌手多曲库检索", false, e.message);
  }

  try {
    const charts = await service.loadChart("3778678", 8);
    check("官方榜单加载", charts.length > 0, `${charts.length} 首，首条 ${charts[0]?.title || "-"}`);
  } catch (e) {
    check("官方榜单加载", false, e.message);
  }

  try {
    // 取流是「点了能不能响」的关键：这里真的解析一次播放地址
    const sample = (await service.searchLatestMusic("晴天", "all", 3))[0];
    if (!sample) {
      check("播放地址解析", false, "无检索结果");
    } else {
      const stream = await musicApi.resolveStream(sample, "320");
      check("播放地址解析", isStream(stream.url), `${stream.provider} ${stream.quality} ${stream.url.slice(0, 48)}…`);
    }
  } catch (e) {
    check("播放地址解析", false, e.message);
  }

  try {
    const channels = await service.fetchMusicChannels("中国大陆", "全部", 8);
    check("音乐电台兜底音源", channels.length > 0, `${channels.length} 个，首条 ${channels[0]?.title || "-"}`);
    check("音乐电台标记为直播流", channels.every((t) => t.isLive === true && isStream(t.url)));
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
  check("内置精选电视源已启用并绑定电视入口（ck_tv 移植）",
    liveSources.DEFAULT_LIVE_SOURCES.sources.length === 1 &&
    liveSources.DEFAULT_LIVE_SOURCES.bindings.tv === liveSources.BUILTIN_TV_SOURCE_ID &&
    liveSources.DEFAULT_LIVE_SOURCES.bindings.mtv === null);
  const normalized = liveSources.normalizeLiveSourcesConfig({
    version: 1,
    sources: [{ id: "builtin-tv-cn", name: "旧内置源", url: "https://example.com/a.m3u8", createdAt: 0 }],
    bindings: { tv: "builtin-tv-cn", mtv: null },
  });
  check("历史废弃内置直播源不重新注入，改用新版内置精选源",
    normalized.sources.every((s) => s.id !== "builtin-tv-cn") &&
    normalized.sources.length === 1 &&
    normalized.bindings.tv === liveSources.BUILTIN_TV_SOURCE_ID);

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
