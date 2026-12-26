// The one update check and install, shared by the banner and Settings, so both always show the same progress.
import { useEffect, useSyncExternalStore } from "react";
import type { UpdateInfo } from "@bindings/UpdateInfo";
import type { UpdateProgress } from "@bindings/UpdateProgress";
import { useApp } from "../state/AppContext";
import { api } from "./api";
import { toAppError } from "./call";
import { onBackendEvent } from "./events";
import { hasCommand } from "./features";

const DAY = 86_400_000;

export interface Updates {
  update: UpdateInfo | null;
  checking: boolean;
  lastChecked: Date | null;
  /** Why the last check failed. */
  error: string | null;
  installing: boolean;
  /** How far the install is, once the backend has said so. */
  progress: UpdateProgress | null;
  /** Why the last install failed; nothing was changed then. */
  failed: string | null;
  /** "Later" was pressed: the banner stays away until the next check. */
  later: boolean;
}

let snap: Updates = { update: null, checking: false, lastChecked: null, error: null, installing: false, progress: null, failed: null, later: false };
const listeners = new Set<() => void>();
const set = (patch: Partial<Updates>) => { snap = { ...snap, ...patch }; listeners.forEach((listener) => listener()); };
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

/** The update, null when up to date, or undefined when the check failed. */
export async function checkForUpdates(): Promise<UpdateInfo | null | undefined> {
  if (snap.checking || snap.installing) return snap.update ?? undefined;
  set({ checking: true, error: null });
  try {
    const update = await api.appUpdateCheck();
    set({ checking: false, update, later: false, failed: null, lastChecked: new Date() });
    return update;
  } catch (e) {
    const error = toAppError(e);
    set({ checking: false, error: error.code === "E_INTERNAL" ? "Couldn’t check for updates. Check your internet connection." : error.message });
    return undefined;
  }
}

/** Downloads and installs the update; on success the app restarts. "current" when there was nothing newer after all. */
export async function installUpdate(): Promise<"current" | undefined> {
  if (snap.installing) return undefined;
  set({ installing: true, progress: null, failed: null, later: false });
  try {
    await api.appUpdateInstall();
    return undefined; // the app is closing: keep the last progress on screen
  } catch (e) {
    const error = toAppError(e), current = error.code === "E_NOT_FOUND";
    set({ installing: false, progress: null, ...(current ? { update: null } : { failed: `${error.message} Nothing was changed.` }) });
    return current ? "current" : undefined;
  }
}

export const updateLater = () => set({ later: true, failed: null });

let watching = false;
/** Checks at launch and daily; the backend itself returns null for development and Store builds. */
export function useUpdates(): Updates & { supported: boolean } {
  const { state } = useApp();
  const supported = hasCommand(state.backend?.ping, "app_update_check");
  useEffect(() => {
    if (!supported || watching) return;
    watching = true;
    onBackendEvent((event) => { if (event.name === "update://progress" && snap.installing) set({ progress: event.payload }); });
    void checkForUpdates();
    window.setInterval(() => { void checkForUpdates(); }, DAY);
  }, [supported]);
  return { ...useSyncExternalStore(subscribe, () => snap), supported };
}

const mb = (bytes: number) => (bytes / 1_000_000).toFixed(1);

/** What the install is doing, in words, with the real share of the download when it is known. */
export function updateStage(progress: UpdateProgress | null): { text: string; share?: number } {
  switch (progress?.phase) {
    case "downloading": {
      const { receivedBytes, totalBytes } = progress;
      return totalBytes ? { text: `Downloading: ${mb(receivedBytes)} of ${mb(totalBytes)} MB`, share: Math.min(1, receivedBytes / totalBytes) } : { text: `Downloading: ${mb(receivedBytes)} MB so far` };
    }
    case "installing": return { text: "Download finished. Checking and installing it", share: 1 };
    case "restarting": return { text: "Installed. FilePorter is restarting", share: 1 };
    default: return { text: "Reaching the download server" };
  }
}
