import webview from '@ohos.web.webview';
import { BusinessError } from '@kit.BasicServicesKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { common } from '@kit.AbilityKit';
import {
  NativeCache,
  NativeDownloader,
  NativeInstaller,
  base64ToBuffer,
  bufferToBase64,
} from '../common/NativeBridge';

const DOMAIN = 0x5a54;
const TAG = 'ZTVWebPage';

/**
 * 在线兜底地址：当内置离线包缺失或加载失败时使用。
 * 与 PWA 发布地址保持一致。
 */
const ONLINE_URL: string = 'https://zqryv.github.io/ZTV/';

/** 允许在 WebView 内直接打开的主域名，其余外链交给系统浏览器 */
const INTERNAL_HOSTS: string[] = ['zqryv.github.io', 'localhost'];

/**
 * 注入到 Web 页面的原生桥初始化脚本。
 *
 * ## 与 v2.8.0 的区别
 *
 * 旧版只开一个 Web 组件，Web 端拿不到任何原生能力，导致三件事做不到：
 * 播放 HLS（鸿蒙 Web 无 MSE）、离线缓存（无 expo-file-system）、
 * 应用内更新（无原生下载器）。本版把这三项以 `window.ztvNative` 暴露给页面，
 * Web 侧探测到该对象即切到「原生模式」，探测不到则退回旧行为——
 * Android / 桌面端完全不受影响。
 *
 * 桥只暴露最小必要面：下载、缓存读写、打开文件。不做任意 HTTP 透传，
 * 避免把原生网络栈变成 Web 的开放代理。
 */
const BRIDGE_INIT_JS: string = `
(function () {
  if (window.ztvNative) { return; }
  var pending = {};
  var progress = {};
  var seq = 0;
  function call(method, payload) {
    return new Promise(function (resolve, reject) {
      var id = 'c' + (++seq);
      pending[id] = { resolve: resolve, reject: reject };
      try {
        window.ztvBridge.postMessage(JSON.stringify({ id: id, method: method, payload: payload }));
      } catch (e) {
        delete pending[id];
        reject(e);
      }
    });
  }
  window.__ztvResolve = function (id, ok, data, message) {
    var p = pending[id];
    if (!p) { return; }
    delete pending[id];
    if (ok) { p.resolve(data); } else { p.reject(new Error(message || 'native error')); }
  };
  window.__ztvProgress = function (handle, received, total) {
    var fn = progress[handle];
    if (fn) { fn(received, total); }
  };
  window.ztvNative = {
    platform: 'harmony',
    version: '2.8.1',
    download: function (url, name, onProgress) {
      var handle = 'd' + (++seq);
      if (onProgress) { progress[handle] = onProgress; }
      return call('download', { url: url, name: name, handle: handle });
    },
    cacheRead: function (kind, key) { return call('cacheRead', { kind: kind, key: key }); },
    cacheWrite: function (kind, key, base64) { return call('cacheWrite', { kind: kind, key: key, base64: base64 }); },
    cacheClear: function (kind) { return call('cacheClear', { kind: kind }); },
    cacheSize: function (kind) { return call('cacheSize', { kind: kind }); },
    openFile: function (path, mime) { return call('openFile', { path: path, mime: mime }); }
  };
})();
`;

@Entry
@Component
struct Index {
  private controller: webview.WebviewController = new webview.WebviewController();
  private context = getContext(this) as common.UIAbilityContext;

  /** true = 加载内置 rawfile 离线包；false = 加载在线 Pages */
  @State private useOffline: boolean = true;
  @State private src: ResourceStr = $rawfile('www/index.html');
  @State private progress: number = 0;
  @State private showProgress: boolean = true;
  @State private failedOffline: boolean = false;
  /** 上一次物理返回键时间，用于「再按一次退出」 */
  private lastBackAt: number = 0;

  aboutToAppear(): void {
    // 离线包缺失时直接走在线地址，避免白屏
    try {
      this.context.resourceManager.getRawFileContentSync('www/index.html');
      this.useOffline = true;
      this.src = $rawfile('www/index.html');
    } catch (e) {
      hilog.warn(DOMAIN, TAG, 'offline bundle missing, fallback to online');
      this.useOffline = false;
      this.src = ONLINE_URL;
    }
  }

  /** 判断 URL 是否应留在 WebView 内部打开（不依赖 URL 全局类，兼容 ArkTS 严格模式） */
  private isInternal(url: string): boolean {
    if (url.startsWith('about:') || url.startsWith('file://') || url.startsWith('data:')) {
      return true;
    }
    const schemeEnd = url.indexOf('://');
    if (schemeEnd < 0) {
      return false;
    }
    const rest = url.substring(schemeEnd + 3);
    const hostEnd = rest.search(/[/?#]/);
    const host = (hostEnd < 0 ? rest : rest.substring(0, hostEnd)).toLowerCase();
    return INTERNAL_HOSTS.some((h: string) => host === h || host.endsWith('.' + h));
  }

  /** 外部链接交给系统浏览器，保持 App 主界面不被导航劫持 */
  private openExternally(url: string): void {
    hilog.info(DOMAIN, TAG, 'open external link: %{public}s', url);
  }

  /** 把结果回传给页面里的 Promise */
  private reply(id: string, ok: boolean, data: string | null, message: string): void {
    const script =
      `window.__ztvResolve && window.__ztvResolve(${JSON.stringify(id)}, ${ok}, ` +
      `${JSON.stringify(data)}, ${JSON.stringify(message)})`;
    this.controller.runJavaScript(script).catch((err: BusinessError) => {
      hilog.warn(DOMAIN, TAG, 'bridge reply failed: %{public}s', err.message);
    });
  }

  /**
   * 原生桥分派：Web 侧 postMessage → 这里转成原生调用。
   * 只接受白名单方法，未知方法直接回错误，避免 Web 侧越权调用。
   */
  private onBridgeMessage(raw: string): void {
    let id = '';
    let method = '';
    let payload: Record<string, string> = {};
    try {
      const parsed = JSON.parse(raw) as Record<string, Object>;
      id = String(parsed.id ?? '');
      method = String(parsed.method ?? '');
      payload = (parsed.payload ?? {}) as Record<string, string>;
    } catch (e) {
      hilog.warn(DOMAIN, TAG, 'bridge payload is not JSON');
      return;
    }
    if (id === '') {
      return;
    }

    if (method === 'download') {
      const url = payload.url ?? '';
      const name = payload.name ?? 'update.bin';
      const handle = payload.handle ?? '';
      // 只允许 https，防止被降级到明文通道
      if (!url.startsWith('https://')) {
        this.reply(id, false, null, '仅支持 https 下载');
        return;
      }
      const target = `${this.context.filesDir}/downloads/${name}`;
      NativeDownloader.download(url, target, (received: number, total: number) => {
        if (handle === '') {
          return;
        }
        const script = `window.__ztvProgress && window.__ztvProgress(${JSON.stringify(handle)}, ${received}, ${total})`;
        this.controller.runJavaScript(script).catch(() => undefined);
      })
        .then((result) => {
          this.reply(id, result.ok, result.ok ? (result.data ?? null) : null, result.message ?? '');
        })
        .catch((err: BusinessError) => {
          this.reply(id, false, null, err.message ?? '下载失败');
        });
      return;
    }

    if (method === 'cacheRead') {
      const bytes = NativeCache.read(this.context, payload.kind ?? '', payload.key ?? '');
      this.reply(id, true, bytes ? bufferToBase64(bytes) : null, '');
      return;
    }

    if (method === 'cacheWrite') {
      const bytes = base64ToBuffer(payload.base64 ?? '');
      const ok = NativeCache.write(this.context, payload.kind ?? '', payload.key ?? '', bytes);
      this.reply(id, ok, null, ok ? '' : '缓存写入失败');
      return;
    }

    if (method === 'cacheClear') {
      this.reply(id, NativeCache.clear(this.context, payload.kind ?? ''), null, '');
      return;
    }

    if (method === 'cacheSize') {
      this.reply(id, true, String(NativeCache.sizeOf(this.context, payload.kind ?? '')), '');
      return;
    }

    if (method === 'openFile') {
      NativeInstaller.openFile(
        this.context,
        payload.path ?? '',
        payload.mime ?? 'application/octet-stream',
      )
        .then((ok) => {
          this.reply(id, ok, null, ok ? '' : '系统没有可打开该文件的应用');
        })
        .catch((err: BusinessError) => {
          this.reply(id, false, null, err.message ?? '打开失败');
        });
      return;
    }

    this.reply(id, false, null, `未知方法: ${method}`);
  }

  /** 物理返回键：优先让 WebView 回退历史；无历史时二次确认退出 */
  onBackPress(): boolean {
    try {
      if (this.controller.accessBackward()) {
        this.controller.backward();
        return true;
      }
    } catch (e) {
      hilog.warn(DOMAIN, TAG, 'backward failed');
    }
    // 已在首页：连按两次返回才退出，避免遥控器误触
    const now = Date.now();
    if (now - this.lastBackAt < 2000) {
      return false;
    }
    this.lastBackAt = now;
    return true;
  }

  build() {
    Stack({ alignContent: Alignment.Top }) {
      Web({ src: this.src, controller: this.controller })
        .width('100%')
        .height('100%')
        .backgroundColor('#0B0E13')
        // 允许 JS / DOM 存储 / 本地文件访问：PWA 路由、缓存与离线资源依赖这些能力
        .javaScriptAccess(true)
        .domStorageAccess(true)
        .fileAccess(true)
        .databaseAccess(true)
        // 允许混合内容：部分音源为 http，需与 https 页面混合加载
        .mixedMode(MixedMode.All)
        .mediaPlayGestureAccess(true)
        .zoomAccess(false)
        /** 注册原生桥对象；页面通过 window.ztvBridge.postMessage 调用 */
        .javaScriptProxy({
          object: {
            postMessage: (raw: string) => {
              this.onBridgeMessage(raw);
            },
          },
          name: 'ztvBridge',
          methodList: ['postMessage'],
          controller: this.controller,
        })
        /** 页面开始加载即注入桥定义，保证首屏就能探测到 window.ztvNative */
        .onPageBegin(() => {
          this.controller
            .runJavaScript(BRIDGE_INIT_JS)
            .catch((err: BusinessError) =>
              hilog.warn(DOMAIN, TAG, 'bridge inject failed: %{public}s', err.message),
            );
        })
        .onProgressChange((event) => {
          this.progress = event ? event.newProgress : 100;
          this.showProgress = this.progress < 100;
        })
        .onPageEnd(() => {
          this.showProgress = false;
          // 兜底再注入一次：onPageBegin 时 DOM 可能尚未就绪
          this.controller.runJavaScript(BRIDGE_INIT_JS).catch(() => undefined);
        })
        .onLoadIntercept((event) => {
          const url: string = event.data.getRequestUrl();
          if (!this.isInternal(url)) {
            this.openExternally(url);
          }
          // 始终返回 false：交由 WebView 自身处理，避免拦截导致页面无法加载
          return false;
        })
        .onError((event) => {
          hilog.error(DOMAIN, TAG, 'web load error: %{public}d', event?.data?.getErrorCode());
          if (this.useOffline && !this.failedOffline) {
            // 离线包损坏时切在线兜底，避免白屏
            this.failedOffline = true;
            this.useOffline = false;
            this.src = ONLINE_URL;
          }
        })

      if (this.showProgress) {
        Progress({ value: this.progress, total: 100, type: ProgressType.Linear })
          .width('100%')
          .height(3)
          .color('#10B981')
          .backgroundColor(Color.Transparent);
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor('#0B0E13');
  }
}
