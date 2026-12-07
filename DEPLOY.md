# ZTV 部署与发布指南

## 0. 版本号策略：**每次改动都必须升版本号**

自 v2.7.0 起，版本策略调整为「**语义化版本 + 构建指纹双轨**」：

- **只要改动了源码 / 数据 / 资源，就必须同步提升 `package.json` 与 `app.json` 的版本号。**
  原因是已安装的老包只认「远端版本号严格大于本机版本号」，仅靠指纹无法让老版本用户收到提示。
- `scripts/writeBuildInfo.js` 仍会对参与运行的源码 / 数据 / 资源做 FNV-1a 内容哈希，产出 `build-info.json`（含 `buildId`），
  用于**同一版本号内的补充判定**（例如热修后小范围重发）。
- 客户端判定顺序：`远端版本号 > 本机版本号` → 有更新；版本号相同再比 `buildId`，不一致也视为有更新。
- 换行做了归一化（CRLF→LF），因此 Windows 本地与 Linux CI 会算出同一个 buildId。

**发版清单（务必逐项确认）**，版本号出现在 3 处，必须一致：

| 文件 | 字段 |
| --- | --- |
| `package.json` | `version` |
| `app.json` | `expo.version` |
| `desktop/package.json` | `version` |

同步还要改：`harmony/{oh-package.json5,entry/oh-package.json5,AppScope/app.json5}`。
校验脚本已改成以 `package.json` 为基准动态比对（v2.7.1 起），不再写死版本号，
但仍会校验三处一致 —— 漏改任何一处 `verify:refactor` / `verify:modules` 会直接报错拦下。

> v2.8.0 起 `modules/defaultPacks.ts` 已删除，`APP_VERSION` 不再存在，无需同步。

| 你的动作 | 自动发生的事 |
| --- | --- |
| 提交源码/数据到 `main` | `auto-tag.yml` 建 `v{version}-N` 标签 → `release.yml` 重打包 |
| 同上 | `pages.yml` 重建 Web 站点并发布新的 `build-info.json` |
| 用户打开 App | 先比版本号，再比 buildId，任一变大即弹更新提示 |

> 纯文档（`docs/`、`README.md`、`DEPLOY.md`）与校验脚本改动**不会**触发发版，避免无意义构建。

## 1. 仓库与分支

- 仓库：`https://github.com/zqryv/ZTV`，主分支 `main`。
- 应用内「检查更新」读取 `constants/UpdateConfig.ts` 的 `GITHUB_OWNER` / `GITHUB_REPO`（当前为 `zqryv/ZTV`），优先请求 GitHub Releases API，失败时并发竞速回退 raw / jsDelivr / Pages 镜像。
- 构建清单端点由 `UPDATE_CONFIG.getBuildInfoUrls()` 提供，与版本清单同源（jsDelivr 三节点 + ghproxy + raw + Pages）。

## 2. 发布流程

正常开发只需提交并推送：

```bash
cd ZTV
node scripts/writeBuildInfo.js   # 本地更新指纹（CI 也会自动重算）
git add -A && git commit -m "fix: 描述本次改动"
git push origin main
```

推送后 `auto-tag.yml` 会自动创建 `v2.7.0-{N}` 标签并发版；产物统一发布/覆盖到固定的 `v2.7.0` Release，因此**客户端下载地址保持稳定**。

如需手动发版（例如只想重建安装包）：

```bash
curl -X POST \
  -H "Authorization: Bearer <PAT>" \
  -H "Accept: application/vnd.github+json" \
  https://api.github.com/repos/zqryv/ZTV/actions/workflows/release.yml/dispatches \
  -d '{"ref":"main"}'
```

## 2.1 为什么 tag 是「版本号-N」而不是纯版本号

- 同一个版本号可能因为「发现漏改、再补一版」而需要重发，纯 `v2.7.0` 标签已存在时无法重复创建；
- 因此 tag 用 `v2.7.0-1`、`v2.7.0-2` 递增，保证每次提交都能真正触发一轮构建；
- 产物名与 Release 仍固定为 `v2.7.0`，客户端下载地址保持稳定。

> 注意：**tag 递增不等于版本升级**。要让已安装的老包收到更新提示，必须真的把版本号从 `2.7.0` 提到 `2.7.1`；只加 `-N` 后缀只对「同版本号 + buildId 变化」的场景有用（且只有已带指纹的新包才认）。

## 3. Release 产物（7 个）

| 平台 | 资源文件 |
| --- | --- |
| Android TV（5.0+） | `ZTV-v{version}-android-tv.apk` |
| Android 手机/平板 / 鸿蒙 4.x | `ZTV-v{version}-android.apk` |
| 鸿蒙 NEXT（原生 App，v2.8.1 起） | 仓库 `harmony/` 目录（DevEco 构建 `.hap`） |
| 鸿蒙 NEXT（离线前端资源，非应用本体） | `ZTV-v{version}-harmony-web.zip` |
| Windows | `ZTV-v{version}-windows-setup.exe` |
| Ubuntu | `ZTV-v{version}-linux-amd64.deb` |
| macOS | `ZTV-v{version}-macos-universal.dmg` |
| iOS（iPhone / iPad） | `ZTV-v{version}-ios-xcode-project.zip` |

> 签名 IPA 为可选 job，需配置 `EXPO_TOKEN` 与 `ENABLE_IOS_EAS`，默认跳过。

## 4. GitHub Pages 网站

- **访问地址**：https://zqryv.github.io/ZTV/ （已启用，Pages API 状态 `built`）。
- **当前部署方式**：`.github/workflows/pages.yml` 已启用，Pages Source 设为 **GitHub Actions**（`build_type: github-actions`）。`push main` 且相关源文件变更时自动构建并部署站点；也可在 Actions 页手动 `workflow_dispatch` 触发。
- **构建步骤**（workflow 内）：`yarn install --frozen-lockfile` → 临时注入 `expo.experiments.baseUrl = "/ZTV"` → `npx expo export --platform web` → `node scripts/preparePages.js web-build` → `actions/deploy-pages@v4`。启用该工作流需要具备 `workflow` scope 的凭证（当前 PAT scopes：`repo, workflow, write:packages`）。模板原件保留在 `docs/pages-workflow.yml` 供参考。
- `preparePages.js` 负责：把资源绝对路径改写为 `/ZTV/...`、生成 `404.html` 作为 SPA 深链回退、生成 `.nojekyll` 保留 `_expo` 资源目录、把 PWA manifest 改为相对路径；`search/ music/ radio/ live/ play/ detail/ favorites/ settings/` 另有同名 `index.html`，让深链直接返回 200。
- 仓库中的 `app.json` **不含** baseUrl，因此 `release.yml` 产出的鸿蒙离线 PWA zip 仍可用 `file://` 直接打开，不受 Pages 子路径影响。
- 站点支持直接访问 `/ZTV/`、`/ZTV/search`、`/ZTV/music`、`/ZTV/radio` 等路由。

## 5. 各平台安装方式

- **Android TV**：U 盘拷贝 APK 安装，或 `adb install -r ZTV-v{version}-android-tv.apk`。
- **Android 手机/平板 / 鸿蒙 4.x**：直接安装 APK，允许「未知来源」。
- **鸿蒙 NEXT**：自 v2.8.1 起交付为**原生 App（APP 模式）**——用 DevEco Studio 5.0+（SDK API 12）打开仓库 `harmony/` 目录构建 `.hap` 并签名，支持 phone / tablet / 2in1 / **tv**；下载、缓存、安装包打开由 `NativeBridge.ets` 用系统 Kit 实现。步骤与限制见 `harmony/README.md`。
  - `harmony-web.zip` 已改为**离线前端资源包**（供 `sync-web.js` 注入 App 内 `rawfile`），不再是应用本体，也不再作为应用内更新目标。
  - `.hap` 必须用开发者证书签名，CI 无签名材料，因此 `UpdateConfig` 中 `harmony-app` 的下载后缀为 `null`，客户端更新入口退化为「打开 Release 页面」。
- **Windows / Ubuntu / macOS**：双击安装包 / `sudo apt install ./ZTV-v{version}-linux-amd64.deb`。
- **电视 / 投影仪浏览器**：打开 Pages 网址，方向键移动焦点、Enter/OK 确认、Escape 返回；媒体键可播放/暂停。

> Windows / Ubuntu / macOS 安装包由 `desktop/` 下的 Electron 外壳封装 Web 导出物生成，视频解码能力弱于 Android TV 版，主要用于大屏浏览与设置体验。

## 6. 本地验证

```bash
cd ZTV
yarn typecheck                       # tsc --noEmit
npx jest --ci --runInBand            # 单元 / 快照测试
node scripts/verifyRefactor.js       # 既有重构不变式
node scripts/verifyLargeScreenMatrix.js  # 大屏分辨率矩阵（8 分辨率 × 3 平台）
node scripts/verifyModules.js        # 输入焦点 / 在线音乐 / 离线广播 / 更新通道
node scripts/verifyAudioSources.js  # 音源真实可用性
npx expo export --platform web      # Web/PWA 静态导出
```

## 7. v2.8.1 验证结果

- `tsc --noEmit`：**0 错误**（仅 harmony 工程缺 `@ohos/hvigor-ohos-plugin` 的环境提示）。
- Jest：**13 suites / 181 tests** 全通过（新增 `DeviceProfiles` 13 项、`harmonyBridge` 8 项）。
- `verifyRefactor.js`：**51/51**。
- `verifyModules.js`：**45/45**。
- `verifyLargeScreenMatrix.js`：**248/248**，8 分辨率 × 3 平台。
- `verifyAudioSources.js`：**12/12**。
- `verifyHarmonyApp.js`：**39/39**（联想机型识别精确性、低配预算、鸿蒙原生桥三项能力、Web 侧完整降级、六处版本号统一、坏引用已清理）。
- `syncHarmonyVersion.js --check`：版本 `2.8.1` → `versionCode 2008001` 一致。
- CI：`release.yml` 新增 `verify` job，先跑 tsc + Jest + 五个校验脚本，通过后才允许构建发版。

### v2.8.0 验证结果（历史）

- Jest 11 suites / 160 tests；`verifyRefactor` 51/51、`verifyModules` 45/45、`verifyLargeScreenMatrix` 248/248、`verifyAudioSources` 12/12。
- 构建指纹 `buildId=3442c0b7d54da87f`（146 files）；更新链路实测 `version.json` 1128ms 返回正确版本，并发竞速 2974ms 结束。
- 完整说明：`docs/MODULAR_ARCHITECTURE.md`、`docs/OFFLINE_RADIO.md`、`docs/LARGE_SCREEN_ADAPTATION.md`。

## 8. 单独升级一个模块（不发版）

> **v2.8.0 已移除该能力。** 模块独立升级（`module-registry.json` + `module-packs/*.json`
> + `ModuleManager`）维护成本高于收益，配置已改为 `constants/ModuleConfig.ts` 中的
> 编译期常量。**现在任何功能变更都需要发版**，更新走整包下载。
> 历史设计说明见 `docs/MODULAR_ARCHITECTURE.md`。

## 9. 国内 / 海外更新通道

| 用途 | 优先通道 | 兜底通道 |
| --- | --- | --- |
| 版本检查 / 构建指纹 | `api.github.com`（Releases API）、`zqryv.github.io/ZTV`（`version.json` / `build-info.json`） | `fastly.jsdelivr.net`、`gcore.jsdelivr.net`、`cdn.jsdelivr.net`、`ghproxy.net`、`raw.githubusercontent.com` |
| 安装包下载 | `ghproxy.net`、`gh-proxy.com` 加速前缀 | GitHub Releases 直连 |

- **v2.8.0 端点重排（实测依据）**：逐一探测 9 个候选端点（国内家宽），结果是
  `api.github.com` 200、Pages 站点 200、`fastly/gcore.jsdelivr.net` 200，
  而 `raw.githubusercontent.com`、`cdn.jsdelivr.net`、`ghproxy.net` **全部连接失败**。
  更关键的是 jsDelivr 边缘对 `@main` 引用存在 CDN 缓存滞后，返回的 `package.json`
  还是**上一个版本号** —— 用户会看到「连上了但不是最新」。
  因此 `services/updateChannels.ts` 把自有 Pages 端点置顶。
- 实测效果：`version.json` **1128ms** 返回正确版本，整轮并发竞速 2974ms 结束
  （旧实现串行最坏需 26s+）。
- `auto` 模式仍按时区 / 语言提示决定首轮优先通道，且**所有端点全部并发**，
  任一可用即成功；成功端点的基址写入 AsyncStorage，下次优先。
- 所有 URL 带请求时时间戳，避免 CDN 返回旧版本。
- `scripts/preparePages.js` 会把 `version.json` 与 `build-info.json` 发布到 Pages；
  在 jsDelivr / raw 被阻断的网络下，客户端仍能完成版本检查。
- `app.json` 的 `extra` 声明 `updateChannels`（`api.github.com` / `zqryv.github.io`），
  便于换仓库或自建镜像时统一改配置。
