import type { I18nDict, Locale } from "../../i18n";
import type {
  AppInfo,
  AppSettings,
  CollectionFile,
  EnvironmentsFile,
  HistoryEntry,
  HttpRequestSpec,
  LicenseStatus,
  MockRule,
  ProxyTrafficEntry,
  ThemeMode,
  WorkbenchMode,
} from "../../types/api";
import type { WorkspacePlugin } from "../../types/v030";
import type { FolderConfig } from "../../types/v100";
import { CollectionSettingsModal } from "./CollectionSettingsModal";
import { CommandPaletteModal } from "./CommandPaletteModal";
import { ConfirmModal, type ConfirmDialogState } from "./ConfirmModal";
import { CookieJarModal } from "./CookieJarModal";
import { DevToolsModal, type DevToolsTab } from "./DevToolsModal";
import { EnvModal } from "./EnvModal";
import { ExportModal } from "./ExportModal";
import { FolderSettingsModal } from "./FolderSettingsModal";
import { GitSyncModal } from "./GitSyncModal";
import { GlobalFindReplaceModal } from "./GlobalFindReplaceModal";
import { ImportModal } from "./ImportModal";
import { LicenseModal } from "./LicenseModal";
import { PluginsModal } from "./PluginsModal";
import { SettingsModal } from "./SettingsModal";
import { ShortcutsModal } from "./ShortcutsModal";
import { TeamHubModal } from "./TeamHubModal";
import { TlsCertInspectorModal } from "./TlsCertInspectorModal";

export interface DevToolsModalState {
  tab: DevToolsTab;
  jwt?: string;
  json?: string;
}

interface AppModalsProps {
  dict: I18nDict;
  locale: Locale;
  showEnv: boolean;
  envModalView?: "editor" | "matrix";
  onCloseEnv: () => void;
  showImport: boolean;
  initialImportContent?: string;
  activeCollection?: CollectionFile | null;
  onMergedCollection?: (col: CollectionFile) => Promise<void>;
  onCloseImport: () => void;
  settingsCol: CollectionFile | null;
  onCloseCollectionSettings: () => void;
  exportColId: string | null;
  onCloseExport: () => void;
  showLicense: boolean;
  licensePrompt?: string | null;
  onCloseLicense: () => void;
  showSettings: boolean;
  onCloseSettings: () => void;
  showCookieJar: boolean;
  onCloseCookieJar: () => void;
  showPalette: boolean;
  onClosePalette: () => void;
  showShortcuts: boolean;
  onCloseShortcuts: () => void;
  showGitSync: boolean;
  onCloseGitSync: () => void;
  showPlugins: boolean;
  onClosePlugins: () => void;
  showTeamHub: boolean;
  onCloseTeamHub: () => void;
  showGlobalFind?: boolean;
  onCloseGlobalFind?: () => void;
  onApplyGlobalReplace?: (updated: CollectionFile[], replacedCount: number) => Promise<void>;
  folderSettingsTarget?: { col: CollectionFile; folderPath: string } | null;
  onSaveFolderConfig?: (col: CollectionFile, folderPath: string, cfg: FolderConfig) => Promise<void>;
  onCloseFolderSettings?: () => void;
  tlsInspectUrl?: string | null;
  onCloseTlsInspect?: () => void;
  mockRules: MockRule[];
  onCollectionsSynced: (cols: CollectionFile[]) => Promise<void>;
  plugins: WorkspacePlugin[];
  onSavePlugin: (plugin: WorkspacePlugin) => Promise<void>;
  onDeletePlugin: (id: string) => Promise<void>;
  onRefreshWorkspace: () => Promise<void>;
  devTools: DevToolsModalState | null;
  onCloseDevTools: () => void;
  pendingConfirm: ConfirmDialogState | null;
  onCloseConfirm: () => void;
  environments: EnvironmentsFile;
  collections: CollectionFile[];
  history: HistoryEntry[];
  proxyEntries?: ProxyTrafficEntry[];
  onSelectProxyEntry?: (entry: ProxyTrafficEntry) => void;
  onToggleSystemProxy?: () => void;
  onOpenEnvMatrix?: () => void;
  license: LicenseStatus;
  settings: AppSettings;
  appInfo: AppInfo | null;
  onSaveEnvironments: (next: EnvironmentsFile) => Promise<void>;
  onImportCurl: (cmd: string) => Promise<void>;
  onImportSpec: (raw: string) => Promise<void>;
  onSaveCollectionSettings: (next: CollectionFile) => Promise<void>;
  onLicenseChange: (next: LicenseStatus) => void;
  onSaveSettings: (next: AppSettings) => Promise<void>;
  onBuildDiagnostics: () => Promise<string>;
  onCookiesChanged: (count: number) => void;
  onSelectRequest: (colId: string, req: HttpRequestSpec) => void;
  onSelectHistory: (entry: HistoryEntry) => void;
  onSelectEnv: (envId: string) => void;
  onSelectMode: (mode: WorkbenchMode) => void;
  onSelectTheme: (theme: ThemeMode) => void;
  onPaletteAction: (
    action:
      | "new_tab"
      | "reopen_tab"
      | "new_request"
      | "global_find"
      | "tls_inspect"
      | "import"
      | "env_modal"
      | "cookie_jar"
      | "toolkit"
      | "shortcuts"
      | "settings"
      | "toggle_sidebar"
  ) => void;
  onNotify: (msg: string) => void;
}

export function AppModals(p: AppModalsProps) {
  return (
    <>
      {p.showEnv && (
        <EnvModal
          dict={p.dict}
          locale={p.locale}
          environments={p.environments}
          initialView={p.envModalView}
          onSave={p.onSaveEnvironments}
          onNotify={p.onNotify}
          onClose={p.onCloseEnv}
        />
      )}
      {p.showImport && (
        <ImportModal
          dict={p.dict}
          initialContent={p.initialImportContent}
          activeCollection={p.activeCollection}
          onImportCurl={p.onImportCurl}
          onImportSpec={p.onImportSpec}
          onMergedCollection={p.onMergedCollection}
          onNotify={p.onNotify}
          onClose={p.onCloseImport}
        />
      )}
      {p.settingsCol && (
        <CollectionSettingsModal
          dict={p.dict}
          collection={p.settingsCol}
          onSave={p.onSaveCollectionSettings}
          onClose={p.onCloseCollectionSettings}
        />
      )}
      {p.exportColId && (
        <ExportModal
          dict={p.dict}
          collections={p.collections}
          initialCollectionId={p.exportColId}
          onNotify={p.onNotify}
          onClose={p.onCloseExport}
        />
      )}
      {p.showLicense && (
        <LicenseModal
          dict={p.dict}
          license={p.license}
          appVersion={p.appInfo?.version}
          promptNotice={p.licensePrompt}
          onChange={p.onLicenseChange}
          onClose={p.onCloseLicense}
        />
      )}
      {p.showSettings && (
        <SettingsModal
          dict={p.dict}
          settings={p.settings}
          appInfo={p.appInfo}
          onSave={p.onSaveSettings}
          onBuildDiagnostics={p.onBuildDiagnostics}
          onNotify={p.onNotify}
          onClose={p.onCloseSettings}
        />
      )}
      {p.showCookieJar && (
        <CookieJarModal
          dict={p.dict}
          onCookiesChanged={p.onCookiesChanged}
          onNotify={p.onNotify}
          onClose={p.onCloseCookieJar}
        />
      )}
      {p.showPalette && (
        <CommandPaletteModal
          dict={p.dict}
          collections={p.collections}
          history={p.history}
          environments={p.environments}
          proxyEntries={p.proxyEntries}
          onSelectProxyEntry={p.onSelectProxyEntry}
          onToggleSystemProxy={p.onToggleSystemProxy}
          onOpenEnvMatrix={p.onOpenEnvMatrix}
          onSelectRequest={p.onSelectRequest}
          onSelectHistory={p.onSelectHistory}
          onSelectEnv={p.onSelectEnv}
          onSelectMode={p.onSelectMode}
          onSelectTheme={p.onSelectTheme}
          onAction={p.onPaletteAction}
          onClose={p.onClosePalette}
        />
      )}
      {p.showShortcuts && <ShortcutsModal dict={p.dict} onClose={p.onCloseShortcuts} />}
      {p.showGitSync && (
        <GitSyncModal
          dict={p.dict}
          onRefreshWorkspace={p.onRefreshWorkspace}
          onNotify={p.onNotify}
          onClose={p.onCloseGitSync}
        />
      )}
      {p.showPlugins && (
        <PluginsModal
          dict={p.dict}
          plugins={p.plugins}
          onSavePlugin={p.onSavePlugin}
          onDeletePlugin={p.onDeletePlugin}
          onNotify={p.onNotify}
          onClose={p.onClosePlugins}
        />
      )}
      {p.showTeamHub && (
        <TeamHubModal
          dict={p.dict}
          collections={p.collections}
          mockRules={p.mockRules}
          onCollectionsSynced={p.onCollectionsSynced}
          onNotify={p.onNotify}
          onClose={p.onCloseTeamHub}
        />
      )}
      {p.showGlobalFind && p.onCloseGlobalFind && p.onApplyGlobalReplace && (
        <GlobalFindReplaceModal
          dict={p.dict}
          collections={p.collections}
          onJumpToRequest={(cid, rid) => {
            const req = p.collections.find((c) => c.id === cid)?.requests.find((r) => r.id === rid);
            if (req) p.onSelectRequest(cid, req);
          }}
          onApplyUpdatedCollections={p.onApplyGlobalReplace}
          onNotify={p.onNotify}
          onClose={p.onCloseGlobalFind}
        />
      )}
      {p.folderSettingsTarget && p.onSaveFolderConfig && p.onCloseFolderSettings && (
        <FolderSettingsModal
          dict={p.dict}
          collection={p.folderSettingsTarget.col}
          folderPath={p.folderSettingsTarget.folderPath}
          initialConfig={p.folderSettingsTarget.col.folderConfigs?.[p.folderSettingsTarget.folderPath] ?? null}
          onSave={(fp, cfg) => p.onSaveFolderConfig!(p.folderSettingsTarget!.col, fp, cfg)}
          onClose={p.onCloseFolderSettings}
        />
      )}
      {p.tlsInspectUrl !== null && p.tlsInspectUrl !== undefined && p.onCloseTlsInspect && (
        <TlsCertInspectorModal
          dict={p.dict}
          initialUrl={p.tlsInspectUrl}
          onNotify={p.onNotify}
          onClose={p.onCloseTlsInspect}
        />
      )}
      {p.devTools && (
        <DevToolsModal
          dict={p.dict}
          initialTab={p.devTools.tab}
          initialJwt={p.devTools.jwt}
          initialJson={p.devTools.json}
          onNotify={p.onNotify}
          onClose={p.onCloseDevTools}
        />
      )}
      {p.pendingConfirm && (
        <ConfirmModal
          dict={p.dict}
          title={p.pendingConfirm.title}
          message={p.pendingConfirm.message}
          detail={p.pendingConfirm.detail}
          confirmLabel={p.pendingConfirm.confirmLabel}
          destructive={p.pendingConfirm.destructive}
          onConfirm={() => {
            const action = p.pendingConfirm!.onConfirm;
            p.onCloseConfirm();
            action();
          }}
          onCancel={p.onCloseConfirm}
        />
      )}
    </>
  );
}
