// Sample installed apps and a stateful in-page mock for them, shared by e2e/apps.mjs and the browser preview (dev/preview.mjs).
const GB = 1e9;
const file = (key, kind, path, bytes, ready = true) => ({ key, kind, path, bytes, ready });
export const APPS = [
  { id: "com.apple.dt.Xcode", name: "Xcode", version: "16.2", bytes: 38.2 * GB, usedDaysAgo: 40, installedDaysAgo: 900, running: false, files: [
    file("app", "Application", "/Applications/Xcode.app", 38.2 * GB), file("cache", "Temporary cache", "~/Library/Caches/com.apple.dt.Xcode", 2e9),
    file("prefs", "Preferences", "~/Library/Preferences/com.apple.dt.Xcode.plist", 12e3), file("data", "Settings and local data", "~/Library/Application Support/Xcode", 5e8, false)] },
  { id: "com.tinyspeck.slackmacgap", name: "Slack", version: "4.41", bytes: 0.62 * GB, usedDaysAgo: 0, installedDaysAgo: 540, running: true, files: [
    file("app", "Application", "/Applications/Slack.app", 0.62 * GB), file("cache", "Temporary cache", "~/Library/Caches/com.tinyspeck.slackmacgap", 3e8)] },
  { id: "com.spotify.client", name: "Spotify", version: "1.2", bytes: 0.41 * GB, usedDaysAgo: null, installedDaysAgo: null, running: false, files: [
    file("app", "Application", "/Applications/Spotify.app", 0.41 * GB), file("cache", "Temporary cache", "~/Library/Caches/com.spotify.client", 1e8)] },
];

/** The same on a Windows PC: a program for one user, one for everyone (needs permission), a Store app and one that is open. */
const L = "C:\\Users\\alex\\AppData\\Local\\", R = "C:\\Users\\alex\\AppData\\Roaming\\";
const winApp = (id, name, version, bytes, dir, files, more = {}) => ({ id, name, version, bytes, usedDaysAgo: 30, installedDaysAgo: 400, running: false, needsAdmin: false, uninstaller: true, ...more,
  files: [file("app", "Application", dir, bytes), ...files] });
export const WINDOWS_APPS = [
  winApp("hklm:7-Zip", "7-Zip", "24.09", 6e6, "C:\\Program Files\\7-Zip", [], { needsAdmin: true, usedDaysAgo: 210 }),
  winApp("hkcu:Spotify", "Spotify", "1.2.52", 0.41 * GB, R + "Spotify", [file("cache", "Temporary cache", L + "Spotify\\Storage", 1.2 * GB), file("data", "Settings and local data", L + "Spotify", 32e6, false)]),
  winApp("hklm:{8A69D345-D564-463C-AFF1-A69D9E530F96}", "Google Chrome", "143.0.7499.41", 0.62 * GB, "C:\\Program Files\\Google\\Chrome", [file("cache", "Temporary cache", L + "Google\\Chrome\\User Data\\Default\\Cache", 0.8 * GB)], { needsAdmin: true, running: true, usedDaysAgo: 0 }),
  winApp("store:Contoso.Notes_8wekyb3d8bbwe", "Contoso Notes", "11.2.0.0", 0.12 * GB, "C:\\Program Files\\WindowsApps\\Contoso.Notes_11.2.0.0_x64__8wekyb3d8bbwe", [], { usedDaysAgo: null, installedDaysAgo: null, noIcon: true }),
];

/**
 * Source of the in-page mock: stateful apps_list / apps_preview / junk_apply / junk_undo, with optional delays and failures.
 * `opened` = apps that were opened after the list was read; `stuck` = { appId: [keys] } that can't be moved; `listFailsAfterApply` breaks
 * the check afterwards; `history` answers junk_history while a removal runs, one item every `stepMs`; junk_cancel stops between items.
 */
export const respond = (opts = {}) => `(() => {
  const APPS = ${JSON.stringify(opts.apps ?? APPS)};
  const O = ${JSON.stringify({ listDelay: 0, relistDelay: null, holdList: false, previewDelay: 0, applyDelay: 0, listFailures: 0, supported: true, hidden: 0, applyMoved: null, trashed: true, opened: [], stuck: {}, refused: {}, stepMs: 0, history: false, undoFailed: 0, ...opts, apps: undefined })};
  let moved = {}, plan = [], live = null, last = null, stopped = false, opened = new Set(O.opened);
  window.__QUIT_APPS = () => { opened = new Set(); };
  let listFailures = O.listFailures, lists = 0;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const open = (app) => app.running || opened.has(app.id);
  const has = (id, key) => (moved[id] ?? []).includes(key);
  return async (cmd, args) => {
    // Like the backend, both of these look the app up on disk again.
    const unreadable = () => { if (O.listFailsAfterApply && last && !live) throw { code: "E_INTERNAL", message: "The apps could not be read.", retryable: true }; };
    const own = (app, f) => app.uninstaller && f.kind === "Application"; // Windows: its uninstaller removes it, not a move
    if (cmd === "apps_icons") {
      unreadable();
      const px = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
      return { icons: args.req.appIds.filter((id) => id !== "com.spotify.client" && !has(id, "app") && !(APPS.find((a) => a.id === id)?.noIcon)).map((appId) => ({ appId, dataUrl: px })) };
    }
    if (cmd === "apps_list") {
      await wait(lists++ && O.relistDelay !== null ? O.relistDelay : O.listDelay);
      if (O.holdList) await new Promise((go) => { window.__RELEASE_LIST__ = go; }); // until the check says so
      if (listFailures > 0) { listFailures--; throw { code: "E_INTERNAL", message: "The app list could not be read.", retryable: true }; }
      return { supported: O.supported, hidden: O.hidden, apps: APPS.filter((a) => !has(a.id, "app")).map((a) => ({ ...a, files: a.files.filter((f) => !has(a.id, f.key)) })) };
    }
    if (cmd === "apps_preview") {
      await wait(O.previewDelay);
      unreadable();
      if (args.req.selections.some((sel) => has(sel.appId, "app"))) throw { code: "E_INVALID_INPUT", message: "That app is no longer installed or can't be removed. Refresh the list.", retryable: false };
      plan = args.req.selections.map((sel) => { const app = APPS.find((a) => a.id === sel.appId); return { app, files: app.files.filter((f) => sel.keys.includes(f.key)) }; });
      // Like the backend: an open app is one busy entry, and its items still count towards the plan's totals.
      const groups = plan.map(({ app, files }) => {
        const bytes = files.reduce((t, f) => t + f.bytes, 0), busy = open(app);
        return { id: app.id, label: app.name, location: files.length + " item(s)", risk: "review", mode: "trash", itemCount: files.length, bytes, sample: files.map((f) => f.kind), skippedCount: 0, ownerBusyCount: busy ? 1 : 0, busy: busy ? [{ name: app.name, app: app.id, appName: app.name, location: files[0].path, bytes }] : undefined };
      });
      plan.handling = args.req.handling;
      return { planId: "jplan_apps01", expiresAt: "2099-01-01T00:00:00Z", itemCount: groups.reduce((t, g) => t + g.itemCount, 0), totalBytes: groups.reduce((t, g) => t + g.bytes, 0), quarantineDays: 7, groups };
    }
    if (cmd === "junk_apply") {
      await wait(O.applyDelay);
      if (O.applyError) throw { code: O.applyErrorCode ?? "E_INTERNAL", message: O.applyError, retryable: false };
      stopped = false;
      const op = live = last = { opId: "op_apps01", kind: "cleanup", startedAt: new Date().toISOString(), status: "inProgress", items: 0, skipped: 0, failed: 0, setAsideBytes: 0, trashedBytes: 0, reviewedBytes: 0, removedBytes: 0, undoableItems: 0, restoredItems: 0, expiredItems: 0, toolItems: 0, canUndo: true, locations: [] };
      let cancelled = false, uninstalled = 0, uninstalledBytes = 0;
      for (const { app, files } of plan) for (const f of files) {
        await wait(O.stepMs);
        if (stopped) { cancelled = true; break; }
        if (open(app)) { op.skipped++; continue; }
        // Like the backend: an app that macOS or the person refused keeps its files.
        if (O.refused[app.id]) { f.key === "app" ? op.failed++ : op.skipped++; continue; }
        if ((O.stuck[app.id] ?? []).includes(f.key)) { op.failed++; continue; }
        (moved[app.id] ??= []).push(f.key);
        let place = op.locations.find((l) => l.id === "app:" + app.id);
        if (!place) op.locations.push(place = { id: "app:" + app.id, label: app.name, items: 0, bytes: 0 });
        place.items++; place.bytes += f.bytes; op.items++;
        if (own(app, f)) { uninstalled++; uninstalledBytes += f.bytes; } else op[plan.handling === "reviewFolder" || !O.trashed ? "reviewedBytes" : "trashedBytes"] += f.bytes;
      }
      op.status = "done"; live = null;
      if (O.listFailsAfterApply) listFailures = 1;
      const skipped = O.skipped ?? op.skipped;
      return { opId: op.opId, moved: O.applyMoved ?? op.items, skipped, failed: O.failed ?? op.failed, quarantinedBytes: 0, trashedBytes: op.trashedBytes, reviewedBytes: op.reviewedBytes, toolsRun: 0, uninstalled, uninstalledBytes, cancelled, appProblems: plan.filter(({ app }) => O.refused[app.id]).map(({ app }) => ({ appId: app.id, reason: O.refused[app.id] })), skippedReasons: skipped ? [{ reason: "in use by an open app", count: skipped }] : [] };
    }
    if (cmd === "junk_history" && O.history) return { operations: last ? [last] : [], total: last ? 1 : 0 };
    if (cmd === "junk_cancel" && live) { stopped = true; return { stoppedJobs: 1 }; }
    if (cmd === "junk_undo") {
      const gone = APPS.filter((a) => a.uninstaller && has(a.id, "app"));
      const n = Object.values(moved).flat().length - gone.length, failed = Math.min(O.undoFailed, n);
      if (gone.length) { moved = Object.fromEntries(gone.map((a) => [a.id, a.files.map((f) => f.key)])); return { restored: n, notUndoable: gone.length, failed: 0, uninstalled: gone.length }; }
      if (failed) { O.undoFailed = 0; const id = Object.keys(moved)[0]; moved = { [id]: moved[id].slice(0, failed) }; } else moved = {};
      return { restored: n - failed, notUndoable: 0, failed, uninstalled: 0 };
    }
    return undefined;
  };
})()`;
