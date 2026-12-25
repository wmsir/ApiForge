import { useCallback, useEffect, useState } from "react";
import { deleteWorkspaceAsset, listWorkspaceAssets, saveWorkspaceAsset } from "../services/v028Bridge";
import type { WorkspacePlugin } from "../types/v030";

const STORAGE_KEY = "apiforge.plugins.v1";

function readFallbackPlugins(): WorkspacePlugin[] {
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(STORAGE_KEY) : null;
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? (parsed as WorkspacePlugin[]) : [];
  } catch {
    return [];
  }
}

function writeFallbackPlugins(list: WorkspacePlugin[]): void {
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
  } catch {
    /* ignore */
  }
}

export interface UseWorkspacePluginsResult {
  plugins: WorkspacePlugin[];
  savePlugin: (plugin: WorkspacePlugin) => Promise<void>;
  deletePlugin: (id: string) => Promise<void>;
  refreshPlugins: () => Promise<void>;
}

export function useWorkspacePlugins(): UseWorkspacePluginsResult {
  const [plugins, setPlugins] = useState<WorkspacePlugin[]>([]);

  const refreshPlugins = useCallback(async () => {
    try {
      const items = await listWorkspaceAssets<WorkspacePlugin>("plugins");
      setPlugins([...items].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0)));
    } catch {
      setPlugins(readFallbackPlugins());
    }
  }, []);

  useEffect(() => {
    void refreshPlugins();
  }, [refreshPlugins]);

  const savePlugin = useCallback(async (plugin: WorkspacePlugin) => {
    const nextPlugin: WorkspacePlugin = { ...plugin, updatedAt: Date.now() };
    setPlugins((prev) => {
      const next = prev.some((p) => p.id === nextPlugin.id)
        ? prev.map((p) => (p.id === nextPlugin.id ? nextPlugin : p))
        : [nextPlugin, ...prev];
      writeFallbackPlugins(next);
      return next;
    });
    try {
      await saveWorkspaceAsset("plugins", nextPlugin.id, nextPlugin);
    } catch {
      /* fallback already saved */
    }
  }, []);

  const deletePlugin = useCallback(async (id: string) => {
    setPlugins((prev) => {
      const next = prev.filter((p) => p.id !== id);
      writeFallbackPlugins(next);
      return next;
    });
    try {
      await deleteWorkspaceAsset("plugins", id);
    } catch {
      /* fallback already saved */
    }
  }, []);

  return { plugins, savePlugin, deletePlugin, refreshPlugins };
}
