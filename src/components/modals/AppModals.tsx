import type { I18nDict, Locale } from "../../i18n";
import type {
  AppInfo,
  AppSettings,
  CollectionFile,
  EnvironmentsFile,
  LicenseStatus,
} from "../../types/api";
import { CollectionSettingsModal } from "./CollectionSettingsModal";
import { ConfirmModal, type ConfirmDialogState } from "./ConfirmModal";
import { CookieJarModal } from "./CookieJarModal";
import { EnvModal } from "./EnvModal";
import { ExportModal } from "./ExportModal";
import { ImportModal } from "./ImportModal";
import { LicenseModal } from "./LicenseModal";
import { SettingsModal } from "./SettingsModal";

interface AppModalsProps {
  dict: I18nDict;
  locale: Locale;
  showEnv: boolean;
  onCloseEnv: () => void;
  showImport: boolean;
  initialImportContent?: string;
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
  pendingConfirm: ConfirmDialogState | null;
  onCloseConfirm: () => void;
  environments: EnvironmentsFile;
  collections: CollectionFile[];
  license: LicenseStatus;
  settings: AppSettings;
  appInfo: AppInfo | null;
  onSaveEnvironments: (next: EnvironmentsFile) => Promise<void>;
  onImportCurl: (cmd: string) => Promise<void>;
  onImportSpec: (raw: string) => Promise<void>;
  onSaveCollectionSettings: (next: CollectionFile) => Promise<void>;
  onLicenseChange: (next: LicenseStatus) => void;
  onSaveSettings: (next: AppSettings) => Promise<void>;
  onCookiesChanged: (count: number) => void;
  onNotify: (msg: string) => void;
}

export function AppModals({
  dict,
  locale,
  showEnv,
  onCloseEnv,
  showImport,
  initialImportContent,
  onCloseImport,
  settingsCol,
  onCloseCollectionSettings,
  exportColId,
  onCloseExport,
  showLicense,
  licensePrompt,
  onCloseLicense,
  showSettings,
  onCloseSettings,
  showCookieJar,
  onCloseCookieJar,
  pendingConfirm,
  onCloseConfirm,
  environments,
  collections,
  license,
  settings,
  appInfo,
  onSaveEnvironments,
  onImportCurl,
  onImportSpec,
  onSaveCollectionSettings,
  onLicenseChange,
  onSaveSettings,
  onCookiesChanged,
  onNotify,
}: AppModalsProps) {
  return (
    <>
      {showEnv && (
        <EnvModal
          dict={dict}
          locale={locale}
          environments={environments}
          onSave={onSaveEnvironments}
          onNotify={onNotify}
          onClose={onCloseEnv}
        />
      )}

      {showImport && (
        <ImportModal
          dict={dict}
          initialContent={initialImportContent}
          onImportCurl={onImportCurl}
          onImportSpec={onImportSpec}
          onClose={onCloseImport}
        />
      )}

      {settingsCol && (
        <CollectionSettingsModal
          dict={dict}
          collection={settingsCol}
          onSave={onSaveCollectionSettings}
          onClose={onCloseCollectionSettings}
        />
      )}

      {exportColId && (
        <ExportModal
          dict={dict}
          collections={collections}
          initialCollectionId={exportColId}
          onNotify={onNotify}
          onClose={onCloseExport}
        />
      )}

      {showLicense && (
        <LicenseModal
          dict={dict}
          license={license}
          appVersion={appInfo?.version}
          promptNotice={licensePrompt}
          onChange={onLicenseChange}
          onClose={onCloseLicense}
        />
      )}

      {showSettings && (
        <SettingsModal
          dict={dict}
          settings={settings}
          appInfo={appInfo}
          onSave={onSaveSettings}
          onNotify={onNotify}
          onClose={onCloseSettings}
        />
      )}

      {showCookieJar && (
        <CookieJarModal
          dict={dict}
          onCookiesChanged={onCookiesChanged}
          onNotify={onNotify}
          onClose={onCloseCookieJar}
        />
      )}

      {pendingConfirm && (
        <ConfirmModal
          dict={dict}
          title={pendingConfirm.title}
          message={pendingConfirm.message}
          detail={pendingConfirm.detail}
          confirmLabel={pendingConfirm.confirmLabel}
          destructive={pendingConfirm.destructive}
          onConfirm={() => {
            const action = pendingConfirm.onConfirm;
            onCloseConfirm();
            action();
          }}
          onCancel={onCloseConfirm}
        />
      )}
    </>
  );
}
