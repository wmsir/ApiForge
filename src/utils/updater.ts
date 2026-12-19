import { relaunch } from "@tauri-apps/plugin-process";
import { check, type DownloadEvent, type Update } from "@tauri-apps/plugin-updater";
import { isOhosRuntime, isTauriRuntime } from "../services/ohosBridge";

export interface UpdateDownloadProgress {
  downloadedBytes: number;
  totalBytes: number | null;
  percent: number | null;
}

export type AppUpdateHandle = Update;

/** Auto-update is available inside the desktop runtime (Windows / macOS / Linux) only. */
export function updaterSupported(): boolean {
  return isTauriRuntime() && !isOhosRuntime();
}

export async function checkForAppUpdate(): Promise<AppUpdateHandle | null> {
  if (!updaterSupported()) return null;
  return check({ timeout: 15_000 });
}

export async function closeUpdateHandle(handle: AppUpdateHandle | null): Promise<void> {
  if (!handle) return;
  try {
    await handle.close();
  } catch {
    // ignore already-closed native resource handle
  }
}

export async function installAppUpdate(
  update: AppUpdateHandle,
  onProgress: (progress: UpdateDownloadProgress) => void
): Promise<void> {
  let downloadedBytes = 0;
  let totalBytes: number | null = null;

  await update.downloadAndInstall((event: DownloadEvent) => {
    if (event.event === "Started") {
      totalBytes = event.data.contentLength ?? null;
      downloadedBytes = 0;
      onProgress({ downloadedBytes: 0, totalBytes, percent: totalBytes ? 0 : null });
    } else if (event.event === "Progress") {
      downloadedBytes += event.data.chunkLength;
      const percent =
        totalBytes && totalBytes > 0
          ? Math.min(100, Math.round((downloadedBytes / totalBytes) * 100))
          : null;
      onProgress({ downloadedBytes, totalBytes, percent });
    } else if (event.event === "Finished") {
      onProgress({ downloadedBytes, totalBytes, percent: 100 });
    }
  });

  await relaunch();
}
