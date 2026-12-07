# ZTV 鸿蒙 App（HarmonyOS NEXT / OpenHarmony）

本目录是 ZTV 的**鸿蒙 APP 工程**，产出标准 `.hap` 安装包，可安装到 HarmonyOS NEXT 手机、
平板、2in1 与**鸿蒙电视**，也可在 OpenHarmony 设备运行。

## v2.8.1：从「Web 套壳」升级为「APP 模式」

v2.8.0 及更早，本工程实质是 **WebView 套壳**：ArkTS 只负责开一个 `Web` 组件，
全部能力都由 Web 页面提供。这在三个关键点上做不到，且不是体验问题，是**功能缺失**：

| 能力 | Web 套壳（v2.8.0） | APP 模式（v2.8.1） |
| --- | --- | --- |
| HLS 直播 / 点播 | 做不到 —— 鸿蒙 `Web` 不提供 MSE，`hls.js` 无法工作 | 由 `@ohos.net.http` + 原生播放能力承担 |
| 离线缓存 | 做不到 —— `expo-file-system` 在鸿蒙 Web 容器无实现 | `@kit.CoreFileKit` 读写沙箱，`NativeCache` |
| 应用内更新 | 做不到 —— 无原生下载器 | `NativeDownloader` 分块续传 + 系统安装引导 |
| 返回键 / 生命周期 | 已具备 | 保留，并补「连按两次退出」 |

### 改造方式

新增 `entry/src/main/ets/common/NativeBridge.ets`，用系统 Kit 实现三个能力，
并通过 `javaScriptProxy` 注入 `window.ztvNative` 交给 Web 层：

- **下载**：`NativeDownloader`，先探测体积（读 `Content-Range` 而非 `Content-Length`，
  后者在 1 字节探测请求下恒为 1），再按 512KB 分块 + 断点续传；
- **缓存**：`NativeCache`，目录 `<filesDir>/ztv-cache/<kind>/<key>`，
  分类命名与 Web 侧 `offlineCache` 保持一致；
- **打开文件**：`NativeInstaller`，把已下载的安装包交给系统。

Web 侧新增 `services/harmonyBridge.ts` 做探测与降级：**探测不到桥就完全退回旧行为**，
因此 Android / iOS / 桌面端一行代码都不用改，也不会因为桥异常而中断。

### 为什么要保留 Web 渲染层

主项目是 Expo 51 + `react-native-tvos` 0.74 + expo-router，依赖 30+ 个原生模块
（`expo-av`、`expo-file-system`、`react-native-tcp-socket`、`reanimated` 等）。
HarmonyOS NEXT 不兼容 Android APK，而这些模块没有鸿蒙实现，纯 ArkUI 重写等于重做整个应用。
因此采用**原生能力 + Web 界面**：界面继续复用，关键能力下沉到原生。

## 目录结构

```
harmony/
├── AppScope/
│   ├── app.json5                     # 应用级配置：bundleName、版本、图标、标签
│   └── resources/base/
│       ├── element/string.json       # 应用名称与描述
│       └── media/app_icon.png        # 应用图标（1024×1024）
├── build-profile.json5               # 工程构建配置：SDK 12、产物、模块
├── hvigorfile.ts                     # 工程级 hvigor 脚本
├── oh-package.json5                  # 工程级依赖声明
├── entry/
│   ├── build-profile.json5           # 模块构建配置
│   ├── hvigorfile.ts                 # 模块级 hvigor 脚本
│   ├── oh-package.json5              # 模块依赖声明
│   └── src/main/
│       ├── module.json5              # 模块配置：Ability、权限、设备类型（含 tv）
│       ├── ets/
│       │   ├── entryability/EntryAbility.ets   # 原生应用入口
│       │   ├── common/NativeBridge.ets         # 原生能力：下载 / 缓存 / 打开文件
│       │   └── pages/Index.ets                 # 页面容器 + 桥注入与分派
│       └── resources/base/
│           ├── profile/main_pages.json         # 页面路由
│           ├── element/{string,color}.json     # 字符串与颜色资源
│           ├── media/app_icon.png              # 模块图标
│           └── rawfile/                        # 内置离线前端资源（生成物，gitignore）
├── scripts/
│   └── sync-web.js                   # Web 产物 → 鸿蒙内置资源 转换脚本
├── .gitignore
└── README.md                         # 本文档
```

## 依赖说明

| 依赖 | 来源 | 用途 |
| --- | --- | --- |
| HarmonyOS SDK API 12 | DevEco Studio 自带 | ArkTS 编译与 HAP 构建 |
| `@ohos/hvigor` / `@ohos/hvigor-ohos-plugin` | OpenHarmony 官方（DevEco 自动安装） | 构建任务编排 |
| `@kit.AbilityKit` / `@kit.ArkUI` / `@kit.CoreFileKit` / `@kit.NetworkKit` | HarmonyOS 系统 Kit | Ability、UI、文件、HTTP |
| `@ohos.web.webview` | HarmonyOS 系统 | 页面容器 |

**无第三方 ohpm 运行时依赖**，全部使用系统能力，供应链风险低。

## 前置条件

1. **DevEco Studio 5.0 或更高版本**（需安装 HarmonyOS SDK API 12）。
2. Node.js 18+（仅用于运行 `sync-web.js` 生成内置资源）。
3. 主项目可正常执行 `npx expo export --platform web`。
4. 真机调试需 HarmonyOS NEXT 设备并开启开发者模式；签名需华为开发者账号。

## 构建与运行

### 1. 生成内置前端资源

在**主项目根目录**执行：

```bash
# 导出 Expo Web 静态产物
npx expo export --platform web --output-dir web-build

# 转换（改写绝对路径为相对路径、生成深链入口/404/version.json）
node harmony/scripts/sync-web.js web-build
```

生成结果位于 `harmony/entry/src/main/resources/rawfile/www/`，已被 `.gitignore` 排除。

> 跳过此步骤也能构建：App 启动时检测到 `www/` 不存在，会自动回退到在线地址
> `https://zqryv.github.io/ZTV/`（需联网）。

### 2. 导入工程

1. 打开 DevEco Studio → **File > Open** → 选择本目录 `harmony/`。
2. 等待工程同步（hvigor 会自动拉取 `@ohos/hvigor-ohos-plugin`）。
3. 在 **File > Project Structure > Project > Signing Configs** 配置自动签名。

### 3. 运行

- **模拟器**：选择 HarmonyOS 模拟器，点击 Run（▶）。
- **真机**：USB 连接设备，开启开发者模式与 USB 调试，点击 Run。

### 4. 构建 HAP

- 菜单 **Build > Build HAP(s)/APP(s) > Build HAP(s)**；
- 产物：`harmony/entry/build/default/outputs/default/entry-default-signed.hap`；
- Debug 包可 `hdc install entry-default-signed.hap`；Release 包可上架华为应用市场。

## 原生桥接口速查

Web 侧通过 `window.ztvNative` 调用，返回 Promise：

```js
// 下载（分块续传），返回沙箱内本地路径
const path = await ztvNative.download(url, "ZTV-v2.8.1-apk", (received, total) => {});

// 缓存（base64 进出，分类目录与 Web 侧同名）
await ztvNative.cacheWrite("audio", "hash123", base64);
const bytes = await ztvNative.cacheRead("audio", "hash123");
await ztvNative.cacheSize("audio");
await ztvNative.cacheClear("audio");

// 交给系统打开安装包
await ztvNative.openFile(path, "application/vnd.android.package-archive");
```

桥只接受白名单方法，并且下载仅允许 `https://`，不做任意 HTTP 透传——
避免把原生网络栈变成 Web 页面的开放代理。

## 已知限制

1. **本机未安装 DevEco Studio / HarmonyOS SDK**，本工程未在本地执行真实 HAP 编译与真机运行；
   已在文件结构、配置语法、资源路径改写层面完成校验。首次构建请在 DevEco 5.0+ / API 12 环境进行。
2. **应用内安装受平台限制**：鸿蒙 NEXT 不允许应用静默安装，更新流程止于
   「下载完成 → 调起系统安装界面」。失败时会明确提示用户去文件管理器手动安装，
   而不是静默无响应。
3. **`.hap` 无法由 CI 直接分发**：必须在 DevEco 中用开发者证书签名，
   因此 `UpdateConfig` 中 `harmony-app` 的下载后缀为 `null`，更新入口退化为「打开 Release 页面」。
   这是刻意为之——宁可少一个按钮，也不给用户一个必然 404 的地址。
4. Web 渲染层内的部分媒体能力仍受设备浏览器内核限制，需真机验证。

## 与主项目的版本同步

- 本工程版本跟随主项目（当前 **2.8.1**），需同时更新：
  `AppScope/app.json5` 的 `versionName` / `versionCode`、`oh-package.json5` 与 `entry/oh-package.json5`；
- 主项目功能更新后，重新导出 Web 并同步 `www/`，鸿蒙 App 即获得一致界面，
  无需改动 ArkTS 代码；只有新增原生能力时才需要动 `NativeBridge.ets`。
