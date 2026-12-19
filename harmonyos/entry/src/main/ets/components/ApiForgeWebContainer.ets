import { common, Want } from '@kit.AbilityKit';
import { BusinessError, deviceInfo, pasteboard } from '@kit.BasicServicesKit';
import { fileIo, fileUri, picker } from '@kit.CoreFileKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { webview } from '@kit.ArkWeb';
import nativeCore from 'libapiforge_ohos.so';
import {
  applyWindowTheme,
  consumePendingImportJson,
  ensureDir,
  ensureNativeInitialized,
  getThemeBgColor,
  ohosHostState,
  registerBackHandler,
  removeDirRecursive,
  sanitizeLocalFilename,
  sanitizePathSegment,
  setBackConsumable,
  unregisterBackHandler
} from '../common/OhosHostState';

const DOMAIN = 0x0000;
const TAG = 'ApiForgeWeb';
const APP_ORIGIN = 'https://app.apiforge.local';
const APP_ENTRY_URL = `${APP_ORIGIN}/index.html`;
const MAX_PICKED_FILE_BYTES = 50 * 1024 * 1024;
const MAX_RENDER_RETRIES = 3;
const RENDER_RETRY_WINDOW_MS = 30000;

interface PickFilterSpec {
  name?: string;
  extensions?: Array<string>;
}

interface PickFilesOptions {
  multiple?: boolean;
  directory?: boolean;
  extensions?: Array<string>;
  filters?: Array<PickFilterSpec>;
}

interface PlatformInfoPayload {
  platform: string;
  deviceType: string;
  configDir: string;
  dataDir: string;
  workspaceDir: string;
  cacheDir: string;
  locale: string;
}

interface SimpleAck {
  ok: boolean;
  error?: string;
}

interface PickDialogResult {
  id: string;
  ok: boolean;
  paths?: Array<string>;
  error?: string;
}

interface SaveDialogResult {
  id: string;
  ok: boolean;
  path?: string | null;
  error?: string;
}

function collectSuffixFilters(opts: PickFilesOptions): Array<string> {
  const seen: Set<string> = new Set<string>();
  const out: Array<string> = [];

  const pushExt = (rawExt: string): void => {
    const clean: string = (rawExt || '').trim().toLowerCase();
    if (!clean || clean === '*') {
      return;
    }
    const normalized: string = clean.startsWith('.') ? clean : `.${clean}`;
    if (/^\.[a-z0-9]{1,12}$/.test(normalized) && !seen.has(normalized)) {
      seen.add(normalized);
      out.push(normalized);
    }
  };

  if (opts.extensions && opts.extensions.length > 0) {
    for (let i = 0; i < opts.extensions.length; i++) {
      pushExt(opts.extensions[i]);
    }
  }
  if (opts.filters && opts.filters.length > 0) {
    for (let i = 0; i < opts.filters.length; i++) {
      const exts: Array<string> | undefined = opts.filters[i].extensions;
      if (exts && exts.length > 0) {
        for (let j = 0; j < exts.length; j++) {
          pushExt(exts[j]);
        }
      }
    }
  }
  return out;
}

class OhosBridgeProxy {
  private clientId: string;
  private onThemeChanged: (theme: string) => void;

  constructor(clientId: string, onThemeChanged: (theme: string) => void) {
    this.clientId = clientId;
    this.onThemeChanged = onThemeChanged;
  }

  private getContext(): common.UIAbilityContext | undefined {
    return ohosHostState.mainContext;
  }

  private emitDialogEvent(payloadJson: string): void {
    try {
      nativeCore.emitClientEvent(this.clientId, 'ohos-dialog-result', payloadJson);
    } catch {
      // Ignore event emission error when shutting down
    }
  }

  startCommand(requestId: string, cmd: string, payloadJson: string): string {
    try {
      return nativeCore.startCommand(this.clientId, requestId, cmd, payloadJson);
    } catch (err) {
      const errAck: SimpleAck = { ok: false, error: String(err) };
      return JSON.stringify(errAck);
    }
  }

  invokeCommand(cmd: string, payloadJson: string): string {
    try {
      return nativeCore.invokeCommand(cmd, payloadJson);
    } catch (err) {
      const errAck: SimpleAck = { ok: false, error: String(err) };
      return JSON.stringify(errAck);
    }
  }

  pollEvents(): string {
    try {
      return nativeCore.pollEventsFor(this.clientId);
    } catch {
      return '[]';
    }
  }

  getPlatformInfo(): string {
    const info: PlatformInfoPayload = {
      platform: 'harmonyos',
      deviceType: deviceInfo.deviceType || 'default',
      configDir: ohosHostState.configDir,
      dataDir: ohosHostState.dataDir,
      workspaceDir: ohosHostState.workspaceDir,
      cacheDir: ohosHostState.cacheDir,
      locale: ohosHostState.locale
    };
    return JSON.stringify(info);
  }

  setWindowTheme(theme: string): void {
    const normalized: string = (theme === 'dark' || theme === 'eyecare') ? theme : 'light';
    this.onThemeChanged(normalized);
    applyWindowTheme(ohosHostState.mainWindow, normalized);
  }

  copyText(text: string): boolean {
    try {
      const pasteData: pasteboard.PasteData = pasteboard.createData(
        pasteboard.MIMETYPE_TEXT_PLAIN,
        text
      );
      const sysPasteboard: pasteboard.SystemPasteboard = pasteboard.getSystemPasteboard();
      sysPasteboard.setData(pasteData).catch(() => {
        // Ignore async pasteboard write error
      });
      return true;
    } catch {
      return false;
    }
  }

  openUrl(url: string): boolean {
    const clean: string = (url || '').trim();
    if (!clean || /[\u0000-\u001f\u007f\s]/.test(clean)) {
      return false;
    }
    if (!/^https?:\/\//i.test(clean)) {
      return false;
    }
    const ctx: common.UIAbilityContext | undefined = this.getContext();
    if (!ctx) {
      return false;
    }
    try {
      const wantInfo: Want = {
        action: 'ohos.want.action.viewData',
        entities: ['entity.system.browsable'],
        uri: clean
      };
      ctx.startAbility(wantInfo).catch(() => {
        // Ignore browser launch errors
      });
      return true;
    } catch {
      return false;
    }
  }

  setCanConsumeBack(canConsume: boolean): void {
    setBackConsumable(canConsume);
  }

  takePendingImportText(): string {
    return consumePendingImportJson();
  }

  startPickFiles(requestId: string, optionsJson: string): string {
    const ctx: common.UIAbilityContext | undefined = this.getContext();
    if (!ctx) {
      const errAck: SimpleAck = { ok: false, error: 'UIAbilityContext unavailable' };
      return JSON.stringify(errAck);
    }
    try {
      let opts: PickFilesOptions = {};
      if (optionsJson) {
        opts = JSON.parse(optionsJson) as PickFilesOptions;
      }
      const directoryMode: boolean = Boolean(opts.directory);
      const multipleMode: boolean = opts.multiple !== undefined ? Boolean(opts.multiple) : !directoryMode;
      const docOpts: picker.DocumentSelectOptions = new picker.DocumentSelectOptions();
      docOpts.maxSelectNumber = directoryMode ? 1 : (multipleMode ? 32 : 1);

      if (directoryMode) {
        try {
          docOpts.selectMode = picker.DocumentSelectMode.FOLDER;
        } catch {
          // Fallback if device restricts folder select mode
        }
      } else {
        try {
          docOpts.selectMode = picker.DocumentSelectMode.FILE;
        } catch {
          // Fallback if selectMode property is unsupported
        }
        const suffixFilters: Array<string> = collectSuffixFilters(opts);
        if (suffixFilters.length > 0) {
          docOpts.fileSuffixFilters = suffixFilters;
        }
      }

      const viewPicker: picker.DocumentViewPicker = new picker.DocumentViewPicker(ctx);
      viewPicker.select(docOpts)
        .then((uris: Array<string>) => {
          if (!uris || uris.length === 0) {
            const emptyRes: PickDialogResult = { id: requestId, ok: true, paths: [] };
            this.emitDialogEvent(JSON.stringify(emptyRes));
            return;
          }

          if (directoryMode) {
            let resolvedDir: string = '';
            try {
              const parsedUri: fileUri.FileUri = new fileUri.FileUri(uris[0]);
              if (parsedUri.path && fileIo.accessSync(parsedUri.path)) {
                const st: fileIo.Stat = fileIo.statSync(parsedUri.path);
                if (st.isDirectory()) {
                  resolvedDir = parsedUri.path;
                }
              }
            } catch {
              // Fall back to sandbox workspace directory if external folder path is restricted
            }
            const finalDir: string = resolvedDir || ohosHostState.workspaceDir;
            ensureDir(finalDir);
            const dirRes: PickDialogResult = { id: requestId, ok: true, paths: [finalDir] };
            this.emitDialogEvent(JSON.stringify(dirRes));
            return;
          }

          const pickedRoot: string = `${ohosHostState.cacheDir}/picked`;
          const safeReqId: string = sanitizePathSegment(requestId, `pick_${Date.now()}`);
          const stageDir: string = `${pickedRoot}/${safeReqId}`;
          ensureDir(pickedRoot);
          ensureDir(stageDir);

          const localPaths: Array<string> = [];
          for (let i = 0; i < uris.length; i++) {
            const uri: string = uris[i];
            const safeName: string = sanitizeLocalFilename(uri, `file_${i}`);
            const destPath: string = `${stageDir}/${i}_${safeName}`;
            let srcFile: fileIo.File | undefined = undefined;
            try {
              srcFile = fileIo.openSync(uri, fileIo.OpenMode.READ_ONLY);
              const st: fileIo.Stat = fileIo.statSync(srcFile.fd);
              if (!st.isFile()) {
                removeDirRecursive(stageDir);
                const invalidRes: PickDialogResult = {
                  id: requestId,
                  ok: false,
                  error: 'Selected entry is not a regular file'
                };
                this.emitDialogEvent(JSON.stringify(invalidRes));
                return;
              }
              if (st.size > MAX_PICKED_FILE_BYTES) {
                removeDirRecursive(stageDir);
                const capRes: PickDialogResult = {
                  id: requestId,
                  ok: false,
                  error: 'Selected file exceeds the 50 MiB upload size limit'
                };
                this.emitDialogEvent(JSON.stringify(capRes));
                return;
              }
              fileIo.copyFileSync(srcFile.fd, destPath);
              localPaths.push(destPath);
            } catch (copyErr) {
              removeDirRecursive(stageDir);
              const failRes: PickDialogResult = {
                id: requestId,
                ok: false,
                error: `Failed to stage selected file: ${String(copyErr)}`
              };
              this.emitDialogEvent(JSON.stringify(failRes));
              return;
            } finally {
              if (srcFile !== undefined) {
                try {
                  fileIo.closeSync(srcFile);
                } catch {
                  // Ignore close error
                }
              }
            }
          }

          const okRes: PickDialogResult = { id: requestId, ok: true, paths: localPaths };
          this.emitDialogEvent(JSON.stringify(okRes));
        })
        .catch((err: BusinessError) => {
          const failRes: PickDialogResult = {
            id: requestId,
            ok: false,
            error: err?.message || `DocumentViewPicker failed (${err?.code ?? -1})`
          };
          this.emitDialogEvent(JSON.stringify(failRes));
        });

      const ack: SimpleAck = { ok: true };
      return JSON.stringify(ack);
    } catch (err) {
      const errAck: SimpleAck = { ok: false, error: String(err) };
      return JSON.stringify(errAck);
    }
  }

  startPickSaveText(requestId: string, defaultName: string, content: string): string {
    const ctx: common.UIAbilityContext | undefined = this.getContext();
    if (!ctx) {
      const errAck: SimpleAck = { ok: false, error: 'UIAbilityContext unavailable' };
      return JSON.stringify(errAck);
    }
    try {
      const cleanName: string = sanitizeLocalFilename(defaultName || 'export.txt', 'export.txt');
      const saveOpts: picker.DocumentSaveOptions = new picker.DocumentSaveOptions();
      saveOpts.newFileNames = [cleanName];
      const dotIdx: number = cleanName.lastIndexOf('.');
      if (dotIdx > 0 && dotIdx < cleanName.length - 1) {
        const ext: string = cleanName.slice(dotIdx).toLowerCase();
        if (/^\.[a-z0-9]{1,10}$/.test(ext)) {
          saveOpts.fileSuffixChoices = [ext];
        }
      }

      const viewPicker: picker.DocumentViewPicker = new picker.DocumentViewPicker(ctx);
      viewPicker.save(saveOpts)
        .then((uris: Array<string>) => {
          if (!uris || uris.length === 0) {
            const cancelled: SaveDialogResult = { id: requestId, ok: true, path: null };
            this.emitDialogEvent(JSON.stringify(cancelled));
            return;
          }
          const targetUri: string = uris[0];
          let outFile: fileIo.File | undefined = undefined;
          try {
            try {
              outFile = fileIo.openSync(
                targetUri,
                fileIo.OpenMode.READ_WRITE | fileIo.OpenMode.TRUNC
              );
            } catch {
              outFile = fileIo.openSync(targetUri, fileIo.OpenMode.READ_WRITE);
              try {
                fileIo.truncateSync(outFile.fd, 0);
              } catch {
                // Some document providers do not support explicit truncate
              }
            }
            fileIo.writeSync(outFile.fd, content || '');
            const okRes: SaveDialogResult = { id: requestId, ok: true, path: targetUri };
            this.emitDialogEvent(JSON.stringify(okRes));
          } catch (writeErr) {
            const failRes: SaveDialogResult = {
              id: requestId,
              ok: false,
              error: `Failed to write exported file: ${String(writeErr)}`
            };
            this.emitDialogEvent(JSON.stringify(failRes));
          } finally {
            if (outFile !== undefined) {
              try {
                fileIo.closeSync(outFile);
              } catch {
                // Ignore close error
              }
            }
          }
        })
        .catch((err: BusinessError) => {
          const failRes: SaveDialogResult = {
            id: requestId,
            ok: false,
            error: err?.message || `DocumentViewPicker.save failed (${err?.code ?? -1})`
          };
          this.emitDialogEvent(JSON.stringify(failRes));
        });

      const ack: SimpleAck = { ok: true };
      return JSON.stringify(ack);
    } catch (err) {
      const errAck: SimpleAck = { ok: false, error: String(err) };
      return JSON.stringify(errAck);
    }
  }
}

@Component
export struct ApiForgeWebContainer {
  @State private pageBgColor: string = getThemeBgColor(ohosHostState.currentTheme);
  @State private pageReady: boolean = false;
  @State private renderCrashed: boolean = false;
  private controller: webview.WebviewController = new webview.WebviewController();
  private bridgeProxy: OhosBridgeProxy | undefined = undefined;
  private readyTimer: number = -1;
  private renderRetryTimestamps: Array<number> = [];

  aboutToAppear(): void {
    const ctx: common.UIAbilityContext | undefined =
      ohosHostState.mainContext ??
      (this.getUIContext().getHostContext() as common.UIAbilityContext | undefined);
    if (ctx) {
      ensureNativeInitialized(ctx);
    }
    webview.WebviewController.setWebDebuggingAccess(false);
    try {
      nativeCore.registerClient('main');
    } catch {
      // Ignore duplicate registration
    }
    registerBackHandler(this.controller);
    this.bridgeProxy = new OhosBridgeProxy('main', (theme: string) => {
      this.pageBgColor = getThemeBgColor(theme);
    });
    this.armReadyTimer();
  }

  aboutToDisappear(): void {
    this.clearReadyTimer();
    unregisterBackHandler();
    try {
      nativeCore.unregisterClient('main');
    } catch {
      // Ignore unregister failure
    }
    try {
      this.controller.deleteJavaScriptRegister('__APIFORGE_OHOS__');
    } catch {
      // Ignore cleanup failure
    }
  }

  private armReadyTimer(): void {
    this.clearReadyTimer();
    this.readyTimer = setTimeout(() => {
      this.pageReady = true;
    }, 3500);
  }

  private clearReadyTimer(): void {
    if (this.readyTimer !== -1) {
      clearTimeout(this.readyTimer);
      this.readyTimer = -1;
    }
  }

  private markPageReady(): void {
    this.clearReadyTimer();
    if (!this.pageReady) {
      this.pageReady = true;
    }
  }

  private recoverFromCrash(): void {
    this.renderRetryTimestamps = [];
    this.controller = new webview.WebviewController();
    registerBackHandler(this.controller);
    this.renderCrashed = false;
    this.pageReady = false;
    this.armReadyTimer();
  }

  private isAppOriginUrl(url: string): boolean {
    return (
      url === APP_ORIGIN ||
      url.startsWith(`${APP_ORIGIN}/`) ||
      url.startsWith(`${APP_ORIGIN}?`) ||
      url.startsWith(`${APP_ORIGIN}#`)
    );
  }

  private resolveRawFilePath(requestUrl: string): string | null {
    if (!this.isAppOriginUrl(requestUrl)) {
      return null;
    }
    let rel: string = requestUrl.slice(APP_ORIGIN.length);
    const hashIdx: number = rel.indexOf('#');
    if (hashIdx >= 0) {
      rel = rel.slice(0, hashIdx);
    }
    const queryIdx: number = rel.indexOf('?');
    if (queryIdx >= 0) {
      rel = rel.slice(0, queryIdx);
    }
    rel = rel.replace(/^\/+/, '');
    if (rel.includes('..') || rel.includes('\\') || rel.includes('\0')) {
      return '';
    }
    try {
      rel = decodeURIComponent(rel);
    } catch {
      // Preserve raw path
    }
    if (rel.includes('..') || rel.includes('\\') || rel.includes('\0')) {
      return '';
    }
    if (!rel || rel.endsWith('/')) {
      rel = `${rel}index.html`;
    }
    const parts: Array<string> = rel.split('/');
    for (let i = 0; i < parts.length; i++) {
      if (parts[i] === '..' || parts[i] === '.') {
        return '';
      }
    }
    return `web/${rel}`;
  }

  private getMimeType(rawPath: string): string {
    const lower: string = rawPath.toLowerCase();
    if (lower.endsWith('.html') || lower.endsWith('.htm')) return 'text/html';
    if (lower.endsWith('.js') || lower.endsWith('.mjs')) return 'application/javascript';
    if (lower.endsWith('.css')) return 'text/css';
    if (lower.endsWith('.json')) return 'application/json';
    if (lower.endsWith('.svg')) return 'image/svg+xml';
    if (lower.endsWith('.png')) return 'image/png';
    if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
    if (lower.endsWith('.webp')) return 'image/webp';
    if (lower.endsWith('.gif')) return 'image/gif';
    if (lower.endsWith('.ico')) return 'image/x-icon';
    if (lower.endsWith('.woff2')) return 'font/woff2';
    if (lower.endsWith('.woff')) return 'font/woff';
    if (lower.endsWith('.ttf')) return 'font/ttf';
    return 'application/octet-stream';
  }

  private isTextMime(mime: string): boolean {
    return (
      mime.startsWith('text/') ||
      mime === 'application/javascript' ||
      mime === 'application/json' ||
      mime === 'image/svg+xml'
    );
  }

  private buildStatusResponse(code: number, reason: string, body: string): WebResourceResponse {
    const response: WebResourceResponse = new WebResourceResponse();
    response.setResponseData(body);
    response.setResponseMimeType('text/plain');
    response.setResponseEncoding('utf-8');
    response.setResponseCode(code);
    response.setReasonMessage(reason);
    response.setResponseHeader([
      { headerKey: 'X-Content-Type-Options', headerValue: 'nosniff' }
    ]);
    response.setResponseIsReady(true);
    return response;
  }

  private serveRawAsset(rawPath: string): WebResourceResponse {
    if (!rawPath) {
      return this.buildStatusResponse(403, 'Forbidden', 'Forbidden');
    }
    const ctx: common.UIAbilityContext | undefined =
      ohosHostState.mainContext ??
      (this.getUIContext().getHostContext() as common.UIAbilityContext | undefined);
    if (!ctx) {
      return this.buildStatusResponse(500, 'Internal Error', 'Context unavailable');
    }

    let effectivePath: string = rawPath;
    let bytes: Uint8Array;
    try {
      bytes = ctx.resourceManager.getRawFileContentSync(effectivePath);
    } catch {
      const lastSeg: string = effectivePath.split('/').pop() ?? '';
      if (!lastSeg.includes('.')) {
        effectivePath = 'web/index.html';
        try {
          bytes = ctx.resourceManager.getRawFileContentSync(effectivePath);
        } catch {
          return this.buildStatusResponse(404, 'Not Found', 'Not Found');
        }
      } else {
        hilog.warn(DOMAIN, TAG, 'Local rawfile not found: %{public}s', effectivePath);
        return this.buildStatusResponse(404, 'Not Found', 'Not Found');
      }
    }

    const buffer: ArrayBuffer = bytes.buffer.slice(
      bytes.byteOffset,
      bytes.byteOffset + bytes.byteLength
    );
    const mime: string = this.getMimeType(effectivePath);
    const cacheHeader: string = effectivePath.startsWith('web/assets/')
      ? 'public, max-age=31536000, immutable'
      : 'no-cache';

    const response: WebResourceResponse = new WebResourceResponse();
    response.setResponseData(buffer);
    response.setResponseMimeType(mime);
    response.setResponseEncoding(this.isTextMime(mime) ? 'utf-8' : '');
    response.setResponseCode(200);
    response.setReasonMessage('OK');
    response.setResponseHeader([
      { headerKey: 'Access-Control-Allow-Origin', headerValue: APP_ORIGIN },
      { headerKey: 'X-Content-Type-Options', headerValue: 'nosniff' },
      { headerKey: 'Cache-Control', headerValue: cacheHeader }
    ]);
    response.setResponseIsReady(true);
    return response;
  }

  private getOverlayTextColor(): string {
    return ohosHostState.currentTheme === 'dark' ? '#F1F5F9' : '#0F172A';
  }

  private getOverlaySubTextColor(): string {
    return ohosHostState.currentTheme === 'dark' ? '#94A3B8' : '#64748B';
  }

  build() {
    Column() {
      if (this.renderCrashed) {
        Column({ space: 12 }) {
          Text('ApiForge')
            .fontSize(18)
            .fontWeight(FontWeight.Bold)
            .fontColor(this.getOverlayTextColor())
          Text(
            ohosHostState.locale.toLowerCase().startsWith('zh')
              ? '工作台界面进程异常中断，请点击重新加载。'
              : 'Workspace renderer was interrupted. Tap below to reload.'
          )
            .fontSize(13.5)
            .fontColor(this.getOverlaySubTextColor())
          Button(ohosHostState.locale.toLowerCase().startsWith('zh') ? '重新加载' : 'Reload')
            .type(ButtonType.Normal)
            .height(38)
            .borderRadius(8)
            .backgroundColor('#0F62FE')
            .fontColor('#FFFFFF')
            .fontSize(13.5)
            .padding({ left: 20, right: 20 })
            .onClick(() => {
              this.recoverFromCrash();
            })
        }
        .width('100%')
        .height('100%')
        .justifyContent(FlexAlign.Center)
        .alignItems(HorizontalAlign.Center)
        .padding(24)
        .backgroundColor(this.pageBgColor)
      } else if (this.bridgeProxy) {
        Stack() {
          Web({
            src: APP_ENTRY_URL,
            controller: this.controller
          })
            .width('100%')
            .height('100%')
            .backgroundColor(this.pageBgColor)
            .javaScriptAccess(true)
            .domStorageAccess(true)
            .databaseAccess(true)
            .geolocationAccess(false)
            .fileAccess(false)
            .imageAccess(true)
            .zoomAccess(false)
            .multiWindowAccess(false)
            .mixedMode(MixedMode.None)
            .keyboardAvoidMode(WebKeyboardAvoidMode.RESIZE_CONTENT)
            .onInterceptRequest((event) => {
              const requestUrl: string = event?.request?.getRequestUrl() ?? '';
              const rawPath: string | null = this.resolveRawFilePath(requestUrl);
              if (rawPath !== null) {
                return this.serveRawAsset(rawPath);
              }
              return null;
            })
            .onLoadIntercept((event) => {
              const req = event?.data;
              const url: string = req?.getRequestUrl() ?? '';
              if (!url) {
                return false;
              }
              if (
                this.isAppOriginUrl(url) ||
                url === 'about:blank' ||
                url.startsWith('blob:') ||
                url.startsWith('data:')
              ) {
                return false;
              }
              const isMain: boolean = req ? req.isMainFrame() : true;
              if (isMain && /^https?:\/\//i.test(url)) {
                this.bridgeProxy?.openUrl(url);
                return true;
              }
              return false;
            })
            .onFirstContentfulPaint(() => {
              this.markPageReady();
            })
            .onPageEnd(() => {
              this.markPageReady();
            })
            .onErrorReceive((event) => {
              const errInfo: string = event?.error?.getErrorInfo() ?? '';
              hilog.warn(DOMAIN, TAG, 'Page load error: %{private}s', errInfo);
              this.markPageReady();
            })
            .onRenderExited((event) => {
              const now: number = Date.now();
              this.renderRetryTimestamps = this.renderRetryTimestamps.filter(
                (ts: number) => now - ts < RENDER_RETRY_WINDOW_MS
              );
              this.renderRetryTimestamps.push(now);
              hilog.error(
                DOMAIN,
                TAG,
                'Web render exited (reason=%{public}d, retries=%{public}d)',
                event?.renderExitReason ?? -1,
                this.renderRetryTimestamps.length
              );
              if (this.renderRetryTimestamps.length > MAX_RENDER_RETRIES) {
                this.renderCrashed = true;
                return;
              }
              try {
                this.controller.loadUrl(APP_ENTRY_URL);
              } catch {
                try {
                  this.controller.refresh();
                } catch {
                  this.renderCrashed = true;
                }
              }
            })
            .javaScriptProxy({
              object: this.bridgeProxy,
              name: '__APIFORGE_OHOS__',
              methodList: [
                'startCommand',
                'invokeCommand',
                'pollEvents',
                'getPlatformInfo',
                'setWindowTheme',
                'copyText',
                'openUrl',
                'setCanConsumeBack',
                'takePendingImportText',
                'startPickFiles',
                'startPickSaveText'
              ],
              controller: this.controller
            })
            .onShowFileSelector((event): boolean => {
              if (!event) {
                return false;
              }
              const ctx: common.UIAbilityContext | undefined =
                ohosHostState.mainContext ??
                (this.getUIContext().getHostContext() as common.UIAbilityContext | undefined);
              if (!ctx) {
                event.result.handleFileList([]);
                return true;
              }
              const mode: FileSelectorMode = event.fileSelector.getMode();
              const docOpts: picker.DocumentSelectOptions = new picker.DocumentSelectOptions();
              try {
                docOpts.selectMode = picker.DocumentSelectMode.FILE;
              } catch {
                // Fallback if selectMode property is unsupported
              }
              docOpts.maxSelectNumber = mode === FileSelectorMode.FileOpenMultipleMode ? 32 : 1;
              try {
                const acceptTypes: Array<string> = event.fileSelector.getAcceptType();
                if (acceptTypes && acceptTypes.length > 0) {
                  const suffixFilters: Array<string> = [];
                  for (let i = 0; i < acceptTypes.length; i++) {
                    const item: string = (acceptTypes[i] || '').trim().toLowerCase();
                    if (item.startsWith('.') && /^\.[a-z0-9]{1,12}$/.test(item)) {
                      suffixFilters.push(item);
                    }
                  }
                  if (suffixFilters.length > 0) {
                    docOpts.fileSuffixFilters = suffixFilters;
                  }
                }
              } catch {
                // Ignore if accept types are unavailable
              }
              const viewPicker: picker.DocumentViewPicker = new picker.DocumentViewPicker(ctx);
              viewPicker.select(docOpts)
                .then((uris: Array<string>) => {
                  event.result.handleFileList(uris || []);
                })
                .catch(() => {
                  event.result.handleFileList([]);
                });
              return true;
            })

          if (!this.pageReady) {
            Column({ space: 12 }) {
              LoadingProgress()
                .width(36)
                .height(36)
                .color('#0F62FE')
              Text('ApiForge')
                .fontSize(16)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.getOverlayTextColor())
            }
            .width('100%')
            .height('100%')
            .justifyContent(FlexAlign.Center)
            .alignItems(HorizontalAlign.Center)
            .backgroundColor(this.pageBgColor)
          }
        }
        .width('100%')
        .height('100%')
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.pageBgColor)
  }
}
