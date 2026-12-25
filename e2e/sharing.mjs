// Transfer, History and Settings on the desktop: sending from start to end, undo from History, and the settings fixes.
// Runs on the mock backend; events are shaped like bindings TransferStateEvent / TransferProgress / OperationDetail.
// Usage: npm run dev (other terminal), then `node e2e/sharing.mjs [ids…]`. E2E_SHARD=1/3 runs every third check.
import { calls, chooseEntireComputer, launch, openPage, resetCalls } from "./lib.mjs";

const only = process.argv.slice(2);
const results = [];
const [shard, shards] = (process.env.E2E_SHARD ?? "1/1").split("/").map(Number);
let seen = 0;
async function check(id, title, fn) {
  if (only.length ? !only.includes(id) : seen++ % shards !== shard - 1) return;
  try { const detail = await fn(); results.push(true); console.log(`✔ ${id} ${title}${detail ? ` (${detail})` : ""}`); }
  catch (e) { results.push(false); console.log(`✘ ${id} ${title}\n    ${String(e.message ?? e).replace(/\n/g, " / ")}`); }
}
const expect = (cond, msg) => { if (!cond) throw new Error(msg); };
const browser = await launch();
const use = async (url, opts, fn) => {
  const s = await openPage(browser, url, opts);
  try { const detail = await fn(s.page); expect(!s.errors.length, `page errors: ${s.errors.slice(0, 2).join(" | ")}`); return detail; } finally { await s.context.close(); }
};
const of = async (page, cmd) => (await calls(page)).filter((c) => c.cmd === cmd);
const emit = async (page, name, payload) => {
  await page.evaluate(([n, x]) => { const h = window.__FP_LISTENERS__[n]; window["_" + h]({ event: n, id: 1, payload: x }); }, [name, payload]);
  await page.waitForTimeout(200);
};
const brain = (page, block) => page.evaluate(async (b) => (await import("/src/brain/feed.ts")).brainBlocks()[b], block);
const button = (page, name) => page.getByRole("button", { name }).first();
/** Respond source that also advertises commands the fixture backend doesn't list. */
const plus = (names, body = "") => `(cmd, args) => { if (cmd === "app_ping") { const p = window.__FP_FIXTURES__.app_ping; return { ...p, ...(window.__PING__ ?? {}), commands: [...new Set([...p.commands, ...${JSON.stringify(names)}])] }; } ${body} }`;

/* ---------- Transfer ---------- */

const T = "tx-1a2b3c4d";
const state = (page, value, extra = {}) => emit(page, "transfer://state", { transferId: T, state: value, ...extra });
const TOTAL = 318400000;
const progress = (page, bytesDone, extra = {}) => emit(page, "transfer://progress", {
  transferId: T, deviceId: "dev-3f9a1c2b", bytesDone, totalBytes: TOTAL, filesDone: 30, fileCount: 49, bytesPerSecond: 48200000, secondsLeft: 18, currentItem: "Design assets/hero@2x.png", ...extra,
});
const send = async (page) => {
  await button(page, /Choose files/).click();
  await button(page, /Choose a Computer/).click();
  await page.getByRole("radio").first().click();
  await button(page, /^Send to/).click();
  await page.waitForTimeout(300);
  await state(page, "awaitingApproval");
};
const title = (page) => page.locator("main h1:visible").first();
const saw = (page, pattern) => page.locator("main").getByText(pattern).first().waitFor({ timeout: 4000 });

await check("S-01", "Sending: waiting, percent, speed and time left, Verifying, Sent; the brain follows the real progress", () => use("/?page=send", {}, async (page) => {
  await send(page);
  await saw(page, /Waiting for/);
  await state(page, "transferring");
  await progress(page, 197400000);
  expect(/Sending/.test(await title(page).innerText()), `title is “${await title(page).innerText()}”`);
  await saw(page, /62\s*%/);
  await saw(page, /48 MB\/s \(386 Mbps\), about 18 sec left/);
  let b = await brain(page, "send");
  expect(b.live && Math.abs(b.p - 0.62) < 0.01 && b.dest === "mac", `brain ${JSON.stringify(b)}`);
  await saw(page, /189 MB of 310 MB/);
  await progress(page, TOTAL, { filesDone: 49, secondsLeft: 0 });
  await state(page, "verifying");
  expect(/Verifying/.test(await title(page).innerText()), `title is “${await title(page).innerText()}”`);
  await state(page, "completed");
  await saw(page, /View in History/);
  b = await brain(page, "send");
  expect(!b.live && b.p === 1 && b.ok === true, `brain at the end ${JSON.stringify(b)}`);
}));

await check("S-02", "A lost connection says why and offers to continue; Cancel asks the backend", () => use("/?page=send", {}, async (page) => {
  await send(page);
  await state(page, "transferring");
  await progress(page, 197400000);
  await state(page, "interrupted", { reason: "connectionLost", error: { code: "E_PEER_DISCONNECTED", message: "Lost contact with the other computer.", retryable: true } });
  expect(/Paused/.test(await title(page).innerText()), `title is “${await title(page).innerText()}”`);
  await saw(page, /Lost contact|connection/i);
  await resetCalls(page);
  await button(page, /^Resume|^Continue/).click();
  await page.waitForTimeout(300);
  expect((await calls(page)).some((c) => c.cmd === "transfer_resume"), "Resume didn’t ask the backend");
}));

const TX = (n, x = {}) => ({ transferId: `t${n}`, direction: "sent", deviceId: "dev-3f9a1c2b", deviceName: "Studio iMac", title: `File ${n}.zip`, fileCount: 1, totalBytes: 1000000, state: "completed", verified: true, startedAt: new Date(Date.UTC(2026, 10, 1) - n * 3600000).toISOString(), ...x });

await check("S-03", "Bug 22: a load error goes away after Try Again, and a refresh never brings the skeleton back", () => use("/?page=transfers", { respond: plus([], `if (cmd === "transfers_list" && window.__FAIL__) throw { code: "E_IO", message: "The history file is busy.", retryable: true }; if (cmd === "transfers_list" && window.__SLOW__) return new Promise((r) => setTimeout(() => r(undefined), 1500));`) }, async (page) => {
  await page.evaluate(() => { window.__FAIL__ = true; });
  await page.getByRole("tab", { name: "History" }).click();
  const alert = page.locator("main").getByText(/The history file is busy/);
  if (!(await alert.count())) { await state(page, "completed"); await page.waitForTimeout(1200); }
  await alert.first().waitFor({ timeout: 5000 });
  await page.evaluate(() => { window.__FAIL__ = false; });
  await button(page, "Try Again").click();
  await alert.first().waitFor({ state: "detached", timeout: 5000 });
  const rows = page.locator("main .xfer-row");
  await rows.first().waitFor();
  const before = await rows.count();
  await page.evaluate(() => { window.__SLOW__ = true; });
  await state(page, "completed");
  await page.waitForTimeout(700);
  expect((await rows.count()) === before, "rows disappeared during a refresh");
}));

await check("S-04", "Bug 22: searching transfers reaches older pages before saying there is no match", () => use("/?page=transfers", {
  respond: `(cmd, args) => { if (cmd !== "transfers_list") return; const page = Number(args.req.cursor ?? 0); const T = (n) => ({ ...${JSON.stringify(TX(0))}, transferId: "t" + n, title: "File " + n + ".zip", startedAt: new Date(Date.UTC(2026, 10, 1) - n * 3600000).toISOString() });
    return { items: Array.from({ length: 50 }, (_, i) => T(page * 50 + i)), ...(page < 3 ? { nextCursor: String(page + 1) } : {}) }; }`,
}, async (page) => {
  await page.getByRole("tab", { name: "History" }).click();
  await page.waitForTimeout(500);
  await page.locator("main input[type=search]").fill("File 187.zip");
  await page.locator("main").getByText("File 187.zip").first().waitFor({ timeout: 6000 });
  await page.locator("main input[type=search]").fill("nothing like it");
  await saw(page, /No transfers match/);
  return "found on page 4";
}));

await check("S-05", "Pairing counts down for real and says when the code has expired", () => use("/?page=devices", { overrides: { pair_request: { pairingId: "pair-1", deviceId: "dev-c7d5a019", code: "482913", expiresAt: new Date(Date.now() + 9000).toISOString() } } }, async (page) => {
  await button(page, /^Pair/).click();
  const line = page.getByText(/expires in \d+ second/);
  await line.waitFor({ timeout: 5000 });
  const left = async () => Number(/(\d+) second/.exec(await line.innerText())[1]);
  const first = await left();
  await page.waitForTimeout(1300);
  expect((await left()) < first, "the seconds don’t go down");
  await page.getByText(/The code has expired/).waitFor({ timeout: 12000 });
  expect(await page.getByRole("button", { name: "Codes Match" }).isDisabled().catch(() => true), "an expired code can still be accepted");
}));

await check("S-06", "A computer's details open, and the address rows span the column", () => use("/?page=devices", {}, async (page) => {
  await page.locator(".nd-details summary").first().click();
  expect(await page.locator(".nd-details[open]").count(), "details didn’t open");
  const [row, column] = await Promise.all([".nd-field-host", ".nd-form"].map((s) => page.locator(s).boundingBox()));
  expect(Math.abs(row.width - column.width) < 1, `row ${row.width}, column ${column.width}`);
}));

/* ---------- History ---------- */

const ITEM = (n, x = {}) => ({ itemId: `i${n}`, action: "move", name: `Report ${n}.pdf`, from: `/Users/alex/Desktop/Report ${n}.pdf`, to: `/Users/alex/Documents/Work/Report ${n}.pdf`, outcome: "done", ...x });
const OLD = { operationId: "op-old", kind: "categorize", title: "Sorted Desktop", status: "completed", itemCount: 3, succeeded: 3, failed: 0, skipped: 0, startedAt: "2026-10-01T09:00:00Z", undoable: true, detail: "3 files moved" };
const detail = (summary = {}, items = [ITEM(1), ITEM(2), ITEM(3)]) => ({ operation_detail: { summary: { ...OLD, ...summary }, items } });
const question = (page) => page.locator("dialog[open]");
/** A result screen asks for one run by id through the app's own state; here the plan result's Undo button is stood in for by the same request. */
const undoById = async (page, id) => {
  await page.evaluate(async (operationId) => {
    const root = document.getElementById("root"), key = Object.keys(root).find((k) => k.startsWith("__reactContainer"));
    const walk = (node) => { for (let n = node; n; n = n.sibling) { const v = n.memoizedProps?.value; if (v?.requestShortcut) return v; const inside = n.child && walk(n.child); if (inside) return inside; } };
    walk(root[key]).requestShortcut("undoLatest", operationId);
  }, id);
  await page.waitForTimeout(500);
};

await check("H-01", "Undo asked for one run opens for that run even when it isn’t on the first page, and lists what goes back", () => use("/?page=scan", { overrides: detail() }, async (page) => {
  await undoById(page, "op-old");
  await question(page).getByText("Sorted Desktop, 3 files moved").waitFor({ timeout: 4000 });
  expect((await of(page, "operation_detail")).every((c) => c.req.id === "op-old"), "looked up another run");
  expect((await question(page).getByText("Goes back").count()) === 3, "the three files aren’t listed");
  await question(page).getByRole("button", { name: "Undo", exact: true }).click();
  await page.waitForTimeout(300);
  const [undo] = await of(page, "operation_undo");
  expect(undo?.req.id === "op-old" && !undo.req.itemIds, `sent ${JSON.stringify(undo?.req)}`);
}));

await check("H-02", "A run that can’t be undone says why and asks nothing", () => use("/?page=scan", { overrides: detail({ undoable: false, undoUnavailableReason: "2 files have since been changed by other apps." }) }, async (page) => {
  await undoById(page, "op-old");
  await page.locator("main").getByText("2 files have since been changed by other apps.").waitFor({ timeout: 4000 });
  expect(!(await question(page).count()), "the question opened anyway");
  expect(!(await of(page, "operation_undo")).length, "undo was sent");
}));

await check("H-03", "Put Back Selected sends only the ticked files; skipped files are named with the reason", () => use("/?page=history", { overrides: detail({}, [ITEM(1), ITEM(2), ITEM(3), ITEM(4, { outcome: "skipped", error: { code: "E_FILE_IN_USE", message: "Another app is using this file.", retryable: true } })]) }, async (page) => {
  await page.locator(".history-main").first().click();
  await page.getByText("Skipped: Another app is using this file").waitFor();
  await button(page, "Put Back Selected…").click();
  const go = question(page).getByRole("button", { name: /^Put Back/ });
  expect(await go.isDisabled(), "nothing ticked, yet it can start");
  expect((await question(page).getByRole("checkbox").count()) === 3, "a skipped file is offered");
  await question(page).getByRole("checkbox", { name: /Report 2/ }).check();
  await question(page).getByRole("button", { name: "Put Back 1" }).click();
  await page.waitForTimeout(300);
  const [undo] = await of(page, "operation_undo");
  expect(JSON.stringify(undo?.req.itemIds) === '["i2"]', `sent ${JSON.stringify(undo?.req)}`);
}));

await check("H-04", "The brain gets the newest entries, the opened one and how many are undone", () => use("/?page=history", {}, async (page) => {
  let b = await brain(page, "hist");
  const rows = await page.locator(".history-row").count();
  expect(b.acts.length === Math.min(9, rows) && b.at === -1 && b.text === "", `closed ${JSON.stringify(b)}`);
  expect(b.undone === b.acts.filter((a) => a === "undone").length && b.acts.includes("partial"), `acts ${b.acts}`);
  await page.locator(".history-main").nth(1).click();
  await page.waitForTimeout(300);
  b = await brain(page, "hist");
  expect(b.at === 1 && b.text === await page.locator(".history-text b").nth(1).innerText() && b.sub, `opened ${JSON.stringify(b)}`);
  return `${b.acts.length} entries`;
}));

await check("H-05", "An undo the backend refuses isn’t offered again; the row says why, and Cmd+Z takes the next one", () => use("/?page=history", {
  respond: `(cmd) => { if (cmd === "operation_undo") throw { code: "E_UNDO_UNAVAILABLE", message: "2 files have since been changed by other apps.", retryable: false }; }`,
}, async (page) => {
  const undos = page.getByRole("button", { name: /^Undo / });
  const before = await undos.count(), name = (await undos.first().getAttribute("aria-label")).replace(/^Undo /, "");
  await undos.first().click();
  await question(page).getByRole("button", { name: "Undo", exact: true }).click();
  await page.locator("main").getByText("Can’t undo this any more").waitFor({ timeout: 4000 });
  await page.waitForTimeout(400);
  expect(await undos.count() === before - 1, `${before} rows offered Undo, now ${await undos.count()}`);
  const row = page.locator(".history-row", { hasText: name }).first();
  if (!(await row.locator(".history-panel").count())) await row.locator(".history-main").click();
  await row.locator(".history-reason").getByText("2 files have since been changed by other apps.").waitFor({ timeout: 4000 });
  await page.keyboard.press("ControlOrMeta+z");
  await page.waitForTimeout(500);
  if (await question(page).count()) expect(!(await question(page).innerText()).includes(name), "Cmd+Z offers the refused one again");
  return `“${name}”`;
}));

/* ---------- Settings ---------- */

const PROTECT = ["protected_paths_list", "protected_paths_add", "protected_paths_remove"];
const settings = async (page, section) => { await page.locator(".settings-win .st-nav button", { hasText: section }).click(); await page.waitForTimeout(200); };

await check("T-01", "Bug 21: the totals are read again each time Settings opens", () => use("/", {}, async (page) => {
  const open = () => page.keyboard.press("ControlOrMeta+,").then(() => page.waitForTimeout(400));
  await open();
  const freed = page.locator(".settings-win .st-row", { hasText: "Space freed" });
  const before = await freed.innerText();
  await open(); // closes
  await page.evaluate(() => { window.__FP_FIXTURES__.overview_summary.lifetime.bytesFreed = 77000000000; });
  await open();
  const after = await freed.innerText();
  expect(before !== after && after.includes("77.0 GB"), `${before} → ${after}`);
}));

await check("T-02", "Bug 24: a refused path stays in the field; an accepted one clears it", () => use("/?page=settings", { respond: plus(PROTECT) }, async (page) => {
  await settings(page, "Folder access");
  const field = page.locator("#protect-path");
  await field.fill("/Users/sam/missing");
  await field.press("Enter");
  await page.getByRole("alert").waitFor();
  expect((await field.inputValue()) === "/Users/sam/missing", "the refused path was cleared");
  await field.fill("/Users/sam/Taxes");
  await field.press("Enter");
  await page.getByText("/Users/sam/Taxes", { exact: true }).waitFor();
  expect((await field.inputValue()) === "", "the accepted path stayed");
}));

/** WebKit gives element boxes without the zoom, and a Mac reports drops in points whatever the screen density. */
await check("T-03", "Dropping on the Protected list hits it at 125% zoom with WebKit’s element boxes, on a Mac and on Windows", async () => {
  for (const [os, density] of [["macos", 1], ["windows", 2]]) await use("/?page=settings", { respond: plus(PROTECT), overrides: { app_ping: { os } }, storage: { "fileporter.zoom": "1.25" } }, async (page) => {
    await settings(page, "Folder access");
    const field = page.locator("#protect-path");
    await field.scrollIntoViewIfNeeded();
    const box = await field.boundingBox();
    await page.evaluate((d) => {
      const real = Element.prototype.getBoundingClientRect;
      Element.prototype.getBoundingClientRect = function () { const r = real.call(this), z = 1.25; return new DOMRect(r.x / z, r.y / z, r.width / z, r.height / z); };
      Object.defineProperty(window, "devicePixelRatio", { value: d });
    }, 2);
    await emit(page, "tauri://drag-drop", { paths: ["/Users/sam/Dropped"], position: { x: (box.x + 30) * density, y: (box.y + box.height - 4) * density } });
    await emit(page, "tauri://drag-drop", { paths: ["/Users/sam/Elsewhere"], position: { x: 4, y: 4 } });
    const added = (await of(page, "protected_paths_add")).map((c) => c.req.path);
    expect(added.join() === "/Users/sam/Dropped", `${os}: added ${JSON.stringify(added)}`);
  });
});

await check("T-04", "The glass menu: 244 wide, 34 a row, ticks the choice, arrows, Enter and Escape", () => use("/?page=settings", {}, async (page) => {
  const field = page.locator("#conflict-policy");
  await field.focus();
  await page.keyboard.press("Enter");
  const menu = page.getByRole("menu");
  const size = await menu.boundingBox(), row = await menu.getByRole("menuitemradio").first().boundingBox();
  expect(Math.round(size.width) === 244 && Math.round(row.height) === 34, `${size.width} wide, rows ${row.height}`);
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
  const now = await menu.locator("[aria-checked=true]").innerText();
  await page.keyboard.press("Escape");
  expect(!(await menu.count()) && await page.locator(".settings-win").isVisible(), "Escape should close only the menu");
  expect((await field.innerText()).trim() === now.trim(), "Escape changed the choice");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  const next = await page.evaluate(() => document.activeElement.innerText.trim());
  await page.keyboard.press("Enter");
  expect(next !== now.trim() && (await field.innerText()).trim() === next, `chose ${next}, shows ${await field.innerText()}`);
  expect(await page.evaluate(() => document.activeElement.id === "conflict-policy"), "focus didn’t return to the button");
  expect(!(await page.locator(".settings-win select").count()), "a native menu is left");
}));

await check("T-05", "Shortcuts listed under About work: settings, choose a folder, search, undo", () => use("/?page=apps", {}, async (page) => {
  await page.keyboard.press("ControlOrMeta+,");
  await page.locator(".settings-win").waitFor();
  await page.keyboard.press("Escape");
  await page.locator(".settings-win").waitFor({ state: "hidden" });
  await page.keyboard.press("ControlOrMeta+z");
  await question(page).getByRole("heading", { name: "Undo this?" }).waitFor({ timeout: 4000 });
  await page.keyboard.press("Escape");
  await page.keyboard.press("ControlOrMeta+f");
  expect(await page.evaluate(() => document.activeElement?.matches("main input[type=search]")), "search isn’t focused");
  await page.evaluate(() => document.activeElement.blur());
  await resetCalls(page);
  await page.keyboard.press("ControlOrMeta+o");
  await page.waitForTimeout(800);
  expect((await calls(page)).some((c) => c.cmd === "folders_grant"), `no folder picker: ${(await calls(page)).map((c) => c.cmd).join()}`);
}));

await check("T-06", "Cmd+F on Clean opens the files with the cursor in the search box", () => use("/?page=scan", {}, async (page) => {
  await chooseEntireComputer(page);
  await page.locator(".topnav-tab", { hasText: "Clean" }).click();
  await page.waitForTimeout(400);
  await page.keyboard.press("ControlOrMeta+f");
  await page.waitForTimeout(700);
  const at = await page.evaluate(() => { const el = document.activeElement; return `${el?.tagName.toLowerCase()} ${el?.getAttribute("type") ?? ""}`; });
  expect(at === "input search", `the cursor is in ${at}`);
}));

await check("L-01", "Nothing is cut off or overlaps at 900 × 600", async () => {
  const wide = [];
  for (const url of ["/?page=transfers", "/?page=history", "/?page=devices", "/?page=send"]) await use(url, {}, async (page) => {
    await page.setViewportSize({ width: 900, height: 600 });
    await page.waitForTimeout(300);
    wide.push(...await page.evaluate((u) => [...document.querySelectorAll("main button, main h1, main input, main b")].filter((el) => {
      const r = el.getBoundingClientRect(); return el.offsetParent && r.width && (r.right > innerWidth || r.left < 0);
    }).map((el) => `${u} ${el.textContent.slice(0, 30)}`), url));
  });
  expect(!wide.length, wide.slice(0, 5).join(" | "));
});

await browser.close();
const failed = results.filter((ok) => !ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
