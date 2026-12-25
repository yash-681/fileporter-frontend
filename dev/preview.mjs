// `npm run dev` opened in an ordinary browser has no backend. This serves the real pages with sample data there instead of the
// old prototype. Dev server only (`apply: "serve"`), and it steps aside inside the desktop app, which has a real backend.
import fs from "node:fs";
import path from "node:path";
import { respond } from "../e2e/apps-mock.mjs";

const read = (file) => fs.readFileSync(new URL(file, import.meta.url), "utf8");
const JUNK = { junk_scan: "measured", junk_orphans_scan: "found", junk_system_scan: "measured", junk_preview: "safe-caches", junk_apply: "applied", junk_undo: "restored", junk_system_clean: "cleaned" };

function script() {
  const patch = { app_update_check: null, junk_sweep: { purged: 0, purgedBytes: 0, failed: 0, quarantinedBytes: 0 } };
  for (const [command, name] of Object.entries(JUNK)) {
    try { patch[command] = JSON.parse(read(`../../fileporter-backend/fixtures/commands/${command}.json`)).cases.find((c) => c.name === name).response; } catch { /* no backend checkout beside this one: that part stays hidden */ }
  }
  if (patch.junk_preview) patch.junk_preview.expiresAt = "2099-01-01T00:00:00Z";
  const extra = ["apps_list", "apps_preview", "apps_icons", "junk_history", "junk_optimize", "junk_cancel", "junk_release", "junk_index_refresh", "junk_index_status", "junk_nudge_set", "protected_paths_pick", ...Object.keys(patch)];
  return `if (!("__TAURI_INTERNALS__" in window)) {
${read("../e2e/harness.js")}
;(() => {
  const F = window.__FP_FIXTURES__, inner = window.__TAURI_INTERNALS__.invoke, apps = ${respond()};
  Object.assign(F, ${JSON.stringify(patch)});
  F.app_ping.commands = [...new Set([...F.app_ping.commands, ...${JSON.stringify(extra)}])];
  // Sample plans carry an old date; a real one lasts 30 minutes from when it is made.
  for (const value of Object.values(F)) if (value?.expiresAt) value.expiresAt = "2099-01-01T00:00:00Z";
  const STARTS = { operation_apply: "cleanup", operation_apply_selected: "categorize", operation_undo: "undo", duplicates_find: "duplicates" };
  let ops = 0;
  const finish = (operationId, kind) => {
    const send = (name, payload) => { const h = window.__FP_LISTENERS__?.[name]; if (h) window["_" + h]({ event: name, id: 1, payload }); };
    const now = new Date().toISOString();
    setTimeout(() => send("op://completed", { operationId, kind, title: "Sample run", status: "completed", itemCount: 3, succeeded: 3, failed: 0, skipped: 0, startedAt: now, finishedAt: now, undoable: kind !== "undo", detail: "3 files done (sample data)." }), 1200);
  };
  let mine = false; // junk_apply finishes both an app removal and a junk clean-up; the last preview says which
  window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
    if (cmd === "apps_preview") mine = true; else if (cmd === "junk_preview") mine = false;
    if (cmd.startsWith("apps_") || (mine && (cmd === "junk_apply" || cmd === "junk_undo" || cmd === "junk_history"))) return structuredClone(await apps(cmd, args));
    if (cmd in STARTS) { const operationId = "op-preview-" + (++ops); finish(operationId, STARTS[cmd]); return { operationId }; }
    return inner(cmd, args);
  };
  console.info("FilePorter preview: sample data, no real files are read or changed.");
})();
}`;
}

/** The sample backend in public/ is for this dev server and the e2e suites. An app that people install must not carry it.
 *  @returns {import("vite").Plugin} */
export const withoutSampleBackend = () => {
  let out = "";
  return {
    name: "fileporter-without-sample-backend",
    apply: "build",
    configResolved(config) { out = path.resolve(config.root, config.build.outDir); },
    closeBundle() { fs.rmSync(path.join(out, "__fp-mock.js"), { force: true }); },
  };
};

/** @returns {import("vite").Plugin} */
export const browserPreview = () => ({
  name: "fileporter-browser-preview",
  apply: "serve",
  configureServer(server) {
    server.middlewares.use("/__preview.js", (_req, res) => { res.setHeader("Content-Type", "text/javascript"); res.end(script()); });
  },
  transformIndexHtml: () => [{ tag: "script", attrs: { src: "/__preview.js" }, injectTo: "head" }],
});
