// The first start: opens the saved data, gets access to the user's files, waits for sharing and starts the first scan.
// After an update on a Mac the same screen asks again for what macOS has forgotten.
// Module state, so it runs once however often the screen mounts. Every step shown is a real one, and none can get
// stuck: whatever macOS or the user refuses is marked as skipped and the next step goes on.
//
// The order matters. Turning on Full Disk Access restarts the app, so it comes before anything else macOS asks about:
// only then is each question asked once. Until setup ends it stays unfinished, so the new start carries on from there.
import { useSyncExternalStore } from "react";
import type { PingResponse } from "@bindings/PingResponse";
import type { StartupStatus } from "@bindings/StartupStatus";
import { feedBrain } from "../../brain/feed";
import { api } from "../../backend/api";
import { isDesktop, toAppError } from "../../backend/call";
import { hasCommand } from "../../backend/features";
import { scanHome } from "../clean/scanHome";

export type SetupStep = "data" | "access" | "sharing" | "scan";
const STEPS: Record<Setup["why"], SetupStep[]> = { first: ["data", "access", "sharing", "scan"], update: ["access", "sharing"] };

export interface Setup {
  active: boolean;
  /** A new installation, or a new version that macOS takes for another app. */
  why: "first" | "update";
  steps: SetupStep[];
  at: SetupStep;
  ended: Partial<Record<SetupStep, "done" | "skipped">>;
  /** What macOS is, or may be, asking right now. */
  asking: "keychain" | "fullDisk" | "restart" | "folders" | null;
  /** System Settings was opened from here. */
  opened: boolean;
}

const KEY = "fileporter.setup.v1";
/** The version that last got through its start. */
const VERSION = "fileporter.version";
/** Set once the user chose to go on without Full Disk Access: an update doesn't bring it up again. */
const WITHOUT = "fileporter.withoutFullDisk";
const POLL = 700;
/** A step stays on screen at least this long, so a quick start reads as steps and not as a flicker. */
const SHOWN = 450;
/** Long enough to read that a step was skipped. */
const SKIPPED = 900;
/** Sharing is normally ready well before this; after it, a Mac is most likely waiting for an answer. */
const QUIET = 1500;

const read = (key: string) => { try { return localStorage.getItem(key); } catch { return null; } };
const write = (key: string, value: string) => { try { localStorage.setItem(key, value); } catch { /* private mode or full: asked again next time */ } };
const finished = () => { try { return localStorage.getItem(KEY) === "done"; } catch { return true; } };

let snap: Setup = { active: isDesktop() && !finished(), why: "first", steps: STEPS.first, at: "data", ended: {}, asking: null, opened: false };
const listeners = new Set<() => void>();
const set = (patch: Partial<Setup>) => { snap = { ...snap, ...patch }; listeners.forEach((listener) => listener()); };
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const useSetup = () => useSyncExternalStore(subscribe, () => snap);

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const status = (): Promise<StartupStatus | null> => api.startupStatus().catch(() => null);
/** Lets the backend ask for the Keychain. Older ones do that by themselves. */
const beginSharing = (ping: PingResponse) => hasCommand(ping, "sharing_begin") ? api.sharingBegin().catch(() => null) : Promise.resolve(null);

/** Called once, before the app uses the backend. Returns the new version when this is its first start after an update. */
export function prepareStart(ping: PingResponse): string | null {
  if (snap.active) return null;
  const updated = read(VERSION) !== ping.appVersion;
  // Until FilePorter is signed with an Apple Developer ID, macOS forgets its access with every version.
  if (updated && ping.os === "macos" && hasCommand(ping, "sharing_begin")) {
    set({ active: true, why: "update", steps: STEPS.update, at: "access" });
    return null; // the screen says it
  }
  write(VERSION, ping.appVersion);
  void beginSharing(ping);
  return updated ? ping.appVersion : null;
}

function finish(ping: PingResponse, remember = true) {
  if (remember) { write(KEY, "done"); write(VERSION, ping.appVersion); }
  feedBrain("org", { live: false, n: 0 });
  set({ active: false, asking: null });
}

async function step(at: SetupStep, work: () => Promise<boolean>) {
  set({ at, asking: null });
  const [ok] = await Promise.all([work(), sleep(SHOWN)]);
  set({ asking: null, ended: { ...snap.ended, [at]: ok ? "done" : "skipped" } });
  if (!ok) await sleep(SKIPPED);
  feedBrain("org", { live: true, n: Math.round((snap.steps.indexOf(at) + 1) / snap.steps.length * 40) });
}

async function sharing(ping: PingResponse) {
  await beginSharing(ping);
  const began = Date.now();
  for (;;) {
    const now = await status();
    if (now?.sharing !== "starting") return now?.sharing === "ready";
    if (ping.os === "macos" && Date.now() - began > QUIET) set({ asking: "keychain" });
    await sleep(POLL);
  }
}

let without = false;
/** The user goes on without Full Disk Access; macOS then asks folder by folder. */
export function continueWithout() { without = true; write(WITHOUT, "1"); }
export function openFullDiskAccess() {
  set({ opened: true });
  return api.openPrivacySettings({ pane: "fullDiskAccess" });
}
export const restartApp = () => api.appRestart();

async function access(ping: PingResponse) {
  without ||= snap.why === "update" && read(WITHOUT) !== null;
  let asked = false;
  while (!without) {
    const now = await status();
    // Windows has no such switch. "unknown" can't be told apart from granted, so nobody is sent to System Settings for it.
    if (now?.fullDiskAccess === "restricted") { asked = true; set({ asking: "fullDisk" }); }
    // Already on, or an older backend that can't restart: go on.
    else if (!asked || !hasCommand(ping, "app_restart")) return true;
    // Just switched on: macOS now asks to quit and reopen FilePorter. A scan started here would be cut off by that.
    else if (now) set({ asking: "restart" });
    await sleep(POLL);
  }
  // Looking into each folder makes macOS ask about it now, while this screen says why.
  set({ asking: "folders" });
  const folders = await api.computerAccessStatus().catch(() => null);
  return !!folders && folders.protectedFolders.every((folder) => folder.status !== "restricted");
}

let started = false;
/** Called once the backend answers. `onProblem` gets the reason when the first scan can't start. */
export async function beginSetup(ping: PingResponse, onProblem: (message: string) => void) {
  if (started || !snap.active) return;
  started = true;
  // An older backend can't say how far it is: open the app as before.
  if (!["startup_status", "computer_access_grant", "computer_access_status"].every((command) => hasCommand(ping, command))) return finish(ping, false);
  const work: Record<SetupStep, () => Promise<boolean>> = {
    data: async () => true,
    access: () => access(ping),
    sharing: () => sharing(ping),
    scan: async () => { try { await scanHome(ping); return true; } catch (e) { onProblem(toAppError(e).message); return false; } },
  };
  for (const at of snap.steps) await step(at, work[at]);
  finish(ping);
}
