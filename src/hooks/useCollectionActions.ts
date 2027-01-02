import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { createEmptyRequest } from "../data/defaults";
import { fmt, type I18nDict } from "../i18n";
import * as api from "../services/tauriBridge";
import type {
  AppSettings, CollectionFile, EnvironmentsFile, HttpRequestSpec, HttpResponseData,
  MockServerStatus, WorkbenchMode,
} from "../types/api";
import type { TrashedItem } from "../types/v080";
import { moveCollectionRequestToFolder, reorderCollectionRequests } from "../utils/dndReorder";
import { pushTrashItem } from "../utils/trashAndBatchOps";
import { buildMockRuleFromResponse } from "./workbenchHelpers";

interface CollectionActionsParams {
  dictRef: MutableRefObject<I18nDict>;
  settings: AppSettings;
  collections: CollectionFile[];
  activeCollectionId: string;
  activeRequest: HttpRequestSpec;
  activeTabId: string;
  setWorkspacePath: Dispatch<SetStateAction<string>>;
  setCollections: Dispatch<SetStateAction<CollectionFile[]>>;
  setEnvironments: Dispatch<SetStateAction<EnvironmentsFile>>;
  setMockStat: Dispatch<SetStateAction<MockServerStatus>>;
  setMode: Dispatch<SetStateAction<WorkbenchMode>>;
  openRequestTab: (colId: string, req: HttpRequestSpec, markSaved?: boolean) => void;
  markTabSaved: (tabId: string, colId: string, req: HttpRequestSpec) => void;
  closeTabsForRequest: (
    collectionId: string,
    requestId: string,
    fallbackFactory: () => HttpRequestSpec,
    fallbackCollectionId: string
  ) => void;
  closeTabsForCollection: (
    collectionId: string,
    fallbackFactory: () => HttpRequestSpec,
    fallbackCollectionId: string
  ) => void;
  syncTabsFromCollections: (cols: CollectionFile[]) => void;
  resetActiveFromCollections: (cols: CollectionFile[], cfg: AppSettings) => void;
  notify: (msg: string) => void;
}

export function useCollectionActions(p: CollectionActionsParams) {
  const {
    dictRef,
    settings,
    collections,
    activeCollectionId,
    activeRequest,
    activeTabId,
    setWorkspacePath,
    setCollections,
    setEnvironments,
    setMockStat,
    setMode,
    openRequestTab,
    markTabSaved,
    closeTabsForRequest,
    closeTabsForCollection,
    syncTabsFromCollections,
    resetActiveFromCollections,
    notify,
  } = p;

  const refreshCollections = useCallback(async () => {
    try {
      const [snap, mStat] = await Promise.all([api.initWorkspace(), api.mockStatus()]);
      setWorkspacePath(snap.workspacePath);
      setCollections(snap.collections);
      setEnvironments(snap.environments);
      setMockStat(mStat);
      syncTabsFromCollections(snap.collections);
    } catch (err) {
      notify(api.extractErrorMessage(err));
    }
  }, [notify, setCollections, setEnvironments, setMockStat, setWorkspacePath, syncTabsFromCollections]);

  const saveActiveRequest = async () => {
    const targetCol = collections.find((c) => c.id === activeCollectionId) ?? collections[0];
    if (!targetCol) return;
    const exists = targetCol.requests.some((r) => r.id === activeRequest.id);
    const updatedCol: CollectionFile = {
      ...targetCol,
      requests: exists
        ? targetCol.requests.map((r) => (r.id === activeRequest.id ? activeRequest : r))
        : [...targetCol.requests, activeRequest],
    };
    try {
      const saved = await api.saveCollection(updatedCol);
      setCollections((prev) => prev.map((c) => (c.id === saved.id ? saved : c)));
      markTabSaved(activeTabId, saved.id, activeRequest);
      notify(fmt(dictRef.current.toastSavedFile, { file: saved.fileName }));
    } catch (err) {
      notify(api.extractErrorMessage(err));
    }
  };

  const createCollection = async (name: string) => {
    try {
      const created = await api.saveCollection({
        id: `col-${Date.now()}`,
        name,
        fileName: "",
        description: "",
        requests: [createEmptyRequest(dictRef.current.sampleRequestName, settings)],
      });
      setCollections((prev) => [...prev, created]);
      if (created.requests[0]) openRequestTab(created.id, created.requests[0], true);
    } catch (err) {
      notify(api.extractErrorMessage(err));
    }
  };

  const createRequest = async (colId: string, folderPrefix?: string) => {
    const col = collections.find((c) => c.id === colId) ?? collections[0];
    if (!col) return;
    const baseName = dictRef.current.newRequest;
    const req = createEmptyRequest(
      folderPrefix?.trim() ? `${folderPrefix.trim()} / ${baseName}` : baseName,
      settings
    );
    try {
      const saved = await api.saveCollection({ ...col, requests: [...col.requests, req] });
      setCollections((prev) => prev.map((c) => (c.id === saved.id ? saved : c)));
      openRequestTab(saved.id, req, true);
      setMode("http");
    } catch (err) {
      notify(api.extractErrorMessage(err));
    }
  };

  const renameRequest = async (colId: string, reqId: string, newName: string) => {
    const trimmed = newName.trim();
    const col = collections.find((c) => c.id === colId);
    if (!col || !trimmed) return;
    const updatedReqs = col.requests.map((r) => (r.id === reqId ? { ...r, name: trimmed } : r));
    try {
      const saved = await api.saveCollection({ ...col, requests: updatedReqs });
      setCollections((prev) => prev.map((c) => (c.id === saved.id ? saved : c)));
      syncTabsFromCollections(collections.map((c) => (c.id === saved.id ? saved : c)));
    } catch (err) {
      notify(api.extractErrorMessage(err));
    }
  };

  const duplicateRequest = async (colId: string, req: HttpRequestSpec) => {
    const col = collections.find((c) => c.id === colId);
    if (!col) return;
    const copy: HttpRequestSpec = {
      ...structuredClone(req),
      id: `req-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: `${req.name} (${dictRef.current.duplicateRequest})`,
    };
    const idx = col.requests.findIndex((r) => r.id === req.id);
    const nextReqs = [...col.requests];
    nextReqs.splice(idx >= 0 ? idx + 1 : nextReqs.length, 0, copy);
    try {
      const saved = await api.saveCollection({ ...col, requests: nextReqs });
      setCollections((prev) => prev.map((c) => (c.id === saved.id ? saved : c)));
      openRequestTab(saved.id, copy, true);
      setMode("http");
      notify(fmt(dictRef.current.toastDuplicatedRequest, { name: req.name }));
    } catch (err) {
      notify(api.extractErrorMessage(err));
    }
  };

  const deleteRequest = async (colId: string, reqId: string) => {
    const col = collections.find((c) => c.id === colId);
    const target = col?.requests.find((r) => r.id === reqId);
    if (!col || !target) return;
    try {
      pushTrashItem({ kind: "request", name: target.name, collectionId: col.id, collectionName: col.name, payload: structuredClone(target) });
      const saved = await api.saveCollection({ ...col, requests: col.requests.filter((r) => r.id !== reqId) });
      setCollections((prev) => prev.map((c) => (c.id === saved.id ? saved : c)));
      closeTabsForRequest(colId, reqId, () => createEmptyRequest(dictRef.current.newRequest, settings), saved.id);
      notify(fmt(dictRef.current.toastDeletedRequest, { name: target.name }));
    } catch (err) { notify(api.extractErrorMessage(err)); }
  };

  const renameCollection = async (colId: string, newName: string) => {
    const trimmed = newName.trim();
    const col = collections.find((c) => c.id === colId);
    if (!col || !trimmed || trimmed === col.name) return;
    try {
      const saved = await api.saveCollection({ ...col, name: trimmed });
      setCollections((prev) => prev.map((c) => (c.id === saved.id ? saved : c)));
    } catch (err) {
      notify(api.extractErrorMessage(err));
    }
  };

  const saveCollectionSettings = async (updated: CollectionFile) => {
    try {
      const saved = await api.saveCollection(updated);
      setCollections((prev) => prev.map((c) => (c.id === saved.id ? saved : c)));
      notify(fmt(dictRef.current.toastSavedFile, { file: saved.fileName }));
    } catch (err) {
      notify(api.extractErrorMessage(err));
    }
  };

  const trashCollection = async (fileName: string) => {
    try {
      const target = collections.find((c) => c.fileName === fileName);
      if (target) pushTrashItem({ kind: "collection", name: target.name, collectionId: target.id, collectionName: target.name, payload: structuredClone(target) });
      await api.trashCollection(fileName);
      const remaining = collections.filter((c) => c.fileName !== fileName);
      setCollections(remaining);
      if (target) {
        const fallbackCol = remaining[0];
        const fallbackReq = () => fallbackCol?.requests[0] ?? createEmptyRequest(dictRef.current.newRequest, settings);
        closeTabsForCollection(target.id, fallbackReq, fallbackCol?.id ?? "");
      }
      notify(fmt(dictRef.current.toastTrashedFile, { file: fileName }));
    } catch (err) { notify(api.extractErrorMessage(err)); }
  };

  const applyMergedOrUpdatedCollection = async (updated: CollectionFile) => {
    try {
      const saved = await api.saveCollection(updated);
      setCollections((prev) => prev.some((c) => c.id === saved.id) ? prev.map((c) => (c.id === saved.id ? saved : c)) : [...prev, saved]);
      syncTabsFromCollections(collections.some((c) => c.id === saved.id) ? collections.map((c) => (c.id === saved.id ? saved : c)) : [...collections, saved]);
      notify(fmt(dictRef.current.toastSavedFile, { file: saved.fileName }));
    } catch (err) { notify(api.extractErrorMessage(err)); }
  };

  const reorderRequestInCollection = async (colId: string, fromId: string, toId: string) => {
    const col = collections.find((c) => c.id === colId);
    if (!col || fromId === toId) return;
    await applyMergedOrUpdatedCollection(reorderCollectionRequests(col, fromId, toId));
  };

  const moveRequestToFolderInCollection = async (colId: string, reqId: string, folderPath: string) => {
    const col = collections.find((c) => c.id === colId);
    if (!col) return;
    await applyMergedOrUpdatedCollection(moveCollectionRequestToFolder(col, reqId, folderPath));
  };

  const restoreTrashedItem = async (item: TrashedItem) => {
    if (item.kind === "collection" && item.payload && typeof item.payload === "object") {
      await applyMergedOrUpdatedCollection(item.payload as CollectionFile);
      return;
    }
    if (item.kind === "request" && item.payload && typeof item.payload === "object") {
      const req = item.payload as HttpRequestSpec;
      const targetCol = collections.find((c) => c.id === item.collectionId) ?? collections[0];
      if (!targetCol) return;
      await applyMergedOrUpdatedCollection({ ...targetCol, requests: [...targetCol.requests, req] });
      openRequestTab(targetCol.id, req, true);
    }
  };

  const chooseWorkspace = async () => {
    const picked = await api.pickWorkspaceFolder();
    if (!picked) return;
    try {
      const snap = await api.initWorkspace(picked);
      setWorkspacePath(snap.workspacePath);
      setCollections(snap.collections);
      setEnvironments(snap.environments);
      resetActiveFromCollections(snap.collections, settings);
    } catch (err) {
      notify(api.extractErrorMessage(err));
    }
  };

  const saveRequestToCollection = async (req: HttpRequestSpec) => {
    const targetCol = collections.find((c) => c.id === activeCollectionId) ?? collections[0];
    if (!targetCol) return;
    const copy: HttpRequestSpec = {
      ...structuredClone(req),
      id: `req-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    };
    try {
      const saved = await api.saveCollection({ ...targetCol, requests: [...targetCol.requests, copy] });
      setCollections((prev) => prev.map((c) => (c.id === saved.id ? saved : c)));
      openRequestTab(saved.id, copy, true);
      notify(fmt(dictRef.current.toastSavedToCollection, { name: saved.name }));
    } catch (err) {
      notify(api.extractErrorMessage(err));
    }
  };

  const saveResponseAsMock = async (req: HttpRequestSpec, resp: HttpResponseData) => {
    try {
      const current = await api.mockStatus();
      const rule = buildMockRuleFromResponse(req, resp);
      const next = await api.mockUpdateRules([...current.rules, rule]);
      setMockStat(next);
      notify(fmt(dictRef.current.toastSavedAsMock, { path: `${rule.method} ${rule.path}` }));
    } catch (err) {
      notify(api.extractErrorMessage(err));
    }
  };

  return {
    refreshCollections,
    saveActiveRequest,
    saveRequestToCollection,
    saveResponseAsMock,
    createCollection,
    createRequest,
    renameRequest,
    duplicateRequest,
    deleteRequest,
    renameCollection,
    saveCollectionSettings,
    trashCollection,
    applyMergedOrUpdatedCollection,
    reorderRequestInCollection,
    moveRequestToFolderInCollection,
    restoreTrashedItem,
    chooseWorkspace,
  };
}
