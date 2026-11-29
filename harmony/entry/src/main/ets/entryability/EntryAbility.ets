import { UIAbility, Want, AbilityConstant } from '@kit.AbilityKit';
import { window } from '@kit.ArkUI';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { BusinessError } from '@kit.BasicServicesKit';

const DOMAIN = 0x5a54; // 'ZT'
const TAG = 'ZTVEntryAbility';

/**
 * ZTV 鸿蒙原生入口。
 * 采用「原生 ArkTS 壳 + Web 组件」混合架构：本 Ability 只负责窗口与应用生命周期，
 * 全部业务界面由 pages/Index.ets 中的 Web 组件复用现有 Expo Web / PWA 产物渲染。
 */
export default class EntryAbility extends UIAbility {
  onCreate(want: Want, launchParam: AbilityConstant.LaunchParam): void {
    hilog.info(DOMAIN, TAG, 'onCreate');
  }

  onDestroy(): void {
    hilog.info(DOMAIN, TAG, 'onDestroy');
  }

  onWindowStageCreate(windowStage: window.WindowStage): void {
    hilog.info(DOMAIN, TAG, 'onWindowStageCreate');

    // 沉浸式全屏：状态栏 / 导航栏与 PWA 深色主题 (#0B0E13) 融为一体
    try {
      const mainWindow = windowStage.getMainWindowSync();
      mainWindow.setWindowLayoutFullScreen(true);
      mainWindow.setWindowBackgroundColor('#0B0E13');
      // 横竖屏自适应（与 app.json5 的 orientation 一致）
      mainWindow.setPreferredOrientation(window.Orientation.AUTO_ROTATION_RESTRICTED);
    } catch (err) {
      const e = err as BusinessError;
      hilog.warn(DOMAIN, TAG, 'window setup failed: %{public}d %{public}s', e.code, e.message);
    }

    windowStage.loadContent('pages/Index', (err: BusinessError) => {
      if (err.code) {
        hilog.error(DOMAIN, TAG, 'loadContent failed: %{public}d %{public}s', err.code, err.message);
        return;
      }
      hilog.info(DOMAIN, TAG, 'loadContent success');
    });
  }

  onWindowStageDestroy(): void {
    hilog.info(DOMAIN, TAG, 'onWindowStageDestroy');
  }

  onForeground(): void {
    hilog.info(DOMAIN, TAG, 'onForeground');
  }

  onBackground(): void {
    hilog.info(DOMAIN, TAG, 'onBackground');
  }
}
