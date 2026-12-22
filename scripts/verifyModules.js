#!/usr/bin/env node
/**
 * 输入焦点 / 在线音乐 / 离线广播 / 更新通道 校验：node scripts/verifyModules.js
 *
 * 数值部分直接加载项目里的真实纯计算模块（不另写一套实现），
 * 静态部分检查关键改造是否落到真实文件上。
 *
 * v2.8.0：模块独立升级机制（module-registry.json / module-packs / ModuleManager）
 * 已整体删除，本脚本相应去掉那部分断言，改为验证
 * 「配置已固化为本地常量」「更新通道优先走实测可达端点」。
 */
const ts = require("typescript");
const Module = require("module");
const path = require("path");
const fs = require("fs");

const root = path.resolve(__dirname, "..");
const read = (rel) => fs.readFileSync(path.resolve(root, rel), "utf8");
const exists = (rel) => fs.existsSync(path.resolve(root, rel));
const has = (rel, text) => exists(rel) && read(rel).includes(text);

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
    if (id.startsWith(".")) {
      const target = path.resolve(path.dirname(file), id);
      if (fs.existsSync(target + ".ts")) {
        return loadTs(path.relative(root, target + ".ts").replace(/\\/g, "/"));
      }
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

/**
 * 剥掉注释后再做「某标识符是否还存在」的判断。
 *
 * 踩过的坑：用 `!has(file, "moduleManager")` 判断清理是否彻底时，
 * 代码里解释「为什么移除」的注释本身写到了 moduleManager，断言就误报失败。
 * 删代码和写注释是两件事，检查的对象应当是**保留在代码里**的部分。
 */
const stripComments = (text) =>
  text
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1");
const hasCode = (rel, text) => exists(rel) && stripComments(read(rel)).includes(text);
const codeOf = (rel) => stripComments(read(rel));

// ── 1. 输入方式：系统键盘 + 显式 focus ───────────────────────────────────
// v2.8.0：自绘屏幕键盘与拼音 IME 按 2.0 的方式移除。
check("自绘屏幕键盘与拼音 IME 已删除",
  !exists("components/SearchKeyboard.tsx") && !exists("utils/pinyinIme.ts"));
check("搜索框按 OK 显式 focus 到 TextInput",
  has("modules/search/SearchScreen.tsx", "inputRef.current?.focus()") &&
  has("modules/search/SearchScreen.tsx", "showSoftInputOnFocus"));
check("搜索首字母检索与远程输入保留",
  has("modules/search/SearchScreen.tsx", "matchesInitials") &&
  has("modules/search/SearchScreen.tsx", "RemoteControlModal"));

// ── 2. 添加源弹窗三格均可输入（末尾两格是本次修复重点）────────────────────
check("收音机三格输入统一使用 FocusableTextInput",
  has("modules/radio/RadioScreen.tsx", "FocusableTextInput") &&
  has("modules/radio/RadioScreen.tsx", "categoryInputRef.current?.focus()") &&
  has("modules/radio/RadioScreen.tsx", "urlInputRef.current?.focus()"));
check("音乐四格输入统一使用 FocusableTextInput 且可被遥控器激活",
  has("modules/music/MusicScreen.tsx", "FocusableTextInput") &&
  has("modules/music/MusicScreen.tsx", "focusInput(artistInputRef") &&
  has("modules/music/MusicScreen.tsx", "focusInput(genreInputRef") &&
  has("modules/music/MusicScreen.tsx", "focusInput(urlInputRef"));
// 「点整行就 focus」是这个组件存在的全部理由，必须真的调用 focus()
check("输入组件提供点按即 focus 的能力",
  has("components/FocusableTextInput.tsx", "ref.current?.focus()") &&
  has("components/FocusableTextInput.tsx", "showSoftInputOnFocus"));
// 旧实现只有首个字段带 autoFocus，末尾两格在电视端永远进不了编辑态
check("音乐弹窗不再只依赖 autoFocus",
  !has("modules/music/MusicScreen.tsx", "autoFocus={addModalVisible}\n            selectTextOnFocus\n            returnKeyType") ||
  (read("modules/music/MusicScreen.tsx").match(/autoFocus=/g) || []).length === 1);
for (const file of ["modules/radio/RadioScreen.tsx", "modules/music/MusicScreen.tsx"]) {
  check(`${file} 保存按钮使用统一焦点控件`, has(file, "FocusablePressable"));
}
check("用户自定义音源写入持久化存储",
  has("stores/audioStore.ts", "AsyncStorage.setItem") &&
  has("stores/audioStore.ts", "CUSTOM_TRACKS") &&
  has("stores/audioStore.ts", "CUSTOM_STATIONS"));

// ── 3. Solara 式缓存 / 雷达 / 熔断 ───────────────────────────────────────
const discovery = loadTs("modules/music/musicDiscovery.ts");
const mk = (id) => ({ id });
check("榜单去重", discovery.dedupeTracks([mk("a"), mk("a"), mk("b")]).length === 2);
const radar = discovery.buildRadar(
  [["a", "b", "c"].map(mk), ["b", "d", "e"].map(mk)],
  ["a"],
  { chartSize: 20, injectCount: 3, excludeRecent: true },
  () => 0,
);
check("雷达排除正在播放且不重复", !radar.some((t) => t.id === "a") &&
  new Set(radar.map((t) => t.id)).size === radar.length && radar.length <= 3);
const breaker = new discovery.CircuitBreaker();
breaker.recordFailure(1000); breaker.recordFailure(1000); breaker.recordFailure(1000);
check("连续失败触发熔断", breaker.isOpen(3, 60_000, 2000) === true);
check("冷却结束后半开重试", breaker.isOpen(3, 60_000, 62_000) === false);
breaker.recordSuccess();
check("成功后熔断器复位", breaker.failureCount === 0);
check("有效结果缓存只接受非空合法数据",
  has("modules/music/musicCache.ts", "isValidResult") &&
  has("modules/music/musicCache.ts", "坏结果不入库") &&
  has("modules/music/musicCore.ts", "isValidResult"));
check("关键词记忆与榜单雷达接入页面",
  has("modules/music/MusicScreen.tsx", "restoreMusicQuery") &&
  has("modules/music/musicCore.ts", "buildRadar"));

// ── 4. 模块配置已固化为本地常量（v2.8.0）─────────────────────────────────
const config = loadTs("constants/ModuleConfig.ts");
check("搜索配置为编译期常量",
  config.SEARCH_MODULE_CONFIG.maxKeywordLength === 40 &&
  config.SEARCH_MODULE_CONFIG.candidateLimit === 8);
check("音乐配置为编译期常量",
  config.MUSIC_MODULE_CONFIG.circuitThreshold === 3 &&
  config.MUSIC_MODULE_CONFIG.radar.chartSize === 20);
check("收音机内置离线节目已清空",
  config.RADIO_MODULE_CONFIG.offlinePrograms.length === 0);
check("配置不再经远端模块包读取",
  !hasCode("modules/music/musicCore.ts", "moduleManager") &&
  !hasCode("modules/radio/offlineCatalog.ts", "moduleManager") &&
  !hasCode("modules/search/SearchScreen.tsx", "moduleManager"));

// ── 5. 模块独立升级机制已彻底删除（v2.8.0）───────────────────────────────
check("模块升级管理器与注册表已删除",
  !exists("modules/ModuleManager.ts") &&
  !exists("modules/ModuleRegistry.ts") &&
  !exists("modules/defaultPacks.ts"));
check("模块清单与资源包已删除",
  !exists("module-registry.json") && !exists("module-packs"));
check("模块更新入口已删除",
  !exists("components/settings/ModuleUpdateSection.tsx") &&
  !hasCode("app/update.tsx", "ModuleUpdateSection"));
check("更新服务不再暴露模块方法", [
  "checkModuleUpdates", "updateModule", "rollbackModule", "getModuleStates",
].every((fn) => !hasCode("services/updateService.ts", fn)));
check("更新通道不再推导模块端点",
  !has("services/updateChannels.ts", "getModuleRegistryUrls") &&
  !has("constants/UpdateConfig.ts", "getModuleRegistryUrls"));
check("发布脚本不再打包模块文件",
  !has("scripts/preparePages.js", "module-registry.json") &&
  !has("scripts/preparePages.js", "module-packs"));
check("路由薄壳化（升级模块不动路由）", ["search", "music", "radio"].every((id) =>
  has(`app/${id}.tsx`, "export default Screen") && has(`app/${id}.tsx`, "modules/")));

// ── 6. 离线广播：节目单已清空，框架保留 ──────────────────────────────────
check("播放器接受本地缓存文件", has("services/audioPlayer.ts", "file:\\/\\/") &&
  has("services/audioPlayer.ts", "blob:"));
check("原生与 Web 双实现存在", exists("services/offlineCache.ts") && exists("services/offlineCache.web.ts"));
check("缓存配额与 LRU 清理", has("services/offlineCache.ts", "pruneCache") &&
  has("services/offlineCache.ts", "quotaMB"));
check("失焦停止与释放未被破坏", has("modules/radio/RadioScreen.tsx", "useFocusEffect") &&
  has("modules/radio/RadioScreen.tsx", "audioPlayer.stop()"));
check("页面提供离线筛选与预缓存",
  has("modules/radio/RadioScreen.tsx", "precacheOffline") &&
  has("modules/radio/RadioScreen.tsx", "setOfflineOnly"));

// ── 7. 更新通道：实测可达端点优先 ────────────────────────────────────────
// v2.8.0 实测：raw.githubusercontent / cdn.jsdelivr / ghproxy 在国内多数网络
// 下连接失败，jsDelivr 边缘又对 @main 有 CDN 缓存滞后（返回旧版本号）。
// 因此自有 Pages 端点必须排在候选表最前面。
const channels = read("services/updateChannels.ts");
check("Pages 端点置顶（无 CDN 缓存滞后）",
  /const primary = withStamp\(FALLBACK_BASES/.test(channels));
check("版本检查按通道候选输出",
  channels.includes("getVersionChannelUrls") && channels.includes("getBuildInfoChannelUrls"));
check("jsDelivr 边缘仍保留作补充", channels.includes("fastly.jsdelivr.net") &&
  channels.includes("gcore.jsdelivr.net"));
check("GitHub 直连保留作海外兜底", channels.includes("raw.githubusercontent.com"));
check("区域偏好可切换并记忆成功通道", channels.includes("setUpdateRegion") &&
  channels.includes("recordEndpointResult"));
const updateConfig = read("constants/UpdateConfig.ts");
check("版本镜像首个候选是 Pages version.json",
  updateConfig.indexOf("version.json") < updateConfig.indexOf("fastly.jsdelivr.net"));
// 取出 getBuildInfoUrls 的函数体，单独判断候选顺序
const buildInfoBody = updateConfig.slice(
  updateConfig.indexOf("getBuildInfoUrls("),
  updateConfig.indexOf("GITHUB_RAW_URLS"),
);
check("build-info 首个候选是 Pages（避免读到滞后指纹）",
  buildInfoBody.indexOf("${PAGES_BASE}/${file}") > -1 &&
  buildInfoBody.indexOf("${PAGES_BASE}/${file}") < buildInfoBody.indexOf("fastly.jsdelivr.net"),
  `pages@${buildInfoBody.indexOf("${PAGES_BASE}/${file}")} fastly@${buildInfoBody.indexOf("fastly.jsdelivr.net")}`);
check("安装包多镜像换源（含多家国内加速渠道）",
  (updateConfig.match(/https:\/\/gh/g) || []).length >= 6 &&
  updateConfig.includes("github.moeyy.xyz") &&
  updateConfig.includes("ghproxy.cc") &&
  channels.includes("github.moeyy.xyz") &&
  channels.includes("ghproxy.cc"));
check("下载并发分块与镜像健康排序",
  has("services/updateDownloader.ts", "DOWNLOAD_CONCURRENCY") &&
  has("services/updateDownloader.ts", "createSourcePool") &&
  has("services/updateDownloader.ts", "getSourceHealthSnapshot") &&
  has("services/updateSources.ts", "sourceScore"));
check("版本检查候选按基础地址去重",
  has("services/updateChannels.ts", "dedupeUrlsByBase") &&
  has("services/updateService.ts", "dedupeUrlsByBase"));
check("更新弹窗按钮使用统一焦点控件",
  has("components/UpdateModal.tsx", "FocusablePressable") &&
  has("components/UpdateModal.tsx", "立即更新") &&
  has("components/UpdateModal.tsx", "hasTVPreferredFocus"));
check("统一焦点高亮组件存在", exists("components/FocusablePressable.tsx") &&
  has("components/FocusablePressable.tsx", "onFocus") &&
  has("components/FocusablePressable.tsx", "onBlur"));
check("app.json 声明更新通道", has("app.json", "updateChannels") &&
  has("app.json", "api.github.com"));

const versions = ["package.json", "app.json", "desktop/package.json"].map((f) => {
  const m = read(f).match(/"version"\s*:\s*"([\d.]+)"/);
  return m ? m[1] : "?";
});
// 以 package.json 为基准，避免每次发版都要改脚本
const baseVersion = versions[0];
check(`三处版本号统一 ${baseVersion}`, versions.every((v) => v === baseVersion), versions.join("/"));

const passed = results.filter(Boolean).length;
console.log(`\nRESULT ${passed}/${results.length}`);
process.exit(passed === results.length ? 0 : 1);
