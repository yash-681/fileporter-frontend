// Runs inside the real app (put there by the backend's e2e build) and works through it like a person would: real buttons,
// real backend. e2e/desktop/run.mjs starts it, looks at the disk whenever this says "DISK", and reads the report.
(() => {
  if (window.__FP_STEPS__) return;
  window.__FP_STEPS__ = true;
  // Start like a new user: nothing remembered from an earlier run. The restart in the middle of setup must remember.
  if (!sessionStorage.getItem("fp-e2e") && !(window.__FP_E2E__?.role === "setup" && localStorage.getItem("fp-e2e-began"))) { localStorage.clear(); localStorage.setItem("fp-e2e-began", "1"); if (window.__FP_E2E__?.role !== "setup") localStorage.setItem("fileporter.setup.v1", "done"); sessionStorage.setItem("fp-e2e", "1"); location.reload(); return; }
  const CFG = window.__FP_E2E__ || {};
  const emit = (event, payload) => window.__TAURI_INTERNALS__.invoke("plugin:event|emit", { event, payload });
  const log = (text) => emit("e2e://log", text).catch(() => {});
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const norm = (s) => (s || "").replace(/\s+/g, " ").trim();

  const errors = [];
  const text = (x) => x instanceof Error ? x.message : typeof x === "object" ? JSON.stringify(x) : String(x);
  const consoleError = console.error.bind(console);
  console.error = (...parts) => { errors.push(parts.map(text).join(" ").slice(0, 400)); consoleError(...parts); };
  addEventListener("error", (e) => errors.push(`uncaught: ${e.message} ${e.filename?.split("/").pop() ?? ""}:${e.lineno ?? ""}`));
  addEventListener("unhandledrejection", (e) => errors.push(`unhandled: ${text(e.reason)}`));
  addEventListener("securitypolicyviolation", (e) => errors.push(`blocked by the app's rules: ${e.violatedDirective} ${e.blockedURI}`));

  // ---- Stopwatch: every backend call, and what a person waits for between a press and the answer ----
  const calls = {}, waits = [];
  const realFetch = window.fetch;
  window.fetch = function (input, ...rest) {
    const url = String(input?.url ?? input), command = /^(?:ipc:\/\/localhost|http:\/\/ipc\.localhost)\/([^?]+)/.exec(url)?.[1];
    const answer = realFetch.call(this, input, ...rest);
    if (!command || command.startsWith("plugin")) return answer;
    const began = performance.now(), done = () => (calls[decodeURIComponent(command)] ??= []).push(Math.round(performance.now() - began));
    answer.then(done, done);
    return answer;
  };
  async function timed(what, fn) { const began = performance.now(); const value = await fn(); const ms = Math.round(performance.now() - began); waits.push({ what, ms }); log(`  ${(ms / 1000).toFixed(1)} s  ${what}`); return value; }

  // ---- Finding and pressing things ----
  const vis = (el) => !!el && el.isConnected && el.getClientRects().length > 0 && !el.closest("[hidden],[inert]") && getComputedStyle(el).visibility !== "hidden";
  const all = (sel, root = document) => [...root.querySelectorAll(sel)].filter(vis);
  const label = (el) => norm(el.getAttribute("aria-label") || el.textContent || el.title);
  const fits = (match, s) => typeof match === "string" ? s === match : match.test(s);
  const PRESS = "button,summary,[role=radio],[role=tab],[role=menuitemradio]";
  const find = (match, root = document) => all(PRESS, root).find((b) => fits(match, label(b)));
  const dialog = () => all("dialog[open],[role=dialog]").pop();
  const heads = () => all("h1,h2").map((h) => norm(h.textContent));
  const bodyText = () => norm(document.body.innerText);
  async function until(fn, what, ms = 15000) {
    const end = Date.now() + ms;
    for (;;) {
      const value = await fn();
      if (value) return value;
      if (Date.now() > end) { const at = dialog() ?? document.querySelector("main"); throw new Error(`waited for ${what}; on screen: ${norm(at?.innerText).slice(0, 900)}`); }
      await sleep(80);
    }
  }
  const covered = [];
  /** What a person's click would really hit in the middle of a control. */
  function checkOnTop(el) {
    const box = el.getBoundingClientRect(), x = box.x + box.width / 2, y = box.y + box.height / 2;
    if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) { covered.push(`“${label(el)}” is outside the window`); return; }
    const hit = document.elementFromPoint(x, y);
    if (hit && !el.contains(hit) && !hit.contains(el) && !(hit.closest("label") && hit.closest("label").contains(el))) covered.push(`“${label(el)}” is under ${hit.tagName.toLowerCase()}.${String(hit.className?.baseVal ?? hit.className).split(" ").join(".")}`);
  }
  async function click(match, { root, ms } = {}) {
    const el = await until(() => {
      const where = typeof root === "function" ? root() : root ?? document;
      const found = where && find(match, where);
      return found && !found.disabled && found.getAttribute("aria-disabled") !== "true" ? found : null;
    }, `the button ${match}`, ms);
    el.scrollIntoView({ block: "nearest" });
    await sleep(60);
    checkOnTop(el);
    const pressed = label(el); // before the click: many buttons change their text right after it
    el.click();
    await sleep(180);
    return pressed;
  }
  async function tick(name, on = true, root = document) {
    const box = await until(() => all("input[type=checkbox],input[type=radio]", root).find((el) => fits(name, norm(el.getAttribute("aria-label") || el.closest("label")?.textContent))), `the tick box ${name}`);
    if (box.checked !== on) { if (box.disabled) throw new Error(`the tick box ${name} is switched off`); box.scrollIntoView({ block: "nearest" }); box.click(); await sleep(120); }
    return box;
  }
  async function fill(sel, value) {
    const el = await until(() => all(sel)[0], sel);
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value").set.call(el, value);
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
    await sleep(200);
    return el;
  }
  const title = (match, ms) => until(() => heads().find((h) => fits(match, h)), `the title ${match}`, ms);
  const tab = async (name) => { await click(new RegExp(`^${name}(?![a-z])`), { root: document.querySelector(".topnav-tabs") }); await sleep(350); }; // "Transfer2" with its badge
  const disk = async (name) => { await sleep(350); await log(`DISK ${name}`); await sleep(CFG.diskWait ?? 500); };
  const expect = (ok, why) => { if (!ok) throw new Error(why); };
  const key = (k, cmd) => document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, metaKey: !!cmd }));

  const steps = [];
  const banners = () => all(".banner.err,.op-banner.err,.scn-note.err,.review-note.err,.st-error,.nd-form-error,.apps-foot-line.err").map((b) => norm(b.textContent)).filter(Boolean);
  async function step(name, fn) {
    if (CFG.only && !CFG.only.some((part) => name.toLowerCase().includes(part.toLowerCase()))) return;
    const began = performance.now(), before = errors.length, was = covered.length;
    let status = "ok", detail = "";
    try { detail = (await fn()) ?? ""; } catch (e) { status = "fail"; detail = e.message; }
    if (status === "ok" && banners().length) { status = "fail"; detail = `an error is showing: ${banners().join(" | ")}`; }
    const extra = [...covered.slice(was), ...errors.slice(before).map((e) => `page error: ${e}`)];
    if (status === "ok" && covered.length > was) status = "covered";
    steps.push({ name, status, detail, extra, ms: Math.round(performance.now() - began) });
    await log(`${{ ok: "✔", covered: "!", fail: "✘" }[status]} ${name}${detail ? `: ${detail}` : ""}${extra.length ? ` [${extra.join("; ")}]` : ""}`);
    if (status !== "fail") return;
    // Leave the screen it got stuck on, so the next step starts clean.
    for (let i = 0; i < 4 && dialog(); i++) { const close = find(/^(Done|Cancel|Keep It|Close settings|Decline|Go Back)$/, dialog()); if (close && !close.disabled) close.click(); else key("Escape"); await sleep(500); }
    const leave = document.querySelector("main") && find(/^(Cancel|Done|Back)$/, document.querySelector("main"));
    if (leave && !leave.disabled) { leave.click(); await sleep(500); }
    await disk("start"); // the step may have stopped before its undo: compare with how it is now from here on
  }

  // ---- This computer: every part of the app ----
  /** Ticks only one category of "Ready to clean". */
  async function onlyCategory(name) {
    await tab("Clean");
    if (!heads().includes("Ready to clean")) { await click("Review results", { ms: 30000 }); await title("Ready to clean"); }
    await until(() => find(/^Select all in|./, document) && all("input[type=checkbox]").some((el) => el.getAttribute("aria-label") === `Select all in ${name}`), `the category ${name}`, 20000);
    find("Clear selection")?.click();
    await sleep(200);
    await tick(`Select all in ${name}`);
  }
  /** Cleans what is ticked, looks at the disk, undoes it, and looks again. */
  async function cleanAndUndo(name, main, before) {
    await click(/^Clean up/);
    await title(/^Clean up \d+ items?\?$/);
    if (before) await before();
    const button = await click(main, { root: dialog, ms: 30000 });
    await title("Are you sure?");
    const said = await timed(`Clean: ${name}`, async () => { await click("Yes, Clean Up", { root: dialog }); return title(/^(Cleaned up|Partly done|Stopped|Couldn’t clean up|Nothing was cleaned)$/, 90000); });
    const lead = norm(document.querySelector("#review-dialog-lead")?.textContent);
    await disk(name);
    expect(said === "Cleaned up", `it ended with “${said}”: ${norm(dialog()?.textContent).slice(0, 300)}`);
    await click("Undo", { root: dialog });
    await title("Undo this clean-up?");
    const undone = await timed(`Clean: undo ${name}`, async () => { await click("Yes, Undo", { root: dialog }); return title(/^(Undone|Partly undone|Couldn’t undo)$/, 90000); });
    await disk(`${name}-undone`);
    expect(undone === "Undone", `undo ended with “${undone}”: ${norm(dialog()?.textContent).slice(0, 300)}`);
    await click("Done", { root: dialog });
    // What the button promised is what happened: a folder on two lists once made it one too many.
    const number = (text) => /\d[\d,]*(?= items?\b)/i.exec(text)?.[0];
    expect(number(button) && number(button) === number(lead), `the button said “${button}”, the result “${lead}”`);
    return `“${button}”, ${lead}`;
  }
  /** Leaves the plan screens of Organize, back to the file list. */
  async function undoFromResult(name, button = "Undo") {
    await click(button, { ms: 20000 });
    await title("Undo this?", 20000);
    await until(() => !/Loading the files/.test(norm(dialog()?.textContent)), "the list of files that go back");
    await timed(`Organize: undo ${name}`, async () => { await click("Undo", { root: dialog }); await until(() => /Undone\. [\d,]+ files? put back/.test(bodyText()), "“Undone”", 90000); });
    await disk(`${name}-undone`);
  }
  const chip = (name) => click(new RegExp(`^${name}`), { root: () => all(".scn-chips")[0] });
  async function files() {
    await tab("Organize");
    if (heads().includes("What do you want to organize?")) { await click(/^A folder/); await title("Choose a folder"); await sleep(400); await click(find(/^Downloads/) ? /^Downloads/ : "Another Folder…"); }
    if (find("Scan Downloads")) await click("Scan Downloads");
    await click("Files", { root: () => all(".org-tabs")[0], ms: 30000 });
    await until(() => all(".scn-chips").length, "the file list", 30000);
  }
  /** Scans Downloads again, so no list shows files from before the last undo. */
  async function rescan() {
    await files();
    await chip("All files");
    await timed("Organize: rescan the folder", async () => { await click("Rescan"); await sleep(500); await until(() => !/Scanning, /.test(bodyText()) && find("Rescan"), "the new scan", 90000); });
  }
  /** Opens one part of the Duplicates tab once its check is done. */
  async function duplicates(section) {
    await rescan();
    await click("Duplicates", { root: () => all(".org-tabs")[0] });
    await click(/^Files/, { root: () => all(".scn-chips")[0], ms: 20000 }); // it opens where it was left
    await until(() => find(/^Review \d+ Cop(y|ies)…$/), "the copies", 40000);
    if (section) await click(section, { root: () => all(".scn-chips")[0] });
  }
  /** Approves the plan on screen, looks at the disk, undoes it from the result, and looks again. */
  async function approve(name, asks, button, says) {
    await title(asks, 30000);
    let pressed;
    const done = await timed(`Organize: ${name}`, async () => { pressed = await click(button); return title(new RegExp(`${says.source}|^Nothing was|left$`), 90000); });
    await disk(name);
    expect(says.test(done) && !/left/.test(done), `it ended with “${done}”`);
    await undoFromResult(name);
    return `“${pressed}”, ${done}`;
  }

  /** Names this computer in Settings, the way the other one will see it. */
  async function nameIt() {
    await click("Settings");
    await click("General", { root: () => all(".st-nav")[0] });
    await fill("#device-name", CFG.name);
    await click("Save Changes");
    await until(() => !find("Save Changes") && !find("Saving…"), "the name to be saved");
    await click("Close settings");
  }

  async function runMain() {
    await until(() => all("h1").length, "the app", 40000);
    await sleep(1500);
    await disk("start");
    await step("First screen", async () => title("Find space you can free up", 30000));
    await step("Name this computer", async () => {
      await nameIt();
      await click("Settings");
      const saved = (await until(() => document.querySelector("#device-name"), "the name field")).value;
      await click("Close settings");
      expect(saved === CFG.name, `the field shows “${saved}” after saving`);
      return saved;
    });
    await step("Choose a folder and scan it", async () => {
      await click("Choose Folders…");
      await title("What to scan");
      await click("Add a Folder…");
      await tick("Scan Downloads");
      await timed("Clean: first scan", async () => { await click("Scan"); await until(() => find("Review results"), "the results", 90000); });
      return norm(document.querySelector(".clean-landing").textContent).slice(0, 120);
    });
    await step("Review and open a category", async () => {
      await click("Review results");
      await title("Ready to clean");
      const names = all("section.review-cat .review-cat-main").map(label);
      await click(/Duplicate files/, { root: () => all(".review-cats")[0] });
      await title("Duplicate files");
      await click("Back to Ready to clean");
      return names.join(" / ").slice(0, 300);
    });
    await step("Clean copies to the Trash and undo", async () => { await onlyCategory("Duplicate files"); return cleanAndUndo("clean", /^Move \d+ Items? to Trash$/); });
    await step("Zip copies and undo", async () => { await onlyCategory("Duplicate files"); return cleanAndUndo("zip", /^Zip \d+ Items?$/, async () => { await tick(/^Zip into an archive/); await fill(".review-field input", "Test zip"); await sleep(700); }); });
    await step("Move copies to a review folder and undo", async () => { await onlyCategory("Duplicate files"); return cleanAndUndo("review-folder", /^Move \d+ Items? to Review Folder$/, () => tick(/^Move to a review folder/)); });
    await step("Clean caches and logs and undo", async () => { await onlyCategory("System junk"); return cleanAndUndo("junk", /^Move \d+ Items? to Trash$/); });
    await step("Clean leftovers and undo", async () => { await onlyCategory("Leftovers from removed apps"); return cleanAndUndo("leftovers", /^Move \d+ Items? to Trash$/); });
    // A removed app leaves caches too, so one folder can be in both parts.
    await step("Clean junk and leftovers together and undo", async () => { await onlyCategory("System junk"); await tick("Select all in Leftovers from removed apps"); return cleanAndUndo("junk-leftovers", /^Move \d+ Items? to Trash$/); });

    await step("Organize into folders and undo", async () => {
      await files();
      await chip("To organize");
      const button = await click(/^Organize [\d,]+ Files?…$/, { ms: 20000 });
      const count = /[\d,]+/.exec(button)[0];
      const asked = await title(/^Move [\d,]+ files? into folders\?$/, 20000);
      expect(asked.includes(` ${count} `), `the button said ${count}, the preview says “${asked}”`);
      const facts = all(".org-facts .org-fact").map((p) => norm(p.textContent)).join(" ");
      await click(/^Move [\d,]+ Files?$/);
      const done = await title(/files? moved|Nothing was moved/, 60000);
      await disk("organize");
      expect(done.startsWith(`${count} `) && !/left/.test(done), `it ended with “${done}”`);
      await undoFromResult("organize");
      return `${done}. ${facts}`;
    });
    await step("Move one song to the Audio folder, the default, and undo", async () => {
      await files();
      await chip("All files");
      await tick("Select song.mp3");
      await click("Move to Audio…");
      await title("Move 1 file to Audio?", 20000);
      await click("Move 1 File");
      const done = await title(/^1 file moved|^Nothing was/, 30000);
      await disk("song-to-audio");
      await undoFromResult("song-to-audio");
      return done;
    });
    await step("Select all, then deselect all", async () => {
      await files();
      await chip("All files");
      await tick(/^Select all [\d,]+ files$/);
      const says = norm((await until(() => all("[aria-label='Selected files'] b")[0], "the number of files", 20000)).textContent);
      await click("Deselect All");
      expect(!all("[aria-label='Selected files']").length && !all(".scn-row input:checked").length, "something is still ticked");
      return says;
    });
    await step("Trash one file from the file list and undo", async () => {
      await files();
      await chip("All files");
      await tick("Select song.mp3");
      await fill("#scn-action", "trash");
      await click("Move to Trash…");
      await title("Move 1 file to Trash?", 20000);
      await click("Move 1 File to Trash");
      const done = await title(/^1 file moved to|^Nothing was/, 30000);
      await disk("trash-one");
      expect(done === "1 file moved to Trash", `it ended with “${done}”`);
      await undoFromResult("trash-one");
      return done;
    });
    await step("Organize with Replace asks first, and undo", async () => {
      await tab("Clean");
      await click("Settings");
      await click("General", { root: () => all(".st-nav")[0] });
      await click(/^If a file name already exists/);
      await click("Replace, ask first");
      await click("Save Changes");
      await until(() => !find("Save Changes") && !find("Saving…"), "the setting to be saved");
      await click("Close settings");
      await files();
      await chip("To organize");
      await click(/^Organize [\d,]+ Files?…$/, { ms: 20000 });
      await title(/^Move [\d,]+ files? into folders\?$/, 20000);
      expect(find(/^Move [\d,]+ Files?$/).disabled, "Move can be pressed before the tick");
      await tick(/^Replace 1 existing file/);
      await click(/^Move [\d,]+ Files?$/);
      const done = await title(/files? moved|Nothing was moved/, 60000);
      await disk("replace");
      await undoFromResult("replace");
      return done;
    });
    await step("Duplicates: remove the extra copies and undo", async () => {
      await duplicates();
      await click(/^Review \d+ Cop(y|ies)…$/);
      return approve("dup-files", /^Move \d+ cop(y|ies) to Trash\?$/, /^Move \d+ Cop(y|ies) to Trash$/, /^\d+ cop(y|ies) moved to Trash$/);
    });
    await step("Duplicates: remove an identical folder and undo", async () => {
      await duplicates(/^Folders/);
      await click("Review 1 Folder…", { ms: 20000 });
      return approve("dup-folder", "Move 1 folder to Trash?", "Move 1 Folder to Trash", /^1 folder moved to Trash$/);
    });
    await step("Duplicates: keep every copy asks first, can be seen and taken back", async () => {
      await duplicates();
      const groups = () => all(".dup-page .scn-row").length, before = groups();
      const name = norm(all(".dup-page .scn-row .org-row-text b")[0].textContent);
      if (!find("Keep Every Copy…")) all(".dup-page .scn-row .scn-line")[0].click();
      await click("Keep Every Copy…");
      expect(!calls.duplicates_keep && groups() === before, "it was kept without asking");
      await click("Keep Them All");
      await until(() => groups() === before - 1, "the group to leave the list");
      await click("Check Again");
      await until(() => find("Show It"), "the line about the kept file", 30000);
      expect(groups() === before - 1, "Check Again brought the kept file back");
      await click("Show It");
      await until(() => groups() === 1 && norm(all(".dup-page .scn-row .org-row-text b")[0].textContent) === name, "the kept file");
      if (!find("Suggest It Again")) all(".dup-page .scn-row .scn-line")[0].click();
      await click("Suggest It Again");
      await until(() => !groups(), "the list of kept files to empty");
      await click("Back to Duplicates");
      await until(() => groups() === before, "the file to be suggested again");
      return `${name}: ${before} groups, ${before - 1} while kept, ${before} again`;
    });
    await step("Make a rule, run it and undo", async () => {
      await rescan();
      await click("Rules", { root: () => all(".org-tabs")[0] });
      await click(/^(New Rule|Create Your First Rule)$/, { ms: 15000 });
      await fill("input[aria-label='Rule name']", "Receipts");
      await click("Next");
      await fill("input[aria-label='Value']", "Receipt");
      await click("Next");
      await fill("input[aria-label='Folder to move files into']", "Finance / Receipts");
      await click("Next");
      await click("Save Rule");
      await click("Run Receipts", { ms: 15000 });
      const asked = await title(/^Move \d+ files?\?$/, 60000);
      await click(/^Move \d+ Files?$/);
      const said = await title(/^(Rule finished|Ran, some files left|Stopped)$/, 60000);
      await disk("rule");
      expect(said === "Rule finished", `it ended with “${said}”: ${bodyText().slice(0, 300)}`);
      await undoFromResult("rule", "Undo in Downloads");
      return `${asked} ${said}`;
    });
    await step("Rules and Storage tabs", async () => {
      await files();
      await click("Rules", { root: () => all(".org-tabs")[0] });
      await sleep(700);
      const rules = bodyText().slice(0, 160);
      await click("Storage", { root: () => all(".org-tabs")[0] });
      await until(() => /available|free/i.test(bodyText()), "disk space", 20000);
      await sleep(1200);
      return `${rules} | ${norm(document.querySelector("main").innerText).slice(0, 260)}`;
    });

    await step("Remove a test app and undo", async () => {
      await timed("Apps: open the list of installed apps", async () => { await tab("Apps"); await until(() => all(".apps-search input").length && all("input[type=checkbox]").length > 1, "the list of apps", 120000); });
      await fill(".apps-search input", "FP Test App");
      await tick("Select FP Test App");
      await click("Remove 1 App…");
      await title("Remove 1 app?");
      const names = all(".apps-lines li b").map((b) => norm(b.textContent));
      expect(names.length === 1 && names[0] === "FP Test App", `would remove ${names.join(", ")}`);
      let button;
      const said = await timed("Apps: remove an app", async () => { button = await click(/^Move 1 to Trash/, { ms: 20000 }); return title(/^(Removed|Nothing was|Removal|Couldn’t|No app)/, 60000); });
      await disk("app");
      expect(said === "Removed 1 app", `it ended with “${said}”: ${norm(document.querySelector("main").innerText).slice(0, 300)}`);
      const undone = await timed("Apps: undo", async () => { await click("Undo"); return title(/^(Undone|Partly undone|Nothing could)/, 60000); });
      await disk("app-undone");
      expect(undone === "Undone", `undo ended with “${undone}”`);
      await click("Done");
      await fill(".apps-search input", "");
      return button;
    });

    // An app installed by the App Store or an installer belongs to the system: macOS refuses to move it. Same refusal here.
    await step("Remove a locked app: says so quickly", async () => {
      await tab("Apps");
      await fill(".apps-search input", "FP Locked");
      await until(() => all("input[type=checkbox]").some((el) => /FP Locked App/.test(el.getAttribute("aria-label") ?? "")), "the locked app", 120000);
      await tick("Select FP Locked App");
      await click("Remove 1 App…");
      await title("Remove 1 app?");
      const said = await timed("Apps: an app macOS won’t let go", async () => { await click(/^Move 1 to Trash/, { ms: 20000 }); return title(/^(Removed|Nothing was|Removal|Couldn’t|No app)|wasn’t removed$/, 120000); });
      const screen = norm(document.querySelector("main").innerText).slice(0, 500);
      expect(!/^Removed 1 app/.test(said), `it says “${said}” though the app is still there`);
      if (find("Done")) await click("Done");
      return `${said} — ${screen}`;
    });

    await step("Protect a folder; a refused path stays in the field", async () => {
      await click("Settings");
      await click("Folder access", { root: () => all(".st-nav")[0] });
      await fill("#protect-path", CFG.privateDir);
      await click("Protect");
      await until(() => find(`Stop protecting ${CFG.privateDir}`), "the folder in the list");
      expect(document.querySelector("#protect-path").value === "", "the accepted path is still in the field");
      await fill("#protect-path", "relative/path");
      await click("Protect");
      const why = await until(() => norm(all(".st-error")[0]?.textContent), "the reason");
      expect(document.querySelector("#protect-path").value === "relative/path", "the refused path was cleared");
      await fill("#protect-path", "");
      await click(`Stop protecting ${CFG.privateDir}`);
      await until(() => /Nothing is protected yet/.test(bodyText()), "an empty list");
      return why;
    });
    await step("Every part of Settings", async () => {
      if (!all(".st-nav").length) await click("Settings");
      const seen = [];
      for (const name of ["General", "Folder access", "Appearance", "Scanning", "Transfers", "About"]) {
        await click(name, { root: () => all(".st-nav")[0] });
        await sleep(500);
        seen.push(`${name} ${all(".st-row").length}`);
      }
      await click("Close settings");
      return `rows: ${seen.join(", ")}`;
    });
    await step("Every setting waits for Save, and is still there after it", async () => {
      const open = async (part) => { if (!all(".st-nav").length) await click("Settings"); await click(part, { root: () => all(".st-nav")[0] }); await sleep(250); };
      const get = () => window.__TAURI_INTERNALS__.invoke("settings_get");
      const save = async () => { await click("Save Changes"); await until(() => !find("Save Changes") && !find("Saving…"), "the settings to be saved"); };
      const first = await get(), changed = [];
      const toggle = async (name) => { const el = await until(() => all("[role=switch]").find((b) => label(b) === name || b.id === name), name); const was = el.getAttribute("aria-checked"); el.click(); await sleep(150); expect(el.getAttribute("aria-checked") !== was, `${name} doesn't switch`); changed.push(name); };
      const pick = async (id, choice) => { document.getElementById(id).click(); await click(choice); changed.push(id); };
      await open("Appearance"); await click(/^Midnight Blue/); await pick("path-mode", "Full path"); await pick("view-size", "Large");
      expect(document.documentElement.dataset.theme === "midnight" && localStorage.getItem("fileporter.theme") !== "midnight", "the theme doesn't show, or was saved without Save");
      expect(document.documentElement.dataset.view !== "large", "the view size was saved without Save");
      await open("Scanning"); await toggle("watch-folders"); await pick("duplicate-action", "Moving to a review folder"); await fill("#dup-exclude-patterns", "*.keepme");
      await open("Transfers"); await toggle("discoverable"); if (document.getElementById("keep-awake")) await toggle("keep-awake"); await fill("#upload-limit", "5");
      await open("Folder access"); await toggle("junk-nudge");
      expect(JSON.stringify(await get()) === JSON.stringify(first) && !(await window.__TAURI_INTERNALS__.invoke("junk_index_status")).nudgeEnabled, "something was saved before Save");
      await save();
      const now = await get(), wrong = [];
      if (now.pathDisplayMode !== "full") wrong.push("path"); if (now.watchFolders === first.watchFolders) wrong.push("watch"); if (now.defaultDuplicateAction !== "moveToReview") wrong.push("duplicates");
      if (now.duplicateExclusions?.patterns?.join() !== "*.keepme") wrong.push("names"); if (now.discoverable === first.discoverable) wrong.push("visible"); if (!now.bandwidthLimitKbps) wrong.push("speed");
      if (!(await window.__TAURI_INTERNALS__.invoke("junk_index_status")).nudgeEnabled) wrong.push("reminder");
      if (localStorage.getItem("fileporter.theme") !== "midnight" || document.documentElement.dataset.view !== "large") wrong.push("theme or view size");
      expect(!wrong.length, `not saved: ${wrong.join()}`);
      await click("Close settings");
      await files(); await chip("All files");
      await until(() => all(".scn-row .file-preview").length && /\/Downloads/.test(norm(all(".scn-row")[0].textContent)), "large rows with full locations");
      await emit("e2e://shot", "midnight-large");
      await duplicates();
      expect(document.getElementById("dup-action").value === "moveToReview", "Duplicates doesn't use the chosen way");
      // Back to how it was, for the steps after this one.
      await open("Appearance"); await click(/^Graphite Dark/); await pick("path-mode", "Friendly labels"); await pick("view-size", "Medium");
      await open("Scanning"); await toggle("watch-folders"); await pick("duplicate-action", /^Moving to the/); await fill("#dup-exclude-patterns", "");
      await open("Transfers"); await toggle("discoverable"); if (document.getElementById("keep-awake")) await toggle("keep-awake"); await fill("#upload-limit", "");
      await open("Folder access"); await toggle("junk-nudge"); await save(); await click("Close settings");
      return `${changed.length / 2} settings`;
    });
    await step("History", async () => {
      await tab("History");
      await until(() => all(".history-row").length, "entries", 20000);
      const rows = all(".history-row b").map((b) => norm(b.textContent));
      await click(new RegExp(`^${rows[0].slice(0, 12).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`), { root: () => all(".history-row")[0] });
      await until(() => all(".history-detail").length, "the files of the entry");
      for (const name of ["Clean", "Organize", "Transfers", "Scans", "All"]) { await click(name, { root: () => all(".history-chips")[0] }); await sleep(300); }
      const junk = all("section[aria-label='Junk clean-ups'] li").length;
      return `${rows.length} entries, ${junk} junk clean-ups. First: ${rows.slice(0, 3).join(" / ")}`;
    });

    if (CFG.peer) await step("Pair with the other computer", async () => {
      await tab("Transfer");
      await click(/^(Nearby )?[Dd]evices/, { root: () => all(".xfer-tabs")[0] });
      const row = () => all("li.nd-card").find((li) => li.textContent.includes(CFG.peer.name));
      if (!row()) {
        await fill(".nd-field-host input", "127.0.0.1");
        await fill(".nd-field-port input", String(CFG.peer.port));
        await click("Add this computer");
      }
      await until(row, "the other computer", 30000);
      await click(new RegExp(`^Pair with ${CFG.peer.name}`), { ms: 30000 });
      await click("Codes Match", { root: dialog, ms: 30000 });
      await until(() => row() && find("Send Files", row()), "the pairing", 40000);
    });
    if (CFG.peer) await step("Send files to the other computer", async () => {
      await click("Send Files", { root: () => all("li.nd-card").find((li) => li.textContent.includes(CFG.peer.name)) });
      await click(/^Choose files/);
      await click("Choose a Computer", { ms: 20000 });
      await click(new RegExp(`^${CFG.peer.name}`));
      const said = await timed("Transfer: send and accept", async () => { await click(`Send to ${CFG.peer.name}`); return title(/^(Sent|Didn’t send|Declined|Cancelled)$/, 90000); });
      expect(said === "Sent", `it ended with “${said}”: ${norm(document.querySelector("main").innerText).slice(0, 300)}`);
      await click("Done");
      return said;
    });

    // How steady the interface is while moving between tabs, and at rest.
    await step("Smoothness", async () => {
      const measure = async (ms, act) => {
        const gaps = []; let last = performance.now(), on = true;
        const beat = (now) => { gaps.push(now - last); last = now; if (on) requestAnimationFrame(beat); };
        requestAnimationFrame(beat);
        if (act) await act();
        await sleep(ms);
        on = false;
        gaps.shift();
        return { fps: Math.round(1000 / (gaps.reduce((a, b) => a + b, 0) / gaps.length)), worst: Math.round(Math.max(...gaps)) };
      };
      const found = [];
      for (const name of ["Apps", "Organize", "Transfer", "History", "Clean"]) {
        const { fps, worst } = await measure(1500, () => tab(name));
        found.push(`${name} ${fps} fps, longest pause ${worst} ms`);
      }
      return found.join("; ");
    });
    await emit("e2e://report", { steps, errors, covered, calls, waits, agent: navigator.userAgent });
  }

  // ---- A new installation: Full Disk Access is turned on, the app restarts, sharing is held up like by the Keychain
  // question, then the scan of everything. This runs once in each of the two starts; only the second one reports. ----
  async function runSetup() {
    const row = (name) => all(".setup li").find((li) => norm(li.textContent).includes(name));
    const waits = (name) => until(() => /Waiting for you/.test(row(name)?.textContent ?? ""), `“${name}” to wait for me`, 12000);
    const status = () => window.__TAURI_INTERNALS__.invoke("startup_status");
    if ((await status()).fullDiskAccess === "restricted") {
      await title("What should we call you?", 10000);
      await emit("e2e://shot", "setup-name");
      await fill("#setup-name", "Alex");
      await click("Continue");
      await title(/^Hi Alex, ?welcome to FilePorter$/, 5000);
      await sleep(1800);
      await emit("e2e://shot", "setup-hello");
      expect(!calls.computer_access_status && !calls.files_scan, "something was asked for behind the hello");
      await click("Get Started");
      await title("Setting things up for you", 10000);
      await waits("Getting access to your files");
      await until(() => find("Open System Settings"), "the button");
      await emit("e2e://shot", "setup-access");
      await sleep(2500);
      expect((await status()).sharing === "starting" && !/keychain/i.test(bodyText()), "the Keychain was asked about before the restart");
      await log("DISK access-granted");
      await until(() => find("Restart FilePorter"), "the restart button", 8000);
      await emit("e2e://shot", "setup-restart");
      await sleep(800);
      expect(!calls.files_scan, "a scan was started that the restart cuts off");
      await log("restarting");
      find("Restart FilePorter").click();
      return;
    }
    await step("After the restart, setup is there again and asks only about the Keychain", async () => {
      await title("Setting things up for you", 10000);
      await waits("Getting file sharing ready");
      expect(/keychain/i.test(bodyText()), "it doesn't say why");
      expect(!find("Open System Settings"), "Full Disk Access was asked for twice");
      return `${Math.round(performance.now())} ms after the page opened`;
    });
    await emit("e2e://shot", "setup-keychain");
    await step("It goes on by itself, but the first scan waits for its button; the total never changes once shown", async () => {
      await title("Find space you can free up", 15000);
      const named = (await window.__TAURI_INTERNALS__.invoke("settings_get")).deviceName;
      expect(named === "Alex", `this computer is called “${named}”`);
      await sleep(1500);
      expect(!calls.files_scan, "a scan started by itself");
      await emit("e2e://shot", "setup-first-scan");
      const totals = [], watch = setInterval(() => { const t = norm(document.querySelector(".fp-total")?.textContent); if (t && totals.at(-1) !== t) totals.push(t); }, 30);
      await click("Start Your First Scan");
      await until(() => find("Review results"), "the results", 90000);
      await sleep(6000);
      clearInterval(watch);
      expect(totals.length === 1, `the total went ${totals.join(" → ")}`);
      await sleep(1200);
      const known = Object.values(JSON.parse(localStorage.getItem("fileporter.knownScans.v1") ?? "{}"));
      expect(known.length === 1 && known[0].filesScanned >= CFG.files, `scanned ${JSON.stringify(known.map((k) => [k.folderName, k.filesScanned]))}, the home has ${CFG.files} visible files`);
      return `${known[0].filesScanned} files, ${norm(document.querySelector(".clean-landing").textContent).slice(0, 160)}`;
    });
    await emit("e2e://shot", "setup-results");
    await sleep(1500);
    await emit("e2e://report", { steps, errors, covered, calls, waits: [], agent: navigator.userAgent });
  }

  // ---- An update: the real check and the real download of the newest release; test builds stop before installing it ----
  async function runUpdate() {
    let seen = [], opened = performance.now();
    await step("The newest release is found", async () => { await until(() => /is available/.test(bodyText()), "the offer", 60000); return `${((performance.now() - opened) / 1000).toFixed(1)} s after the page opened`; });
    await step("Every stage of the update is on screen", async () => {
      find("Update Now").click();
      const began = performance.now();
      await until(() => {
        const text = norm(document.querySelector(".update-steps [role=status]")?.textContent);
        if (text && text !== seen.at(-1)?.text) { seen.push({ text, at: ((performance.now() - began) / 1000).toFixed(1) }); if (/\(\d\d%\)/.test(text)) void emit("e2e://shot", "update-progress"); }
        return /restarting|Nothing was changed/.test(bodyText());
      }, "the end of the update", 90000);
      expect(seen.some((s) => /^Downloading: .* of .* MB \(\d+%\)$/.test(s.text)) && /restarting/.test(bodyText()), JSON.stringify(seen));
      return seen.map((s) => `${s.at} s ${s.text}`).join("; ").slice(0, 1500);
    });
    await emit("e2e://report", { steps, errors, covered, calls, waits: [], agent: navigator.userAgent });
  }

  // ---- The paid licence: locked, unlocked with a key, and locked again once the key is taken off ----
  async function runLicence() {
    const status = () => window.__TAURI_INTERNALS__.invoke("licence_status");
    const unlock = () => all("dialog.unlock-dialog")[0];
    const settings = async () => { await tab("Clean"); await click("Settings"); await click("Licence", { root: () => all(".st-nav")[0] }); };
    await until(() => all("h1").length, "the app", 40000);
    await sleep(1200);
    await disk("start");
    await step("The free plan scans and shows what could be freed", async () => {
      const now = await status();
      expect(now.required && !now.unlocked && now.tier === "scout", JSON.stringify(now));
      await click("Choose Folders…");
      await title("What to scan");
      await click("Add a Folder…");
      await tick("Scan Downloads");
      await click("Scan");
      await until(() => find("Review results"), "the results", 90000);
      await onlyCategory("Duplicate files");
      return norm(document.querySelector(".review-bar-go")?.textContent);
    });
    await step("Clean Up opens the unlock window and deletes nothing", async () => {
      await click(/^Clean up/);
      await until(unlock, "the unlock window");
      const said = norm(unlock().querySelector("h2").textContent);
      await emit("e2e://shot", "unlock");
      await sleep(700);
      await disk("still-locked");
      return said;
    });
    await step("Organize: moving to the Trash is locked too", async () => {
      await click("Not Now", { root: unlock });
      await files();
      await chip("All files");
      await tick("Select song.mp3");
      await fill("#scn-action", "trash");
      await click("Move to Trash…");
      await title("Move 1 file to Trash?", 20000);
      find("Move 1 File to Trash").click();
      await until(unlock, "the unlock window");
      await disk("still-locked");
      await click("Not Now", { root: unlock });
      const shown = banners();
      await click(/^(Cancel|Back)$/);
      await onlyCategory("Duplicate files");
      await click(/^Clean up/);
      await until(unlock, "the unlock window");
      return `the preview says: ${shown.join(" | ")}`;
    });
    await step("Going around the window is refused by the engine too", async () => {
      const refusal = await window.__TAURI_INTERNALS__.invoke("junk_apply", { req: { planId: "none" } }).then(() => null, (e) => e);
      expect(refusal?.code === "E_LICENCE_REQUIRED", JSON.stringify(refusal));
      return refusal.message;
    });
    await step("A wrong key says so, the right one unlocks and goes on", async () => {
      await fill(".unlock-dialog input", "WRONG-KEY");
      await click("Unlock", { root: unlock });
      await until(() => /isn't known/.test(unlock()?.textContent ?? ""), "what is wrong with the key");
      await fill(".unlock-dialog input", CFG.key);
      await click("Unlock", { root: unlock });
      await title(/^Clean up \d+ items?\?$/);
      const now = await status();
      expect(now.unlocked && now.tier === "porter" && now.keyHint === CFG.key.slice(-4), JSON.stringify(now));
      await click("Cancel", { root: dialog });
    });
    await step("Now cleaning works, and can be undone", () => cleanAndUndo("clean", /^Move \d+ Items? to Trash$/));
    await step("Taking the key off locks it again", async () => {
      await settings();
      await until(() => bodyText().includes(`ends in ${CFG.key.slice(-4)}`), "the key");
      await emit("e2e://shot", "settings-licence");
      await sleep(700);
      await click("Remove…");
      await click("Remove Licence");
      await until(() => /Scout, the free plan/.test(bodyText()), "the free plan");
      expect(!(await status()).unlocked, "still unlocked");
    });
    await emit("e2e://report", { steps, errors, covered, calls, waits, agent: navigator.userAgent });
  }

  // ---- The other computer: approves the pairing and accepts the files ----
  async function runPeer() {
    await until(() => all("h1").length, "the app", 40000);
    await sleep(1000);
    await nameIt();
    await log("the other computer is ready");
    for (;;) {
      const match = find("Codes Match"), accept = find("Accept"), open = find("Open", all(".toasts")[0] ?? document.createElement("i"));
      if (match && !match.disabled) { await sleep(600); match.click(); await log("the other computer approved the pairing"); }
      else if (accept && !accept.disabled) { await sleep(600); accept.click(); await log("the other computer accepted the files"); }
      // Files are announced on whatever page is open, with a button that leads to them.
      else if (open && /^Incoming transfer from /.test(norm(open.closest(".toast")?.textContent))) { open.click(); await log("the other computer opened the announced files"); }
      await sleep(400);
    }
  }

  (CFG.role === "peer" ? runPeer() : CFG.role === "setup" ? runSetup() : CFG.role === "update" ? runUpdate() : CFG.role === "licence" ? runLicence() : runMain()).catch(async (e) => {
    await log(`✘ stopped: ${e.message}`);
    if (CFG.role !== "peer") await emit("e2e://report", { steps: [...steps, { name: "The run itself", status: "fail", detail: e.message, extra: [], ms: 0 }], errors, covered });
  });
})();
