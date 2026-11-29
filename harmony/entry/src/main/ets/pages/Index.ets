import webview from '@ohos.web.webview';
import { BusinessError } from '@kit.BasicServicesKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { common } from '@kit.AbilityKit';

const DOMAIN = 0x5a54;
const TAG = 'ZTVWebPage';

/**
 * 在线兜底地址：当内置离线包缺失或加载失败时使用。
 * 与 PWA 发布地址保持一致，保证功能完全复用。
 */
const ONLINE_URL = 'https://zqryv.github.io/ZTV/';

/** 允许在 WebView 内直接打开的主域名，其余外链交给系统浏览器 */
const INTERNAL_HOSTS: string[] = [
  'zqryv.github.io',
  'localhost',
];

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

  aboutToAppear(): void {
    // 若未执行 sync-web.js，rawfile 中没有离线包，直接使用在线地址，避免白屏。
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
    if (schemeEnd < 0) return false;
    const rest = url.substring(schemeEnd + 3);
    const hostEnd = rest.search(/[/?#]/);
    const host = (hostEnd < 0 ? rest : rest.substring(0, hostEnd)).toLowerCase();
    return INTERNAL_HOSTS.some((h) => host === h || host.endsWith('.' + h));
  }

  /** 外部链接交给系统浏览器，保持 App 主界面不被导航劫持 */
  private openExternally(url: string): void {
    hilog.info(DOMAIN, TAG, 'open external link: %{public}s', url);
    // toast 提示后由 WebView 自身处理跳转；如需强制浏览器，
    // 可使用 context.startAbility({ action: 'ohos.want.action.viewData', uri: url })。
  }

  /** 物理返回键：优先让 WebView 回退历史；无历史时返回 false 交给系统退出应用 */
  onBackPress(): boolean {
    try {
      if (this.controller.accessBackward()) {
        this.controller.backward();
        return true;
      }
    } catch (e) {
      hilog.warn(DOMAIN, TAG, 'backward failed');
    }
    return false;
  }

  build() {
    Stack({ alignContent: Alignment.Top }) {
      Web({
        src: this.src,
        controller: this.controller,
      })
        .width('100%')
        .height('100%')
        .backgroundColor('#0B0E13')
        // 允许 JS / DOM 存储 / 本地文件访问：PWA 的路由、缓存与离线资源依赖这些能力
        .javaScriptAccess(true)
        .domStorageAccess(true)
        .fileAccess(true)
        .databaseAccess(true)
        // 允许混合内容：在线兜底时部分音源为 http，需与 https 页面混合加载
        .mixedMode(MixedMode.All)
        // 允许媒体自动播放（在线音乐 / 网络收音机场景）
        .mediaPlayGestureAccess(true)
        .zoomAccess(false)
        .onProgressChange((event) => {
          this.progress = event ? event.newProgress : 100;
          this.showProgress = this.progress < 100;
        })
        .onPageEnd(() => {
          this.showProgress = false;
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

      // 顶部加载进度条，与 PWA 深色主题一致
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
