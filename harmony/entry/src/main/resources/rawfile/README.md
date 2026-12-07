# rawfile 说明

本目录用于存放鸿蒙 App 内置的前端资源（`www/`），供 `Index.ets` 的页面容器加载。

- `www/` 由 `harmony/scripts/sync-web.js` 从 Expo Web 导出产物自动生成，已加入 `.gitignore`，不纳入版本控制。
- 生成命令（在仓库根目录执行）：

  ```bash
  npx expo export --platform web --output-dir web-build
  node harmony/scripts/sync-web.js web-build
  ```

- 未生成 `www/` 时，`entry/src/main/ets/pages/Index.ets` 会自动回退到在线地址
  `https://zqryv.github.io/ZTV/`，App 仍可正常使用（需联网）。
- 生成 `www/` 后，App 优先加载本地资源，无网络也可启动。

> v2.8.1 起，本目录只是**界面资源**。下载、缓存、安装包打开等系统能力
> 由 `entry/src/main/ets/common/NativeBridge.ets` 提供，不再依赖 `www/` 里的任何 Web API。
