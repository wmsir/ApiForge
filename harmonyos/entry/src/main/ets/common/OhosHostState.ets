import { common } from '@kit.AbilityKit';
import { util } from '@kit.ArkTS';
import { window } from '@kit.ArkUI';
import { fileIo } from '@kit.CoreFileKit';
import { webview } from '@kit.ArkWeb';
import { i18n } from '@kit.LocalizationKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import nativeCore from 'libapiforge_ohos.so';

const DOMAIN = 0x0000;
const TAG = 'ApiForgeHostState';
const MAX_INCOMING_IMPORT_BYTES: number = 2 * 1024 * 1024;

interface InitRuntimeResponse {
  ok?: boolean;
  error?: string;
}

interface IncomingImportPayload {
  fileName: string;
  content: string;
}

class ApiForgeHostStateStore {
  mainContext: common.UIAbilityContext | undefined = undefined;
  mainWindow: window.Window | undefined = undefined;
  configDir: string = '';
  dataDir: string = '';
  workspaceDir: string = '';
  cacheDir: string = '';
  pickedDir: string = '';
  locale: string = 'en';
  initialized: boolean = false;
  currentTheme: string = 'light';
  canConsumeBack: boolean = false;
  pendingImportJson: string = '';
  webController: webview.WebviewController | undefined = undefined;
}

export const ohosHostState: ApiForgeHostStateStore = new ApiForgeHostStateStore();

export function ensureDir(dirPath: string): void {
  if (!dirPath) {
    return;
  }
  try {
    if (!fileIo.accessSync(dirPath)) {
      fileIo.mkdirSync(dirPath, true);
    }
  } catch {
    try {
      fileIo.mkdirSync(dirPath);
    } catch {
      // Directory already exists or parent is unavailable
    }
  }
}

export function removeDirRecursive(dirPath: string): void {
  if (!dirPath) {
    return;
  }
  try {
    if (!fileIo.accessSync(dirPath)) {
      return;
    }
  } catch {
    return;
  }
  try {
    const children: Array<string> = fileIo.listFileSync(dirPath);
    for (let i = 0; i < children.length; i++) {
      const childPath: string = `${dirPath}/${children[i]}`;
      try {
        const st: fileIo.Stat = fileIo.statSync(childPath);
        if (st.isDirectory()) {
          removeDirRecursive(childPath);
        } else {
          fileIo.unlinkSync(childPath);
        }
      } catch {
        // Ignore individual child cleanup failure
      }
    }
    fileIo.rmdirSync(dirPath);
  } catch (err) {
    hilog.warn(DOMAIN, TAG, 'removeDirRecursive skipped: %{private}s', String(err));
  }
}

export function sanitizeLocalFilename(raw: string, fallback: string): string {
  let candidate: string = (raw || '').split('?')[0].split('/').pop() || fallback;
  try {
    candidate = decodeURIComponent(candidate);
  } catch {
    // Keep raw segment if percent decoding fails
  }
  let cleaned: string = candidate.replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '_').trim();
  while (cleaned.includes('..')) {
    cleaned = cleaned.replace('..', '_');
  }
  cleaned = cleaned.replace(/^\.+/, '').slice(0, 120).trim();
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    return fallback;
  }
  return cleaned;
}

export function sanitizePathSegment(raw: string, fallback: string): string {
  const cleaned: string = (raw || '').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 64);
  if (!cleaned || cleaned === '.' || cleaned === '..' || cleaned.includes('..')) {
    return fallback;
  }
  return cleaned;
}

export function detectSystemLocale(): string {
  try {
    const sysLocale: string = i18n.System.getSystemLocale();
    const trimmed: string = (sysLocale || '').trim();
    if (trimmed.length > 0) {
      return trimmed.slice(0, 32);
    }
  } catch {
    // Fall back to system language below
  }
  try {
    const sysLang: string = i18n.System.getSystemLanguage();
    const trimmed: string = (sysLang || '').trim();
    if (trimmed.length > 0) {
      return trimmed.slice(0, 32);
    }
  } catch {
    // Fall back to default locale
  }
  return 'en';
}

export function cleanupPickedCache(): void {
  const baseCache: string = ohosHostState.cacheDir;
  if (!baseCache) {
    return;
  }
  const pickedRoot: string = `${baseCache}/picked`;
  try {
    if (!fileIo.accessSync(pickedRoot)) {
      return;
    }
    const entries: Array<string> = fileIo.listFileSync(pickedRoot);
    for (let i = 0; i < entries.length; i++) {
      const entryPath: string = `${pickedRoot}/${entries[i]}`;
      try {
        const st: fileIo.Stat = fileIo.statSync(entryPath);
        if (st.isDirectory()) {
          removeDirRecursive(entryPath);
        } else {
          fileIo.unlinkSync(entryPath);
        }
      } catch {
        // Ignore individual entry cleanup errors
      }
    }
  } catch (err) {
    hilog.warn(DOMAIN, TAG, 'cleanupPickedCache skipped: %{private}s', String(err));
  }
}

export function ensureNativeInitialized(context: common.UIAbilityContext): boolean {
  ohosHostState.mainContext = context;
  const filesDir: string = context.filesDir;
  const baseCache: string = context.cacheDir;
  const configDir: string = `${filesDir}/config`;
  const dataDir: string = filesDir;
  const workspaceDir: string = `${filesDir}/workspace`;
  const pickedDir: string = `${baseCache}/picked`;

  ensureDir(configDir);
  ensureDir(workspaceDir);
  ensureDir(pickedDir);

  ohosHostState.configDir = configDir;
  ohosHostState.dataDir = dataDir;
  ohosHostState.workspaceDir = workspaceDir;
  ohosHostState.cacheDir = baseCache;
  ohosHostState.pickedDir = pickedDir;

  if (ohosHostState.initialized) {
    return true;
  }

  cleanupPickedCache();
  ensureDir(pickedDir);

  const locale: string = detectSystemLocale();
  ohosHostState.locale = locale;

  try {
    const raw: string = nativeCore.initRuntime(configDir, dataDir, baseCache, locale);
    if (raw && raw.trim().startsWith('{')) {
      const parsed: InitRuntimeResponse = JSON.parse(raw) as InitRuntimeResponse;
      if (parsed.ok === false) {
        hilog.error(DOMAIN, TAG, 'initRuntime returned error: %{private}s', parsed.error || 'unknown');
        return false;
      }
    }
    ohosHostState.initialized = true;
    return true;
  } catch (err) {
    hilog.error(DOMAIN, TAG, 'initRuntime failed: %{private}s', String(err));
    return false;
  }
}

export function shutdownNativeRuntime(): void {
  if (ohosHostState.initialized) {
    try {
      nativeCore.shutdownRuntime();
    } catch (err) {
      hilog.warn(DOMAIN, TAG, 'shutdownRuntime warning: %{private}s', String(err));
    }
    ohosHostState.initialized = false;
  }
  cleanupPickedCache();
  ohosHostState.mainWindow = undefined;
  ohosHostState.webController = undefined;
  ohosHostState.canConsumeBack = false;
  ohosHostState.pendingImportJson = '';
}

export function getThemeBgColor(theme: string): string {
  if (theme === 'dark') {
    return '#0F172A';
  }
  if (theme === 'eyecare') {
    return '#F4F2EA';
  }
  return '#F8FAFC';
}

export function applyWindowTheme(win: window.Window | undefined, theme: string): void {
  const normalized: string = (theme === 'dark' || theme === 'eyecare') ? theme : 'light';
  ohosHostState.currentTheme = normalized;
  if (!win) {
    return;
  }
  const bgColor: string = getThemeBgColor(normalized);
  const isDark: boolean = normalized === 'dark';
  const barBg: string = isDark ? '#0F172A' : (normalized === 'eyecare' ? '#F4F2EA' : '#FFFFFF');
  const barContentColor: string = isDark ? '#F1F5F9' : '#0F172A';
  try {
    win.setWindowBackgroundColor(bgColor);
  } catch {
    // Ignore on devices restricting window background updates
  }
  try {
    const props: window.SystemBarProperties = {
      statusBarColor: barBg,
      navigationBarColor: barBg,
      statusBarContentColor: barContentColor,
      navigationBarContentColor: barContentColor,
      isStatusBarLightIcon: isDark,
      isNavigationBarLightIcon: isDark
    };
    win.setWindowSystemBarProperties(props).catch(() => {
      // Ignore on unsupported desktop bar modes
    });
  } catch {
    // Ignore on unsupported window types
  }
}

export function registerBackHandler(controller: webview.WebviewController): void {
  ohosHostState.webController = controller;
}

export function unregisterBackHandler(): void {
  ohosHostState.canConsumeBack = false;
  ohosHostState.webController = undefined;
}

export function setBackConsumable(canConsume: boolean): void {
  ohosHostState.canConsumeBack = canConsume;
}

export function handleBackPress(): boolean {
  if (!ohosHostState.canConsumeBack || !ohosHostState.webController) {
    return false;
  }
  try {
    ohosHostState.webController
      .runJavaScript('window.__APIFORGE_HANDLE_BACK__ && window.__APIFORGE_HANDLE_BACK__()')
      .catch(() => {});
    return true;
  } catch {
    return false;
  }
}

export function stageIncomingImportUri(uri: string): string {
  const trimmedUri: string = (uri || '').trim();
  if (!trimmedUri) {
    return '';
  }
  let srcFile: fileIo.File | undefined = undefined;
  try {
    srcFile = fileIo.openSync(trimmedUri, fileIo.OpenMode.READ_ONLY);
    const st: fileIo.Stat = fileIo.statSync(srcFile.fd);
    if (!st.isFile()) {
      hilog.warn(DOMAIN, TAG, 'Incoming import URI is not a regular file');
      return '';
    }
    if (st.size <= 0 || st.size > MAX_INCOMING_IMPORT_BYTES) {
      hilog.warn(DOMAIN, TAG, 'Incoming import file rejected (size=%{public}d)', st.size);
      return '';
    }
    const buf: ArrayBuffer = new ArrayBuffer(st.size);
    const outBytes: Uint8Array = new Uint8Array(buf);
    let totalRead: number = 0;
    while (totalRead < st.size) {
      const remaining: number = st.size - totalRead;
      if (totalRead === 0) {
        const readLen: number = fileIo.readSync(srcFile.fd, buf);
        if (readLen <= 0) {
          break;
        }
        totalRead += readLen;
      } else {
        const chunk: ArrayBuffer = new ArrayBuffer(remaining);
        const readLen: number = fileIo.readSync(srcFile.fd, chunk);
        if (readLen <= 0) {
          break;
        }
        outBytes.set(new Uint8Array(chunk, 0, readLen), totalRead);
        totalRead += readLen;
      }
    }
    if (totalRead <= 0) {
      return '';
    }
    const bytes: Uint8Array = new Uint8Array(buf, 0, Math.min(totalRead, st.size));
    const decoder: util.TextDecoder = util.TextDecoder.create('utf-8');
    const content: string = decoder.decodeToString(bytes);
    const fileName: string = sanitizeLocalFilename(trimmedUri, 'import.json');
    const payload: IncomingImportPayload = {
      fileName: fileName,
      content: content
    };
    const payloadJson: string = JSON.stringify(payload);
    ohosHostState.pendingImportJson = payloadJson;
    return payloadJson;
  } catch (err) {
    hilog.warn(DOMAIN, TAG, 'stageIncomingImportUri failed: %{private}s', String(err));
    return '';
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

export function consumePendingImportJson(): string {
  const pending: string = ohosHostState.pendingImportJson;
  ohosHostState.pendingImportJson = '';
  return pending;
}
