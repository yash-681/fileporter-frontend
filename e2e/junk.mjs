// Junk integration inside Clean: the backend's junk commands (measure, leftovers, system-wide, preview, apply, undo)
// shown as ordinary Clean categories. Runs on the mock backend with the backend's own contract fixtures as responses.
// Usage: npm run dev (other terminal), then `npm run e2e:junk`.
import fs from "node:fs";
import { calls, chooseEntireComputer, launch, openPage, resetCalls } from "./lib.mjs";

const FIX = "../fileporter-backend/fixtures/commands";
const fixture = (command, name) => JSON.parse(fs.readFileSync(`${FIX}/${command}.json`, "utf8")).cases.find((c) => c.name === name).response;
const JUNK_COMMANDS = ["junk_scan", "junk_orphans_scan", "junk_system_scan", "junk_preview", "junk_apply", "junk_undo", "junk_sweep", "junk_system_clean", "junk_index_refresh", "junk_index_status", "junk_nudge_set", "junk_history", "junk_optimize", "junk_cancel", "junk_release", "protected_paths_pick"];

// ---- Extra mocks for the UI tests (shapes: bindings JunkHistory, JunkOptimizeResult, JunkPlan, Plan, AppError) ----
// Use as `overrides` (or inside withJunk({...})). Harness defaults already serve junk_history / junk_optimize / junk_cancel / protected_paths_pick.
/** Windows-style review/user-data items using the quarantine mode, with notes and both size bases (for junk_scan). */
export const WINDOWS_USER_DATA_SCAN = { supported: true, measuredAt: "2026-12-21T09:41:00Z", complete: true, totalBytes: 3221225472, reclaimableBytes: 2147483648, items: [
  { id: "win-downloads-old", label: "Old installers in Downloads", location: "~\\Downloads", risk: "review", mode: "quarantine", status: "measured", totalBytes: 2147483648, reclaimableBytes: 2147483648, fileCount: 41, candidateCount: 9, sizeBasis: "logical", rebuildNote: "These are your own files. Check each one; set aside for 7 days so you can undo.", minAgeDays: 30, accessDenied: false, notes: ["Sizes are file sizes; the disk may use more."], measuredAt: "2026-12-21T09:41:00Z", cached: false },
  { id: "win-temp", label: "Windows temporary files", location: "~\\AppData\\Local\\Temp", risk: "safe", mode: "quarantine", status: "measured", totalBytes: 1073741824, reclaimableBytes: 0, fileCount: 880, candidateCount: 0, sizeBasis: "allocated", rebuildNote: "Programs recreate temporary files when they need them.", minAgeDays: 2, accessDenied: false, notes: ["Files newer than 2 days are left alone."], measuredAt: "2026-12-21T09:41:00Z", cached: true }] };
/** junk_preview whose group is review/user-data in quarantine mode, with some entries skipped. */
export const WINDOWS_USER_DATA_PREVIEW = { planId: "jplan_win01", expiresAt: "2099-01-01T00:00:00Z", itemCount: 9, totalBytes: 2147483648, quarantineDays: 7,
  groups: [{ id: "win-downloads-old", label: "Old installers in Downloads", location: "~\\Downloads", risk: "review", mode: "quarantine", itemCount: 9, bytes: 2147483648, sample: ["Setup-1.2.exe", "vs_community.exe"], skippedCount: 2, ownerBusyCount: 0 }] };
/** A cleanup Plan with entries left out because the user protected them (skippedUserProtected). */
export const PLAN_WITH_PROTECTED = { planId: "plan-prot-1", kind: "cleanup", title: "Move 3 files to the Trash", actions: [
  { actionId: "a0", action: "trash", fileId: "f0", name: "old-setup.exe", from: "C:\\Users\\sam\\Downloads\\old-setup.exe", sizeBytes: 52428800 },
  { actionId: "a1", action: "trash", fileId: "f1", name: "draft.tmp", from: "C:\\Users\\sam\\Downloads\\draft.tmp", sizeBytes: 1048576 },
  { actionId: "a2", action: "trash", fileId: "f2", name: "copy (1).zip", from: "C:\\Users\\sam\\Downloads\\copy (1).zip", sizeBytes: 2097152 }],
  actionCount: 3, conflictCount: 0, totalBytes: 55574528, needsReplaceConfirmation: false, createdAt: "2026-12-22T10:00:00Z", expiresAt: "2099-01-01T00:00:00Z", skippedUserProtected: 4 };
/** A preview that fails because everything chosen is protected: AppError E_PATH_NOT_ALLOWED with details.skippedUserProtected. */
export const PREVIEW_ALL_PROTECTED = { code: "E_PATH_NOT_ALLOWED", message: "Everything you chose is protected, so nothing was changed.", retryable: false, details: { skippedUserProtected: 5 } };
// The contract fixtures carry a fixed expiry in the past; a real plan expires 30 minutes after it is made.
const fresh = (plan) => ({ ...plan, expiresAt: "2099-01-01T00:00:00Z" });
const withJunk = (extra = {}) => ({
  app_ping: { commands: ["app_ping", "platform_capabilities", "folders_list", "scans_latest", "suggestions_list", "regenerable_folders_list", "cleanup_preview", "operation_apply", "regenerable_folders_preview", ...JUNK_COMMANDS] },
  junk_scan: fixture("junk_scan", "measured"), junk_orphans_scan: fixture("junk_orphans_scan", "found"), junk_system_scan: fixture("junk_system_scan", "measured"),
  junk_preview: fresh(fixture("junk_preview", "safe-caches")), junk_apply: fixture("junk_apply", "applied"), junk_undo: fixture("junk_undo", "restored"),
  junk_sweep: { purged: 0, purgedBytes: 0, failed: 0, quarantinedBytes: 0 }, junk_system_clean: fixture("junk_system_clean", "cleaned"), ...extra,
});

const results = [];
// E2E_SHARD=1/3 runs every third check, so the suite can be split over several processes. E2E_ONLY=J-04,N-01 runs just those. Checks don't share state.
const [shard, shards] = (process.env.E2E_SHARD ?? "1/1").split("/").map(Number);
let seen = 0;
async function check(id, title, fn) {
  if (process.env.E2E_ONLY ? !process.env.E2E_ONLY.split(",").includes(id) : seen++ % shards !== shard - 1) return;
  const started = Date.now();
  try { const detail = await fn(); results.push({ id, title, ok: true, detail: detail ?? "", ms: Date.now() - started }); console.log(`✔ ${id} ${title}`); }
  catch (e) { results.push({ id, title, ok: false, detail: String(e.message ?? e).split("\n")[0], ms: Date.now() - started }); console.log(`✘ ${id} ${title}\n    ${String(e.message ?? e).split("\n")[0]}`); }
}
const expect = (cond, msg) => { if (!cond) throw new Error(msg); };
const browser = await launch();
const use = async (url, options, fn) => {
  const s = await openPage(browser, url, options);
  try { return await fn(s.page, s.errors); } finally { await s.context.close(); }
};
const category = (page, name) => page.locator("section.review-cat", { has: page.getByText(name, { exact: true }) });
// A category fills the column; step back to the list before opening another.
const open = async (page, name) => { await page.getByRole("button", { name: "Back to Ready to clean" }).first().click({ timeout: 500 }).catch(() => {}); const section = category(page, name); await section.locator(".review-cat-main").click(); return section; };
/** Clears the preselection, then ticks one whole category, so a clean-up involves only that category. */
const only = async (page, name) => { await page.getByRole("button", { name: /Clear selection/ }).click().catch(() => {}); await page.getByRole("checkbox", { name: `Select all in ${name}` }).check(); };
/** The clean-up dialog asks twice: the main button opens "Are you sure?", then "Yes, Clean Up" (or "Yes, Delete") starts it. */
const confirmClean = async (page) => {
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: /^(Clean Up \d|Move \d.* to|Zip \d|Delete for Good)/ }).click();
  await dialog.getByRole("heading", { name: "Are you sure?" }).waitFor();
  await dialog.getByRole("button", { name: /^Yes, (Clean Up|Delete)$/ }).click();
};
/** Leaves the result screen, back to the list. */
const done = (page) => page.getByRole("dialog").getByRole("button", { name: "Done" }).click();
const junkCalls = async (page, cmd) => (await calls(page)).filter((c) => c.cmd === cmd);

await check("J-01", "No separate junk page: Clean tab only, same tabs as before", () => use("/?page=overview", { overrides: withJunk() }, async (page) => {
  const tabs = await page.locator("nav a, nav button").allInnerTexts();
  expect(!tabs.some((t) => /junk/i.test(t)), `a junk tab exists: ${tabs.join("|")}`);
  await page.goto(page.url().replace(/\?.*/, "?page=junk"), { waitUntil: "networkidle" });
  expect(!(await page.getByRole("heading", { name: "System junk" }).count()), "?page=junk opened a page");
  return `tabs: ${tabs.map((t) => t.trim()).filter(Boolean).join(", ")}`;
}));

await check("J-02", "Junk appears as Clean categories; only rebuildable safe items start selected", () => use("/?page=review", { overrides: withJunk() }, async (page) => {
  await page.getByText("System junk", { exact: true }).first().waitFor();
  for (const name of ["System junk", "Leftovers from removed apps", "System-wide junk"]) expect(await category(page, name).count(), `${name} category missing`);
  const junk = await open(page, "System junk");
  const checks = junk.locator(".review-item input[type=checkbox]");
  const states = await checks.evaluateAll((boxes) => boxes.map((box) => box.checked));
  expect(states.length > 0 && states.some(Boolean), "no safe cache preselected");
  const left = await open(page, "Leftovers from removed apps");
  expect(!(await left.locator(".review-item input:checked").count()), "leftovers preselected");
  const sys = await open(page, "System-wide junk");
  expect(!(await sys.locator(".review-item input:checked").count()), "system-wide junk preselected");
  return `${states.filter(Boolean).length}/${states.length} system-junk rows preselected`;
}));

await check("J-03", "Locations that aren’t on this computer are not offered", () => use("/?page=review", { overrides: withJunk() }, async (page) => {
  const junk = await open(page, "System junk");
  const text = await junk.innerText();
  expect(!/iPhone and iPad backups/.test(text), "unavailable location listed");
  return "unavailable rows hidden";
}));

await check("J-04", "Cleaning rebuildable caches: preview by id, confirm, apply, undo", () => use("/?page=review", { overrides: withJunk() }, async (page) => {
  await page.getByText("System junk", { exact: true }).first().waitFor();
  await only(page, "System junk");
  await resetCalls(page);
  await page.getByRole("button", { name: /^Clean up/ }).first().click();
  await page.getByRole("dialog").getByText(/kept for 7 days/i).first().waitFor();
  const previews = await junkCalls(page, "junk_preview");
  expect(previews.length >= 1, "junk_preview not called");
  const sent = JSON.stringify(previews.map((p) => p.req));
  expect(!/\/|\\\\/.test(sent.replace(/\\\//g, "")), `a path was sent to the backend: ${sent}`);
  expect(!(await junkCalls(page, "junk_apply")).length, "applied before confirming");
  await confirmClean(page);
  const result = page.getByRole("dialog");
  await result.getByRole("heading", { name: /Cleaned up|Partly done/ }).waitFor({ timeout: 8000 });
  const applied = await junkCalls(page, "junk_apply");
  expect(applied.length >= 1 && applied[0].req?.planId, "junk_apply not called with a planId");
  await result.getByRole("button", { name: /^Undo$/ }).click();
  expect(!(await junkCalls(page, "junk_undo")).length, "undone before asking");
  await result.getByRole("button", { name: "Yes, Undo" }).click();
  await result.getByRole("heading", { name: /Undone|Partly undone/ }).waitFor();
  const undo = await junkCalls(page, "junk_undo");
  expect(undo.length === 1 && undo[0].req?.opId === "op_01HABC", "junk_undo not called with the apply opId");
  return `${previews.length} preview(s), apply planId ${applied[0].req.planId}, undo ${undo[0].req.opId}`;
}));

await check("J-05", "Leftovers are never preselected and use orphanApps, not paths", () => use("/?page=review", { overrides: withJunk({ junk_preview: fresh(fixture("junk_preview", "leftover-apps")) }) }, async (page) => {
  await open(page, "Leftovers from removed apps");
  await only(page, "Leftovers from removed apps");
  await resetCalls(page);
  await page.getByRole("button", { name: /^Clean up/ }).first().click();
  await page.getByRole("dialog").waitFor();
  await page.waitForTimeout(600);
  const [preview] = await junkCalls(page, "junk_preview");
  expect(preview && Array.isArray(preview.req.orphanApps) && preview.req.orphanApps.length === 1 && preview.req.ids.length === 0, `bad request ${JSON.stringify(preview?.req)}`);
  return JSON.stringify(preview.req);
}));

await check("J-06", "System-wide junk warns about the password and cannot be undone", () => use("/?page=review", { overrides: withJunk() }, async (page) => {
  await only(page, "System-wide junk");
  await resetCalls(page);
  await page.getByRole("button", { name: /^Clean up/ }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText(/needs your computer password/i).waitFor();
  expect(!(await junkCalls(page, "junk_system_clean")).length, "ran before confirming");
  await confirmClean(page);
  await page.waitForTimeout(800);
  const [clean] = await junkCalls(page, "junk_system_clean");
  expect(clean && clean.req.ids.length >= 1 && clean.req.ids.every((id) => /^[a-z0-9-]+$/.test(id)), `bad request ${JSON.stringify(clean?.req)}`);
  return JSON.stringify(clean.req);
}));

await check("J-07", "A password prompt that was cancelled is reported, not hidden", () => use("/?page=review", { overrides: withJunk({ junk_system_clean: fixture("junk_system_clean", "prompt-cancelled") }) }, async (page) => {
  await only(page, "System-wide junk");
  await page.getByRole("button", { name: /^Clean up/ }).first().click();
  await confirmClean(page);
  await page.waitForTimeout(800);
  const text = await page.getByRole("dialog").innerText();
  expect(/Stopped|Nothing|skipped|couldn/i.test(text), `no honest result: ${text.slice(0, 160)}`);
  return text.split("\n").slice(0, 3).join(" / ");
}));

await check("J-08", "Mixed selection: files use the file pipeline, junk uses the junk pipeline", () => use("/?page=review", { overrides: withJunk() }, async (page) => {
  await page.getByText("System junk", { exact: true }).first().waitFor();
  await resetCalls(page);
  await page.getByRole("button", { name: /^Clean up/ }).first().click();
  await page.getByRole("dialog").waitFor();
  await page.waitForTimeout(800);
  const invoked = await calls(page);
  expect(invoked.some((c) => c.cmd === "junk_preview"), "junk not previewed");
  expect(invoked.some((c) => c.cmd === "cleanup_preview" || c.cmd === "regenerable_folders_preview"), "files not previewed through the file pipeline");
  return invoked.map((c) => c.cmd).filter((c) => /preview/.test(c)).join(", ");
}));

await check("J-09", "Older backend without junk commands: Clean is unchanged, no junk calls", () => use("/?page=review", { overrides: { app_ping: { commands: ["app_ping", "platform_capabilities", "folders_list", "scans_latest", "suggestions_list", "regenerable_folders_list", "cleanup_preview", "operation_apply"] } } }, async (page) => {
  await page.waitForTimeout(1500);
  const invoked = await calls(page);
  expect(!invoked.some((c) => c.cmd.startsWith("junk_")), "junk command called");
  for (const name of ["System junk", "Leftovers from removed apps", "System-wide junk"]) expect(!(await category(page, name).count()), `${name} shown`);
  return "no junk categories, no junk calls";
}));

await check("J-10", "Measuring problems are shown without blocking the rest of Clean", () => use("/?page=review", { overrides: withJunk({ junk_orphans_scan: { code: "E_PERMISSION_DENIED" } }) }, async (page) => {
  await page.getByText("System junk", { exact: true }).first().waitFor();
  expect(await category(page, "System junk").count(), "rest of Clean not shown");
  return "other categories still shown";
}));

await check("J-11", "Landing total includes junk and its breakdown still works", () => use("/?page=overview", { overrides: withJunk() }, async (page) => {
  await page.waitForTimeout(1500);
  const text = await page.locator(".clean-landing").innerText();
  expect(/found/.test(text), `no total: ${text.slice(0, 120)}`);
  return text.replace(/\s+/g, " ").slice(0, 140);
}));


// ---- Protected paths, reminder, "Free up space now" (second round) ----
const NEW = ["protected_paths_list", "protected_paths_add", "protected_paths_remove", "junk_index_status", "junk_nudge_set", "junk_sweep"];
/** Keeps the full default command list and adds the given commands, so every other screen behaves as usual. */
const plus = (...commands) => `(cmd) => cmd === "app_ping" ? { ...window.__FP_FIXTURES__.app_ping, commands: [...new Set([...window.__FP_FIXTURES__.app_ping.commands, ...${JSON.stringify(commands)}])] } : undefined`;
const folders = async (page) => { await page.getByRole("button", { name: /Folder access/ }).click(); await page.getByText("Protected files and folders").first().waitFor(); };
const protect = async (page, path) => { await page.locator("#protect-path").fill(path); await page.getByRole("button", { name: /^Protect$/ }).click(); await page.waitForTimeout(250); };

await check("P-01", "Settings lists protected paths with the agreed wording; a missing one says Not found", () => use("/?page=settings", { respond: plus(...NEW) }, async (page) => {
  await folders(page);
  const text = await page.locator(".settings-page").innerText();
  for (const phrase of ["Never cleaned, moved or removed by FilePorter, including everything inside a protected folder.", "Applies to junk, leftover-app and system cleanups.", "/Users/sam/Projects/thesis", "/Users/sam/Documents/contract.pdf", "Not found"])
    expect(text.includes(phrase), `missing: ${phrase}`);
  expect(!/all cleanups/i.test(text), "claims all cleanups");
  expect(await page.getByRole("button", { name: "Stop protecting /Users/sam/Documents/contract.pdf" }).count(), "a missing entry can’t be removed");
  return "wording, two rows, Not found";
}));

await check("P-02", "Adding a path sends it as given and shows the returned list; adding it twice is fine", () => use("/?page=settings", { respond: plus(...NEW) }, async (page) => {
  await folders(page);
  await resetCalls(page);
  await protect(page, "/Users/sam/Taxes");
  await protect(page, "/Users/sam/Taxes");
  const added = (await calls(page)).filter((c) => c.cmd === "protected_paths_add");
  expect(added.length === 2 && added.every((c) => c.req.path === "/Users/sam/Taxes"), `bad calls ${JSON.stringify(added)}`);
  expect((await page.getByText("/Users/sam/Taxes", { exact: true }).count()) === 1, "duplicate row after adding twice");
  return "one row after two adds";
}));

await check("P-03", "The backend's error messages are shown as given", () => use("/?page=settings", { respond: plus(...NEW) }, async (page) => {
  await folders(page);
  const cases = [["Documents/x", "Choose a file or folder by its full path."], ["/", "That is a whole drive. Protect a folder on it instead."],
    ["/Users/sam", "That would protect your whole home folder and block every cleanup. Choose a folder inside it."], ["/Users/sam/missing", "That file or folder doesn't exist."]];
  for (const [path, message] of cases) { await protect(page, path); expect((await page.getByRole("alert").innerText()).trim() === message, `“${path}” showed “${await page.getByRole("alert").innerText().catch(() => "nothing")}”`); }
  return `${cases.length} messages shown unchanged`;
}));

await check("P-04", "A full list says so and the backend's message is shown", () => use("/?page=settings", { respond: plus(...NEW), storage: {} }, async (page) => {
  await page.evaluate(() => { window.__PROTECTED__ = { limit: 2, items: [
    { path: "/Users/sam/a", addedAt: "2026-12-22T09:00:00Z", exists: true, isFolder: true }, { path: "/Users/sam/b", addedAt: "2026-12-22T09:00:00Z", exists: true, isFolder: true }] }; });
  await folders(page);
  expect(await page.getByText(/The list is full/).count(), "no full-list line");
  expect(await page.locator("#protect-path").isDisabled(), "input still enabled when full");
  return "input disabled, full line shown";
}));

await check("P-05", "Remove sends the path exactly as listed", () => use("/?page=settings", { respond: plus(...NEW) }, async (page) => {
  await folders(page);
  await resetCalls(page);
  await page.getByRole("button", { name: "Stop protecting /Users/sam/Projects/thesis" }).click();
  await page.waitForTimeout(300);
  const [removed] = (await calls(page)).filter((c) => c.cmd === "protected_paths_remove");
  expect(removed?.req.path === "/Users/sam/Projects/thesis", `bad call ${JSON.stringify(removed)}`);
  expect(!(await page.getByText("/Users/sam/Projects/thesis", { exact: true }).count()), "row still shown");
  return "removed";
}));

await check("P-06", "Dropping a file or folder on the list protects it; a drop elsewhere does not", () => use("/?page=settings", { respond: plus(...NEW) }, async (page) => {
  await folders(page);
  await resetCalls(page);
  const box = await page.locator(".st-drop").boundingBox();
  const fire = (event, position, paths) => page.evaluate(([name, pos, list]) => { const h = window.__FP_LISTENERS__?.[name]; if (h) window["_" + h]({ event: name, id: 1, payload: { paths: list, position: pos } }); return !!h; }, [event, position, paths]);
  const wired = await fire("tauri://drag-drop", { x: box.x + 20, y: box.y + 10 }, ["/Users/sam/Dropped"]);
  expect(wired, "no drag-and-drop listener registered");
  await page.waitForTimeout(300);
  await fire("tauri://drag-drop", { x: 2, y: 2 }, ["/Users/sam/Elsewhere"]);
  await page.waitForTimeout(300);
  const added = (await calls(page)).filter((c) => c.cmd === "protected_paths_add").map((c) => c.req.path);
  expect(added.length === 1 && added[0] === "/Users/sam/Dropped", `added ${JSON.stringify(added)}`);
  return "inside → added, outside → ignored";
}));

await check("P-07", "Reminder is off by default; turning it on sends junk_nudge_set", () => use("/?page=settings", { respond: plus(...NEW) }, async (page) => {
  await folders(page);
  const toggle = page.getByRole("switch", { name: "Remind me when junk piles up" });
  expect((await toggle.getAttribute("aria-checked")) === "false", "on by default");
  await resetCalls(page);
  await toggle.click();
  expect(!(await calls(page)).some((c) => c.cmd === "junk_nudge_set"), "sent before Save");
  await page.getByRole("button", { name: "Save Changes" }).click();
  await page.waitForTimeout(300);
  const [set] = (await calls(page)).filter((c) => c.cmd === "junk_nudge_set");
  expect(set?.req.enabled === true && (await toggle.getAttribute("aria-checked")) === "true", "not turned on");
  return "off → on";
}));

await check("J-12", "junk_sweep is never called on its own; Free up space now calls it once and explains", () => use("/?page=overview", { overrides: withJunk({ junk_sweep: { purged: 3, purgedBytes: 734003200, failed: 0, quarantinedBytes: 104857600 } }) }, async (page) => {
  await page.waitForTimeout(3500);
  expect(!(await junkCalls(page, "junk_sweep")).length, "junk_sweep called without a click");
  await page.getByRole("button", { name: "Free up space now" }).click();
  await page.getByRole("status").filter({ hasText: /Freed/ }).waitFor();
  expect((await junkCalls(page, "junk_sweep")).length === 1, "not exactly one call");
  const text = await page.getByRole("status").filter({ hasText: /Freed/ }).innerText();
  expect(/3 items/.test(text) && /still set aside/.test(text), `message: ${text}`);
  return text;
}));

await check("J-13", "Nothing ready: Free up space now says so in plain words", () => use("/?page=overview", { overrides: withJunk({ junk_sweep: { purged: 0, purgedBytes: 0, failed: 0, quarantinedBytes: 0 } }) }, async (page) => {
  await page.waitForTimeout(1200);
  await page.getByRole("button", { name: "Free up space now" }).click();
  await page.getByText(/Nothing was ready to remove yet/).waitFor();
  return await page.getByText(/Nothing was ready/).innerText();
}));

await check("J-14", "The pile-up line shows only when the reminder is on and suggested, and opens System junk", () => use("/?page=overview", { overrides: withJunk({ junk_index_status: { entries: 22, staleCount: 0, ttlDays: 7, safeReclaimableBytes: 2147483648, nudgeEnabled: true, nudgeSuggested: true } }) }, async (page) => {
  await page.getByText(/rebuildable junk has piled up/).waitFor();
  expect(/About 2\.1 GB/.test(await page.getByText(/piled up/).innerText()), "size missing");
  await page.getByRole("button", { name: "Review it" }).click();
  await page.getByText("System junk", { exact: true }).first().waitFor();
  return "line shown; Review it opens the review";
}));
await check("J-15", "No pile-up line when the reminder is off, even if suggested", () => use("/?page=overview", { overrides: withJunk({ junk_index_status: { entries: 22, staleCount: 0, ttlDays: 7, safeReclaimableBytes: 2147483648, nudgeEnabled: false, nudgeSuggested: true } }) }, async (page) => {
  await page.waitForTimeout(1500);
  expect(!(await page.getByText(/piled up/).count()), "line shown with reminder off");
}));

await check("J-16", "The notice after a clean-up no longer says “system junk”, and a Trash-only run is undoable on a Mac", () => use("/?page=review", {
  overrides: withJunk({ junk_preview: fresh(fixture("junk_preview", "safe-caches")), junk_apply: { ...fixture("junk_apply", "applied"), quarantinedBytes: 0, trashedBytes: 52428800, toolsRun: 0 } }),
}, async (page) => {
  await page.getByText("System junk", { exact: true }).first().waitFor();
  await only(page, "System junk");
  await page.getByRole("button", { name: /^Clean up/ }).first().click();
  await page.getByRole("dialog").getByText(/kept for 7 days/i).first().waitFor();
  await confirmClean(page);
  await done(page);
  await page.getByRole("button", { name: /^Undo$/ }).first().waitFor();
  const notice = await page.locator(".review-note", { hasText: /You cleaned/ }).first().innerText();
  expect(!/system junk/i.test(notice) && /moved to (the )?Trash/.test(notice), `notice: ${notice}`);
  return notice.replace(/\s+/g, " ").slice(0, 120);
}));

await check("J-17", "The “protected” word in the skipped line opens Settings → Folder access", () => use("/?page=review", { overrides: withJunk({ junk_preview: fresh(fixture("junk_preview", "safe-caches")) }), respond: plus(...NEW) }, async (page) => {
  await page.getByText("System junk", { exact: true }).first().waitFor();
  await only(page, "System junk");
  await page.getByRole("button", { name: /^Clean up/ }).first().click();
  await page.getByRole("dialog").getByRole("button", { name: "protected" }).click();
  await page.getByText("Protected files and folders").first().waitFor();
  return "opened the protected list";
}));


// ---- Checks for the approved UI changes (R-078 to R-092) ----
const winCaps = () => ({ ...fixture("platform_capabilities", "windows"), });
const noErrors = (errors) => expect(!errors.length, `page errors: ${errors.join(" | ")}`);

await check("K-01", "History lists past junk clean-ups with Undo and the last Optimize run", () => use("/?page=history", { overrides: withJunk() }, async (page, errors) => {
  const box = page.getByLabel("Junk clean-ups");
  await box.waitFor();
  expect(await box.getByRole("button", { name: /^Undo$/ }).count() >= 1, "no Undo for an undoable clean-up");
  expect(await box.getByRole("button", { name: /^Optimize$/ }).count() === 1, "no Optimize button");
  await page.waitForTimeout(300);
  noErrors(errors);
  return (await box.innerText()).replace(/\s+/g, " ").slice(0, 140);
}));

await check("K-02", "Optimize only runs when clicked, shows its steps, and Undo calls junk_undo with the op id", () => use("/?page=history", { overrides: withJunk() }, async (page) => {
  await page.getByLabel("Junk clean-ups").waitFor();
  await page.waitForTimeout(500);
  expect((await junkCalls(page, "junk_optimize")).length === 0, "junk_optimize ran by itself");
  await page.getByRole("button", { name: /^Optimize$/ }).click();
  await page.getByText("Just now").first().waitFor();
  expect((await junkCalls(page, "junk_optimize")).length === 1, "junk_optimize was not called exactly once");
  await page.getByLabel("Junk clean-ups").getByRole("button", { name: /^Undo$/ }).first().click();
  await page.waitForTimeout(400);
  const undo = await junkCalls(page, "junk_undo");
  expect(undo.length === 1 && typeof undo[0].req?.opId === "string", `junk_undo calls: ${JSON.stringify(undo)}`);
  return "optimize x1, undo " + undo[0].req.opId;
}));

await check("K-03", "An older backend without the new commands: Optimize and the clean-up list are hidden and never called", () => use("/?page=history", { overrides: withJunk({ app_ping: { commands: ["app_ping", "platform_capabilities", "folders_list", "scans_latest", "history_list"] } }) }, async (page) => {
  await page.waitForTimeout(800);
  expect(!(await page.getByRole("button", { name: /^Optimize$/ }).count()), "Optimize shown without junk_optimize");
  expect(!(await junkCalls(page, "junk_history")).length, "junk_history called without being advertised");
  return "buttons hidden";
}));

await check("K-04", "Settings: Add folder / Add file use the backend picker; a closed picker is not an error", () => use("/?page=settings", { respond: plus(...NEW, "protected_paths_pick") }, async (page) => {
  await folders(page);
  await page.getByRole("button", { name: /Add folder/ }).click();
  await page.waitForTimeout(400);
  let pick = await junkCalls(page, "protected_paths_pick");
  expect(pick.length === 1 && pick[0].req?.kind === "folder", `folder pick: ${JSON.stringify(pick)}`);
  await page.getByRole("button", { name: /Add file/ }).click();
  await page.waitForTimeout(400);
  pick = await junkCalls(page, "protected_paths_pick");
  expect(pick.length === 2 && pick[1].req?.kind === "files", `file pick: ${JSON.stringify(pick)}`);
  await page.evaluate(() => { window.__PICK_CLOSED__ = true; });
  await page.getByRole("button", { name: /Add folder/ }).click();
  await page.waitForTimeout(400);
  expect(!(await page.locator(".st-error").count()), "closing the picker showed an error");
  expect(await page.getByText(/always protected/i).count() >= 1, "the Built in note is missing");
  return "picked folder, file, closed picker";
}));

await check("K-05", "Windows: a clean-up made for the holding folder (7 days, Undo) is never described as Trash", () => use("/?page=review", { overrides: withJunk({ platform_capabilities: winCaps(), junk_scan: WINDOWS_USER_DATA_SCAN, junk_preview: WINDOWS_USER_DATA_PREVIEW }) }, async (page) => {
  await page.getByText("System junk", { exact: true }).first().waitFor();
  await only(page, "System junk");
  await page.getByRole("button", { name: /^Clean up/ }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText(/kept for 7 days/i).first().waitFor();
  const text = (await dialog.locator(".review-note").allInnerTexts()).join(" ").replace(/\s+/g, " ");
  expect(/may hold your own files/i.test(text), `no user-data warning: ${text.slice(0, 200)}`);
  expect(!/Rebuildable caches are (kept|set aside)/i.test(text), "a review group was called a rebuildable cache");
  expect(!/Moved to (the )?Trash|Recycle Bin/.test(text), `a holding-folder group mentions Trash: ${text.slice(0, 200)}`);
  return text.slice(0, 140);
}));

await check("K-06", "Windows: a Trash-only clean-up says Recycle Bin, not Trash", () => use("/?page=review", {
  overrides: withJunk({ platform_capabilities: winCaps(), junk_preview: fresh(fixture("junk_preview", "safe-caches")), junk_apply: { ...fixture("junk_apply", "applied"), quarantinedBytes: 0, trashedBytes: 52428800, toolsRun: 0 } }),
}, async (page) => {
  await page.getByText("System junk", { exact: true }).first().waitFor();
  await only(page, "System junk");
  await page.getByRole("button", { name: /^Clean up/ }).first().click();
  await confirmClean(page);
  await done(page);
  await page.getByRole("button", { name: /^Undo$/ }).first().waitFor();
  const notice = await page.locator(".review-note", { hasText: /You cleaned/ }).first().innerText();
  expect(/Recycle Bin/.test(notice) && !/Trash/.test(notice), `notice: ${notice}`);
  return notice.replace(/\s+/g, " ").slice(0, 120);
}));

await check("K-07", "Item notes and size caveats are shown in the item's details", () => use("/?page=review", { overrides: withJunk({ platform_capabilities: winCaps(), junk_scan: WINDOWS_USER_DATA_SCAN, junk_preview: WINDOWS_USER_DATA_PREVIEW }) }, async (page) => {
  await page.getByText("System junk", { exact: true }).first().waitFor();
  const section = await open(page, "System junk");
  const row = section.getByText(/Old installers in Downloads/).first();
  await row.waitFor();
  await row.click();
  await page.waitForTimeout(400);
  const text = (await page.locator("body").innerText()).replace(/\s+/g, " ");
  expect(/Sizes are file sizes; the disk may use more/.test(text), "item note not shown");
  return "note shown";
}));

await check("K-08", "Everything protected: a friendly message and a button to the protected list, no raw error code", () => use("/?page=scan&show=organise", { respond: `(cmd, args) => { if (cmd === "categorize_preview" || cmd === "categorize_count") throw ${JSON.stringify(PREVIEW_ALL_PROTECTED)}; return (${plus(...NEW)})(cmd, args); }` }, async (page, errors) => {
  await chooseEntireComputer(page);
  await page.waitForTimeout(1500);
  const text = (await page.locator("body").innerText()).replace(/\s+/g, " ");
  expect(!/E_PATH_NOT_ALLOWED/.test(text), `raw error code visible: ${text.slice(Math.max(0, text.indexOf("E_PATH_NOT_ALLOWED") - 160), text.indexOf("E_PATH_NOT_ALLOWED") + 40)}`);
  expect(/protected, so nothing was changed/i.test(text), `no friendly message: ${text.slice(200, 900)}`);
  await page.getByRole("button", { name: /Open protected list/ }).first().click();
  await page.getByText("Protected files and folders").first().waitFor();
  return "friendly message and link";
}));


// ---- Checks for the five features that were built without a test (R-078, R-081, R-084, R-086, R-088) ----
const NUDGE_DUE = { entries: 22, staleCount: 0, ttlDays: 7, safeReclaimableBytes: 2147483648, nudgeEnabled: true, nudgeSuggested: true };

await check("K-09", "R-081: a plan with protected items left out says how many, and the link opens the protected list", () => use("/?page=scan", { overrides: { cleanup_preview: { skippedUserProtected: 4 } }, respond: plus(...NEW) }, async (page) => {
  await chooseEntireComputer(page);
  await page.waitForTimeout(1000);
  await page.locator(".scn-row input").first().click();
  await page.getByRole("region", { name: "Selected files" }).locator("select").selectOption("trash");
  await page.getByRole("button", { name: "Move to Trash…" }).click();
  await page.getByText(/4 items skipped because you protected them/).first().waitFor();
  await page.getByRole("button", { name: "Open protected list" }).first().click();
  await page.getByText("Protected files and folders").first().waitFor();
  return "line shown; link opens the list";
}));

await check("K-10", "R-081: no 'skipped' line when nothing was left out", () => use("/?page=scan", { overrides: { cleanup_preview: { skippedUserProtected: 0 } } }, async (page) => {
  await chooseEntireComputer(page);
  await page.waitForTimeout(1000);
  await page.locator(".scn-row input").first().click();
  await page.getByRole("region", { name: "Selected files" }).locator("select").selectOption("trash");
  await page.getByRole("button", { name: "Move to Trash…" }).click();
  await page.getByText(/Nothing has changed yet/).first().waitFor();
  expect(!(await page.getByText(/skipped because you protected/).count()), "the line shows with a zero count");
}));

await check("K-11", "R-078: 'Optimize suggested' and an Optimize button show only when the reminder is on and due", () => use("/?page=overview", { overrides: withJunk({ junk_index_status: NUDGE_DUE }) }, async (page) => {
  await page.getByText(/Optimize suggested/).waitFor();
  expect((await junkCalls(page, "junk_optimize")).length === 0, "Optimize ran by itself");
  await page.getByRole("button", { name: /^Optimize$/ }).click();
  await page.getByText("Just now").first().waitFor();
  expect((await junkCalls(page, "junk_optimize")).length === 1, "Optimize was not called once after the click");
  return "banner shown; runs only on click";
}));

await check("K-12", "R-078: no 'Optimize suggested' when the reminder is off, or when it is on but not due", () => use("/?page=overview", { overrides: withJunk({ junk_index_status: { ...NUDGE_DUE, nudgeEnabled: false } }) }, async (page) => {
  await page.waitForTimeout(1500);
  expect(!(await page.getByText(/Optimize suggested/).count()), "shown with the reminder off");
  await page.evaluate(() => {});
}).then(() => use("/?page=overview", { overrides: withJunk({ junk_index_status: { ...NUDGE_DUE, nudgeSuggested: false } }) }, async (page) => {
  await page.waitForTimeout(1500);
  expect(!(await page.getByText(/Optimize suggested/).count()), "shown when not due");
})));

await check("K-13", "R-084: each leftover reason gets a tag; a library cache looks different; 'could not be asked' is a weaker warning", () => use("/?page=review", { overrides: withJunk({ junk_orphans_scan: { supported: true, measuredAt: "2026-12-21T09:41:00Z", installedCount: 129, totalBytes: 600000000, apps: [
  { id: "com.old.app", bytes: 400000000, locations: ["~/Library/Caches/com.old.app"], lastModified: "2026-03-02T10:00:00Z", evidence: ["Not installed, from no installed vendor, and untouched for 30+ days", "Spotlight also finds no installed app with this name"] },
  { id: "libsomething", bytes: 200000000, locations: ["~/Library/Caches/libsomething"], lastModified: "2026-03-02T10:00:00Z", evidence: ["Looks like a library cache, not an app. It is usually rebuilt; check before removing.", "Spotlight could not be asked, so only the name was checked"] }] } }) }, async (page) => {
  await page.getByText("Leftovers from removed apps").first().waitFor().catch(() => {});
  const section = await open(page, "Leftovers from removed apps");
  await page.waitForTimeout(300);
  await section.getByText(/libsomething/).first().click();
  await page.waitForTimeout(400);
  const text = (await page.locator("body").innerText()).replace(/\s+/g, " ");
  expect(/Library cache/.test(text), "no 'Library cache' tag");
  expect(/Weaker evidence/.test(text), "no 'Weaker evidence' tag");
  return "tags shown";
}));

await check("K-14", "R-086: while a new scan is counted there is a way to stop measuring; it calls junk_cancel and a cancelled refresh shows no error", () => use("/?page=overview", { overrides: withJunk(), respond: `async (cmd) => {
  if (cmd === "junk_index_refresh") { await new Promise((resolve) => { window.__REFRESH_RELEASE__ = resolve; }); throw { code: "E_CANCELLED", message: "Cancelled.", retryable: false }; }
  if (cmd === "junk_cancel") { window.__REFRESH_RELEASE__?.(); return { stoppedJobs: 1 }; }
}` }, async (page, errors) => {
  await chooseEntireComputer(page);
  await page.getByRole("button", { name: /Scan again/ }).first().click();
  await page.getByText("Adding everything up").waitFor();
  // Offered once it takes long.
  await page.getByRole("button", { name: "Go On Without Them" }).click({ timeout: 25000 });
  await page.waitForTimeout(800);
  expect((await junkCalls(page, "junk_cancel")).length === 1, "junk_cancel was not called once");
  const text = (await page.locator("body").innerText()).replace(/\s+/g, " ");
  expect(!/Couldn.t measure app caches/.test(text), "a cancelled refresh was shown as an error");
  return "cancelled quietly";
}));

await check("K-15", "R-088: Stop in the clean-up dialog calls junk_cancel, and the result says items already moved can be undone", () => use("/?page=review", { overrides: withJunk({ junk_preview: fresh(fixture("junk_preview", "safe-caches")) }), respond: `async (cmd) => {
  if (cmd === "junk_apply") { await new Promise((resolve) => { window.__APPLY_RELEASE__ = resolve; }); return { ...window.__FP_FIXTURES__.junk_apply, cancelled: true }; }
  if (cmd === "junk_cancel") { window.__APPLY_RELEASE__?.(); return { stoppedJobs: 1 }; }
}` }, async (page) => {
  await page.getByText("System junk", { exact: true }).first().waitFor();
  await only(page, "System junk");
  await page.getByRole("button", { name: /^Clean up/ }).first().click();
  await confirmClean(page);
  await page.getByRole("button", { name: /^Stop/ }).click();
  await page.getByRole("dialog").getByRole("heading", { name: "Stopped" }).waitFor();
  expect((await junkCalls(page, "junk_cancel")).length >= 1, "junk_cancel was not called");
  const text = (await page.getByRole("dialog").innerText()).replace(/\s+/g, " ");
  expect(/can still be undone/i.test(text), `no undo reassurance: ${text.slice(0, 200)}`);
  return text.slice(0, 120);
}));

await check("K-16", "A result that counts more than the preview did never shows a number below zero", () => use("/?page=review", { overrides: withJunk({ junk_preview: fresh(fixture("junk_preview", "safe-caches")), junk_apply: { ...fixture("junk_apply", "applied"), moved: 70, skipped: 0, failed: 0, skippedReasons: [] } }) }, async (page) => {
  await page.getByText("System junk", { exact: true }).first().waitFor();
  await only(page, "System junk");
  await page.getByRole("button", { name: /^Clean up/ }).first().click();
  await confirmClean(page);
  await page.getByRole("dialog").getByRole("heading", { name: "Cleaned up" }).waitFor();
  const text = (await page.getByRole("dialog").innerText()).replace(/\s+/g, " ");
  expect(!/(^|\s)[-−]\s?\d/.test(text) && !/not cleaned/i.test(text), `the result says: ${text.slice(0, 240)}`);
  return text.slice(0, 120);
}));

// A removed app's caches are listed under System junk and under Leftovers. Whichever plan comes second finds them gone.
const GONE = { reason: "It is already gone", count: 1 };
await check("K-17", "Cleaning junk and leftovers together ends as 'Cleaned up' when the second plan finds a folder already gone", () => use("/?page=review", { overrides: withJunk({ junk_preview: fresh(fixture("junk_preview", "safe-caches")) }), respond: `async (cmd, args) => {
  if (cmd !== "junk_apply") return;
  window.__APPLIED__ = (window.__APPLIED__ ?? 0) + 1;
  return { ...${JSON.stringify(fixture("junk_apply", "applied"))}, opId: "op-both-" + window.__APPLIED__, moved: window.__APPLIED__ === 1 ? 64 : 63, skipped: window.__APPLIED__ === 1 ? 0 : 1, failed: 0, skippedReasons: window.__APPLIED__ === 1 ? [] : [${JSON.stringify(GONE)}] };
}` }, async (page) => {
  await page.getByText("System junk", { exact: true }).first().waitFor();
  await only(page, "System junk");
  await page.getByRole("checkbox", { name: "Select all in Leftovers from removed apps" }).check();
  await page.getByRole("button", { name: /^Clean up/ }).first().click();
  await confirmClean(page);
  await page.getByRole("dialog").getByRole("heading", { name: /^(Cleaned up|Partly done|Couldn’t clean up|Nothing was cleaned)$/ }).waitFor();
  const text = (await page.getByRole("dialog").innerText()).replace(/\s+/g, " ");
  expect((await junkCalls(page, "junk_apply")).length === 2, "both plans must run");
  expect(/Cleaned up/.test(text) && !/not cleaned|skipped|already gone/i.test(text), `the result says: ${text.slice(0, 260)}`);
  return text.slice(0, 140);
}));

await check("K-18", "When everything chosen was already gone, the result says so", () => use("/?page=review", { overrides: withJunk({ junk_preview: fresh(fixture("junk_preview", "safe-caches")), junk_apply: { ...fixture("junk_apply", "applied"), moved: 0, quarantinedBytes: 0, trashedBytes: 0, reviewedBytes: 0, skipped: 64, failed: 0, skippedReasons: [{ ...GONE, count: 64 }] } }) }, async (page) => {
  await page.getByText("System junk", { exact: true }).first().waitFor();
  await only(page, "System junk");
  await page.getByRole("button", { name: /^Clean up/ }).first().click();
  await confirmClean(page);
  await page.getByRole("dialog").getByRole("heading", { name: "Nothing was cleaned" }).waitFor();
  const text = (await page.getByRole("dialog").innerText()).replace(/\s+/g, " ");
  expect(/already gone/i.test(text), `no reason given: ${text.slice(0, 260)}`);
  return text.slice(0, 140);
}));

// FilePorter's own cache lies among the app caches, and FilePorter is always open while it cleans.
const OWN = { name: "com.fileporter.desktop", app: "com.fileporter.desktop", appName: "FilePorter", bytes: 348160, location: "~/Library/Caches/com.fileporter.desktop" };
const planWithOwn = (others) => { const plan = fresh(fixture("junk_preview", "safe-caches")), [first, ...rest] = plan.groups, busy = others ? first.busy : []; return { ...plan, itemCount: plan.itemCount + 1, totalBytes: plan.totalBytes + OWN.bytes, groups: [{ ...first, itemCount: first.itemCount + 1, bytes: first.bytes + OWN.bytes, ownerBusyCount: busy.length + 1, busy: [...busy, OWN] }, ...rest] }; };
const appliedWithOwn = (skipped) => ({ ...fixture("junk_apply", "applied"), moved: 65 - skipped, skipped, failed: 0, skippedReasons: [{ reason: "The app that owns it is open or could not be checked", count: skipped }] });
const cleanJunk = async (page) => {
  await page.getByText("System junk", { exact: true }).first().waitFor();
  await only(page, "System junk");
  await page.getByRole("button", { name: /^Clean up/ }).first().click();
  await page.getByRole("dialog").getByRole("button", { name: /^Move \d/ }).waitFor();
  const asked = (await page.getByRole("dialog").innerText()).replace(/\s+/g, " ");
  await confirmClean(page);
  await page.getByRole("dialog").getByRole("button", { name: "Done" }).waitFor();
  return { asked, said: (await page.getByRole("dialog").innerText()).replace(/\s+/g, " ") };
};
await check("K-19", "FilePorter's own cache is not counted, and nobody is asked to close FilePorter", () => use("/?page=review", { overrides: withJunk({ junk_preview: planWithOwn(false), junk_apply: appliedWithOwn(1) }) }, async (page) => {
  const { asked, said } = await cleanJunk(page);
  expect(/64 items/.test(asked) && !/65|app that is open/.test(asked), `the preview says: ${asked.slice(0, 300)}`);
  expect(/Cleaned up/.test(said) && !/skipped|not cleaned|FilePorter is open/.test(said), `the result says: ${said.slice(0, 260)}`);
  return said.slice(0, 120);
}));
await check("K-20", "Other open apps are still named, with the right number", () => use("/?page=review", { overrides: withJunk({ junk_preview: planWithOwn(true), junk_apply: appliedWithOwn(3) }) }, async (page) => {
  const { asked, said } = await cleanJunk(page);
  expect(/2 items belong to an app that is open/.test(asked), `the preview says: ${asked.slice(0, 400)}`);
  expect(/Partly done/.test(said) && /2 items skipped/.test(said) && /Spotify and Safari are open/.test(said) && !/FilePorter/.test(said), `the result says: ${said.slice(0, 300)}`);
  return said.slice(0, 200);
}));

// ---- Delete now (frees the held space) ----
const cleanedPage = async (page) => {
  await page.getByText("System junk", { exact: true }).first().waitFor();
  await only(page, "System junk");
  await page.getByRole("button", { name: /^Clean up/ }).first().click();
  await confirmClean(page);
  await done(page);
  await page.getByRole("button", { name: /^Undo$/ }).first().waitFor();
};
const DEL = { overrides: withJunk({ junk_preview: fresh(fixture("junk_preview", "safe-caches")) }) };

await check("D-01", "The notice says the space is not free yet and offers Delete now", () => use("/?page=review", DEL, async (page) => {
  await cleanedPage(page);
  const notice = await page.locator(".review-note", { hasText: /You cleaned/ }).first().innerText();
  expect(/free space grows/i.test(notice), `notice: ${notice}`);
  expect(await page.getByRole("button", { name: /^Delete Now$/ }).count() === 1, "no Delete now button");
  return notice.replace(/\s+/g, " ").slice(0, 160);
}));

await check("D-02", "Delete now asks first; Keep for undo cancels without calling junk_release", () => use("/?page=review", DEL, async (page) => {
  await cleanedPage(page);
  await page.getByRole("button", { name: /^Delete Now$/ }).click();
  await page.getByText(/for good\? This can’t be undone/).waitFor();
  expect(!(await junkCalls(page, "junk_release")).length, "junk_release called before confirming");
  await page.getByRole("button", { name: "Keep for undo" }).click();
  await page.getByRole("button", { name: /^Undo$/ }).first().waitFor();
  expect(!(await junkCalls(page, "junk_release")).length, "junk_release called after Keep for undo");
}));

await check("D-03", "Confirming calls junk_release once with the op id and shows the freed size", () => use("/?page=review", DEL, async (page) => {
  await cleanedPage(page);
  const before = await page.getByRole("button", { name: /^Undo$/ }).count();
  await page.getByRole("button", { name: /^Delete Now$/ }).first().click();
  await page.getByRole("button", { name: /^Delete Now$/ }).click();
  await page.getByText("Freed 105 MB.").first().waitFor();
  const rel = await junkCalls(page, "junk_release");
  expect(rel.length === 1 && Array.isArray(rel[0].req?.opIds) && rel[0].req.opIds.length === 1 && typeof rel[0].req.opIds[0] === "string", `calls: ${JSON.stringify(rel)}`);
  expect(await page.getByRole("button", { name: /^Undo$/ }).count() === before - 1, "notice still shown");
}));


// ---- Loading indicators: a delayed backend answer shows a calm status line, and it goes when the data arrives ----
/** Holds the given command until window.__L_RELEASE__() is called; every other command gets the normal fixture. */
const held = (cmd) => `async (c) => {
  if (c === "${cmd}") { await new Promise((resolve) => { window.__L_RELEASE__ = resolve; }); return undefined; }
}`;
const release = (page) => page.evaluate(() => window.__L_RELEASE__?.());

await check("L-01", "Loading: history shows 'Loading history…' while the list is awaited, and it goes when it arrives", () => use("/?page=history", { respond: held("history_list") }, async (page) => {
  await page.getByRole("status", { name: "Loading history" }).waitFor({ timeout: 5000 });
  await release(page);
  await page.getByRole("status", { name: "Loading history" }).waitFor({ state: "detached", timeout: 5000 });
  return "skeleton announced, then gone";
}));

await check("L-02", "Loading: a plan preview that takes time says 'Preparing the preview… Nothing has changed yet' and the line goes when the preview opens", () => use("/?page=scan", { respond: held("cleanup_preview") }, async (page) => {
  await chooseEntireComputer(page);
  await page.waitForTimeout(1000);
  await page.locator(".scn-row input").first().click();
  await page.getByRole("region", { name: "Selected files" }).locator("select").selectOption("trash");
  await page.getByRole("button", { name: "Move to Trash…" }).click();
  await page.getByRole("status").filter({ hasText: "Preparing the preview… Nothing has changed yet" }).waitFor({ timeout: 5000 });
  await release(page);
  await page.getByRole("status").filter({ hasText: "Preparing the preview… Nothing has changed yet" }).waitFor({ state: "detached", timeout: 5000 });
  return "status line shown, then gone";
}));

await check("L-03", "Loading: Settings shows 'Loading your protected list…' until the list arrives", () => use("/?page=settings", { respond: `async (c) => {
  if (c === "protected_paths_list") { await new Promise((resolve) => { window.__L_RELEASE__ = resolve; }); return undefined; }
  if (c === "app_ping") return { ...window.__FP_FIXTURES__.app_ping, commands: [...new Set([...window.__FP_FIXTURES__.app_ping.commands, ...${JSON.stringify(NEW)}])] };
}` }, async (page) => {
  await page.getByRole("button", { name: /Folder access/ }).click();
  await page.getByRole("status").filter({ hasText: "Loading your protected list" }).waitFor({ timeout: 5000 });
  await release(page);
  await page.getByText("/Users/sam/Projects/thesis").first().waitFor({ timeout: 5000 });
  expect(!(await page.getByText("Loading your protected list").count()), "the loading line stayed after the data arrived");
  return "shown, then replaced by the list";
}));

await check("L-04", "Loading: Known storage locations shows 'Measuring…' until the measurement arrives", () => use("/?page=storage", { respond: `async (c) => {
  if (c === "space_insights") { await new Promise((resolve) => { window.__L_RELEASE__ = resolve; }); return { supported: true, measuredAt: "2026-12-16T00:00:00Z", measuredBytes: 100, complete: true, items: [] }; }
  if (c === "app_ping") return { ...window.__FP_FIXTURES__.app_ping, commands: [...new Set([...window.__FP_FIXTURES__.app_ping.commands, "storage_volumes", "space_insights"])] };
  if (c === "storage_volumes") return { supported: true, volumes: [] };
}` }, async (page) => {
  await page.getByRole("status").filter({ hasText: "Measuring. Large folders take longer" }).waitFor({ timeout: 5000 });
  await release(page);
  await page.getByRole("status").filter({ hasText: "Measuring. Large folders take longer" }).waitFor({ state: "detached", timeout: 5000 });
  return "shown, then gone";
}));

await check("M-01", "Junk-only clean-up shows the 3 options, sends the chosen handling, and asks to confirm after choosing", () => use("/?page=review", { overrides: withJunk() }, async (page) => {
  await page.getByText("System junk", { exact: true }).first().waitFor();
  await only(page, "System junk");
  await resetCalls(page);
  await page.getByRole("button", { name: /^Clean up/ }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("radio").first().waitFor();
  expect((await dialog.getByRole("radio").count()) === 3, "expected 3 options");
  expect(await dialog.getByRole("radio", { name: /Zip/ }).isDisabled(), "zip should be off for caches");
  expect((await junkCalls(page, "junk_preview")).every((c) => c.req.handling === "trash"), "default handling is not trash");
  await dialog.getByRole("radio", { name: /review folder/i }).check();
  await page.waitForTimeout(500);
  const previews = await junkCalls(page, "junk_preview");
  expect(previews.at(-1).req.handling === "reviewFolder", `handling not sent: ${JSON.stringify(previews.at(-1).req)}`);
  await dialog.getByRole("button", { name: /^Move \d.* to Review Folder$/ }).click();
  await dialog.getByRole("heading", { name: "Are you sure?" }).waitFor();
  expect(!(await junkCalls(page, "junk_apply")).length, "applied before the confirmation");
  return "3 options, handling=reviewFolder sent, confirmation shown";
}));

await check("M-02", "The i panel names the app that holds each blocked item and where it is", () => use("/?page=review", { overrides: withJunk() }, async (page) => {
  await page.getByText("System junk", { exact: true }).first().waitFor();
  await only(page, "System junk");
  await page.getByRole("button", { name: /^Clean up/ }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: /Show which items are blocked/ }).click();
  const text = await dialog.locator(".review-busy-list").innerText();
  expect(/Spotify \(com\.spotify\.client\)/.test(text), `no app name: ${text.slice(0, 200)}`);
  expect(/in ~\/Library/.test(text), `no location: ${text.slice(0, 200)}`);
  return text.split("\n").slice(0, 3).join(" / ");
}));

// ---- The clean-up flow: what to scan, scanning, confirm, run, result, undo ----
const FLOW_COMMANDS = ["app_ping", "platform_capabilities", "folders_list", "folders_grant", "scans_latest", "files_scan", "suggestions_list", "regenerable_folders_list", "cleanup_preview", "operation_apply", "operation_undo", "operation_detail", "regenerable_folders_preview", ...JUNK_COMMANDS];
/**
 * A backend that runs file operations through events, as the real one does. Results are read from window.__FLOW__:
 * `end` is the final event of operation_apply, `detail` the per-file record, `hold` keeps the operation running.
 */
const flow = (options = {}) => `(() => {
  window.__FLOW__ = { end: { succeeded: 1, skipped: 0, failed: 0, status: "completed" }, detail: [], hold: false, ...${JSON.stringify(options)} };
  window.__FP_EMIT__ = (event, payload) => { const h = window.__FP_LISTENERS__?.[event]; if (h) window["_" + h]({ event, id: 1, payload }); };
  let n = 0;
  return (cmd, args) => {
    const F = window.__FLOW__, emit = window.__FP_EMIT__;
    const finish = (operationId, end) => setTimeout(() => emit("op://completed", { operationId, kind: "cleanup", title: "Clean up", undoable: true, detail: "", ...end }), 60);
    if (cmd === "app_ping") return { ...window.__FP_FIXTURES__.app_ping, commands: ${JSON.stringify(FLOW_COMMANDS)} };
    if (cmd === "cleanup_preview" && F.files) return { ...window.__FP_FIXTURES__.cleanup_preview, expiresAt: "2099-01-01T00:00:00Z", actionCount: args.req.fileIds.length, ...F.plan,
      actions: args.req.fileIds.slice(0, F.plan?.actionCount ?? 9999).map((id, i) => ({ actionId: "a" + i, action: "trash", fileId: id, name: "file-" + i + ".zip", from: "/mock/" + id, sizeBytes: 1000 })) };
    if (cmd === "operation_apply") { const operationId = "op-files-" + (++n); F.applied = operationId; if (!F.hold) finish(operationId, F.end); return { operationId }; }
    if (cmd === "operation_undo") { const operationId = "op-undo-" + (++n); finish(operationId, { succeeded: 1, skipped: 0, failed: 0, status: "completed" }); return { operationId }; }
    if (cmd === "operation_detail") return { summary: { operationId: args.req.id, kind: "cleanup", title: "", status: F.end.status, itemCount: 1, succeeded: 1, failed: 0, skipped: 0, startedAt: "2026-12-22T09:00:00Z", undoable: true, detail: "" }, items: F.detail };
    if (cmd === "folders_grant" && F.grant) { window.__FP_FIXTURES__.folders_list = [...window.__FP_FIXTURES__.folders_list, F.grant]; return { folder: F.grant }; }
    if (cmd === "files_scan" && F.holdScan) { const operationId = "op-scan-" + (++n); (F.scans ??= []).push({ operationId, folderId: args.req.folderId }); return { operationId, scanId: "scan-" + args.req.folderId }; }
    if (cmd === "operation_cancel" && F.holdScan) { setTimeout(() => emit("op://completed", { operationId: args.req.operationId, kind: "scan", title: "Scan", undoable: false, detail: "", succeeded: 0, skipped: 0, failed: 0, status: "cancelled" }), 30); return null; }
  };
})()`;
const FILES = { files: true };
const startClean = async (page) => { await page.getByRole("button", { name: /^Clean up/ }).first().click(); await confirmClean(page); };
const undoAll = async (page) => {
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: /^Undo$/ }).click();
  await dialog.getByRole("button", { name: "Yes, Undo" }).click();
  await dialog.getByRole("heading", { name: /undo/i }).filter({ hasNotText: "?" }).filter({ hasNotText: "Undoing" }).waitFor();
};
const TEMP = "Temporary files";
const TWO = [{ id: "fld-downloads", displayName: "Downloads", path: "/Users/alex/Downloads", grantedAt: "2026-12-12T09:30:00Z", available: true }, { id: "fld-pictures", displayName: "Pictures", path: "/Users/alex/Pictures", grantedAt: "2026-12-12T09:31:00Z", available: true }];

await check("N-01", "Bug 3: files skipped, junk cleaned: Undo covers the junk run only, never an older operation", () => use("/?page=review", { overrides: withJunk(), respond: flow({ ...FILES, end: { succeeded: 0, skipped: 1, failed: 0, status: "completed" } }) }, async (page) => {
  await only(page, "System junk");
  await page.getByRole("checkbox", { name: `Select all in ${TEMP}` }).check();
  await startClean(page);
  await page.getByRole("dialog").getByRole("heading", { name: "Partly done" }).waitFor();
  await undoAll(page);
  expect(!(await junkCalls(page, "operation_undo")).length, "operation_undo called although no file was changed");
  expect((await junkCalls(page, "junk_undo")).map((c) => c.req.opId).join() === "op_01HABC", "junk run not undone");
}));

await check("N-02", "Bug 3: files and junk cleaned together: one Undo puts both back, by the ids of this run", () => use("/?page=review", { overrides: withJunk(), respond: flow(FILES) }, async (page) => {
  await only(page, "System junk");
  await page.getByRole("checkbox", { name: `Select all in ${TEMP}` }).check();
  await startClean(page);
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Done" }).waitFor();
  const applied = (await junkCalls(page, "operation_apply")).length;
  await undoAll(page);
  const undone = (await junkCalls(page, "operation_undo")).map((c) => c.req.id);
  expect(applied === 1 && undone.join() === "op-files-1", `operation_undo: ${undone}`);
  expect((await junkCalls(page, "junk_undo")).length === 1, "junk run not undone");
  return undone.join();
}));

await check("N-03", "Bug 8 and result screen: a skipped file is named with its reason, and only what moved leaves the list", () => use("/?page=review", { overrides: withJunk(), respond: flow({ ...FILES, end: { succeeded: 0, skipped: 1, failed: 0, status: "completed" } }) }, async (page) => {
  await only(page, TEMP);
  await page.getByRole("button", { name: /^Clean up/ }).first().click();
  await page.getByRole("dialog").getByRole("button", { name: /^Move \d/ }).waitFor();
  const [plan] = await junkCalls(page, "cleanup_preview");
  await page.evaluate((fileId) => { window.__FLOW__.detail = [{ itemId: "i0", action: "trash", name: "file-0.zip", from: "/mock/" + fileId, outcome: "skipped", error: { code: "E_FILE_IN_USE", message: "Another app is using this file.", retryable: true } }]; }, plan.req.fileIds[0]);
  await confirmClean(page);
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Done" }).waitFor();
  const text = (await dialog.innerText()).replace(/\s+/g, " ");
  expect(!/Cleaned up/.test(text) && /1 item skipped/.test(text) && /file-0\.zip/.test(text) && /Another app is using this file/.test(text), text);
  expect(!(await dialog.getByRole("button", { name: /^Undo$/ }).count()), "Undo offered although nothing changed");
  await done(page);
  expect(await category(page, TEMP).count(), "a row that was not cleaned left the list");
  return text.slice(0, 140);
}));

await check("N-04", "Bug 8: protected and online-only files are named as such, not as “changed since the scan”", () => use("/?page=review", { overrides: withJunk(), respond: flow({ ...FILES, plan: { actionCount: 1, skippedUserProtected: 1 } }) }, async (page) => {
  await page.getByRole("button", { name: /Clear selection/ }).click().catch(() => {});
  await page.getByRole("checkbox", { name: `Select all in ${TEMP}` }).check();
  await page.getByRole("button", { name: /^Clean up/ }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText(/left out because you protected/).waitFor();
  expect(!(await dialog.getByText(/changed or moved since the scan/).count()), "a protected file is called changed");
}));

await check("N-05", "Bug 11: going on without the app caches keeps the junk that was already found", () => use("/?page=overview", { overrides: withJunk({ folders_list: [TWO[0]] }), respond: `async (cmd) => {
  if (cmd === "junk_index_refresh") { await new Promise((resolve) => { window.__REFRESH_RELEASE__ = resolve; }); throw { code: "E_CANCELLED", message: "Cancelled.", retryable: false }; }
  if (cmd === "junk_cancel") { window.__REFRESH_RELEASE__?.(); return { stoppedJobs: 1 }; }
}` }, async (page) => {
  const total = async () => (await page.locator(".fp-total").innerText()).trim();
  await page.locator(".fp-total").waitFor();
  const before = await total();
  await page.getByRole("button", { name: /Scan again/ }).first().click();
  // Offered once the caches have taken 20 seconds.
  await page.getByRole("button", { name: "Go On Without Them" }).click({ timeout: 25_000 });
  await page.locator(".fp-total").waitFor();
  expect(await total() === before, `total went from ${before} to ${await total()}`);
  return `${before} before and after`;
}));

await check("N-06", "Bug 12: after a junk clean-up that was only partly done, junk is measured again", () => use("/?page=review", { overrides: withJunk({ junk_apply: { ...fixture("junk_apply", "applied"), failed: 1 } }), respond: flow() }, async (page) => {
  await only(page, "System junk");
  await page.getByRole("button", { name: /^Clean up/ }).first().click();
  await resetCalls(page);
  await confirmClean(page);
  await page.getByRole("dialog").getByRole("heading", { name: "Partly done" }).waitFor();
  await page.waitForTimeout(300);
  expect((await junkCalls(page, "junk_scan")).length === 1, "junk was not measured again");
}));

await check("N-07", "Bug 13: undo in the notice keeps a run while some of it can still be restored, and drops it once all is back", () => use("/?page=review", { overrides: withJunk({ junk_undo: { ...fixture("junk_undo", "restored"), failed: 1 } }), respond: flow() }, async (page) => {
  await cleanedPage(page);
  const undo = page.locator(".review-note", { hasText: /You cleaned/ }).getByRole("button", { name: /^Undo$/ });
  await undo.click();
  await page.waitForTimeout(500);
  expect(await undo.count() === 1, "a run that is only half undone left the list");
  await page.evaluate(() => { window.__FP_FIXTURES__.junk_undo.failed = 0; });
  await undo.click();
  await page.waitForTimeout(500);
  expect(await undo.count() === 0, "a run that is undone is still offered");
}));

await check("N-08", "Bug 13: a run undone in the result screen or in History is no longer offered on the review", () => use("/?page=review", { overrides: withJunk(), respond: flow() }, async (page) => {
  await only(page, "System junk");
  await startClean(page);
  await page.getByRole("dialog").getByRole("button", { name: "Done" }).waitFor();
  await undoAll(page);
  await done(page);
  await page.waitForTimeout(300);
  expect(!(await page.getByText(/You cleaned/).count()), "still offered after the result screen's Undo");
  await page.evaluate(() => localStorage.setItem("fileporter:junk-recent", JSON.stringify([{ opId: "op_01", at: new Date().toISOString(), moved: 63, quarantinedBytes: 1000, trashedBytes: 0, days: 7 }])));
  await page.goto(page.url().replace(/\?.*/, "?page=history"), { waitUntil: "networkidle" });
  await page.getByLabel("Junk clean-ups").getByRole("button", { name: /^Undo$/ }).first().click();
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => localStorage.getItem("fileporter:junk-recent")) === "[]", "History's Undo left the run on the list");
}));

await check("N-09", "Bug 14: a review-folder run says so in the result and in the notice, and can be undone", () => use("/?page=review", { overrides: withJunk({ junk_apply: fixture("junk_apply", "review-folder"), junk_preview: { ...fresh(fixture("junk_preview", "safe-caches")), itemCount: 3 } }), respond: flow() }, async (page) => {
  await only(page, "System junk");
  await page.getByRole("button", { name: /^Clean up/ }).first().click();
  await page.getByRole("dialog").getByRole("radio", { name: /review folder/i }).check();
  await page.waitForTimeout(400);
  await confirmClean(page);
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("heading", { name: "Cleaned up" }).waitFor();
  const text = (await dialog.innerText()).replace(/\s+/g, " ");
  expect(/Moved 3 items to the review folder/.test(text) && /No space is freed until/.test(text), text);
  expect(await dialog.getByRole("button", { name: /^Undo$/ }).count(), "no Undo");
  await done(page);
  const notice = await page.locator(".review-note", { hasText: /You cleaned/ }).innerText();
  expect(/734 MB was moved to your review folder/.test(notice) && !/\b0 B\b|Trash/.test(notice), notice);
  return notice.replace(/\s+/g, " ").slice(0, 120);
}));

await check("N-10", "Clean Up inside a category cleans only that category's ticked items; from the list, everything ticked", () => use("/?page=review", { overrides: withJunk(), respond: flow(FILES) }, async (page) => {
  await only(page, "System junk");
  await page.getByRole("checkbox", { name: `Select all in ${TEMP}` }).check();
  const rows = page.getByRole("dialog").locator(".review-cleanlist b");
  await open(page, "System junk");
  await page.getByText("Cleans only system junk.").waitFor();
  await page.getByRole("button", { name: /^Clean up/ }).first().click();
  await page.getByRole("dialog").getByRole("button", { name: /^Move \d/ }).waitFor();
  const inside = await rows.allInnerTexts();
  await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: "Back to Ready to clean" }).click();
  await page.getByRole("button", { name: /^Clean up/ }).first().click();
  await page.getByRole("dialog").getByRole("button", { name: /^Move \d/ }).waitFor();
  const all = await rows.allInnerTexts();
  expect(inside.join() === "System junk" && all.length === 2 && all.includes(TEMP), `inside: ${inside}; list: ${all}`);
  return `inside: ${inside}; list: ${all.join(", ")}`;
}));

await check("N-11", "System-wide junk: the confirmation and the result say it is deleted for good, and no Undo is offered", () => use("/?page=review", { overrides: withJunk(), respond: flow() }, async (page) => {
  await only(page, "System-wide junk");
  await startClean(page);
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Done" }).waitFor();
  const text = (await dialog.innerText()).replace(/\s+/g, " ");
  expect(/deleted for good/i.test(text), text);
  expect(!(await dialog.getByRole("button", { name: /^Undo$/ }).count()), "Undo offered for a permanent clean-up");
  return text.slice(0, 160);
}));

await check("N-12", "A running clean-up offers Stop and ignores Esc; it ends on the result with Done focused", () => use("/?page=review", { overrides: withJunk(), respond: flow({ ...FILES, hold: true }) }, async (page) => {
  await only(page, TEMP);
  await startClean(page);
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("heading", { name: "Cleaning up" }).waitFor();
  await dialog.getByRole("button", { name: "Stop" }).waitFor();
  await page.keyboard.press("Escape");
  expect(await dialog.getByRole("heading", { name: "Cleaning up" }).count(), "Esc closed a running clean-up");
  await page.waitForFunction(() => window.__FLOW__.applied);
  const brain = () => page.evaluate(async () => (await import("/src/brain/feed.ts")).brainBlocks().clean.live);
  expect(await brain(), "the brain does not show the running clean-up");
  await page.evaluate(() => window.__FP_EMIT__("op://completed", { operationId: window.__FLOW__.applied, kind: "cleanup", title: "", undoable: true, detail: "", succeeded: 1, skipped: 0, failed: 0, status: "completed" }));
  await dialog.getByRole("heading", { name: /Cleaned up|Partly done/ }).waitFor();
  expect((await page.evaluate(() => document.activeElement?.textContent)) === "Done", "Done is not focused");
  expect(!(await brain()), "the brain still runs after the clean-up");
}));

const chooseScreen = async (page) => { await page.getByRole("button", { name: /Choose (Folders|What to Scan)/ }).click(); await page.getByRole("heading", { name: "What to scan" }).waitFor(); };

await check("N-13", "What to scan: only ticked folders are scanned, none ticked disables Scan, Add a Folder uses the picker", () => use("/?page=overview", { overrides: withJunk({ folders_list: TWO }), respond: flow({ grant: { id: "fld-movies", displayName: "Movies", path: "/Users/alex/Movies", grantedAt: "2026-12-22T09:30:00Z", available: true } }) }, async (page) => {
  await chooseScreen(page);
  const scan = page.getByRole("button", { name: /^Scan$/ });
  await page.getByRole("checkbox", { name: "Scan Downloads" }).uncheck();
  await page.getByRole("checkbox", { name: "Scan Pictures" }).uncheck();
  expect(await scan.isDisabled(), "Scan is enabled with nothing ticked");
  await page.getByText("Tick at least one folder.").waitFor();
  await page.getByRole("button", { name: "Add a Folder…" }).click();
  await page.getByRole("checkbox", { name: "Scan Movies" }).waitFor();
  expect(await page.getByRole("checkbox", { name: "Scan Movies" }).isChecked(), "the new folder is not ticked");
  await resetCalls(page);
  await scan.click();
  await page.waitForTimeout(1200);
  const scanned = (await junkCalls(page, "files_scan")).map((c) => c.req.folderId);
  expect(scanned.join() === "fld-movies", `scanned ${scanned}`);
  return `scanned ${scanned}`;
}));

await check("N-14", "Scanning: folders run one after another with real counts; it is still shown after a tab change; Stop Scanning stops", () => use("/?page=overview", { overrides: withJunk({ folders_list: TWO }), respond: flow({ holdScan: true }) }, async (page) => {
  await chooseScreen(page);
  await page.getByRole("button", { name: /^Scan$/ }).click();
  await page.getByRole("heading", { name: "Scanning" }).waitFor();
  await page.waitForFunction(() => window.__FLOW__.scans?.length === 1);
  await page.evaluate(() => window.__FP_EMIT__("scan://progress", { operationId: window.__FLOW__.scans[0].operationId, filesScanned: 1234, foldersScanned: 12, totalBytes: 1 }));
  await page.getByText("1,234 files checked in Downloads").waitFor();
  const rows = (await page.getByRole("list", { name: "Folders" }).innerText()).replace(/\s+/g, " ");
  expect(rows === "Downloads Checking Pictures Waiting", rows);
  await page.getByRole("button", { name: "Apps", exact: true }).first().click();
  await page.waitForTimeout(500);
  await page.getByRole("button", { name: /^Clean$/ }).first().click();
  await page.getByText("1,234 files checked in Downloads").waitFor();
  await page.getByRole("button", { name: "Stop Scanning" }).click();
  await page.getByRole("heading", { name: "Scanning" }).waitFor({ state: "detached" });
  const cancels = (await junkCalls(page, "operation_cancel")).length, scans = (await junkCalls(page, "files_scan")).length;
  expect(cancels === 1 && scans === 1, `${cancels} cancel(s), ${scans} scan(s) started`);
  return rows;
}));

await check("N-15", "The brain follows Clean: nothing running at rest, and the share of ticked items", () => use("/?page=review", { overrides: withJunk(), respond: flow() }, async (page) => {
  const block = () => page.evaluate(async () => (await import("/src/brain/feed.ts")).brainBlocks().clean);
  await page.getByRole("button", { name: /Clear selection/ }).click();
  await page.waitForTimeout(200);
  const none = await block();
  await page.getByRole("checkbox", { name: "Select all in System junk" }).check();
  await page.waitForTimeout(200);
  const some = await block();
  expect(!none.live && none.p === 0 && none.sel === 0 && some.sel > 0 && some.sel < 1, JSON.stringify({ none, some }));
  return `ticked share ${some.sel.toFixed(2)}`;
}));

await browser.close();
fs.mkdirSync("reports", { recursive: true });
fs.writeFileSync(process.env.JUNK_OUT ?? "reports/e2e-junk.json", JSON.stringify({ at: new Date().toISOString(), results }, null, 1));
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
