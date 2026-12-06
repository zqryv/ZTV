#!/usr/bin/env node
/**
 * v2.3.0 重构静态校验：node scripts/verifyRefactor.js
 *
 * 覆盖四组不变式：
 *  1) 三界面按新设计稿落地（统一紧凑标尺 + 大屏左右分栏 + 键盘独立面板）；
 *  2) 「音乐播放」统一更名为「在线音乐」，且入口 / 导航 / 元信息一致；
 *  3) 更新链路修复（并发竞速 / 缓存 / 多源下载 / 断点续传 / 停滞检测）；
 *  4) 内置音源按地区覆盖、地址合法、业务功能未被界面重构破坏。
 */
const ts = require("typescript");
const Module = require("module");
const path = require("path");
const fs = require("fs");

const root = path.resolve(__dirname, "..");
const read = (rel) => fs.readFileSync(path.resolve(root, rel), "utf8");
/** 文件存在才读，避免「断言某文件已删除」时脚本本身先崩掉 */
const exists = (rel) => fs.existsSync(path.resolve(root, rel));
const has = (rel, text) => exists(rel) && read(rel).includes(text);

/** 极简 TS 加载器，直接读取项目里的真实常量 */
function loadTs(rel) {
  const file = path.resolve(root, rel);
  const src = fs.readFileSync(file, "utf8");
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

// ── 1. 设计落地 ───────────────────────────────────────────────────────────
check("统一紧凑标尺存在", has("utils/DesignTokens.ts", "useCompactLayout") &&
  has("utils/DesignTokens.ts", "getCompactMetrics"));
check("标尺按栏宽推导封面且受可用高度约束",
  has("utils/LargeScreen.ts", "leftWidth * coverRatio") &&
  has("utils/LargeScreen.ts", "contentHeight * 0.34"));

for (const page of ["modules/search/SearchScreen.tsx", "modules/radio/RadioScreen.tsx", "modules/music/MusicScreen.tsx"]) {
  check(`${page} 使用统一标尺`, has(page, "useCompactLayout"));
  check(`${page} 大屏左右分栏`, has(page, "columnsWide") && has(page, "leftColumnWide"));
}
// v2.8.0：自绘屏幕键盘与拼音 IME 已按 2.0 的方式移除，输入统一走系统 /
// 遥控器自带键盘。关键是「按一下就把焦点交给 TextInput」这条路径必须存在，
// 否则电视端仍然打不出字。
check("自绘屏幕键盘与拼音 IME 已移除",
  !exists("components/SearchKeyboard.tsx") && !exists("utils/pinyinIme.ts") &&
  !has("modules/search/SearchScreen.tsx", "SearchKeyboard"));
check("搜索框走系统 / 遥控器自带键盘",
  has("modules/search/SearchScreen.tsx", "showSoftInputOnFocus") &&
  has("modules/search/SearchScreen.tsx", "textInputRef.current?.focus()") &&
  has("modules/search/SearchScreen.tsx", "onSubmitEditing"));
check("音乐封面尺寸取自标尺", has("modules/music/MusicScreen.tsx", "const coverSize = metrics.coverSize"));
check("右栏曲目网格与精选歌单", has("modules/music/MusicScreen.tsx", "gridColumns") && has("modules/music/MusicScreen.tsx", "精选歌单"));
check("搜索页 TOP5 与猜你想搜", has("modules/search/SearchScreen.tsx", "HOT_TOP_ITEMS.slice(0, 5)") && has("modules/search/SearchScreen.tsx", "猜你想搜"));
check("收音机电视单列 / 桌面双列", has("modules/radio/RadioScreen.tsx", "isTVLike ? 1 : isWide ? 2 : 1"));

// ── 2. 更名 ───────────────────────────────────────────────────────────────
check("首页分类改为在线音乐", has("stores/homeStore.ts", 'title: "在线音乐"') &&
  !has("stores/homeStore.ts", 'title: "音乐播放"'));
check("音乐页标题改为在线音乐", has("modules/music/MusicScreen.tsx", 'title="在线音乐"') &&
  has("modules/music/MusicScreen.tsx", "在线音乐</ThemedText>"));
check("侧边栏导航同步更名", has("components/navigation/TabletSidebarNavigator.tsx", "在线音乐"));
check("底部/Tab 导航同步更名", has("components/MobileBottomNavigation.tsx", "在线音乐") &&
  has("components/navigation/MobileTabContainer.tsx", "在线音乐"));
check("PWA 与 HTML 元信息同步", has("public/manifest.json", "在线音乐") && has("app/+html.tsx", "在线音乐"));

// ── 3. 更新链路 ───────────────────────────────────────────────────────────
check("版本源并发竞速", has("services/updateService.ts", "firstFulfilled") &&
  has("services/updateService.ts", "raceVersionInfo"));
check("镜像地址修正为 /main/package.json", has("constants/UpdateConfig.ts", "/main/package.json?t=${Date.now()}"));
check("时间戳在请求时生成", has("constants/UpdateConfig.ts", "getVersionMirrorUrls()") &&
  has("services/updateService.ts", "UPDATE_CONFIG.getVersionMirrorUrls()"));
check("检查结果缓存与并发去重", has("services/updateService.ts", "CACHE_TTL_MS") &&
  has("services/updateService.ts", "inFlight"));
check("手动检查强制刷新 / 静默复用缓存", has("stores/updateStore.ts", "updateService.checkVersion(!silent)"));
check("自动检查等待初始化完成", has("app/_layout.tsx", "!initialized") &&
  has("stores/updateStore.ts", "initialized: true"));
check("多下载源候选", has("constants/UpdateConfig.ts", "getDownloadCandidates") &&
  has("stores/updateStore.ts", "UPDATE_CONFIG.getDownloadCandidates"));
// v2.7.0：下载改为 Range 分块续传；断言从「旧 resumeData / 停滞看门狗」
// 改为验证分块引擎、跨源一致性校验与完整性校验真实存在。
check("下载分块续传与完整性校验",
  has("services/updateDownloader.ts", "CHUNK_SIZE") &&
  has("services/updateDownloader.ts", "bytes=${start}-${end}") &&
  has("services/updateDownloader.ts", "MIN_ASSET_BYTES") &&
  has("services/updateService.ts", "downloadAsset"));
check("跨镜像续传有同源一致性校验",
  has("services/updateDownloader.ts", "chunkFingerprint") &&
  has("services/updateDownloader.ts", "丢弃已下分块"));
// 指纹必须落盘，否则「下到 60% 杀进程、次日重开」时会信任旧分块拼出坏包
check("同源指纹落盘以支持跨进程校验",
  has("services/updateDownloader.ts", "fingerprint.meta") &&
  has("services/updateDownloader.ts", "writeStoredFingerprint") &&
  has("services/updateDownloader.ts", "readStoredFingerprint"));
check("下载失败按原因归类并给出可操作提示",
  has("utils/updateErrors.ts", "classifyUpdateFailure") &&
  has("utils/updateErrors.ts", "summarizeFailures") &&
  has("stores/updateStore.ts", "getLastDownloadFailures"));
check("版本号不变也能感知更新（构建指纹）", has("services/updateService.ts", "isUpdateAvailable(remoteVersion: string, remoteBuildId") &&
  has("services/updateService.ts", "getLocalBuildId()") &&
  has("constants/UpdateConfig.ts", "getBuildInfoUrls") &&
  has("constants/BuildInfo.ts", "getLocalBuildId"));
check("构建指纹生成脚本", has("scripts/writeBuildInfo.js", "hashBytes") &&
  has("scripts/writeBuildInfo.js", "buildId") &&
  has("scripts/writeBuildInfo.js", "--check"));
check("静默检查发现更新也会弹窗", has("stores/updateStore.ts", "shouldShow") &&
  has("stores/updateStore.ts", "!silent || !alreadyNotified"));
check("跳过按构建指纹记忆", has("stores/updateStore.ts", "NOTIFIED_BUILD") &&
  has("stores/updateStore.ts", "remoteBuildId || remoteVersion"));
check("发布链路内置指纹", has(".github/workflows/release.yml", "writeBuildInfo.js") &&
  has(".github/workflows/pages.yml", "writeBuildInfo.js") &&
  has("scripts/preparePages.js", "build-info.json"));
check("在线音源并发检索", has("services/onlineMusic.ts", "Promise.all(requests)") &&
  has("services/onlineMusic.ts", "firstValid"));

// ── 4. 音源覆盖与功能保留 ─────────────────────────────────────────────────
const library = loadTs("constants/AudioLibrary.ts");
const service = loadTs("services/onlineMusic.ts");
const REQUIRED_REGIONS = ["中国大陆", "中国台湾", "美国"];
const HTTPS = (u) => typeof u === "string" && u.startsWith("https://");

check("音乐地区含中国大陆/中国台湾/美国",
  REQUIRED_REGIONS.every((r) => library.MUSIC_COUNTRIES.includes(r)), library.MUSIC_COUNTRIES.join("/"));
check("电台地区含中国大陆/中国台湾/美国",
  REQUIRED_REGIONS.every((r) => library.RADIO_COUNTRIES.includes(r)), library.RADIO_COUNTRIES.join("/"));
check("地区检索码包含新标签",
  REQUIRED_REGIONS.every((r) => !!service.RADIO_COUNTRY_CODES[r] && !!service.ITUNES_COUNTRY_CODES[r]));
check("旧地区标签保持兼容", !!service.RADIO_COUNTRY_CODES["中国"] && !!service.ITUNES_COUNTRY_CODES["欧美"]);

check("内置曲目 / 电台 / 直播源均已清空",
  library.BUILTIN_TRACKS.length === 0 && library.BUILTIN_RADIO_STATIONS.length === 0 &&
  loadTs("constants/LiveSources.ts").DEFAULT_LIVE_SOURCES.sources.length === 0);

check("收音机保留失焦停止与资源释放", has("modules/radio/RadioScreen.tsx", "useFocusEffect") &&
  has("modules/radio/RadioScreen.tsx", "audioPlayer.stop()"));
check("收音机保留自定义电台与遥控器", has("modules/radio/RadioScreen.tsx", "addCustomStation") &&
  has("modules/radio/RadioScreen.tsx", "useSafeTVEventHandler"));
check("在线音乐保留失焦停止与三级降级", has("modules/music/MusicScreen.tsx", "useFocusEffect") &&
  has("modules/music/MusicScreen.tsx", "fetchMusicChannels") && has("modules/music/MusicScreen.tsx", "browseMusicByGenre"));
// 不依赖 `={true}` 这种写法细节：`editable` 与 `editable={true}` 等价，
// 断言要检查的是「有没有打开这三个能力」，不是代码风格。
const hasFlag = (rel, flag) =>
  exists(rel) && new RegExp(`\\b${flag}(\\s*=\\s*\\{?\\s*true\\s*\\}?)?[\\s\\n/>]`).test(read(rel));
check("两页搜索框使用原生输入且可聚焦",
  hasFlag("components/SearchInput.tsx", "editable") &&
  hasFlag("components/SearchInput.tsx", "focusable") &&
  hasFlag("components/SearchInput.tsx", "showSoftInputOnFocus") &&
  // 搜索页自己内联了输入框（不再引用 SearchInput），但同样必须可编辑可聚焦
  hasFlag("modules/search/SearchScreen.tsx", "editable") &&
  hasFlag("modules/search/SearchScreen.tsx", "focusable") &&
  hasFlag("modules/search/SearchScreen.tsx", "showSoftInputOnFocus") &&
  has("modules/music/MusicScreen.tsx", "<SearchInput"));
check("添加源弹窗输入框与保存按钮可聚焦",
  has("modules/radio/RadioScreen.tsx", "autoFocus={addModalVisible}") &&
  has("modules/music/MusicScreen.tsx", "autoFocus={addModalVisible}") &&
  has("modules/radio/RadioScreen.tsx", "添加并播放") &&
  has("modules/music/MusicScreen.tsx", "添加并播放"));
check("搜索保留拼音首字母与远程输入", has("modules/search/SearchScreen.tsx", "matchesInitials") &&
  has("modules/search/SearchScreen.tsx", "RemoteControlModal"));

// ── 5. 版本号一致 ─────────────────────────────────────────────────────────
// 版本号不写死：从 package.json 读基准值，避免每次发版都要改脚本
const versions = ["package.json", "app.json", "desktop/package.json"].map((f) => {
  const match = read(f).match(/"version"\s*:\s*"([\d.]+)"/);
  return match ? match[1] : "?";
});
const baseVersion = versions[0];
check(`三处版本号统一为 ${baseVersion}`, versions.every((v) => v === baseVersion), versions.join("/"));
check("模块化路由薄壳", ["app/search.tsx", "app/music.tsx", "app/radio.tsx"].every((f) =>
  has(f, "export default Screen") && has(f, "@/modules/")));
check("在线音乐核心与离线缓存框架保留",
  has("modules/music/MusicScreen.tsx", "loadMusicCore") &&
  has("modules/radio/RadioScreen.tsx", "cacheProgram"));
check("国内/海外双通道更新",
  has("constants/UpdateConfig.ts", "DOMESTIC_VERSION_MIRRORS") &&
  has("constants/UpdateConfig.ts", "OVERSEAS_VERSION_MIRRORS") &&
  has("services/updateChannels.ts", "getUpdateRegion"));

const passed = results.filter(Boolean).length;
console.log(`\nRESULT ${passed}/${results.length}`);
process.exit(passed === results.length ? 0 : 1);
