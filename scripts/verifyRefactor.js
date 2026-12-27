#!/usr/bin/env node
/* eslint-env node */
/**
 * 早期版本 重构静态校验：node scripts/verifyRefactor.js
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
/** 剥掉注释后再判断标识符是否存在，避免「说明删了什么」的注释误报 */
const stripComments = (text) =>
  text
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1");
const hasCode = (rel, text) => exists(rel) && stripComments(read(rel)).includes(text);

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
  mod.require = (id) => {
    if (id.startsWith("@/")) return loadTs(id.slice(2) + ".ts");
    // 相对引用也走 TS 加载器（服务层之间会互相 import）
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

// ── 1. 设计落地 ───────────────────────────────────────────────────────────
check("统一紧凑标尺存在", has("utils/DesignTokens.ts", "useCompactLayout") &&
  has("utils/DesignTokens.ts", "getCompactMetrics"));
check("标尺按栏宽推导封面且受可用高度约束",
  has("utils/LargeScreen.ts", "leftWidth * coverRatio") &&
  has("utils/LargeScreen.ts", "contentHeight * 0.34"));

for (const page of ["modules/radio/RadioScreen.tsx", "modules/music/MusicScreen.tsx"]) {
  check(`${page} 使用统一标尺`, has(page, "useCompactLayout"));
}
check("收音机大屏左右分栏", has("modules/radio/RadioScreen.tsx", "columnsWide") &&
  has("modules/radio/RadioScreen.tsx", "leftColumnWide"));
// v2.8.1 MUSIC-UI-R2：音乐页改为「顶部搜索栏 + 全宽结果主区域 + 底部迷你播放条」，
// 与搜索页 R5 一致，不再使用左右分栏 —— 旧版结果被挤到画面最右侧显示不全。
check("音乐页全宽结果区与迷你播放器（无左右分栏）",
  has("modules/music/MusicScreen.tsx", "resultsMain") &&
  has("modules/music/MusicScreen.tsx", 'width: "100%"') &&
  has("modules/music/MusicScreen.tsx", "gridCardWidth") &&
  has("modules/music/MusicScreen.tsx", "miniPlayer") &&
  !has("modules/music/MusicScreen.tsx", "leftColumnWide") &&
  !has("modules/music/MusicScreen.tsx", "columnsWide"));
check("搜索页使用统一标尺", has("modules/search/SearchScreen.tsx", "useCompactLayout"));
// v2.8.1 SEARCH-UI-R5：搜索页改为「顶部搜索栏 + 全宽结果主区域」单列布局，
// 不再使用左右分栏，避免电视 / 投影仪上结果区被左侧探索栏挤压显示不全。
check("搜索页结果占据全宽主区域（无左右分栏）",
  has("modules/search/SearchScreen.tsx", "resultsMain") &&
  has("modules/search/SearchScreen.tsx", 'width: "100%"') &&
  has("modules/search/SearchScreen.tsx", "gridCardWidth") &&
  !has("modules/search/SearchScreen.tsx", "leftColumnWide") &&
  !has("modules/search/SearchScreen.tsx", "columnsWide"));
// 早期版本：自绘屏幕键盘与拼音 IME 已按 2.0 的方式移除，输入统一走系统 /
// 遥控器自带键盘。关键是「按一下就把焦点交给 TextInput」这条路径必须存在，
// 否则电视端仍然打不出字。
check("自绘屏幕键盘与拼音 IME 已移除",
  !exists("components/SearchKeyboard.tsx") && !exists("utils/pinyinIme.ts") &&
  !has("modules/search/SearchScreen.tsx", "SearchKeyboard"));
check("搜索框走系统 / 遥控器自带键盘",
  has("modules/search/SearchScreen.tsx", "showSoftInputOnFocus") &&
  has("modules/search/SearchScreen.tsx", "inputRef.current?.focus()") &&
  has("modules/search/SearchScreen.tsx", "onSubmitEditing"));
check("音乐封面尺寸取自标尺", has("modules/music/MusicScreen.tsx", "const coverSize = metrics.coverSize"));
check("全宽曲目网格与精选榜单", has("modules/music/MusicScreen.tsx", "gridColumns") && has("modules/music/MusicScreen.tsx", "精选榜单"));
// v2.8.1 MUSIC-UI-R2：音乐页搜索框与添加音源全部可输入、播放器紧凑、焦点高亮
check("音乐页搜索框可重新聚焦（blur→focus）并支持清空",
  has("modules/music/MusicScreen.tsx", "focusInput") &&
  has("modules/music/MusicScreen.tsx", "openKeyboard") &&
  has("modules/music/MusicScreen.tsx", "releaseInputFocus") &&
  has("modules/music/MusicScreen.tsx", "KeyboardIcon"));
check("音乐添加音源含分类字段且输入框齐全",
  has("modules/music/MusicScreen.tsx", "newGenre") &&
  has("modules/music/MusicScreen.tsx", "分类（如：流行 / 轻音乐，选填）") &&
  has("modules/music/MusicScreen.tsx", "genreInputRef") &&
  has("modules/music/MusicScreen.tsx", "addCustomTrack(newTitle, newArtist, url, newGenre)") &&
  has("stores/audioStore.ts", "addCustomTrack: (title: string, artist: string, url: string, genre?: string)"));
check("音乐播放器默认紧凑、按需展开",
  has("modules/music/MusicScreen.tsx", "miniPlayer") &&
  has("modules/music/MusicScreen.tsx", "playerSheet") &&
  has("modules/music/MusicScreen.tsx", "Math.min(coverSize, 220)"));
check("音乐页遥控器焦点高亮与当前播放反馈",
  has("modules/music/MusicScreen.tsx", "focusRing") &&
  has("modules/music/MusicScreen.tsx", "gridCardFocused") &&
  has("modules/music/MusicScreen.tsx", "playingBadge") &&
  hasCode("modules/music/MusicScreen.tsx", "播放中"));
// v2.8.1 SEARCH-UI-R5：界面只保留与搜索相关的内容 —— 删除猜你想搜 / 榜单 /
// 探索面板，并删除页头的界面版本与构建指纹信息；首屏只留搜索框与输入引导。
check("搜索页仅显示搜索相关内容（无榜单 / 探索面板 / 版本信息）",
  !hasCode("modules/search/SearchScreen.tsx", "猜你想搜") &&
  !hasCode("modules/search/SearchScreen.tsx", "HOT_TOP_ITEMS") &&
  !hasCode("modules/search/SearchScreen.tsx", "完整榜单") &&
  !hasCode("modules/search/SearchScreen.tsx", "榜单索引") &&
  !hasCode("modules/search/SearchScreen.tsx", "查看界面版本与构建指纹") &&
  !hasCode("modules/search/SearchScreen.tsx", "SEARCH-UI-R4") &&
  hasCode("modules/search/SearchScreen.tsx", "输入片名、剧集、歌曲或歌手开始搜索"));
check("搜索页可重新聚焦与清空搜索框",
  has("modules/search/SearchScreen.tsx", "openKeyboard") &&
  has("modules/search/SearchScreen.tsx", "releaseInputFocus") &&
  has("modules/search/SearchScreen.tsx", "clearKeyword") &&
  has("modules/search/SearchScreen.tsx", 'accessibilityLabel="清空搜索框"'));
// v2.8.1 搜索重建：结果必须按剧合并，否则十几源刷屏。
// 合并逻辑单独成组（modules/search/group.ts），与归一化/打分解耦；
// 类型 TitleGroup 在 types.ts，界面只消费合并后的分组。
check("搜索页按剧合并（一部片一张卡）",
  has("modules/search/group.ts", "groupResults") &&
  has("modules/search/group.ts", "sourceCount") &&
  has("modules/search/types.ts", "TitleGroup") &&
  has("modules/search/SearchScreen.tsx", "sourceCount"));
check("搜索页分批增量渲染与取消",
  has("modules/search/aggregator.ts", "onPartial") &&
  has("modules/search/aggregator.ts", "AbortController") &&
  has("modules/search/SearchScreen.tsx", "AbortController"));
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
// v2.8.1：竞速策略从「先到先得 + 汇总失败」改为 pickBest（可信源早退 + 取最高版本）
check("版本源并发竞速", has("services/updateService.ts", "pickBest") &&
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
// 早期版本：下载改为 Range 分块续传；断言从「旧 resumeData / 停滞看门狗」
// 改为验证分块引擎、跨源一致性校验与完整性校验真实存在。
check("下载分块续传与完整性校验",
  has("services/updateDownloader.ts", "CHUNK_SIZE") &&
  has("services/updateDownloader.ts", "bytes=${start}-${end}") &&
  has("services/updateDownloader.ts", "MIN_ASSET_BYTES") &&
  has("services/updateService.ts", "downloadAsset"));
// v2.8.1：旧实现把镜像 ETag/Last-Modified 拼进资产指纹，换源就清空全部分块从 0 重下，
// 叠加 UI 进度单调不减，表现成「永远卡在 99%」。现在指纹只认整包总长度：
// 只要总长不变（同一次发版的所有镜像必然是同一个包），换源后旧分块全部保留。
check("换源不再清空已下分块（只按总长判断）",
  hasCode("services/updateDownloader.ts", "storedSizeOf(storedRaw)") &&
  hasCode("services/updateDownloader.ts", "writeStoredFingerprint(String(total))") &&
  hasCode("services/updateDownloader.ts", "downloadWholeFromSources"));
// 403/404/416/忽略 Range（回 200）/HTML 页面/超时 → 判死该源，只给失败分块换源
check("分块级换源与死源停用",
  hasCode("services/updateDownloader.ts", "dead.add(") &&
  hasCode("services/updateDownloader.ts", ".sourceFatal") &&
  has("services/updateDownloader.ts", "镜像忽略了 Range（返回 200）"));
// 指纹必须落盘，否则「下到 60% 杀进程、次日重开」时会信任旧分块拼出坏包
check("同源指纹落盘以支持跨进程校验",
  has("services/updateDownloader.ts", "fingerprint.meta") &&
  has("services/updateDownloader.ts", "writeStoredFingerprint") &&
  has("services/updateDownloader.ts", "readStoredFingerprint"));
// v2.8.1：增量更新全链路（CI 生成 CDC 清单 → Pages/Release 分发 → 客户端差异下载 → 展示）
check("增量更新：CDC 清单生成与分发",
  has("scripts/deltaManifest.js", "chunkBuffer") &&
  has("scripts/deltaManifest.js", "buildManifest") &&
  has("scripts/writeDeltaManifests.js", "writeDeltaManifests") &&
  has("scripts/fetchDeltaManifests.js", "deltas") &&
  has(".github/workflows/release.yml", "writeDeltaManifests.js") &&
  has(".github/workflows/release.yml", "pages.yml/dispatches") &&
  has(".github/workflows/pages.yml", "fetchDeltaManifests.js"));
check("增量更新：清单校验与差异规划",
  has("services/updateDelta.ts", "parseDeltaManifest") &&
  has("services/updateDelta.ts", "planDeltaUpdate") &&
  has("services/updateDelta.ts", "reuseFrom") &&
  has("services/updateDelta.ts", "formatDeltaBytes"));
check("增量更新：清单候选地址（Pages 置顶 + 镜像 + 直连）",
  has("constants/UpdateConfig.ts", "getDeltaManifestUrls") &&
  has("constants/UpdateConfig.ts", "getDeltaManifestName") &&
  has("constants/UpdateConfig.ts", "/deltas/"));
check("增量更新：按分块复用 + 仅下变化块 + 失败回退整包",
  hasCode("services/updateDownloader.ts", "downloadDeltaAsset") &&
  hasCode("services/updateDownloader.ts", "blob.fs.slice(") &&
  has("services/updateService.ts", "DELTA_BASE_KEY") &&
  has("services/updateService.ts", "downloadDeltaAsset(") &&
  has("services/updateService.ts", "loadDeltaBase") &&
  has("services/updateService.ts", "getLastDeltaStats"));
check("增量更新：界面展示复用比例与下载量",
  has("components/UpdateModal.tsx", "deltaInfo") &&
  has("components/UpdateModal.tsx", "增量更新完成") &&
  has("stores/updateStore.ts", "deltaInfo"));
check("增量更新：错误归类覆盖增量/分块失败",
  has("utils/updateErrors.ts", "镜像不支持分块下载") &&
  has("utils/updateErrors.ts", "安装包校验失败（SHA-256 不匹配）"));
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
/**
 * v2.8.1：发布不能被单个平台的瞬时失败整轮拖死。
 *
 * 实测事故：某次只改前端（tsc / jest / 五个 verify 全绿），Android TV 的
 * gradle 在 70s 内假失败（依赖下载抖动），而同一份代码的手机 APK 构建成功。
 * 旧条件要求「所有平台都成功」，于是 Release 被跳过 —— 客户端已经能看到
 * 新的 buildId 并提示更新，用户点下载却是 404。这里把两条都钉住：
 *  1) 发布条件是「至少一个 Android 包成功」，不是「全部成功」；
 *  2) 构建失败会重试一次，但不能掩盖真错误（真错误重试同样失败）。
 */
check("发布不再被单平台失败拖死", (() => {
  const rel = read(".github/workflows/release.yml");
  const releaseBlock = rel.slice(rel.indexOf("Publish GitHub Release"));
  const condLine = releaseBlock.slice(0, releaseBlock.indexOf("steps:"));
  // 不能再出现「每个平台都必须 success」的连与写法
  const allMustSucceed = /needs\.android-tv\.result\s*==\s*'success'\s*&&\s*needs\.android\.result\s*==\s*'success'/.test(condLine);
  const atLeastOneAndroid = /needs\.android\.result\s*==\s*'success'\s*\|\|\s*needs\.android-tv\.result\s*==\s*'success'/.test(condLine);
  return !allMustSucceed && atLeastOneAndroid;
})());
check("Android 构建失败会重试而不是直接判死", (() => {
  const rel = read(".github/workflows/release.yml");
  const tvStart = rel.indexOf("name: Android TV APK");
  const androidStart = rel.indexOf("name: Android phone/tablet APK");
  const tvBlock = rel.slice(tvStart, androidStart);
  return tvBlock.includes("attempt") && /for attempt in 1 2/.test(tvBlock);
})());
check("在线音源并发检索", has("services/musicApi.ts", "searchAcrossProviders") &&
  has("services/onlineMusic.ts", "firstValid"));
// v2.8.1：自动更新不再只在冷启动判断一次，补上常驻定时器与回前台补检
check("自动更新常驻定时与回前台补检",
  has("stores/updateStore.ts", "startAutoUpdateLoop") &&
  has("stores/updateStore.ts", "AppState.addEventListener") &&
  has("app/_layout.tsx", "startAutoUpdateLoop"));
check("检查失败回落到上次成功快照",
  has("services/updateService.ts", "getCachedVersionInfo") &&
  has("stores/updateStore.ts", "lastKnownVersion"));
// v2.8.1：更新能力早就实现了，但 UpdateSection 从没挂进设置页，
// 用户根本找不到入口；自动检查也只是一条写死的常量。下面四条钉住「可见可关」。
check("设置页挂载更新面板",
  has("app/settings.tsx", "UpdateSection") &&
  has("app/settings.tsx", 'key: "update"') &&
  has("components/settings/UpdateSection.tsx", "应用更新"));
check("自动检查开关可持久化",
  has("stores/updateStore.ts", "autoCheckEnabled") &&
  has("stores/updateStore.ts", "setAutoCheckEnabled") &&
  has("stores/updateStore.ts", "AUTO_CHECK: \"update_auto_check_enabled\""));
check("开关关闭后不再自动请求",
  has("stores/updateStore.ts", "if (!enabled || checking) return") &&
  has("app/_layout.tsx", "!autoCheckEnabled"));
check("更新面板支持遥控器焦点与状态展示",
  has("components/settings/UpdateSection.tsx", "FocusablePressable") &&
  has("components/settings/UpdateSection.tsx", "currentBuildId") &&
  has("components/settings/UpdateSection.tsx", "lastCheckTime") &&
  has("components/settings/UpdateSection.tsx", "立即检查"));

// ── 4. 音源覆盖与功能保留 ─────────────────────────────────────────────────
const library = loadTs("constants/AudioLibrary.ts");
const service = loadTs("services/onlineMusic.ts");
const REQUIRED_REGIONS = ["中国大陆", "中国台湾", "美国"];
const HTTPS = (u) => typeof u === "string" && u.startsWith("https://");

check("音乐地区含中国大陆/中国台湾/美国",
  REQUIRED_REGIONS.every((r) => library.MUSIC_COUNTRIES.includes(r)), library.MUSIC_COUNTRIES.join("/"));
check("电台地区含中国大陆/中国台湾/美国",
  REQUIRED_REGIONS.every((r) => library.RADIO_COUNTRIES.includes(r)), library.RADIO_COUNTRIES.join("/"));
// v2.8.1：音乐检索维度从「地区」改为「曲库」，地区码只保留电台目录使用
check("在线曲库覆盖网易云 / 酷我 / QQ / JOOX",
  ["netease", "kuwo", "tencent", "joox"].every((id) =>
    loadTs("services/musicApi.ts").MUSIC_PROVIDERS.some((p) => p.id === id)));
check("电台地区检索码保持兼容", !!service.RADIO_COUNTRY_CODES["中国"] && !!service.RADIO_COUNTRY_CODES["欧美"]);

check("内置曲目 / 电台保持清空，CK-TV 移植绑定电视台源已移除（电视源由用户 M3U 提供）",
  library.BUILTIN_TRACKS.length === 0 && library.BUILTIN_RADIO_STATIONS.length === 0 &&
  loadTs("constants/LiveSources.ts").DEFAULT_LIVE_SOURCES.sources.length === 0 &&
  loadTs("constants/LiveSources.ts").DEFAULT_LIVE_SOURCES.bindings.tv === null &&
  loadTs("constants/LiveSources.ts").DEFAULT_LIVE_SOURCES.bindings.mtv === null);

check("收音机保留失焦停止与资源释放", has("modules/radio/RadioScreen.tsx", "useFocusEffect") &&
  has("modules/radio/RadioScreen.tsx", "audioPlayer.stop()"));
check("收音机保留自定义电台与遥控器", has("modules/radio/RadioScreen.tsx", "addCustomStation") &&
  has("modules/radio/RadioScreen.tsx", "useSafeTVEventHandler"));
check("在线音乐保留失焦停止与取流链路", has("modules/music/MusicScreen.tsx", "useFocusEffect") &&
  has("modules/music/MusicScreen.tsx", "preparePlayback") && has("modules/music/MusicScreen.tsx", "loadMusicCore"));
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
  has("modules/radio/RadioScreen.tsx", "loadOnlineStations"));
// v2.8.1 搜索重建：聚合层随搜索模块一起重做，落在 modules/search/aggregator.ts
check("搜索改为客户端多源聚合",
  has("modules/search/aggregator.ts", "searchAllSources") &&
  has("modules/search/aggregator.ts", "onPartial") &&
  has("modules/search/SearchScreen.tsx", "searchAllSources"));
check("音乐播放前解析取流地址",
  has("services/musicApi.ts", "resolveStream") &&
  has("modules/music/musicCore.ts", "preparePlayback"));
check("电台进页面自动加载并可重试",
  has("modules/radio/RadioScreen.tsx", "bootstrappedRef") &&
  has("modules/radio/RadioScreen.tsx", "重试"));
check("国内/海外双通道更新",
  has("constants/UpdateConfig.ts", "DOMESTIC_VERSION_MIRRORS") &&
  has("constants/UpdateConfig.ts", "OVERSEAS_VERSION_MIRRORS") &&
  has("services/updateChannels.ts", "getUpdateRegion"));

// v2.8.1 第十一轮：搜索框可直接选最近搜索 / 输入停顿自动搜索 / 音乐界面比例与按键响应
check("搜索历史可直接选择（焦点移入不卸载、首屏常驻最近搜索）",
  has("modules/search/SearchScreen.tsx", "historyOpen") &&
  has("modules/search/SearchScreen.tsx", "onHistoryItemFocusChange") &&
  has("modules/search/SearchScreen.tsx", "最近搜索面板") &&
  has("modules/search/SearchScreen.tsx", "scheduleHistoryClose"));
check("搜索框输入停顿自动触发搜索且不退出输入模式",
  has("modules/search/SearchScreen.tsx", "SEARCH_DEBOUNCE_MS") &&
  has("modules/search/SearchScreen.tsx", "runSearchRef") &&
  has("modules/search/SearchScreen.tsx", "{ auto: true }") &&
  has("modules/search/SearchScreen.tsx", "keepFocus"));
check("在线音乐封面保持 1:1 方形比例",
  has("modules/music/MusicScreen.tsx", "aspectRatio: 1,") &&
  !has("modules/music/MusicScreen.tsx", "aspectRatio: 1.7") &&
  !has("modules/music/MusicScreen.tsx", "aspectRatio: 1.5"));
check("在线音乐选择键响应优化（标尺缓存 / TV 监听稳定 / 进度节流 / 列表记忆化）",
  has("utils/DesignTokens.ts", "useMemo(") &&
  has("hooks/useSafeTVEventHandler.ts", "stableHandler") &&
  has("modules/music/MusicScreen.tsx", "lastPlaybackRef") &&
  has("modules/music/MusicScreen.tsx", "const renderTrack = useCallback"));

// v2.8.1 第十二轮：更新引擎 v3 —— 根因（GitHub 限速 / 镜像失效 / 探测选源 /
// 无校验无回滚）对应的一整套替代机制，逐条钉住，避免回退。
check("更新 v3：统一清单单请求检查（版本 + 构建指纹 + 资产 SHA-256）",
  has("services/updateManifest.ts", "parseUpdateManifest") &&
  has("services/updateManifest.ts", "pickManifestAsset") &&
  has("services/updateManifest.ts", "manifestKeyForTarget") &&
  has("constants/UpdateConfig.ts", "getUpdateManifestUrls") &&
  has("services/updateService.ts", "checkViaManifest") &&
  has("services/updateService.ts", "fetchUpdateManifest") &&
  has("services/updateService.ts", "If-None-Match") &&
  has("services/updateService.ts", "parseUpdateManifest(raw)"));
check("更新 v3：源健康档案（EWMA 吞吐 + 分类冷却 + 持久化排序）",
  has("services/updateSources.ts", "sourceScore") &&
  has("services/updateSources.ts", "nextHealthOnSuccess") &&
  has("services/updateSources.ts", "nextHealthOnFailure") &&
  has("services/updateSources.ts", "rankUrlsByHealth") &&
  has("services/updateSources.ts", "FATAL_COOLDOWN_MS") &&
  has("services/updateSources.ts", "TIMEOUT_COOLDOWN_MS") &&
  has("services/updateDownloader.ts", "noteSourceSuccess") &&
  has("services/updateDownloader.ts", "noteSourceFailure") &&
  has("services/updateDownloader.ts", "ensureSourceHealthLoaded"));
check("更新 v3：多源并发聚合 + 动态分块超时 + 慢源快速冷却",
  has("services/updateDownloader.ts", "createSourcePool") &&
  has("services/updateDownloader.ts", "DOWNLOAD_CONCURRENCY") &&
  has("services/updateDownloader.ts", "chunkTimeoutFor") &&
  has("services/updateDownloader.ts", "MIN_EFFECTIVE_SPEED_BPS") &&
  has("services/updateDownloader.ts", "CHUNK_TIMEOUT_MS") &&
  !has("services/updateDownloader.ts", "probeSources"));
check("更新 v3：SHA-256 强校验 + 原子替换 + 校验失败不污染目标文件",
  has("services/updateDownloader.ts", "verifyFileSha256") &&
  has("services/updateDownloader.ts", "replaceFileAtomically") &&
  has("services/updateDownloader.ts", ".assembling") &&
  has("services/updateDownloader.ts", "verifyFailed") &&
  has("services/updateDownloader.ts", "expectedSha256") &&
  has("services/updateService.ts", "fileMatchesSha256") &&
  has("services/updateService.ts", "verifyFailed"));
check("更新 v3：回滚包登记与一键回滚",
  has("services/updateService.ts", "ROLLBACK_KEY") &&
  has("services/updateService.ts", "getRollbackInfo") &&
  has("services/updateService.ts", "installRollback") &&
  has("stores/updateStore.ts", "rollbackUpdate") &&
  has("components/UpdateModal.tsx", "rollbackAvailable"));
check("更新 v3：Pages 托管安装包源（下载校验 + 站点镜像）",
  has("constants/UpdateConfig.ts", "getPagesAssetUrl") &&
  has("services/updateService.ts", "UPDATE_CONFIG.getPagesAssetUrl") &&
  has("scripts/writeUpdateManifest.js", "update-manifest.json") &&
  has("scripts/writeUpdateManifest.js", "sha256File") &&
  has("scripts/fetchUpdateArtifacts.js", "downloads") &&
  has("scripts/fetchUpdateArtifacts.js", "downloadVerified") &&
  has("scripts/fetchUpdateArtifacts.js", "sha256") &&
  has("scripts/preparePages.js", "update-manifest.json") &&
  has(".github/workflows/release.yml", "writeUpdateManifest.js") &&
  has(".github/workflows/pages.yml", "fetchUpdateArtifacts.js"));
check("更新 v3：诊断日志与进度可视化（速度 / 剩余 / 来源 / 最近诊断）",
  has("services/updateDiagnostics.ts", "recordDiagnostic") &&
  has("services/updateDiagnostics.ts", "formatSpeed") &&
  has("services/updateDiagnostics.ts", "formatEta") &&
  has("services/updateDiagnostics.ts", "formatDiagnostics") &&
  has("stores/updateStore.ts", "downloadSpeedBps") &&
  has("stores/updateStore.ts", "downloadSourceHost") &&
  has("stores/updateStore.ts", "refreshDiagnostics") &&
  has("components/UpdateModal.tsx", "downloadSpeedBps") &&
  has("components/UpdateModal.tsx", "diagnostics") &&
  has("components/settings/UpdateSection.tsx", "downloadSpeedBps") &&
  has("components/settings/UpdateSection.tsx", "diagnostics") &&
  has("app/update.tsx", "diagnostics"));

// v2.8.1 第十三轮：音乐大屏比例与焦点高亮 + 更新调度 / 失败原因增强
check("音乐大屏比例收敛（4K 不再线性放大，内容区限宽居中）",
  has("modules/music/musicLayout.ts", "getMusicMetrics") &&
  has("modules/music/musicLayout.ts", "getMusicGrid") &&
  has("modules/music/musicLayout.ts", "1.12") &&
  has("modules/music/musicLayout.ts", "frameWidth") &&
  has("modules/music/MusicScreen.tsx", "getMusicMetrics") &&
  has("modules/music/MusicScreen.tsx", "contentFrame") &&
  has("modules/music/MusicScreen.tsx", "dense={isTVLike}") &&
  has("components/SearchInput.tsx", "dense?: boolean"));
check("音乐遥控器焦点高亮与「已选中」角标（主按钮不再深色叠深色）",
  has("modules/music/MusicScreen.tsx", "focusOnAccent") &&
  has("modules/music/MusicScreen.tsx", "focusTint") &&
  has("modules/music/MusicScreen.tsx", "focusBadge") &&
  has("modules/music/MusicScreen.tsx", "已选中") &&
  has("modules/music/MusicScreen.tsx", "boardChipFocusedActive") &&
  has("modules/music/MusicScreen.tsx", "pillFocusedActive") &&
  has("modules/music/MusicScreen.tsx", "playBtnFocused") &&
  has("modules/music/musicLayout.ts", "focusBorderWidth: 4"));
check("更新 v3.1：已证明源优先 + 未证明源单路探测（不被死镜像拖慢）",
  has("services/updateDownloader.ts", "proven: boolean") &&
  has("services/updateDownloader.ts", "unprovenInFlight") &&
  has("services/updateDownloader.ts", "src.proven = true") &&
  // 2.8.1 第十五轮：未证明源超时上限由 6s 硬截断放宽为 15s（UNPROVEN_TIMEOUT_CAP_MS），
  // 避免把单连接 15~35KB/s 的真实可用镜像误判超时；上限仍在 MIN(基础超时) 内快速判死。
  has("services/updateDownloader.ts", "src.proven ? baseTimeout : Math.min(baseTimeout, UNPROVEN_TIMEOUT_CAP_MS)"));
check("更新 v3.1：清单旧缓存不抢先命中 + 增量清单对冲 + 网络瞬断自动重试",
  has("services/updateService.ts", "staleFallback") &&
  has("services/updateService.ts", "sameLocalBuild") &&
  has("services/updateService.ts", "600)") &&
  has("services/updateService.ts", "网络瞬断") &&
  has("services/updateService.ts", "networkRetries") &&
  has("utils/updateErrors.ts", "checksum") &&
  has("utils/updateErrors.ts", "no-source") &&
  has("components/UpdateModal.tsx", "失败原因"));

// 当前版本 2.8.1：移除 CK-TV 移植绑定电视台源，电视源改由用户自行添加 M3U（对齐 OrionTV 最新版）
check("CK-TV 绑定源移除：频道快照文件删除、通用 M3U 能力保留、用户源可增删改测绑",
  !exists("constants/LiveChannelSources.ts") &&
  has("constants/LiveSources.ts", "PRESET_LIVE_SOURCES") &&
  has("services/liveTv.ts", "buildLiveTvM3u") &&
  has("services/liveTv.ts", "getStaticStreamCandidates") &&
  has("services/liveTv.ts", "vdn.live.cntv.cn/api2/liveHtml5.do") &&
  has("services/liveTv.ts", "Referer") &&
  has("services/m3u.ts", "M3U_FETCH_TIMEOUT_MS") &&
  has("components/settings/TVSourcesSection.tsx", "live-source-add-button") &&
  has("components/settings/TVSourcesSection.tsx", "testM3uUrl"));
check("电视播放多线路自动切换与央视 pa:// 动态兜底",
  has("components/LivePlayer.tsx", "candidateUrls") &&
  has("components/LivePlayer.tsx", "resolveDynamicUrls") &&
  has("components/LivePlayer.tsx", "LINE_START_TIMEOUT") &&
  has("components/LivePlayer.tsx", "重新连接") &&
  has("app/live.tsx", "getStaticStreamCandidates") &&
  has("app/live.tsx", "fetchCntvLiveUrls"));
check("设置页展示电视源管理设计与来源说明（用户 M3U 源）",
  has("components/settings/TVSourcesSection.tsx", "describeSourceProvenance") &&
  has("components/settings/TVSourcesSection.tsx", "添加视频源") &&
  has("components/settings/TVSourcesSection.tsx", "provenanceBox") &&
  has("services/storage.ts", "disabledBuiltinIds") &&
  has("services/storage.ts", "restoreBuiltin"));
check("更新通道吸收 ck_tv 有效部分：edgeone 镜像 + 官方 Asset API 通道 + 官方 SHA-256 核对",
  has("constants/UpdateConfig.ts", "edgeone.gh-proxy.com") &&
  has("services/updateChannels.ts", "getGithubOfficialAssetInfo") &&
  has("services/updateChannels.ts", "application/vnd.github+json") &&
  has("services/updateService.ts", "getGithubOfficialAssetInfo") &&
  has("services/updateService.ts", "officialApiUrl") &&
  has("services/updateDownloader.ts", 'Accept: "application/octet-stream"'));

// 当前版本 2.8.1：彻底清空直播左上角浮层、修复添加视频源焦点、音乐台更名 K歌（KTV 点歌）
check("电视直播画面左上角无任何文字浮层（无槽位胶囊/源名/频道名）",
  !has("app/live.tsx", "slotChip") &&
  !has("app/live.tsx", "sourceName") &&
  !hasCode("app/live.tsx", "channelTitle") &&
  !hasCode("components/LivePlayer.tsx", "channelTitle") &&
  !has("components/LivePlayer.tsx", "overlay") &&
  has("app/live.tsx", ">选择频道</Text>"));
check("音乐台更名为 ok台再更名为 K歌（KTV 点歌界面与播放器接入）",
  loadTs("constants/LiveSources.ts").LIVE_SLOT_LABELS.mtv === "K歌" &&
  has("stores/homeStore.ts", 'title: "K歌"') &&
  !has("stores/homeStore.ts", 'title: "ok台"') &&
  has("app/live.tsx", "KaraokeScreen") &&
  has("components/karaoke/KaraokeScreen.tsx", "K歌 · KTV点歌") &&
  has("components/karaoke/KaraokePlayer.tsx", "Audio.Sound") &&
  has("components/karaoke/KaraokePlayer.tsx", "<Video"));
check("添加视频源不再劫持遥控器焦点，完成与添加按钮可保存",
  !hasCode("components/settings/TVSourcesSection.tsx", "useSafeTVEventHandler") &&
  has("components/settings/TVSourcesSection.tsx", 'testID="live-source-add-button"') &&
  has("components/settings/TVSourcesSection.tsx", 'testID="live-source-finish-button"') &&
  has("components/settings/TVSourcesSection.tsx", "Keyboard.dismiss()") &&
  has("components/settings/TVSourcesSection.tsx", "<SettingsSection focusable={false}>"));
check("国内更新源清理失效镜像并保留 206 实测可用镜像",
  has("constants/UpdateConfig.ts", "https://ghproxy.monkeyray.net/") &&
  !has("constants/UpdateConfig.ts", "https://ghproxy.cn/") &&
  !has("services/updateChannels.ts", "gitproxy.click") &&
  has("services/updateChannels.ts", "https://ghproxy.monkeyray.net/"));
check("下载引擎修复未证明源误杀根因并支持池内短冷却自愈",
  has("services/updateDownloader.ts", "export const CHUNK_SIZE = 128 * 1024") &&
  has("services/updateDownloader.ts", "UNPROVEN_TIMEOUT_CAP_MS") &&
  has("services/updateDownloader.ts", "isFirstUnprovenTimeout") &&
  has("services/updateDownloader.ts", "unprovenLocalCooldownMs") &&
  has("services/updateDownloader.ts", "activeSources"));
check("更新进度分阶段状态、自动续传与加速直链兜底、版本号显示统一 2.8.1",
  has("services/updateService.ts", "normalizeAppVersion") &&
  has("services/updateService.ts", "rankUrlsByHealth") &&
  has("constants/UpdateConfig.ts", "getAcceleratedBrowserDownloadUrl") &&
  has("components/UpdateModal.tsx", "加速直链下载") &&
  has("stores/updateStore.ts", "openBrowserDownload") &&
  has("stores/updateStore.ts", "normalizeAppVersion"));

const passed = results.filter(Boolean).length;
console.log(`\nRESULT ${passed}/${results.length}`);
process.exit(passed === results.length ? 0 : 1);
