import { useEffect, useRef } from "react";
import { fmt, type I18nDict } from "../i18n";
import { checkForAppUpdate, closeUpdateHandle, updaterSupported } from "../utils/updater";

const AUTO_UPDATE_DELAY_MS = 6000;

export function useAutoUpdater(
  settingsLoaded: boolean,
  autoCheckUpdates: boolean,
  dict: I18nDict,
  onNotify: (msg: string) => void
): void {
  const checkedRef = useRef(false);
  const dictRef = useRef(dict);
  const notifyRef = useRef(onNotify);
  dictRef.current = dict;
  notifyRef.current = onNotify;

  useEffect(() => {
    if (!settingsLoaded || !autoCheckUpdates || checkedRef.current || !updaterSupported()) {
      return;
    }
    checkedRef.current = true;
    let disposed = false;

    const timer = setTimeout(() => {
      void (async () => {
        const update = await checkForAppUpdate().catch(() => null);
        if (!update) return;
        try {
          if (!disposed) {
            notifyRef.current(
              fmt(dictRef.current.toastUpdateAvailable, { version: update.version })
            );
          }
        } finally {
          await closeUpdateHandle(update);
        }
      })();
    }, AUTO_UPDATE_DELAY_MS);

    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [settingsLoaded, autoCheckUpdates]);
}
