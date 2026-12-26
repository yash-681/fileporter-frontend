// Presses every control of every screen of the Windows app, each on its own fresh copy of the app. Whatever a press opens
// (a dialog, a menu, the next step, a result) is a new screen, and its controls are pressed too, until nothing new appears.
// After every press the screen must be free of crashes, failed calls, Mac wording, Mac paths and leaked values.
// Usage: node e2e/windows/crawl.mjs <outDir> [screen ids…], with e2e/windows/serve.mjs running (E2E_BASE for another
// address). It takes about ten minutes; give several processes their own screens to share the work.
import fs from "node:fs";
import path from "node:path";
import { launch, openPage } from "./world.mjs";
import { IN_PAGE, SCREENS, problemsOf } from "./screens.mjs";

const OUT = process.argv[2] ?? "reports/windows", only = process.argv.slice(3);
const BASE = process.env.E2E_BASE ?? "http://localhost:1455", AT_ONCE = Number(process.env.E2E_AT_ONCE ?? 3), DEPTH = 7;
fs.mkdirSync(path.join(OUT, "shots"), { recursive: true });
const browser = await launch();

/** A fresh app, taken to a screen by pressing the same controls again. */
async function reach(screen, trail, hold) {
  const s = await openPage(browser, BASE, screen.url, screen.options);
  await s.page.evaluate(IN_PAGE);
  if (hold) await s.page.evaluate((ms) => { const W = window.__WIN__; W.hold = ms; for (const c of W.F.app_ping.commands) if (/_preview$/.test(c)) W.delay[c] = ms; }, hold); // slower work, so that the controls shown meanwhile can be pressed
  if (screen.setup) await screen.setup(s.page);
  for (const step of trail) await press(s.page, step);
  return s;
}
/** Presses the way a person does: the mouse in the middle of the control, so something on top of it is a failure. */
async function press(page, control) {
  const handle = await page.waitForFunction((c) => window.__CRAWL__.find(c), control, { timeout: 5000 }).catch(() => null);
  if (!handle) throw new Error("not there on a fresh copy");
  const el = handle.asElement();
  await el.scrollIntoViewIfNeeded({ timeout: 2000 }).catch(() => {});
  if (control.kind === "text") { await el.fill(control.type === "number" ? "5" : control.type === "date" ? "2026-01-01" : control.type === "time" ? "09:30" : "test"); await el.press("Enter"); }
  else if (control.kind === "select") await el.selectOption(control.option);
  else if (control.kind === "tick") await el.evaluate((node) => { const label = node.closest("label"), box = node.getBoundingClientRect(); return !label || (box.width > 8 && box.height > 8); }) ? await el.click({ timeout: 8000 }) : await el.evaluate((node) => node.closest("label").click());
  else await el.click({ timeout: 8000 });
  await settle(page);
}
/** Quiet for a moment, or two seconds at most. */
const settle = (page) => page.evaluate(() => window.__CRAWL__.quiet(260, 2000));

const tested = new Set(), claimed = new Set(), rows = [], states = [];
async function pool(items, fn) { let i = 0; await Promise.all(Array.from({ length: AT_ONCE }, async () => { while (i < items.length) await fn(items[i++]); })); }

for (const screen of SCREENS.filter((s) => only.length ? only.includes(s.id) : !s.within)) {
  const began = Date.now();
  let queue = [{ trail: [], name: screen.title }], count = 0;
  for (let depth = 0; depth < DEPTH && queue.length; depth++) {
    const next = [], presses = [];
    await pool(queue, async (state) => {
      let s;
      try { s = await reach(screen, state.trail); } catch (e) { rows.push({ screen: screen.id, state: state.name, control: "(reaching this screen)", problems: [`could not be reached again: ${String(e.message).split("\n")[0]}`] }); return; }
      const found = await s.page.evaluate(() => window.__CRAWL__.scan());
      const id = `${screen.id}-${states.length + 1}`;
      states.push({ id, screen: screen.id, name: found.context, trail: state.trail, controls: found.controls.length });
      await s.page.screenshot({ path: path.join(OUT, "shots", `${id}.png`) });
      const bad = [...problemsOf(found), ...s.errors];
      const failed = await s.page.evaluate(() => window.__WIN__.calls.filter((c) => c.error).map((c) => `${c.cmd}: ${c.error}`));
      if (!state.trail.length || bad.length) rows.push({ screen: screen.id, state: found.context, control: "(the screen itself)", shot: id, problems: [...bad, ...failed.filter(() => !state.trail.length)] });
      for (const control of found.controls) {
        const key = `${screen.id}|${found.context}|${control.key}`;
        if (tested.has(key) || (control.shell && screen !== SCREENS[0])) continue;
        tested.add(key);
        presses.push({ state, control, context: found.context });
      }
      await s.context.close();
    });
    await pool(presses, async ({ state, control, context }) => {
      const row = { screen: screen.id, state: context, control: control.label || `(no name: ${control.tag})`, kind: control.kind, problems: [] };
      rows.push(row); count++;
      if (!control.label) row.problems.push("a control without a name");
      if (control.disabled) { row.outcome = "switched off"; return; }
      let s;
      try {
        s = await reach(screen, state.trail);
        await s.page.waitForTimeout(state.trail.length ? 300 : 0); // still there, or only for a moment?
        if (state.trail.length && !(await s.page.evaluate((c) => !!window.__CRAWL__.find(c), control))) { await s.context.close(); s = await reach(screen, state.trail, 6000); }
        await s.page.evaluate(() => window.__CRAWL__.mark());
        const errors = s.errors.length;
        await press(s.page, control);
        const after = await s.page.evaluate(() => window.__CRAWL__.scan()), what = await s.page.evaluate(() => window.__CRAWL__.since());
        row.calls = what.calls.map((c) => c.cmd);
        row.problems.push(...s.errors.slice(errors), ...what.calls.filter((c) => c.error && !(control.kind === "text" && /full path/.test(c.error))).map((c) => `${c.cmd} failed: ${c.error}`), ...problemsOf(after));
        const moved = after.context !== context;
        row.outcome = moved ? `→ ${after.context}` : what.calls.length || what.changes ? "changed the screen" : "nothing";
        if (row.outcome === "nothing" && !control.on && control.kind !== "text") row.problems.push("pressing it did nothing");
        // A screen is visited again only for controls nothing else has led to yet.
        const fresh = after.page === screen.page ? after.controls.filter((c) => !c.shell).map((c) => `${screen.id}|${after.context}|${c.key}`).filter((key) => !tested.has(key) && !claimed.has(key)) : [];
        if (fresh.length) { fresh.forEach((key) => claimed.add(key)); next.push({ trail: [...state.trail, control], name: after.context }); }
        if (row.problems.length) { row.shot = `problem-${rows.indexOf(row)}`; await s.page.screenshot({ path: path.join(OUT, "shots", `${row.shot}.png`) }); }
      } catch (e) { row.outcome = "could not be pressed"; row.problems.push(String(e.message).split("\n").slice(0, 3).join(" ").slice(0, 260)); if (s) { row.shot = `problem-${rows.indexOf(row)}`; await s.page.screenshot({ path: path.join(OUT, "shots", `${row.shot}.png`) }).catch(() => {}); } }
      finally { await s?.context.close(); }
    });
    queue = next;
  }
  const bad = rows.filter((r) => r.screen === screen.id && r.problems.length).length;
  console.log(`${bad ? "✘" : "✔"} ${screen.title}: ${states.filter((s) => s.screen === screen.id).length} screens, ${count} controls, ${bad} with a problem, ${Math.round((Date.now() - began) / 1000)} s`);
  fs.writeFileSync(path.join(OUT, `crawl-${screen.id}.json`), JSON.stringify({ rows: rows.filter((r) => r.screen === screen.id), states: states.filter((s) => s.screen === screen.id) }, null, 1));
}
await browser.close();
const bad = rows.filter((r) => r.problems.length);
const grouped = new Map();
for (const r of bad) for (const p of r.problems) grouped.set(p, [...(grouped.get(p) ?? []), `${r.screen} › ${r.state} › ${r.control}${r.shot ? ` [${r.shot}]` : ""}`]);
for (const [p, where] of [...grouped].sort((a, b) => b[1].length - a[1].length)) console.log(`\n✘ ${p}  (${where.length})\n    ${where.slice(0, 4).join("\n    ")}`);
console.log(`\n${rows.length} rows, ${bad.length} with a problem`);
process.exitCode = bad.length ? 1 : 0;
