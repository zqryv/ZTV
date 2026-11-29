# ZTV 鸿蒙原生版（HarmonyOS NEXT / OpenHarmony）

本目录是 ZTV 的**鸿蒙原生应用工程**，使用 ArkTS + ArkUI 编写原生应用壳，通过 HarmonyOS `Web` 组件加载项目现有的 Expo Web / PWA 产物。它产出标准 `.hap` 安装包，可安装到 HarmonyOS NEXT 设备、在华为应用市场分发，也可在 OpenHarmony 设备运行。

## 为什么是「原生壳 + Web」而不是纯 ArkUI 重写

主项目是 Expo 51 + `react-native-tvos` 0.74 + expo-router，依赖 30+ 个原生模块（`expo-av`、`expo-file-system`、`react-native-tcp-socket`、`reanimated` 等）。这些模块：

1. **HarmonyOS NEXT 不再兼容 Android APK** —— 主项目的 Android 产物在 NEXT 上无法安装；
2. **React Native TVS / Expo 均没有鸿蒙 target** —— 上述原生模块没有鸿蒙实现，无法直接编译为 `.hap`；
3. **纯 ArkUI 重写全部 UI** 等于重做整个应用，无法复用现有代码与界面。

因此采用华为官方支持的**混合应用（Hybrid App）**模式：

- **原生部分**（ArkTS）：应用入口、窗口/全屏/方向、权限、返回键、外链拦截、加载态——具备完整原生生命周期与桌面图标；
- **Web 部分**（复用主项目）：全部业务界面与功能（直播、在线音乐、网络收音机、搜索、遥控器焦点交互、设置、模块化更新）——直接复用 Expo Web 导出产物，与主项目同源、同版本。

这样既能交付真正的鸿蒙原生 App，又能 100% 复用现有功能与界面，避免两套代码库分叉。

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
│       ├── module.json5              # 模块配置：Ability、权限、设备类型
│       ├── ets/
│       │   ├── entryability/EntryAbility.ets   # 原生应用入口
│       │   └── pages/Index.ets                 # Web 组件加载页（核心）
│       └── resources/base/
│           ├── profile/main_pages.json         # 页面路由
│           ├── element/{string,color}.json     # 字符串与颜色资源
│           ├── media/app_icon.png              # 模块图标
│           └── rawfile/                        # 内置离线 Web 包（生成物，gitignore）
├── scripts/
│   └── sync-web.js                   # Expo Web 产物 → 鸿蒙离线包 转换脚本
├── .gitignore
└── README.md                         # 本文档
```

## 依赖说明

| 依赖 | 来源 | 用途 |
| --- | --- | --- |
| HarmonyOS SDK API 12 | DevEco Studio 自带 | ArkTS 编译与 HAP 构建 |
| `@ohos/hvigor` / `@ohos/hvigor-ohos-plugin` | OpenHarmony 官方（DevEco 自动安装） | 构建任务编排 |
| `@kit.AbilityKit` / `@kit.ArkUI` / `@kit.PerformanceAnalysisKit` / `@kit.BasicServicesKit` | HarmonyOS 系统 Kit | Ability、Web 组件、日志、错误类型 |
| `@ohos.web.webview` | HarmonyOS 系统 | Web 组件控制器 |

**无第三方 ohpm 运行时依赖**，全部使用系统能力，供应链风险低。

Web 业务代码依赖见主项目 `package.json`（Expo Web 导出时已打包进 `www/`），鸿蒙工程本身不需要 npm/yarn 安装业务依赖。

## 前置条件

1. **DevEco Studio 5.0 或更高版本**（需安装 HarmonyOS SDK API 12）。
2. Node.js 18+（仅用于运行 `sync-web.js` 生成离线包）。
3. 主项目可正常执行 `npx expo export --platform web`（见主项目 `package.json`）。
4. 真机调试需 HarmonyOS NEXT 设备并开启开发者模式；签名需华为开发者账号。

## 构建与运行

### 1. 生成离线 Web 包（可选但推荐）

在**主项目根目录**执行：

```bash
# 导出 Expo Web 静态产物
npx expo export --platform web --output-dir web-build

# 转换为鸿蒙离线包（改写绝对路径为相对路径、生成深链入口/404/version.json）
node harmony/scripts/sync-web.js web-build
```

生成结果位于 `harmony/entry/src/main/resources/rawfile/www/`。该目录已被 `.gitignore` 排除，不会提交到仓库。

> 跳过此步骤也能构建：App 启动时检测到 `www/` 不存在，会自动回退到在线地址 `https://zqryv.github.io/ZTV/`（需联网）。

### 2. 导入工程

1. 打开 DevEco Studio → **File > Open** → 选择本目录 `harmony/`。
2. 等待工程同步（hvigor 会自动拉取 `@ohos/hvigor-ohos-plugin` 等构建依赖）。
3. 在 **File > Project Structure > Project > Signing Configs** 中配置自动签名（需登录华为开发者账号）。

### 3. 运行

- **模拟器**：选择 HarmonyOS 模拟器，点击 Run（▶）。
- **真机**：USB 连接 HarmonyOS NEXT 设备，开启开发者模式与 USB 调试，点击 Run。

### 4. 构建 HAP 安装包

- 菜单 **Build > Build HAP(s)/APP(s) > Build HAP(s)**；
- 产物路径：`harmony/entry/build/default/outputs/default/entry-default-signed.hap`；
- Debug 包可直接 `hdc install entry-default-signed.hap` 安装；Release 包可用于上架华为应用市场。

## 在线 / 离线模式

`entry/src/main/ets/pages/Index.ets` 顶部有 `ONLINE_URL` 常量，默认离线优先：

- 检测到 `rawfile/www/index.html` 存在 → 加载本地包（离线可用）；
- 本地包缺失或加载出错 → 自动切换到在线 Pages 地址；
- 修改 `INTERNAL_HOSTS` 可调整允许在 WebView 内打开的域名，其余外链由系统处理。

## 已知限制

1. **本机未安装 DevEco Studio / HarmonyOS SDK**，因此本工程未在本地执行过真实 HAP 编译与真机运行；已在文件结构、配置语法、资源路径改写层面完成校验。首次构建建议在 DevEco 5.0+ / API 12 环境进行。
2. WebView 内的视频播放依赖设备浏览器的媒体能力；部分 HLS/DRM 流在 WebView 中的表现可能与独立浏览器一致，需在真机验证。
3. 应用内更新：鸿蒙 App 通过 WebView 加载的页面检测到新版本时，走「浏览器下载 / 前往发布页」流程，不支持像 Android 那样直接安装 APK（系统限制）。
4. 纯 ArkUI 原生控件版本需要重写全部界面，不在本工程范围内；如后续需要，可在本工程基础上逐步用 ArkUI 组件替换 Web 页面。

## 与主项目的版本同步

- 本工程版本跟随主项目 `package.json` / `app.json5` 的 `version`（当前 2.6.0）；
- 每次主项目发布新版本：先重新生成离线包（`sync-web.js`），再同步更新 `AppScope/app.json5` 的 `versionName` 与 `versionCode`、`oh-package.json5` 的版本号；
- 主项目功能更新后，只要重新导出 Web 并同步 `www/`，鸿蒙 App 即可获得完全一致的功能与界面，无需改动 ArkTS 代码。
