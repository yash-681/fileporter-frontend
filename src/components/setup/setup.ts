// The first start: opens the saved data, waits for sharing, gets access to the user's files and starts the first scan.
// Module state, so it runs once however often the screen mounts. Every step shown is a real one, and none can get
// stuck: whatever macOS or the user refuses is marked as skipped and the next step goes on.
import { useSyncExternalStore } from "react";
import type { PingResponse } from "@bindings/PingResponse";
import type { StartupStatus } from "@bindings/StartupStatus";
import { feedBrain } from "../../brain/feed";
import { api } from "../../backend/api";
import { isDesktop, toAppError } from "../../backend/call";
import { hasCommand } from "../../backend/features";
import { ensureJunk } from "../clean/liveStore";
import { scanHome } from "../clean/scanHome";

export type SetupStep = "data" | "sharing" | "access" | "scan";
export const SETUP_STEPS: SetupStep[] = ["data", "sharing", "access", "scan"];

export interface Setup {
  active: boolean;
  at: SetupStep;
  ended: Partial<Record<SetupStep, "done" | "skipped">>;
  /** What macOS is, or may be, asking right now. */
  asking: "keychain" | "fullDisk" | "folders" | "apps" | null;
  /** System Settings was opened from here. */
  opened: boolean;
}

const KEY = "fileporter.setup.v1";
const POLL = 700;
/** A step stays on screen at least this long, so a quick start reads as steps and not as a flicker. */
const SHOWN = 450;
/** Long enough to read that a step was skipped. */
const SKIPPED = 900;
/** Sharing is normally ready well before this; after it, a Mac is most likely waiting for an answer. */
const QUIET = 1500;
/** Measuring other apps' leftovers can take long on a full disk: then it goes on behind the first scan. */
const LEFTOVERS = 45_000;

const finished = () => { try { return localStorage.getItem(KEY) === "done"; } catch { return true; } };

let snap: Setup = { active: isDesktop() && !finished(), at: "data", ended: {}, asking: null, opened: false };
const listeners = new Set<() => void>();
const set = (patch: Partial<Setup>) => { snap = { ...snap, ...patch }; listeners.forEach((listener) => listener()); };
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const useSetup = () => useSyncExternalStore(subscribe, () => snap);

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const status = (): Promise<StartupStatus | null> => api.startupStatus().catch(() => null);

function finish(remember = true) {
  if (remember) { try { localStorage.setItem(KEY, "done"); } catch { /* private mode or full: shown again next time */ } }
  feedBrain("org", { live: false, n: 0 });
  set({ active: false, asking: null });
}

async function step(at: SetupStep, work: () => Promise<boolean>) {
  set({ at, asking: null });
  const [ok] = await Promise.all([work(), sleep(SHOWN)]);
  set({ asking: null, ended: { ...snap.ended, [at]: ok ? "done" : "skipped" } });
  if (!ok) await sleep(SKIPPED);
  feedBrain("org", { live: true, n: Math.round((SETUP_STEPS.indexOf(at) + 1) / SETUP_STEPS.length * 40) });
}

async function sharing(mac: boolean) {
  const began = Date.now();
  for (;;) {
    const now = await status();
    if (now?.sharing !== "starting") return now?.sharing === "ready";
    if (mac && Date.now() - began > QUIET) set({ asking: "keychain" });
    await sleep(POLL);
  }
}

let without = false;
/** The user goes on without Full Disk Access; macOS then asks folder by folder. */
export function continueWithout() { without = true; }
export function openFullDiskAccess() {
  set({ opened: true });
  return api.openPrivacySettings({ pane: "fullDiskAccess" });
}

async function access(ping: PingResponse, trash: string) {
  while (!without) {
    const now = await status();
    // Windows has no such switch. "unknown" can't be told apart from granted, so nobody is sent to System Settings for it.
    if (now?.fullDiskAccess !== "restricted") return true;
    set({ asking: "fullDisk" });
    await sleep(POLL);
  }
  // Looking into each folder makes macOS ask about it now, while this screen says why.
  set({ asking: "folders" });
  const folders = await api.computerAccessStatus().catch(() => null);
  set({ asking: "apps" });
  await Promise.race([ensureJunk(ping, trash), sleep(LEFTOVERS)]);
  return !!folders && folders.protectedFolders.every((folder) => folder.status !== "restricted");
}

let started = false;
/** Called once the backend answers. `onProblem` gets the reason when the first scan can't start. */
export async function beginSetup(ping: PingResponse, trash: string, onProblem: (message: string) => void) {
  if (started || !snap.active) return;
  started = true;
  // An older backend can't say how far it is: open the app as before.
  if (!["startup_status", "computer_access_grant", "computer_access_status"].every((command) => hasCommand(ping, command))) return finish(false);
  await step("data", async () => true);
  await step("sharing", () => sharing(ping.os === "macos"));
  await step("access", () => access(ping, trash));
  await step("scan", async () => {
    try { await scanHome(ping); return true; } catch (e) { onProblem(toAppError(e).message); return false; }
  });
  finish();
}
