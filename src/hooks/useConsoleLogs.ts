import { useCallback, useState } from "react";
import type { ConsoleLogEntry } from "../types/api";

const MAX_CONSOLE_ENTRIES = 100;

export function useConsoleLogs() {
  const [entries, setEntries] = useState<ConsoleLogEntry[]>([]);
  const [drawerOpen, setDrawerOpen] = useState(false);

  const pushEntry = useCallback((entry: ConsoleLogEntry) => {
    setEntries((prev) => [entry, ...prev].slice(0, MAX_CONSOLE_ENTRIES));
  }, []);

  const clearEntries = useCallback(() => {
    setEntries([]);
  }, []);

  const toggleDrawer = useCallback(() => {
    setDrawerOpen((v) => !v);
  }, []);

  return {
    entries,
    drawerOpen,
    setDrawerOpen,
    toggleDrawer,
    pushEntry,
    clearEntries,
  };
}
