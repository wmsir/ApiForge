import { useEffect, useRef } from "react";
import {
  type OhosLaunchImportItem,
  ohosOnLaunchImport,
  ohosRegisterBackHandler,
  ohosSetCanConsumeBack,
  ohosTakePendingImport,
} from "../services/ohosBridge";
import type { WorkbenchMode } from "../types/api";

export interface AppBindingsParams {
  hasModalOpen: boolean;
  mobileSidebarOpen: boolean;
  mode: WorkbenchMode;
  activeCollectionId: string;
  httpLoading: boolean;
  openTabsCount: number;
  sendHttp: () => Promise<void>;
  saveActiveRequest: () => Promise<void>;
  createRequest: (collectionId: string) => Promise<void>;
  newTab: () => void;
  reopenClosedTab?: () => void;
  closeActiveTab: () => void;
  focusSidebarSearch: () => void;
  openGlobalFind?: () => void;
  openCommandPalette: () => void;
  openShortcuts: () => void;
  openDevTools: () => void;
  toggleSidebar: () => void;
  closeTopModal: () => void;
  closeMobileSidebar: () => void;
  onLaunchImport: (item: OhosLaunchImportItem) => void;
}

export function useAppBindings(params: AppBindingsParams): void {
  const canConsumeBack = params.hasModalOpen || params.mobileSidebarOpen;
  const actionsRef = useRef(params);
  actionsRef.current = params;

  useEffect(() => {
    ohosSetCanConsumeBack(canConsumeBack);
  }, [canConsumeBack]);

  useEffect(() => {
    return ohosRegisterBackHandler(() => {
      const cur = actionsRef.current;
      if (cur.hasModalOpen) {
        cur.closeTopModal();
        return true;
      }
      if (cur.mobileSidebarOpen) {
        cur.closeMobileSidebar();
        return true;
      }
      return false;
    });
  }, []);

  useEffect(() => {
    const pending = ohosTakePendingImport();
    if (pending) {
      actionsRef.current.onLaunchImport(pending);
    }
    return ohosOnLaunchImport((item) => {
      actionsRef.current.onLaunchImport(item);
    });
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const cur = actionsRef.current;
      if (e.key === "Escape") {
        if (cur.hasModalOpen) {
          e.preventDefault();
          cur.closeTopModal();
          return;
        }
        if (cur.mobileSidebarOpen) {
          e.preventDefault();
          cur.closeMobileSidebar();
          return;
        }
      }
      if (cur.hasModalOpen) return;
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      const lower = e.key.toLowerCase();
      if (e.key === "Enter" && cur.mode === "http" && !cur.httpLoading) {
        e.preventDefault();
        void cur.sendHttp();
      } else if (e.shiftKey && lower === "p") {
        e.preventDefault();
        cur.openCommandPalette();
      } else if (e.shiftKey && lower === "f" && cur.openGlobalFind) {
        e.preventDefault();
        cur.openGlobalFind();
      } else if (e.shiftKey && lower === "t" && cur.reopenClosedTab) {
        e.preventDefault();
        cur.reopenClosedTab();
      } else if (e.shiftKey && lower === "d") {
        e.preventDefault();
        cur.openDevTools();
      } else if (e.key === "/") {
        e.preventDefault();
        cur.openShortcuts();
      } else if (lower === "b" && !e.shiftKey) {
        e.preventDefault();
        cur.toggleSidebar();
      } else if (lower === "s" && cur.mode === "http") {
        e.preventDefault();
        void cur.saveActiveRequest();
      } else if (lower === "n") {
        e.preventDefault();
        void cur.createRequest(cur.activeCollectionId);
      } else if (lower === "k") {
        e.preventDefault();
        cur.focusSidebarSearch();
      } else if (lower === "t") {
        e.preventDefault();
        cur.newTab();
      } else if (lower === "w" && cur.openTabsCount > 1) {
        e.preventDefault();
        cur.closeActiveTab();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}
