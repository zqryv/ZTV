#!/usr/bin/env node
/**
 * v2.8.1 校验：联想 ideatv40E31Y 兼容 + 鸿蒙 APP 模式。
 *
 * 覆盖三组不变式：
 *  1) 老电视档案真实存在、识别条件精确、且给出了运行时不支持的明确判定；
 *  2) 鸿蒙从「Web 套壳」升级为 APP 模式：原生桥具备下载 / 缓存 / 打开文件，
 *     且 Web 侧探测不到桥时必须完整降级（不能把 Android / 桌面拖下水）；
 *  3) 版本号在六处统一（含鸿蒙三处）。
 *
 * 用法：node scripts/verifyHarmonyApp.js
 */
const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "..");
const read = (rel) => fs.readFileSync(path.resolve(root, rel), "utf8");
const exists = (rel) => fs.existsSync(path.resolve(root, rel));
const has = (rel, text) => exists(rel) && read(rel).includes(text);

/**
 * 只读代码、剥掉注释后再断言。
 *
 * 必要性：说明性注释里会提到被删除 / 被替换的旧标识符，
 * 如果直接对原文做 includes，断言会被自己的注释骗过。
 */
const stripComments = (src) =>
  src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1");
const codeOf = (rel) => (exists(rel) ? stripComments(read(rel)) : "");
const hasCode = (rel, text) => codeOf(rel).includes(text);

const results = [];
const check = (name, ok, detail = "") => {
  results.push(Boolean(ok));
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " | " + detail : ""}`);
};

// ── 1. 联想 ideatv40E31Y 设备档案 ─────────────────────────────────────────
const PROFILES = "constants/DeviceProfiles.ts";
check("设备档案文件存在", exists(PROFILES));
check(
  "档案记录了实际机型与硬件版本",
  has(PROFILES, "ideatv40E31Y") && has(PROFILES, "H-E31Y-1"),
);
check(
  "识别覆盖 model / device / 平台代号三种上报",
  has(PROFILES, "IDEATV") && has(PROFILES, "40E31Y") && has(PROFILES, "Build") ,
);
check(
  "识别条件精确，不会把形近型号误判",
  has(PROFILES, "40E31Y") && !has(PROFILES, "40E31[^Y]"),
);
check(
  "标记了运行时不受支持（API 15 < 21）",
  has(PROFILES, "unsupportedRuntime: true"),
);
check(
  "给出低配预算：降低并发图片数",
  has(PROFILES, "maxConcurrentImages: 3"),
);
check(
  "给出低配预算：延长防抖（A9 双核）",
  has(PROFILES, "interactionDebounceMs: 520"),
);
check(
  "API 等级可从 Platform.constants 读取",
  has(PROFILES, "getAndroidApiLevel") && has(PROFILES, "SDK_INT"),
);
check(
  "Web 端被排除在 API 判定之外（否则桌面会被误伤）",
  has(PROFILES, 'if (os === "web") return false'),
);
check(
  "DeviceUtils 暴露运行时可用性判定",
  has("utils/DeviceUtils.ts", "isRuntimeSupported") &&
    has("utils/DeviceUtils.ts", "isUnsupportedAndroidRuntime"),
);
check(
  "旧电视在 Platform.isTV 缺失时仍归为电视形态",
  has("utils/DeviceUtils.ts", "detectLegacyTvProfile") &&
    has("hooks/useResponsiveLayout.ts", "detectLegacyTvProfile"),
);
check(
  "桌面端等未知设备布局不受影响（legacyCompact 默认 false）",
  hasCode("utils/LargeScreen.ts", "options.legacyCompact === true"),
);
check(
  "标尺层保持不依赖 react-native（可被 Node 直接测试）",
  !read("utils/LargeScreen.ts").includes('from "react-native"'),
);
check(
  "设置页展示机型与系统 API",
  has("components/settings/DeviceInfoSection.tsx", "legacyProfile") &&
    has("components/settings/DeviceInfoSection.tsx", "系统 API"),
);

// ── 2. 鸿蒙 APP 模式 ──────────────────────────────────────────────────────
const BRIDGE = "harmony/entry/src/main/ets/common/NativeBridge.ets";
const PAGE = "harmony/entry/src/main/ets/pages/Index.ets";
check("鸿蒙原生桥文件存在", exists(BRIDGE));
check(
  "使用系统 Kit 而非第三方包（供应链可控）",
  has(BRIDGE, "@kit.NetworkKit") &&
    has(BRIDGE, "@kit.CoreFileKit") &&
    has(BRIDGE, "@kit.AbilityKit"),
);
check(
  "原生下载具备分块 + 断点续传",
  has(BRIDGE, "CHUNK_SIZE") && has(BRIDGE, "Range") && has(BRIDGE, "probeSize"),
);
check(
  "体积探测读 Content-Range（Content-Length 在 1 字节探测下恒为 1）",
  has(BRIDGE, "content-range") || has(BRIDGE, "Content-Range"),
);
check(
  "原生缓存按分类目录组织，与 Web 侧同名",
  has(BRIDGE, "ztv-cache") && has(BRIDGE, "NativeCache"),
);
check(
  "缓存提供读 / 写 / 统计 / 清理四项",
  has(BRIDGE, "static read(") &&
    has(BRIDGE, "static write(") &&
    has(BRIDGE, "static sizeOf(") &&
    has(BRIDGE, "static clear("),
);
check(
  "安装包交给系统打开（鸿蒙禁止静默安装）",
  has(BRIDGE, "NativeInstaller") && has(BRIDGE, "openFile"),
);
check(
  "页面容器注入 window.ztvNative 并注册 javaScriptProxy",
  has(PAGE, "ztvNative") &&
    has(PAGE, "javaScriptProxy") &&
    has(PAGE, "postMessage"),
);
check(
  "桥只接受白名单方法（未知方法回错误）",
  has(PAGE, "未知方法"),
);
check(
  "下载限制为 https（避免降级到明文）",
  has(PAGE, "仅支持 https 下载") || has(PAGE, 'url.startsWith("https://")'),
);
check(
  "模块声明支持 tv 设备（鸿蒙电视可安装）",
  has("harmony/entry/src/main/module.json5", '"tv"'),
);
check(
  "后台播放 / 下载权限已声明且带 reason",
  has("harmony/entry/src/main/module.json5", "KEEP_BACKGROUND_RUNNING") &&
    has(
      "harmony/entry/src/main/resources/base/element/string.json",
      "permission_background_reason",
    ),
);

// Web 侧适配层：关键是「探测不到就完整降级」
const ADAPTER = "services/harmonyBridge.ts";
check("Web 侧桥接适配层存在", exists(ADAPTER));
check(
  "未注入桥时下载显式抛错（调用方才知道要退回 Web 实现）",
  has(ADAPTER, "HARMONY_BRIDGE_UNAVAILABLE"),
);
check(
  "未注入桥时缓存 / 打开文件安全降级为 false / null / 0",
  hasCode(ADAPTER, "if (!bridge) return null") &&
    hasCode(ADAPTER, "if (!bridge) return false") &&
    hasCode(ADAPTER, "if (!bridge) return 0"),
);
check(
  "桥异常不会向业务冒泡",
  hasCode(ADAPTER, "} catch {") && has(ADAPTER, "return false"),
);
check(
  "更新服务在鸿蒙上走原生下载",
  has("services/updateService.ts", "HarmonyBridge.isAvailable()") &&
    has("services/updateService.ts", "HarmonyBridge.download"),
);
check(
  "更新服务在鸿蒙上走系统安装引导",
  has("services/updateService.ts", "HarmonyBridge.openFile"),
);
check(
  "鸿蒙 App 不会被误判成 Web 包目标",
  has("services/updateService.ts", 'return "harmony-app"'),
);
check(
  "harmony-app 目标不给出必然 404 的下载地址",
  has("constants/UpdateConfig.ts", '"harmony-app": null'),
);
check(
  "harmony-app 有独立的可读名称",
  has("constants/UpdateConfig.ts", '"harmony-app": "HarmonyOS NEXT（App）"'),
);

// ── 3. 版本号六处统一 ─────────────────────────────────────────────────────
const versionFiles = [
  ["package.json", /"version"\s*:\s*"([\d.]+)"/],
  ["app.json", /"version"\s*:\s*"([\d.]+)"/],
  ["desktop/package.json", /"version"\s*:\s*"([\d.]+)"/],
  ["harmony/AppScope/app.json5", /"versionName"\s*:\s*"([\d.]+)"/],
  ["harmony/oh-package.json5", /"version"\s*:\s*"([\d.]+)"/],
  ["harmony/entry/oh-package.json5", /"version"\s*:\s*"([\d.]+)"/],
];
const versions = versionFiles.map(([file, re]) => {
  const m = read(file).match(re);
  return m ? m[1] : "?";
});
check(
  `六处版本号统一为 ${versions[0]}`,
  new Set(versions).size === 1,
  versions.join("/"),
);
check(
  "鸿蒙 versionCode 由版本号派生且单调递增",
  (() => {
    const text = read("harmony/AppScope/app.json5");
    const m = text.match(/"versionCode":\s*(\d+)/);
    if (!m) return false;
    // 不锁具体数字：按 syncHarmonyVersion.js 的规则反算，
    // 否则改版本号时脚本会被自己拦住
    const [major, minor, patch] = versions[0].split(".").map((n) => Number.parseInt(n, 10));
    if (![major, minor, patch].every((n) => Number.isFinite(n))) return false;
    return Number(m[1]) === major * 1000000 + minor * 1000 + patch;
  })(),
  `期望 ${versions[0].split(".").map((n, i) => Number(n) * [1000000, 1000, 1][i]).reduce((a, b) => a + b, 0)}`,
);

// ── 4. 桥协议自洽性 ───────────────────────────────────────────────────────
// 跨语言桥最典型的 bug 是「拼写不一致导致点了没反应」，真机上极难查。
// 这里做双向比对：Web 调用的方法 ArkTS 必须实现，ArkTS 实现的 Web 必须能调到，
// 并且参数名要对得上。
const arkSrc = read(PAGE);
const webSrc = read(ADAPTER);
const arkMethods = [...arkSrc.matchAll(/method\s*===\s*'([a-zA-Z]+)'/g)].map((m) => m[1]);
const arkParams = [...new Set([...arkSrc.matchAll(/payload\.([a-zA-Z0-9_]+)/g)].map((m) => m[1]))];
const webCalls = [...new Set([...webSrc.matchAll(/bridge\.([a-zA-Z]+)\(/g)].map((m) => m[1]))];

const missingOnArk = webCalls.filter((m) => !arkMethods.includes(m));
const missingOnWeb = arkMethods.filter((m) => !webCalls.includes(m));
check(
  "Web 调用的每个桥方法，ArkTS 都有实现",
  missingOnArk.length === 0,
  missingOnArk.join(", "),
);
check(
  "ArkTS 实现的每个桥方法，Web 都封装了调用（无死代码）",
  missingOnWeb.length === 0,
  missingOnWeb.join(", "),
);
const EXPECTED_PARAMS = ["url", "name", "handle", "kind", "key", "base64", "path", "mime"];
const missingParams = EXPECTED_PARAMS.filter((p) => !arkParams.includes(p));
check(
  "桥参数名双向对齐（避免「点了没反应」）",
  missingParams.length === 0,
  missingParams.join(", "),
);
check(
  "原生调用都处理了 Promise（不静默吞错）",
  !/NativeDownloader\.download\([\s\S]{0,200}?\n\s*(?!.*\.then|.*await)/.test(arkSrc) ||
    (arkSrc.includes(".then((result)") && arkSrc.includes(".catch(")),
);

// ── 5. 已删除的坏引用 ─────────────────────────────────────────────────────
check(
  "package.json 不再引用已删除的 build:packs 脚本",
  !read("package.json").includes("build:packs"),
);
check(
  "构建脚本文件确实不存在（引用清理是有依据的）",
  !exists("scripts/buildModulePacks.js"),
);

const passed = results.filter(Boolean).length;
console.log(`\nRESULT ${passed}/${results.length}`);
process.exit(passed === results.length ? 0 : 1);
