// What must be true of FilePorter on Windows, one check per promise. The app is the shipped bundle in Microsoft Edge, against
// the simulated PC of world.mjs. Usage: node e2e/windows/checks.mjs (starts its own copy of the app; E2E_BASE uses a running
// one). E2E_ONLY=W-01,W-02 runs just those, E2E_SHOTS=<folder> keeps pictures.
import { calls, event, launch, openPage, send } from "./world.mjs";
import { IN_PAGE, SCREENS, everything, problemsOf } from "./screens.mjs";

const own = process.env.E2E_BASE ? null : await (await import("./serve.mjs")).serve();
const BASE = process.env.E2E_BASE ?? own.base, ONLY = process.env.E2E_ONLY?.split(",");
const browser = await launch();
const expect = (ok, message) => { if (!ok) throw new Error(message); };
const body = async (page) => (await page.locator("body").innerText()).replace(/\s+/g, " ");
const says = async (page, ...wanted) => { const text = await body(page); for (const w of wanted) expect(w instanceof RegExp ? w.test(text) : text.includes(w), `“${w}” is missing in: ${text.slice(0, 700)}`); };
const silent = async (page, ...unwanted) => { const text = await body(page); for (const w of unwanted) expect(!(w instanceof RegExp ? w.test(text) : text.includes(w)), `“${w}” should not be there: ${text.slice(0, 500)}`); };
const button = (page, name, options) => page.getByRole("button", { name, ...options }).first();
const reqs = async (page, cmd) => (await calls(page, cmd)).map((c) => c.req);
const shot = (page, name) => process.env.E2E_SHOTS ? page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}.png` }) : null;
/** Text, wording, leaked values and width, as in the crawl. */
const clean = async (page, where) => { await page.evaluate(IN_PAGE); const bad = problemsOf(await page.evaluate(() => window.__CRAWL__.scan())); expect(!bad.length, `${where}: ${bad.join(" | ")}`); };
const use = async (url, options, fn) => {
  const s = await openPage(browser, BASE, url, options);
  try { await fn(s.page); expect(!s.errors.length || options.failing, s.errors.join(" | ")); expect(!s.errors.some((e) => /^crash/.test(e)), s.errors.join(" | ")); } finally { await s.context.close(); }
};
const CHECKS = [];
const check = (id, title, fn) => CHECKS.push({ id, title, fn });

/** Selects only these categories on Ready to clean and opens the clean-up dialog. */
async function openCleanup(page, ...names) {
  await button(page, "Clear selection").click();
  for (const name of names) await page.getByRole("checkbox", { name: `Select all in ${name}` }).first().click();
  await button(page, /^Clean up/).click();
  await page.locator(".review-confirm-btn:not([disabled])").waitFor();
}
const go2 = async (page) => { const main = page.locator(".review-confirm-btn"); await main.click(); await page.getByText("Are you sure?").waitFor(); await main.click(); await page.locator(".is-result").waitFor(); };

const HOME = { id: "fld-home", displayName: "alex", path: "C:\\Users\\alex", grantedAt: "2026-12-26T09:30:00Z", available: true };
check("W-01", "First start: asks the name, sets up without any Mac permission, and scans the user's folder only when told to", () => use("/?page=overview", {
  setup: true, wait: 0, overrides: { folders_list: [], scans_latest: { $all: 1 } },
  respond: `(cmd, req, W) => { const home = ${JSON.stringify(HOME)};
    if (cmd === "folders_list") return W.home ? [home] : [];
    if (cmd === "scans_latest") return null;
    if (cmd === "computer_access_grant") { W.home = true; return { results: [{ id: "home", outcome: "granted", folder: home }] }; }
    if (cmd === "files_scan") return { operationId: "op-home" }; }`,
}, async (page) => {
  await page.getByLabel("What should we call you?").fill("Alex");
  await page.keyboard.press("Enter");
  await button(page, "Get Started").click();
  const first = button(page, "Start Your First Scan");
  await first.waitFor({ timeout: 12000 });
  expect((await reqs(page, "settings_set")).some((r) => r.deviceName === "Alex"), "the name wasn't saved");
  expect(!(await reqs(page, "files_scan")).length, "a scan started by itself");
  await first.click();
  await page.waitForFunction(() => window.__WIN__.calls.some((c) => c.cmd === "files_scan"), null, { timeout: 12000 });
  await silent(page, /Full Disk Access|System Settings|Keychain|macOS/);
  expect((await reqs(page, "files_scan"))[0].folderId === "fld-home", "another folder was scanned");
  expect(!(await reqs(page, "folders_grant")).length && !(await reqs(page, "open_privacy_settings")).length, "it asked for a folder or a permission");
  await clean(page, "setup"); await shot(page, "W-01");
}));
check("W-02", "Clean to the Recycle Bin: files and caches go there, and Undo brings them back", () => use("/?page=review", {}, async (page) => {
  await openCleanup(page, "System junk");
  await says(page, "Move to the Recycle Bin", "Easy to undo"); await silent(page, "You can put things back from there");
  await clean(page, "clean-up dialog");
  await page.locator(".review-confirm-btn").click();
  await says(page, "undo this from History"); await silent(page, "You can put them back from Recycle Bin");
  await page.locator(".review-confirm-btn").click(); await page.locator(".is-result").waitFor();
  const [asked] = await reqs(page, "junk_preview");
  expect(asked.handling === "trash", JSON.stringify(asked));
  await says(page, "Recycle Bin"); await clean(page, "result"); await shot(page, "W-02");
  await page.locator(".is-result").getByRole("button", { name: "Undo" }).click(); await button(page, "Yes, Undo").click(); await page.locator(".is-undone").waitFor();
  expect((await reqs(page, "junk_undo")).length === 1, "the backend was not asked to undo"); await clean(page, "undone");
}));
check("W-03", "Clean to the review folder: can be undone, and the reminder afterwards is true", () => use("/?page=review", {}, async (page) => {
  await openCleanup(page, "System junk");
  await page.getByRole("radio", { name: /review folder/ }).check({ force: true });
  await page.locator(".review-confirm-btn:not([disabled])").waitFor(); await page.waitForTimeout(500);
  await says(page, "FilePorter Review folder on your Desktop");
  await go2(page);
  expect((await reqs(page, "junk_preview")).at(-1).handling === "reviewFolder", "went somewhere else");
  await page.locator(".is-result").getByRole("button", { name: "Undo" }).click(); await button(page, "Yes, Undo").click(); await page.locator(".is-undone").waitFor();
  expect((await reqs(page, "junk_undo")).length === 1, "the backend was not asked to undo");
  await clean(page, "undone");
}));
check("W-04", "System-wide junk: Windows' permission window is announced, and closing it changes nothing", () => use("/?page=review", {
  respond: `(cmd) => cmd === "junk_system_clean" ? { removed: 0, removedBytes: 0, skipped: 0, cancelled: true, skippedReasons: [] } : undefined`,
}, async (page) => {
  await openCleanup(page, "System-wide junk");
  await says(page, "needs your permission", "Windows asks you once"); await silent(page, /password/i);
  await page.locator(".review-confirm-btn").click(); await says(page, "Windows asks for your permission first");
  await page.locator(".review-confirm-btn").click(); await page.locator(".is-result").waitFor();
  await says(page, "You closed the permission request"); await silent(page, /password/i); await shot(page, "W-04");
}));
check("W-05", "Shortcuts use Ctrl: Settings, search, folder, clean-up dialog", () => use("/?page=overview", {}, async (page) => {
  await page.keyboard.press("Control+,"); await page.getByText("Choose how FilePorter works").first().waitFor();
  await page.keyboard.press("Control+,"); await page.waitForTimeout(400);
  await button(page, /Review results/i).click(); await page.getByRole("heading", { name: "Ready to clean" }).waitFor();
  await page.keyboard.press("Control+Delete"); await page.locator(".review-confirm-btn").waitFor();
  expect(!(await reqs(page, "junk_apply")).length && !(await reqs(page, "operation_apply")).length, "the shortcut cleaned without asking");
  await page.keyboard.press("Escape");
  await page.locator(".topnav").getByRole("button", { name: /^Organize/ }).click(); await page.waitForTimeout(500); await everything(page);
  await page.keyboard.press("Control+f"); await page.waitForTimeout(700);
  expect(await page.evaluate(() => document.activeElement?.matches("input[type=search]")), "Ctrl+F did not reach a search field");
  await page.evaluate(() => document.activeElement.blur());
  await page.keyboard.press("Control+o"); await page.waitForTimeout(700); expect((await reqs(page, "folders_grant")).length === 1, "Ctrl O did not open the folder picker");
}));
check("W-06", "Ctrl Z asks before it undoes", () => use("/?page=history", {}, async (page) => {
  await page.keyboard.press("Control+z"); await page.waitForTimeout(600);
  expect(!(await reqs(page, "operation_undo")).length, "undone without a question");
  expect(await page.locator("dialog[open],[role=dialog],[role=alertdialog]").count() || /Undo/.test(await body(page)), "nothing asked");
}));
check("W-07", "Ctrl +, Ctrl − and Ctrl 0 change the size, also with the number pad, and it is remembered", () => use("/?page=overview", {}, async (page) => {
  const width = () => page.evaluate(() => document.documentElement.style.getPropertyValue("--fp-zoom"));
  const was = await width();
  await page.keyboard.press("Control+="); const more = await width(); expect(Number(more) > Number(was), `${was} → ${more}`);
  await page.keyboard.press("Control+0"); expect(await width() === was, "Ctrl 0 did not reset");
  await page.keyboard.press("Control+NumpadSubtract"); const less = await width(); expect(Number(less) < Number(was), `${was} → ${less}`);
  await page.reload(); await page.locator("h1:visible").first().waitFor(); expect(await width() === less, "forgotten after a restart");
}));
check("W-08", "Settings lists every shortcut with Ctrl", () => use("/?page=settings", {}, async (page) => {
  for (const tab of ["Folder access", "Appearance", "Scanning", "Transfers", "About", "General"]) { await page.locator(".st-nav, nav").getByRole("button", { name: tab, exact: true }).or(page.getByRole("tab", { name: tab, exact: true })).first().click(); await page.waitForTimeout(350); await clean(page, tab); await shot(page, `W-08-${tab}`); }
}));
for (const [mode, wanted] of [["friendly", / › /], ["short", /…\\/], ["full", /C:\\Users\\alex\\/]]) check(`W-09-${mode}`, `History and Transfer write paths the Windows way (${mode})`, async () => {
  await use("/?page=history", { overrides: { settings_get: { pathDisplayMode: mode } } }, async (page) => {
    await button(page, /Screenshots to Pictures/).click(); await page.waitForTimeout(700);
    await says(page, wanted); await silent(page, /…\/|\/Users\//); await clean(page, mode); await shot(page, `W-09-${mode}`);
  });
});
check("W-10", "Protected paths: a Windows path is accepted, wrong ones are refused with a reason", () => use("/?page=settings", {}, async (page) => {
  await button(page, "Folder access").or(page.getByRole("tab", { name: "Folder access" })).first().click();
  const field = page.locator("#protect-path"), list = page.locator(".st-drop");
  const add = async (path) => { await field.fill(path); await field.press("Enter"); await page.waitForTimeout(300); };
  await add("D:\\Photos & Räume\\2026"); expect((await list.innerText()).includes("D:\\Photos & Räume\\2026"), "not added");
  await add("Documents\\x"); await says(page, "by its full path"); await add("D:\\"); await says(page, "whole drive");
  await button(page, "Stop protecting D:\\Photos & Räume\\2026").click(); await page.waitForTimeout(300);
  expect(!(await list.innerText()).includes("Räume"), "not removed"); await silent(page, "Library folders"); await says(page, "Program Files");
}));
for (const scale of [1, 1.25, 1.5, 2]) check(`W-11-${scale * 100}`, `A file dropped from File Explorer lands on the list at ${scale * 100}% display scale, and only there`, () => use("/?page=settings", { scale, size: [Math.round(1440 / scale), Math.round(900 / scale)] }, async (page) => {
  await button(page, "Folder access").or(page.getByRole("tab", { name: "Folder access" })).first().click(); await page.waitForTimeout(500);
  await page.locator(".st-drop").scrollIntoViewIfNeeded();
  const on = await page.locator(".st-drop").evaluate((el) => { const b = el.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + Math.min(20, b.height / 2) }; });
  // Windows reports physical pixels.
  const drop = (at, name) => send(page, "tauri://drag-drop", { paths: [name], position: { x: at.x * scale, y: at.y * scale } });
  await drop({ x: 5, y: 5 }, "C:\\Users\\alex\\Nowhere"); await drop(on, "C:\\Users\\alex\\Dropped"); await page.waitForTimeout(400);
  const text = await page.locator(".st-drop").innerText();
  expect(text.includes("C:\\Users\\alex\\Dropped"), "the drop was missed"); expect(!text.includes("Nowhere"), "a drop outside the list was taken");
}));
check("W-12", "Storage shows Windows drives, without Mac-only figures", () => use("/?page=storage", {}, async (page) => { await says(page, "Local Disk (C:)", "Backup (D:)"); await silent(page, "Purgeable", "Snapshots", "Startup"); await clean(page, "storage"); }));
check("W-13", "The folder picker is described with Windows' own words", () => use("/?page=settings", { overrides: { folders_list: [] } }, async (page) => {
  await button(page, "Folder access").or(page.getByRole("tab", { name: "Folder access" })).first().click();
  await button(page, "Allow…").click(); await page.waitForTimeout(300);
  const [asked] = await reqs(page, "folders_grant");
  expect(asked && /Select Folder/.test(asked.title) && !/Locations|click Open/.test(asked.title), JSON.stringify(asked));
}));
check("W-14", "F5, Ctrl R, Ctrl P and the browser's right-click menu do nothing; Copy and Paste stay", () => use("/?page=overview", {}, async (page) => {
  await page.evaluate(() => { window.__SAME__ = true; window.print = () => { window.__PRINTED__ = true; }; });
  const kept = (key, init = {}) => page.evaluate(([k, i]) => !document.body.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...i })), [key, init]);
  for (const [key, init] of [["F5"], ["r", { ctrlKey: true }], ["p", { ctrlKey: true }], ["F3"], ["F7"], ["ArrowLeft", { altKey: true }]]) expect(await kept(key, init), `${key} reaches the browser`);
  for (const key of ["c", "v", "x", "a"]) expect(!(await kept(key, { ctrlKey: true })), `Ctrl ${key} was taken away`);
  const menu = (selector) => page.evaluate((s) => document.querySelector(s).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })), selector);
  expect(!(await menu("h1")), "the browser menu opens"); await page.keyboard.press("F5"); await page.waitForTimeout(300);
  expect(await page.evaluate(() => window.__SAME__), "the app started again");
  await page.keyboard.press("Control+,"); await page.locator("input[type=text]:visible").first().waitFor(); expect(await menu("input[type=text]"), "no Paste menu in a text field");
}));
check("W-15", "Someone sends files: name, place and size are shown; accepting asks the backend", () => use("/?page=transfers", {}, async (page) => {
  await page.getByText("Incoming", { exact: true }).first().click();
  await send(page, "transfer://incoming", event("transfer_incoming")); await page.getByText("DESKTOP-OPS-02").first().waitFor(); await page.waitForTimeout(400);
  await clean(page, "incoming"); await shot(page, "W-15");
  await button(page, /^(Accept|Receive)/).click(); await page.waitForTimeout(400);
  expect((await calls(page)).some((c) => /accept/.test(c.cmd)), "nothing was accepted");
}));
const SIZES = [[900, 600, 1], [1152, 720, 1.25], [960, 600, 1.5], [1920, 1040, 1]];
for (const [w, h, scale] of SIZES) check(`W-16-${w}x${h}`, `All ${SCREENS.length} screens fit ${w}×${h} at ${scale * 100}%, nothing cut off or overlapping the edge`, async () => {
  const bad = [];
  for (const screen of SCREENS) await use(screen.url, { size: [w, h], scale, wait: 300 }, async (page) => {
    if (screen.setup) await screen.setup(page);
    await page.evaluate(IN_PAGE);
    const found = await page.evaluate(() => ({ ...window.__CRAWL__.scan(), out: [...document.querySelectorAll("button,input,select,h1,h2")].filter((el) => {
      const b = el.getBoundingClientRect(), s = getComputedStyle(el); if (!b.width || s.visibility === "hidden" || el.closest("[inert],[aria-hidden=true],.sr") || el.matches(".sr")) return false;
      for (let p = el.parentElement; p; p = p.parentElement) if (/auto|scroll/.test(getComputedStyle(p).overflowX)) return false;
      return b.right > innerWidth + 1 || b.left < -1; }).map((el) => (el.innerText || el.getAttribute("aria-label") || el.tagName).slice(0, 40)) }));
    for (const p of [...problemsOf(found), ...found.out.map((t) => `“${t}” is outside the window`)]) bad.push(`${screen.id}: ${p}`);
    await shot(page, `W-16-${w}-${screen.id}`);
  });
  expect(!bad.length, bad.join(" | "));
});
check("W-17", "Every screen survives a backend that answers nothing but errors, and says something went wrong", async () => {
  const bad = [];
  for (const screen of SCREENS) await use(screen.url, { failing: true, wait: 700, respond: `(cmd) => { if (!["app_ping", "platform_capabilities", "settings_get", "startup_status"].includes(cmd)) throw { code: "E_INTERNAL", message: "The drive is not ready.", retryable: true }; }` }, async (page) => {
    const text = await body(page);
    if (text.length < 60) bad.push(`${screen.id}: empty screen`);
    if (/undefined|NaN|\[object/.test(text)) bad.push(`${screen.id}: leaked value`);
    if (!/not ready|couldn|can.t|try again|no |not |choose|allow|add a folder|never/i.test(text.replace(/^.*?History/, ""))) bad.push(`${screen.id}: silent, says: ${text.slice(0, 200)}`);
    await shot(page, `W-17-${screen.id}`);
  });
  expect(!bad.length, bad.join(" | "));
});
check("W-18", "High contrast (Windows contrast themes): text and buttons stay visible on every screen", async () => {
  const bad = [];
  for (const screen of SCREENS) await use(screen.url, { wait: 100 }, async (page) => {
    await page.emulateMedia({ forcedColors: "active", reducedMotion: "reduce" }); if (screen.setup) await screen.setup(page); await page.waitForTimeout(200);
    const hidden = await page.evaluate(() => {
      const parse = (c) => (c.match(/[\d.]+/g) ?? []).map(Number), lum = ([r, g, b]) => [r, g, b].map((v) => (v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
      const ground = (el) => { for (; el; el = el.parentElement) { const c = parse(getComputedStyle(el).backgroundColor); if (c.length && (c[3] ?? 1) > 0.5) return c; } return [255, 255, 255]; };
      return [...document.querySelectorAll("button,h1,h2,b,small,p,span")].filter((el) => el.checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) && !el.closest("[aria-hidden=true],.sr,[disabled]") && [...el.childNodes].some((n) => n.nodeType === 3 && n.data.trim())).filter((el) => {
        const a = lum(parse(getComputedStyle(el).color)), b = lum(ground(el)); return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) < 3; }).map((el) => el.innerText.slice(0, 30));
    });
    if (hidden.length) bad.push(`${screen.id}: ${[...new Set(hidden)].slice(0, 5).join(", ")}`);
    // What is chosen must look different from its neighbours: backgrounds are gone in these themes.
    const same = await page.evaluate(() => {
      const look = (el) => [el, ...el.querySelectorAll(".xfer-radio,.st-radio")].map((e) => { const s = getComputedStyle(e); return [s.backgroundColor, s.borderBottomColor, s.color].join(); }).join("|");
      const on = (el) => el.checked || el.indeterminate || ["aria-pressed", "aria-selected", "aria-checked"].some((a) => el.getAttribute(a) === "true") || !["false", null].includes(el.getAttribute("aria-current"));
      const groups = new Map();
      for (const el of document.querySelectorAll("[aria-pressed],[aria-selected],[role=radio],[role=switch],.topnav-tab,.st-nav button,input[type=checkbox],input[type=radio]")) if (el.checkVisibility() && !el.disabled) { const k = el.className.replace(/\bon\b/, "").trim() + el.tagName + (el.closest("[class*=tabs],[class*=chips],nav")?.className ?? ""); groups.set(k, [...(groups.get(k) ?? []), el]); }
      return [...groups.values()].flatMap((els) => { const off = els.find((e) => !on(e)); return off ? els.filter((e) => on(e) && look(e) === look(off)).map((e) => (e.innerText || e.getAttribute("aria-label") || e.className).slice(0, 30)) : []; });
    });
    if (same.length) bad.push(`${screen.id}: can't tell it is chosen: ${same.slice(0, 4).join(", ")}`);
    await shot(page, `W-18-${screen.id}`);
  });
  expect(!bad.length, bad.join(" | "));
});
check("W-19", "Long, foreign and network paths fit and are shown as they are", async () => {
  const long = `C:\\Users\\alex\\${"Projekt-Übersicht 日本語 ".repeat(9)}\\file.txt`, net = "\\\\NAS-01\\shared\\Büro\\Akten";
  await use("/?page=settings", { size: [900, 600], overrides: { protected_paths_list: { items: [long, net].map((path) => ({ path, addedAt: "2026-12-20T10:00:00Z", exists: true, isFolder: true })) }, folders_list: [{ ...HOME, id: "net", displayName: "Akten", path: net }, { ...HOME, id: "long", displayName: "Projekt-Übersicht 日本語 ".repeat(9), path: long }] } }, async (page) => {
    await button(page, "Folder access").or(page.getByRole("tab", { name: "Folder access" })).first().click(); await page.waitForTimeout(400);
    await says(page, net); await clean(page, "long paths"); await shot(page, "W-19");
  });
});
check("W-20", "Slow answers: nothing breaks when leaving a screen before its answer arrives", () => use("/?page=overview", { wait: 0 }, async (page) => {
  await page.evaluate(() => { for (const c of window.__WIN__.F.app_ping.commands) if (!["app_ping", "settings_get"].includes(c)) window.__WIN__.delay[c] = 600; });
  for (let round = 0; round < 3; round++) for (const name of ["Organize", "Transfer", "History", "Apps", "Clean"]) { await page.locator(".topnav").getByRole("button", { name: new RegExp(`^${name}`) }).first().click(); await page.waitForTimeout(90 * round); }
  await page.waitForTimeout(1500); await clean(page, "after quick changes");
}));
check("W-21", "Windows Firewall in the way: Devices says so, where to allow it, and offers another try", () => use("/?page=devices", {
  failing: true, overrides: { devices_list: [] }, respond: `(cmd) => { if (cmd === "devices_discover_start") throw { code: "E_DISCOVERY_BLOCKED", retryable: true, message: "No other computers have shown up yet. Windows Firewall may be blocking FilePorter: in Windows Security, open Firewall & network protection, choose “Allow an app through firewall” and allow FilePorter on Private networks." }; }`,
}, async (page) => {
  await says(page, "Can’t search the network", "Allow an app through firewall", "add a computer by address"); await shot(page, "W-21");
  const before = (await reqs(page, "devices_discover_start")).length; await page.waitForTimeout(1500); await button(page, "Try Again").click(); await page.waitForTimeout(300);
  expect((await reqs(page, "devices_discover_start")).length > before, "Try Again did nothing");
}));
check("W-22", "Nothing could be moved: the items stay, the result says so and offers no Undo", () => use("/?page=review", {
  respond: `(cmd, req, W) => cmd === "junk_apply" ? { opId: "op_x", moved: 0, skipped: 0, failed: W.junk.itemCount, quarantinedBytes: 0, trashedBytes: 0, reviewedBytes: 0, toolsRun: 0, cancelled: false, skippedReasons: [], appProblems: [] } : undefined`,
}, async (page) => { await openCleanup(page, "System junk"); await go2(page); await says(page, "Couldn’t clean up", "Couldn’t be moved"); expect(!(await page.locator(".is-result").getByRole("button", { name: "Undo" }).count()), "Undo for nothing"); }));

check("W-23", "Organize: when the allowed folders can't be read it says so, and trying again works", () => use("/?page=scan", {
  failing: true, respond: `(cmd, req, W) => { if (cmd === "folders_list" && !W.back) throw { code: "E_INTERNAL", message: "The drive is not ready.", retryable: true }; }`,
}, async (page) => {
  await says(page, "Couldn’t check which folders are allowed"); await silent(page, "Checking access");
  await page.evaluate(() => { window.__WIN__.back = true; }); await button(page, /Entire computer/).click(); await page.waitForTimeout(400); await says(page, "All 2 folders you have allowed");
}));

check("W-24", "Rules: Stop works while the preview of a run is still being made, and nothing is changed", () => use("/?page=rules", {}, async (page) => {
  await page.evaluate(() => { window.__WIN__.delay.rules_preview = 2500; });
  await button(page, /^Run/).click(); await button(page, "Stop").click(); await page.waitForTimeout(3000);
  expect(!(await calls(page)).some((c) => /^operation_apply/.test(c.cmd)), "files were moved after Stop"); await clean(page, "after Stop");
}));

const appRow = (page, name) => page.getByRole("checkbox", { name: `Select ${name}` });
const screen = (page) => page.locator(".apps-screen");
/** Picks these apps on the Apps tab and opens the question. */
const ask = async (page, ...names) => { for (const n of names) await appRow(page, n).check(); await page.locator(".apps-remove").click(); await screen(page).waitFor(); await page.waitForTimeout(300); };
const answer = async (page, heading) => { await screen(page).getByRole("button", { name: /^Remove \d+ App/ }).click(); await screen(page).getByRole("heading", { name: heading }).waitFor(); };

check("W-25", "Apps: installed programs and Store apps are listed with size, version and icon", () => use("/?page=apps", {}, async (page) => {
  await page.locator(".apps-list").waitFor(); await says(page, "7-Zip", "Spotify", "Google Chrome", "Contoso Notes"); await silent(page, "isn’t available", "macOS", "Finder");
  await page.locator(".apps-list img.apps-icon.real").first().waitFor(); await clean(page, "list"); await shot(page, "W-25");
}));
check("W-26", "Apps: the question says the uninstaller runs, that Windows asks for permission, and promises no Undo", () => use("/?page=apps", {}, async (page) => {
  await ask(page, "7-Zip"); await says(page, "7-Zip’s own uninstaller removes it", "Windows will ask for permission to remove 7-Zip", "install it again"); await silent(page, "macOS", "Where the other files go", "Undo brings");
  await clean(page, "question, one app without files"); await shot(page, "W-26-permission");
  await screen(page).getByRole("button", { name: "Cancel" }).click(); await ask(page, "Spotify");
  await says(page, "Each app’s own uninstaller", "The other files go to the Recycle Bin.", "Where the other files go"); await silent(page, "macOS", "Undo"); await clean(page, "question, two apps"); await shot(page, "W-26");
}));
check("W-27", "Apps: removing uninstalls the app, its files go to the Recycle Bin, and there is no Undo", () => use("/?page=apps", {}, async (page) => {
  await ask(page, "Spotify"); await answer(page, "Removed 1 app"); await says(page, "moved to the Recycle Bin", "To get Spotify back, install it again"); await clean(page, "result"); await shot(page, "W-27");
  expect(!(await screen(page).getByRole("button", { name: /Undo|Put Files Back/ }).count()), "Undo after an uninstall"); await says(page, "Open the Recycle Bin to put it back");
  await screen(page).getByRole("button", { name: "Done" }).click(); await page.locator(".apps-list").waitFor(); expect(!(await appRow(page, "Spotify").count()), "an uninstalled app is listed again");
}));
check("W-28", "Apps: a program without other files is removed, and no Undo is promised", () => use("/?page=apps", {}, async (page) => {
  await ask(page, "Contoso Notes"); await answer(page, "Removed 1 app"); await says(page, "To get Contoso Notes back, install it again"); await silent(page, "0 KB moved", "0 B moved", "Open the Recycle Bin");
  expect(!(await screen(page).getByRole("button", { name: /Undo|Put Files Back/ }).count()), "Undo for an app that has to be installed again"); await clean(page, "result"); await shot(page, "W-28");
}));
check("W-29", "Apps: saying No to Windows' permission window leaves the app and its files, and says so", () => use("/?page=apps", { apps: { refused: { "hklm:7-Zip": "You didn't allow it, so the app was left where it is." } } }, async (page) => {
  await ask(page, "7-Zip"); await screen(page).getByRole("button", { name: /^Remove 1 App/ }).click(); await screen(page).getByRole("button", { name: "Try Again…" }).waitFor();
  await says(page, "You didn't allow it"); await silent(page, "Removed 1 app"); await clean(page, "refused"); await shot(page, "W-29");
}));
check("W-30", "Apps: an open program can't be chosen, and one opened meanwhile is left alone until it is closed", () => use("/?page=apps", { apps: { opened: ["hkcu:Spotify"] } }, async (page) => {
  await page.locator(".apps-list").waitFor(); expect(await appRow(page, "Google Chrome").isDisabled(), "an open app can be chosen");
  await ask(page, "Spotify"); await says(page, "Spotify is open and can’t be removed until you quit it"); expect(await screen(page).getByRole("button", { name: /^(Remove|Move) / }).first().isDisabled(), "it can be removed while open"); await clean(page, "open app"); await shot(page, "W-30");
  await page.evaluate(() => window.__QUIT_APPS()); await button(page, "Check Again").click(); await answer(page, "Removed 1 app");
}));
check("W-31", "Apps: the review folder takes the other files, and says where they are", () => use("/?page=apps", {}, async (page) => {
  await ask(page, "Spotify"); await screen(page).getByRole("radio", { name: /review folder/ }).check(); await page.waitForTimeout(400); expect((await reqs(page, "apps_preview")).at(-1).handling === "reviewFolder", "went somewhere else");
  await answer(page, "Removed 1 app"); await says(page, "moved to a review folder"); await says(page, "You can find it there."); expect(!(await screen(page).getByRole("button", { name: /Undo|Put Files Back/ }).count()), "Undo after an uninstall");
}));
check("W-32", "History: clean-ups and duplicates that went to the Recycle Bin can be undone", () => use("/?page=history", {}, async (page) => {
  await silent(page, "Restore them from there"); expect(await page.getByRole("button", { name: /^Undo/ }).count() > 0, "no Undo in History"); await clean(page, "history"); await shot(page, "W-32");
}));

const chosen = CHECKS.filter((c) => !ONLY || ONLY.some((o) => c.id === o || c.id.startsWith(`${o}-`)));
let at = 0, failed = 0;
await Promise.all(Array.from({ length: Number(process.env.E2E_AT_ONCE ?? 3) }, async () => {
  while (at < chosen.length) {
    const { id, title, fn } = chosen[at++];
    try { await fn(); console.log(`✔ ${id} ${title}`); }
    catch (e) { failed++; console.log(`✘ ${id} ${title}\n    ${String(e.message ?? e).replace(/\n/g, " / ").slice(0, 900)}`); }
  }
}));
console.log(`\n${chosen.length - failed} of ${chosen.length} passed`);
await browser.close(); own?.close();
process.exitCode = failed ? 1 : 0;
