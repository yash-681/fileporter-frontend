// A Windows PC for the interface to run against: Microsoft Edge (the engine of WebView2, which draws the app on Windows),
// a Windows user agent, C:\ paths and answers shaped by the backend's own contract fixtures and Windows cleaning rules.
// It keeps state, so what a button changes can be seen afterwards. Nothing here touches a real file.
import fs from "node:fs";
import { chromium } from "playwright-core";
import { WINDOWS_APPS, respond as appsMock } from "../apps-mock.mjs";

const read = (file) => fs.readFileSync(new URL(file, import.meta.url), "utf8");
const BACKEND = new URL("../../../fileporter-backend/", import.meta.url);
const GB = 1e9, MB = 1e6;
const HOME = "C:\\Users\\alex";
export const AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0";

/** Mac text of the shared fixtures as the Windows backend writes it (fp_core::text::BIN, fp_fs::paths::simplified). */
export function winText(s) {
  return s
    .replace(/^\/Volumes\/Backup/, "D:\\Backup").replace(/^\/Users\/(alex|sam)/, HOME)
    .replace(/^(C:\\Users\\alex|D:\\Backup)(\/.*)$/, (_, root, rest) => root + rest.replaceAll("/", "\\"))
    .replace(/\bthe Trash\b/g, "the Recycle Bin").replace(/\b(to|in) Trash\b/g, "$1 Recycle Bin")
    .replace("installer.dmg.crdownload", "installer.exe.crdownload").replace("MacBook Air", "PC");
}
export const win = (value) => typeof value === "string" ? winText(value) : Array.isArray(value) ? value.map(win)
  : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, win(v)])) : value;

/** Every command the backend really has: the names it lists in app_ping come from the same macro. */
function commandNames() {
  const lib = fs.readFileSync(new URL("src-tauri/src/lib.rs", BACKEND), "utf8");
  const list = /macro_rules! with_commands[\s\S]*?\n}\n/.exec(lib)?.[0] ?? "";
  const names = fs.readdirSync(new URL("fixtures/commands/", BACKEND)).map((f) => f.replace(".json", ""));
  return names.filter((name) => !list || new RegExp(`\\b${name}\\b`).test(list));
}
const cases = (command) => JSON.parse(fs.readFileSync(new URL(`fixtures/commands/${command}.json`, BACKEND), "utf8")).cases;
export const fixture = (command, name) => {
  const all = cases(command), found = name ? all.find((c) => c.name === name) : all[0];
  if (!found) throw new Error(`no fixture ${command}/${name}`);
  return win(found.response ?? null);
};

/** What the backend sends by itself, from the same contract; dates that end something are moved ahead. */
export const event = (name, n = 0) => JSON.parse(JSON.stringify(win(JSON.parse(fs.readFileSync(new URL(`fixtures/events/${name}.json`, BACKEND), "utf8")).examples[n])), (key, value) => key === "expiresAt" ? new Date(Date.now() + 6e5).toISOString() : value);

/** The shipped Windows rules, so ids, labels and places are the ones a Windows user gets. */
function rules(file) {
  return fs.readFileSync(new URL(`crates/fp-fs/rules/${file}`, BACKEND), "utf8").split("[[rule]]").slice(1).map((block) => Object.fromEntries(
    [...block.matchAll(/^(\w+)\s*=\s*(?:"(.*)"|(\S+))\s*$/gm)].map(([, key, text, raw]) => [key, text ?? (/^\d+$/.test(raw) ? Number(raw) : raw === "true")])));
}
// The shipped app has no sample backend to fetch, so the harness gets its text here instead.
const HARNESS = read("../harness.js").replace(/const x = new XMLHttpRequest\(\);.*\n/, () => `${read("../../public/__fp-mock.js")}\n`);
if (HARNESS.includes("XMLHttpRequest")) throw new Error("e2e/harness.js loads its answers differently now: update world.mjs");
const AT = new Date(Date.now() - 6e5).toISOString();
const later = () => new Date(Date.now() + 18e5).toISOString();
const JUNK = rules("junk.windows.toml"), SYSTEM = rules("junk.system.windows.toml");
const place = (rule) => rule.root.replaceAll("/", "\\");
const junkItems = JUNK.map((rule, i) => ({
  id: rule.id, label: rule.label, location: place(rule), risk: rule.risk, mode: rule.mode, status: "measured", totalBytes: (i % 5 + 1) * 90 * MB, reclaimableBytes: (i % 5 + 1) * 80 * MB,
  fileCount: 120 + i, candidateCount: 9 + i, sizeBasis: "logical", rebuildNote: rule.rebuild_note, minAgeDays: rule.min_age_days ?? 0, accessDenied: false, measuredAt: AT, cached: false,
  ...(rule.owner ? { ownerApp: rule.owner } : {}),
}));
const total = (items, key) => items.reduce((sum, item) => sum + (item[key] ?? 0), 0);

/** What each command answers on Windows. Anything missing falls back to the contract fixture's first case. */
function answers() {
  const table = {};
  const mock = read("../../public/__fp-mock.js");
  const window = {}; new Function("window", "structuredClone", mock)(window, structuredClone);
  for (const name of commandNames()) table[name] = fixture(name);
  Object.assign(table, win(window.__FP_FIXTURES__));
  return Object.assign(table, {
    app_ping: { ...fixture("app_ping"), appVersion: "0.3.0", os: "windows", osVersion: "Windows 11 Pro (10.0.22631)", dbReady: true, commands: commandNames() },
    platform_capabilities: { ...fixture("platform_capabilities", "windows"), folderMonitoring: true },
    app_update_check: null,
    licence_status: fixture("licence_status", "porter"), // paid: the lock has its own suite
    startup_status: { sharing: "ready", fullDiskAccess: "notApplicable" },
    computer_access_status: fixture("computer_access_status", "not_applicable"),
    storage_volumes: { supported: true, volumes: [
      { mountPath: "C:\\", displayName: "Local Disk (C:)", isStartup: true, totalBytes: 512 * GB, freeBytes: 141 * GB, availableBytes: 141 * GB, importantUsageAvailableBytes: null, purgeableBytes: null, snapshotCount: null, purgeableSnapshotCount: null },
      { mountPath: "D:\\", displayName: "Backup (D:)", isStartup: false, totalBytes: 2000 * GB, freeBytes: 900 * GB, availableBytes: 900 * GB, importantUsageAvailableBytes: null, purgeableBytes: null, snapshotCount: null, purgeableSnapshotCount: null }] },
    space_insights: { supported: true, measuredAt: AT, measuredBytes: total(junkItems.slice(0, 4), "totalBytes"), complete: true, items: JUNK.filter((r) => r.insight).map((rule, i) => ({ id: rule.id, label: rule.label, location: place(rule), status: "measured", bytes: junkItems[i].totalBytes, fileCount: 83, sizeBasis: "logical" })) },
    junk_scan: { supported: true, measuredAt: AT, complete: true, totalBytes: total(junkItems, "totalBytes"), reclaimableBytes: total(junkItems, "reclaimableBytes"), items: junkItems },
    junk_orphans_scan: { supported: true, measuredAt: AT, installedCount: 0, totalBytes: 210 * MB, apps: [{ id: "OldPlayer", bytes: 210 * MB, locations: ["%APPDATA%\\OldPlayer", "%LOCALAPPDATA%\\OldPlayer"], lastModified: "2026-03-02T10:00:00Z", evidence: ["No installed program or running app has this name, and it is untouched for 90+ days", "Found by name match only"] }] },
    junk_system_scan: { supported: true, helperEnabled: true, measuredAt: AT, totalBytes: 640 * MB, items: SYSTEM.map((rule, i) => ({ id: rule.id, label: rule.label, location: place(rule), status: i < 4 ? "measured" : "unavailable", totalBytes: i < 4 ? 160 * MB : 0, entryCount: i < 4 ? 14 : 0, minAgeDays: rule.min_age_days, rebuildNote: rule.rebuild_note })) },
    junk_sweep: { purged: 0, purgedBytes: 0, failed: 0, quarantinedBytes: 0 },
    junk_history: { operations: [
      { opId: "op_01", kind: "cleanup", startedAt: AT, finishedAt: AT, status: "done", items: 9, skipped: 1, failed: 0, setAsideBytes: 400 * MB, trashedBytes: 0, removedBytes: 0, undoableItems: 9, restoredItems: 0, expiredItems: 0, toolItems: 0, undoUntil: "2099-01-01T00:00:00Z", canUndo: true, locations: [{ id: "user-temp", label: "User temporary files", items: 9, bytes: 400 * MB }] },
      { opId: "op_02", kind: "leftovers", startedAt: "2026-12-21T18:00:00Z", finishedAt: "2026-12-21T18:00:30Z", status: "done", items: 2, skipped: 0, failed: 0, setAsideBytes: 0, trashedBytes: 210 * MB, removedBytes: 0, undoableItems: 2, restoredItems: 0, expiredItems: 0, toolItems: 0, canUndo: true, locations: [{ id: "orphan:OldPlayer", label: "OldPlayer", items: 2, bytes: 210 * MB }] }], total: 2 },
    junk_undo: { restored: 9, notUndoable: 0, failed: 0 },
    settings_get: { ...fixture("settings_get"), deviceName: "ALEX-PC" },
    device_self: { ...fixture("device_self"), name: "ALEX-PC" },
    protected_paths_list: { limit: 500, items: [{ path: `${HOME}\\Documents\\Thesis`, addedAt: AT, exists: true, isFolder: true }] },
  });
}

/** Runs in the page before the app. */
function install({ table, late, insights }) {
  const plan = (value) => { if (value && typeof value === "object" && value.expiresAt && value.planId) value.expiresAt = late; return value; };
  const F = table;
  let next = 1;
  const send = (name, payload) => { const h = window.__FP_LISTENERS__?.[name]; if (h) window[`_${h}`]({ event: name, id: next++, payload: structuredClone(payload) }); };
  const W = window.__WIN__ = { calls: [], F, send, fail: {}, delay: {}, mut: 0 };
  const bad = (message, code = "E_INVALID_INPUT") => { throw { code, message, retryable: false, details: { field: "path" } }; };
  const KIND = { operation_apply: "cleanup", operation_apply_selected: "categorize", operation_undo: "undo", duplicates_find: "duplicates" };
  const handlers = {
    settings_set: (req) => Object.assign(F.settings_get, req),
    files_scan: (req) => {
      const operationId = `op-scan-${next++}`, folder = F.folders_list.find((f) => f.id === req.folderId);
      const summary = { ...F.scans_latest, scanId: `scan-${req.folderId}`, folderId: req.folderId, folderName: folder?.displayName ?? "Folder" };
      setTimeout(() => send("scan://progress", { operationId, scanId: summary.scanId, filesScanned: 640, foldersScanned: 12, bytesSeen: 9e9, currentFolder: "Work" }), 120);
      setTimeout(() => send("scan://completed", { operationId, summary, skippedEntries: 0 }), 350);
      return { operationId };
    },
    folders_revoke: (req) => { F.folders_list = F.folders_list.filter((f) => f.id !== req.folderId); return null; },
    protected_paths_add: ({ path }) => {
      if (!/^[A-Za-z]:\\/.test(path) || path.split("\\").includes("..")) bad("Choose a file or folder by its full path.");
      if (/^[A-Za-z]:\\?$/.test(path)) bad("That is a whole drive. Protect a folder on it instead.");
      if (!F.protected_paths_list.items.some((i) => i.path === path)) F.protected_paths_list.items.push({ path, addedAt: late, exists: true, isFolder: true });
      return F.protected_paths_list;
    },
    protected_paths_remove: ({ path }) => { F.protected_paths_list.items = F.protected_paths_list.items.filter((i) => i.path !== path); return F.protected_paths_list; },
    protected_paths_pick: () => { const path = "C:\\Users\\alex\\Pictures\\Wedding"; return { added: [path], list: handlers.protected_paths_add({ path }) }; },
    junk_preview: ({ ids, orphanApps = [], handling }) => {
      W.apps = false;
      const how = (mode) => mode === "tool" ? mode : handling === "trash" ? "trash" : handling === "reviewFolder" ? "reviewFolder" : mode;
      const items = F.junk_scan.items.filter((i) => ids.includes(i.id)).map((i) => ({ id: i.id, label: i.label, location: i.location, risk: i.risk, mode: how(i.mode), itemCount: i.candidateCount, bytes: i.reclaimableBytes, sample: ["a.tmp"], skippedCount: 0, ownerBusyCount: 0 }));
      const apps = F.junk_orphans_scan.apps.filter((a) => orphanApps.includes(a.id)).map((a) => ({ id: `orphan:${a.id}`, label: a.id, location: a.locations[0], risk: "review", mode: how("trash"), itemCount: 2, bytes: a.bytes, sample: a.locations, skippedCount: 0, ownerBusyCount: 0 }));
      const groups = [...items, ...apps];
      if (!groups.length) bad("Nothing was chosen.");
      W.junk = { planId: `jplan_${next++}`, expiresAt: late, itemCount: groups.reduce((n, g) => n + g.itemCount, 0), totalBytes: groups.reduce((n, g) => n + g.bytes, 0), quarantineDays: 7, groups };
      return W.junk;
    },
    junk_apply: () => {
      const { groups } = W.junk, sum = (mode, key) => groups.filter((g) => g.mode === mode).reduce((n, g) => n + g[key], 0);
      return { opId: `op_${next++}`, moved: W.junk.itemCount, skipped: 0, failed: 0, quarantinedBytes: sum("quarantine", "bytes"), trashedBytes: sum("trash", "bytes"), reviewedBytes: sum("reviewFolder", "bytes"), toolsRun: 0, cancelled: false, skippedReasons: [], appProblems: [] };
    },
    junk_nudge_set: ({ enabled }) => Object.assign(F.junk_index_status, { nudgeEnabled: enabled }),
    space_insights_preview: () => F.space_insights_preview,
    rules_save: (req) => { const rule = { ...(req.rule ?? req) }; rule.id ||= `rule-${next++}`; const at = F.rules_list.findIndex((r) => r.id === rule.id); if (at < 0) F.rules_list.push({ order: 99, ...rule }); else F.rules_list[at] = { ...F.rules_list[at], ...rule }; return F.rules_list.find((r) => r.id === rule.id); },
    rules_delete: (req) => { F.rules_list = F.rules_list.filter((r) => r.id !== (req.ruleId ?? req.id)); return null; },
    devices_forget: (req) => { F.devices_list = F.devices_list.filter((d) => d.deviceId !== req.deviceId); return null; },
  };
  for (const [command, kind] of Object.entries(KIND)) handlers[command] = () => {
    const operationId = `op-win-${next++}`, at = new Date().toISOString();
    setTimeout(() => send("op://progress", { operationId, phase: kind === "duplicates" ? "hashing" : "moving", completed: 1, total: 3 }), 100);
    setTimeout(() => send("op://completed", { operationId, kind, title: "Run", status: "completed", itemCount: 1, succeeded: 1, failed: 0, skipped: 0, startedAt: at, finishedAt: at, undoable: true, detail: "1 file moved to the Recycle Bin." }), W.hold ?? 320);
    return { operationId };
  };
  // Lists of installed copies keep the harness's rich duplicates; its Mac paths are turned into Windows ones.
  const windows = (v) => typeof v === "string" ? v.replace(/^\/Users\/alex(\/.*)?$/, (_, rest = "") => `C:\\Users\\alex${rest.replaceAll("/", "\\")}`).replace(/\b(to|in) Trash\b/g, "$1 Recycle Bin")
    : Array.isArray(v) ? v.map(windows) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, windows(x)])) : v;
  const inner = window.__TAURI_INTERNALS__.invoke;
  window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
    if (cmd.startsWith("plugin:")) return inner(cmd, args);
    const entry = { cmd, req: structuredClone(args?.req ?? null) };
    W.calls.push(entry);
    if (W.delay[cmd]) await new Promise((r) => setTimeout(r, W.delay[cmd]));
    try {
      if (!F.app_ping.commands.includes(cmd)) throw { code: "E_INTERNAL", message: `The Windows backend has no command ${cmd}`, retryable: false };
      if (W.fail[cmd]) throw structuredClone(W.fail[cmd]);
      if (window.__WIN_RESPOND__) { const custom = await window.__WIN_RESPOND__(cmd, args?.req, W); if (custom !== undefined) return structuredClone(custom); }
      if (cmd === "apps_preview") W.apps = true;
      if (/^apps_/.test(cmd) || W.apps && /^junk_(apply|undo)$/.test(cmd)) return structuredClone(await window.__WIN_APPS__(cmd, args));
      if (cmd === "duplicates_list" || cmd === "duplicates_preview") return plan(windows(await inner(cmd, args)));
      if (cmd in handlers) return structuredClone(plan(handlers[cmd](args?.req ?? {})));
      const value = plan(structuredClone(F[cmd]));
      if (value === undefined) throw { code: "E_INTERNAL", message: `No answer for ${cmd}`, retryable: false };
      if (value && typeof value === "object" && args?.req?.cursor) { if (Array.isArray(value.items)) value.items = []; delete value.nextCursor; delete value.nextActionsCursor; }
      return value;
    } catch (e) { entry.error = e?.message ?? String(e); throw e; }
  };
}

export async function launch() {
  return chromium.launch({ channel: process.env.E2E_CHANNEL ?? "msedge" });
}

/** Ways the native Windows look differs from the Mac's: classic scroll bars take room, and there is no ⌘ key. */
export async function openPage(browser, base, url, { overrides, respond, apps, storage, size = [1440, 900], scale = 1, setup = false, wait = 450 } = {}) {
  const context = await browser.newContext({ viewport: { width: size[0], height: size[1] }, deviceScaleFactor: scale, userAgent: AGENT, reducedMotion: "reduce" });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(`crash: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error" && !/favicon|DevTools/.test(m.text())) errors.push(m.text().slice(0, 300)); });
  page.on("dialog", (d) => { errors.push(`native ${d.type()}: ${d.message()}`); d.dismiss().catch(() => {}); });
  await page.addInitScript((entries) => {
    for (const [k, v] of Object.entries(entries)) if (localStorage.getItem(k) === null) localStorage.setItem(k, v);
    window.__FP_NO_BRAIN__ = true;
    Object.defineProperty(navigator, "platform", { get: () => "Win32" });
  }, { ...(setup ? {} : { "fileporter.setup.v1": "done", "fileporter.welcomed": "1" }), ...storage });
  // Segoe UI is taller and wider than the Mac's font; Arial with its measures stands in for it where it isn't installed.
  await page.addInitScript(() => document.addEventListener("DOMContentLoaded", () => {
    const style = document.createElement("style");
    style.textContent = `@font-face{font-family:"Segoe UI Test";font-weight:100 550;src:local("Segoe UI"),local("Arial");ascent-override:107.9%;descent-override:25.1%;line-gap-override:0%}
      @font-face{font-family:"Segoe UI Test";font-weight:551 900;src:local("Segoe UI Bold"),local("Arial Bold");ascent-override:107.9%;descent-override:25.1%;line-gap-override:0%}
      :root,.app-shell,.fp-sky{--font:"Segoe UI Test"!important}`;
    document.head.append(style);
  }));
  await page.addInitScript({ content: HARNESS });
  const table = answers();
  for (const [cmd, patch] of Object.entries(overrides ?? {})) table[cmd] = patch && typeof patch === "object" && !Array.isArray(patch) && table[cmd] && !Array.isArray(table[cmd]) && !patch.$all ? { ...table[cmd], ...patch } : patch;
  if (respond) await page.addInitScript({ content: `window.__WIN_RESPOND__ = ${respond};` });
  await page.addInitScript({ content: `window.__WIN_APPS__ = ${appsMock({ apps: WINDOWS_APPS, hidden: 9, ...apps })};` });
  await page.addInitScript(install, { table, late: later() });
  await page.goto(base + url, { waitUntil: "load" });
  await page.locator("h1:visible, .setup:visible").first().waitFor();
  await page.waitForTimeout(wait);
  return { context, page, errors };
}

export const calls = (page, cmd) => page.evaluate((c) => window.__WIN__.calls.filter((x) => !c || x.cmd === c), cmd);
export const send = (page, name, payload) => page.evaluate(([n, p]) => window.__WIN__.send(n, p), [name, payload]);
