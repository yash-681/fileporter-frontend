// The Apps page on the desktop: real list (apps_list), removal through apps_preview then junk_apply, Undo through junk_undo.
// Runs on the mock backend with inline data shaped like bindings AppsList / InstalledApp / JunkPlan / JunkApplyResult.
// Usage: npm run dev (other terminal), then `npm run e2e:apps`.
import { APPS, respond } from "./apps-mock.mjs";
import { calls, launch, openPage, resetCalls } from "./lib.mjs";

const COMMANDS = ["app_ping", "platform_capabilities", "folders_list", "scans_latest", "suggestions_list", "junk_scan", "junk_preview", "junk_apply", "junk_undo", "apps_list", "apps_preview", "apps_icons"];
const pingFor = (os = "macos", commands = COMMANDS) => ({ app_ping: { os, osVersion: os === "macos" ? "Mac OS 15.2.0" : "Windows 11", commands } });
const options = (extra = {}, os = "macos") => ({ overrides: pingFor(os, extra.commands), respond: respond(extra) });

const results = [];
// E2E_ONLY=A-02,A-05 runs just those. E2E_SHARD=1/3 runs every third one, so the suite can be split over several processes.
const [shard, shards] = (process.env.E2E_SHARD ?? "1/1").split("/").map(Number);
let seen = 0;
async function check(id, title, fn) {
  if (process.env.E2E_ONLY ? !process.env.E2E_ONLY.split(",").includes(id) : seen++ % shards !== shard - 1) return;
  const started = Date.now();
  try { const detail = await fn(); results.push({ id, title, ok: true, detail: detail ?? "", ms: Date.now() - started }); console.log(`✔ ${id} ${title}`); }
  catch (e) { results.push({ id, title, ok: false, detail: String(e.message ?? e).replace(/\n/g, " / "), ms: Date.now() - started }); console.log(`✘ ${id} ${title}\n    ${String(e.message ?? e).replace(/\n/g, " / ")}`); }
}
const expect = (cond, msg) => { if (!cond) throw new Error(msg); };
const browser = await launch();
const use = async (opts, fn) => {
  const s = await openPage(browser, "/?page=apps", opts);
  try { return await fn(s.page, s.errors); } finally { await s.context.close(); }
};
const of = async (page, cmd) => (await calls(page)).filter((c) => c.cmd === cmd);
const select = (page, name) => page.getByRole("checkbox", { name: `Select ${name}` }).check();
/** The confirmation, the progress and the result are screens in the page, so everything is looked for there. */
const dialog = (page) => page.locator(".apps-screen");
const heading = (page) => page.getByRole("heading", { level: 1 });
const remove = async (page, ...names) => { for (const n of names) await select(page, n); await page.locator(".apps-remove").click(); await dialog(page).waitFor(); };
const RUN = [...COMMANDS, "junk_history", "junk_cancel"];

await check("A-01", "The list shows real app names and sizes from apps_list", () => use(options(), async (page) => {
  const list = page.locator(".apps-list");
  await list.waitFor();
  const text = await list.innerText();
  for (const word of ["Xcode", "Slack", "Spotify", "38.2 GB", "620 MB"]) expect(text.includes(word), `missing “${word}” in: ${text.slice(0, 200)}`);
  expect(!/Adobe|Premiere|Final Cut/.test(await page.locator("main, body").first().innerText()), "sample apps leaked into the desktop page");
  expect((await of(page, "apps_list")).length === 1, "apps_list should be called once");
  return "3 rows";
}));

await check("A-18", "Real icons replace the letter tiles; an app without one keeps its tile; apps_icons asks by id only", () => use(options(), async (page) => {
  await page.locator(".apps-list").waitFor();
  await page.locator(".apps-list img.apps-icon.real").first().waitFor({ timeout: 5000 });
  const real = await page.locator(".apps-list img.apps-icon.real").count();
  const tiles = await page.locator(".apps-list span.apps-icon").count();
  expect(real === 2 && tiles === 1, `expected 2 icons and 1 tile, got ${real} and ${tiles}`);
  const [icons] = await of(page, "apps_icons");
  expect(icons && icons.req.appIds.includes("com.tinyspeck.slackmacgap") && !JSON.stringify(icons.req).includes("/"), `bad request ${JSON.stringify(icons?.req)}`);
  return "2 icons, 1 tile";
}));

await check("A-19", "An older backend without apps_icons keeps the letter tiles and never asks", () => use(options({ commands: COMMANDS.filter((c) => c !== "apps_icons") }), async (page) => {
  await page.locator(".apps-list").waitFor();
  await page.waitForTimeout(500);
  expect((await page.locator(".apps-list img.apps-icon.real").count()) === 0, "icons shown without the command");
  expect((await of(page, "apps_icons")).length === 0, "apps_icons called on an older backend");
  return "tiles only";
}));

await check("A-02", "A loading state shows while apps_list runs", () => use(options({ holdList: true }), async (page) => {
  await page.getByRole("status", { name: "Finding your apps" }).waitFor({ timeout: 5000 });
  expect(!(await page.locator(".apps-list").count()), "list shown while still loading");
  await page.evaluate(() => window.__RELEASE_LIST__());
  await page.locator(".apps-list").waitFor({ timeout: 5000 });
  expect(!(await page.getByRole("status", { name: "Finding your apps" }).count()), "loading state stayed");
}));

await check("A-03", "Unknown last-used dates are said plainly", () => use(options(), async (page) => {
  const row = page.locator(".apps-item", { hasText: "Spotify" });
  expect(!/last use/i.test(await row.innerText()), "a line that says nothing");
  await page.locator(".apps-sort select").selectOption("used");
  const text = await row.innerText();
  expect(/last use not known/i.test(text), `no unknown text: ${text}`);
}));

await check("A-03b", "Recently used: open apps first, then the latest; not used for longest is the other way round; unknown is last in both", () => use(options(), async (page) => {
  const order = async (sort) => { await page.locator(".apps-sort select").selectOption(sort); return (await page.locator(".apps-row-text").allInnerTexts()).map((t) => t.split("\n").pop()); };
  const days = (t) => /open now/i.test(t) ? -1 : /not known/.test(t) ? null : /today/.test(t) ? 0 : /yesterday/.test(t) ? 1 : /over a year/.test(t) ? 400 : Number(/\d+/.exec(t)[0]) * (/week/.test(t) ? 7 : /month/.test(t) ? 30 : 1);
  for (const [sort, dir] of [["used", 1], ["unused", -1]]) {
    const all = (await order(sort)).map(days), known = all.filter((d) => d !== null);
    expect(all.slice(known.length).every((d) => d === null) && known.every((d, i) => !i || dir * (d - known[i - 1]) >= 0), `${sort}: ${JSON.stringify(all)}`);
  }
}));

await check("A-04", "A running app says 'open now'", () => use(options(), async (page) => {
  const row = page.locator(".apps-item", { hasText: "Slack" });
  expect(/open now/i.test(await row.innerText()), "no 'open now' on Slack");
  expect(!/open now/i.test(await page.locator(".apps-item", { hasText: "Xcode" }).innerText()), "Xcode wrongly marked open");
}));

await check("A-05", "Removing: apps_preview by id and keys (no paths), junk_apply only after confirming", () => use(options(), async (page) => {
  await select(page, "Xcode");
  await resetCalls(page);
  await page.getByRole("button", { name: /^Remove 1 App…$/ }).click();
  const dlg = dialog(page);
  await dlg.getByRole("button", { name: /Move 1 to Trash/ }).waitFor();
  const previews = await of(page, "apps_preview");
  // React's dev double-run of effects can ask twice; every ask must be identical.
  expect(previews.length >= 1 && previews.every((p) => JSON.stringify(p.req) === JSON.stringify(previews[0].req)), `apps_preview asked differently: ${JSON.stringify(previews.map((p) => p.req))}`);
  const req = previews[0].req;
  expect(req.selections.length === 1 && req.selections[0].appId === "com.apple.dt.Xcode", `bad selection ${JSON.stringify(req)}`);
  expect(JSON.stringify(req.selections[0].keys) === JSON.stringify(["app", "cache", "prefs"]), `keys: ${JSON.stringify(req.selections[0].keys)}`);
  expect(req.handling === "trash", `handling ${req.handling}`);
  expect(!/[\\/]/.test(JSON.stringify(req).replace(/\\\//g, "")), `a path was sent: ${JSON.stringify(req)}`);
  expect(!(await of(page, "junk_apply")).length, "applied before confirming");
  await dlg.getByRole("button", { name: /Move 1 to Trash/ }).click();
  await dlg.getByRole("heading", { name: "Removed 1 app" }).waitFor({ timeout: 5000 });
  const applied = await of(page, "junk_apply");
  expect(applied.length === 1 && JSON.stringify(applied[0].req) === JSON.stringify({ planId: "jplan_apps01" }), `junk_apply ${JSON.stringify(applied.map((a) => a.req))}`);
  return "preview → confirm → apply";
}));

await check("A-06", "The dialog shows a checking state and the button waits for the preview", () => use(options({ previewDelay: 1500 }), async (page) => {
  await select(page, "Xcode");
  await page.getByRole("button", { name: /^Remove 1 App…$/ }).click();
  const dlg = dialog(page);
  await dlg.getByText("Checking what can be removed…").waitFor({ timeout: 1000 });
  const button = dlg.getByRole("button", { name: /Checking…/ });
  expect(await button.isDisabled(), "confirm button enabled while checking");
  await dlg.getByRole("button", { name: /Move 1 to Trash/ }).waitFor({ timeout: 5000 });
  expect(await dlg.getByRole("button", { name: /Move 1 to Trash/ }).isEnabled(), "button not enabled after the check");
}));

await check("A-07", "An open app can't be ticked; one opened after the list was read is called out and skipped", () => use(options({ opened: ["com.spotify.client"] }), async (page) => {
  const box = page.getByRole("checkbox", { name: "Select Slack" });
  expect(await box.isDisabled(), "an open app can be ticked");
  expect(/Open now, quit it first/.test(await page.locator(".apps-item", { hasText: "Slack" }).innerText()), "no reason beside it");
  await remove(page, "Xcode", "Spotify");
  const dlg = dialog(page);
  await dlg.getByText(/Spotify is open and can’t be removed until you quit it/).waitFor();
  expect(/it will be skipped/.test(await dlg.locator("li", { hasText: "Spotify" }).innerText()), "no skipped note on its row");
  await dlg.getByRole("button", { name: "Move 1 to Trash, 40.2 GB" }).waitFor();
  expect(!(await of(page, "junk_apply")).length, "applied on its own");
  await page.evaluate(() => window.__QUIT_APPS());
  await dlg.getByRole("button", { name: "Check Again" }).click();
  await dlg.getByRole("button", { name: /Move 2 to Trash/ }).waitFor();
  expect(/None of these apps is open/.test(await dlg.innerText()), "still called open after quitting it");
}).then(() => use(options({ opened: ["com.spotify.client"] }), async (page) => {
  await remove(page, "Spotify");
  await dialog(page).getByText(/Spotify is open/).waitFor();
  expect(await dialog(page).locator(".btn.pri").isDisabled(), "can go on with nothing to remove");
})));

await check("A-08", "After removing: moved count, space, and Undo calls junk_undo with the opId", () => use(options(), async (page) => {
  await select(page, "Xcode");
  await page.getByRole("button", { name: /^Remove 1 App…$/ }).click();
  const dlg = dialog(page);
  await dlg.getByRole("button", { name: /Move 1 to Trash/ }).click();
  await dlg.getByRole("heading", { name: "Removed 1 app" }).waitFor({ timeout: 5000 });
  const text = await dlg.innerText();
  expect(/40\.2 GB moved to the Trash/.test(text), `no space line: ${text.replace(/\n/g, " / ")}`);
  await page.waitForTimeout(300);
  expect((await of(page, "apps_list")).length >= 2, "list not refreshed after removal");
  await resetCalls(page);
  await dlg.getByRole("button", { name: "Undo" }).click();
  await page.waitForTimeout(600);
  const undo = await of(page, "junk_undo");
  expect(undo.length === 1 && undo[0].req.opId === "op_apps01", `junk_undo ${JSON.stringify(undo.map((u) => u.req))}`);
  await dlg.getByText("Everything is back where it was").waitFor();
  await dlg.getByRole("button", { name: "Done" }).click();
  await page.locator(".apps-item", { hasText: "Xcode" }).waitFor();
  expect((await of(page, "apps_list")).length >= 1, "list not refreshed after undo");
}));

await check("A-09", "Skipped items are explained in plain words", () => use(options({ skipped: 2, applyMoved: 3 }), async (page) => {
  await select(page, "Xcode");
  await page.getByRole("button", { name: /^Remove 1 App…$/ }).click();
  const dlg = dialog(page);
  await dlg.getByRole("button", { name: /Move 1 to Trash/ }).click();
  await dlg.getByText(/Skipped: in use by an open app \(2\)/).waitFor({ timeout: 5000 });
}));

await check("A-10", "A failed removal is reported, nothing claims success", () => use(options({ applyError: "The disk is read-only." }), async (page) => {
  await select(page, "Xcode");
  await page.getByRole("button", { name: /^Remove 1 App…$/ }).click();
  const dlg = dialog(page);
  await dlg.getByRole("button", { name: /Move 1 to Trash/ }).click();
  await dlg.getByText("Removal didn’t finish").waitFor({ timeout: 5000 });
  const text = await dlg.innerText();
  expect(/read-only/.test(text), "reason not shown");
  expect(/Still installed/.test(text) && !/Removed/.test(text), `claims success: ${text}`);
  expect(!(await dlg.getByRole("button", { name: "Undo" }).count()), "Undo offered for nothing");
}));

await check("A-11", "Windows: the app's own uninstaller runs, and there is no Undo", () => use(options({ apps: APPS.map((a) => ({ ...a, uninstaller: true })) }, "windows"), async (page) => {
  await select(page, "Xcode");
  await page.getByRole("button", { name: /^Remove 1 App…$/ }).click();
  const dlg = dialog(page);
  await dlg.getByRole("button", { name: /Remove 1 App,/ }).click();
  await dlg.getByRole("heading", { name: "Removed 1 app" }).waitFor({ timeout: 5000 });
  const text = await dlg.innerText();
  expect(/Recycle Bin/.test(text), `no Recycle Bin wording: ${text}`);
  expect(/install it again/.test(text), `doesn't say how to get the app back: ${text}`);
  expect(!(await dlg.getByRole("button", { name: /Undo|Put Files Back/ }).count()), "Undo after an uninstall");
}));

await check("A-12", "Review folder choice sends handling reviewFolder", () => use(options({ trashed: false }), async (page) => {
  await select(page, "Xcode");
  await page.getByRole("button", { name: /^Remove 1 App…$/ }).click();
  const dlg = dialog(page);
  await dlg.getByRole("button", { name: /Move 1 to Trash/ }).waitFor();
  await dlg.getByRole("radio", { name: "Move to a review folder on the Desktop" }).check();
  await dlg.getByRole("button", { name: /Move 1 to Review/ }).waitFor();
  const previews = await of(page, "apps_preview");
  expect(previews.at(-1).req.handling === "reviewFolder" && previews[0].req.handling === "trash", `previews ${JSON.stringify(previews.map((p) => p.req.handling))}`);
  await dlg.getByRole("button", { name: /Move 1 to Review/ }).click();
  await dlg.getByRole("heading", { name: "Removed 1 app" }).waitFor();
  expect(/40\.2 GB moved to a review folder/.test(await dlg.innerText()), "wrong place in the result");
  // Bug 14: Ready to clean reads the size from here; without it the run showed as 0 B in the Trash.
  const [saved] = await page.evaluate(() => JSON.parse(localStorage.getItem("fileporter:junk-recent") ?? "[]"));
  expect(saved?.reviewedBytes > 4e10 && saved.trashedBytes === 0, `saved run ${JSON.stringify(saved)}`);
}));

await check("A-13", "An error from apps_list shows a message and Try again works", () => use(options({ listFailures: 1 }), async (page) => {
  await page.getByText("Couldn’t load your apps").waitFor();
  expect(/could not be read/.test(await page.getByRole("alert").first().innerText()), "no reason shown");
  await page.getByRole("button", { name: "Try Again" }).click();
  await page.locator(".apps-list").waitFor();
  expect((await of(page, "apps_list")).length === 2, "retry did not call apps_list again");
}));

await check("A-14", "The Startup switch is not shown on the desktop", () => use(options(), async (page) => {
  await page.locator(".apps-list").waitFor();
  expect(!(await page.getByRole("group", { name: "Apps view" }).count()), "view switch visible");
  expect(!(await page.getByRole("button", { name: "Startup" }).count()), "Startup button visible");
}));

await check("A-15", "supported:false shows a friendly message and no list", () => use(options({ supported: false, apps: [] }), async (page) => {
  await page.getByText(/can’t be listed on this Mac/).waitFor();
  expect(!(await page.locator(".apps-list").count()), "list shown");
}));

await check("A-16", "A backend without apps_list keeps the 'needs an update' message and makes no apps call", () => use(options({ commands: COMMANDS.filter((c) => !c.startsWith("apps_")) }), async (page) => {
  await page.getByText("Removing apps isn’t available in this version yet").waitFor();
  expect(!(await of(page, "apps_list")).length, "apps_list called on an old backend");
}));

await check("A-17", "Hidden system apps are mentioned; an empty list says so", () => use(options({ hidden: 12 }), async (page) => {
  await page.getByText("12 system apps are not shown.").waitFor();
}).then(() => use(options({ apps: [] }), async (page) => {
  await page.getByText("No apps to show").waitFor();
})));

const row = (page, name) => dialog(page).locator("li", { hasText: name });
const go = async (page) => { await dialog(page).getByRole("button", { name: /^Move / }).click(); };

await check("A-20", "Bug 4: an app whose bundle stayed is not reported as removed, even when its files went", () => use(options({ stuck: { "com.apple.dt.Xcode": ["app"] } }), async (page) => {
  await remove(page, "Xcode"); await go(page);
  await heading(page).filter({ hasText: "Xcode wasn’t removed" }).waitFor();
  const text = await dialog(page).innerText();
  expect(/Still installed, but 2 of its files were moved/.test(text) && /1 item couldn’t be moved/.test(text), text);
  expect(!/Removed /.test(text), `claims success: ${text}`);
  expect(await dialog(page).getByRole("button", { name: "Undo" }).count(), "the moved files can't be put back");
  await dialog(page).getByRole("button", { name: "Try Again…" }).click();
  await dialog(page).getByRole("button", { name: /Move 1 to Trash, 38\.2 GB/ }).waitFor();
}).then(() => use(options({ commands: RUN, history: true, stuck: { "com.apple.dt.Xcode": ["app"] } }), async (page) => {
  await remove(page, "Xcode", "Spotify"); await go(page);
  await heading(page).filter({ hasText: "Removed 1 of 2 apps" }).waitFor();
  expect(/Still installed, but 2 of its files were moved/.test(await row(page, "Xcode").innerText()), await row(page, "Xcode").innerText());
  expect(/510 MB/.test(await row(page, "Spotify").innerText()), await row(page, "Spotify").innerText());
})));

await check("A-21", "Bug 4: only caches ticked reads as removed files, not as a removed app", () => use(options(), async (page) => {
  await select(page, "Xcode");
  await page.getByRole("checkbox", { name: "Include Application of Xcode" }).uncheck();
  await page.getByRole("button", { name: "Remove Files…" }).click();
  await heading(page).filter({ hasText: "Remove files of Xcode?" }).waitFor();
  await go(page);
  await heading(page).filter({ hasText: "Removed files of Xcode" }).waitFor();
  expect(/The app itself stays/.test(await dialog(page).innerText()), "does not say the app stays");
  await dialog(page).getByRole("button", { name: "Done" }).click();
  await page.locator(".apps-item", { hasText: "Xcode" }).waitFor();
}));

await check("A-22", "Bug 4: when something was left and the check afterwards fails, the result says it couldn't be confirmed", () => use(options({ listFailsAfterApply: true, stuck: { "com.apple.dt.Xcode": ["cache"] } }), async (page) => {
  await remove(page, "Xcode"); await go(page);
  await heading(page).filter({ hasText: "Couldn’t confirm the removal" }).waitFor();
  const text = await dialog(page).innerText();
  expect(/GB moved to the Trash, but FilePorter couldn’t check/.test(text) && !/Removed /.test(text), text);
  await dialog(page).getByRole("button", { name: "Done" }).click();
  await page.getByText("Couldn’t load your apps").waitFor();
}).then(() => use(options({ listFailsAfterApply: true }), async (page) => {
  // The backend moved every single item: that needs no second look.
  await remove(page, "Xcode"); await go(page);
  await heading(page).filter({ hasText: "Removed 1 app" }).waitFor();
})));

await check("A-23", "Bug 6: after an undo, choosing the app again starts from its default ticks", () => use(options(), async (page) => {
  const data = page.getByRole("checkbox", { name: "Include Settings and local data of Xcode" });
  await select(page, "Xcode");
  expect(!(await data.isChecked()), "review-first file ticked by default");
  await data.check();
  await page.locator(".apps-remove").click();
  await dialog(page).getByText(/sign in again if you reinstall/).waitFor();
  await go(page);
  await dialog(page).getByRole("button", { name: "Undo" }).click();
  await dialog(page).getByRole("button", { name: "Done" }).click();
  await select(page, "Xcode");
  expect(!(await data.isChecked()), "settings and data are ticked again without asking");
  expect(await page.getByRole("checkbox", { name: "Include Temporary cache of Xcode" }).isChecked(), "default files not ticked");
  await data.check();
  await page.getByRole("checkbox", { name: "Select Xcode" }).uncheck();
  await select(page, "Xcode");
  expect(!(await data.isChecked()), "ticks survived unticking the app");
}));

const recent = (page) => page.evaluate(() => JSON.parse(localStorage.getItem("fileporter:junk-recent") ?? "[]").length);
await check("A-24", "Bug 13: an undone run is no longer offered; one that is half undone still is", () => use(options(), async (page) => {
  await remove(page, "Xcode"); await go(page);
  await dialog(page).getByRole("button", { name: "Undo" }).waitFor();
  expect((await recent(page)) === 1, "run not remembered");
  await dialog(page).getByRole("button", { name: "Undo" }).click();
  await heading(page).filter({ hasText: "Undone" }).waitFor();
  expect((await recent(page)) === 0, "undone run still offered");
}).then(() => use(options({ undoFailed: 1 }), async (page) => {
  await remove(page, "Xcode"); await go(page);
  await dialog(page).getByRole("button", { name: "Undo" }).click();
  await heading(page).filter({ hasText: "Partly undone" }).waitFor();
  expect(/2 items put back, 1 couldn’t be/.test(await dialog(page).innerText()), await dialog(page).innerText());
  expect((await recent(page)) === 1, "half undone run forgotten");
  await dialog(page).getByRole("button", { name: "Undo" }).click();
  await dialog(page).getByText("Everything is back where it was").waitFor();
  expect((await recent(page)) === 0, "finished undo still offered");
})));

const tab = (page, name) => page.locator(".topnav-tab", { hasText: name }).click();
const brain = (page) => page.evaluate(async () => (await import("/src/brain/feed.ts")).brainBlocks().apps);
await check("A-25", "Progress per app is real, survives leaving the tab, and so does the result", () => use(options({ commands: RUN, history: true, stepMs: 700 }), async (page) => {
  await remove(page, "Xcode", "Spotify"); await go(page);
  await heading(page).filter({ hasText: "Removing 2 apps" }).waitFor();
  await page.waitForFunction(() => Number(document.querySelector(".apps-pct [role=progressbar]")?.getAttribute("aria-valuenow")) >= 20);
  expect(/Working/.test(await row(page, "Xcode").innerText()) && /Waiting/.test(await row(page, "Spotify").innerText()), await dialog(page).innerText());
  const now = await brain(page);
  const x = now.list.findIndex((a) => a.name === "Xcode"), sp = now.list.findIndex((a) => a.name === "Spotify");
  expect(now.off[x] > 0 && now.off[x] < 1 && now.off[sp] === 0 && now.sel[x] && now.sel[sp], `brain ${JSON.stringify(now)}`);
  await tab(page, "History"); await page.waitForTimeout(300);
  await tab(page, "Apps");
  await heading(page).filter({ hasText: "Removing 2 apps" }).waitFor();
  await tab(page, "History"); await page.waitForTimeout(3500);
  await tab(page, "Apps");
  await heading(page).filter({ hasText: "Removed 2 apps" }).waitFor();
  const end = await brain(page);
  expect(end.off[x] === 1 && end.off[sp] === 1 && !end.sel[x], `brain after ${JSON.stringify(end)}`);
}));

await check("A-26", "Stop ends the removal; what was not reached is said to be still there", () => use(options({ commands: RUN, history: true, stepMs: 700 }), async (page) => {
  await remove(page, "Xcode", "Spotify"); await go(page);
  await page.waitForFunction(() => /Done/.test([...document.querySelectorAll(".apps-lines li")].find((l) => /Xcode/.test(l.textContent))?.textContent ?? ""));
  await dialog(page).getByRole("button", { name: "Stop" }).click();
  await heading(page).filter({ hasText: "Removed 1 of 2 apps" }).waitFor();
  expect(/Stopped before it was removed/.test(await row(page, "Spotify").innerText()), await row(page, "Spotify").innerText());
  expect((await of(page, "junk_cancel")).length === 1, "junk_cancel not called once");
}));

await check("A-27", "Keyboard: the title has the focus, Return goes on, Esc goes back with the choice kept", () => use(options(), async (page) => {
  await select(page, "Xcode");
  await page.locator(".apps-remove").focus();
  await page.keyboard.press("Enter");
  await dialog(page).getByRole("button", { name: /^Move 1/ }).waitFor();
  expect((await page.evaluate(() => document.activeElement.id)) === "apps-title", "focus is not on the title");
  await page.keyboard.press("Escape");
  await page.locator(".apps-list").waitFor();
  expect(await page.getByRole("checkbox", { name: "Select Xcode" }).isChecked(), "choice lost");
  expect(await page.evaluate(() => document.activeElement.classList.contains("apps-remove")), "focus lost after Esc");
  expect(!(await of(page, "junk_apply")).length, "applied by Esc");
  await page.keyboard.press("Enter");
  await dialog(page).getByRole("button", { name: /^Move 1/ }).waitFor();
  await page.keyboard.press("Enter");
  await heading(page).filter({ hasText: "Removed 1 app" }).waitFor();
  await page.keyboard.press("Escape");
  await page.locator(".apps-list").waitFor();
}));

await check("A-28", "The brain gets the five largest apps; ticking another one swaps it in for one that isn't ticked", () => {
  const apps = [9, 8, 7, 6, 5, 1].map((n) => ({ id: `big.${n}`, name: `app${n}`, version: "1", bytes: n * 1e9, usedDaysAgo: 1, installedDaysAgo: 1, running: n === 8, files: [{ key: "app", kind: "Application", path: `/Applications/app${n}.app`, bytes: n * 1e9, ready: true }] }));
  return use(options({ apps }), async (page) => {
    const names = async () => (await brain(page)).list.map((a) => a.name).join();
    expect((await names()) === "app9,app8,app7,app6,app5", await names());
    const first = await brain(page);
    expect(first.list[1].busy && !first.list[0].busy && first.list[0].mono === "A" && first.list[0].size === "9.0 GB" && /^#/.test(first.list[0].tint), JSON.stringify(first.list));
    await select(page, "app9"); await select(page, "app1");
    expect((await names()) === "app9,app1,app7,app6,app5", await names());
    expect(JSON.stringify((await brain(page)).sel) === "[true,true,false,false,false]", JSON.stringify(await brain(page)));
  });
});

// Reading the list again measures every app, which takes a while on a full computer.
await check("A-29", "Removed and Undone are said right away, without waiting for the list to be read again", () => use(options({ relistDelay: 8000 }), async (page) => {
  await select(page, "Spotify");
  await page.locator(".apps-remove").click();
  await dialog(page).getByRole("button", { name: /^Move 1/ }).click();
  await heading(page).filter({ hasText: "Removed 1 app" }).waitFor({ timeout: 3000 });
  await page.waitForTimeout(400);
  expect((await heading(page).innerText()) === "Removed 1 app", `the title changed to ${await heading(page).innerText()}`);
  await dialog(page).getByRole("button", { name: "Undo" }).click();
  await heading(page).filter({ hasText: /^Undone$/ }).waitFor({ timeout: 3000 });
  expect(/Restored/.test(await row(page, "Spotify").innerText()), await row(page, "Spotify").innerText());
  await dialog(page).getByRole("button", { name: "Done" }).click();
  await page.locator(".apps-item", { hasText: "Spotify" }).waitFor({ timeout: 1000 });
}));

await check("A-30", "After a removal the app is out of the list at once, also while the list is still being read", () => use(options({ relistDelay: 8000 }), async (page) => {
  await select(page, "Spotify");
  await page.locator(".apps-remove").click();
  await dialog(page).getByRole("button", { name: /^Move 1/ }).click();
  await heading(page).filter({ hasText: "Removed 1 app" }).waitFor({ timeout: 3000 });
  await dialog(page).getByRole("button", { name: "Done" }).click();
  await page.locator(".apps-list").waitFor({ timeout: 1000 });
  expect(!(await page.locator(".apps-item", { hasText: "Spotify" }).count()), "the removed app is still listed");
}));

await check("A-31", "A partial undo is said right away; which apps are back follows", () => use(options({ relistDelay: 2500, undoFailed: 1 }), async (page) => {
  await select(page, "Spotify"); await select(page, "Xcode");
  await page.locator(".apps-remove").click();
  await dialog(page).getByRole("button", { name: /^Move 2/ }).click();
  await heading(page).filter({ hasText: "Removed 2 apps" }).waitFor({ timeout: 3000 });
  await dialog(page).getByRole("button", { name: "Undo" }).click();
  await heading(page).filter({ hasText: "Partly undone" }).waitFor({ timeout: 2000 });
  await dialog(page).getByText("Not put back").waitFor({ timeout: 5000 });
  expect((await dialog(page).getByText("Restored").count()) === 1, await dialog(page).innerText());
}));

// Found on a real Mac: Xcode came from the App Store, macOS refused to move it, and "Checking" stayed for half a minute.
await check("A-32", "An app that can't be moved is reported right away, without measuring every app again", () => use(options({ relistDelay: 8000, stuck: { "com.apple.dt.Xcode": ["app"], "com.spotify.client": ["app"] } }), async (page) => {
  await select(page, "Xcode"); await select(page, "Spotify"); // Spotify has no icon to go by here
  await page.locator(".apps-remove").click();
  await dialog(page).getByRole("button", { name: /^Move 2/ }).click();
  await heading(page).filter({ hasText: /^(Nothing was|No app|Couldn’t)/ }).waitFor({ timeout: 3000 });
  for (const name of ["Xcode", "Spotify"]) expect(/Still installed/.test(await row(page, name).innerText()), await row(page, name).innerText());
}).then(() => use(options({ relistDelay: 8000, stuck: { "com.spotify.client": ["cache"] } }), async (page) => {
  // The app went, one of its files did not: still an answer about the app itself, and still right away.
  await select(page, "Spotify");
  await page.locator(".apps-remove").click();
  await dialog(page).getByRole("button", { name: /^Move 1/ }).click();
  await heading(page).filter({ hasText: "Removed 1 app" }).waitFor({ timeout: 3000 });
})));

const WHY = "The administrator password wasn’t given";
await check("A-33", "An app of the system says a password is needed, and says why when it stays", () => use(options({ apps: APPS.map((a) => ({ ...a, needsAdmin: a.id === "com.apple.dt.Xcode" })), refused: { "com.apple.dt.Xcode": WHY } }), async (page) => {
  await select(page, "Spotify");
  await page.locator(".apps-remove").click();
  await dialog(page).getByRole("button", { name: /^Move 1/ }).waitFor();
  expect(!/password/.test(await dialog(page).innerText()), "a password is announced for an app that needs none");
  await page.keyboard.press("Escape");
  await select(page, "Xcode");
  await page.locator(".apps-remove").click();
  await dialog(page).getByText(/administrator password to remove Xcode\. FilePorter never sees it/).waitFor();
  await dialog(page).getByLabel(/review folder/).check();
  await dialog(page).getByText(/Xcode can only go to the Trash/).waitFor();
  await dialog(page).getByLabel(/^Move to the Trash/).check();
  await dialog(page).getByRole("button", { name: /^Move 2/ }).click();
  await heading(page).filter({ hasText: "Removed 1 of 2 apps" }).waitFor({ timeout: 5000 });
  const xcode = await row(page, "Xcode").innerText();
  expect(xcode.includes(`Still installed. ${WHY}`), xcode);
  expect(!/couldn’t be moved/.test(await dialog(page).innerText()), "the same thing is said twice");
}));

await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
