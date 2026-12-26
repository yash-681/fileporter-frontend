// The setup screen of a new installation, on the mock backend: real steps, one question at a time, never stuck, and the
// whole-Mac scan it ends with. Usage: npm run dev (other terminal), then `npm run e2e:setup`. E2E_SHOTS=<folder> keeps pictures.
import { calls, launch, openPage } from "./lib.mjs";

const COMMANDS = ["app_ping", "platform_capabilities", "settings_get", "folders_list", "folders_grant", "files_scan", "files_cancel", "operation_cancel", "scans_latest", "suggestions_list", "overview_summary",
  "junk_scan", "startup_status", "open_privacy_settings", "computer_access_status", "computer_access_propose", "computer_access_grant"];
const HOME = { id: "fld-home", displayName: "alex", path: "/Users/alex", grantedAt: "2026-12-26T09:30:00Z", available: true };
/** `window.__MAC__` plays the backend: tests change it while the screen waits. */
const respond = (start) => `(cmd, args) => {
  const m = window.__MAC__ ??= ${JSON.stringify({ sharing: "ready", disk: "granted", folders: "accessible", home: "granted", ...start })};
  if (cmd === "startup_status") return { sharing: m.sharing, fullDiskAccess: m.disk };
  if (cmd === "computer_access_status") return { fullDiskAccess: m.disk, protectedFolders: [{ path: "Desktop", status: m.folders }, { path: "Downloads", status: "accessible" }] };
  if (cmd === "open_privacy_settings") return null;
  if (cmd === "folders_list") return m.granted ? [${JSON.stringify(HOME)}] : [];
  if (cmd === "computer_access_grant") {
    if (m.home !== "granted") return { results: [{ id: "home", outcome: m.home, message: "FilePorter can’t open this folder." }] };
    m.granted = true; return { results: [{ id: "home", outcome: "granted", folder: ${JSON.stringify(HOME)} }] };
  }
  if (cmd === "files_scan") return { operationId: "op-home" }; // stays running
  if (cmd === "junk_scan") return { supported: true, measuredAt: "2026-12-26T09:30:00Z", complete: true, totalBytes: 0, reclaimableBytes: 0, items: [] };
}`;
const options = (start = {}, extra = {}) => ({ respond: respond(start), overrides: { app_ping: { os: "macos", osVersion: "Mac OS 26.3.0", commands: extra.commands ?? COMMANDS, ...extra.ping }, scans_latest: null }, storage: extra.storage });

const results = [];
async function check(id, title, fn) {
  if (process.env.E2E_ONLY && !process.env.E2E_ONLY.split(",").includes(id)) return;
  try { await fn(); results.push(true); console.log(`✔ ${id} ${title}`); }
  catch (e) { results.push(false); console.log(`✘ ${id} ${title}\n    ${String(e.message ?? e).replace(/\n/g, " / ").slice(0, 500)}`); }
}
const expect = (cond, msg) => { if (!cond) throw new Error(msg); };
const browser = await launch();
const use = async (opts, fn) => { const s = await openPage(browser, "/?page=overview", opts); try { await fn(s.page); expect(!s.errors.length, s.errors.join(" | ")); } finally { await s.context.close(); } };
const shot = (page, name) => process.env.E2E_SHOTS ? page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}.png` }) : null;
const mac = (page, patch) => page.evaluate((p) => Object.assign(window.__MAC__, p), patch);
const of = async (page, cmd) => (await calls(page)).filter((c) => c.cmd === cmd);
const heading = (page, name) => page.getByRole("heading", { level: 1, name }).waitFor({ timeout: 8000 });
const row = (page, name) => page.locator(".setup li", { hasText: name });
const waiting = (page, name) => row(page, name).getByText("Waiting for you").waitFor({ timeout: 8000 });

const all = [
  ["U-01", "Everything ready: setup runs by itself and the home folder is being scanned, no picker", () => use(options(), async (page) => {
    await heading(page, "Scanning");
    const grant = await of(page, "computer_access_grant"), scans = await of(page, "files_scan");
    expect(JSON.stringify(grant.map((c) => c.req)) === '[{"ids":["home"]}]', JSON.stringify(grant));
    expect(scans.length === 1 && scans[0].req.folderId === "fld-home", JSON.stringify(scans));
    expect(!(await of(page, "folders_grant")).length, "a folder picker was opened");
    expect(!(await of(page, "computer_access_status")).length, "macOS would ask folder by folder although it has full access");
    await shot(page, "scanning");
  })],
  ["U-02", "Keychain question open: the screen says so, asks for nothing else, and goes on once answered", () => use(options({ sharing: "starting" }), async (page) => {
    await waiting(page, "Getting file sharing ready");
    expect(/keychain.*Always Allow/.test(await page.locator(".setup-sub").innerText()), "no explanation");
    for (const cmd of ["computer_access_status", "computer_access_grant", "junk_scan", "files_scan"]) expect(!(await of(page, cmd)).length, `${cmd} ran while the question was open`);
    await shot(page, "keychain");
    await mac(page, { sharing: "ready" });
    await heading(page, "Scanning");
  })],
  ["U-03", "Keychain denied: that step is skipped, the rest goes on", () => use(options({ sharing: "unavailable", disk: "restricted" }), async (page) => {
    await waiting(page, "Getting access to your files");
    expect((await row(page, "Getting file sharing ready").innerText()).includes("Skipped"), "not marked as skipped");
  })],
  ["U-04", "Full Disk Access: the button opens the right page and setup goes on by itself once it is on", () => use(options({ disk: "restricted" }), async (page) => {
    await waiting(page, "Getting access to your files");
    await shot(page, "access");
    await page.getByRole("button", { name: "Open System Settings" }).click();
    expect((await of(page, "open_privacy_settings"))[0]?.req.pane === "fullDiskAccess", "wrong page");
    await page.getByText(/turn on FilePorter/).waitFor();
    expect(!(await of(page, "files_scan")).length, "scanned before access was given");
    await mac(page, { disk: "granted" });
    await heading(page, "Scanning");
    expect(!(await of(page, "computer_access_status")).length, "folders were asked about too");
  })],
  ["U-05", "Without it: folders and other apps are asked about here, then the scan starts", () => use(options({ disk: "restricted", folders: "restricted" }), async (page) => {
    await waiting(page, "Getting access to your files");
    await page.getByRole("button", { name: "Continue Without It" }).click();
    await row(page, "Getting access to your files").getByText("Partly").waitFor();
    await heading(page, "Scanning");
    const order = (await calls(page)).map((c) => c.cmd).filter((c) => ["computer_access_status", "junk_scan", "files_scan"].includes(c));
    expect(order.join() === "computer_access_status,junk_scan,files_scan", order.join());
  })],
  ["U-06", "It happens once: the next start opens the app", () => use(options({}, { storage: { "fileporter.setup.v1": "done" } }), async (page) => {
    await heading(page, "Find space you can free up");
    expect(!(await of(page, "startup_status")).length, "setup ran again");
    await page.getByRole("button", { name: "Scan This Mac" }).click();
    await heading(page, "Scanning");
    expect((await of(page, "files_scan"))[0].req.folderId === "fld-home", "not the home folder");
  })],
  ["U-07", "Home can’t be opened: the app says why and offers the scan again", () => use(options({ home: "denied" }), async (page) => {
    await heading(page, "Find space you can free up");
    await page.getByText("FilePorter can’t open this folder.").first().waitFor();
    await page.getByRole("button", { name: "Scan This Mac" }).waitFor();
  })],
  ["U-08", "Windows: no Mac wording and no System Settings", () => use(options({ disk: "notApplicable", sharing: "starting" }, { ping: { os: "windows", osVersion: "Windows 11" } }), async (page) => {
    await page.waitForTimeout(2500);
    const text = await page.locator(".setup").innerText();
    expect(!/mac|keychain|System Settings/i.test(text), text);
    await mac(page, { sharing: "ready" });
    await heading(page, "Scanning");
  })],
  ["U-09", "An older backend skips setup and keeps choosing folders", () => use(options({}, { commands: COMMANDS.filter((c) => !/startup|computer/.test(c)) }), async (page) => {
    await heading(page, "Find space you can free up");
    await page.getByRole("button", { name: "Choose What to Scan" }).waitFor();
  })],
  ["U-10", "Fits the smallest window, and keyboard alone is enough", () => use(options({ disk: "restricted" }), async (page) => {
    await page.setViewportSize({ width: 900, height: 600 });
    await waiting(page, "Getting access to your files");
    const fits = await page.evaluate(() => { const m = document.querySelector(".setup"); return m.scrollHeight <= m.clientHeight && document.querySelector(".setup-actions").getBoundingClientRect().bottom <= innerHeight; });
    await shot(page, "small");
    expect(fits, "cut off");
    expect(await page.evaluate(() => document.activeElement?.textContent) === "Open System Settings", "the main button has no focus");
    await page.keyboard.press("Meta+,");
    expect(await page.getByRole("heading", { name: "Setting things up for you" }).isVisible(), "a shortcut left setup");
    await page.keyboard.press("Tab"); await page.keyboard.press("Enter");
    await heading(page, "Scanning");
  })],
];
const queue = [...all];
await Promise.all([1, 2, 3].map(async () => { for (let next; (next = queue.shift());) await check(...next); }));
await browser.close();
console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
