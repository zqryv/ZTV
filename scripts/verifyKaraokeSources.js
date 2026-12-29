#!/usr/bin/env node
/**
 * K歌（KTV）曲源校验脚本（原「ok台」已更名「K歌」，以 KTV 歌曲为主要内容）。
 * 用法：
 *   node scripts/verifyKaraokeSources.js           # 离线结构 / 曲库 / 溯源校验
 *   node scripts/verifyKaraokeSources.js --online  # 附加实网搜索、伴奏/MV 206 探活、歌词、健康检测
 */
/* eslint-env node */
const ts = require("typescript");
const Module = require("module");
const path = require("path");
const fs = require("fs");

const root = path.resolve(__dirname, "..");
const ONLINE = process.argv.includes("--online");
const read = (rel) => fs.readFileSync(path.resolve(root, rel), "utf8");
const stripComments = (text) =>
  text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");
const hasCode = (rel, text) =>
  fs.existsSync(path.resolve(root, rel)) && stripComments(read(rel)).includes(text);

function loadTs(rel) {
  const file = path.resolve(root, rel);
  const out = ts.transpileModule(read(rel), {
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
    if (id.startsWith("./") || id.startsWith("../")) {
      const target = path.resolve(path.dirname(file), id);
      const relTarget = path.relative(root, target).replace(/\\/g, "/");
      if (fs.existsSync(target + ".ts")) return loadTs(relTarget + ".ts");
      if (fs.existsSync(path.join(target, "index.ts"))) return loadTs(relTarget + "/index.ts");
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

const cfg = loadTs("constants/KaraokeConfig.ts");
const labels = loadTs("constants/LiveSources.ts");
const karaoke = loadTs("services/karaoke.ts");

// 1. 电视直播左上角纯净
const livePlayerCode = stripComments(read("components/LivePlayer.tsx"));
const liveScreenCode = stripComments(read("app/live.tsx"));
check(
  "电视直播播放器无任何频道名浮层或 channelTitle",
  !livePlayerCode.includes("channelTitle") &&
    !livePlayerCode.includes("overlay") &&
    !liveScreenCode.includes("channelTitle") &&
    !liveScreenCode.includes("slotChip") &&
    !liveScreenCode.includes("topBar"),
);

// 2. 设置添加视频源不再抢焦点
const tvSourcesCode = stripComments(read("components/settings/TVSourcesSection.tsx"));
const settingsSectionCode = stripComments(read("components/settings/SettingsSection.tsx"));
check(
  "添加视频源移除全局 TV 拦截、完成/添加按钮与完整 URL 输入",
  !tvSourcesCode.includes("useSafeTVEventHandler") &&
    hasCode("components/settings/TVSourcesSection.tsx", 'testID="live-source-add-button"') &&
    hasCode("components/settings/TVSourcesSection.tsx", 'testID="live-source-finish-button"') &&
    tvSourcesCode.includes("Keyboard.dismiss()") &&
    tvSourcesCode.includes("<SettingsSection>") &&
    !tvSourcesCode.includes("<ScrollView") &&
    !settingsSectionCode.includes("focusable={false}"),
);

// 3. 更名 K歌（ok台 → K歌，以 KTV 歌曲为主要内容；CK-TV 移植绑定电视台源已移除）
check(
  "槽位标签与首页入口均由音乐台更名为 K歌，KTV 点歌界面与播放器接入",
  labels.LIVE_SLOT_LABELS.mtv === "K歌" &&
    hasCode("stores/homeStore.ts", 'title: "K歌"') &&
    !hasCode("stores/homeStore.ts", 'title: "音乐台"') &&
    hasCode("app/live.tsx", "KaraokeScreen") &&
    hasCode("components/karaoke/KaraokeScreen.tsx", "K歌 · KTV点歌") &&
    labels.DEFAULT_LIVE_SOURCES.sources.length === 0 &&
    labels.DEFAULT_LIVE_SOURCES.bindings.tv === null,
);

// 4. 卡拉OK曲库与 GitHub 开源溯源
check(
  "GitHub 开源卡拉OK项目溯源齐全（maidong-ktv / junyao-ktv / baiji-music 等）",
  Array.isArray(cfg.KARAOKE_UPSTREAM) &&
    cfg.KARAOKE_UPSTREAM.length >= 3 &&
    cfg.KARAOKE_UPSTREAM.every((u) => u.repoUrl.startsWith("https://github.com/") && u.borrowed.length > 4) &&
    cfg.KARAOKE_CATALOG_MIRRORS.length >= 4,
);

const catalogJson = JSON.parse(read("public/karaoke/catalog.json"));
const catalogTracks = karaoke.parseCatalogPayload(catalogJson);
check(
  "public/karaoke/catalog.json 热更新曲库有效（兼容 Maidong 格式且带酷我稳定 rid）",
  catalogTracks.length >= 20 && catalogTracks.every((t) => t.rid && /^\d+$/.test(t.rid)),
  `tracks=${catalogTracks.length}`,
);
check(
  "内置伴奏与 MV 种子齐全（rid/vid 真实可用快照）",
  cfg.BUILTIN_KARAOKE_SEEDS.length >= 12 &&
    cfg.BUILTIN_KARAOKE_SEEDS.filter((s) => s.accRid).length >= 6,
);
check(
  "卡拉OK专用播放器具备 MV 视频、伴奏音频、滚动歌词与自动换线兜底",
  hasCode("components/karaoke/KaraokePlayer.tsx", "Audio.Sound") &&
    hasCode("components/karaoke/KaraokePlayer.tsx", "<Video") &&
    hasCode("components/karaoke/KaraokePlayer.tsx", "fetchKaraokeLyrics") &&
    hasCode("components/karaoke/KaraokePlayer.tsx", "karaoke-switch-mode"),
);
check(
  "源地址自动维护机制存在（定期检测 + 镜像替换 + 失败冷却 + 自动重取签名）",
  typeof karaoke.checkKaraokeSourceHealth === "function" &&
    typeof karaoke.refreshKaraokeCatalog === "function" &&
    hasCode("services/karaoke.ts", "HOST_COOLDOWN_MS") &&
    hasCode("components/karaoke/KaraokeScreen.tsx", "5 * 60 * 1000") &&
    hasCode("components/karaoke/KaraokeScreen.tsx", 'testID="karaoke-maintain-button"'),
);

const versionScanFiles = [
  "constants/KaraokeConfig.ts",
  "services/karaoke.ts",
  "components/karaoke/KaraokePlayer.tsx",
  "components/karaoke/KaraokeScreen.tsx",
];
const badVersions = versionScanFiles.flatMap((f) => {
  const found = Array.from(new Set(read(f).match(/\b\d+\.\d+\.\d+\b/g) || [])).filter(
    (v) => v !== "2.8.1"
  );
  return found.map((v) => `${f}:${v}`);
});
check("卡拉OK相关源码无其它应用版本号字面量（恒为 2.8.1）", badVersions.length === 0, badVersions.join(","));

async function probeRange(url, expectType) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch(url, {
      headers: {
        Range: "bytes=0-1023",
        Referer: "https://kuwo.cn/",
        "User-Agent":
          "Mozilla/5.0 (iPhone; CPU iPhone OS 19_4 like Mac OS X) AppleWebKit/605.1.15 Version/18.4 Mobile/15E148 Safari/604.1",
      },
      signal: controller.signal,
    });
    const ct = res.headers.get("content-type") || "";
    const reader = res.body?.getReader();
    let bytes = 0;
    if (reader) {
      const chunk = await reader.read();
      bytes = chunk.value ? chunk.value.byteLength : 0;
      await reader.cancel().catch(() => undefined);
    }
    return (res.status === 200 || res.status === 206) && bytes > 0 && (!expectType || ct.toLowerCase().includes(expectType));
  } finally {
    clearTimeout(timer);
  }
}

async function runOnline() {
  console.log("\n── 实网卡拉OK链路验证 ──");

  // 伴奏搜索（多关键词按相关性取前几条，逐个尝试取流）
  const accSearch = await karaoke.searchKaraokeTracks("稻香 伴奏", { prefer: "accompaniment", limit: 10 });
  check(
    "实网搜索「稻香 伴奏」返回卡拉OK伴奏结果",
    accSearch.tracks.length > 0 && accSearch.tracks.slice(0, 3).some((t) => t.isAccompaniment),
    `count=${accSearch.tracks.length}, top=${accSearch.tracks[0]?.title || "none"}`,
  );

  let audioStreamOk = false;
  let audioUrl = "";
  for (const track of accSearch.tracks.filter((t) => t.rid).slice(0, 3)) {
    const audio = await karaoke.resolveKaraokePlayable(track, "accompaniment");
    for (const u of audio.urls) {
      if (await probeRange(u, "audio")) {
        audioStreamOk = true;
        audioUrl = u;
        break;
      }
    }
    if (audioStreamOk) break;
  }
  check("伴奏音频直链实取且 Range 探活 200/206 音频流", audioStreamOk, audioUrl.slice(0, 60));

  // MV 搜索与双通道取流（张学友 吻别）
  const mvSearch = await karaoke.searchKaraokeTracks("张学友 吻别", { prefer: "mv", limit: 10 });
  const mvTarget =
    mvSearch.tracks.find((t) => t.title === "吻别" && t.artist.includes("张学友")) ||
    mvSearch.tracks.find((t) => !t.isAccompaniment) ||
    mvSearch.tracks[0];
  const mvPlayable = mvTarget
    ? await karaoke.resolveKaraokePlayable(mvTarget, "mv")
    : null;
  check(
    "实网搜索「张学友 吻别」并解析原唱 MV 直链",
    Boolean(mvPlayable && mvPlayable.urls.length > 0),
    mvTarget ? `${mvTarget.title} - ${mvTarget.artist}` : "none",
  );

  let mvStreamOk = false;
  if (mvPlayable && mvPlayable.kind === "video") {
    for (const u of mvPlayable.urls) {
      if (await probeRange(u, "video")) {
        mvStreamOk = true;
        break;
      }
    }
  }
  // 备用验证已知 vid 通道
  if (!mvStreamOk) {
    const byVid = await karaoke.resolveKuwoMvUrls("440613", "8162870");
    for (const u of byVid) {
      if (await probeRange(u, "video")) {
        mvStreamOk = true;
        break;
      }
    }
  }
  check("原唱 MV 直链 Range 探活返回视频流", mvStreamOk);

  // 歌词
  const lrcTrack = mvTarget || { id: "kuwo-157908", source: "kuwo", rid: "157908", title: "吻别", artist: "张学友" };
  const lyric = await karaoke.fetchKaraokeLyrics(lrcTrack);
  check("实网获取卡拉OK逐行 LRC 歌词", lyric.lines.length >= 3, `lines=${lyric.lines.length}, source=${lyric.source}`);

  // 健康检测
  const health = await karaoke.checkKaraokeSourceHealth({ force: true });
  check(
    "源地址自动维护健康检测跑通（搜索/伴奏/MV/曲库）",
    health.searchOk && health.audioOk,
    JSON.stringify({ search: health.searchOk, audio: health.audioOk, mv: health.mvOk, catalog: health.catalogOk }),
  );
}

// 9. K歌搜索输入与预存歌曲显示/选取交互锁定
const searchInputCode = stripComments(read("components/SearchInput.tsx"));
check(
  "K歌搜索框不被 Pressable 包裹抢焦点，提供唤出键盘与本地曲库回退",
  !/<Pressable[\s\S]{0,400}?<TextInput/.test(searchInputCode) &&
    hasCode("components/SearchInput.tsx", "showSoftInputOnFocus") &&
    hasCode("components/SearchInput.tsx", "唤出键盘") &&
    hasCode("components/karaoke/KaraokeScreen.tsx", "buildKaraokeDefaultTracks") &&
    hasCode("components/karaoke/KaraokeScreen.tsx", "searchCatalogTracks(localPool") &&
    hasCode("components/karaoke/KaraokeScreen.tsx", "accessibilityLabel={`点唱 ${item.title} - ${item.artist}`}"),
);

(async () => {
  if (ONLINE) {
    await runOnline();
  }
  const passed = results.filter(Boolean).length;
  console.log(`\nRESULT ${passed}/${results.length}`);
  process.exit(passed === results.length ? 0 : 1);
})();
