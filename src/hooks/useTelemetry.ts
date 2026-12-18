import { useEffect, useRef } from "react";
import type { Locale } from "../i18n";
import { getRuntimeInfo } from "../services/tauriBridge";
import { clearTelemetryDeviceId, startPlatformTelemetry } from "../services/telemetry";
import type { RuntimeInfo } from "../types/api";

export function useTelemetry(settingsLoaded: boolean, enabled: boolean, locale: Locale): void {
  const infoRef = useRef<RuntimeInfo | null>(null);
  const localeRef = useRef<string>(locale);
  const enabledRef = useRef<boolean>(enabled);

  localeRef.current = locale;
  enabledRef.current = enabled;

  useEffect(() => {
    if (settingsLoaded && !enabled) {
      clearTelemetryDeviceId();
    }
  }, [settingsLoaded, enabled]);

  useEffect(() => {
    if (!settingsLoaded) return;
    let active = true;
    void getRuntimeInfo().then((info) => {
      if (active) infoRef.current = info;
    });
    const stop = startPlatformTelemetry({
      getInfo: () => infoRef.current,
      getLocale: () => localeRef.current,
      isEnabled: () => enabledRef.current,
    });
    return () => {
      active = false;
      stop();
    };
  }, [settingsLoaded]);
}
