import type { HttpRequestSpec } from "../types/api";
import type { FolderConfig } from "../types/v100";

const TABS_STORAGE_KEY = "apiforge.openTabs.v1";
const FOLDER_CFG_STORAGE_KEY = "apiforge.folderConfigs.v1";

export interface PersistedTabItem {
  collectionId: string;
  request: HttpRequestSpec;
  pinned?: boolean;
  dirty?: boolean;
}

export interface PersistedTabsPayload {
  activeIdx: number;
  items: PersistedTabItem[];
}

export function loadPersistedTabsPayload(maxTabs: number): PersistedTabsPayload | null {
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(TABS_STORAGE_KEY) : null;
    if (!raw) return null;
    const p = JSON.parse(raw) as PersistedTabsPayload;
    if (!Array.isArray(p.items) || p.items.length === 0) return null;
    const items = p.items.slice(0, maxTabs).filter((x) => Boolean(x?.request?.id));
    if (items.length === 0) return null;
    return { activeIdx: Math.max(0, Math.min(items.length - 1, Number(p.activeIdx) || 0)), items };
  } catch {
    return null;
  }
}

export function savePersistedTabsPayload(payload: PersistedTabsPayload): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(TABS_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    /* ignore storage quota */
  }
}

export function loadFolderConfigsMap(collectionId: string): Record<string, FolderConfig> {
  if (!collectionId) return {};
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(FOLDER_CFG_STORAGE_KEY) : null;
    if (!raw) return {};
    const all = JSON.parse(raw) as Record<string, Record<string, FolderConfig>>;
    return all?.[collectionId] ?? {};
  } catch {
    return {};
  }
}

export function saveFolderConfigEntry(
  collectionId: string,
  folderPath: string,
  config: FolderConfig
): Record<string, FolderConfig> {
  const existing = loadFolderConfigsMap(collectionId);
  const nextForCol: Record<string, FolderConfig> = { ...existing, [folderPath]: config };
  try {
    if (typeof localStorage !== "undefined") {
      const raw = localStorage.getItem(FOLDER_CFG_STORAGE_KEY);
      const all = raw ? (JSON.parse(raw) as Record<string, Record<string, FolderConfig>>) : {};
      all[collectionId] = nextForCol;
      localStorage.setItem(FOLDER_CFG_STORAGE_KEY, JSON.stringify(all));
    }
  } catch { /* ignore */ }
  return nextForCol;
}
