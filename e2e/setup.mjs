// A new installation on the mock backend: the hello, setup (real steps, one question at a time, never stuck), the first scan
// that only the user starts, and a total that is shown once and stays. Usage: npm run dev (other terminal), then `npm run e2e:setup`. E2E_SHOTS=<folder> keeps pictures.
import { calls, launch, openPage } from "./lib.mjs";

const COMMANDS = ["app_ping", "platform_capabilities", "settings_get", "folders_list", "folders_grant", "files_scan", "files_cancel", "operation_cancel", "scans_latest", "suggestions_list", "overview_summary",
  "junk_scan", "startup_status", "sharing_begin", "app_restart", "open_privacy_settings", "computer_access_status", "computer_access_propose", "computer_access_grant"];
const HOME = { id: "fld-home", displayName: "alex", path: "/Users/alex", grantedAt: "2026-12-26T09:30:00Z", available: true };
/** `window.__MAC__` plays the backend: tests change it while the screen waits. */
const respond = (start) => `(cmd, args) => {
  const m = window.__MAC__ ??= ${JSON.stringify({ sharing: "ready", disk: "granted", folders: "accessible", home: "granted", ...start })};
  if (cmd === "startup_status") return { sharing: m.begun ? m.sharing : "starting", fullDiskAccess: m.disk };
  if (cmd === "computer_access_status") return { fullDiskAccess: m.disk, protectedFolders: [{ path: "Desktop", status: m.folders }, { path: "Downloads", status: "accessible" }] };
  if (cmd === "open_privacy_settings" || cmd === "app_restart") return null;
  if (cmd === "sharing_begin") { m.begun = true; return null; }
  if (cmd === "folders_list") return m.granted ? [${JSON.stringify(HOME)}] : [];
  if (cmd === "computer_access_grant") {
    if (m.home !== "granted") return { results: [{ id: "home", outcome: m.home, message: "FilePorter can’t open this folder." }] };
    m.granted = true; return { results: [{ id: "home", outcome: "granted", folder: ${JSON.stringify(HOME)} }] };
  }
  if (cmd === "files_scan") return { operationId: "op-home" }; // stays running
  if (cmd === "junk_scan") return { supported: true, measuredAt: "2026-12-26T09:30:00Z", complete: true, totalBytes: 0, reclaimableBytes: 0, items: [] };
}`;
const options = (start = {}, extra = {}) => ({ hello: true, respond: respond(start), overrides: { app_ping: { appVersion: "0.9.0", os: "macos", osVersion: "Mac OS 26.3.0", commands: extra.commands ?? COMMANDS, ...extra.ping }, scans_latest: null }, storage: extra.storage ?? { "fileporter.welcomed": "1" } });

/** Setup and the first start of this version are behind us. */
const DONE = { "fileporter.setup.v1": "done", "fileporter.version": "0.9.0" };
const SCAN = { scanId: "scan-1", folderId: "fld-home", folderName: "alex", finishedAt: "2026-12-26T09:00:00Z", filesScanned: 1200, foldersScanned: 80, totalBytes: 5e9 };
const emit = (page, name, payload) => page.evaluate(([n, p]) => window["_" + window.__FP_LISTENERS__[n]]({ event: n, id: 1, payload: p }), [name, payload]);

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
/** Files, rebuildable folders and junk each answer when the test says so. 5,000 more copies are reported but not listed:
 *  they sit inside the rebuildable folder, so counting them would count that space twice. */
const PARTS = (inner) => `async (cmd, args) => {
  const hold = async (flag) => { while (!window[flag]) await new Promise((r) => setTimeout(r, 50)); };
  if (cmd === "duplicates_find") return { operationId: "op-copies" };
  if (cmd === "suggestions_list") { await hold("__SHOW__");
    const kind = args.req.kinds[0], items = kind === "installer" ? [{ suggestionId: "s1", kind, fileId: "f1", name: "Setup.dmg", path: "/Users/alex/Downloads/Setup.dmg", location: ["Downloads"], sizeBytes: 9e8, modifiedAt: "2026-10-01T00:00:00Z", reason: "Already installed" }]
      : kind === "duplicates" ? [{ suggestionId: "s2", kind, fileId: "f2", name: "a.js", path: "/Users/alex/web/node_modules/a.js", location: ["web", "node_modules"], sizeBytes: 1e6, modifiedAt: "2026-10-01T00:00:00Z", reason: "Copy", keepFileId: "f3" }] : [];
    const extra = kind === "duplicates" ? 5000 : 0;
    return { items, totals: [{ kind, count: items.length + extra, bytes: items.reduce((n, i) => n + i.sizeBytes, 0) + extra * 1e6 }], duplicatesChecked: true }; }
  if (cmd === "regenerable_folders_list") { await hold("__MORE__");
    return { items: [{ path: "/Users/alex/web/node_modules", name: "node_modules", relPath: "web/node_modules", kind: "nodeModules", sizeBytes: 3e8, fileCount: 900, projectRelPath: "web", projectName: "web", restoreHint: "npm install" }], totalBytes: 3e8, fileCount: 900 }; }
  if (cmd === "junk_scan") { await hold("__JUNK__");
    return { supported: true, measuredAt: "2026-12-26T09:30:00Z", complete: true, totalBytes: 5e8, reclaimableBytes: 5e8, items: [{ id: "user-caches", label: "App caches", location: "~/Library/Caches", risk: "safe", mode: "quarantine", status: "measured", totalBytes: 5e8, reclaimableBytes: 5e8, fileCount: 10, candidateCount: 3, sizeBasis: "allocated", rebuildNote: "Apps make these again.", minAgeDays: 0, accessDenied: false, notes: [], measuredAt: "2026-12-26T09:30:00Z", cached: false }] }; }
  return (${inner})(cmd, args);
}`;
/** Notes every different total that appears, however briefly. */
const watchTotals = (page) => page.evaluate(() => {
  window.__TOTALS__ = [];
  const look = () => { const t = document.querySelector(".fp-total")?.textContent; if (t && window.__TOTALS__.at(-1) !== t) window.__TOTALS__.push(t); };
  new MutationObserver(look).observe(document.body, { childList: true, subtree: true, characterData: true }); look();
});
const mac = (page, patch) => page.evaluate((p) => Object.assign(window.__MAC__, p), patch);
const of = async (page, cmd) => (await calls(page)).filter((c) => c.cmd === cmd);
const heading = (page, name) => page.getByRole("heading", { level: 1, name }).waitFor({ timeout: 8000 });
/** Setup is over: the first scan is offered and nothing has been looked at. */
const offered = async (page) => {
  await heading(page, "Find space you can free up");
  await page.getByRole("button", { name: "Start Your First Scan" }).waitFor();
  await page.waitForTimeout(600);
  for (const cmd of ["computer_access_grant", "files_scan", "junk_scan"]) expect(!(await of(page, cmd)).length, `${cmd} ran by itself`);
};
const row = (page, name) => page.locator(".setup li", { hasText: name });
const waiting = (page, name) => row(page, name).getByText("Waiting for you").waitFor({ timeout: 8000 });

const all = [
  ["U-01", "Everything ready: setup runs by itself, then waits; the first scan starts only when it is pressed", () => use(options(), async (page) => {
    await offered(page);
    expect(!(await of(page, "computer_access_status")).length, "macOS would ask folder by folder although it has full access");
    expect((await of(page, "sharing_begin")).length === 1, "sharing must be started once");
    await shot(page, "first-scan");
    await page.getByRole("button", { name: "Start Your First Scan" }).click();
    await heading(page, "Scanning");
    const grant = await of(page, "computer_access_grant"), scans = await of(page, "files_scan");
    expect(JSON.stringify(grant.map((c) => c.req)) === '[{"ids":["home"]}]', JSON.stringify(grant));
    expect(scans.length === 1 && scans[0].req.folderId === "fld-home", JSON.stringify(scans));
    expect(!(await of(page, "folders_grant")).length, "a folder picker was opened");
    await shot(page, "scanning");
  })],
  ["U-02", "Keychain question open: the screen says so, asks for nothing else, and goes on once answered", () => use(options({ sharing: "starting" }), async (page) => {
    await waiting(page, "Getting file sharing ready");
    expect(/keychain.*Always Allow/.test(await page.locator(".setup-sub").innerText()), "no explanation");
    expect(await row(page, "Getting access to your files").getByText("Done").count(), "the Keychain was asked about before access was settled");
    for (const cmd of ["computer_access_status", "computer_access_grant", "junk_scan", "files_scan"]) expect(!(await of(page, cmd)).length, `${cmd} ran while the question was open`);
    await shot(page, "keychain");
    await mac(page, { sharing: "ready" });
    await offered(page);
  })],
  ["U-03", "Keychain denied: that step is skipped, the rest goes on", () => use(options({ sharing: "unavailable" }), async (page) => {
    await row(page, "Getting file sharing ready").getByText("Skipped").waitFor();
    await offered(page);
  })],
  ["U-04", "Full Disk Access comes first; once it is on, setup waits for the restart and starts nothing that it would cut off", () => use(options({ disk: "restricted" }), async (page) => {
    await waiting(page, "Getting access to your files");
    await shot(page, "access");
    await page.getByRole("button", { name: "Open System Settings" }).click();
    expect((await of(page, "open_privacy_settings"))[0]?.req.pane === "fullDiskAccess", "wrong page");
    await page.getByText(/turn on FilePorter/).waitFor();
    expect(!(await of(page, "sharing_begin")).length, "the Keychain question came before Full Disk Access");
    await mac(page, { disk: "granted" });
    await page.getByText(/choose Quit & Reopen, or restart it here/).waitFor();
    await shot(page, "restart");
    await page.waitForTimeout(1600);
    for (const cmd of ["sharing_begin", "files_scan", "junk_scan", "computer_access_status"]) expect(!(await of(page, cmd)).length, `${cmd} ran before the restart`);
    await page.getByRole("button", { name: "Restart FilePorter" }).click();
    expect((await of(page, "app_restart")).length === 1, "no restart");
    // The new start: setup is there again, takes the access as given and carries on.
    await page.addInitScript(() => { window.__MAC__ = { sharing: "ready", disk: "granted", folders: "accessible", home: "granted" }; });
    await page.reload();
    await heading(page, "Setting things up for you");
    await offered(page);
    expect((await of(page, "sharing_begin")).length === 1 && !(await of(page, "open_privacy_settings")).length, "asked again");
  })],
  ["U-05", "Without it: macOS asks folder by folder, then about the Keychain, then the first scan is offered", () => use(options({ disk: "restricted", folders: "restricted" }), async (page) => {
    await waiting(page, "Getting access to your files");
    await page.getByRole("button", { name: "Continue Without It" }).click();
    await row(page, "Getting access to your files").getByText("Partly").waitFor();
    await offered(page);
    const order = (await calls(page)).map((c) => c.cmd).filter((c) => ["computer_access_status", "sharing_begin", "files_scan"].includes(c));
    expect(order.join() === "computer_access_status,sharing_begin", order.join());
  })],
  ["U-06", "It happens once: the next start opens the app", () => use(options({}, { storage: DONE }), async (page) => {
    await heading(page, "Find space you can free up");
    expect(!(await of(page, "startup_status")).length, "setup ran again");
    expect((await of(page, "sharing_begin")).length === 1, "sharing was not started");
    await page.getByRole("button", { name: "Start Your First Scan" }).click();
    await heading(page, "Scanning");
    expect((await of(page, "files_scan"))[0].req.folderId === "fld-home", "not the home folder");
  })],
  ["U-07", "Home can’t be opened: the app says why and offers the scan again", () => use(options({ home: "denied" }), async (page) => {
    await page.getByRole("button", { name: "Start Your First Scan" }).click();
    await page.getByText("FilePorter can’t open this folder.").first().waitFor();
    await page.getByRole("button", { name: "Start Your First Scan" }).waitFor();
  })],
  ["U-08", "Windows: no Mac wording and no System Settings", () => use(options({ disk: "notApplicable", sharing: "starting" }, { ping: { os: "windows", osVersion: "Windows 11" } }), async (page) => {
    await page.waitForTimeout(2500);
    const text = await page.locator(".setup").innerText();
    expect(!/mac|keychain|System Settings/i.test(text), text);
    await mac(page, { sharing: "ready" });
    await offered(page);
    expect(!/\bmac\b/i.test(await page.locator(".clean-landing").innerText()), "Mac wording on Windows");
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
    await offered(page);
  })],
  ["U-11", "After an update on a Mac: what macOS forgot is asked for again, in the same order, and no new scan starts", () => use(options({ disk: "restricted" }, { storage: { ...DONE, "fileporter.version": "0.8.0" } }), async (page) => {
    await heading(page, "Updated to 0.9.0");
    await waiting(page, "Getting access to your files");
    await page.getByText(/After an update, macOS forgets/).waitFor();
    await shot(page, "updated");
    expect(!(await of(page, "sharing_begin")).length, "the Keychain question came first");
    await page.getByRole("button", { name: "Continue Without It" }).click();
    await heading(page, "Find space you can free up");
    expect(!(await of(page, "files_scan")).length, "scanned again");
    expect(await page.evaluate(() => localStorage.getItem("fileporter.version")) === "0.9.0", "asked again at the next start");
  })],
  ["U-12", "After an update on Windows: the app opens at once and says so", () => use(options({ disk: "notApplicable" }, { ping: { os: "windows", osVersion: "Windows 11" }, storage: { ...DONE, "fileporter.version": "0.8.0" } }), async (page) => {
    await page.getByText("FilePorter was updated to version 0.9.0.").first().waitFor();
    await heading(page, "Find space you can free up");
    expect((await of(page, "sharing_begin")).length === 1, "sharing was not started");
  })],
  ["U-13", "A scan that a restart cut off starts again by itself, once", async () => {
    const cut = (resumed) => ({ ...DONE, "fileporter.scanRunning.v1": JSON.stringify({ ids: ["fld-home"], resumed }) });
    await use({ ...options({ granted: true }, { storage: cut(false) }) }, async (page) => {
      await heading(page, "Scanning");
      expect((await of(page, "files_scan")).length === 1, "not started once");
      expect(await page.evaluate(() => JSON.parse(localStorage.getItem("fileporter.scanRunning.v1")).resumed) === true, "it could start for ever");
    });
    await use({ ...options({ granted: true }, { storage: cut(true) }) }, async (page) => {
      await heading(page, "Find space you can free up");
      expect(!(await of(page, "files_scan")).length, "started a second time");
    });
  }],
  ["U-14", "The total is shown once, when every part is counted; it never starts small and jumps", () => {
    const base = options({ granted: true }, { commands: [...COMMANDS, "regenerable_folders_list"], storage: { ...DONE, "fileporter.knownScans.v1": JSON.stringify({ "fld-home": SCAN }) } });
    return use({ ...base, respond: PARTS(base.respond) }, async (page) => {
      await heading(page, "Opening your results");
      await watchTotals(page);
      const state = (name) => page.locator(".clean-counting li", { hasText: name }).locator(".clean-line-state").innerText();
      for (const [flag, name] of [["__SHOW__", "Your files"], ["__JUNK__", "App caches and leftovers"]]) {
        expect(await state(name) === "Counting", `${name} was ticked too early`);
        await page.evaluate((f) => { window[f] = true; }, flag);
        await page.waitForTimeout(700);
        expect(await state(name) === "Counted", `${name} isn’t ticked`);
        expect(!(await page.locator(".fp-total").count()), "a part of the total was shown as if it were all of it");
        await shot(page, `counting-${name.split(" ")[1]}`);
      }
      await page.evaluate(() => { window.__MORE__ = true; });
      await page.getByRole("heading", { level: 1, name: /1\.7 GB found/ }).waitFor();
      await page.waitForTimeout(1200);
      expect((await page.evaluate(() => window.__TOTALS__)).join() === "1.7 GB", `totals on screen: ${await page.evaluate(() => window.__TOTALS__)}`);
      await shot(page, "total");
    });
  }],
  ["U-15", "An update shows each step with real numbers, in the banner and in Settings; a failure says why and can be repeated", () => {
    const base = options({ granted: true }, { commands: [...COMMANDS, "app_update_check", "app_update_install"], storage: DONE });
    const respond = `async (cmd, args) => {
      if (cmd === "app_update_check") return { version: "0.10.0", currentVersion: "0.9.0" };
      if (cmd === "app_update_install") { while (!window.__END__) await new Promise((r) => setTimeout(r, 50)); window.__END__ = false; throw { code: "E_INTERNAL", message: "Couldn't reach the download server. Check your internet connection and try again.", retryable: true }; }
      return (${base.respond})(cmd, args);
    }`;
    return use({ ...base, respond }, async (page) => {
      await page.getByText("FilePorter 0.10.0 is available").waitFor();
      await shot(page, "update-offered");
      await page.getByRole("button", { name: "Update Now" }).click();
      await page.getByText("Reaching the download server").waitFor();
      const bar = page.getByRole("progressbar", { name: "Update progress" });
      expect(await bar.getAttribute("aria-valuenow") === null, "a number before anything is known");
      await emit(page, "update://progress", { phase: "downloading", receivedBytes: 4200000, totalBytes: 12000000 });
      await page.getByText("Downloading: 4.2 of 12.0 MB (35%)").waitFor();
      expect(await bar.getAttribute("aria-valuenow") === "35", "the bar doesn't match");
      await shot(page, "update-banner");
      await page.keyboard.press("Meta+,");
      await page.getByRole("button", { name: "About" }).or(page.getByRole("tab", { name: "About" })).first().click();
      await page.getByText("Updating to version 0.10.0").waitFor();
      await shot(page, "update-settings");
      expect(await page.locator(".settings-win").getByText("Downloading: 4.2 of 12.0 MB (35%)").count(), "Settings shows something else");
      await emit(page, "update://progress", { phase: "installing", receivedBytes: 12000000, totalBytes: 12000000 });
      await page.locator(".settings-win").getByText("Download finished. Checking and installing it").waitFor();
      await emit(page, "update://progress", { phase: "restarting", receivedBytes: 12000000, totalBytes: 12000000 });
      await page.locator(".settings-win").getByText("Installed. FilePorter is restarting").waitFor();
      await page.evaluate(() => { window.__END__ = true; });
      await page.locator(".settings-win").getByText(/Couldn't reach the download server.*Nothing was changed/).waitFor();
      await page.locator(".settings-win").getByRole("button", { name: "Try Again" }).click();
      await page.locator(".settings-win").getByText("Reaching the download server").waitFor();
      expect((await of(page, "app_update_install")).length === 2 && (await of(page, "app_update_check")).length === 1, "asked for the version more than once");
    });
  }],
  ["U-16", "A new installation says hello first and asks for nothing until Get Started; the hello comes once", () => use(options({ disk: "restricted" }, { storage: {} }), async (page) => {
    await heading(page, "What should we call you?");
    await shot(page, "name");
    await page.keyboard.type("  Alex ");
    await page.keyboard.press("Enter");
    await heading(page, "Hi Alex, welcome to FilePorter");
    await page.waitForTimeout(1900);
    await shot(page, "hello");
    for (const cmd of ["startup_status", "sharing_begin", "computer_access_status", "computer_access_grant", "files_scan", "junk_scan", "open_privacy_settings"]) expect(!(await of(page, cmd)).length, `${cmd} ran behind the hello`);
    expect(await page.evaluate(() => document.activeElement?.textContent) === "Get Started", "Return doesn’t go on");
    await page.setViewportSize({ width: 900, height: 600 });
    await shot(page, "hello-small");
    expect(await page.evaluate(() => { const m = document.querySelector(".setup"); return m.scrollHeight <= m.clientHeight; }), "cut off in the smallest window");
    await page.keyboard.press("Enter");
    await heading(page, "Setting things up for you");
    await waiting(page, "Getting access to your files");
    const named = (await of(page, "settings_set")).map((c) => c.req.deviceName);
    expect(named.join() === "Alex" && !(await of(page, "sharing_begin")).length, `named ${JSON.stringify(named)}, or sharing began first`);
    await page.reload();
    await heading(page, "Setting things up for you");
    expect(!(await page.getByText(/Welcome to FilePorter|What should we call you/i).count()), "the restart of setup brought the hello back");
  })],
  ["U-18", "The name can be skipped; the computer then keeps its own", () => use(options({ disk: "restricted" }, { storage: {} }), async (page) => {
    await page.getByRole("button", { name: "Skip" }).click();
    await heading(page, "Hi. Welcome to FilePorter");
    await page.getByRole("button", { name: "Get Started" }).click();
    await waiting(page, "Getting access to your files");
    expect(!(await of(page, "settings_set")).length, "a name was saved");
  })],
  ["U-17", "From the first scan to the total: copies, folders and app junk are all in the first number shown", () => {
    const base = options({ granted: true }, { commands: [...COMMANDS, "regenerable_folders_list", "duplicates_find"], storage: DONE });
    return use({ ...base, respond: PARTS(base.respond) }, async (page) => {
      await page.getByRole("button", { name: "Start Your First Scan" }).click();
      await heading(page, "Scanning");
      await watchTotals(page);
      await page.evaluate(() => { window.__SHOW__ = window.__MORE__ = true; });
      const summary = { ...SCAN, status: "completed" };
      await emit(page, "scan://completed", { operationId: "op-home", summary });
      await page.getByText(/Checking for identical copies/).waitFor();
      await page.waitForTimeout(500);
      expect(!(await of(page, "suggestions_list")).length, "results were read before the copies were checked");
      await emit(page, "op://completed", { operationId: "op-copies", status: "completed" });
      await heading(page, "Adding everything up");
      await page.waitForTimeout(700);
      expect(!(await page.locator(".fp-total").count()), "a total without app junk");
      await page.evaluate(() => { window.__JUNK__ = true; });
      await page.getByRole("heading", { level: 1, name: /1\.7 GB found/ }).waitFor();
      await page.waitForTimeout(1200);
      expect((await page.evaluate(() => window.__TOTALS__)).join() === "1.7 GB", `totals on screen: ${await page.evaluate(() => window.__TOTALS__)}`);
      // The parts add up to the headline, and the review says the same number.
      const gb = (await page.locator(".fp-val").allInnerTexts()).reduce((sum, t) => sum + parseFloat(t) * (/GB/.test(t) ? 1 : 1e-3), 0);
      expect(Math.abs(gb - 1.7) < 0.06, `the parts add up to ${gb}`);
      await page.getByRole("button", { name: "Review results" }).click();
      await page.getByText(/of 1\.7 GB found/).waitFor();
    });
  }],
];
const queue = [...all];
await Promise.all([1, 2, 3].map(async () => { for (let next; (next = queue.shift());) await check(...next); }));
await browser.close();
console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
