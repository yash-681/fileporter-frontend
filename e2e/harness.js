(() => {
  const x = new XMLHttpRequest(); x.open("GET", "/__fp-mock.js", false); x.send(); (0, eval)(x.responseText);
  const F = window.__FP_FIXTURES__;
  const names = [
    ["Educational Testimonials.pdf", "document", 4500000, 3, "user", "safe"],
    ["IMG_4021.HEIC", "image", 3100000, 2, "user", "safe"],
    ["Quarterly Report Final.docx", "document", 1800000, 3, "user", "review"],
    ["Holiday Video.mov", "video", 8200000, 2, "user", "safe"],
    ["Invoice 2026-11.pdf", "document", 1200000, 2, "user", "review"],
    ["Screenshot 2026-12-03 at 1.33.02 PM.png", "image", 2400000, 4, "user", "safe"],
    ["logo-final-v2-really-final-export-for-website-and-print.svg", "image", 1300000, 2, "user", "safe"],
    ["Song Draft.m4a", "audio", 2100000, 2, "user", "review"],
    ["backup.zip", "archive", 1500000, 2, "user", "safe"],
    ["notes.txt", "document", 12000, 3, "user", "safe"],
    ["favicon.ico", "image", 4000, 2, "user", "safe"],
    ["index.js", "code", 2400000, 2, "project", "keep"],
    ["react.production.min.js", "code", 1100000, 3, "dependency", "keep"],
    ["Kept Contract.pdf", "document", 2000000, 2, "user", "safe", true],
  ];
  const groups = names.map(([name, kind, size, n, context, confidence, kept], g) => {
    const files = Array.from({ length: n }, (_, i) => {
      const nm = i === 0 ? name : name.replace(/(\.[^.]+)$/, ` (${i})$1`);
      const dir = ["Downloads", "Desktop", "Documents/Archive/2026", "Downloads/Old"][i % 4];
      return { id: `g${g}-f${i}`, name: nm, path: `/Users/alex/${dir}/${nm}`, location: dir.split("/"), extension: name.split(".").pop(),
        sizeBytes: size, modifiedAt: new Date(Date.UTC(2026, 10, 1 + i * 6 + g)).toISOString(), fileKind: kind, isPlaceholder: false, isSymlink: false };
    });
    return { groupId: `dup-${g}`, contentHash: `${(g + 1).toString(16).padStart(4, "0")}9f2c4e1ab07d3c58e6b2d40f8a1c9e7b5d3f2a1c0e9b8d7f6a5c4b3a2e1d0f9c`.slice(0, 64), sizeBytes: size, files,
      suggestedKeepId: files[0].id, recoverableBytes: size * (n - 1), fileCount: n, context, confidence,
      reason: `“${files[1].name}” is a copy of “${files[0].name}”`, preselect: confidence === "safe", kept: !!kept };
  });
  // Default junk_history / junk_optimize / junk_cancel responses, shaped like bindings JunkHistory / JunkOptimizeResult / JunkCancelResult.
  const OPTIMIZE = { ranAt: "2026-12-22T10:30:00Z", steps: [
    { id: "resolve-interrupted", label: "Check for interrupted cleanups", status: "nothingToDo", detail: "No cleanup was left half done." },
    { id: "release-expired", label: "Free space from expired undo copies", status: "done", detail: "Removed 12 items for good, freeing 300 MB." },
    { id: "remeasure", label: "Measure junk again", status: "done", detail: "Measured 4 locations again; 2.1 GB rebuildable junk found. Nothing was removed." }],
    releasedItems: 12, freedBytes: 314572800, waitingItems: 3, waitingBytes: 52428800, nextReleaseAt: "2026-12-25T08:00:00Z", remeasuredLocations: 4, reclaimableBytes: 2254857830 };
  const op = (o) => ({ skipped: 0, failed: 0, setAsideBytes: 0, trashedBytes: 0, removedBytes: 0, undoableItems: 0, restoredItems: 0, expiredItems: 0, toolItems: 0, canUndo: false, locations: [], ...o });
  const JUNK_DEFAULTS = {
    junk_history: { total: 3, lastOptimize: OPTIMIZE, operations: [
      op({ opId: "op_01", kind: "cleanup", startedAt: "2026-12-22T09:00:00Z", finishedAt: "2026-12-22T09:01:00Z", status: "done", items: 63, skipped: 2, setAsideBytes: 805306368, undoableItems: 63, undoUntil: "2026-12-29T09:01:00Z", canUndo: true, locations: [{ id: "user-caches", label: "User application caches", items: 63, bytes: 805306368 }] }),
      op({ opId: "op_02", kind: "leftovers", startedAt: "2026-12-21T18:00:00Z", finishedAt: "2026-12-21T18:00:30Z", status: "partlyUndone", items: 3, trashedBytes: 265000000, undoableItems: 2, restoredItems: 1, canUndo: true, locations: [{ id: "orphan:com.googlecode.iterm2", label: "com.googlecode.iterm2", items: 3, bytes: 265000000 }] }),
      op({ opId: "op_03", kind: "system", startedAt: "2026-12-20T12:00:00Z", finishedAt: "2026-12-20T12:00:20Z", status: "done", items: 6, skipped: 1, removedBytes: 4600000, locations: [{ id: "sys-rotated-logs", label: "Rotated system logs", items: 6, bytes: 4600000 }] })] },
    junk_optimize: OPTIMIZE,
    junk_cancel: { stoppedJobs: 0 },
    junk_release: { purged: 12, purgedBytes: 104857600, failed: 0, quarantinedBytes: 0 },
  };
  window.__DUP_CALLS__ = [];
  // Advertise the newer junk commands wherever the default ping already lists the junk ones.
  if (Array.isArray(F.app_ping?.commands) && F.app_ping.commands.includes("junk_scan")) F.app_ping.commands = [...new Set([...F.app_ping.commands, "junk_history", "junk_optimize", "junk_cancel", "junk_release", "protected_paths_pick"])];
  const inner = window.__TAURI_INTERNALS__.invoke;
  window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
    if (cmd.startsWith("duplicates") || cmd.startsWith("folder_dup") || cmd.startsWith("regenerable")) window.__DUP_CALLS__.push([cmd, args?.req]);
    if (cmd === "duplicates_keep_group" || cmd === "duplicates_unkeep_group") { const g = groups.find((x) => x.groupId === args.req.groupId); g.kept = cmd === "duplicates_keep_group"; return null; }
    if (cmd === "duplicates_list") {
      const r = args.req; const contexts = r.contexts ?? ["user"]; const min = r.minSizeBytes ?? 1000000;
      const visible = groups.filter((g) => contexts.includes(g.context) && g.sizeBytes >= min && (r.includeKept || !g.kept)).map((g) => {
        const sorted = [...g.files].sort((a, b) => a.modifiedAt.localeCompare(b.modifiedAt));
        const keep = r.keepPolicy === "newest" ? sorted[sorted.length - 1] : r.keepPolicy === "shortestPath" ? [...g.files].sort((a, b) => a.path.length - b.path.length)[0]
          : r.keepPolicy === "inFolder" && r.keepFolderPath ? (g.files.find((f) => f.path.includes(r.keepFolderPath)) ?? sorted[0]) : sorted[0];
        return { ...g, suggestedKeepId: keep.id };
      });
      const cc = ["user", "project", "dependency"].map((c) => { const gs = groups.filter((g) => g.context === c); return { context: c, groupCount: c === "dependency" ? 2347 : c === "project" ? 11 : gs.length, fileCount: gs.reduce((t, g) => t + g.fileCount, 0), recoverableBytes: gs.reduce((t, g) => t + g.recoverableBytes, 0) }; });
      return { items: visible, groupCount: visible.length, fileCount: visible.reduce((t, g) => t + g.fileCount, 0), recoverableBytes: visible.reduce((t, g) => t + g.recoverableBytes, 0), checked: true,
        contextCounts: cc, keptGroupCount: groups.filter((g) => g.kept).length, smallGroupCount: r.minSizeBytes === 0 ? 0 : groups.filter((g) => g.sizeBytes < 1000000 && contexts.includes(g.context)).length + 1 };
    }
    if (cmd === "duplicates_preview") {
      const all = groups.flatMap((g) => g.files); const files = args.req.fileIds.map((id) => all.find((f) => f.id === id));
      return { planId: "plan-dup-" + Date.now(), kind: "duplicates", title: `${args.req.action === "trash" ? "Move" : "Move"} ${files.length} duplicates ${args.req.action === "trash" ? "to Trash" : "to a review folder"}`,
        actions: files.map((f, i) => ({ actionId: "a" + i, action: args.req.action === "trash" ? "trash" : "move", fileId: f.id, name: f.name, from: f.path, ...(args.req.action === "trash" ? {} : { to: "/Users/alex/Downloads/FilePorter Duplicates/" + f.name }), sizeBytes: f.sizeBytes })),
        actionCount: files.length, conflictCount: 0, totalBytes: files.reduce((t, f) => t + f.sizeBytes, 0), needsReplaceConfirmation: false, createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 1800000).toISOString() };
    }
    // Protected paths and the junk reminder: stateful, with the backend's own validation messages (protect.rs).
    if (cmd.startsWith("protected_paths_")) {
      const store = (window.__PROTECTED__ ??= { limit: 500, items: [
        { path: "/Users/sam/Projects/thesis", addedAt: "2026-12-22T09:00:00Z", exists: true, isFolder: true },
        { path: "/Users/sam/Documents/contract.pdf", addedAt: "2026-12-22T09:05:00Z", exists: false, isFolder: false }] });
      const bad = (message) => { throw { code: "E_INVALID_INPUT", message, retryable: false, details: { field: "path" } }; };
      if (cmd === "protected_paths_add") {
        const path = args.req.path;
        if (!path.startsWith("/") || path.split("/").includes("..")) bad("Choose a file or folder by its full path.");
        if (path === "/" || path === "/Volumes/Backup") bad("That is a whole drive. Protect a folder on it instead.");
        if (path === "/Users/sam") bad("That would protect your whole home folder and block every cleanup. Choose a folder inside it.");
        if (path.includes("/missing")) bad("That file or folder doesn't exist.");
        if (!store.items.some((item) => item.path === path)) {
          if (store.items.length >= store.limit) bad("The protected list is full. Remove something first.");
          store.items.push({ path, addedAt: "2026-12-22T10:00:00Z", exists: true, isFolder: !/\.[a-z0-9]+$/i.test(path) });
        }
      }
      if (cmd === "protected_paths_remove") store.items = store.items.filter((item) => item.path !== args.req.path);
      return structuredClone(store);
    }
    // Junk history / optimize / cancel and the native picker (contract: docs/contracts/commands.md). Tests can patch any of these
    // through `overrides` (a fixture with an E_* `code` is thrown as an AppError) or set window.__PICK_CLOSED__ = true for "picker closed".
    if (cmd === "junk_history" || cmd === "junk_optimize" || cmd === "junk_cancel" || cmd === "junk_release") {
      const value = F[cmd] ?? JUNK_DEFAULTS[cmd];
      if (typeof value?.code === "string" && value.code.startsWith("E_")) throw { message: "Something went wrong.", retryable: false, ...value };
      return structuredClone(value);
    }
    if (cmd === "protected_paths_pick") {
      const store = (window.__PROTECTED__ ??= { limit: 500, items: [] });
      const custom = F.protected_paths_pick;
      if (typeof custom?.code === "string") throw { message: "Choose a file or folder.", retryable: false, ...custom };
      const picked = window.__PICK_CLOSED__ ? [] : (custom?.added ?? (args.req?.kind === "files" ? ["/Users/sam/Documents/taxes-2026.pdf"] : ["/Users/sam/Projects/thesis-notes"])).filter((p) => !store.items.some((i) => i.path === p));
      for (const path of picked) store.items.push({ path, addedAt: "2026-12-22T10:00:00Z", exists: true, isFolder: !/\.[a-z0-9]+$/i.test(path) });
      return { added: picked, list: structuredClone(store) };
    }
    if (cmd === "junk_index_status" || cmd === "junk_nudge_set") {
      const status = (window.__JUNK_STATUS__ ??= { entries: 22, staleCount: 0, ttlDays: 7, safeReclaimableBytes: 0, nudgeEnabled: false, nudgeSuggested: false, ...(F.junk_index_status ?? {}) });
      if (cmd === "junk_nudge_set") status.nudgeEnabled = !!args.req.enabled;
      return structuredClone(status);
    }
    return inner(cmd, args);
  };
})();
