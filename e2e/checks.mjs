// Assertion suite: one check per bug fixed from the 15 Dec E2E report, plus core regressions.
// Usage: npm run dev (in another terminal), then `npm run e2e:checks`. Exits non-zero if any check fails.
import fs from "node:fs";
import { calls, chooseEntireComputer, launch, openPage, resetCalls } from "./lib.mjs";

const results = [];
// E2E_SHARD=1/3 runs every third check, so the suite can be split over several processes. Checks don't share state.
// E2E_ONLY=ORG-01,ORG-02 runs just those. ORG-30 and ORG-31 read the source, so they need the dev server, not a build.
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
/** Fixture previews are dated; these stay valid. */
const LATE = { expiresAt: "2099-12-16T00:00:00Z" };
const PLANS = { categorize_preview: LATE, cleanup_preview: LATE, duplicates_preview: LATE, rules_preview: LATE };
/** Sends a backend event to the app, as the desktop shell does. */
const emit = (page, name, payload) => page.evaluate(([event, data]) => { const h = window.__FP_LISTENERS__?.[event]; window["_" + h]({ event, id: 1, payload: data }); }, [name, payload]);
const text = async (page) => (await page.locator("body").innerText()).replace(/\s+/g, " ");
const organize = (page) => page.getByRole("button", { name: /^Organize [0-9]/ });
const use = async (url, options, fn) => {
  const s = await openPage(browser, url, options);
  try { return await fn(s.page, s.errors); } finally { await s.context.close(); }
};

await check("BUG-01", "Clean up doesn't load every indexed file", () => use("/?page=scan", {}, async (page) => {
  await resetCalls(page);
  await chooseEntireComputer(page);
  await page.waitForTimeout(1500);
  const bulk = (await calls(page)).filter((c) => c.cmd === "files_list" && c.req?.limit === 500);
  expect(bulk.length === 0, `files_list {limit:500} called ${bulk.length}×`);
  return "no bulk files_list calls";
}));

await check("BUG-03/04", "Storage is live and never re-indexes by itself", () => use("/?page=storage", {}, async (page) => {
  expect(await page.getByRole("button", { name: /Refresh disk space/ }).isVisible(), "live Storage is not shown");
  expect(!(await calls(page)).some((c) => c.cmd === "files_scan"), "files_scan triggered");
  return "live controls shown, no automatic scans";
}));

await check("STORAGE-PREVIEW", "Space other apps use: explained, places that aren't here left out, and Clean does the cleaning", () => use("/?page=storage", {
  overrides: {
    app_ping: { commands: ["storage_volumes", "space_insights", "space_insights_preview"] },
    storage_volumes: { supported: true, volumes: [] },
    space_insights: { supported: true, measuredAt: "2026-12-16T00:00:00Z", measuredBytes: 100, complete: true, items: [
      { id: "user-caches", label: "User cache", location: "~/Library/Caches", status: "measured", bytes: 100, fileCount: 1, sizeBasis: "allocated" },
      { id: "xcode-archives", label: "Xcode Archives", location: "~/Library/Developer/Xcode/Archives", status: "unavailable", sizeBasis: "allocated", note: "This location does not exist." },
      { id: "ios-backups", label: "iPhone and iPad backups", location: "~/Library/Application Support/MobileSync/Backup", status: "unavailable", sizeBasis: "allocated", note: "Access to this location is restricted." },
    ] },
  },
}, async (page) => {
  await page.getByText("User cache").waitFor();
  const seen = await text(page);
  expect(/Files apps keep to start faster/.test(seen) && !/Xcode Archives/.test(seen) && /iPhone and iPad backups.*No access/.test(seen), `says “${seen.slice(0, 600)}”`);
  await page.getByRole("button", { name: "Open Clean" }).click();
  await page.waitForTimeout(400);
  expect(/page=overview/.test(page.url()), "Open Clean stayed here");
  expect(!(await calls(page)).some((c) => c.cmd === "operation_apply" || c.cmd === "files_scan"), "something ran by itself");
}));

await check("BUG-05", "To organize: chip, button and preview show the same count", () => use("/?page=scan&show=organise", { overrides: PLANS }, async (page) => {
  await chooseEntireComputer(page);
  await page.waitForTimeout(1200);
  const chip = (await page.locator(".scn-chip.on").first().innerText()).replace(/\D+/g, "");
  const button = (await organize(page).innerText()).replace(/\D+/g, "");
  await organize(page).click();
  const title = await page.locator(".org-plan h1").innerText();
  expect(chip && chip === button && new RegExp(`\\b${chip} files?\\b`).test(title), `chip ${chip}, button ${button}, preview “${title}”`);
  return `${chip} everywhere`;
}));

await check("BUG-07", "Rules use the saved name-clash setting", () => use("/?page=rules", {}, async (page) => {
  expect(!(await page.locator("#rules-conflict").count()), "unsaved conflict dropdown still present");
  await page.getByRole("button", { name: "Change…" }).click();
  await page.waitForTimeout(600);
  expect(await page.locator("#conflict-policy").count(), "did not open Settings → General");
  return "links to Settings";
}));

await check("BUG-08", "Large = 0 here points to locations that have large files", () => use("/?page=scan&show=large", {
  storage: { "fileporter.knownScans.v1": JSON.stringify({ "fld-pictures": { scanId: "scan-pictures", folderId: "fld-pictures", folderName: "Pictures", filesScanned: 10, foldersScanned: 1, totalBytes: 1, finishedAt: "2026-12-12T09:31:12Z", stale: false, changedSinceScan: 0 } }) },
  respond: `(cmd, args) => cmd === "files_list" && args.req.minSize ? { items: [], total: 0 } : cmd === "suggestions_list" ? { items: [], totals: [{ kind: "large", count: args.req.scanId === "scan-pictures" ? 7 : 0, bytes: args.req.scanId === "scan-pictures" ? 7e9 : 0 }], duplicatesChecked: true } : undefined`,
}, async (page) => {
  await chooseEntireComputer(page);
  await page.waitForTimeout(1500);
  const hint = page.getByRole("button", { name: /7 in Pictures/ });
  expect(await hint.count(), "no ‘7 in Pictures · Show’ hint");
  return "hint shown";
}));

await check("BUG-09", "Top nav Clean tab has no raw file-count badge", () => use("/?page=overview", {}, async (page) => {
  const badge = await page.locator("button.topnav-tab", { hasText: "Clean" }).locator(".topnav-badge").count();
  expect(badge === 0, "badge still shown");
}));

await check("BUG-10", "Device details values wrap instead of clipping", () => use("/?page=devices", {}, async (page) => {
  await page.locator(".nd-details summary").first().click();
  const ws = await page.locator(".nd-details[open] dd").first().evaluate((el) => getComputedStyle(el).whiteSpace);
  expect(ws === "normal", `white-space is ${ws}`);
}));

await check("BUG-11", "Selection bar leaves room for the last rows", () => use("/?page=scan", {}, async (page) => {
  await chooseEntireComputer(page);
  await page.locator(".scn-row input").first().click();
  await page.waitForTimeout(400);
  // The bar sits below the list, so the last row must end above it once the list is scrolled to the end.
  const gap = await page.locator(".org-pane:not([hidden]) .org-list").first().evaluate((el) => {
    el.scrollTop = el.scrollHeight;
    const bar = document.querySelector(".org-pane:not([hidden]) .org-foot").getBoundingClientRect();
    return bar.top - el.lastElementChild.getBoundingClientRect().bottom;
  });
  expect(gap >= 0, `last row runs ${-gap}px under the bar`);
}));

await check("BUG-12", "Prototype Mode/Platform switches are hidden in the desktop app", () => use("/?page=overview", {}, async (page) => {
  expect(!(await page.getByRole("group", { name: "Preview mode" }).count()), "Mode switch visible");
  expect(!(await page.getByRole("group", { name: "Preview platform" }).count()), "Platform switch visible");
}));

await check("BUG-14", "History “Clear old undo details” is not called “Clean up…”", () => use("/?page=history", {}, async (page) => {
  expect(await page.locator("summary", { hasText: "Clear old undo details" }).count(), "label not renamed");
  expect(!(await page.locator("summary", { hasText: /^Clean up/ }).count()), "old label still present");
}));

await check("BUG-15", "Organize with a Type opens and applies the plan shown (no new preview at click time)", () => use("/?page=scan&show=organise&type=image", { overrides: PLANS }, async (page) => {
  await chooseEntireComputer(page);
  await page.waitForTimeout(1500);
  expect((await calls(page)).some((c) => c.cmd === "categorize_preview" && c.req?.kinds?.[0] === "image"), "the list isn't the plan of this type");
  await resetCalls(page);
  await organize(page).click();
  await page.getByRole("button", { name: /^Move [0-9]+ File/ }).click();
  await page.waitForTimeout(800);
  const after = await calls(page);
  const apply = after.findIndex((c) => c.cmd === "operation_apply");
  expect(apply >= 0, "operation_apply not called");
  expect(!after.slice(0, apply).some((c) => c.cmd === "categorize_preview"), "a new preview was created at click time");
}));

await check("BUG-16", "Prototype labels say Clean up, not “Scan & Organize”", async () => {
  const src = fs.readFileSync(new URL("../src/components/ui.tsx", import.meta.url), "utf8") + fs.readFileSync(new URL("../src/pages/Scan.tsx", import.meta.url), "utf8");
  expect(!src.includes("Scan & Organize"), "old label in source");
});

// Regressions
const PAGES = ["overview", "review", "apps", "scan", "rules", "history", "devices", "transfers", "settings", "storage", "ai", "search", "qr"];
await check("REG-01", "Every page loads without runtime or console errors", async () => {
  const bad = [];
  for (const p of PAGES) await use(`/?page=${p}`, {}, async (page, errors) => { await page.waitForTimeout(400); if (errors.length) bad.push(`${p}: ${errors[0]}`); });
  expect(!bad.length, bad.join(" | "));
  return `${PAGES.length} pages clean`;
});

await check("REG-02", "Every top-nav tab navigates", () => use("/?page=overview", {}, async (page) => {
  for (const label of ["Apps", "Organize", "Transfer", "History", "Clean"]) {
    await page.locator("button.topnav-tab", { hasText: label }).first().click();
    await page.waitForTimeout(500);
    const current = await page.locator('button.topnav-tab[aria-current="page"]').innerText();
    expect(current.includes(label), `${label} → ${current}`);
  }
  await page.getByRole("button", { name: "Settings" }).click();
  await page.waitForTimeout(500);
  expect(await page.locator('button.topnav-icon[aria-current="page"]').count() === 1, "Settings not current");
}));

await check("REG-03", "Transfers tabs switch and Send starts the 6-step flow", () => use("/?page=transfers", {}, async (page) => {
  for (const tab of ["Incoming", "Outgoing", "History", "Send"]) {
    await page.getByRole("tab", { name: new RegExp(tab) }).click();
    await page.waitForTimeout(300);
    expect(await page.getByRole("tab", { name: new RegExp(tab) }).getAttribute("aria-selected") === "true", `${tab} not selected`);
  }
  expect(await page.getByText(/Choose files/).first().isVisible(), "Send step 1 missing");
}));

await check("REG-04", "Clean up chips, Type dropdown, All files and back link work", () => use("/?page=scan", {}, async (page) => {
  await chooseEntireComputer(page);
  for (const chip of ["To organize", "Large"]) {
    await page.locator(".scn-chip", { hasText: chip }).click(); await page.waitForTimeout(500);
    expect((await page.locator(".scn-chip.on").innerText()).includes(chip), `${chip} chip not active`);
  }
  await page.locator(".scn-chip", { hasText: "All files" }).click(); await page.waitForTimeout(400);
  expect((await page.locator(".scn-chip.on").innerText()).includes("All files"), "All files didn't clear the filter");
  await page.locator("#scn-type").selectOption("image"); await page.waitForTimeout(500);
  expect(await page.locator("#scn-type").inputValue() === "image", "Type filter not applied");
  await page.locator(".scope-back").click(); await page.waitForTimeout(500);
  expect(await page.getByText("What do you want to organize?").isVisible(), "back link didn't return to the start screen");
}));

await check("REG-05", "Old deep links redirect to Organize views", async () => {
  for (const [url, on] of [["/?page=duplicates", ".org-tab.on"], ["/?page=categories", ".scn-chip.on"]]) {
    await use(url, {}, async (page) => {
      await chooseEntireComputer(page);
      const want = on === ".org-tab.on" ? "Duplicates" : "To organize";
      expect((await page.locator(on).first().innerText().catch(() => "")).includes(want), `${url} → not ${want}`);
    });
  }
});

await check("REG-06", "Organize → preview → Move starts the operation, and nothing moves before the preview is accepted", () => use("/?page=scan", { overrides: PLANS }, async (page) => {
  await chooseEntireComputer(page);
  await page.waitForTimeout(1200);
  await resetCalls(page);
  await organize(page).click();
  await page.getByText(/Nothing has changed yet/).waitFor();
  expect(!(await calls(page)).some((c) => c.cmd.startsWith("operation_apply")), "applied before the preview was accepted");
  await page.getByRole("button", { name: /^Move [0-9]+ File/ }).click();
  await page.waitForTimeout(600);
  expect((await calls(page)).some((c) => c.cmd === "operation_apply"), "operation_apply not called");
}));

await check("REG-07", "Update banner “Later” dismisses it", () => use("/?page=overview", {}, async (page) => {
  const later = page.getByRole("button", { name: /^Later$/ });
  if (!(await later.count())) return "no update banner in fixtures";
  await later.click(); await page.waitForTimeout(400);
  expect(!(await page.getByRole("button", { name: /Update Now/ }).count()), "banner still visible");
}));

await check("REG-08", "Folder choice and device/history expanders open", () => use("/?page=scan", {}, async (page) => {
  await chooseEntireComputer(page);
  expect(await page.getByLabel("Folder on show").locator("option").count() > 1, "no choice of folder on show");
  await page.locator(".scope-back").click();
  await page.getByRole("button", { name: /^A folder/ }).click(); await page.waitForTimeout(300);
  expect(await page.getByText("Choose a folder").isVisible() && await page.getByRole("button", { name: /^Downloads/ }).isVisible(), "allowed folders aren't listed");
  await page.goto(page.url().replace(/\?.*/, "?page=devices"), { waitUntil: "networkidle" }); await page.waitForTimeout(800);
  await page.locator(".nd-details summary").first().click(); await page.waitForTimeout(200);
  expect(await page.locator(".nd-details[open]").count(), "device Details didn't expand");
}));


// Organize bugs from the December review
const LONG = Array.from({ length: 700 }, (_, i) => ({ actionId: `a${i + 1}`, action: "move", fileId: `f${i}`, name: `${i % 7 ? "photo" : "report"} ${i}.pdf`,
  from: `/Users/alex/Downloads/${i % 7 ? "photo" : "report"} ${i}.pdf`, to: `/Users/alex/Downloads/Documents/${i % 7 ? "photo" : "report"} ${i}.pdf`, sizeBytes: 1000 + i }));
const LONG_RESPOND = `(() => { const all = ${JSON.stringify(LONG)}; let made = 0;
  return (cmd, args) => cmd === "categorize_preview" ? { planId: "long-" + ++made, kind: "categorize", title: "Organize", actions: all.slice(0, 100), nextActionsCursor: "100", actionCount: 700, conflictCount: 0, totalBytes: 1, needsReplaceConfirmation: false, createdAt: "2026-12-16T00:00:00Z", expiresAt: "2099-12-16T00:00:00Z" }
    : cmd === "plan_actions" ? { items: all.slice(+args.req.cursor, +args.req.cursor + 500), ...(+args.req.cursor + 500 < 700 ? { nextCursor: String(+args.req.cursor + 500) } : {}) }
    : cmd.startsWith("operation_apply") ? { operationId: "op-long" } : undefined; })()`;
const withCommand = (page, name, on) => page.addInitScript(([command, add]) => { const ping = window.__FP_FIXTURES__.app_ping; ping.commands = add ? [...new Set([...ping.commands, command])] : ping.commands.filter((item) => item !== command); }, [name, on]);

await check("ORG-01", "Bug 1: with a search, exactly the matching files of a long list move, and every count agrees", () => use("/?page=scan&show=organise", { respond: LONG_RESPOND }, async (page) => {
  await withCommand(page, "operation_apply_selected", true);
  await page.reload({ waitUntil: "networkidle" });
  await chooseEntireComputer(page);
  await page.getByLabel("Search files").fill("report");
  const want = LONG.filter((a) => a.name.includes("report")).map((a) => a.actionId);
  await page.getByRole("button", { name: `Organize ${want.length} Files…` }).click();
  await page.getByText(`Move ${want.length} files to Documents?`).waitFor();
  await page.getByRole("button", { name: `Move ${want.length} Files` }).click();
  await page.waitForTimeout(400);
  const made = await calls(page);
  const sent = made.find((c) => c.cmd === "operation_apply_selected")?.req;
  expect(!made.some((c) => c.cmd === "operation_apply"), "the whole plan was applied");
  expect(JSON.stringify([...(sent?.actionIds ?? [])].sort()) === JSON.stringify([...want].sort()), `sent ${sent?.actionIds?.length} files, wanted ${want.length}`);
  return `${want.length} of 700 files, over 3 pages`;
}));

await check("ORG-01b", "Bug 1: when the exact files can't be moved on their own, Organize asks to clear the search", () => use("/?page=scan&show=organise", { respond: LONG_RESPOND }, async (page) => {
  await withCommand(page, "operation_apply_selected", false);
  await page.reload({ waitUntil: "networkidle" });
  await chooseEntireComputer(page);
  await page.getByLabel("Search files").fill("report");
  await page.getByRole("button", { name: "Clear Search to Organize" }).waitFor();
  expect(!(await organize(page).count()), "Organize is still offered");
}));

await check("ORG-07", "Bug 7: Organize uses the saved name-clash setting, and Replace needs a tick first", () => use("/?page=scan&show=organise", {
  overrides: { settings_get: { defaultConflictPolicy: "replace" }, categorize_preview: { ...LATE, needsReplaceConfirmation: true, conflictCount: 1, actionCount: 1, actions: [
    { actionId: "a1", action: "move", fileId: "f1", name: "a.pdf", from: "/Users/alex/Downloads/a.pdf", to: "/Users/alex/Downloads/Documents/a.pdf", sizeBytes: 5, conflict: { policy: "replace" } }] } },
}, async (page) => {
  await chooseEntireComputer(page);
  await organize(page).click();
  const move = page.getByRole("button", { name: "Move 1 File" });
  expect(await move.isDisabled(), "Move is on before the tick");
  await page.getByRole("checkbox", { name: /Replace 1 existing file/ }).check();
  await move.click();
  await page.waitForTimeout(400);
  const made = await calls(page);
  const previews = made.filter((c) => c.cmd === "categorize_preview");
  expect(previews.length && previews.every((c) => c.req.conflictPolicy === "replace"), "a preview went out without the setting");
  expect(made.find((c) => c.cmd === "operation_apply")?.req.confirmReplace === true, "confirmReplace not sent");
}));

await check("ORG-09", "Bug 9: a newer scan made by Clean replaces the one Organize holds", () => use("/?page=scan", {}, async (page) => {
  await chooseEntireComputer(page);
  const old = (await calls(page)).findLast((c) => c.cmd === "files_list").req.scanId;
  const summary = await page.evaluate(() => ({ ...Object.values(JSON.parse(localStorage.getItem("fileporter.knownScans.v1")))[0], scanId: "scan-new", finishedAt: new Date().toISOString() }));
  await emit(page, "scan://completed", { operationId: "op-clean", summary, skippedEntries: 0 });
  await page.waitForTimeout(500);
  await resetCalls(page);
  await page.getByLabel("Search files").fill("IMG");
  await page.waitForTimeout(500);
  const lists = (await calls(page)).filter((c) => c.cmd === "files_list");
  expect(lists.length && lists.every((c) => c.req.scanId === "scan-new"), `still asks for ${lists[0]?.req.scanId ?? old}`);
  expect(!/Not scanned yet/.test(await text(page)), "asks to scan again");
}));

await check("ORG-10", "Bug 10: Preview Again makes a fresh preview after the plan went stale", () => use("/?page=scan&show=organise", { overrides: PLANS,
  respond: `(cmd) => { if (cmd === "operation_apply") throw { code: "E_PLAN_STALE", message: "Files changed", retryable: false }; }` }, async (page) => {
  await chooseEntireComputer(page);
  await organize(page).click();
  await page.getByRole("button", { name: /^Move [0-9]+ File/ }).click();
  await page.getByText("Files changed since the preview").waitFor();
  await page.waitForTimeout(400);
  await resetCalls(page);
  await page.getByRole("button", { name: "Preview Again" }).click();
  await page.getByText(/Nothing has changed yet/).waitFor();
  expect((await calls(page)).some((c) => c.cmd === "categorize_preview"), "no fresh preview was asked for");
}));

const RULE = { id: "r1", name: "PDF", enabled: true, order: 0, match: "all", conditions: [{ type: "largerThan", bytes: 1500000 }, { type: "kind", values: ["image", "video"] }], action: { type: "rename", pattern: "{name}" }, trigger: { type: "manual" } };
await check("ORG-15", "Bug 15: changing only a rule's name keeps its conditions exactly", () => use("/?page=rules", { overrides: { rules_list: [RULE] } }, async (page) => {
  await page.getByRole("button", { name: "Details for PDF" }).click();
  await page.getByRole("button", { name: "Edit" }).click();
  await page.getByLabel("Rule name").fill("PDF two");
  await page.getByRole("button", { name: "Next" }).click();
  expect(await page.getByLabel("Value").first().inputValue() === "1.5", "1.5 MB isn't shown as 1.5");
  for (let i = 0; i < 2; i++) await page.getByRole("button", { name: "Next" }).click();
  await page.getByRole("button", { name: "Save Rule" }).click();
  await page.waitForTimeout(400);
  const saved = (await calls(page)).find((c) => c.cmd === "rules_save")?.req;
  expect(saved?.name === "PDF two" && JSON.stringify(saved.conditions) === JSON.stringify(RULE.conditions), `saved ${JSON.stringify(saved?.conditions)}`);
}));

await check("ORG-16", "Bug 16: no “Deleted” message when deleting a rule failed", () => use("/?page=rules", { overrides: { rules_list: [RULE] },
  respond: `(cmd) => { if (cmd === "rules_delete") throw { code: "E_PERMISSION_DENIED", message: "The rule could not be deleted", retryable: false }; }` }, async (page) => {
  await page.getByRole("button", { name: "Details for PDF" }).click();
  await page.getByRole("button", { name: "Delete…" }).click();
  await page.getByRole("button", { name: "Delete Rule" }).click();
  await page.getByText("The rule could not be deleted").waitFor();
  expect(!/Deleted PDF/.test(await text(page)), "claims it was deleted");
}));

await check("ORG-17", "Bug 17: a failed or stopped duplicate check says so", async () => {
  const respond = `(cmd) => cmd === "duplicates_list" ? { items: [], groupCount: 0, fileCount: 0, recoverableBytes: 0, checked: false, contextCounts: [], keptGroupCount: 0, smallGroupCount: 0 } : cmd === "duplicates_find" ? { operationId: "op-dup" } : cmd === "duplicates_check_status" ? null : undefined`;
  for (const [status, error, says] of [["failed", { code: "E_DISK_FULL", message: "The disk is full.", retryable: true }, /check for duplicates failed. The disk is full/], ["cancelled", null, /stopped before it finished/]]) {
    await use("/?page=scan&show=duplicates", { respond }, async (page) => {
      await chooseEntireComputer(page);
      await page.getByText(/Comparing files/).waitFor();
      await emit(page, "op://completed", { operationId: "op-dup", status, succeeded: 0, failed: 0, skipped: 0, detail: "", ...(error ? { error } : {}) });
      await page.getByText(says).waitFor();
    });
  }
});

await check("ORG-18", "Bug 18: one copy of each file can never be ticked, not even with Select All", () => use("/?page=scan&show=duplicates", {}, async (page) => {
  await chooseEntireComputer(page);
  await page.locator(".dup-page").getByRole("button", { name: "Select All", exact: true }).click();
  const row = page.locator('.dup-page .scn-row[aria-label="Educational Testimonials.pdf"]');
  await row.locator(".scn-line").click();
  const boxes = await row.locator("input[type=checkbox]").evaluateAll((all) => all.map((box) => [box.checked, box.disabled]));
  expect(boxes.length === 3 && boxes.filter(([on]) => !on).length === 1 && boxes.every(([on, off]) => on || off), `copies ${JSON.stringify(boxes)}`);
  await page.locator(".dup-page").getByRole("button", { name: "Deselect All" }).click();
  expect(!(await row.locator("input:checked").count()) && await page.getByRole("button", { name: "Tick Copies to Remove" }).isDisabled(), "something is still ticked");
}));

await check("ORG-20", "Bug 20: Esc in Settings keeps the files ticked in Organize; Esc in Organize clears them", () => use("/?page=scan", {}, async (page) => {
  await chooseEntireComputer(page);
  await page.locator(".scn-row input").first().click();
  await page.getByRole("button", { name: "Settings" }).click();
  await page.waitForTimeout(500);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(600);
  expect(await page.getByRole("region", { name: "Selected files" }).isVisible(), "the ticks are gone");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(200);
  expect(!(await page.getByRole("region", { name: "Selected files" }).count()), "Esc no longer clears the ticks");
}));

await check("ORG-23", "Bug 23: Last run doesn't show another rule's run", () => use("/?page=rules", { overrides: { rules_list: [RULE, { ...RULE, id: "r2", name: "PDF invoices", order: 1 }],
  history_list: { items: [{ operationId: "op-1", kind: "rule", title: "PDF invoices", status: "completed", itemCount: 1, succeeded: 1, failed: 0, skipped: 0, startedAt: "2026-12-12T09:00:00Z", finishedAt: "2026-12-12T09:00:01Z", undoable: true, detail: "1 moved" }] } } }, async (page) => {
  await page.getByRole("button", { name: "Details for PDF", exact: true }).click();
  expect(/Last run\s*Not yet/.test(await text(page)), "“PDF” shows the run of “PDF invoices”");
  await page.getByRole("button", { name: "Details for PDF invoices" }).click();
  expect(!/Last run\s*Not yet/.test(await text(page)), "“PDF invoices” lost its own run");
}));

await check("ORG-30", "Bug 30: scan progress draws only the progress line, not the whole app", () => use("/?page=scan", {
  // Counts the components React draws in every commit.
  respond: `(() => { window.__DRAWN = []; const visit = (fiber) => { for (let f = fiber; f; f = f.sibling) { if (f.tag === 0 && (f.flags & 1)) window.__DRAWN.push(f.type.name); if (f.child && f.child !== f.alternate?.child) visit(f.child); } };
    window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = { renderers: new Map(), supportsFiber: true, inject: () => 1, onScheduleFiberRoot() {}, onCommitFiberUnmount() {}, onCommitFiberRoot: (_, root) => visit(root.current) };
    return (cmd) => cmd === "files_scan" ? { operationId: "op-scan" } : undefined; })()`,
}, async (page) => {
  await chooseEntireComputer(page);
  await page.getByRole("button", { name: "Rescan" }).first().click();
  await page.waitForTimeout(500);
  await page.evaluate(() => { window.__DRAWN = []; });
  for (let i = 1; i <= 20; i++) await emit(page, "scan://progress", { operationId: "op-scan", filesScanned: i * 10, foldersScanned: i, bytesScanned: 0 });
  await page.getByText(/Scanning, 200 files in 20 folders/).waitFor();
  const drawn = await page.evaluate(() => window.__DRAWN);
  const names = [...new Set(drawn)];
  expect(drawn.length >= 1 && names.join() === "ScanLine", `also drew ${names.join(", ")}`);
  return `${drawn.length} draws of ScanLine for 20 updates`;
}));

await check("ORG-31", "A move that leaves files behind names them with the reason, tries only those again, and undoes that exact run", () => use("/?page=scan&show=organise", { overrides: PLANS, respond: `(cmd, args) => cmd.startsWith("operation_apply") ? { operationId: "op-x" }
  : cmd === "operation_detail" ? { summary: { operationId: "op-x", kind: "categorize", title: "Organize Downloads", status: "partial", itemCount: 3, succeeded: 2, failed: 1, skipped: 0, startedAt: "2026-12-25T09:00:00Z", undoable: true, detail: "2 moved. 1 failed." },
    items: [{ itemId: "i1", action: "move", name: "Q3 Board Deck.pptx", from: "/Users/alex/Downloads/Work/Q3 Board Deck.pptx", outcome: "failed", error: { code: "E_FILE_IN_USE", message: "in use", retryable: true } }] } : undefined` }, async (page) => {
  const brain = () => page.evaluate(() => import("/src/brain/feed.ts").then((feed) => feed.brainBlocks().org));
  const finish = () => emit(page, "op://completed", { operationId: "op-x", status: "partial", succeeded: 2, failed: 1, skipped: 0, detail: "2 moved. 1 failed." });
  await chooseEntireComputer(page);
  const before = await brain();
  expect(!before.live && before.n === 40 - Math.round((3 / 1284) * 40), `brain at rest ${JSON.stringify(before)}`);
  await organize(page).click();
  await page.getByRole("button", { name: "Move 3 Files" }).click();
  await page.waitForTimeout(300);
  await emit(page, "op://progress", { operationId: "op-x", phase: "moving", completed: 2, total: 3 });
  expect((await brain()).live, "the brain doesn't follow the move");
  await finish();
  await page.getByText("2 files moved, 1 left").waitFor();
  const seen = await text(page);
  expect(/Moved into 2 folders 2 files/.test(seen) && /Q3 Board Deck.pptx Open in another app/.test(seen), `result says “${seen.slice(0, 500)}”`);
  await page.waitForTimeout(500);
  const after = await brain();
  expect(!after.live && after.bad, `brain after a partial move ${JSON.stringify(after)}`);
  await page.getByRole("button", { name: "Try Again" }).click();
  await page.getByText("Move 1 file to Documents?").waitFor();
  await resetCalls(page);
  await page.getByRole("button", { name: "Move 1 File" }).click();
  await page.waitForTimeout(300);
  const again = (await calls(page)).find((c) => c.cmd === "operation_apply_selected")?.req;
  expect(again?.actionIds?.join() === "a1", `tried again with ${JSON.stringify(again)}`);
  await finish();
  await page.waitForTimeout(400);
  await resetCalls(page);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await page.waitForTimeout(900);
  expect(/page=history/.test(page.url()), "Undo didn't open History");
  expect((await calls(page)).some((c) => c.cmd === "operation_detail" && c.req?.id === "op-x"), "History wasn't asked about this run");
}));

await check("ORG-32", "Stop while a rule is still looking drops the preview that arrives later", () => use("/?page=rules", { overrides: { ...PLANS, rules_list: [RULE] },
  respond: `async (cmd) => { if (cmd === "rules_preview") await new Promise((arrive) => { window.__LATE__ = arrive; }); }` }, async (page) => {
  await page.getByRole("button", { name: "Run PDF" }).click();
  await page.waitForFunction(() => window.__LATE__);
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await page.getByRole("heading", { name: "Stopped" }).waitFor();
  await page.evaluate(() => window.__LATE__());
  await page.getByRole("button", { name: "Done" }).click();
  await page.waitForTimeout(500);
  expect(!(await page.getByRole("region", { name: "Preview" }).count()), "the preview of the stopped run opened by itself");
  expect(await page.getByRole("button", { name: "Run PDF" }).isEnabled(), "the rule can't be run again");
}));

await check("ORG-33", "Stop while a rule moves files ends the whole run, and Undo is offered only where files moved", () => use("/?page=rules", { overrides: { ...PLANS, rules_list: [RULE] },
  respond: `(cmd) => cmd === "operation_apply" ? { operationId: "op-r" } : undefined` }, async (page) => {
  const run = async (succeeded) => {
    await page.getByRole("button", { name: "Run PDF" }).click();
    await page.getByRole("button", { name: "Move 1 File" }).click();
    await page.getByRole("button", { name: "Stop", exact: true }).click();
    await emit(page, "op://completed", { operationId: "op-r", status: "cancelled", succeeded, failed: 0, skipped: 0, detail: "Stopped." });
    await page.getByRole("heading", { name: "Stopped" }).waitFor();
  };
  await run(0);
  expect(/Pictures Not checked/.test(await text(page)), `result says “${(await text(page)).slice(0, 400)}”`);
  expect(!(await page.getByRole("button", { name: /^Undo in/ }).count()), "offers Undo though nothing moved");
  expect((await calls(page)).filter((c) => c.cmd === "rules_preview").length === 1, "went on to the next folder");
  await page.getByRole("button", { name: "Done" }).click();
  await run(1);
  expect(await page.getByRole("button", { name: "Undo in Downloads" }).count() === 1, "no Undo though a file moved");
}));

await check("ORG-34", "Cmd+Delete opens the preview for the ticked files, also right after using a tick box, and removes nothing by itself", async () => {
  const only = async (page, command) => {
    await page.getByText(/Nothing has changed yet/).first().waitFor();
    const made = await calls(page);
    expect(made.filter((c) => c.cmd === command).length === 1, `${command} went out ${made.filter((c) => c.cmd === command).length} times`);
    expect(!made.some((c) => c.cmd.startsWith("operation_apply")), "something was applied without asking");
  };
  await use("/?page=scan", { overrides: PLANS }, async (page) => {
    await chooseEntireComputer(page);
    await page.keyboard.press("Meta+Backspace");
    await page.waitForTimeout(300);
    expect(!(await calls(page)).some((c) => c.cmd === "cleanup_preview"), "a preview opened with nothing ticked");
    const box = page.locator(".scn-row input").first();
    await box.click();
    await box.focus();
    await page.keyboard.press("Meta+Backspace");
    await only(page, "cleanup_preview");
  });
  await use("/?page=scan&show=duplicates", { overrides: PLANS }, async (page) => {
    await chooseEntireComputer(page);
    await page.getByRole("button", { name: /^Review [0-9]+ Cop/ }).waitFor();
    await page.keyboard.press("Meta+Backspace");
    await only(page, "duplicates_preview");
  });
});

await check("ORG-35", "A result mentions undo only when undo is possible", () => use("/?page=scan&show=organise", { overrides: PLANS, respond: `(cmd) => cmd.startsWith("operation_apply") ? { operationId: "op-x" }
  : cmd === "operation_detail" ? { summary: { operationId: "op-x", kind: "categorize", title: "", status: "completed", itemCount: 3, succeeded: 3, failed: 0, skipped: 0, startedAt: "2026-12-25T09:00:00Z",
    undoable: window.__CAN_UNDO__ === true, undoUnavailableReason: "The disk was removed.", detail: "" }, items: [] } : undefined` }, async (page) => {
  const move = async () => {
    await organize(page).click();
    await page.getByRole("button", { name: "Move 3 Files" }).click();
    await page.waitForTimeout(300);
    await emit(page, "op://completed", { operationId: "op-x", status: "completed", succeeded: 3, failed: 0, skipped: 0, detail: "3 moved." });
    await page.getByRole("heading", { name: "3 files moved" }).waitFor();
    await page.waitForTimeout(400);
    return text(page);
  };
  await chooseEntireComputer(page);
  const without = await move();
  expect(!/You can undo this/.test(without) && /The disk was removed/.test(without), `without undo it says “${without.slice(0, 400)}”`);
  expect(!(await page.getByRole("button", { name: "Undo", exact: true }).count()), "an Undo button without undo");
  await page.getByRole("button", { name: "Done" }).click();
  await page.evaluate(() => { window.__CAN_UNDO__ = true; });
  expect(/You can undo this from History/.test(await move()), "doesn't say it can be undone");
}));

await check("ORG-36", "Storage is a real page of Organize, in a build too", () => use("/?page=storage", {}, async (page) => {
  expect((await page.locator(".topnav-tab.on").innerText()).trim() === "Organize", "Organize isn't highlighted at the top");
  expect(await page.getByRole("button", { name: "Storage", exact: true }).getAttribute("aria-pressed") === "true", "the Storage tab isn't on");
  expect(!/future release|isn’t available/.test(await text(page)), "says Storage comes later");
}));

await check("ORG-37", "Ticked files go to their type's folder unless another place is chosen; the Trash is never the default", () => use("/?page=scan", { overrides: PLANS }, async (page) => {
  await chooseEntireComputer(page);
  await page.locator(".scn-row input").first().click();
  const to = page.getByRole("region", { name: "Selected files" }).locator("select");
  expect(await to.inputValue() === "type", `the default is ${await to.inputValue()}`);
  await resetCalls(page);
  await page.getByRole("button", { name: "Move to Documents…" }).click();
  await page.getByText("Move 1 file to Documents?").waitFor();
  const made = await calls(page);
  expect(made.filter((c) => c.cmd === "categorize_preview").length === 1 && !made.some((c) => c.cmd === "cleanup_preview" || c.cmd.startsWith("operation_apply")), "the wrong preview was asked for");
  await page.getByRole("button", { name: "Cancel" }).click();
  await to.selectOption("trash");
  await resetCalls(page);
  await page.getByRole("button", { name: "Move to Trash…" }).click();
  await page.waitForTimeout(500);
  expect((await calls(page)).find((c) => c.cmd === "cleanup_preview")?.req.action === "trash", "the Trash wasn't asked for");
}));

await check("ORG-39", "Select all takes every matching file, not only the rows shown, and can be taken back", () => use("/?page=scan", { overrides: PLANS, respond: `(() => {
  const all = Array.from({ length: 1200 }, (_, i) => ({ id: "n" + i, name: "Song " + i + ".mp3", relPath: "Song " + i + ".mp3", location: ["Downloads"], path: "/Users/alex/Downloads/Song " + i + ".mp3", fileKind: "audio", sizeBytes: 1000, modifiedAt: "2026-12-01T00:00:00Z", hidden: false, placeholder: false, symlink: false }));
  return (cmd, args) => { if (cmd !== "files_list") return undefined;
    const from = Number(args.req.cursor ?? 0), limit = args.req.limit ?? 100, next = from + limit;
    return { items: all.slice(from, next), totalCount: all.length, totalBytes: 1200000, ...(next < all.length ? { nextCursor: String(next) } : {}) }; };
})()` }, async (page) => {
  await chooseEntireComputer(page);
  const foot = page.getByRole("region", { name: "Selected files" });
  await page.getByRole("checkbox", { name: /^Select all/ }).click();
  await foot.getByText(/^1,200 files/).waitFor();
  expect(await foot.getByRole("button", { name: "Move to Audio…" }).isVisible(), `the foot says “${await foot.innerText()}”`);
  await page.getByRole("button", { name: "Deselect All" }).click();
  expect(!(await foot.count()) && !(await page.locator(".scn-row input:checked").count()), "something is still ticked");
}));

await check("ORG-40", "The filters stay in view when the list is scrolled down", () => use("/?page=scan", {}, async (page) => {
  await page.setViewportSize({ width: 1280, height: 640 });
  await chooseEntireComputer(page);
  const list = page.locator(".org-pane:not([hidden]) .org-list").first();
  await list.evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await page.getByRole("button", { name: /^Filter/ }).click();
  const box = await page.getByLabel("Minimum size in MB").boundingBox();
  expect(box && box.y > 0 && box.y + box.height < 640, `the filters are at ${JSON.stringify(box)}`);
  await list.evaluate((el) => { el.scrollTop = el.scrollHeight; });
  expect(JSON.stringify(await page.getByLabel("Minimum size in MB").boundingBox()) === JSON.stringify(box), "the filters scrolled away");
}));

await check("ORG-41", "Copies in code projects are listed for information only: no tick box, not in Select All, nothing to recover", () => use("/?page=scan&show=duplicates", { respond: `(cmd) => {
  if (cmd !== "duplicates_list") return undefined;
  const real = window.__FP_FIXTURES__.duplicates_list, [first] = real.items;
  const project = { ...first, groupId: "dup-project", context: "project", confidence: "keep", preselect: false, kept: false, recoverableBytes: 0, reason: "2 copies of logo.png in 2 different code projects",
    files: first.files.map((file, index) => ({ ...file, id: "project-" + index, name: "logo.png" })) };
  return { ...real, checked: true, nextCursor: undefined, items: [{ ...first, context: "user", kept: false }, project] };
}` }, async (page) => {
  await chooseEntireComputer(page);
  await page.getByLabel("Files on show").selectOption("all");
  const row = page.getByRole("listitem", { name: "logo.png" });
  await row.waitFor();
  expect(/part of a code project/.test(await row.innerText()) && /Stays/.test(await row.innerText()), "the project group doesn't say it stays");
  await row.getByRole("button").first().click();
  expect(!(await row.getByRole("checkbox").count()) && !(await row.getByRole("button", { name: /Keep Every Copy/ }).count()), "a project copy can be ticked");
  expect(/leaves them alone/.test(await row.innerText()), "no reason given");
  await page.locator(".dup-page").getByRole("button", { name: "Deselect All" }).click();
  await page.getByRole("checkbox", { name: "Select all 1 extra copy" }).check();
  await page.getByRole("button", { name: /^Review \d+ Cop/ }).click();
  await page.waitForFunction(() => window.__E2E.calls.some((call) => call.cmd === "duplicates_preview"));
  const [sent] = (await calls(page)).filter((call) => call.cmd === "duplicates_preview");
  expect(!JSON.stringify(sent).includes("project-"), "a project copy was sent for removal");
}));
await check("ORG-38", "A copy the person wants to keep isn't ticked again when a duplicate list loads again", () => use("/?page=scan&show=duplicates", {}, async (page) => {
  await chooseEntireComputer(page);
  const row = (name) => page.locator(`.dup-page .scn-row[aria-label="${name}"]`);
  const open = async (name) => { if (!(await row(name).getByRole("checkbox").count())) await row(name).locator(".scn-line").click(); };
  await open("Educational Testimonials.pdf");
  await row("Educational Testimonials.pdf").locator("input:checked").first().uncheck();
  expect(/removing 1/.test(await row("Educational Testimonials.pdf").innerText()), "the group doesn't say it removes one now");
  await open("IMG_4021.HEIC");
  const lists = async () => (await calls(page)).filter((call) => call.cmd === "duplicates_list").length, asked = await lists();
  await row("IMG_4021.HEIC").getByRole("button", { name: "Keep Every Copy…" }).click();
  expect(!(await calls(page)).some((call) => call.cmd === "duplicates_keep"), "kept without asking");
  await row("IMG_4021.HEIC").getByRole("button", { name: "Keep Them All" }).click();
  await page.waitForTimeout(500);
  expect(await lists() > asked, "the list wasn't loaded again");
  expect(/removing 1/.test(await row("Educational Testimonials.pdf").innerText()), "the unticked copy was ticked for removal again");
  // The same for whole folders, whose list loads again each time it is opened.
  const folders = page.getByRole("tab", { name: /^Folders/ });
  await folders.click();
  await page.locator(".dup-page input:checked").first().uncheck();
  expect(await page.getByRole("button", { name: "Tick Folders to Remove" }).isDisabled(), "a folder is still going to be removed");
  await page.getByRole("tab", { name: /^Files/ }).click();
  await folders.click();
  await page.waitForTimeout(500);
  expect(await page.getByRole("button", { name: "Tick Folders to Remove" }).isDisabled(), "the folder was ticked for removal again");
}));

await browser.close();
fs.mkdirSync("reports", { recursive: true });
fs.writeFileSync(process.env.E2E_CHECKS_OUT ?? "reports/e2e-checks.json", JSON.stringify({ at: new Date().toISOString(), results }, null, 1));
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
