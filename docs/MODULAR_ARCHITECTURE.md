# ZTV 模块化结构说明

> **v2.8.0 重要变更：模块独立升级机制已删除。**
> 本文档原为 v2.5.0「模块可独立升级」的设计说明。该机制（`module-registry.json`、
> `module-packs/*.json`、`ModuleManager`、`ModuleRegistry`、`defaultPacks`、
> 校验和与独立更新入口）在实际使用中被证明**维护成本高于收益**：
> 配置极少变动，却需要额外维护清单、校验和、下载与回滚流程。
> v2.8.0 已将其整体移除，配置改为编译期常量。
> 目录分层（`modules/<id>/` + 路由薄壳）保留 —— 它有独立价值，与升级机制无关。

## 一、仍然保留的部分：目录分层

模块层的价值在于**把每个功能的 UI 与逻辑收在一个目录内**，改一个功能不需要在
`app/`、`components/`、`constants/`、`services/` 四处跳转。

```
ZTV/
├── app/                          # Expo Router 路由薄壳（每个文件只有 3 行）
│   ├── search.tsx  → modules/search/SearchScreen
│   ├── music.tsx   → modules/music/MusicScreen
│   └── radio.tsx   → modules/radio/RadioScreen
├── modules/                      # 模块层：每个目录自包含
│   ├── search/
│   │   └── SearchScreen.tsx      # 搜索 UI（系统键盘 + 显式 focus）
│   ├── music/
│   │   ├── MusicScreen.tsx       # 在线音乐 UI
│   │   ├── musicCore.ts          # 检索主链路（缓存 / 雷达 / 熔断 / 降级入口）
│   │   ├── musicCache.ts         # 有效结果缓存 + 关键词记忆
│   │   └── musicDiscovery.ts     # 榜单雷达去重注入 + 请求熔断
│   └── radio/
│       ├── RadioScreen.tsx       # 收音机 UI + 离线筛选 / 预缓存 / 断网回退
│       └── offlineCatalog.ts     # 离线节目单与类型映射
├── components/                   # 跨模块共享 UI 基础设施
│   ├── SearchInput.tsx           # 统一可聚焦输入框（点按即 focus）
│   └── FocusableTextInput.tsx    # 弹窗表单输入框（遥控器可逐格编辑）
├── constants/
│   └── ModuleConfig.ts           # v2.8.0：三个模块的配置常量（原模块包内容）
├── services/
│   ├── updateChannels.ts         # 更新端点选址（实测可达性优先）
│   ├── updateService.ts          # 整包更新（版本检查 + 下载 + 安装）
│   └── offlineCache.ts(.web.ts)  # 离线音频缓存（原生 / Web 双实现）
```

## 二、配置改为编译期常量

原先通过 `moduleManager.getConfig<T>("music")` 三级降级（内存 → AsyncStorage →
内置包）读取的配置，现在直接 import 常量：

```ts
import { MUSIC_MODULE_CONFIG, SEARCH_MODULE_CONFIG, RADIO_MODULE_CONFIG } from "@/constants/ModuleConfig";
```

`constants/ModuleConfig.ts` 完整保留了原有的全部配置项：

| 模块 | 配置内容 |
| --- | --- |
| `SEARCH_MODULE_CONFIG` | 关键词最大长度、候选条数、热搜 TOP 数量、「猜你想搜」区间 |
| `MUSIC_MODULE_CONFIG` | 缓存 TTL / 条数、防抖、熔断阈值与冷却、榜单雷达参数、音质偏好 |
| `RADIO_MODULE_CONFIG` | 离线缓存配额、预缓存条数、断网回退、并发下载上限、分类、离线节目单 |

`loadRadioModuleConfig()` 仍返回 Promise，调用方无需改动。

**取舍说明**：配置随 App 一起发布，改配置需要发版。这是有意的 ——
这类参数一年也改不了几次，而远程下发带来的「远端配置与本地不一致」问题、
以及清单 / 校验和 / 下载 / 回滚全套代码的维护成本，远大于收益。

## 三、已删除的清单

以下文件与机制在 v2.8.0 中完全移除，不应再被引用：

| 已删除 | 原职责 |
| --- | --- |
| `module-registry.json` | 远程模块清单（版本 / 校验和 / 体积 / 变更记录） |
| `module-packs/*.json` | 可远程下发的模块资源包 |
| `modules/ModuleManager.ts` | 独立检查、下载、校验、缓存、回滚 |
| `modules/ModuleRegistry.ts` | id → 元数据 / 入口 / 版本 |
| `modules/defaultPacks.ts` | 内置默认配置与 `APP_VERSION` |
| `modules/contracts.ts` | 模块契约类型 |
| `modules/checksum.ts` | FNV-1a 64 校验 + 版本比较 |
| `components/settings/ModuleUpdateSection.tsx` | 「模块独立更新」设置区 |
| `scripts/buildModulePacks.js` | 生成资源包与清单 |
| `services/updateChannels.ts` 的 `getModuleRegistryUrls` / `getModulePackUrls` | 模块端点推导 |
| `services/updateService.ts` 的 `checkModuleUpdates` / `updateModule` / `rollbackModule` / `getModuleStates` | 模块更新转发 |

`app.json` 的 `extra` 中也移除了 `moduleRegistry` / `modulePackDir`；
`scripts/preparePages.js` 不再向 Pages 发布这两类文件；
两个 CI 工作流不再以它们作为触发路径。

## 四、更新能力现状

模块级热更删除后，**所有更新都走整包更新**（下载对应平台的 Release 安装包）。
这部分的实现在 v2.7.0 / v2.7.1 / v2.8.0 中持续加固：

- **版本检查**：并发竞速，自有 Pages 的 `version.json` / `build-info.json` 置顶
  （实测 `raw.githubusercontent` / `cdn.jsdelivr` / `ghproxy` 在国内多数网络下
  连接失败，jsDelivr 边缘又存在 CDN 缓存滞后）；
- **下载**：Range 分块续传、跨源指纹校验、按块大小推导超时、同源就地重试；
- **失败提示**：`utils/updateErrors.ts` 归类为可操作的中文结论。

详见 `README.md` 的「自动更新」一节。

## 五、验证结果（v2.8.0）

| 项目 | 结果 |
| --- | --- |
| `npx tsc --noEmit` | 0 错误（仅 harmony 工程缺 `@ohos/hvigor-ohos-plugin` 的环境信息） |
| `node scripts/verifyModules.js` | **45/45** |
| `node scripts/verifyRefactor.js` | **51/51** |
| `node scripts/verifyLargeScreenMatrix.js` | **248/248** |
| `npx jest --silent` | 11 suites / 160 tests / 1 snapshot 全通过 |

## 六、第三方参考与许可

- 在线音乐核心逻辑参考 [akudamatata/Solara](https://github.com/akudamatata/Solara) 2.0 的公开设计说明（智能缓存、榜单雷达、无感记忆、请求熔断）。Solara 采用 **CC BY-NC-SA**（禁止商用、衍生需同协议开源）；本项目**未复制其任何代码**，仅借鉴思路并用 TypeScript / React Native 独立实现，在此保留出处与致谢。
- 离线广播缓存参考 RadioResurrector（滚动缓冲 + 断网切换）、Radiola / hiqradio（录音保存离线收听）的公开设计；实现为独立编写。
- 离线节目音频使用 SoundHelix 公开演示音频（公版器乐，允许离线缓存），节目单内逐条标注 `license` 与 `source`。
