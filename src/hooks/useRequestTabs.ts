import { useCallback, useMemo, useState } from "react";
import type { PinnedBaseline } from "../components/http/ResponseDiffView";
import type { CollectionFile, HttpRequestSpec, HttpResponseData } from "../types/api";
import { reorderArrayById } from "../utils/dndReorder";

export const MAX_OPEN_TABS = 12;

export interface RequestTab {
  tabId: string;
  collectionId: string;
  request: HttpRequestSpec;
  savedSnapshotJson: string;
  dirty: boolean;
  response: HttpResponseData | null;
  error: string | null;
  baseline: PinnedBaseline | null;
}

interface TabsState {
  tabs: RequestTab[];
  activeTabId: string;
}

export function isTabDirty(tab: RequestTab): boolean {
  return tab.dirty;
}

function makeTab(collectionId: string, request: HttpRequestSpec, markSaved = true): RequestTab {
  const cloned = structuredClone(request);
  return {
    tabId: `tab-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    collectionId,
    request: cloned,
    savedSnapshotJson: markSaved ? JSON.stringify(cloned) : "",
    dirty: !markSaved,
    response: null,
    error: null,
    baseline: null,
  };
}

function appendBounded(tabs: RequestTab[], nextTab: RequestTab, activeTabId: string): RequestTab[] {
  if (tabs.length < MAX_OPEN_TABS) return [...tabs, nextTab];
  const evictIdx = tabs.findIndex((t) => t.tabId !== activeTabId && !t.dirty);
  const dropIdx =
    evictIdx >= 0 ? evictIdx : Math.max(0, tabs.findIndex((t) => t.tabId !== activeTabId));
  return [...tabs.filter((_, i) => i !== dropIdx), nextTab];
}

export function useRequestTabs(initialCollectionId: string, initialRequest: HttpRequestSpec) {
  const [state, setState] = useState<TabsState>(() => {
    const first = makeTab(initialCollectionId, initialRequest, true);
    return { tabs: [first], activeTabId: first.tabId };
  });

  const activeTab = useMemo(
    () => state.tabs.find((t) => t.tabId === state.activeTabId) ?? state.tabs[0]!,
    [state]
  );

  const selectTab = useCallback((tabId: string) => {
    setState((prev) =>
      prev.tabs.some((t) => t.tabId === tabId) ? { ...prev, activeTabId: tabId } : prev
    );
  }, []);

  const reorderTab = useCallback((fromTabId: string, toTabId: string) => {
    setState((prev) => ({
      ...prev,
      tabs: reorderArrayById(prev.tabs, (t) => t.tabId, fromTabId, toTabId),
    }));
  }, []);

  const openRequestTab = useCallback(
    (collectionId: string, req: HttpRequestSpec, markSaved = true) => {
      setState((prev) => {
        const existing = prev.tabs.find(
          (t) => t.collectionId === collectionId && t.request.id === req.id
        );
        if (existing) {
          if (markSaved && !existing.dirty) {
            const cloned = structuredClone(req);
            const snap = JSON.stringify(cloned);
            return {
              tabs: prev.tabs.map((t) =>
                t.tabId === existing.tabId
                  ? { ...t, collectionId, request: cloned, savedSnapshotJson: snap, dirty: false }
                  : t
              ),
              activeTabId: existing.tabId,
            };
          }
          return { ...prev, activeTabId: existing.tabId };
        }
        const created = makeTab(collectionId, req, markSaved);
        return {
          tabs: appendBounded(prev.tabs, created, prev.activeTabId),
          activeTabId: created.tabId,
        };
      });
    },
    []
  );

  const newTab = useCallback((collectionId: string, req: HttpRequestSpec, markSaved = false) => {
    const created = makeTab(collectionId, req, markSaved);
    setState((prev) => ({
      tabs: appendBounded(prev.tabs, created, prev.activeTabId),
      activeTabId: created.tabId,
    }));
  }, []);

  const duplicateTab = useCallback((tabId: string) => {
    setState((prev) => {
      const target = prev.tabs.find((t) => t.tabId === tabId);
      if (!target) return prev;
      const cloned: HttpRequestSpec = {
        ...structuredClone(target.request),
        id: `req-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      };
      const created = makeTab(target.collectionId, cloned, false);
      return {
        tabs: appendBounded(prev.tabs, created, prev.activeTabId),
        activeTabId: created.tabId,
      };
    });
  }, []);

  const closeOtherTabs = useCallback((keepTabId: string) => {
    setState((prev) => {
      const kept = prev.tabs.find((t) => t.tabId === keepTabId);
      if (!kept) return prev;
      return { tabs: [kept], activeTabId: kept.tabId };
    });
  }, []);

  const closeSavedTabs = useCallback(() => {
    setState((prev) => {
      const remaining = prev.tabs.filter((t) => t.dirty || t.tabId === prev.activeTabId);
      if (remaining.length === 0 || remaining.length === prev.tabs.length) return prev;
      return { tabs: remaining, activeTabId: prev.activeTabId };
    });
  }, []);

  const closeTab = useCallback(
    (tabId: string, fallbackFactory: () => HttpRequestSpec, fallbackCollectionId: string) => {
      setState((prev) => {
        const idx = prev.tabs.findIndex((t) => t.tabId === tabId);
        if (idx < 0) return prev;
        const remaining = prev.tabs.filter((t) => t.tabId !== tabId);
        if (remaining.length === 0) {
          const fresh = makeTab(fallbackCollectionId, fallbackFactory(), false);
          return { tabs: [fresh], activeTabId: fresh.tabId };
        }
        const nextActive =
          prev.activeTabId === tabId
            ? (remaining[Math.max(0, idx - 1)]?.tabId ?? remaining[0]!.tabId)
            : prev.activeTabId;
        return { tabs: remaining, activeTabId: nextActive };
      });
    },
    []
  );

  const updateActiveRequest = useCallback(
    (updater: HttpRequestSpec | ((prev: HttpRequestSpec) => HttpRequestSpec)) => {
      setState((prev) => ({
        ...prev,
        tabs: prev.tabs.map((t) => {
          if (t.tabId !== prev.activeTabId) return t;
          const nextReq = typeof updater === "function" ? updater(t.request) : updater;
          return {
            ...t,
            request: nextReq,
            dirty: JSON.stringify(nextReq) !== t.savedSnapshotJson,
          };
        }),
      }));
    },
    []
  );

  const setActiveCollectionId = useCallback((collectionId: string) => {
    setState((prev) => ({
      ...prev,
      tabs: prev.tabs.map((t) => (t.tabId === prev.activeTabId ? { ...t, collectionId } : t)),
    }));
  }, []);

  const markTabSaved = useCallback(
    (tabId: string, collectionId: string, savedReq: HttpRequestSpec) => {
      const cloned = structuredClone(savedReq);
      const snap = JSON.stringify(cloned);
      setState((prev) => ({
        ...prev,
        tabs: prev.tabs.map((t) =>
          t.tabId === tabId
            ? { ...t, collectionId, request: cloned, savedSnapshotJson: snap, dirty: false }
            : t
        ),
      }));
    },
    []
  );

  const setTabResult = useCallback(
    (tabId: string, response: HttpResponseData | null, error: string | null) => {
      setState((prev) => ({
        ...prev,
        tabs: prev.tabs.map((t) => (t.tabId === tabId ? { ...t, response, error } : t)),
      }));
    },
    []
  );

  const setTabBaseline = useCallback((tabId: string, baseline: PinnedBaseline | null) => {
    setState((prev) => ({
      ...prev,
      tabs: prev.tabs.map((t) => (t.tabId === tabId ? { ...t, baseline } : t)),
    }));
  }, []);

  const resetTabs = useCallback(
    (collectionId: string, req: HttpRequestSpec, markSaved = true) => {
      const first = makeTab(collectionId, req, markSaved);
      setState({ tabs: [first], activeTabId: first.tabId });
    },
    []
  );

  const closeTabsMatching = useCallback(
    (
      predicate: (tab: RequestTab) => boolean,
      fallbackFactory: () => HttpRequestSpec,
      fallbackCollectionId: string
    ) => {
      setState((prev) => {
        const remaining = prev.tabs.filter((t) => !predicate(t));
        if (remaining.length === prev.tabs.length) return prev;
        if (remaining.length === 0) {
          const fresh = makeTab(fallbackCollectionId, fallbackFactory(), false);
          return { tabs: [fresh], activeTabId: fresh.tabId };
        }
        const stillHasActive = remaining.some((t) => t.tabId === prev.activeTabId);
        return {
          tabs: remaining,
          activeTabId: stillHasActive ? prev.activeTabId : remaining[0]!.tabId,
        };
      });
    },
    []
  );

  const closeTabsForRequest = useCallback(
    (
      collectionId: string,
      requestId: string,
      fallbackFactory: () => HttpRequestSpec,
      fallbackCollectionId: string
    ) => {
      closeTabsMatching(
        (t) => t.collectionId === collectionId && t.request.id === requestId,
        fallbackFactory,
        fallbackCollectionId
      );
    },
    [closeTabsMatching]
  );

  const closeTabsForCollection = useCallback(
    (collectionId: string, fallbackFactory: () => HttpRequestSpec, fallbackCollectionId: string) => {
      closeTabsMatching(
        (t) => t.collectionId === collectionId,
        fallbackFactory,
        fallbackCollectionId
      );
    },
    [closeTabsMatching]
  );

  const syncTabsFromCollections = useCallback((cols: CollectionFile[]) => {
    const reqIndex = new Map<string, { colId: string; req: HttpRequestSpec }>();
    for (const col of cols) {
      for (const req of col.requests) {
        reqIndex.set(`${col.id}::${req.id}`, { colId: col.id, req });
      }
    }
    setState((prev) => ({
      ...prev,
      tabs: prev.tabs.map((tab) => {
        if (tab.dirty) return tab;
        const found = reqIndex.get(`${tab.collectionId}::${tab.request.id}`);
        if (!found) return tab;
        const cloned = structuredClone(found.req);
        return {
          ...tab,
          collectionId: found.colId,
          request: cloned,
          savedSnapshotJson: JSON.stringify(cloned),
          dirty: false,
        };
      }),
    }));
  }, []);

  return {
    openTabs: state.tabs,
    activeTabId: activeTab.tabId,
    activeTab,
    selectTab,
    reorderTab,
    openRequestTab,
    newTab,
    duplicateTab,
    closeOtherTabs,
    closeSavedTabs,
    closeTab,
    updateActiveRequest,
    setActiveCollectionId,
    markTabSaved,
    setTabResult,
    setTabBaseline,
    resetTabs,
    closeTabsForRequest,
    closeTabsForCollection,
    syncTabsFromCollections,
  };
}
