#!/usr/bin/env node
/**
 * 模块化 / 输入焦点 / 离线广播 / 双通道更新 校验：node scripts/verifyModules.js
 *
 * 数值部分直接加载项目里的真实纯计算模块（不另写一套实现），
 * 静态部分检查关键改造是否落到真实文件上。
 * 自绘屏幕键盘与拼音 IME 已删除，相关断言改为验证「原生输入可用且无自绘键盘」。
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

// ── 1. 自绘键盘删除 / 原生输入保留 ───────────────────────────────────────
// v2.7.1 回归修复：v2.6.0 删掉自绘键盘与拼音 IME 后，电视端搜索框彻底
// 输不进字（遥控器没有硬件键盘，系统输入法也常调不出来）。现在恢复它们。
check("自绘键盘与拼音 IME 已恢复",
  exists("components/SearchKeyboard.tsx") && exists("utils/pinyinIme.ts") &&
  has("utils/pinyinIme.ts", "getCandidates"));
check("输入组件提供遥控器激活入口与拼音组合区",
  has("components/SearchInput.tsx", "onActivate") &&
  has("components/SearchInput.tsx", "composing"));
check("输入框所有平台可编辑可聚焦并使用系统键盘",
  has("components/SearchInput.tsx", "editable={true}") &&
  has("components/SearchInput.tsx", "focusable={true}") &&
  has("components/SearchInput.tsx", "showSoftInputOnFocus={true}"));
check("搜索页渲染自绘键盘并可再次唤起",
  has("modules/search/SearchScreen.tsx", "SearchKeyboard") &&
  has("modules/search/SearchScreen.tsx", "closeKeyboardAndRefocus") &&
  has("modules/search/SearchScreen.tsx", "onActivate"));
check("搜索首字母检索与远程输入保留",
  has("modules/search/SearchScreen.tsx", "matchesInitials") &&
  has("modules/search/SearchScreen.tsx", "RemoteControlModal"));

// ── 2. 添加源弹窗可输入可保存 ────────────────────────────────────────────
check("modules/radio/RadioScreen.tsx 三个输入框均可聚焦并显式 focus",
  has("modules/radio/RadioScreen.tsx", "FocusableTextInput") &&
  // 地址框必须有一个「点一下就 focus()」的组件，否则 TV 上选不中
  has("components/FocusableTextInput.tsx", "ref.current?.focus()") &&
  // 名称 → 分类 → 地址 的跳转链完整，遥控器能逐格编辑
  has("modules/radio/RadioScreen.tsx", "categoryInputRef.current?.focus()") &&
  has("modules/radio/RadioScreen.tsx", "urlInputRef.current?.focus()"));
check("modules/music/MusicScreen.tsx 添加源输入框可编辑可聚焦",
  has("modules/music/MusicScreen.tsx", "editable={true}") &&
  has("modules/music/MusicScreen.tsx", "focusable={true}") &&
  has("modules/music/MusicScreen.tsx", "showSoftInputOnFocus={true}") &&
  has("modules/music/MusicScreen.tsx", "autoFocus={addModalVisible}"));
for (const file of ["modules/radio/RadioScreen.tsx", "modules/music/MusicScreen.tsx"]) {
  check(`${file} 保存按钮使用统一焦点控件`,
    has(file, "FocusablePressable"));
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

// ── 4. 离线广播：节目单已清空，框架保留 ──────────────────────────────────
const packs = loadTs("modules/defaultPacks.ts");
const offline = packs.BUNDLED_PACKS.radio.config.offlinePrograms;
check("内置离线节目已清空", offline.length === 0, `${offline.length} 个节目`);
check("播放器接受本地缓存文件", has("services/audioPlayer.ts", "file:\\/\\/") &&
  has("services/audioPlayer.ts", "blob:"));
check("原生与 Web 双实现存在", exists("services/offlineCache.ts") && exists("services/offlineCache.web.ts"));
check("缓存配额与 LRU 清理", has("services/offlineCache.ts", "pruneCache") &&
  has("services/offlineCache.ts", "cacheQuotaMB") === false &&
  has("services/offlineCache.ts", "quotaMB"));
check("失焦停止与释放未被破坏", has("modules/radio/RadioScreen.tsx", "useFocusEffect") &&
  has("modules/radio/RadioScreen.tsx", "audioPlayer.stop()"));
check("页面提供离线筛选与预缓存",
  has("modules/radio/RadioScreen.tsx", "precacheOffline") &&
  has("modules/radio/RadioScreen.tsx", "setOfflineOnly"));

// ── 5. 模块化与独立升级 ──────────────────────────────────────────────────
const { checksumText, normalizePackText, compareModuleVersions, supportsAppVersion } =
  loadTs("modules/checksum.ts");
const registry = JSON.parse(read("module-registry.json"));
check("模块清单 schema 与三模块", registry.schema === 1 && registry.modules.length === 3);
check("三模块内置版本一致", ["search", "music", "radio"].every((id) =>
  packs.BUNDLED_PACKS[id].version === "2.5.0"));
for (const manifest of registry.modules) {
  const file = manifest.pack;
  const text = read(file);
  const parsed = JSON.parse(text);
  check(`${manifest.id} 资源包校验和一致`, checksumText(text) === manifest.checksum);
  check(`${manifest.id} CRLF 代理通道校验和一致`,
    checksumText(normalizePackText(text.replace(/\n/g, "\r\n"))) === manifest.checksum);
  check(`${manifest.id} 资源包体积一致`, text.length === manifest.size);
  check(`${manifest.id} 资源包与内置默认一致`,
    JSON.stringify(parsed) === JSON.stringify(packs.BUNDLED_PACKS[manifest.id]));
}
check("版本比较与最低 App 版本约束",
  compareModuleVersions("2.5.1", "2.5.0") === 1 &&
  compareModuleVersions("2.4.9", "2.5.0") === -1 &&
  supportsAppVersion("2.5.0", "2.5.0") && !supportsAppVersion("2.4.0", "2.5.0"));
check("路由薄壳化（升级模块不动路由）", ["search", "music", "radio"].every((id) =>
  has(`app/${id}.tsx`, "export default Screen") && has(`app/${id}.tsx`, "modules/")));
check("模块独立检查 / 更新 / 回滚", ["checkModuleUpdates", "updateModule", "rollback"].every((fn) =>
  has("modules/ModuleManager.ts", fn)));
check("模块包可单独重建", has("scripts/buildModulePacks.js", "--only"));
check("独立检查更新页保留模块更新入口", has("app/update.tsx", "ModuleUpdateSection"));
check("设置页不再渲染更新模块", !has("app/settings.tsx", "<UpdateSection") &&
  !has("app/settings.tsx", "<ModuleUpdateSection"));

// ── 6. 更新通道与焦点选择 ────────────────────────────────────────────────
const channels = read("services/updateChannels.ts");
check("国内通道含 jsDelivr 三节点", ["cdn.jsdelivr.net", "fastly.jsdelivr.net", "gcore.jsdelivr.net"]
  .every((host) => channels.includes(host)));
check("海外通道含 GitHub 直连", channels.includes("raw.githubusercontent.com") &&
  channels.includes("github.com"));
check("Pages 兜底通道保留", channels.includes("PAGES_BASE") && channels.includes("FALLBACK_BASES"));
check("区域偏好可切换并记忆成功通道", channels.includes("setUpdateRegion") &&
  channels.includes("recordEndpointResult"));
check("三通道全部可选并可写回",
  ["auto", "domestic", "overseas"].every((id) => has("components/settings/ModuleUpdateSection.tsx", `"${id}"`)) &&
  has("components/settings/ModuleUpdateSection.tsx", "updateService.setUpdateRegion(next)"));
check("更新弹窗按钮使用统一焦点控件",
  has("components/UpdateModal.tsx", "FocusablePressable") &&
  has("components/UpdateModal.tsx", "稍后再说") &&
  has("components/UpdateModal.tsx", "立即更新") &&
  has("components/UpdateModal.tsx", "hasTVPreferredFocus"));
check("统一焦点高亮组件存在", exists("components/FocusablePressable.tsx") &&
  has("components/FocusablePressable.tsx", "onFocus") &&
  has("components/FocusablePressable.tsx", "onBlur") &&
  has("components/FocusablePressable.tsx", "focusBorderWidth"));
check("安装包多镜像换源", (read("constants/UpdateConfig.ts").match(/https:\/\/gh/g) || []).length >= 4);
check("模块包双通道下发", has("constants/UpdateConfig.ts", "getModuleRegistryUrls") &&
  has("constants/UpdateConfig.ts", "getModulePackUrls"));
check("app.json 声明模块清单与通道", has("app.json", "moduleRegistry") &&
  has("app.json", "updateChannels"));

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
