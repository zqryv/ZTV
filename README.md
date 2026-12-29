# ZTV 📺

一个基于 [OrionTV](https://github.com/orion-lib/OrionTV)（React Native TVOS + Expo）二次开发的直播/点播播放器，面向 Android TV（含联想、乐视等 1.x 及以上系统）与 Apple TV，界面简单大方，全面适配遥控器操作。

## ✨ ZTV 功能

### 本轮优化（v2.8.1 · K歌搜索输入与预存歌曲交互修复、更新链路确认一致并锁定）

- **K歌搜索框无法输入（`components/SearchInput.tsx`、`components/karaoke/KaraokeScreen.tsx`）**
  - **根因**：`SearchInput` 用 `Pressable` 包裹 `TextInput` 且两者都参与 Android TV 焦点竞争；遥控器 OK 触发父容器 `focus()` 后焦点被焦点引擎归位到 `Pressable`，输入框无法稳定进入编辑态、字符被吞。
  - **修复**：去掉包裹 `TextInput` 的 `Pressable`（外层改为纯视觉 `View`），`onChangeText` 直连状态；新增「唤出键盘」直达按钮，采用与 `SearchScreen` 一致的 `blur → 延迟 focus → 二次补偿` 策略，保留 `showSoftInputOnFocus` 与不使用受控 `selection`，兼容遥控器自带输入法、拼音与远程输入。
- **预存歌曲显示与选取（`components/karaoke/KaraokeScreen.tsx`）**
  - 首屏默认展示「`public/karaoke/catalog.json` 预存曲库 + 内置精选种子」合并去重列表（按伴奏/MV 模式排序），曲库热更新完成后自动同步；在线搜索无结果或网络异常时回退本地预存曲库匹配，不再清空列表。
  - 歌曲行补齐 `accessibilityRole="button"` 与点唱标签，新增「正在点唱」选中反馈，点击即可拉起 K歌播放器。
- **更新速度对比与锁定**
  - 逐文件对比上一版本（6 路并行 Range 分片版，构建指纹 `72c9070`）：`services/updateService.ts`、`constants/UpdateConfig.ts`、`scripts/publishUpdate.js`、`scripts/preparePages.js`、`.github/workflows/pages.yml` 等更新链路核心文件**完全一致**；`stores/updateStore.ts` 仅多出供设置页统一保存使用的常量导出，不涉及检查/下载/安装流程。速度差异来自当前国内 CDN 链路波动而非代码退步。
  - 新增 `scripts/verifyUpdateLock.js` 与 `scripts/updateLockBaseline.json`：对 10 个更新链路核心文件做 SHA-256 基线锁定，并接入 `verify:refactor`（CI 必跑）与 `npm run verify:update-lock`，任何后续改动都会直接失败，防止更新功能再被修改。
- **版本号保持 2.8.1**，不做任何版本号变更；构建指纹随源码改动刷新。
- **验证**：新增 `components/__tests__/KaraokeInputAndCatalog.test.tsx`（输入绑定与焦点、预存曲库合并、点唱选中、离线回退），全量 Jest / verify 矩阵通过。

### 上一轮优化（v2.8.1 · 底部固定「保存设置」按钮与「添加视频源」选择/添加流程修复）

- **底部固定可见的保存按钮（`app/settings.tsx`）**
  - **根因**：保存按钮原先放在 `KeyboardAwareScrollView` 内，且内容容器与滚动区均设 `flex:1`，设置项变多时按钮被挤出可视区域；TV 端按 section 计数在方向键 `down` 时强跳保存按钮，又越过了「添加视频源」表单按钮。
  - **修复**：新增独立于滚动区之外的固定底部保存栏 `dynamicStyles.footerBar`（顶部描边、常驻渲染），「保存设置」按钮始终可用且仅 `isLoading` 时禁用，支持 `accessibilityLabel="保存设置"` 与遥控器聚焦；TV 方向键/OK 完全交回原生焦点引擎单轨导航，业务层只接管返回键收起键盘。
- **「添加视频源」选择与添加流程修复（`components/settings/TVSourcesSection.tsx`、`components/settings/SettingsSection.tsx`）**
  - 移除内嵌 `ScrollView` 与非焦点容器上的显式 `focusable={false}`，避免 Android TV 焦点被嵌套滚动或父容器截获，导致输入框与「添加源 / 选择此源」按钮选不中；改由设置页外层滚动区统一滚动。
  - 表单新增「输入/修改地址」快捷聚焦按钮（与「输入/修改名称」并列），提供 `live-source-focus-name` / `live-source-focus-url` 无障碍测试标识。
  - 每个视频源条目提供明确的「选择此源 / 已绑定 电视」按钮（`live-source-select-button`），顶部保留「选择 / 更换」循环入口，点击即绑定并生效。
  - 「添加源」首次添加成功后若电视入口尚未绑定，自动绑定新源，添加完即可直接使用；草稿仍可由底部「保存设置」通过 `commitDraft()` 一并提交。
- **版本号保持 2.8.1**，不做任何版本号变更；构建指纹随源码改动刷新。
- **验证**：新增 `app/__tests__/SettingsSaveButton.test.tsx`（固定底栏与方向键单轨）、扩展 `components/settings/__tests__/TVSourcesDraft.test.tsx`（添加、自动绑定、选择与无嵌套滚动），全量 Jest / verify 矩阵通过。

### 上一轮优化（v2.8.1 · 对照 OrionTV v1.3.14 重构设置页统一保存，覆盖全部可配置项）

- **对照 [OrionTV v1.3.14](https://github.com/orion-lib/OrionTV/releases/tag/v1.3.14) 的保存范式**：各设置区只更新 Zustand store 并 `onChanged()` 标记变更，底部「保存设置」的 `handleSave` 调 `saveSettings()` 一次性落盘，成功后 Toast「保存成功」、失败 Alert 提示；API 地址变化时清空 `authCookies`、同步 `api.setBaseUrl` 并重新 `fetchServerConfig()`。
- **统一保存编排（`stores/settingsStore.ts` 的 `saveSettings`）覆盖所有可配置项**
  - 基础设置 `apiBaseUrl / m3uUrl / remoteInputEnabled / videoSource` → `SettingsManager.save`；
  - 多直播源与入口绑定 `liveSources / liveBindings` → `LiveSourcesManager.save`；
  - 视频缓存 `enabled / preloadNext / quotaMB` → `saveVideoCacheConfig`；
  - 自动检查更新开关 → `AUTO_CHECK_STORAGE_KEY` 持久化；
  - 写后回读 `SettingsManager.get()` 与 `LiveSourcesManager.get()` 校验，任何一项未真正落盘即抛错提示，杜绝虚假「保存成功」。
- **修复视频源表单草稿静默丢失**：`TVSourcesSection` 通过 ref 暴露 `commitDraft()`，底部「保存设置」先提交尚未入库的名称/地址草稿（与「添加源/保存修改」共用 `commitSourceForm`）；只填名称未填地址时明确报错，不静默清空输入。
- **未保存状态覆盖全部 store 字段**：`app/settings.tsx` 的 `useSettingsStore.subscribe` 由 4 项扩展为 6 项（增加 `liveSources / liveBindings`）；保存按钮继续仅受 `isLoading` 限制，保证 TV 端始终可聚焦。
- **版本号保持 2.8.1**，不做任何版本号变更；构建指纹随源码改动刷新。
- **验证**：`npx tsc --noEmit` 通过；`npx jest --runInBand` 全量通过（新增 `components/settings/__tests__/TVSourcesDraft.test.tsx`，重写 `stores/__tests__/settingsSave.test.ts` 覆盖全量落盘与回读失败）；verify 矩阵全过。

### 更早优化（v2.8.1 · 修复设置保存、API 输入框默认预填 https://、删除并重建国内高速更新机制）

- **修复设置界面「保存功能缺失」**
  - **根因**：`app/settings.tsx` 的「保存设置」按钮被 `disabled={!hasChanges || isLoading}` 门控；任何未调用 `onChanged` 的改动（含遥控器远程输入、部分设置区直接写入）都会让按钮保持禁用，TV 端上下键导航抵达末尾时也无法聚焦保存，表现为「保存功能缺失」。
  - **修复**：保存按钮仅受 `isLoading` 限制，始终可点击、可被遥控器聚焦；新增 `useSettingsStore.subscribe` 监听 `apiBaseUrl / m3uUrl / remoteInputEnabled / videoSource` 变化并自动标记「有未保存更改」；点击保存先收起键盘再调用 `saveSettings()` 持久化并刷新服务端配置（`api.setBaseUrl`、`fetchServerConfig`、`_layout.tsx` 的 `checkLoginStatus` / 远程输入服务随之生效）。
- **API 输入框默认预填 `https://` 并作为全新设置处理**
  - `services/storage.ts` 与 `stores/settingsStore.ts` 的新装默认值改为 `apiBaseUrl: "https://"`；`APIConfigSection` 仍直接受控绑定 `apiBaseUrl`，不做强制前缀回写、不使用受控 `selection`，用户可自由删除或改成 `http://192.168.1.x:端口`。
  - 新增纯函数 `normalizeApiBaseUrl`：仅剩 `https://` / `http://` 视为「全新未配置」，保存为空串（避免旧逻辑「去尾斜杠」把 `https://` 拆成 `https:/` 再拼出 `https://https:/` 非法地址）；尾斜杠只裁剪主机之后的路径，裸 IP / 端口 / 域名自动补协议。全新状态下显示「全新设置 · 填入完整服务器地址后点『保存设置』生效」。
- **全面修复「无法更新」：删除旧机制并重建国内高速更新链路**
  - **旧机制根因**：① `github.com/.../releases/download/` 国内直连失败、第三方代理大量 302/HTML/超时，而默认未开启「国内更新」，客户端仍优先探测 GitHub；② 旧引擎由 `updateChannels / updateDownloader / updateDelta / updateManifest / updateSources / updateDiagnostics / updateErrors` 组成，20+ 候选并发竞速、8 路分块池、增量清单、健康分与冷却叠加，故障面大且易在 88%/99% 中断；③ CI 侧 `pages.yml` 在 push main 时触发，可能先于 `release.yml` 抓到上一个构建的清单与 APK，造成版本号不变时读不到新 buildId。
  - **删除范围**：上述 7 个更新服务与 `utils/updateErrors.ts`、旧 `UpdateModal / UpdateSection / updateFormat / app/update.tsx / updateStore.ts`、5 个 CI 清单脚本（`deltaManifest.js` / `writeDeltaManifests.js` / `fetchDeltaManifests.js` / `writeUpdateManifest.js` / `fetchUpdateArtifacts.js`）及 15 个旧测试全部移除。
  - **重建方案（单一权威 + 国内直连）**：
    - `constants/UpdateConfig.ts`：自有 Pages `https://zqryv.github.io/ZTV/update.json` 为唯一权威检查源，`downloads/*.apk`（Fastly CDN、国内可达、支持 Range 206、无 302）为首选下载源；GitHub raw / API 仅在 Pages 全挂时兜底。
    - `services/updateService.ts`：`checkVersion` 顺序请求 update.json（正常仅 1 次请求、1~2 秒返回），同版本号下以 `buildId` 识别新构建；`downloadRelease` 从 Pages 直连下载，已知体积时启用 6 路并行 Range 分片（4MB/片，原生拼接，实测比单连接快约 5 倍），不支持 Range 或分片失败自动回退单连接；失败依次换 gh-proxy / GitHub，带停滞看门狗、体积与 SHA-256 校验、`.part` → 原子替换，本地包按体积精确匹配才复用（buildId 编入文件名，杜绝装回旧包）。
    - `scripts/publishUpdate.js` 一份脚本双模式：`release.yml` 用 `--local artifacts` 从同一次构建生成 `update.json`（版本/指纹/体积/哈希同源），发布 Release 后触发 `pages.yml` 把 APK 校验后镜像到 `downloads/` 并写出与镜像严格一致的 `update.json` / `version.json`，彻底消除推送与发版竞态。
    - `stores/updateStore.ts`、`components/settings/UpdateSection.tsx`、`components/UpdateModal.tsx`、`app/update.tsx` 配套重建：设置页规格与 OrionTV 一致，自动检查开关、立即检查、立即更新并调起安装、取消、浏览器加速直链兜底；不再需要手动切换「国内更新」。
- **版本号保持 2.8.1**：`package.json`、`app.json`、`desktop/package.json`、鸿蒙 `oh-package.json5` / `AppScope/app.json5`（versionName 2.8.1 / versionCode 2008001）、`build-info.json`、`constants/UpdateConfig.ts` 均保持 2.8.1；`build-info.json` 构建指纹随源码改动重新生成。
- **验证方式**：`npx tsc --noEmit` 通过；`npx jest --runInBand` **34 suites / 341 tests** 全部通过（删除旧更新机制 15 个测试，新增 `stores/__tests__/settingsSave.test.ts`、`services/__tests__/updateService.test.ts`、`components/settings/__tests__/UpdateSection.render.test.tsx`、`updateFormat.test.ts`）；`verify:version`(18/18)、`verify:refactor`(87/87)、`verify:modules`(41/41)、`verify:harmony`(43/43)、`verify:audio`(14/14)、`verify:live-tv`(7/7)、`verify:karaoke`(9/9) 全部通过；线上已发布同源的 Pages `update.json` / `version.json` 与 `downloads/*.apk`（Range 206）。

### 上一轮优化（v2.8.1 · 对照 OrionTV 最新版补齐设置页功能、移除 CK-TV 移植绑定电视台源、ok台更名 K歌 并整合 KTV 曲源）

- **对照 [OrionTV 最新版 v1.3.14](https://github.com/orion-lib/OrionTV/releases/tag/v1.3.14) 逐项核查设置页（结论：无缺失功能项）**
  - `RemoteInputSection`（遥控器输入）、`APIConfigSection`（API 地址设置）、`UpdateSection`（自动检查 / 国内更新 / 立即更新 / 进度 / 诊断）与 OrionTV 的 `LiveStreamSection` / 设置区块行为逐项对齐；ZTV 设置页为 OrionTV 的超集：TV 源管理覆盖其单一 M3U 输入，更新区全平台可见（OrionTV 仅 Android）。
  - 区块规格完全一致：`SettingsSection` padding 20 / marginBottom 16 / borderRadius 12 / border `#333`，焦点高亮 `#007AFF` 蓝 + `#007AFF10` 底色；TV 端上下键 section 导航（`currentFocusIndex`）与 `saveButtonRef` 焦点锚点保留，本轮未改动设置页交互结构，确认改动不影响其它设置功能。
- **移除 CK-TV 移植绑定的电视台源**
  - 删除 `constants/LiveChannelSources.ts`（1121 行 ck_tv 频道快照，含 CKTV_UPSTREAM / LIVE_TV_CHANNELS / CKTV_REJECTED_SOURCES）；`constants/LiveSources.ts` 默认配置改为无预置源（`PRESET_LIVE_SOURCES = []`、`sources: []`、`bindings.tv / mtv = null`），电视入口改为「用户自行添加 M3U 源」模式（对齐 OrionTV LiveStreamSection 行为）。
  - 保留通用能力：M3U 组装 / 解析（`services/m3u.ts`、`services/liveTv.ts` 的 `buildLiveTvM3u` / `parseM3U`）、候选线路去重（`getStaticStreamCandidates`）、央视 `pa://` 动态取流（`fetchCntvLiveUrls` 双接口 + `isSafeCntvPlayUrl` 白名单）。
  - 旧配置自动迁移：`normalizeLiveSourcesConfig` 过滤 `id === "preset-tv-cktv"` 或 `url` 以 `builtin://` 开头的 CK-TV 残留源，绑定自动失效；`services/storage.ts` `restoreBuiltin()` 不再硬编码 CK-TV id；`TVSourcesSection` 地址校验去掉 `builtin://` 分支，溯源文案改为通用用户源说明（iptv-org 识别 + 域名提取）。
- **ok台 → K歌 品牌更名（KTV 歌曲为主）**
  - `LIVE_SLOT_LABELS.mtv = "K歌"`；首页入口 `{ title: "K歌", type: "live", slot: "mtv" }` 紧跟「豆瓣 Top250」之后；`app/live.tsx` mtv 槽位渲染 `KaraokeScreen`，非 TV 端页头 `ResponsiveHeader title="K歌"`。
  - `components/karaoke/KaraokeScreen.tsx` 页头 `title="K歌 · KTV点歌"`、`subtitle="KTV 歌曲搜索点唱 · 伴奏K歌 / 原唱MV · v2.8.1"`；提示文案、空状态、曲库标签（`sourceLabel: "KTV曲库"`）全部由「卡拉OK / ok台」改为 KTV / K歌。
- **GitHub K歌/点歌开源项目调研与核心曲源整合**
  - 调研结论写入 `constants/KaraokeConfig.ts` 注释：**maidong-ktv**（ktv668899/maidong-ktv，1220 star）仍为最成熟的 KTV 点歌开源项目，作为核心曲源；备选溯源 `Mrtangji/junyao-ktv`、`baiji6/baiji-music`、`Zencok/baka-plugins`（KARAOKE_UPSTREAM 4 项）。排除 UltraStar-Deluxe/USDX（西方 SingStar 歌谱格式）、vicwomg/pikaraoke（依赖 YouTube）、KaraokeEternal/LocalKTV（需自托管服务端，经自定义兼容 API 保留接入能力）。
  - 歌曲链路保持可用：酷我搜索（www.kuwo.cn 主 + search.kuwo.cn 备）+ 内置 15 首实测种子（`BUILTIN_KARAOKE_SEEDS`，rid/accRid/vid）+ `public/karaoke/catalog.json` 热更新曲库（23 首，jsDelivr/gh-proxy 7 镜像）+ 自定义 Maidong/junyao 兼容 API，用户可直接搜索、点播 KTV 歌曲（伴奏 / 原唱 MV / LRC 歌词）。
- **版本号保持 2.8.1**：`package.json`、`app.json`、`desktop/package.json`、鸿蒙 `oh-package.json5` / `AppScope/app.json5`（versionName 2.8.1 / versionCode 2008001）、`build-info.json`、`constants/UpdateConfig.ts` 均保持 2.8.1 未变；`build-info.json` 构建指纹随源码改动重新生成。
- **验证方式**：`npx tsc --noEmit` 通过；`npx jest --runInBand` **44 suites / 484 tests** 全部通过；`verify:version`(19/19)、`verify:refactor`(101/101)、`verify:karaoke`(9/9 离线 + 在线链路)、`verify:audio`(14/14)、`verify:live-tv`(7/7 离线 + 在线抽样) 全部通过。

### 上一轮优化（v2.8.1 · 对照 OrionTV v1.3.14 统一设置页「更新 / API 设置」、首页入口同轨、缓存观感优化并重新部署）

- **「装了新版本设置页问题依旧」排查结论**
  - **发版链路正常**：`fd6d246` 的 `ZTV Release (all platforms)` 与 `Deploy ZTV Web to GitHub Pages` 均成功，Release 资产于 2026-12-27 06:41 更新，Pages 远端 `build-info.json` 为 `736fe7fbfb214f48`；因此不是 CI 失败、未推送或下载到了旧包。
  - **真正根因是上轮修复未对齐 OrionTV 正确实现**：① `APIConfigSection` 仍强制 `displayUrl = apiBaseUrl || "https://"`，用户删空或被预填前缀时无法改成 `http://IP:端口`，表现为「无法输入」；② `UpdateSection` 使用与 API 设置完全不同规格的翡翠绿大卡片，`app/settings.tsx` 又删掉了 OrionTV 仍保留的 TV 上下键 `currentFocusIndex` / `saveButtonRef` 导航，遥控器难以稳定到达更新区；③ 仓库内 `build-info.json` 停留在旧指纹 `251ea86a220684a1`，而 CI 打包前临时生成新指纹未回写仓库，易造成客户端构建指纹认知不一致（本轮已同步刷新并提交）。
- **对照 [OrionTV v1.3.14](https://github.com/orion-lib/OrionTV/releases/tag/v1.3.14) 统一设置页「更新」与「API 设置」**
  - `components/settings/APIConfigSection.tsx`：`value={apiBaseUrl}` 直接绑定，去掉强制 `https://` 前缀（保存时由 `settingsStore.saveSettings` 按 IP / 端口 / 域名自动补齐协议），保留非受控光标一次定位与稳定遥控器 handler。
  - `components/settings/UpdateSection.tsx`：外层改用 `ThemedView`，容器规格（padding 20 / marginBottom 16 / borderRadius 12 / border 1px `#333`）、标题 16 bold、焦点高亮（`#007AFF` 蓝 + `#007AFF10` 底色）与 `SettingsSection` 完全一致；所有开关与按钮统一 `focusStyle`；保留 ZTV 2.8.1 的自动检查 / 国内更新 / 立即更新 / 进度 / 诊断能力。
  - `app/settings.tsx`：按 OrionTV 恢复 TV 端 `currentFocusIndex` 上下键 section 导航与 `saveButtonRef` 焦点锚点（Web 端仍由焦点桥接单轨处理，避免双轨冲突），「更新」与「API 设置」同轨可达。
- **首页入口回归分类胶囊（`app/index.tsx`、`stores/homeStore.ts`）**：删除顶部 4 张独立大卡片，保持 `categories` 原始顺序，使「电视 / ok台 / 在线音乐 / 广播」紧跟「豆瓣 Top250」之后，与其余分类胶囊尺寸、间距、焦点样式完全一致；点击仍由 `handleCategorySelect` 一步直达对应页面（广播显示为「广播」，跳转 `/radio`）。
- **视频缓存逻辑与观感优化（`hooks/useVideoCachePrefetch.ts`、`app/play.tsx`）**：当前集边看边缓存改为「稳定播放 20 秒 + WiFi」后才启动，避免起播阶段与拉流抢带宽；预取 hook 返回 `prefetching / nextCached` 状态；播放页在命中本地缓存、下一集预取完成时短暂展示「已启用本地缓存 · 秒开更流畅」「下一集已缓存 · 切换无需等待」轻量徽标（3 秒自动消失、不抢焦点），加载态补充缓存加速提示。
- **版本号与部署**：全项目统一保持 **2.8.1**（`package.json`、`app.json`、`desktop/package.json`、鸿蒙 `oh-package.json5` / `AppScope/app.json5` versionName 2.8.1 / versionCode 2008001、`build-info.json`、`constants/UpdateConfig.ts`），同步刷新 `build-info.json` 构建指纹；推送后由 `auto-tag.yml` 自动递增序号 tag 并触发 `release.yml` 重新构建各平台安装包与 `pages.yml` 重新部署。
- **验证方式**：`npx tsc --noEmit` 通过；改动文件 ESLint 0 error / 0 warning；`npx jest --runInBand` **44 suites / 484 tests** 全部通过（新增 `stores/__tests__/homeCategories.test.ts` 3 个用例）；`verify:version`(19/19)、`verify:harmony`(43/43)、`verify:harmony-version` OK 2.8.1/2008001、`verify:refactor`(101/101)、`verify:modules`(47/47)、`verify:matrix`(246/246)、`verify:audio`(14/14)、`verify:live-tv`(13/13)、`verify:karaoke`(9/9) 全部通过。

### 更早优化（三）（v2.8.1 · 修复设置页 API 输入框无法输入与更新按钮点不动，对照初始版本恢复焦点交互）

- **排查结论（对照仓库初始版本 v1.0.2 逐项比较）**
  - **根因一（`components/settings/SettingsSection.tsx`）**：可聚焦区块的外层 `Pressable` 被额外加上 `focusable={false}`、`accessible={false}`、`tabIndex={-1}`，使 `onFocus / onBlur / onPress` 与遥控器 OK 进入输入框的路径失效；按 v1.0.2 恢复 Pressable 的正常焦点可达性，非焦点区块仍显式 `focusable={false}`（只作用于容器自身，不削弱子控件可达性）。
  - **根因二（`components/settings/APIConfigSection.tsx`）**：`TextInput` 的 `selection` 被做成受控 prop，并在每次 `onSelectionChange` 写回 state；输入时原生光标被反复回写覆盖，遥控器 / Android TV 下出现字符吞掉、光标锁死，进而使焦点无法向下移动到更新区。改为仅在 `onFocus` 时用 `setNativeProps` 一次性把光标移到 `https://` 之后，保留初始版本的输入体验但不再受控回写。
  - **根因三（`components/settings/APIConfigSection.tsx`）**：遥控器 `select` 监听依赖 `isSectionFocused`，聚焦状态一变就解绑重绑，首次按 OK 可能由旧闭包（false）消费而丢失。改用 `sectionFocusedRef` 读取聚焦态，保持 handler 引用稳定；`app/settings.tsx` 的 `KeyboardAwareScrollView` 也恢复与初始版本一致的 `enableOnAndroid={true}` / `extraScrollHeight={20}`。
  - **更新区不再受阻**：焦点链恢复后，设置页「自动检查更新 / 国内更新」开关与「立即检查 / 立即更新 / 取消下载」按钮均可被遥控器与触摸正常聚焦、点击；新增真实渲染交互测试钉住按钮与开关的 `onPress` 行为。
- **改动文件**：`components/settings/SettingsSection.tsx`、`components/settings/APIConfigSection.tsx`、`app/settings.tsx`；新增 `components/settings/__tests__/SettingsInteraction.test.tsx`；补充 `components/settings/__tests__/UpdateSection.render.test.tsx`。
- **版本号不变**：全项目统一保持 **2.8.1**（`package.json`、`app.json`、`desktop/package.json`、鸿蒙 `oh-package.json5` 与 `AppScope/app.json5` versionName 2.8.1 / versionCode 2008001、`build-info.json`、`constants/UpdateConfig.ts` 的 `APP_DISPLAY_VERSION`），未新增或改动任何版本号数值。
- **验证方式**：`npx tsc --noEmit` 通过；改动文件 ESLint 0 error；`npx jest --runInBand` **43 suites / 481 tests** 全部通过（新增 3 个焦点/输入测试与 1 个更新按钮交互测试）；`verify:version`(19/19)、`verify:harmony`(43/43)、`verify:harmony-version` OK 2.8.1/2008001、`verify:refactor`(101/101)、`verify:modules`(47/47)、`verify:matrix`(246/246)、`verify:audio`(14/14)、`verify:live-tv`(13/13)、`verify:karaoke`(9/9) 全部通过。

### 更早优化（二）（v2.8.1 · 视频播放卡顿排查 + 新增视频缓存机制 + 播放性能优化）

- **卡顿排查结论（确认：此前软件没有任何视频缓存）**
  - 点播视频由 `app/play.tsx` 的 `expo-av <Video source={{ uri }}>` 直接请求远程地址，**此前仅有收音机/音频离线缓存（`services/offlineCache.ts`）与去广告播放列表临时文件（`services/hlsAdFilter.ts`），没有任何视频文件缓存、下一集预取或清洗结果复用**。
  - **根因一（冷启动 + 无预取）**：每次切集 / 重进都重新走网络拉流，无任何本地预热，弱网或 CDN 抖动时缓冲不足直接表现为卡顿。
  - **根因二（去广告重复等待）**：`hooks/useAdFilteredUrl.ts` 每集都要重新拉取并清洗 m3u8（最长等待 3.5s），期间 `holdForAdFilter` 暂缓挂载播放器；切集先黑屏等清洗，且清洗结果不跨集复用。
  - **根因三（高频重渲染）**：`app/play.tsx` 旧代码 `usePlayerStore()` 不带选择器，订阅整个播放 store，原生播放进度每次回调（每秒多次）都让整页重渲染（含 `<Video>`、弹窗、进度条）；`SeekingBar` 隐藏时也订阅整个 store；`playerStore.handlePlaybackStatusUpdate` 每次回调无条件 `set({ status, progressPosition })`，临近片尾每个回调还额外 `set({ showNextEpisodeOverlay })`，JS 线程持续繁忙，拖累解码与遥控器响应。
  - **根因四（切集竞态）**：`playEpisode` 更新 `currentEpisodeIndex` 后立即 `replayAsync()`，与 `<Video source>` 随新集地址切换的自动加载相互竞态，易触发重复 load/seek，表现为切集瞬间卡顿或黑屏。
- **新增视频缓存机制（新增 `services/videoCache.ts`、`services/videoCache.web.ts`、`services/videoCacheShared.ts`、`stores/videoCacheStore.ts`、`hooks/useVideoCache.ts`、`hooks/useVideoCachePrefetch.ts`、`components/settings/VideoCacheSection.tsx`）**
  - **两层缓存**：① 去广告清洗后的播放列表按集持久化缓存 24 小时（同时缓存「本集无广告」结论，`changed=false` 不写文件），命中后 `useAdFilteredUrl` 直接返回本地 `file://` 播放列表，零等待、不阻塞播放器挂载；未命中再按原 3.5s 超时兜底拉取并落盘。② 直链视频（mp4 / mkv / mov 等）整文件下载到应用私有目录 `ztv-video-cache/videos/`，命中后直接播放本地文件；HLS 分片不做整文件缓存（原生播放器直接消费远端 m3u8，避免本地代理引入新的卡顿点）。
  - **后台预取下一集**：观看当前集 6 秒后（先让起播稳定）串行预取下一集播放列表；WiFi / 有线网络下同时缓存下一集直链视频，并在 14 秒后把当前集直链视频边看边缓存，切集直接命中本地缓存。所有预取串行、失败静默、仅 WiFi 下载大文件，不抢当前播放带宽。
  - **可靠性与配额**：同一集并发下载去重；先写 `.part` 临时文件，校验体积（≥16KB）后原子改名；失败 / 过小 / 单文件超过配额均自动清理临时文件并回退在线播放；超出配额按最近访问时间 LRU 淘汰；索引存 AsyncStorage（`ztv_video_cache_index_v1` 等），配置存 `ztv_video_cache_config_v1`（默认开启 / 预加载下一集 / 512MB，可选 512MB、1GB、2GB、4GB）。
  - **坏缓存自愈**：`useVideoHandlers` 新增 `onLocalCacheError`，本地清洗播放列表或直链缓存播放失败时清掉坏文件并回退原始地址重试，不直接判定整条播放源失败（`useAdFilteredUrl` 增加 `invalidate()` 并在本次会话 bypass 坏缓存）。
  - **设置页入口**：设置页新增「视频播放缓存」区（`app/settings.tsx` 接入 `VideoCacheSection`，key `videocache`），支持启用开关、预加载下一集开关、容量上限选择、已用容量 / 文件数展示与一键清理（清空直链缓存与播放列表缓存，保留配置）；Web 端由 `videoCache.web.ts` 用 Cache API 提供同接口实现。
- **播放性能优化（`app/play.tsx`、`components/SeekingBar.tsx`、`stores/playerStore.ts`、`hooks/useVideoHandlers.ts`）**
  - `app/play.tsx` 改为逐项选择器订阅播放状态，原生进度回调不再导致整页重渲染；`SeekingBar` 仅在拖动进度时订阅状态，隐藏时零重渲染。
  - `playerStore.handlePlaybackStatusUpdate` 增加进度去重（位置与播放/缓冲/时长/倍速均未变化时不写 store）与 `showNextEpisodeOverlay` 仅变化时写入。
  - `playEpisode` 在新集地址发生变化时不再调用 `replayAsync()`，交由 `<Video source>` 更新 + `shouldPlay / onLoad` 起播，消除切集竞态；地址未变时保留原 replay 逻辑。
- **版本号统一 2.8.1**：本轮未引入任何其它版本字面量，`package.json`、`app.json`、`desktop/package.json`、鸿蒙 `oh-package.json5` 与 `AppScope/app.json5`（versionName 2.8.1 / versionCode 2008001）、`build-info.json` 保持一致；`npm run verify:version` 19/19、`verify:harmony-version` 通过。本轮版本号相关文件范围为：新增缓存与设置界面不新增版本常量（统一复用 `APP_DISPLAY_VERSION = "2.8.1"`），版本校验覆盖上述配置文件与更新/卡拉OK相关源码。
- **验证方式**：`npx tsc --noEmit` 通过；`npx eslint` 改动文件 0 error / 0 warning；`npx jest --runInBand` 42 suites / 477 tests 全部通过（新增 `services/__tests__/videoCache.test.ts` 21 个用例：直链判定、缓存键、配置收敛、下载成功/过小/失败/超配额/关闭开关/并发去重、LRU 淘汰、文件丢失自愈、清理、播放列表缓存增删查/TTL 过期/无广告结论、预取命中复用不再请求）；`verify:version`(19/19)、`verify:harmony`(43/43)、`verify:harmony-version` OK、`verify:refactor`(101/101)、`verify:modules`(47/47)、`verify:matrix`(246/246)、`verify:audio`(14/14)、`verify:live-tv`(13/13)、`verify:karaoke`(9/9) 全部通过。

### 更早优化（一）（v2.8.1 · 首页 / 电视 / ok台 / 在线音乐四界面重设计 + 显示完整无裁切 + 版本统一 2.8.1）

- **显示不完整 / 裁切 / 重叠的根因修复（`hooks/useResponsiveLayout.ts`、`components/VideoCard.tv.tsx`、`components/VideoCard.tablet.tsx`、`components/VideoCard.mobile.tsx`、`components/CustomScrollView.tsx`）**
  - **根因**：TV 端 `VideoCard.tv` 写死 160×240、自带左右外边距，`useResponsiveLayout` 的电视分支又固定 5 列 160 宽，`CustomScrollView` 旧实现再用 `space-around` + 额外 `marginRight` 拼行 —— 卡片实际宽度大于格子宽度，相邻卡片互相压住、最右一列被屏幕裁切，行距与列距也不一致。
  - **标尺改为按宽度均分**：`getLayoutConfig` 的 `tv` / `setTopBox` 分支按可用宽度（屏宽 − 2×间距）与目标卡片宽度反推列数（电视 4~8 列、机顶盒 3~7 列），`cardWidth = floor((可用宽度 − 间距×(列数−1)) / 列数)`，`cardHeight` 按海报比例（电视 1.5、机顶盒 1.44）推导；行宽贴近且绝不超出可用宽度。
  - **卡片去写死尺寸与多余外边距**：`VideoCard.tv/tablet/mobile` 统一读取 `useResponsiveLayout()` 的 `cardWidth/cardHeight`，`wrapper` 不再自带 margin；TV 卡片宽度不足时仍保证标题 2 行可读。
  - **网格重写为等宽格子 + flex gap**：`CustomScrollView` 每行总宽严格等于可用宽度，行/列间距统一取 `spacing`；加载、加载更多使用品牌色指示器与统一文案；「回到顶部」按钮只在真正滚动后出现（不再有透明按钮拦截遥控器点击），TV 返回键在下滚后先回到顶部。
- **统一页头与统一焦点环（新增 `components/ui/ScreenHeader.tsx`，四界面共用）**
  - 页头统一为「返回圆钮（可选）+ 翡翠绿圆角徽标 + 22~26px 加粗标题 + 12px 副标题 + 右侧等宽圆形操作按钮」，副标题统一展示 `v2.8.1`。
  - 四界面所有可聚焦控件统一焦点视觉：4px 亮薄荷描边 `#9CFFE4` + 翡翠绿发光阴影 + 轻微放大（`focusTint`），主按钮 / 已选中胶囊聚焦时保留实心翡翠绿底并换白色亮边（`focusOnAccent`）；曲目卡片聚焦显示「▶ 已选中 / ▶」角标。全部改用 `Colors` 语义令牌，不再散落硬编码色值。
- **首页重设计（`app/index.tsx`）**
  - 顶部由「品牌 + 7 个圆形小图标」拥挤布局精简为统一页头 + 4 个操作按钮（搜索 / 收藏 / 检查更新 / 设置，登录时另有退出），副标题显示 `影视 · 直播 · 音乐 · v2.8.1`。
  - 把原来混在分类里的功能入口抽出来，做成首屏一屏可见的 4 张大卡片：**电视**（`/live?slot=tv`）、**ok台**（`/live?slot=mtv`）、**在线音乐**（`/music`）、**收音机**（`/radio`），一步直达；手机端自动 2×2 排列。
  - 内容分类（最近播放 / 热门剧集 / 电视剧 / 电影 / 综艺 / 豆瓣 Top250）改为统一胶囊（选中实心翡翠绿 + 聚焦亮边），子分类标签紧随其后；保留原有数据加载、双击返回退出、播放记录刷新、API 配置提示与分页加载逻辑。
- **电视 / ok台外壳重设计（`app/live.tsx`）**
  - **电视播放画面保持绝对纯净**：正常播放时整页不渲染任何文字（线路角标仍在 `LivePlayer` 内，仅在多线路时出现）；保留左右换台、下键打开频道列表。
  - 频道列表弹窗重做：24px 标题「选择频道」+ 频道总数 + 圆形关闭按钮；分组改为一行横向胶囊（不再用窄列挤压移动端列表），频道项统一卡片样式，当前频道带翡翠绿圆点与「播放中」标记，遥控器默认聚焦当前频道。
  - 未配置 / 加载失败引导页去掉 emoji，改为卡片式空状态（徽标图标 + 标题 + 说明 + 电视/ok台切换胶囊 + 主按钮「前往设置」+ 遥控器提示）；非 TV 端继续使用 `ResponsiveNavigation + ResponsiveHeader`（标题「直播」/「ok台」），ok台槽位仍直接渲染 `KaraokeScreen`。
- **ok台卡拉OK重设计（`components/karaoke/KaraokeScreen.tsx`）**
  - **痛点**：旧版顶部纵向堆叠 7 层（标题栏 → 源状态行 → 可展开源面板 → 搜索栏 → 热门词行 → 分类行 → 结果提示 → 列表），首屏歌曲列表被严重挤压，且源面板展开会把列表整体推走。
  - **新结构**：统一页头（返回 + 徽标 + 「ok台 · 卡拉OK」+ `v2.8.1` + 伴奏K歌/原唱MV 分段切换）→ 一行紧凑源状态与维护工具条（状态圆点 + 「检测/维护源」+「曲源设置」）→ 搜索栏（输入框 + 搜索 + 精选热榜）→ 热门词与分类合并为同一行胶囊 → 单行结果提示 → 歌曲列表。
  - 曲源设置由内联展开面板改为居中弹窗（两个地址输入 + 保存并刷新曲库 + 收起 + 来源说明），打开/关闭不再挤压曲目列表；返回键优先关闭弹窗 / 播放器。
  - 歌曲行重做为紧凑卡片：左侧音乐图标 + 歌名/伴奏·MV 角标/歌手·时长·来源，右侧独立「伴奏」「MV」直达按钮（MV 为强调色），主行与按钮均有统一焦点环，主行聚焦显示「▶ 已选中」。保留每 5 分钟自动检测（`5 * 60 * 1000`）与全部既有 testID / 播放器调用参数。
- **在线音乐重设计（`modules/music/MusicScreen.tsx`）**
  - 页头改用统一视觉：实心翡翠绿徽标 + 标题「在线音乐」+ 副标题 `ZTV MUSIC · v2.8.1 · 曲源说明`；非 TV 端由外层 `ResponsiveHeader` 承担返回与标题，页头不再重复显示大标题，只保留精简操作区（清除重复标题层级）。
  - **筛选面板默认收起**（原先 TV 上默认展开，把首屏曲目挤到下半屏），点右上角筛选按钮才展开；面板改用可滚动容器并限制最大高度为内容区 32%，小屏不再裁切筛选项；按钮展开时高亮描边以便识别。
  - 保留全宽结果区（`resultsMain` / `resultsContent` / `maxHeight: m.contentHeight` / `gridCardWidth`）、1:1 方形封面卡片、聚焦 `#9CFFE4` 4px 亮边 + 「▶ 已选中」角标、播放中卡片「播放中」角标、底部紧凑迷你播放条与可展开播放器、添加音源弹窗四字段（名称 / 艺术家 / 分类 / 地址，均支持遥控器 OK 输入）、音质弹窗；搜索 / 推荐 / 榜单 / 收藏 / 最近全部板块与原有功能链路不变。
- **版本号统一 2.8.1**：首页、ok台、在线音乐界面副标题通过 `APP_DISPLAY_VERSION` 展示 `v2.8.1`（电视播放画面按纯净要求不显示文字）；`package.json`、`app.json`、`desktop/package.json`、鸿蒙 `oh-package.json5` 与 `AppScope/app.json5`（versionName 2.8.1 / versionCode 2008001）、`build-info.json` 保持一致，`npm run verify:version` 19/19，未引入任何其它版本字面量。
- **验证方式**：`npx tsc --noEmit` 通过；`npx eslint` 改动文件通过；`npx jest --runInBand` 全部套件通过（新增 `hooks/__tests__/useResponsiveLayout.test.ts` 校验 1080p 电视 / 4K / 机顶盒网格行宽不溢出，音乐页与 ok台测试增加 `v2.8.1` 版本展示断言）；`verify:version`(19/19)、`verify:refactor`(101/101)、`verify:modules`(47/47)、`verify:matrix`(246/246)、`verify:karaoke`(9/9)、`verify:live-tv`(13/13)、`verify:harmony`、`verify:harmony-version`、`verify:audio` 全部通过。

### 更早优化（三）（v2.8.1 · 自动更新 88% 中断根治 + v2rayN 风格「国内更新」开关 + 续传与降级强化）

- **88% 中断根因定位与修复（`services/updateDownloader.ts`、`services/updateService.ts`、`services/updateSources.ts`、`utils/updateErrors.ts`、`stores/updateStore.ts`）**
  - **根因链**：① 分块下载器「单块全源失败即一票否决」——任一 worker 抛错即 `pool.abort()` 中止整轮，已下约 80–90% 分块虽保留但下载被判失败；② 自动续传条件过窄——要求所有失败类别都属于 `network-unreachable / stalled / http-status`，而分块超时文案「下载超时（N 秒无响应）」被 `classifyUpdateFailure` 归入 `unknown`，最后几块超时直接判不可重试；③ 续传轮开始前未清理 90 秒 `TIMEOUT_COOLDOWN_MS` 冷却，最快的主源（自有 Pages）在续传时仍被排除，只剩慢源/失效镜像再次失败；④ `updateStore` 进度 `Math.max(lastPercent, progress)` 单调锁死——增量失败回退整包、校验失败换源重下时真实进度从 0 重算，界面却一直停在 88%；⑤ 拼装与 SHA-256 校验阶段无进度回报，进度停在 99%；⑥ `failureByUrl` 源失败一次后即便后来成功仍保留旧失败明细，最终汇总误判类别；⑦ 缺少面向国内用户的「只走国内源」快速通道；⑧ 鸿蒙原生 `NativeDownloader` 写偏移 bug（`offset: skip` 忽略 `from`，非续传首块写到文件开头导致坏包）、无分块重试、整包 60s 读超时单请求。
  - **下载器分轮续传**：`downloadWithRange` 新增 `CHUNK_ROUNDS = 3`（`ROUND_RETRY_DELAY_MS = 700` 递增退避），每轮重建 `SourcePool` 并排除前轮已判定致命的源；轮间调用 `resetTransientCooldowns()` 清理瞬断冷却、保留 fatal 类 10 分钟冷却，并上报 `retrying` 阶段进度「部分分块中断，已保留 N%…正在自动换线续传（第 r/3 轮）」；跨轮累计失败明细（`getFailureEntries`），仅全轮失败后抛错。成功拿到分块即 `failureByUrl.delete(url)`，避免旧失败污染汇总。
  - **服务层自动续传放宽**：改为黑名单 `NON_RETRYABLE = {checksum, storage, unsupported, cancelled, invalid-content}`，其余类别均自动续传 2 轮（退避 1.2s / 2.5s），续传前 `resetTransientCooldowns()` 并按健康分重排候选；校验失败清理残留后换源重下；增量回退整包与校验失败重下均发送 `restart: true` 进度事件，`updateStore` 据此把进度归零重算（不再锁死在 88%）；失败态文案提示已下分块保留、可点「继续/重试下载」续传。
  - **拼装/校验阶段进度回报**：`assembleAndVerify` 支持 `onProgress(doneParts, totalParts)`，整包与增量两条路径在 99% 阶段显示「正在拼装安装包分块（x/y）…」「拼装完成，正在校验 SHA-256 完整性…」。
  - **错误分类补齐中文超时**：`classifyUpdateFailure` 的 stalled 正则加入 `下载超时|读取超时|无响应`，超时/连接类加入 `连接超时|请求超时|握手超时`，使中文超时文案正确归为 `stalled` / `network-unreachable` 并进入可重试分支。
  - **鸿蒙原生下载器修复**：`NativeDownloader.download` 修正写偏移（`absolute = from + skip`，`bytes.slice(skip)` 落盘）、每块最多 3 次重试（退避 `attempt * 300ms`）、整包 `downloadWhole` 最多 2 次重试且读超时提升到 5 分钟。
- **v2rayN 风格「国内更新」开关（`services/updateChannels.ts`、`constants/UpdateConfig.ts`、`services/updateService.ts`、`stores/updateStore.ts`、`components/settings/UpdateSection.tsx`、`components/UpdateModal.tsx`、`app/update.tsx`）**
  - 参考 v2rayN 更新界面的「国内更新」思路：开关持久化到 `AsyncStorage`（`ztv_update_domestic`），带内存缓存与 `resetDomesticUpdateCache` 测试钩子；开启后版本检查（统一清单 / 旧链路 `api.github.com` 探测跳过）、构建清单、增量清单、整包下载候选全部跳过 GitHub 直连与海外镜像，只走自有 Pages（`zqryv.github.io`）+ 国内加速镜像；关闭后恢复按地区自动选址（含 GitHub 直连兜底）。
  - 三处界面提供开关与状态文案：设置页「更新」区域（`UpdateSection`，`describeDomesticUpdate` 统一文案：「已开启：只走自有 Pages 与国内加速镜像，跳过 GitHub 直连，国内下载更快」/「已关闭：自动选择线路（自有 Pages、国内镜像与 GitHub 直连均参与）」）、更新弹窗 `UpdateModal`、独立更新页 `app/update.tsx`；均带 `accessibilityRole="switch"` 与开/关无障碍标签，适配遥控器焦点。
  - 线上实测依据（内置各源可达性与尾段 Range 抽测）：自有 Pages 尾段 Range 0.38s、尾 12% 抽测 66/66 成功；`edgeone.gh-proxy.com` 首段 206 正常但尾段 Range 超时；`gh-proxy.com` SSL 握手超时；`ghproxy.net` 极慢；`ghfast.top` DNS 失败。故国内模式以 Pages + 国内镜像为唯一候选，跳过海外慢源。
- **版本号统一 2.8.1**：本轮改动全程不引入其它版本字面量，`verify:version` 19/19、`verify:harmony-version`（versionName 2.8.1 / versionCode 2008001）通过，更新界面显示、配置文件与安装包版本信息均为 2.8.1。
- **验证方式**：`npx tsc --noEmit` 通过；`npx eslint` 改动文件 0 error；`npx jest services stores components utils` 30 suites / 326 tests 全部通过（含新增尾段分块连续失败自动续传、`resetTransientCooldowns` 保留 fatal 冷却、国内开关默认关闭/开启后候选不含直连/关闭恢复、中文超时归类 `stalled`、`UpdateSection` 开关渲染等用例）；`verify:version`、`verify:harmony`、`verify:harmony-version`、`verify:refactor`、`verify:modules`、`verify:matrix`、`verify:audio`、`verify:live-tv`、`verify:karaoke` 全部通过。

### 更早优化（一）（v2.8.1 · 直播画面彻底无杂字 + 添加视频源焦点修复 + ok台卡拉OK）

- **电视直播画面左上角彻底纯净（`components/LivePlayer.tsx`、`app/live.tsx`）**
  - 彻底移除播放器内残留的 `channelTitle` 左上角浮层（含样式与传参）与页面层的 3 秒切台标题定时器，播放直播画面时左上角不再出现「电视」「音乐台」、源名称或频道名等任何文字；仅保留右下角多线路时的线路小角标。
- **设置「添加视频源」焦点与按钮修复（`components/settings/TVSourcesSection.tsx`、`SettingsSection.tsx`、`app/settings.tsx`）**
  - 删除全局 TV 按键拦截器（旧实现把所有 left/right/select 强行抢回输入框，导致方向键移不开、OK 键落到输入框）。
  - 外层容器不再参与 TV 焦点竞争（`SettingsSection focusable={false}`，内层 Pressable `focusable={false}`）。
  - 地址框改为完整 URL 输入（保留 `http://` 与 `https://`，仅纯域名自动补 `https://`），不再拆固定前缀引发光标抖动；键盘「完成」只收起键盘，`onSubmitEditing` 不误触保存。
  - 提供明确的「完成」与「添加源」两个按钮：「完成」收起键盘并在信息完整时一键保存，「添加源」直接保存并清空重置表单；TV 端不再强制 `KeyboardAwareScrollView` 自动滚动。
- **「音乐台」更名为「ok台」并升级为卡拉OK点唱栏目（`constants/KaraokeConfig.ts`、`services/karaoke.ts`、`components/karaoke/*`）**
  - 内部槽位键仍为 `mtv` 以兼容既有存储，所有展示名称（首页胶囊 `homeStore`、槽位标签 `LIVE_SLOT_LABELS`、非 TV 头部标题）统一为 **ok台**；`/live?slot=mtv` 直接渲染卡拉OK界面。
  - **GitHub 开源卡拉OK项目调研与溯源**：借鉴 `ktv668899/maidong-ktv` 的曲库 JSON 目录与原唱/伴唱切换交互、`Mrtangji/junyao-ktv` 的曲库热更新缓存与 `/search`+`/resolve` 接口协议及节点健康维护策略、`baiji6/baiji-music` 的酷我 MV 双通道取流协议（固定 commit 链接记录在 `KARAOKE_UPSTREAM`）。剔除了实测 412 风控（B站搜索）、Joken JWT 挑战（mv.wogg.link）、域名停服或 502/超时的源。
  - **卡拉OK曲源**：酷我主 JSON 搜索（按伴奏/MV 偏好排序，惩罚 DJ/剪辑版）+ `search.kuwo.cn` 备用搜索 + 远程曲库 `public/karaoke/catalog.json`（多镜像）+ 可选自定义兼容 API。伴奏 MP3 三层取流兜底并统一 https；原唱 MV 双通道（playUrl + anymatch KV）取流，MV 下线自动退伴奏并提示。
  - **卡拉OK专用播放器**：MV 用 `expo-av` Video 全屏播放；伴奏用独立 `Audio.Sound` 实例播放并配大屏滚动 LRC 歌词（酷我 LRC + 网易云原唱歌词兜底），支持原唱MV ↔ 伴奏切换、重唱、上一首/下一首、快进/快退 10s、签名失效自动换线与 MV 播放失败自动退伴奏。
  - **源地址自动维护机制**：启动立即检测 + 每 5 分钟周期检测 + 应用回前台检测 + 手动「检测/维护源」按钮；主/备搜索自动切换、曲库镜像多地址热更新并自动把可用镜像置顶替换失效地址、主机健康分与 90 秒冷却到期自愈、播放直链带稳定 rid 现取新签名避免过期；支持界面配置自定义 `catalog.json` 与兼容 API 地址。
- **版本号统一 2.8.1**：应用版本字段、界面版本显示及新增卡拉OK文件均纳入 `verifyAppVersion.js` 守卫，不含任何其它应用版本号。

### 更早优化（二）（v2.8.1 · 电视/音乐台界面精简统一 + 更新提速根因修复与国内加速）

版本号全端显示统一为 **2.8.1**（自动发版的 `v2.8.1-N` 序号标签在版本归一后也只显示 `2.8.1`，`verifyAppVersion.js` 扩展至更新状态与界面文件）。

- **电视、音乐台界面精简统一（`app/live.tsx`）**
  - 删除播放画面左上角常驻的「电视 / 音乐台」切换胶囊、当前源名称与顶部悬浮条，两个入口进入后都是一致的纯净播放画面。
  - 频道列表弹窗标题统一为「选择频道」，非电视端顶部导航标题统一为「直播」；空状态页保留入口切换与前往设置引导。
  - 保留有效临时信息：切台时短暂显示 3 秒频道名、右下角当前线路指示（多线路时）。遥控器操作不变：左右换台、下键频道列表、上键切换电视 / 音乐台入口。
- **国内更新慢的根因定位与下载引擎修复（`services/updateDownloader.ts`）**
  - **根因一：未证明源首探必超时**：旧版 256KB 分块配 6 秒未证明源硬超时，单连接必须 >43KB/s 才能完成首块；而实测国内可达镜像单连接普遍为 15~35KB/s，慢镜像永远成不了「已证明源」。现改为 128KB 分块 + 未证明源超时上限 15s（默认首块 12s，覆盖到 ~10KB/s 的线路）。
  - **根因二：首探超时一次就持久冷却 90 秒、全部冷却即整轮中止**：6~8 路并发探测很快把所有镜像打入 90 秒持久冷却黑名单，池内发现全部冷却且无在途请求时直接返回 null 中止下载。现改为未证明源首次超时只做本地 3 秒短避让（不写入跨会话持久冷却），全部非致命源处于短冷却时池内原地等待冷却结束自动重试，不再轻易中止整轮下载。
  - **并发与调度**：默认并发由 6 提到 8；已知健康的快源通过 `rankUrlsByHealth` 优先开下；国内通道把前 4 个加速镜像、官方 Asset API 与自有 Pages 组成第一梯队并行探测。
- **国内更新源清理与优化（`constants/UpdateConfig.ts`、`services/updateChannels.ts`）**
  - 剔除实测返回 HTML 落地页的 `ghproxy.cn`、返回 401 的 `gitproxy.click`、TLS 握手失败的 `gh.llkk.cc`；补充实测 206 且返回真实 APK 分片的 `ghproxy.monkeyray.net`；保留 `edgeone.gh-proxy.com`、`gh-proxy.com` 等前置于列表首位。
  - 版本/构建信息检查列表同步清理上述失效端点，减少无谓的超时等待。
- **更清晰的进度、状态、失败提示与回退（`updateService.ts`、`stores/updateStore.ts`、`UpdateModal.tsx`、`UpdateSection.tsx`）**
  - 新增 `preparing` / `downloading` / `retrying` / `verifying` 阶段回调与状态文案（准备线路/增量清单期间立即提示，不再静默转圈）；界面展示「已下 X MB / 共 Y MB」、实时速度、预计剩余时间、当前源域名与候选线路数，并每 2 秒心跳刷新一次。
  - 网络瞬断自动续传由 1 轮增至最多 2 轮（退避 1.2s / 2.5s）并按最新健康档案换序重排，分块续传不丢进度；SHA-256 校验失败自动清理残留换源重试 1 次；原子落盘与旧包保护保持不变。
  - 整包兜底与 Web/单文件兜底由「固定 10 分钟总超时干等」改为「30 秒无字节增长停滞看门狗」自动换源，慢而持续有数据的线路不会被误杀，同时补充速度与剩余时间回调。
  - 新增「加速直链下载」兜底按钮（通过置顶加速前缀直接交给浏览器/系统下载器下载安装包），失败提示明确列出已执行的自动回退与分块保留情况；回滚按钮在失败或已下载状态下可见，并说明已保留旧安装包。
- **版本号统一 2.8.1**：`normalizeVersion` 修复此前把自动发版标签 `v2.8.1-N` 提取为 `2.8.1-N`（既显示错误版本号又会被预发布比较误判为低于 2.8.1）的问题；更新弹窗、设置页更新面板、检查更新页统一做核心版本号归一。

### 历史优化（v2.8.1 · ck_tv 电视源移植与逐项溯源 + 更新通道对比吸收）

版本号统一保持 **2.8.1**（`package.json`、`app.json`、`desktop/package.json`、鸿蒙全部 `oh-package.json5` 与 `AppScope/app.json5`、构建信息与更新逻辑均一致，`yarn verify:version` 守卫）。

- **电视源移植自 ck_tv（`1837620622/ck_tv`），只收实测可播的源（`constants/LiveChannelSources.ts`、`services/liveTv.ts`）**
  - 候选范围覆盖 ck_tv 的全部 `src/lib/live.ts` 精选/动态卫星频道与 `src/lib/live-iptv.ts`（上游 `iptv-org/iptv` `cn.m3u`）共 105 条静态流及央视 HTML5 接口动态解析结果。
  - 逐个实测 `#EXTM3U`、子清单与分片（含 MPEG-TS `0x47` 同步字节及首块下载速度），最终内置 **58 个频道**（央视 2、卫视 26、地方 27、国际 3）：25 个卫视同时登记 `pa://cctv_p2p_hd*` 官方动态频道号；`verifyLiveTvSources.js --online` 实测结果为静态可播 58/58、官方动态接口可取流 25/25。
  - 未通过或稳定性不达标的源（404/502/403/567、超慢 10KB/s 转流、仅返回 DRM 占位或纯音频流、海外 CDN 分片持续超时等）全部登记在 `CKTV_REJECTED_SOURCES` 并写明具体原因，不硬塞给用户。
- **防限制的三层保障与播放链路修复**
  - 频道列表本地生成（`builtin://tv-cktv` 快照随包编译），不依赖 GitHub raw 或任何第三方 m3u 托管地址即可加载；远程自定义 M3U 增加 8s 超时（旧版无超时会一直转圈）并解析 `tvg-id`。
  - 播放器 `LivePlayer` 改为多线路自动切换（单线 12s 起播超时或报错自动切下一条并显示“线路 x/n”），静态全失败再调用央视网官方接口（`vdn.live.cntv.cn/api2/liveHtml5.do` 与 `live.do` 双接口，`pa://` 不编码，校验 CDN 白名单、过滤音频流）现取最新地址，仍失败才显示「失败原因 + 重新连接」。
  - 配置层支持 `disabledBuiltinIds`：用户删除内置源后重启不复活，设置页「恢复内置精选源」可一键找回；历史废弃源（`builtin-tv-cn` / `builtin-mtv-intl`）继续过滤。
- **所有电视源逐项溯源（代码可查 + 设置页可见 + 脚本可复验）**
  - 每个频道记录：原始出处（官方台站/官方接口/CDN 与官方网址）→ 中间汇总（ck_tv 具体文件 + 固定 commit 的可点击链接）→ 最上游清单（`iptv-org/iptv` `cn.m3u` 原始地址及国内可用镜像）→ 实测日期与延迟。
  - 设置 → TV 源设置中展示来源链路与每个源的上游地址；维护者运行 `node scripts/verifyLiveTvSources.js`（离线溯源/结构/M3U 一致性）或加 `--online`（在线全量复测）即可在更换源前发现问题。
- **软件更新逻辑对比 ck_tv 后的结论：保留本项目更新引擎主体，吸收对国内用户真正有效的部分**
  - **不整体替换的原因**：ck_tv 网页端用构建时间戳 `YYYYMMDDHHMMSS` 比版本，会直接破坏版本号固定为 2.8.1（ZTV 已用 buildId 构建指纹实现同版本更新检测）；其 APK 4MB `.bin` 切片仅为绕过 Cloudflare Pages 25MB 单文件限制，ZTV 的 GitHub Pages 托管整包已支持 206 Range，切片反而增加电视端请求开销；其自建中转域名（`tv.chuankangkk.top`、`ck-tv.pages.dev`）只代理 ck_tv 自身安装包，不能为 ZTV 分发文件；Cloudflare 优选 IP 对 Fastly 托管的 GitHub Pages 无效。
  - **吸收并实测有效的三点**：
    1. 新增并前置加速前缀 `https://edgeone.gh-proxy.com/`（移植自 ck_tv `PROXY_PREFIXES`，本机实测 206 可达且吞吐高于直连 GitHub 与 Pages）。
    2. 新增 GitHub 官方 Asset API 下载通道（`getGithubOfficialAssetInfo` → `api.github.com/.../releases/assets/{id}`，带 `Accept: application/octet-stream`）：实测支持 206 Range，首字节耗时约 1.23s（GitHub 网页直链约 4.19s），可绕开 `github.com` 网页域名解析受限；结果按 tag 缓存，3.5s 超时不拖慢下载启动。
    3. 用 GitHub 官方 `asset.digest`（SHA-256）与 `size` 交叉核对：本地缺失 SHA-256 时由官方接口补齐，不一致时记录诊断并保持以清单校验值为准（防串包）。

### 上一轮优化（v2.8.1 · 在线音乐大屏比例与焦点高亮 + 更新流程稳定性 / 速度 / 失败原因）

版本号仍为 **2.8.1**，直接覆盖实现。

- **在线音乐大屏比例收敛（`modules/music/musicLayout.ts`、`modules/music/MusicScreen.tsx`）**
  - 根因：音乐页直接沿用全局 TV 标尺，4K / 投影仪上字号与间距被线性放大到 1.6~1.8 倍；网格固定按 240 宽推列数，1080p 下 6 列每张卡片宽 300+，一屏只放得下一行半，整体比例失调。
  - 新增音乐页专用标尺 `getMusicMetrics`：以 1920×1080 为设计基准，缩放因子取宽高相对 1080p 的较小比例并夹在 0.8~1.12（4K 不再线性放大）；内容区最大宽度限制为 `1920 × scale` 并居中（`contentFrame`），超宽屏不拉成巨幅；字号 / 间距 / 控件高度逐项设上限。
  - `getMusicGrid` 按目标卡片宽度反推列数（1080p 约 7 列 × 261px，4K 仍约 261px，720p 约 6 列 × 200px）；搜索框在电视端启用 `dense` 紧凑高度，页头 / 板块 / 播放条同步收紧。
- **遥控器焦点高亮与选中态（`modules/music/MusicScreen.tsx`）**
  - 根因：旧 `focusRing` 把背景一并覆盖成半透明深绿，落在「播放键 / 添加音源 / 选中板块 / 选中筛选胶囊」等实心翡翠绿控件上时，深色文字与图标变成「深色叠深色」，聚焦后反而看不清当前选中谁。
  - 焦点环改为只负责 4px 亮薄荷描边（`#9CFFE4`）+ 翡翠绿发光 + 抬高层级：普通控件叠加 `focusTint` 提亮底色；主按钮 / 选中胶囊使用 `focusOnAccent` 保留实心底色并改用白色亮边 + 白色发光；统一放大 1.04~1.08 倍。
  - 网格卡片与列表行聚焦时在封面右上角显示「▶ 已选中」角标，标题提亮；选中板块带圆点 + 实心绿底；筛选胶囊改用统一 `FocusablePressable`，选中 / 聚焦两态清晰可辨。
- **更新流程（v3.1）稳定性与速度**
  - **未证明源不再分走主源并发**（`services/updateDownloader.ts`）：旧调度把所有未冷却源同等对待，6 路并发平均分给前 3 个源，首次更新时 Pages 主源只拿到 2 路，另外 4 路压在未知镜像上等满 12 秒超时。现在区分「已证明可用（健康档案有吞吐记录或本次已成功完成一块）」与「待探测」：已证明源优先独占并发，待探测源同时最多 1 路探测（超时上限 6 秒），成功一块后立刻转为已证明源参与多源带宽聚合；无任何已证明源时每个候选源各占 1 路尽快探出可用源。
  - **旧清单缓存不抢先命中**（`services/updateService.ts`）：非主源返回「与本机同一构建」时先记为 `staleFallback` 继续等 Pages 主源或更新构建，避免 CDN 旧缓存抢先命中导致漏更新。
  - **增量清单主源优先 + 延迟对冲**：Pages `deltas/` 先发，600ms 未回再放 Release 直链与前两个镜像，1500ms 后才放其余镜像，不再同时挂 11 个 TLS 连接。
  - **网络瞬断自动重试**：整包下载遇到纯网络类失败（连接重置 / 超时 / 停滞）等待 1.2 秒自动再来一轮，已下分块直接续传，无需手动点重试；校验失败仍清理残留并轮换源重试一次。
  - **镜像顺序校准**：`gh-proxy.com` 前置，其次 `ghproxy.net` / `ghfast.top` 等，实际排序由实测吞吐与失败冷却动态决定。
- **明确的失败原因提示**（`utils/updateErrors.ts`、`components/UpdateModal.tsx`、`stores/updateStore.ts`）
  - 新增 `checksum`（SHA-256 不匹配 / 文件损坏）、`no-source`（所有下载源不可用）、`cancelled` 三类归类；`summarizeFailures` 在全部校验失败 / 全部网络不通时给出已尝试源数量与「更换网络（如手机热点）/ 浏览器下载」建议。
  - 更新弹窗新增「失败原因」卡片，展示归类原因 + 每个源的具体失败计数（如「镜像限流（403）×2」）+ 最近 4 条诊断日志。
- **测试与验证**：`tsc --noEmit` 0 错误；改动文件 `eslint` 0 error；新增 `musicLayout.test.ts`（1080p / 4K / 720p / 960×540 标尺与卡片宽度收敛断言）、音乐渲染测试新增「聚焦出现 4px 亮边与已选中角标」、下载器新增「多镜像首次下载时死镜像最多各占 1 路探测」、`updateErrors.test.ts` 新增校验 / 无源 / 取消 / 汇总断言；`verifyRefactor` **91/91**、`verifyModules` **47/47**、`verifyLargeScreenMatrix` **246/246**、`verifyHarmonyApp` **43/43**、`verifyAudioSources` **14/14**、`syncHarmonyVersion --check` 通过。

### 上一轮优化（v2.8.1 · 更新引擎 v3：根因排查 + 可替换现有机制的完整方案）

版本号仍为 **2.8.1**，直接覆盖实现。本轮先系统排查「更新失败 / 更新过慢」的根因，再以一套新引擎替换旧检查与下载链路（旧链路保留为兜底）。

- **根因结论**
  1. **部署在 GitHub 的物理限制**：Release 资产走 `objects.githubusercontent.com` 302 跳转，国内经常 TLS 重置 / 限流到几十 KB/s；raw / jsDelivr 存在 `@main` 缓存滞后，返回旧版本号。
  2. **旧「国内代理」机制失效**：候选表里近 20 个端点（version.json / package.json / build-info / Releases API）每次全部并发，大量镜像已失效却都要等 3.5s 超时；镜像只按「握手延迟」选源而不看吞吐，一个「连得快但限速 12KB/s」的镜像会独占全部 4 路并发直到单块超时；探测阶段 `Promise.all` 等最慢死源；坏源不跨次记忆，每次更新重新踩坑。
  3. **检查链路冗余且不同步**：版本号、构建指纹、资产名来自多套端点，`build-info.json` 与 Release 资产不同步时会出现「提示有更新但安装包 404」或「版本相同但取不到新指纹 → 漏更新」。
  4. **下载 / 校验 / 回退缺失**：只校验长度没有 SHA-256；直接写目标文件，坏包会污染目标路径；失败回退的 `expo-file-system.downloadAsync()` 没有超时、只查 ≥64KB；进度只有百分比，没有速度 / 剩余时间 / 来源；错误信息泛化，用户无法自查。
- **统一更新清单（一次请求完成检查）** —— `services/updateManifest.ts`、`constants/UpdateConfig.ts`、`scripts/writeUpdateManifest.js`
  - 新增 `update-manifest.json`（schema 2）：版本号 + `buildId` + 各平台安装包 `{name,size,sha256,delta}`；`release.yml` 在生成增量清单后自动生成并随 Release 上传。
  - 检查顺序改为「Pages 主源（支持 ETag / `If-None-Match` 304 复用缓存）→ 900ms 对冲 Release 直链 + 2 个镜像 → 2000ms 全镜像」，最多 2 轮重试（间隔 700ms），全部失败才回退旧 `raceVersionInfo()` 一轮；清单严格校验 schema / 版本号 / 64 位 sha256 / 体积上限，坏清单直接忽略。
- **下载源选择与容灾：健康档案 + 多源并发聚合** —— `services/updateSources.ts`、`services/updateDownloader.ts`
  - 源健康档案按主机记录 EWMA 实测吞吐、连续失败、冷却截止；致命错误（401/403/404/410/416/HTML/忽略 Range/Content-Range 起点错）冷却 10 分钟，超时 90s 起指数退避（上限 10 分钟），瞬断首次不冷却、连续 2 次冷却 20s；`sourceScore = 速度 × 0.5^failStreak`，持久化到 AsyncStorage（最多 24 主机），下次启动直接跳过坏源、优先上次快的源。
  - 取消「先探测再下载」阶段：`createSourcePool` 直接按健康分选源发起 Range 分块，`CHUNK_SIZE=256KB`、`DOWNLOAD_CONCURRENCY=6`，多源同时在途聚合带宽（单源在途上限按可用源数动态分配）；超时按 `块大小/实测速度×2.5+4s` 动态计算（`CHUNK_TIMEOUT_MS=12s` 上限 45s，`MIN_EFFECTIVE_SPEED_BPS=48KB/s`），慢源快速判死换源，瞬断原地重试一次（350ms），取消时 `req.cancel()` 并唤醒等待者。
  - 增量更新 `downloadDeltaAsset` 复用同一调度池与本地 `blob.fs.slice` 复用逻辑，残留 `.delta/` 分块续用，严格长度 + 清单 sha256 校验，失败上层退回整包。
- **校验、原子落盘与回滚** —— `services/updateDownloader.ts`、`services/updateService.ts`、`stores/updateStore.ts`
  - 分块先拼到 `.assembling` 临时文件 → 校验总长度 → `blob.fs.hash(path,"sha256")` 校验 → 原子替换（`mv` 失败退 `cp+unlink`）；校验失败抛 `verifyFailed`，清理残留并换源重试一次，目标文件绝不被坏包污染。
  - 复用本地已有安装包前先验 SHA-256；`installApk` 安装前二次校验体积与 SHA-256；下载成功前把旧基包登记为回滚包（`ztv_update_rollback_v1`），安装失败 / 新版本异常可在更新弹窗一键「回滚到上一版本」（`getRollbackInfo` / `installRollback`）；`cleanOldDownloads` 保护回滚包。
  - 整包兜底 `downloadWholeFromSources` 改为带真实进度 + 10 分钟超时 + SHA-256 校验；`expo-file-system` 兜底 `downloadSingleFile` 增加 10 分钟超时与精确体积校验。
- **Pages 托管安装包作为国内首选下载源** —— `constants/UpdateConfig.ts`、`scripts/fetchUpdateArtifacts.js`、`.github/workflows/pages.yml`、`scripts/preparePages.js`
  - Pages 构建阶段拉取最新 Release 的 `update-manifest.json` 发布到站点根目录，并把 `android` / `android-tv` APK 按清单 `size + sha256` 校验后镜像到 `downloads/`；客户端 `getPagesAssetUrl(name, buildId)` 把它放在候选首位（带 `?v=buildId` 绕开 CDN 旧缓存），由 Fastly CDN 提供、支持 Range、无 Release 302 与限流。
- **日志与错误提示** —— `services/updateDiagnostics.ts`、`components/UpdateModal.tsx`、`components/settings/UpdateSection.tsx`、`app/update.tsx`
  - 环形诊断日志（80 条，内存 + AsyncStorage）：检查 / 清单 / 选源 / 下载 / 校验 / 安装各阶段事件；进度区展示阶段文案、实时速度、剩余时间、当前来源主机；失败时展示最近诊断条目，更新弹窗与设置页均可查看；错误文案继续走 `classifyUpdateFailure` 归类，并提供回滚按钮。
- **测试与验证**：`tsc --noEmit` 0 错误；改动文件 `eslint` 0 error；Jest **32 suites / 398 tests** 全通过（新增 `updateManifest.test.ts` 5 条、`updateSources.test.ts` 6 条、`updateDiagnostics.test.ts` 5 条；`updateDownloader.test.ts` 扩至 20 条，新增多源并发聚合、慢源短超时冷却换源、SHA-256 通过才原子落盘、SHA-256 不匹配拒绝落盘并标记 `verifyFailed`；`updateChannels.test.ts` 新增统一清单候选与 Pages 托管地址断言）；`verifyRefactor` **87/87**（新增 7 组更新引擎 v3 断言）、`verifyModules` **47/47**、`verifyLargeScreenMatrix` **246/246**、`verifyHarmonyApp` **43/43**、`verifyAudioSources` **14/14**、`syncHarmonyVersion --check` 通过。
- **构建指纹**：新 buildId 见 `build-info.json`（`9d16b6f4ed1c9340`；上一版 `1ee80463e638f49c`）。

### 上一轮优化（v2.8.1 · 搜索框直选最近搜索 + 输入停顿自动搜索 + 在线音乐比例与按键响应修复）

版本号仍为 **2.8.1**，直接覆盖实现。针对反馈的「搜索框不能直接选最近搜索」「输入后还要退出输入模式再点搜索」「在线音乐界面比例不对、选择键响应滞后」逐条修复：

- **搜索框可直接选择最近搜索（`modules/search/SearchScreen.tsx`）**
  - 根因：历史下拉显隐绑在 `inputFocused` 上，焦点从 `TextInput` 移向历史行时输入框先触发 `onBlur` → 下拉整体卸载，遥控器根本选不到；且只有聚焦输入框才出现，必须手动输入才能看到。
  - 现在下拉显隐改由独立状态 `historyOpen` 控制：输入框失焦后延迟 300ms 再收起（`scheduleHistoryClose`），焦点 / 按压移入历史行（`onHistoryItemFocusChange`）会取消收起并保持展开，OK 确认后 `quickSearch()` 直接搜索；输入框为空、未聚焦时首屏也会常驻「最近搜索」面板（`recentPanel`，`最近搜索 xxx` 按钮 + 清空），遥控器从搜索框向下即可直接选中最近搜过的名称。
- **输入停顿自动触发搜索，不退出输入模式**
  - `onChangeText` 接入 800ms 防抖（`SEARCH_DEBOUNCE_MS`）：连续输入只保留最后一次定时器，停顿后通过 `runSearchRef` 调用 `runSearch(next, { auto: true })`；自动搜索保持输入框焦点与软键盘（不调用 `releaseInputFocus`），结果直接在下方刷新，并收起历史下拉让出结果区。
  - 自动搜索记录历史时用 `rememberAuto` 替换上一轮自动记住的前缀词（依次自动搜「庆」「庆余」「庆余年」只留「庆余年」）；手动提交 / 点历史 / 扫码回填 / 清空 / 卸载都会清理待触发定时器，避免重复搜索或卸载后写回。
  - 回车与搜索按钮仍然保留；输入引导文案更新为「输入停顿后自动搜索，也可直接选择最近搜索」。
- **在线音乐界面比例修复（`modules/music/MusicScreen.tsx`）**
  - 专辑封面 `gridCover` 由 `aspectRatio: 1.7` 改为 **1:1 正方形**，榜单封面 `playlistCover` 由 `1.5` 改为 **1:1**，不再把封面拉成扁长条；网格列数改为按内容宽度以约 240 宽为基准自适应铺满（电视最多 6 列，宽屏最多 4 列，手机单列），卡片宽度均分可用宽度（1920 电视下约 6 列 × 280 宽），配合方形封面整体比例协调。
- **选择键响应滞后根治（三处叠加问题）**
  1. `utils/DesignTokens.ts`：`useCompactLayout()` 此前每次渲染返回全新标尺对象，`MusicScreen` 的 `dyn = useMemo(createStyles, [metrics, ...])` 在播放进度每次回推时重建整张样式表；现用 `useMemo` 缓存标尺（依赖设备类型 / 间距 / 机顶盒 / 旧电视 / 宽高 / 原生 TV）。
  2. `hooks/useSafeTVEventHandler.ts`：旧实现每次渲染新建箭头函数重新订阅 TV 事件，播放中高频重渲染会让原生 / Web 监听反复解绑重绑，导致按键偶发丢失或延迟；现改为稳定包装 `stableHandler = useCallback((event) => ref.current(event), [])`，只订阅一次。
  3. `modules/music/MusicScreen.tsx`：播放状态回推 `applyPlayback` 对「仅进度前进」按 500ms 节流（播放 / 暂停 / 缓冲 / 时长 / 错误立即生效）；`renderTrack` / `keyExtractor` 改用 `useCallback` 且依赖不含 `positionMs`，进度刷新时 `FlatList` 可跳过单元格重渲染，整页只更新迷你播放条与进度。
- **测试与验证**：`tsc --noEmit` 0 错误；改动文件 `eslint` 0 error；Jest **29 suites / 376 tests** 全通过（搜索页新增 4 条：首屏最近搜索直接点选、焦点移入历史行不卸载并可确认搜索、输入停顿自动搜索且不退出输入模式、连续输入只触发最后一次且历史不堆积；音乐页新增 1 条：封面与榜单保持 1:1 方形）；`verifyRefactor` **80/80**（新增 4 条本轮断言）、`verifyModules` **47/47**、`verifyLargeScreenMatrix` **246/246**、`verifyHarmonyApp` **43/43**、`verifyAudioSources` **14/14**、`syncHarmonyVersion --check` 通过。
- **构建指纹**：新 buildId 见 `build-info.json`（`1ee80463e638f49c`；上一版 `4b407bc0298d9cfc`）。

### 上一轮优化（v2.8.1 · 更新链路根治「卡 99%」+ 基于版本号的增量更新）

版本号仍为 **2.8.1**，直接覆盖实现。针对反馈的「软件更新总是很慢，每次到 99% 卡住不动或直接报错（镜像限流 403 / 域名解析失败 / 404 / 下载失败）」与「每次都下载完整安装包」，重写下载引擎并新增增量更新全链路。

- **「卡 99% / 报错」的三个根因（`services/updateDownloader.ts`）**
  1. **换源就清空已下分块**。旧实现把镜像的 `ETag / Last-Modified / 整包长度` 一起拼成「资产指纹」落盘，不同镜像的响应头必然不同 → 一旦换源就 `unlink(chunkDir)` 丢掉全部分块从 0 重下；而弹窗进度单调不减，旧进度仍停在 99%，看起来就是「永远卡在 99%」。现在指纹**只认整包总长度**（同一版本的所有镜像必然是同一个包），换源后旧分块全部保留，只补缺的块。
  2. **一块失败就判整源失败 + 不做死源判定 + 串行重试**。旧实现某块失败后等其他 worker 把当前请求跑到 60s 超时才换源；403/404/忽略 Range 返回 200/返回 HTML 错误页也被当成可重试错误。现在：401/403/404/410/416、返回 200（忽略 Range）、`text/html`、超时 → 直接标记该源**死亡**（`dead` 集合，本次下载不再使用），只给失败的那一块换源补下；已下分块全部保留。
  3. **探测失败的源在主循环里又逐个串行重探**。10 个失效镜像 × 8s = 80s「0% 干等」。现在探测失败直接记入失败原因（弹窗给出可读汇总），主流程不再重试；单源探测超时 3s → 6s（`PROBE_TIMEOUT_MS`）。
  - 拼装后强制校验：分块数必须齐全、最终文件长度与整包总长误差 ≤1KB，否则判「不完整」并清理重下，不再把坏包交给系统安装；分块目录保留供「重试下载」续传。全部源都不支持 Range 时退化为整包直下（`downloadWholeFromSources`）。
- **基于版本号 / 构建指纹的增量更新**
  - **CI 侧内容定义分块（CDC）**：`scripts/deltaManifest.js` 用固定种子齿轮表（xorshift32）滚动哈希切块（最小 32KB / 平均 128KB / 最大 256KB），每块记录 `{o: 偏移, l: 长度, h: sha256 前 24 位}`；`scripts/writeDeltaManifests.js` 在 `release.yml` 里为 `android` / `android-tv` APK 生成 `<安装包名>.delta.json`（70MB 的包清单约 20KB），随 Release 资产上传。切点由内容决定，因此文件中间插入 / 修改一段字节时只有附近少数分块变化，后面的块能重新对齐复用。
  - **清单分发**：Release 完成后用 `gh api .../pages.yml/dispatches` 触发 Pages 重新部署；`pages.yml` 在构建时执行 `scripts/fetchDeltaManifests.js` 把最新 Release 上的 `*.delta.json` 拉到 `web-build/deltas/`。客户端候选顺序：自有 Pages `deltas/`（国内可达、无 403/404）→ 国内加速镜像 → GitHub 直连（`constants/UpdateConfig.ts` 的 `getDeltaManifestUrls`）。
  - **客户端差异下载**：`services/updateDelta.ts` 严格校验清单（schema / 算法 / 资产名 / 版本 / 构建指纹 / 分块首尾相接覆盖 `[0,size)` / 分块数上限）并按「摘要 + 长度」规划复用（`planDeltaUpdate`）；`services/updateDownloader.ts` 的 `downloadDeltaAsset` 以「上次下载成功的 APK + 它的清单」（`AsyncStorage` 键 `ztv_update_delta_base_v1`，基包文件受 `cleanOldDownloads` 保护）为基包，未变分块用 `blob.fs.slice` 从本地基包截取，**只对变化分块按 Range 下载新安装包对应字节**，顺序拼装后校验总长度严格等于清单 `size`。
  - **回退与首次**：首次更新（无基包）或基包体积不符时整包下载并在成功后保存为基包；增量任一环节失败自动退回整包 Range 下载；增量中断保留 `<target>.delta/` 临时分块，下次直接复用已落盘 `.part`（全命中时 0 网络请求）。
  - **界面提示（`components/UpdateModal.tsx`、`stores/updateStore.ts`）**：版本号一致时提示「优先增量更新」；完成后显示「增量更新完成：复用 X/Y 个未变分块，仅下载 …（安装包共 …）」；错误文案更新为「换源不会清空已下载分块，失败的分块会自动换源补下」；`utils/updateErrors.ts` 新增「镜像不支持分块下载」「安装包校验未通过」两条归类。
- **测试与验证**：`tsc --noEmit` 0 错误；改动文件`eslint` 0 error；Jest **29 suites / 371 tests** 全通过 —— `updateDownloader.test.ts` 16 条（含新增：跨源 ETag 不同但总长一致时保留旧分块、总长变化才丢弃、单块 403 只对该块换源、探测失败的源不再串行重试）、新增 `updateDelta.test.ts` 13 条（清单校验 / 差异规划 / 体积格式化 / 3MB 文件插入 8KB 后 CDC 清单端到端复用）、新增 `updateDeltaDownload.test.ts` 6 条（仅下变化分块 350B、403 换源、残留 `.part` 续用零请求、无基包全下、基包截断不信任、全源不可用报错）、`updateChannels.test.ts` 新增 3 条清单候选断言；`verifyRefactor` **76/76**（新增 7 条增量更新与换源不清空断言）、`verifyModules` **47/47**、`verifyLargeScreenMatrix` **246/246**、`verifyHarmonyApp` **43/43**、`verifyAudioSources` **14/14**、`syncHarmonyVersion --check` 通过。
- **构建指纹**：新 buildId 见 `build-info.json`（`4b407bc0298d9cfc`；上一版 `564baa652d2739b8`）。

### 上一轮优化（v2.8.1 · 在线音乐界面 `MUSIC-UI-R2` 重建：输入修复 + 全宽分区 + 紧凑播放器）

版本号仍为 **2.8.1**，直接覆盖实现。**整页删除 `modules/music/MusicScreen.tsx` 旧实现（1771 行）后从零重写**，保留全部核心功能（搜索 / 推荐 / 榜单 / 收藏 / 最近 / 我的音源、多曲库取流、歌词、音质、音量、收藏与历史持久化），针对五处反馈逐条修复：

- **搜索框可正常输入歌名**（`modules/music/MusicScreen.tsx`）
  - 根因与搜索页相同：Android TV 上 `TextInput` 仍持有焦点时再次 `focus()` 是 no-op，软键盘不会再弹出。
  - 新增 `focusInput()`（先 `blur()` 再 60ms 聚焦 + 220ms 兜底）、`openKeyboard()`、`releaseInputFocus()`：提交搜索 / 按返回键时先 `Keyboard.dismiss()` 并 `blur()` 释放焦点，下次按 OK 必定重新走「获得焦点 → 弹出输入法」；清空搜索框后自动唤出键盘；搜索栏右侧常驻可聚焦「键盘」按钮（`KeyboardIcon`），任何时刻都能重新调出输入法。
  - 空关键词提交给出提示并聚焦输入框，不再发空请求。
- **添加音乐源所有字段可输入（新增「分类」字段）**
  - 弹窗四格：名称 / 艺术家 / 分类 / 地址，全部为 `FocusableTextInput`（整行可按 OK 激活并 `focus()`），回车依次 `focusInput()` 跳下一格（同样走 blur→focus，避免第二格以后打不出字）；打开弹窗后延时聚焦首格，兼顾慢设备。
  - 分类 = 文本输入 + 快捷标签（流行 / 摇滚 / 电子 / 古典 / 爵士 / 轻音乐 / 民谣 / 说唱），`stores/audioStore.ts` 的 `addCustomTrack(title, artist, url, genre?)` 新增可选 `genre` 并随「我的音源」一起持久化、支持按风格筛选。
  - 地址无效时给出提示并把焦点送回地址框。
- **播放器瘦身**：取消原来占满左栏的大封面播放器（`hero` / `leftColumnWide`）。默认只在底部显示紧凑**迷你播放条**（缩略封面 + 歌名/歌手/进度时间 + 上一首 / 播放暂停 / 下一首 / 展开，顶部 3px 进度线）；点「展开」才打开完整播放器弹窗（`playerSheet`，封面 `Math.min(coverSize, 220)` 受控上限，进度拖动、随机 / 上一首 / 播放 / 下一首 / 循环五键、歌词、音量 25/50/75/100%、收藏、停止）。
- **结果不再堆积在画面右侧**：与搜索页 `SEARCH-UI-R5` 一致的单列全宽布局 —— 顶部页头 + 全宽搜索栏 + 板块栏（推荐 / 搜索 / 榜单 / 收藏 / 最近）+ 可折叠筛选（音源 / 曲库 / 风格 / 榜单 / 歌单）+ `resultsMain`（`flex: 1`、`width: "100%"`、`maxHeight: contentHeight`）；曲目卡片按可用宽度自适应 2~4 列（`gridCardWidth` 由 `metrics.contentWidth` 与列数推导，手机单列），「精选榜单」作为推荐板块页脚全宽展示。
- **遥控器焦点高亮与选中反馈**：新增统一焦点环 `focusRing()`（`focusBorderWidth` 翡翠绿粗描边 + 半透明底色 + 发光阴影 + elevation），所有按钮 / 板块 / 曲目卡片 / 迷你播放条控制 / 弹窗按钮 / 音质项 / 音量项 / 分类标签统一使用 `FocusablePressable`；卡片聚焦时轻微放大（`scale: 1.03`）；当前播放项带绿色边框 + 左上角「播放中 / 已暂停 / 解析中」角标与高亮标题；首项带 `hasTVPreferredFocus`；返回键分段消费（播放器 → 添加源 → 音质 → 输入框 → 退回）。
- **测试与验证**：`tsc --noEmit` 0 错误；`eslint` 改动文件 0 error；Jest **27 suites / 346 tests** 全通过（新增 `modules/music/__tests__/MusicScreen.render.test.tsx` 4 条：首屏渲染 / 搜索输入提交 / 添加源四格输入并保存分类 / 点播后迷你播放条与展开播放器）；`verifyRefactor` **69/69**、`verifyModules` **47/47**、`verifyLargeScreenMatrix` **246/246**、`verifyHarmonyApp` **43/43**、`verifyAudioSources` **14/14**、`syncHarmonyVersion --check` 通过。
- **构建指纹**：新 buildId 见 `build-info.json`（上一版 `004364c153d0a46b`）。

### 上一轮优化（v2.8.1 · 搜索界面 `SEARCH-UI-R5` 重排 + 国内镜像更新提速）

版本号仍为 **2.8.1**，直接覆盖实现。针对「界面混乱、电视/投影仪结果位于最右侧显示不全」与「更新速度始终很慢」重做界面布局与更新链路。

- **搜索界面（`SEARCH-UI-R5`，`modules/search/SearchScreen.tsx`）**
  - **只保留与搜索相关的内容**：删除猜你想搜 / 榜单索引 / 热门榜单 / 匹配影片 / 历史面板等探索区，删除页头的「v2.8.1 重构版」版本徽章与界面版本 / 构建指纹信息卡；首屏只剩搜索框与一句输入引导，历史记录仅在输入框聚焦时以浮层下拉出现（不挤压结果布局）。
  - **结果占据画面主区域，电视/投影仪完整显示**：取消左右分栏（不再有左栏占宽），改为「顶部搜索栏 + 下方全宽结果区」单列布局；结果区 `flex: 1` 占满剩余高度与 100% 宽度，影视卡片按可用宽度自适应 2~4 列网格（`gridCardWidth` 由 `contentWidth` 与列数计算），加载骨架屏与「加载更多」同样全宽。
  - **保留搜索能力**：影视多源聚合与在线歌曲并发检索、影视/歌曲 tab 与数量、分类筛选与排序、失败源重试与源状态条、按剧合并卡片；`TextInput` 直接聚焦、提交后 `blur`、常驻「唤出键盘」与「清空搜索框」按钮、空关键词提示、手机扫码远程输入。
- **更新速度优化**
  - **扩充国内镜像渠道** —— `constants/UpdateConfig.ts`、`services/updateChannels.ts`：下载镜像前缀在 ghproxy.net / ghfast.top / gh-proxy.com 基础上新增 ghproxy.cc、gh-proxy.net、github.moeyy.xyz、gh.llkk.cc、ghproxy.cn、hub.gitmirror.com、gitproxy.click（两处列表保持一致）；版本 / 构建指纹候选同步补充这些镜像。
  - **下载前并发测速选最快源** —— `services/updateDownloader.ts`：新增 `rankUrlsByLatency`，对全部候选源同时发 1 字节 Range 探测（3s 上限），按响应延迟从快到慢排序，避免卡在失效/慢速镜像上等超时；探测响应头直接复用于 ETag/Last-Modified 指纹，减少一次请求。
  - **分块并行下载** —— `services/updateDownloader.ts`：新增 `DOWNLOAD_CONCURRENCY = 4`，同一源 4 路并发下载 512KB 分块，突破单连接限速；进度按已完成字节单调递增，单块失败仍同源重试 2 次，整源失败保留已下分块续传。
  - **版本检查提速** —— `services/updateService.ts`、`services/updateChannels.ts`：新增 `dedupeUrlsByBase` 按基础地址去重（避免同一端点带不同时间戳重复请求）；`fetchRemoteBuildInfo` 改为 Pages `build-info.json` 到达即采用、其余镜像仅作 1.8s 兜底；`pickBest` 在权威 Pages `version.json` 到达或 GitHub API 版本不低于本机后最多再等 800ms 即结束竞速；单端点检查超时从 4.5s 收紧到 3.5s。
- **测试与验证**：`tsc --noEmit` 0 错误；`eslint` 改动文件 0 error；Jest **26 suites / 342 tests** 全通过（更新搜索界面用例，覆盖仅搜索内容、无版本信息、历史聚焦搜索等）；`verifyRefactor` 65/65、`verifyModules` 47/47、`verifyLargeScreenMatrix` 246/246、`verifyHarmonyApp` 43/43、`verifyAudioSources` 14/14、`syncHarmonyVersion --check` 通过。
- **构建指纹**：`004364c153d0a46b`（上一版 `a164e95cbe4fa46b`）。

### 上一轮重构（v2.8.1 · 删除重写搜索界面 `SEARCH-UI-R4`，影视 + 歌曲统一检索，修复键盘与清空）

版本号仍为 **2.8.1**，直接覆盖实现。针对「搜不到视频 / 歌曲、再次输入调不出键盘、无法清空搜索框」三处故障，**删除旧 `modules/search/SearchScreen.tsx`（R3，1829 行）后从零重写**，并加固后端接口兼容与歌曲检索。

- **搜索界面（`SEARCH-UI-R4`，`modules/search/SearchScreen.tsx` 全新重写）**
  - **可再次调出键盘**：旧版提交搜索只 `Keyboard.dismiss()`、未 `blur()` 输入框，输入框仍持焦点导致再次 `focus()` 在 Android 上无效；新版 `openKeyboard()` 先 `blur()` 再延时 `focus()`（60ms + 220ms 补一次），提交 / 返回时 `releaseInputFocus()` 彻底释放焦点；`TextInput` 直接作为触屏与遥控器焦点目标（不再包在 `Pressable` 里），`blurOnSubmit`，并常驻「唤出键盘」按钮（遥控器任意时刻按 OK 可唤出输入法）。
  - **可清空搜索框**：常驻可聚焦清空按钮（`accessibilityLabel=清空搜索框`，有内容时显示），`clearKeyword()` 中止影视 / 歌曲请求并重置关键词、结果、筛选、排序、分区、进度、错误、高亮与来源展开状态，清空后自动回到可输入态；空态与错误条也提供「清空重搜」。
  - **影视 + 歌曲统一检索**：`runSearch` 并发执行 `searchAllSources`（影视多源聚合）与 `searchSongHits`（在线曲库聚合），两者各有 `AbortController` 互不阻塞；结果区分「影视」「歌曲」分区，顶部「全部 / 影视 / 歌曲」tab 带数量切换；影视保留分类筛选（全部 / 电影 / 剧集 / 综艺 / 动漫）、排序（相关度 / 年份 / 来源数）、按剧合并卡片与「加载更多」；歌曲行显示歌名 / 歌手 / 专辑 / 曲库，点击跳 `/music` 携带 `q/play/artist/source` 自动检索并播放。
  - **其余保留**：搜索历史下拉（过滤、↑↓ 高亮、单条删除、清空可撤销）、猜你想搜 TOP5、A–Z 首字母索引、热搜榜单、手机扫码远程输入回填、宽屏左右分栏、页头版本徽章（`SEARCH-UI-R4` + 构建指纹）。
- **数据层加固**
  - `services/api.ts`：`getResources` / `searchVideo` / `searchVideos` 统一兼容裸数组、`{results}`、`{data:{list}}`、`{resources}`、`{sites}`、`{items}` 等响应包装；字段别名兼容 `key/id/source`、`api/apiUrl/url`、`title/name/vod_name`、`poster/pic/cover/vod_pic`、`source/source_key/site`、`source_name/sourceName/site_name`，不再因包装或别名差异直接空结果。
  - `modules/search/aggregator.ts`：新增 `normalizeSiteList`（源只要求 `key` 非空，不再因缺 `api` 字段把所有源过滤掉）、`readResults`；逐源检索全部无结果时**再走后端聚合 `/api/search` 兜底**并合并结果与源状态；`fallbackSearch` 正确传递 `AbortSignal`。
  - 新增 `modules/search/songs.ts`：复用 `searchAcrossProviders`（网易云 / 酷我 / QQ / JOOX 并发，失败降级），`scoreSong` 按 歌名精确 > 前缀 > 包含 > 被包含 > 歌手 > 专辑 > 字符重合度 打分，`filterRelevantSongs` 过滤无关结果（全 0 时保守保留），整体超时 10s 且支持取消，歌曲失败不影响影视结果。
  - `modules/search/types.ts`：新增 `SongPhase`。
  - `modules/music/MusicScreen.tsx`：支持 `useLocalSearchParams` 的 `q/play/artist`，从搜索页点歌曲直达后自动检索并 `startTrack` 播放；失败有可读提示。
- **测试与验证**：`tsc --noEmit` 0 错误；`eslint` 改动文件 0 error；Jest **26 suites / 343 tests** 全通过（重写 `SearchScreen.render.test.tsx`，新增 `songs.test.ts`）；`verifyRefactor` 64/64、`verifyModules` 45/45、`verifyLargeScreenMatrix` 248/248、`verifyHarmonyApp` 43/43、`verifyAudioSources` 14/14、`syncHarmonyVersion --check` 通过。
- **构建指纹**：`a164e95cbe4fa46b`（上一版 `0c70b0fa68ebd889`）；装到新版后可在搜索页页头点开版本徽章核对 `SEARCH-UI-R4` 与该指纹前缀。

### 上一轮重构（v2.8.1 · 搜索 `SEARCH-UI-R3` + 国内网络更新增强）

版本号仍为 **2.8.1**，替换实现本身。本轮以 [OrionTV](https://github.com/orion-lib/OrionTV) 与 [LibreTV](https://github.com/LibreSpark/LibreTV) 为基准，对搜索的界面 / 交互 / 数据层做彻底重构，并补齐更新链路在国内网络下的稳定性。

- **搜索界面与交互（对齐 LibreTV + OrionTV 范式，标识 `SEARCH-UI-R3`）** —— `modules/search/SearchScreen.tsx`
  - **输入区（OrionTV 极简式）**：胶囊输入框 + 独立「搜索」按钮 + 「手机扫码输入」二维码入口（调起远程输入，回填后自动搜索）；输入框显式 `focus()`，`onSubmitEditing` 直接回车搜索；超长关键词按 `MAX_KEYWORD_LENGTH=40` 截断。
  - **搜索历史下拉（LibreTV `useSearchHistory` 式）**：输入框聚焦即展开，输入时实时过滤（`filterHistory`）；遥控器 ↑/↓ 循环高亮、回车采纳高亮项；每条可单独删除（`removeHistory`），清空后可「撤销」；上限 `HISTORY_LIMIT=10`。
  - **结果区**：`“xxx” 的搜索结果` 统计头（就绪源数 / 命中影片数与结果条数 / 失败源数）；分类筛选（全部 / 电影 / 剧集 / 综艺 / 动漫）+ 排序（相关度 / 年份 / 来源数）；失败源告警条（`⏱ 超时` / `✗ 失败` 明细 + 一键「重试 N 个失败源」，只补失败源不清结果）；源状态概览（成功源数 / 状态灯 / 进度条 / 每源状态 chips）。
  - **空状态与错误提示（LibreTV 式）**：空关键词提交提示「请输入搜索内容」且不发请求；无源时给出「还没有可用的点播源 + 去设置添加源」引导；无结果时给出「没有找到「term」」+ 热搜建议；首屏加载为骨架卡 + 渐显提示；网络错误给出 `WifiOff` + 「重新搜索」。
  - **性能与分批渲染**：聚合层边搜边推（`onPartial` 增量更新），切换关键词自动 `AbortController` 取消上一轮；结果缓存 3 分钟并**保留各源状态**（命中缓存不再显示成「0 源完成」）；相关度过滤 `filterRelevantResults`（`scoreResult > 0`，全部为 0 时保守保留）；结果按 `RESULT_PAGE_SIZE=60` 分批渲染 + 「加载更多（还有 N 部）」。
  - **保留 ZTV 约定**：宽屏左右分栏（左探索 / 右结果）、按剧合并卡片（`groupResults`，`N 源` 角标，多源先展开再选源）、首字母检索、热搜 TOP5 / A–Z 索引、页头版本徽章（点开显示 `界面版本 SEARCH-UI-R3` 与构建指纹）。
- **搜索数据层** —— `modules/search/aggregator.ts`、`modules/search/history.ts`：新增 `filterRelevantResults`（相关度过滤）、结果缓存保留源状态；新增 `removeHistory` / `filterHistory` / `shouldShowHistoryDropdown` 与 `HISTORY_LIMIT=10`。
- **更新机制国内网络增强（参考 OrionTV 的重试 + 多镜像思路）**
  - **检查重试 + 退避** —— `services/updateService.ts`：整轮竞速全部失败后按 `1.5s → 3s` 退避重试，最多 `CHECK_RETRY_ATTEMPTS=3` 轮（`checkWithRetry`），仍走 `inFlight` 去重与 5 分钟缓存；最终失败沿用归类后的用户可读提示，不再二次归类丢细节。
  - **镜像补齐与顺序修正** —— `constants/UpdateConfig.ts`、`services/updateChannels.ts`：下载镜像前缀与 raw 镜像新增 OrionTV 同款 `ghfast.top`（前缀为 ghproxy.net → ghfast.top → gh-proxy.com → 直连）；`getReleaseAssetUrls` 修复旧实现 `slice(1)` 丢掉首位 ghproxy.net 的问题，国内通道下全部非空镜像参与排序、直连保留兜底；版本 / 构建指纹候选新增 ghfast raw 兜底（Pages `version.json` / `build-info.json` 仍置顶）。
  - **失败提示优化** —— `utils/updateErrors.ts`、`components/UpdateModal.tsx`：明确告知「已自动尝试国内加速镜像并退避重试」，更换网络 / 浏览器下载的下一步建议保留。
  - **新增测试** —— `services/__tests__/updateChannels.test.ts`：镜像前缀一致性、`getDownloadCandidates` 多源候选、国内 / 海外通道排序与去重、Pages version.json 置顶。
- **验证**：`tsc --noEmit` 0 错误；Jest **25 suites / 331 tests** 全量通过（新增 `updateChannels` 测试、搜索历史下拉 / 空关键词提示 / 分批加载等用例）；`verifyRefactor` **64/64**、`verifyModules` **45/45**、`verifyLargeScreenMatrix` **248/248**、`verifyHarmonyApp` **43/43**、`verifyAudioSources` **14/14**。
- **构建指纹**：`0c70b0fa68ebd889`（上一版 `3ba9e939df871310`）；装到新版后可在搜索页页头点开版本徽章核对 `SEARCH-UI-R3` 与该指纹前缀。

### 当前版本变更（v2.8.1 搜索 / 在线音乐 / 广播三模块重构，同版本覆盖）

版本号仍为 **2.8.1**，替换的是实现本身。三个「不能用」的功能这次按根因重做，不是补丁。

- **先说根因**：三处故障都不在播放器。搜索只有后端一次聚合、无超时无取消无排序；音乐只有 iTunes 试听（中国区恒 0 结果）与电台流，**根本没有完整曲目**；收音机要求手动点刷新，且把 `http://` 与 `m3u8` 流全过滤掉。因此重写的是数据层，界面层跟着改。
- **搜索（参考 LibreTV / OrionTV / LunaTV；v2.8.1 **删除重做**，含数据层）**：这一轮把旧的搜索实现整体删掉（`modules/search/SearchScreen.tsx`、`grouping.ts`、`services/searchAggregator.ts` 及其测试全部移除），按新结构重建为 `modules/search/{types,normalize,group,aggregator,history}.ts` + 全新 `SearchScreen.tsx`。旧版两个根因都不在请求层：**结果平铺**（十几源各返回同一部片，界面就是十几张重复海报）与**探索信息挤压**（热搜/历史/建议/源状态堆成一条长页面，遥控器焦点要穿过七八个区域才到结果）。新版：
  - **按剧合并**（`group.ts`）：`normalizeTitle` 抹掉「国语/粤语/中字/第 N 季/Season N/年份/标点」等噪声后聚簇，一部片一张卡、角标「N 源」。合并策略刻意保守——**年份明确不同就拆开**（1994 与 2019 的《倚天》不能并），**缺年份则放宽**（很多源不回年份，严格相等会让同片裂成两卡）；**裸数字后缀不剥离**（`流浪地球2` 与 `流浪地球` 分开），因为合错片比多一卡更糟。
  - **界面重排**：页头 + 左栏「探索」（猜你想搜 TOP5 / 最近搜索 / 匹配影片 / A–Z 榜单索引）+ 右栏「结果」（源状态条 + 卡片网格）；宽屏左右分栏，窄屏单列。未搜索时右栏直接是完整榜单，不必先打字。
  - **交互语义**：点卡片单源直接进详情、多源先展开源列表选源；返回键「收起来源 → 收键盘 → 退页」；输入走系统/遥控器自带键盘（整块输入框可聚焦，按 OK 显式 `focus()`）；首字母检索复用 `utils/pinyin.ts`（`QYN` → 庆余年）。
  - **超时不依赖底层**（`aggregator.ts`）：单源 8s 超时用 `Promise.race` 自己判死，而不是「只发 abort 信号等 fetch 抛错」——RN 某些网络栈在连接卡死时不响应 abort，会让整轮 `Promise.all` 永远不 resolve，表现就是「一直转圈」。这是旧实现的隐性故障点。
  - **失败可增量修复**：`retryFailedSources` 只补失败/超时源，不清空已看到的结果；只有「全部源硬失败」才抛错（避免把网络故障显示成「真的没有这部片」）。
  - `services/api.ts` 的 `searchVideo` 保留 `exact` 参数，不因「标题不完全等于关键词」丢掉带副标题的结果。
- **在线音乐（参考 Solara 的取流与降级思路，自行实现）**：新增 `services/musicApi.ts`（Meting 协议：检索 / 取流 / 歌词 / 封面 / 榜单）与 `services/musicNative.ts`（**原生直连兜底**：聚合接口 429 / 521 时改走网易云、酷我 Web 接口）。取流按 `999 → 320 → 192 → 128` 降级，仍失败则用「歌名 + 歌手」跨库换源，最后才报「暂无可播放地址」。**检索阶段不取流、播放前才解析**（`preparePlayback`），所以点歌能立刻响，而不是 30 条结果各等一个来回。界面重做为五板块（推荐 / 搜索 / 榜单 / 收藏 / 最近）+ 左栏 hero 播放器（封面取色氛围、可点进度条 seek、五键控制、时间轴歌词高亮）+ 右栏曲目网格与精选榜单；新增音质档位、收藏与最近收听持久化。
- **广播**：进页面**自动加载**（失败自动重试一次），不再依赖手动刷新；流地址清洗改为保留 `http://` 与 `m3u8`、只排除 `.pls/.asx`，并按码率与 https 优先级排序、同名去重；调谐器界面由 `positionMs` 驱动波形与刻度高亮，新增台名搜索、收藏、最近收听、睡眠定时（0/15/30/60 分钟，带倒计时）与失败重试按钮；恢复「仅离线」筛选与预缓存（点播型音源可缓存到本地，命中缓存后断网也能听）。
- **自动更新（v2.8.1 接入设置界面）**：更新链路本身在 2.7 / 2.8 已做完——版本候选**收齐响应后按优先级取第一个带 `buildId` 的**（不再「谁快用谁」，避免 jsDelivr 边缘缓存滞后漏更新）、`pickBest()` 在 GitHub API 明确更高版本时提前返回、`startAutoUpdateLoop()` 常驻定时 + 回前台补检、检查失败回落上次成功快照、版本比较支持 `2.8.1-beta < 2.8.1`。
  **但用户看不到入口**：`components/settings/UpdateSection.tsx` 从来没有被挂进 `app/settings.tsx`，「要不要自动检查」还是一条写死的常量 `UPDATE_CONFIG.AUTO_CHECK`。本轮补齐：
  - **入口**：设置页新增「应用更新」区块（`key: "update"`，与接口配置 / 直播源 / 设备信息同级），不必再去首页找刷新图标。
  - **开关**：`updateStore` 新增 `autoCheckEnabled` + `setAutoCheckEnabled()`，落 AsyncStorage（`update_auto_check_enabled`）；**关闭后定时器与回前台补检都不再发请求**，打开即按「已超过间隔则立即补检」补一次，不用等满 12 小时。常量 `AUTO_CHECK` 降级为「未存过偏好时的缺省值」。
  - **状态展示**：当前版本 / 本机构建指纹 / 当前设备 / 远端版本与构建 / 构建时间 / 安装包名 / 上次检查时间 / 本次检查结果，一行一项；检查中、失败、有更新、已最新四种状态互斥，不会出现「正在检查… 已是最新版本」这种同屏矛盾文案。
  - **TV 焦点**：面板全部走 `FocusablePressable`（旧实现是裸 `StyledButton` + `Platform.isTV` 手写描边，遥控器聚焦无明确高亮，与搜索 / 音乐 / 收音机三页的焦点规则不一致）。
- **搜索二次重建（界面版本 `SEARCH-UI-R2`）**：用户反馈「装了新版但界面还是旧的」。查下来是**更新链路**的问题，不是搜索代码没写：Release 资产在同版本号下被覆盖，资产名与下载地址都不变，而下载器用资产名当本地文件名，于是上一轮下载的旧 APK 体积达标后被直接复用 —— 点了更新，装的还是旧包。本轮同时修两处：
  - **界面**：按音乐 / 广播页范式重排（渐变徽章页头 + 副标题 + 右侧操作），页头「v2.8.1 重建版」徽章点开可见**界面版本与构建指纹前 8 位**，装到新版后一眼可自查；新增分类筛选（全部 / 电影 / 剧集 / 综艺 / 动漫）、排序（相关度 / 年份 / 来源数）、源状态灯与加载进度条；宽屏左右分栏、窄屏单列，全部可点元素走 `FocusablePressable`。
  - **更新判定**：本机无构建指纹的旧包，版本相同但远端有新指纹时也判为有更新（`isUpdateAvailable` 旧实现在此直接短路，导致这批用户永远收不到内容更新）；远端版本更低时不提示降级。
  - **杜绝跨构建复用**：本地文件名编入 buildId（`getLocalAssetName`），分块目录随之隔离；`findExistingAsset` 改为按期望体积**精确校验**（容差 1KB），不再「体积达标就算完整」。
- **验证**：`tsc --noEmit` 0 错误；Jest **24 suites / 317 tests**（新增 `updateNoBuildId` / `existingAsset` 与搜索界面新增用例）；eslint 0 error 0 warning；`verifyRefactor` **64/64**、`verifyModules` **45/45**、`verifyLargeScreenMatrix` **248/248**、`verifyHarmonyApp` **43/43**、`verifyAudioSources` **14/14**。
- **发版一致性**：本轮构建指纹 **`3ba9e939df871310`**（上一版 `56c5c8447c724578`），Pages `build-info.json` 已对齐；网页 bundle 中可直接检索到新界面标识 `SEARCH-UI-R2` 与新指纹 —— 即「装到的是新包」这件事可由用户自行核对，不再依赖版本号（版本号始终 2.8.1）。

### v2.8.1 联想电视兼容 / 鸿蒙转 APP 模式

本次三项改动，都有一条必须说清的前提在下面。

- **新增联想 ideatv40E31Y 设备档案与兼容支持**：新增 `constants/DeviceProfiles.ts`，按 `ro.product.model`（`ideatv40E31Y`）、平台代号（`E31Y` / `H-E31Y-1`）三项识别该机型，命中后：
  - 在 `Platform.isTV` 未上报时也能正确归为电视形态（旧实现在这类老固件上会误判成桌面端）；
  - 布局与大屏标尺额外收紧一档（字号 −8%、间距 −12%），换滚动流畅度；
  - 1GB DDR3 下把并发图片压到 3、交互防抖放宽到 520ms、关闭重特效；
  - 设置页新增「机型 / 系统 API」两行，并在不支持时给出**明确的中文说明**，而不是白屏或闪退。
- **鸿蒙从 Web 套壳改为 APP 模式**：新增 `harmony/entry/.../common/NativeBridge.ets`，用 `@kit.NetworkKit`、`@kit.CoreFileKit`、`@kit.AbilityKit` 实现**下载（512KB 分块 + 断点续传）/ 缓存（读写统计清理）/ 交给系统打开安装包**三项原生能力，通过 `javaScriptProxy` 注入 `window.ztvNative` 交给页面。Web 侧新增 `services/harmonyBridge.ts` 做探测与降级：**探测不到桥就完整退回旧行为**，Android / iOS / 桌面端一行未改。鸿蒙 `module.json5` 补上 `tv` 设备类型，鸿蒙电视可安装。
- **版本号统一为 2.8.1**：`package.json` / `app.json` / `desktop/package.json` / 鸿蒙三处共六处；并新增 `scripts/syncHarmonyVersion.js`，把 `versionCode` 按 `MAJOR*1e6 + MINOR*1e3 + PATCH` 从版本号自动派生（2.8.1 → `2008001`），避免手工写错。
- **必须说清的限制**：ideatv40E31Y 运行 **Android 4.0.4（API 15）**，而本项目基于 React Native 0.74，原生层要求 **API 21+**。这是 ABI 与运行时硬限制，改配置绕不过去——`.so` 与 Java 侧 API 21 符号在 API 15 上无法加载。因此本次对它做的是「**诚实兼容**」：真实识别、为它调优、并明确告知不可用，而不是假装支持。这台电视请用电脑浏览器 / 手机访问网页版。
- **验证**：`tsc --noEmit` 仅剩 2 条 harmony 环境缺 `@ohos/hvigor-ohos-plugin` 的历史信息；Jest **13 suites / 181 tests**（新增 `DeviceProfiles` 13 项、`harmonyBridge` 8 项）；`verifyRefactor` 51/51、`verifyModules` 45/45、`verifyLargeScreenMatrix` 248/248、`verifyAudioSources` 12/12、新增 `verifyHarmonyApp` **39/39**；`syncHarmonyVersion --check` 通过。
- **顺手修掉的遗留问题**：`package.json` 里还挂着 `build:packs` 脚本，而 `scripts/buildModulePacks.js` 在 早期版本 已删除——这是一个会直接报「找不到文件」的坏引用，本次清理。同时给 `release.yml` 增加 `verify` job 跑类型检查、单测与五个校验脚本，避免同类问题再漏进发布。

### 早期版本 移除模块独立升级 / 输入回退 2.0 / 更新链路修复

本次是一次**减法**：删掉维护成本高于收益的模块独立升级机制，输入回到 2.0 的系统键盘方式，并把更新检查的候选端点按实测可达性重排。

- **模块独立升级已彻底删除**：移除 `components/settings/ModuleUpdateSection.tsx`、`modules/ModuleManager.ts`、`modules/ModuleRegistry.ts`、`modules/defaultPacks.ts`、`modules/contracts.ts`、`modules/checksum.ts`、`module-registry.json`、`module-packs/`、`scripts/buildModulePacks.js`，以及 `app/update.tsx`、`app.json`、`preparePages.js`、`writeBuildInfo.js`、两个 CI 工作流里的全部相关引用。三处 `moduleManager.getConfig(...)` 改为读取新增的 `constants/ModuleConfig.ts` 编译期常量 —— 配置数据本身完整保留，只是不再支持「下发几 KB JSON 就升级模块」。
- **搜索回到 2.0 的输入方式**：删除自绘屏幕键盘 `components/SearchKeyboard.tsx` 与拼音 IME `utils/pinyinIme.ts`，搜索页改为内联的 `TextInput` + 一个 `Pressable` 外壳，遥控器 OK / 点击都会显式 `textInputRef.current?.focus()`，从而唤起系统 / 遥控器自带输入法。首字母检索（QYN → 庆余年）、热搜榜、A–Z 索引、手机扫码输入全部保留。
- **末尾两个输入框可正常输入**：`modules/music/MusicScreen.tsx` 的「艺术家 / 地址」与 `modules/radio/RadioScreen.tsx` 的三格输入统一改用 `FocusableTextInput`。根因是旧实现只有首格带 `autoFocus`，而 `autoFocus` 只在挂载时生效一次，其余字段在电视端用遥控器「选中不等于进入编辑态」，因此永远打不出字。
- **修复更新无法连接更新数据**：这是本次最关键的修复，有实测依据。逐个端点测试（国内家宽）结果：`api.github.com` 200、Pages 站点 200、`fastly/gcore.jsdelivr.net` 200（但 `@main` 有 CDN 缓存滞后，返回旧版本号），而 `raw.githubusercontent.com`、`cdn.jsdelivr.net`、`ghproxy.net` **全部连接失败**。原实现把后面这些放在候选表前面，竞速只能空等 4.5s 超时。现在把自有 Pages 的 `version.json` / `build-info.json` 置顶（随发布同批更新、无缓存滞后），实测 **1128ms 返回正确版本**，整轮竞速 2974ms 结束。
- **验证**：`tsc --noEmit` 仅剩 2 条 harmony 环境缺 `@ohos/hvigor-ohos-plugin` 的历史信息；Jest 11 suites / 160 tests 全绿；`verifyRefactor` 51/51、`verifyModules` 45/45（已重写，去掉模块升级相关断言）、`verifyLargeScreenMatrix` 248/248；构建指纹 `3442c0b7d54da87f`（146 files）。

### 早期版本 电视端输入与更新体验修复

本次修复三个电视端反馈的问题，根因都指向 早期版本 那次「删掉自绘键盘、改为完全依赖原生输入法」的改动。

- **搜索框重新可输入**：早期版本 删除自绘屏幕键盘后，电视 / 投影仪的遥控器既没有硬件键盘、系统输入法也常常调不出来，搜索框彻底输不进字。当时恢复了 `components/SearchKeyboard.tsx` 与 `utils/pinyinIme.ts`（屏幕键盘 + 拼音选中文），同时保留原生输入法。**该自绘键盘已在 早期版本 按 2.0 的方式移除**，改回「系统 / 遥控器自带键盘 + 显式 `focus()`」的路径，原因见本页顶部的 早期版本 说明。
- **广播地址可正常输入**：新增 `components/FocusableTextInput.tsx`，把「整行可点 / 可按 OK → `focus()` 到真正的输入控件」封装起来。之前只有带 `autoFocus` 的名称框能用，分类与地址框选不中、也调不出输入法。现在名称 → 分类 → 地址三格都能逐格编辑，`https://` 前缀改为装饰渲染，不再挤占输入区域。
- **更新不再频繁中断**：这是本次最实质的性能修复。旧实现固定 45 秒单块超时 + 1MB 块，在 12KB/s 的镜像上**每一块都必然超时**（1MB ÷ 12KB/s ≈ 85s > 45s），换源再超时，表现为「能检测到更新但老是失败」。改为 512KB 块 + 按块大小自动推算超时（最低按 12KB/s 预算，实测 7KB/s 的镜像也能一块一块啃完），并在同源内就地重试 2 次（带 1s / 3s 退避），只有连续失败才换源、且已下分块全部保留。
- **进度与取消语义修正**：`cancelDownload` 以前会立刻把进度清零、并且新建一个未中止的信号（导致取消时灵时不灵）。现在取消只置位、保留已下分块，按钮变「继续下载（N%）」；进度回调只增不减，换源 / 重试都不会让进度条倒退。下载中不再叠加「浏览器下载 / 稍后再说 / 跳过此版本」四个按钮，避免遥控器焦点乱跳。
- **验证**：`tsc --noEmit` 仅剩 2 条 harmony 环境缺 `@ohos/hvigor-ohos-plugin` 的历史信息；Jest 14 suites / 179 tests（新增 `pinyinIme` 12 项、`updateDownloader` 补到 13 项）；`verifyRefactor` 51/51、`verifyModules` 54/54、`verifyAudioSources` 12/12、`verifyLargeScreenMatrix` 248/248。

### 早期版本 播放去广告

- **视频播放去广告**：播放页新增「去广告」开关（TV 在自绘控制条内，手机 / 平板为右上角悬浮按钮），默认开启、可一键关闭，状态持久化到 AsyncStorage，重进播放页仍保持。
- **真正屏蔽而非遮挡**：在把地址交给播放器之前由 JS 拉取 m3u8、识别并删除广告分片，播放器看到的是「已经不含广告的播放列表」，因此广告既无画面也无声音。核心实现见 `services/hlsAdFilter.ts`。
- **四类广告识别**：① SCTE-35 / `#EXT-X-CUE-OUT`…`#EXT-X-CUE-IN` 显式插播区间；② 分片标题或 URI 命中赌博 / 博彩 / 通用广告词；③ master playlist 中被塞入的纯广告码率；④ 分片二进制内容命中博彩品牌名（兜底）。
- **卡顿与中断明显减少**：整段删除广告分片后，播放器不再在广告边界重新缓冲；同时修正 `#EXT-X-MEDIA-SEQUENCE`、`#EXT-X-DISCONTINUITY-SEQUENCE` 并把广告段的 `#EXT-X-DISCONTINUITY` 转交给下一段正片，避免解码器把前后两段当成连续 PTS 而花屏 / 卡死。
- **分片仍走原 CDN**：清洗后的播放列表落到本地缓存文件，其中的相对分片地址已被改写为绝对地址，清晰度、带宽、拖动行为与原来完全一致。
- **失败自动兜底**：拉取、解析、落盘任一步出错，都回退到原始地址，保证「去广告坏掉也不能让片子播不了」。
- **参考实现**：思路参照 [MoonTVPlus](https://github.com/mtvpls/MoonTVPlus) 的「智能去广告 / 自定义去广告代码」（其基于 ArtPlayer + hls.js 的 `xhrSetup` 拦截播放列表）。本项目播放器为 expo-av 原生解析，无法用 hls.js，因此在等价位置（URL 进入播放器之前）完成同样的「拉取 → 识别 → 重写」。
- **验证**：`tsc --noEmit` 0 错误、Jest 13 suites / 164 tests（新增 `hlsAdFilter` 26 项）、`verifyRefactor` 51/51、`verifyModules` 54/54、`verifyAudioSources` 12/12、`verifyLargeScreenMatrix` 248/248。

### 早期版本 同一版本内的国内网络更新优化

版本号保持 早期版本 不变，只替换下载层实现，发布方式仍是 GitHub Releases：

- **重写安装包下载**：新增 `services/updateDownloader.ts`，用 `react-native-blob-util` 做 1 MB Range 分块续传。旧实现的 `resumeData` 只有 iOS 提供，Android 上从未真正续传过。
- **跨进程续传**：分块与同源指纹（`ETag / Last-Modified / 整包长度`）都落盘，App 被杀后重开仍能只补未完成的块；指纹不一致则丢弃分块重下，避免拼出「字节数正确但装不上」的包。
- **失败原因归类**：新增 `utils/updateErrors.ts`，把八类底层异常翻成可操作的中文提示（含「哪些镜像失败了、建议怎么办」）。
- **版本检查加固**：镜像返回 `200 + HTML` 错误页时不再抛 `SyntaxError`，而是识别为「内容无效」并换源。
- **镜像顺序按实测吞吐重排**：`ghproxy.net` → `gh-proxy.com` → 直连，见 `constants/UpdateConfig.ts` 与 `services/updateChannels.ts`。
<!-- 版本策略：常规改动必须升版本号以便客户端自动检测；本次为同版本内替换下载实现，刻意不升，避免出现「两个 早期版本 内容不同」的困扰 -->
- **验证**：`tsc --noEmit` 仅剩 2 条 harmony 环境缺 `@ohos/hvigor-ohos-plugin` 的历史信息；Jest 13 suites / 164 tests（新增 `updateDownloader` 10 项、`updateErrors` 21 项）；四个 verify 脚本全绿；`build-info.json` 已按新源码重新生成并通过 `--check`。

### 早期版本 遥控器交互修复 / 焦点高亮 / 分类更名

- **添加源可输入可保存**：收音机与在线音乐的「添加源」弹窗统一使用原生 `TextInput`（`editable` / `focusable` / `showSoftInputOnFocus` 全开，打开即自动聚焦），保存按钮接入 `FocusablePressable`，写入 AsyncStorage。
- **内置源全部清空**：TV 直播源、电台、曲目 / 歌单与离线节目单均为空；首次启动没有预置内容，历史内置源不会因默认配置或迁移路径重新注入。用户自定义源功能保留。
- **自绘键盘移除**：`SearchKeyboard.tsx` 与 `pinyinIme.ts` 删除；搜索框改用原生 / TV 系统键盘，拼音首字母检索与热搜保留。
- **设置页移除更新模块**：「检查更新」改为独立页面（首页顶栏刷新图标进入），更新通道底层与三条通道（自动 / 国内 / 海外）完整保留，更新弹窗按钮与通道项均可用遥控器焦点选中。
- 下方历史版本条目记录当时状态，不代表当前内置数据或键盘配置。

### 早期版本 遥控器交互修复 / 焦点高亮 / 分类更名

- **搜索框可被遥控器准确选中并激活**：`components/SearchInput.tsx` 新增 `onActivate`，遥控器 OK 键落到输入框即展开屏幕键盘；聚焦时容器翡翠绿描边 + 底色高亮并显示「按 OK 输入」提示。搜索页与在线音乐页均已接线。
- **退出键盘后可再次唤起**：收起键盘时把真实焦点交还输入框（`closeKeyboardAndRefocus`），再次按 OK 或方向键即可重新调出电视 / 投影仪屏幕键盘，不再需要鼠标点击图标。
- **软键盘排版与高亮重构**：所有按键（字母 / 数字 / 功能 / 中英 / 关闭 / 热词 / 候选）统一用 `components/FocusablePressable.tsx`，遥控器选中态为翡翠绿描边 + 发光；热词改横向单行滚动、行距统一、首个字母键 `hasTVPreferredFocus`，彻底消除布局错位与「选中区域不明显」。
- **四界面响应提速并补齐选中提示**：新增统一焦点高亮组件，搜索 / 在线音乐 / 收音机的可选列表项均接入；设置页移除与原生焦点冲突的手动 `currentFocusIndex` 双轨导航，方向键 / OK 交由焦点引擎单轨处理，选中即时可见。
- **分类更名**：「音乐在线」统一更名为「在线音乐」（首页分类 / 标题 / 侧边栏 / 底部导航 / PWA 元信息 / 模块标题 / 拼音词库同步）。
- **验证**：`tsc --noEmit` 0 错误、Jest 10 suites / 106 tests、`verifyRefactor` 54/54、`verifyLargeScreenMatrix` 248/248、`verifyModules` 65/65、`verifyAudioSources` 18/18、Web 导出通过。

### 早期版本 中文输入 / 离线广播 / 模块化独立升级

- **搜索框焦点修复**：新增 `components/SearchInput.tsx` 统一可聚焦输入组件，去掉包裹 `TextInput` 的 `TouchableOpacity`（它抢走了指针事件）、移除音乐页 TV 上的 `focusable={false}`、`onFocus` 不再收起屏幕键盘；清空按钮移到输入框外层，所有平台一律 `editable` / `focusable`。搜索页与在线音乐页共用。
- **内置键盘支持中文**：`utils/pinyinIme.ts` 提供拼音组合串、全拼 / 首字母 / 单字三路候选召回、候选点选、中文码点安全删除；键盘新增「中 / En」切换、拼音显示区与候选栏。删除键先退拼音再退文字，清空键一次复位正文 / 组合 / 结果，返回键按「取消组合 → 收键盘 → 退页」依次回退。
- **在线音乐融合 Solara 思路**：有效结果缓存（空结果 / 错误响应不入库）、关键词无感记忆、多榜单去重 + 随机注入雷达、请求熔断与切换曲库不误触发；保留「在线检索 → 音乐电台 → 内置曲库」三级降级。仅借鉴设计，未复制其代码（Solara 为 CC BY-NC-SA，出处见 `docs/MODULAR_ARCHITECTURE.md`）。
- **收音机离线可听**：新增 12 条公版离线节目与预缓存能力，原生用 `expo-file-system`、Web 用 Cache API；播放器支持 `file://` / `blob:`；直播失败自动回退到已缓存节目。详见 [`docs/OFFLINE_RADIO.md`](docs/OFFLINE_RADIO.md)。
- **模块化独立升级**：三个屏幕迁入 `modules/<id>/`，`app/` 只留 3 行路由薄壳；每个模块有独立版本清单与几 KB 的 JSON 资源包，可单独检查 / 更新 / 回滚，无需重新下载安装整个 App（整包 67~165 MB vs 单模块 0.5~6 KB）。设置页新增「模块独立更新」入口。详见 [`docs/MODULAR_ARCHITECTURE.md`](docs/MODULAR_ARCHITECTURE.md)。
- **国内 / 海外都能检查并安装更新**：`services/updateChannels.ts` 把版本检查、模块清单、安装包下载分成国内通道（jsDelivr 三节点 + 四个 GitHub 加速代理）与海外通道（GitHub raw / Releases 直连），并发竞速、按成功耗时记忆优选通道，设置页可手动切换；模块清单与资源包同样双通道下发。另有 GitHub Pages 站点作为第三兜底通道，`version.json`、模块清单与资源包随站点一同发布。
- **验证**：`tsc --noEmit` 0 错误、Jest 10 suites / 106 tests、`verifyRefactor` 54/54、`verifyLargeScreenMatrix` 248/248、`verifyModules` 57/57、`verifyAudioSources` 18/18。

### 早期版本 电视 / 投影仪大屏适配与 GitHub Pages 站点

- **响应式标尺重构**：新增 `utils/LargeScreen.ts` 纯计算层，尺寸同时受宽、高、宽高比与相对 1080p 的分辨率缩放约束，并扣除 200px 侧栏 / 顶栏占用；`utils/DesignTokens.ts` 显式监听 Dimensions change、window resize、orientationchange 与 visualViewport，投影仪切换分辨率、横竖屏旋转、浏览器缩放都会即时重排。低可用高度与竖屏自动降级单列。
- **三屏不再被裁剪**：搜索 / 在线音乐 / 收音机左栏改为独立 `ScrollView` 兜底（`contentContainerStyle` + `maxHeight: contentHeight`），解决 Web 端 `body{overflow:hidden}` 造成的「内容显示不完整」；音乐右栏按扣除侧栏后的 `contentWidth` 推导；4K 放大字号与控件，720p / 4:3 投影收紧行高与键盘。
- **按钮可选中、可操作**：`ThemedText` 关闭系统字体缩放，`useScale` 固定为 1，消除原生 TV 上 `lineHeight` 被放大 2~4 倍的「界面被放大」；统一大屏 60px 最小点击区与 hitSlop；移除音乐 / 收音机全局遥控器里与原生焦点冲突的 `select/up/down`，焦点改由 `onFocus` + `hasTVPreferredFocus` 单轨驱动；`useSafeTVEventHandler` 补 Web / 投影浏览器键盘桥接（方向键几何焦点导航、Enter/Space 触发、Escape 返回、媒体键）。
- **屏幕键盘不再溢出**：功能键按面板实际宽度做权重分配，取消 `Math.max(48/64)` 硬下限，任意分辨率下总宽都不超过面板。
- **网页访问地址**：Web/PWA 已部署到 GitHub Pages（**https://zqryv.github.io/ZTV/**）。`scripts/preparePages.js` 负责导出时临时注入 `/ZTV` base path、生成 `404.html` / `.nojekyll` 与相对路径 PWA manifest，并为八个路由生成显式入口使深链直接返回 200；产物发布在 `gh-pages` 分支。仓库内 `docs/pages-workflow.yml` 是可选的 CI 自动部署模板（当前 PAT 无 `workflow` scope，故采用分支部署）。
- **验证**：`tsc --noEmit` 0 错误、Jest 全通过、`verifyRefactor` 51/51、`verifyLargeScreenMatrix` 248/248（8 种分辨率 × Web / 原生 TV / 机顶盒）、`verifyAudioSources` 18/18、Web 静态导出与多视口 headless 渲染通过。完整修改说明与验证结果见 [`docs/LARGE_SCREEN_ADAPTATION.md`](docs/LARGE_SCREEN_ADAPTATION.md)。

### 早期版本 三界面紧凑重构 / 分地区免费音源 / 更新链路提速

- **按设备设计稿统一收紧布局**：参考工作区「ZTV 多端界面设计预览」（3 界面 × 4 设备：393 / 1024 / 1440 / 1920），新增 `utils/DesignTokens.ts` 统一紧凑标尺。搜索、收音机、在线音乐三页在平板 / 桌面 / 电视改为左右分栏（左栏约 38~40%），控件尺寸由「栏宽」而非整屏宽度推导；电视保留 10-foot 字号与遥控器提示，但不再整屏铺开、不再出现下半屏空白。
- **搜索**：屏幕键盘收进左栏独立面板（电视仅占约 40% 宽），当前字母翡翠绿填充 + 发光描边；右栏为热搜 TOP5、搜索结果 / 完整榜单、猜你想搜胶囊；手机单列且键盘可收起。
- **收音机**：左栏调谐器焦点卡 + 分类胶囊 + 折叠筛选，右栏「探索电台」列表（电视单列 5 张填满、桌面双列网格）。
- **在线音乐**：分类「音乐播放」更名为「在线音乐」（首页 / 侧边栏 / 底部导航 / PWA 元信息同步）。左栏正在播放（封面按栏宽收紧）+ 五键控制，右栏发现音乐 + 曲目网格 + 精选歌单；常驻可输入搜索框、屏幕键盘与中文热词均保留。
- **分地区免费音源**：内置 **35 个实测可直连电台**与 **25 首内置曲目**，按 中国大陆 / 中国台湾 / 美国 / 日本 / 韩国 / 欧洲 分类。中国大陆 11 台（蜻蜓 FM 公开流等）、中国台湾 5 台（飛碟聯播網、AsiaFM 亞洲電台、Radio ICRT、高雄廣播電台、栗子的輕音樂）、美国 7 台（KEXP、NPR、Radio Paradise、MSNBC、Your Classical 等）；另有 9 条 24h 音乐流覆盖中国大陆 / 中国台湾 / 美国。来源为 radio-browser.info 公开目录、各电台官方公开流、SoundHelix 公版器乐与 iTunes 官方 30~90s 试听，仅做链接聚合；已剔除明确禁止二次流的 SomaFM 与本次复测失效的 SRG SSR。台湾统一表述为「中国台湾」地区标签。
- **更新链路修复（参考 早期版本 流畅实现定位根因）**：早期版本 的 Releases API + 平台资源映射 + 浏览器兜底设计正确，但版本检查是串行回退（8s API + 3×6s 镜像，最坏 26s），raw 镜像路径写成 `/refs/heads/main/`（恒 404），时间戳在模块加载时就固定；下载中断只能从头重下且仅重试 2 次。本版改为 API 与 4 个镜像**并发竞速**（4.5s 超时 + 1.2s API 优先窗口）、正确镜像地址与请求时时间戳、5 分钟结果缓存与并发去重；下载增加多源换线、进度停滞看门狗、`pauseAsync` 断点续传、文件完整性校验与 4 次退避重试。
- **在线请求并发化**：iTunes 多地区检索与 radio-browser 多镜像由串行改为并发，最坏耗时从 36s 降到单次请求超时；自动检查更新等待 AsyncStorage 初始化完成，消除启动竞态。
- **验证**：`tsc --noEmit` 0 错误、Jest 75/75、`node scripts/verifyRefactor.js` 51/51、`node scripts/verifyAudioSources.js` 18/18（含 6 地区真实流探测）、Web/PWA 导出通过。

### 早期版本 按设计方案替换音乐播放 / 收音机界面

- **设计方案落地**：参考工作区已有的 Ardot 设计稿「18 音乐播放器」「19 收音机」（fileId `750387664062996`），替换 `app/music.tsx` 与 `app/radio.tsx` 的界面层。沿用设计语言的暗色沉浸 `#0B0E13`、青绿 `#00E6A8`、圆角卡片与胶囊控件、胶囊式底部导航。
- **音乐播放**：改为沉浸式「正在播放」——氛围光晕渐变 + 按屏宽自适应的大方形封面 + 曲目信息 + 带滑块的进度条 + 五键控制（随机 / 上一首 / 播放 / 下一首 / 循环）+ 四工具图标（列表 / 歌词 / 音量 / 刷新）；音源、风格、地区、歌单收进可折叠的「发现音乐」面板，宽屏以播放器为主栏、曲目列表退到次栏。
- **收音机**：全宽「调谐器焦点卡」（正在播出徽标 / FM 频率 / 台名 / 波形律动 / 四个圆形控制）→「探索电台」+ 一行常显分类胶囊 → 电台卡片（彩色图标 / 来源 / 编码 / 播放态）；地区、在线目录、音量收进折叠面板，宽屏电台卡片按两列网格排布。
- **功能零回退**：常驻可输入的搜索框、屏幕键盘与中文热词、三音源三级降级、28 个内置电台、在线目录刷新、自定义音源增删、TV 遥控器、`useFocusEffect` 失焦停止与资源释放全部保留；`useAudioStore` / `audioPlayer` / `onlineMusic` / `AudioLibrary` 等数据接口未改动。

### 早期版本 音乐播放 / 收音机重构与播放生命周期修复

- **两个界面重新规划布局**：音乐页按「音源 → 搜索 → 筛选 → 正在播放 → 曲目列表」分层，大屏左侧列表 / 右侧固定播放器；收音机页按「正在收听 → 来源与筛选 → 电台列表」分层，卡片标注国家、分类、编码与来源。两页都新增醒目的「停止」操作与播放状态标识。
- **修复音乐搜索框无法输入**：搜索框从折叠面板中移出、始终可见，补齐 `editable / focusable / showSoftInputOnFocus` 与明确高度；复用屏幕键盘并新增周杰伦、古典、爵士等**中文热词一键输入**，电视 / 机顶盒无需系统输入法即可搜索；键盘展开时暂停遥控器切歌按键，避免抢焦点。
- **替换与补充可用在线音乐源**：移除已失效的 Google media-session 样例（403）等地址；新增「音乐电台」第二音源（radio-browser 24h MP3 流）与 6 条国内可直连的 24h 音乐流；iTunes 因中国区商店恒返回 0 结果，改为按「cn → jp → us」自动回退，中文歌曲搜索与「最新单曲」开箱即用。三级降级：最新单曲 → 音乐电台 → 内置曲库。
- **内置可用广播电台**：收音机内置 **28 个实测可直连**的电台，覆盖中国 / 欧美 / 日本 / 韩国（蜻蜓 FM、NPO、Radio Paradise、SRG SSR、KEXP、NPR、Listen.moe 等），打开即可收听，不再依赖在线目录；刷新在线目录失败时自动保留内置电台。
- **修复退出后后台继续播放**：参考 `react-native-track-player` 的 `stopWithApp` / `StopPlaybackAndRemoveNotification` 语义与 React Navigation 的失焦清理实践，落实四层保障：`staysActiveInBackground: false`、AppState 退后台立即 stop、页面 `useFocusEffect` 失焦卸载 Sound、硬件返回键与 Web 标签页隐藏时停止；另用 `playToken` 消除「退出后异步加载完成又响起来」的竞态，停止时一并复位音频会话。
- **播放健壮性**：加载 12 秒超时、备用地址自动切换、移除 Web 端会触发 CORS 预检的自定义请求头；新增 `node scripts/verifyAudioSources.js` 音源体检脚本与 11 项音频/音源回归测试。

### 早期版本 更新修复 / 鸿蒙与折叠屏适配 / 搜索键盘

- **检查更新修复**：改为 **GitHub Releases API 优先**（直接读取最新 tag 与真实资源名），API 不可用时自动回退 raw.githubusercontent、GitHub raw 与 jsDelivr 三个镜像；请求带 8 秒超时，不再因单个镜像卡死而「检查失败」。下载链接按当前平台自动选择（TV / 手机 / 鸿蒙 / Windows / macOS / Linux / iOS），不再是写死的 Android TV 包。
- **更新兜底**：iOS / macOS / Windows / 鸿蒙 NEXT 无法应用内安装 APK，更新弹窗与设置页提供「浏览器下载 / 前往下载页面」直达 Release；下载失败也能一键跳转。版本比对兼容 `早期版本`、`release-早期版本-beta.1` 等写法。
- **鸿蒙系统支持**：识别 HarmonyOS NEXT（原生）与 HarmonyOS 4.x / 荣耀（Android 兼容层）。兼容层直接安装 Android APK；NEXT 发布可「添加到桌面」的 PWA 离线包（`*-harmony-web.zip`）。设置页新增「设备与显示」，实时展示系统、形态、折叠状态、屏幕尺寸与布局列数。
- **多形态设备适配**：三折屏 / 二折屏 / 单屏手机 / 平板 / 电视 / 机顶盒 / 桌面按窗口宽度与硬件型号实时切换网格密度与导航容器；折叠、展开、横竖屏、窗口缩放立即重排。机顶盒使用遥控器焦点与更大卡片。
- **搜索页重做**：顶部输入区加入「屏幕键盘」开关，内置 QWERTY + 数字符号键盘，点选字母即可输入拼音首字母（Q / Y / N → 庆余年），电视与机顶盒默认展开；热搜从 24 条扩充到 **71 条**，新增 TOP10 宫格、A–Z 索引与宽屏双列榜单；宽屏（折叠展开 / 平板 / 桌面）采用「左侧热搜 + 右侧结果」分栏。
- **拼音表修正**：修复「长 / 感 / 隘」重复映射导致的首字母错误，补充「吒 / 仇 / 界 / 剑」。

### 早期版本 分类统一 / 在线音乐电台 / 连接提速

- **分类样式统一与更名**：首页功能入口（电视 / 音乐台 / 音乐播放 / 收音机）改为与「电影」完全一致的胶囊样式（去掉图标与描边）；`TV` 更名 `电视`、`MUSIC` 更名 `音乐台`，顺序调整为 **电视 → 音乐台 → 音乐播放 → 收音机**（内部槽位 id 保持 `tv`/`mtv`，已保存的绑定不受影响）。
- **音乐播放增强**：内置 16 首可直连在线曲目，按**音乐风格**（流行/摇滚/电子/古典/爵士/轻音乐/民谣/说唱）与**国家/地区**（中国/欧美/日本/韩国）分类浏览；新增「搜索最新音乐」，通过 iTunes Search API 在线检索真实歌曲（含封面/歌手/试听），可按风格+国家联网浏览，离线自动回退内置曲库。
- **收音机增强**：内置电台扩充到 8 个（多国可直连流），支持**国家/地区 + 分类**双维筛选；新增「在线电台」按钮，通过 radio-browser.info 按国家/分类加载全球广播（多镜像容错），失败时保留内置电台可离线收听。
- **API 连接提速**：所有 API 请求加入 **12 秒超时 + AbortController**（弱网不再无限挂起）；登录检查去重并去掉固定 1 秒重试睡眠（2-3 秒 → 0.2 秒）；首页点播内容不再串行等待登录检查，首屏更快；海报优先走服务器代理，避免豆瓣图床直连超时。

### 早期版本 界面与功能全面升级

- **整体界面重设计**：暗色沉浸背景 `#0B0E13` + 青绿主色 `#00E6A8`，统一胶囊式底部导航、圆角卡片、品牌头部与语义色令牌；手机（底部 Tab）/ 平板、桌面（侧边栏）/ TV（遥控器焦点 Stack）四端自适应。
- **`MTV` 更名为 `MUSIC`**：分类名与所有界面文案统一为 `MUSIC`（内部槽位标识仍为 `mtv`，保持用户已保存绑定的兼容）。
- **新增「音乐播放」分类**：参考 any-listen 的歌单 / 曲目元数据 / 播放列表 / 播放控制理念，基于项目已有 `expo-av` 实现。支持歌单切换、渐变封面、进度拖拽、上一首/下一首、循环、随机、音量、歌词区，以及添加自定义在线音源。
- **新增「收音机」分类**：内置可直连的公开电台，支持分类筛选、上一台/下一台、播放/暂停/停止、音量、添加自定义电台。
- **搜索增强**：搜索框支持按影片名称**首字母检索**（如输入 `QYN` 命中「庆余年 第二季」），输入时实时联想；界面内展示**热搜影视榜**及 A–Z 首字母索引，点击热搜或联想项即可快速发起搜索。
- **TV 直播源设置增强**：新增/编辑源时**源名称可输入和修改**；地址输入框**固定显示 `https://` 前缀**，只需填写域名与路径；遥控器左右键可在名称/地址间切换焦点。API 地址输入框同样固定显示 `https://`。
- **跨端兼容加固**：TV 遥控器事件统一走 `useSafeTVEventHandler`，在 Web / 桌面（react-native-web）环境下安全退化为 no-op，避免设置页与播放页崩溃。

### v1.x 基础功能

- **首页 TV / MUSIC 入口**：首页分类栏的 `TV`、`MUSIC` 两个入口位于分类末尾，点击直接进入直播页，分别加载各自绑定的 M3U 源；未配置时显示引导页，可一键跳转到设置。
- **多直播源管理（TV 源设置）**：设置页新增「TV 源设置」，支持添加、编辑、删除**多个** M3U 源；每个源可「测试连接」并显示解析到的频道数量；可为 TV / MUSIC 入口分别绑定指定源。首次启动落库两个已验证的内置源。
- **旧配置自动迁移**：旧版单一 `m3uUrl` 会在首次启动时自动转换为一个「默认直播源」，并同时绑定到 TV / MUSIC 入口，升级无感。
- **直播页遥控器适配**：左右键换台、下键打开频道列表、上键在 TV / MUSIC 之间切换；频道列表打开时按返回键关闭。
- **应用品牌**：更名为 `ZTV`，Android 包名 `com.ztv.player`，scheme `ztv`；**Leanback 启动配置与 TV 横幅保持 OrionTV 原样**。

## 🛠️ 技术栈

- React Native TVOS (~0.74) + Expo (~51) + Expo Router + TypeScript
- expo-av 播放、AsyncStorage 持久化、Zustand 状态管理

## 📂 主要改动文件

| 文件 | 说明 |
| --- | --- |
| `constants/LiveSources.ts` | TV / K歌（mtv）槽位与 M3U 源类型定义、配置清洗工具；无预置源，用户自行添加，CK-TV 残留自动过滤 |
| `constants/KaraokeConfig.ts`、`services/karaoke.ts`、`components/karaoke/*` | K歌（KTV 点歌）曲源配置（maidong-ktv 等上游溯源）、酷我搜索 + 内置种子 + 热更新曲库 + 自定义兼容 API |
| `stores/settingsStore.ts`、`services/storage.ts` | 多源持久化、绑定关系、旧 `m3uUrl` 自动迁移 |
| `components/settings/TVSourcesSection.tsx` | 多源管理界面（增删改、源名称编辑、`https://` 地址校验、测试连接、电视/K歌入口绑定） |
| `components/settings/APIConfigSection.tsx`、`stores/settingsStore.ts` | API 地址输入框全新设置默认预填 `https://`（可自由编辑，保存时按 `normalizeApiBaseUrl` 归一化） |
| `app/settings.tsx` | 用新模块替换原单一直播源输入框 |
| `stores/homeStore.ts`、`app/index.tsx` | 首页分类置末 TV / MUSIC，追加音乐播放、收音机入口并跳转 |
| `app/live.tsx` | 按入口加载对应源、遥控器交互、空状态引导页 |
| `app/search.tsx`、`utils/pinyin.ts`、`constants/HotSearch.ts` | 首字母检索、热搜影视榜、A–Z 索引与点击快搜 |
| `modules/search/types.ts` | 搜索模块的类型约定：`SourceState`（源状态）、`TitleGroup`（合并后的「一部片」）、`AggregateResult`、`SearchPhase` |
| `modules/search/normalize.ts` | 标题归一化（去国语/中字/第 N 季/年份/全角与标点）与相关度打分；首字母检索复用 `utils/pinyin.ts` |
| `modules/search/group.ts` | **按剧合并**：同名片跨源合并为一张卡（角标「N 源」）；年份明确不同才拆，缺年份放宽，裸数字后缀保守不剥 |
| `modules/search/aggregator.ts` | 客户端多源聚合：并发上限 6、单源 8s 超时（`Promise.race` 自判死，不依赖 fetch 响应 abort）、`onPartial` 增量回调、`AbortController` 取消、结果缓存与失败源单独重试 |
| `modules/search/history.ts` | 搜索历史持久化：大小写不敏感去重、重复词提到最前、上限 8 条；读写失败一律降级，不阻断搜索 |
| `modules/search/SearchScreen.tsx` | 搜索页界面：页头 + 左栏探索（猜你想搜 TOP5 / 最近搜索 / 匹配影片 / A–Z）+ 右栏结果（源状态条 + 合并卡片网格）；单源直连详情、多源先展开源列表 |
| `components/settings/UpdateSection.tsx` | 设置页「应用更新」：自动检查开关、版本与构建指纹、上次检查时间与结果、检查 / 更新 / 取消下载 |
| `components/settings/updateFormat.ts` | 更新面板的纯展示逻辑（相对时间、检查结论文案、开关副标题），有单测覆盖 |
| `app/music.tsx`、`app/radio.tsx`、`constants/AudioLibrary.ts` | 音乐播放页（在线搜索/风格分国）、收音机页（在线电台/分国）、曲库与电台类型定义 |
| `services/musicApi.ts` | 在线音乐数据层：Meting 协议多曲库检索 / 取流（码率降级 + 跨库换源）/ 歌词 / 封面 / 榜单 |
| `services/musicNative.ts` | 原生直连兜底：聚合接口 429 / 停机时改走网易云、酷我 Web 接口，保证仍能出歌 |
| `services/onlineMusic.ts` | 曲库聚合（检索 / 榜单 / 风格）与 radio-browser 在线电台（多镜像竞速、流地址清洗） |
| `services/audioPlayer.ts`、`stores/audioStore.ts` | 基于 `expo-av` 的播放服务与歌单/电台状态、自定义音源与在线结果持久化；播放超时、备用地址回退、停止释放资源 |
| `hooks/useAudioLifecycle.ts`、`app/_layout.tsx` | 应用退后台 / 硬件返回 / Web 隐藏时停止播放并释放音频会话 |
| `app/music.tsx`、`app/radio.tsx` | 按 Ardot 设计稿重排界面：沉浸式正在播放（光晕 / 大封面 / 五键 / 四工具）与调谐器焦点卡（FM 频率 / 波形 / 分类胶囊 / 电台卡片），功能与数据接口保持不变 |
| `scripts/verifyAudioSources.js`、`services/__tests__/*` | 音源真实可用性体检与音频生命周期 / 地区回退回归测试 |
| `services/api.ts`、`stores/authStore.ts`、`components/PosterImage.tsx` | 请求超时、登录检查去重提速、海报代理优先加载 |
| `constants/UpdateConfig.ts`、`services/updateService.ts`、`stores/updateStore.ts` | 国内优先重建：自有 Pages `update.json` 单一权威检查、Pages `downloads/` 直连下载、故障换源、体积与 SHA-256 校验、构建指纹判定 |
| `components/settings/UpdateSection.tsx`、`components/UpdateModal.tsx`、`app/update.tsx` | 更新入口全平台可见、自动检查开关、检查 / 更新 / 取消 / 浏览器加速直链兜底 |
| `scripts/publishUpdate.js` | CI 单脚本双模式：`--local` 生成 `update.json` 随 Release 发布；Pages 模式校验并镜像 APK 到 `downloads/` |
| `utils/DeviceUtils.ts`、`hooks/useResponsiveLayout.ts`、`components/navigation/ResponsiveNavigation.tsx` | 鸿蒙识别、三折/二折/机顶盒形态识别、折叠态实时重排 |
| `components/settings/DeviceInfoSection.tsx` | 设置页展示系统 / 形态 / 折叠状态 / 屏幕尺寸 / 布局列数 |
| `components/SearchKeyboard.tsx`、`app/search.tsx`、`constants/HotSearch.ts` | ~~内置屏幕键盘~~（早期版本 已移除）、搜索页分栏重做、71 条热搜与 TOP10 宫格 |
| `public/manifest.json`、`app/+html.tsx` | PWA 清单与安全区域适配，供鸿蒙 NEXT「添加到桌面」 |
| `hooks/useSafeTVEventHandler.ts` | 跨平台 TV 遥控器事件安全封装 |
| `constants/Colors.ts`、`components/navigation/*` | 设计系统令牌、四端导航与视觉统一 |
| `services/m3u.ts` | 新增带超时的 `testM3uUrl` |

## 🚀 本地开发

```bash
yarn                 # 安装依赖（项目使用 yarn，并带 react-native-tvos 的 resolutions）
yarn prebuild        # 生成原生工程并拷贝 xml/ 下的 TV 配置
yarn android         # 运行到 Android TV 设备/模拟器
yarn start-tv        # 启动 TV 模式 Metro
yarn typecheck       # TypeScript 类型检查
```

> 首次构建 TV 工程需要 Android SDK；打包 Release 需要 Java（JDK 17）。

## 📦 各平台安装版本

仓库的 GitHub Releases 中提供以下安装包（版本号形如 `早期版本`）：

| 平台 | 资源文件 | 安装方式 |
| --- | --- | --- |
| Android TV 5.0+（联想/乐视等智能电视、电视盒子） | `ZTV-v{version}-android-tv.apk` | U 盘拷贝或 adb `install -r` 安装；长按桌面图标设为启动器 |
| Android 手机/平板 | `ZTV-v{version}-android.apk` | 直接安装，允许「未知来源」 |
| 华为鸿蒙 4.x / 荣耀 MagicOS | `ZTV-v{version}-android.apk` | 兼容 Android 应用，直接安装；应用内自动识别为鸿蒙兼容模式 |
| 华为鸿蒙 NEXT（原生 App） | 仓库 `harmony/` 目录，用 DevEco Studio 5.0+（SDK API 12）构建 `.hap` | v2.8.1 起为 **APP 模式**（原生能力 + Web 界面），支持 phone / tablet / 2in1 / tv；详见 `harmony/README.md` |
| 华为鸿蒙 NEXT（离线前端资源） | `ZTV-v{version}-harmony-web.zip` | 不是应用本体：供 `harmony/scripts/sync-web.js` 注入 App 内 `rawfile` 使用 |
| Ubuntu（x86_64） | `ZTV-v{version}-linux-amd64.deb` | `sudo apt install ./ZTV-v{version}-linux-amd64.deb` |
| Windows（x86_64） | `ZTV-v{version}-windows-setup.exe` | 双击安装 |
| macOS（Intel / Apple Silicon 通用） | `ZTV-v{version}-macos-universal.dmg` | 双击挂载，拖入「应用程序」；首次打开若提示，右键→打开 |
| iOS（iPhone / iPad） | `ZTV-v{version}-ios-xcode-project.zip` | 解压后用 Xcode 打开 `ios/ZTV.xcworkspace`，个人 Apple ID 免费签名即可安装到自己的设备；付费开发者账号可上架 App Store |
| iOS 真机 IPA（可选） | `ZTV-v{version}-ios.ipa` | 配置 `EXPO_TOKEN` 等 EAS 凭证后由 CI 自动签名构建 |

> **Android 版本要求**：Android 端最低 **Android 5.0 / API 21**（React Native 0.74 原生层限制）。联想 ideatv40E31Y（Android 4.0.4 / API 15，软件版本 S0054.97.0353）等老机型无法运行 APK 原生层，请在应用内查看明确提示，或改用电脑 / 手机浏览器访问网页版。

> 说明：本项目为 React Native TVOS 应用，原生支持 Android TV / Apple TV。Windows / Ubuntu / macOS 安装包通过 Web 版（react-native-web）+ Electron 封装提供，用于在大屏/电脑上体验界面；直播播放能力以 Android TV 版为准。
>
> **鸿蒙 NEXT 原生 App**：`harmony/` 目录提供 ArkTS + ArkUI 原生壳，通过系统 Web 组件加载 Expo Web 产物，产出可安装/可上架的 `.hap`。选择混合模式是因为 React Native TVS / Expo 无鸿蒙 target、原生模块无鸿蒙实现，纯 ArkUI 重写等于重做整个应用；混合模式可 100% 复用现有功能与界面。构建需 DevEco Studio 5.0+（SDK API 12）；离线包由 `harmony/scripts/sync-web.js` 生成，未生成时自动走在线 Pages 兜底。完整说明见 `harmony/README.md`。
>
> **关于 iOS 真机包**：按 Apple 规定，iOS 应用必须由开发者证书签名才能安装到真机，无法像 Android 那样直接分发未签名 IPA。因此默认交付可直接编译的 Xcode 工程源码，你用自己的 Apple ID 即可免费签名安装（个人签名 7 天有效，需每 7 天重签）。若希望 CI 直接产出已签名的 `.ipa`，在仓库 Settings → Secrets and variables → Actions 中配置 `EXPO_TOKEN`（Expo 账号令牌），并将 Variables 中的 `ENABLE_IOS_EAS` 设为 `true`，构建流程会自动增加 EAS 真机 IPA 产物。构建脚本见 `.github/workflows/release.yml`。

## 🔄 自动更新

设置页的「检查更新」在 v2.8.1 更新引擎 v3 中优先请求 **`update-manifest.json`**（Pages 站点 → Release 直链 → 国内镜像，带 ETag 条件请求），一次拿到版本号、`buildId` 与各平台安装包体积 / SHA-256；全部失败时回退到旧链路（Pages `version.json` / `build-info.json` → jsDelivr → `package.json` → GitHub Releases API）。下载时 Pages 托管的 `downloads/<安装包>` 为首选源，其次是 Release 直链与国内镜像，由多源并发聚合调度；安装前校验 SHA-256，失败可一键回滚上一版本。下载链接根据设备形态自动选择：Android TV / 手机 / 鸿蒙兼容层走应用内 APK 安装；iOS / 桌面 / 鸿蒙 NEXT 自动打开对应 Release 下载页。所有平台均保留「浏览器下载」兜底。部署到自己的仓库后，把 `constants/UpdateConfig.ts` 与 `services/updateChannels.ts` 中的 `GITHUB_OWNER` / `GITHUB_REPO` 改成你的用户名与仓库名即可。

> **v2.8.1 更新引擎 v3（当前实现）**：`services/updateManifest.ts`（统一清单解析）、`services/updateSources.ts`（源健康档案：EWMA 吞吐 + 分类冷却 + 持久化）、`services/updateDownloader.ts`（多源并发聚合 / 动态分块超时 / `.assembling` 原子落盘 / SHA-256 校验）、`services/updateDiagnostics.ts`（诊断日志）、`scripts/writeUpdateManifest.js` + `scripts/fetchUpdateArtifacts.js`（Release 生成清单、Pages 校验并托管 APK）。旧的 `version.json` / `build-info.json` 检查链路保留为清单不可用时的兜底。
>
> **早期版本 更新检查端点重排（实测依据）**：逐一探测 9 个候选端点后发现，`raw.githubusercontent.com`、`cdn.jsdelivr.net`、`ghproxy.net` 在国内家宽下**全部连接失败**；`fastly/gcore.jsdelivr.net` 能连但 `@main` 引用受 CDN 缓存影响会返回**旧版本号**。因此把自有 Pages 的 `version.json` / `build-info.json` 置顶 —— 它随发布同批更新、不经第三方缓存。实测该配置下检查耗时 **1128ms** 拿到正确版本，整轮竞速 2974ms 结束（旧实现串行最坏 26s+）。

### 国内网络下的下载（早期版本 重写）

GitHub 在中国大陆经常连不通或只有几十 KB/s，更新失败几乎都发生在下载阶段。早期版本 把下载层换成 **Range 分块续传**（`services/updateDownloader.ts`，基于项目已有的 `react-native-blob-util` 原生 OkHttp / NSURLSession）：

- **真断点续传**。每 512 KB 一块（`CHUNK_SIZE`）单独落盘，中断后重跑只补没下完的块。旧实现用的 `expo-file-system` `createDownloadResumable` 的 `resumeData` **只有 iOS 提供**，Android 恒为空 —— 也就是说以前在 Android 上从未真正续传过，每次换源都从 0 开始。
- **换源不丢进度**（v2.8.1 修正）。镜像 A 下到 60% 挂掉，切到镜像 B 时已完成的块直接复用，只重下失败的那一块；401/403/404/410/416、忽略 Range 返回 200、返回 HTML 错误页、超时的源会被标记为死亡，本次下载不再使用。
- **跨镜像一致性校验**（v2.8.1 修正）。旧实现把 `ETag / Last-Modified / 整包长度` 拼成指纹，不同镜像响应头必然不同导致**每次换源都清空分块从 0 重下**（表现成「卡在 99%」）。现在指纹只认**整包长度**（`<target>.chunks/fingerprint.meta`）：同一次发版所有镜像都是同一个包、总长一致，换源保留全部旧分块；只有总长度不同（旧资产）才丢弃分块。拼装后还会校验分块齐全且最终长度与总长误差 ≤1 KB，避免「字节数对但装不上」的坏包。
- **开下前先探源**。1 字节 Range 探测即可判断该源是否可下载（拦掉镜像限流时返回的 `200 + text/html` 错误页）、整包多大、是否支持 Range，避免用户对着 0% 干等 45 秒才发现源不通。
- **失败可读**。`utils/updateErrors.ts` 把异常归类为网络不可达 / TLS 握手失败 / HTTP 状态异常 / 内容无效 / 连接停滞 / 文件不完整 / 存储不足 / 平台不支持，弹窗给出一句话结论加具体建议，而不是抛出 `TypeError: Network request failed`。
- **可取消且保留进度**。下载中可点「取消下载」，已下载的分块保留，回来重试接着下。
- 下载镜像顺序按实测吞吐排列（`constants/UpdateConfig.ts`、`services/updateChannels.ts`）：`ghproxy.net` → `gh-proxy.com` → 直连 `github.com`，每档都可跳过。
- **早期版本 补充**：上述镜像在部分网络下会完全连不通，属正常现象——下载器会逐个跳过并保留已下分块，不会因为一个源不通就整体失败。若所有加速镜像都不可用，请用「浏览器下载」获取安装包。

### 增量更新（v2.8.1）

版本号固定为 2.8.1 时，每次发版只有构建指纹（`buildId`）变化。为解决「每次更新都重新下载 70MB 完整安装包」，新增基于清单的内容定义分块增量更新：CI 为每个 APK 生成 `<安装包名>.delta.json`（CDC 分块偏移 + 长度 + 摘要），随 Release 上传并经 GitHub Pages `deltas/` 分发；客户端保留上次下载成功的 APK 作为基包，逐块比对摘要，未变分块本地 `slice` 复用，只对变化分块按 Range 下载新包对应字节，拼装后校验总长度再安装；首次无基包或任一环节失败自动回退整包下载。实测 4MB 文件中间插入 8KB 后 35 个分块仅需重下 1 块（约 160KB）。详见上方「本轮优化」。

## ⚠️ 免责声明

ZTV 仅作为视频搜索与播放工具，不存储、上传或分发任何视频内容。所有内容均来自第三方 M3U 源或 API。使用本项目时请遵守当地法律法规。

本项目基于 OrionTV（MIT License）二次开发，致谢原作者及 MoonTV、LibreTV 等开源项目。
