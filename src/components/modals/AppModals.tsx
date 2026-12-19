import type { I18nDict, Locale } from "../../i18n";
import type {
  AppInfo,
  AppSettings,
  CollectionFile,
  EnvironmentsFile,
  LicenseStatus,
} from "../../types/api";
import { CollectionSettingsModal } from "./CollectionSettingsModal";
import { ConfirmModal } from "./ConfirmModal";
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
  onCloseLicense: () => void;
  showSettings: boolean;
  onCloseSettings: () => void;
  showCookieJar: boolean;
  onCloseCookieJar: () => void;
  pendingTrashCol: CollectionFile | null;
  onCloseTrashCol: () => void;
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
  onTrashCollection: (fileName: string) => void;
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
  onCloseLicense,
  showSettings,
  onCloseSettings,
  showCookieJar,
  onCloseCookieJar,
  pendingTrashCol,
  onCloseTrashCol,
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
  onTrashCollection,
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

      {pendingTrashCol && (
        <ConfirmModal
          dict={dict}
          title={dict.trashCollection}
          message={dict.deleteConfirm}
          detail={`${pendingTrashCol.name} (${pendingTrashCol.fileName})`}
          confirmLabel={dict.trashCollection}
          onConfirm={() => {
            const fileName = pendingTrashCol.fileName;
            onCloseTrashCol();
            onTrashCollection(fileName);
          }}
          onCancel={onCloseTrashCol}
        />
      )}
    </>
  );
}
