// The first start: says hello, and once the user goes on opens the saved data, gets access to their files and waits for
// sharing. It never scans: Clean then offers the first scan, and it starts when the user presses that button.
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
import { isDesktop } from "../../backend/call";
import { hasCommand } from "../../backend/features";

export type SetupStep = "data" | "access" | "sharing";
const STEPS: Record<Setup["why"], SetupStep[]> = { first: ["data", "access", "sharing"], update: ["access", "sharing"] };

export interface Setup {
  active: boolean;
  /** The hello of a new installation is on screen; nothing has been asked for yet. */
  welcome: boolean;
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
/** Set once the user left the hello, so the restart in the middle of setup doesn't bring it back. */
const WELCOMED = "fileporter.welcomed";
/** The name typed before the hello, until it is saved as this computer's name. */
const NAME = "fileporter.name";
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
const forget = (key: string) => { try { localStorage.removeItem(key); } catch { /* nothing was kept */ } };
const finished = () => { try { return localStorage.getItem(KEY) === "done"; } catch { return true; } };

const fresh = isDesktop() && !finished();
let snap: Setup = { active: fresh, welcome: fresh && read(WELCOMED) === null, why: "first", steps: STEPS.first, at: "data", ended: {}, asking: null, opened: false };
const listeners = new Set<() => void>();
const set = (patch: Partial<Setup>) => { snap = { ...snap, ...patch }; listeners.forEach((listener) => listener()); };
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const useSetup = () => useSyncExternalStore(subscribe, () => snap);

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const status = (): Promise<StartupStatus | null> => api.startupStatus().catch(() => null);
/** Lets the backend ask for the Keychain. Older ones do that by themselves. */
const beginSharing = (ping: PingResponse) => hasCommand(ping, "sharing_begin") ? api.sharingBegin().catch(() => null) : Promise.resolve(null);

/** What the user typed as their name before a restart in the middle of the hello. */
export const typedName = () => read(NAME) ?? "";
/** The answer to "What should we call you?"; empty when it was skipped. It is saved once the backend is ready. */
export const keepName = (name: string) => { if (name) write(NAME, name); else forget(NAME); };
/** Gives this computer the user's name. If that fails the next start tries again, and Settings can change it any time. */
async function saveName() {
  const deviceName = read(NAME);
  if (!deviceName) return;
  try { await api.settingsSet({ deviceName }); forget(NAME); }
  catch (e) { console.error("Could not save the name of this computer.", e); }
}

/** "Get Started" on the hello. */
export function leaveWelcome() { write(WELCOMED, "1"); set({ welcome: false }); }

/** Called once, before the app uses the backend. Returns the new version when this is its first start after an update. */
export function prepareStart(ping: PingResponse): string | null {
  if (snap.active) return null;
  void saveName();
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
    // Just switched on: macOS now asks to quit and reopen FilePorter. Anything started here would be cut off by that.
    else if (now) set({ asking: "restart" });
    await sleep(POLL);
  }
  // Looking into each folder makes macOS ask about it now, while this screen says why.
  set({ asking: "folders" });
  const folders = await api.computerAccessStatus().catch(() => null);
  return !!folders && folders.protectedFolders.every((folder) => folder.status !== "restricted");
}

let started = false;
/** Called once the backend answers and the hello is over. */
export async function beginSetup(ping: PingResponse) {
  if (started || !snap.active) return;
  started = true;
  // An older backend can't say how far it is: open the app as before.
  if (!["startup_status", "computer_access_grant", "computer_access_status"].every((command) => hasCommand(ping, command))) return finish(ping, false);
  const work: Record<SetupStep, () => Promise<boolean>> = {
    // Before sharing starts, so other computers only ever see the chosen name.
    data: async () => { await saveName(); return true; },
    access: () => access(ping),
    sharing: () => sharing(ping),
  };
  for (const at of snap.steps) await step(at, work[at]);
  finish(ping);
}
