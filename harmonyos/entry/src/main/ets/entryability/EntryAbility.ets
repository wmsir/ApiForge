import { AbilityConstant, UIAbility, Want } from '@kit.AbilityKit';
import { display, KeyboardAvoidMode, window } from '@kit.ArkUI';
import { deviceInfo } from '@kit.BasicServicesKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import nativeCore from 'libapiforge_ohos.so';
import {
  applyWindowTheme,
  ensureNativeInitialized,
  ohosHostState,
  shutdownNativeRuntime,
  stageIncomingImportUri
} from '../common/OhosHostState';

const DOMAIN = 0x0000;
const TAG = 'ApiForgeAbility';

export default class EntryAbility extends UIAbility {
  onCreate(want: Want, _launchParam: AbilityConstant.LaunchParam): void {
    ensureNativeInitialized(this.context);
    if (want.uri) {
      stageIncomingImportUri(want.uri);
    }
    hilog.info(DOMAIN, TAG, 'EntryAbility onCreate (deviceType=%{public}s)', deviceInfo.deviceType);
  }

  onNewWant(want: Want, _launchParam: AbilityConstant.LaunchParam): void {
    ensureNativeInitialized(this.context);
    if (want.uri) {
      const payload: string = stageIncomingImportUri(want.uri);
      if (payload) {
        try {
          nativeCore.emitClientEvent('main', 'apiforge://launch-import', payload);
        } catch (err) {
          hilog.warn(DOMAIN, TAG, 'Failed to emit launch-import event: %{private}s', String(err));
        }
      }
    }
  }

  onWindowStageCreate(windowStage: window.WindowStage): void {
    ensureNativeInitialized(this.context);

    windowStage.getMainWindow().then((win: window.Window) => {
      ohosHostState.mainWindow = win;
      try {
        win.setWindowLayoutFullScreen(false).catch(() => {});
        applyWindowTheme(win, ohosHostState.currentTheme);
        if (deviceInfo.deviceType === '2in1' || deviceInfo.deviceType === 'tablet') {
          win.setWindowTitle('ApiForge').catch(() => {});
        }
        if (deviceInfo.deviceType === '2in1') {
          let targetW: number = 1360;
          let targetH: number = 860;
          try {
            const disp: display.Display = display.getDefaultDisplaySync();
            const density: number = disp.densityPixels > 0 ? disp.densityPixels : 1;
            const maxW: number = Math.floor(disp.width * 0.92);
            const maxH: number = Math.floor(disp.height * 0.90);
            const scaledW: number = Math.round(1360 * density);
            const scaledH: number = Math.round(860 * density);
            targetW = maxW > 0 ? Math.min(scaledW, maxW) : scaledW;
            targetH = maxH > 0 ? Math.min(scaledH, maxH) : scaledH;
          } catch {
            // Fall back to logical 1360x860 dimensions
          }
          win.resize(targetW, targetH).catch(() => {});
        }
      } catch {
        // Ignore on devices restricting window customization
      }
    }).catch(() => {});

    windowStage.loadContent('pages/Index', (err) => {
      if (err && err.code) {
        hilog.error(DOMAIN, TAG, 'Failed to load Index: %{public}d', err.code);
        return;
      }
      try {
        const mainWin: window.Window = windowStage.getMainWindowSync();
        ohosHostState.mainWindow = mainWin;
        mainWin.getUIContext().setKeyboardAvoidMode(KeyboardAvoidMode.RESIZE);
        applyWindowTheme(mainWin, ohosHostState.currentTheme);
      } catch {
        // Ignore if unsupported on current window mode
      }
    });
  }

  onDestroy(): void {
    shutdownNativeRuntime();
    hilog.info(DOMAIN, TAG, 'EntryAbility onDestroy');
  }
}
