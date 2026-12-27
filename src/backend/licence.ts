// The paid licence, shared by every screen that deletes, the unlock window and Settings. The backend decides and
// checks again before it deletes or sends anything; this only asks at the right moment.
import { useEffect, useSyncExternalStore } from "react";
import type { LicenceStatus } from "@bindings/LicenceStatus";
import { useApp } from "../state/AppContext";
import { api } from "./api";
import { LICENCE_EVENT, toAppError } from "./call";
import { hasCommand } from "./features";

export interface UnlockRequest {
  why: "delete" | "fileSize";
  /** What the chosen items would free, when known. */
  bytes?: number;
  /** Goes on with what was asked for, once unlocked. */
  then?: () => void;
}

interface Snap { status: LicenceStatus | null; asked: UnlockRequest | null }
let snap: Snap = { status: null, asked: null };
const listeners = new Set<() => void>();
const set = (patch: Partial<Snap>) => { snap = { ...snap, ...patch }; listeners.forEach((listener) => listener()); };
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

export async function readLicence() {
  try { set({ status: await api.licenceStatus() }); }
  catch (e) { console.error("Could not read the licence.", toAppError(e).message); }
}
export async function activateLicence(key: string) { set({ status: await api.licenceActivate({ key }) }); }
export async function removeLicence() { set({ status: await api.licenceRemove() }); }

export const askToUnlock = (asked: UnlockRequest) => set({ asked });
export const closeUnlock = () => set({ asked: null });

/** Runs `go` now, or after the licence window. Without an answer from the backend it runs: the backend still refuses. */
export function withLicence(bytes: number, go: () => void) {
  if (snap.status && !snap.status.unlocked) askToUnlock({ why: "delete", bytes, then: go });
  else go();
}

let watching = false;
/** Null while nothing is for sale (older backends, builds without products). */
export function useLicence(): { status: LicenceStatus | null; asked: UnlockRequest | null } {
  const { state } = useApp();
  const supported = hasCommand(state.backend?.ping, "licence_status");
  useEffect(() => {
    if (!supported || watching) return;
    watching = true;
    void readLicence();
    // Any screen can run into the lock (Organize, Send, an ended licence).
    window.addEventListener(LICENCE_EVENT, (event) => {
      void readLicence();
      if (!snap.asked) askToUnlock({ why: (event as CustomEvent<UnlockRequest["why"]>).detail });
    });
  }, [supported]);
  const now = useSyncExternalStore(subscribe, () => snap);
  return { status: now.status?.required ? now.status : null, asked: now.asked };
}
