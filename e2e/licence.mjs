// The paid licence on the mock backend: what the free plan locks, the unlock window, and Settings, Licence.
// Usage: E2E_BASE=http://localhost:1431 node e2e/licence.mjs [folder for pictures]
import fs from "node:fs";
import { calls, launch, openPage } from "./lib.mjs";

const shots = process.argv[2];
if (shots) fs.mkdirSync(shots, { recursive: true });
const results = [];
const expect = (ok, why) => { if (!ok) throw new Error(why); };
const browser = await launch();
const GB = 1 << 30;
const FREE = { required: true, tier: "scout", unlocked: false, ended: false, freeFileBytes: GB };
const PORTER = { ...FREE, tier: "porter", unlocked: true, keyHint: "7Q2M", computers: 2, activatedAt: "2026-12-26T10:00:00Z" };

/** A backend with a licence: keeps the state, takes GOOD-KEY-7Q2M, refuses everything else like the real one. */
const respond = (start) => `(cmd, args) => {
  const w = window; w.__LIC__ ??= ${JSON.stringify(start)};
  const no = (code, message, details) => { throw { code, message, retryable: false, details }; };
  if (cmd === "app_ping") return { ...w.__FP_FIXTURES__.app_ping, commands: [...w.__FP_FIXTURES__.app_ping.commands, "licence_status", "licence_activate", "licence_remove", "licence_buy"] };
  if (cmd === "licence_status") return w.__LIC__;
  if (cmd === "licence_buy") return null;
  if (cmd === "licence_remove") return (w.__LIC__ = ${JSON.stringify(FREE)});
  if (cmd === "licence_activate") {
    if (args.req.key.trim() === "GOOD-KEY-7Q2M") return (w.__LIC__ = ${JSON.stringify(PORTER)});
    if (args.req.key === "FULL") no("E_INVALID_INPUT", "This key is already used on all of its computers. Remove it from one of them first: Settings, Licence.", { field: "key" });
    no("E_INVALID_INPUT", "That key isn't known. Copy it again from your email.", { field: "key" });
  }
  if (/^(junk_apply|junk_system_clean|operation_apply|operation_apply_selected)$/.test(cmd) && !w.__LIC__.unlocked && w.__LIC__.required) no("E_LICENCE_REQUIRED", "Deleting needs a licence. Scanning, organizing and sending stay free.", { reason: "delete" });
}`;
const check = async (id, name, url, start, fn, options = {}) => {
  const s = await openPage(browser, url, { respond: respond(start), ...options });
  try { const note = await fn(s.page); expect(!s.errors.length, s.errors.join(" | ")); results.push({ id, name, ok: true }); console.log("PASS", id, name, note ?? ""); }
  catch (e) { results.push({ id, name, ok: false }); console.log("FAIL", id, name, e.message.split("\n")[0]); await s.page.screenshot({ path: `${shots ?? "/tmp"}/fail-${id}.png` }); }
  finally { await s.context.close(); }
};
const shot = async (page, name) => { if (shots) { await page.waitForTimeout(250); await page.screenshot({ path: `${shots}/${name}.png` }); } };
const dialog = (page) => page.locator("dialog.unlock-dialog");
const cleanUp = (page) => page.locator(".review-bar-go");
const sent = async (page, cmd) => (await calls(page)).filter((c) => c.cmd === cmd);
const settings = async (page) => { await page.keyboard.press("Meta+,"); await page.locator(".st-nav").getByRole("button", { name: "Licence" }).click(); };

await Promise.all([
  check("L-01", "Free: Clean Up opens the unlock window, previews and deletes nothing", "/?page=review", FREE, async (page) => {
    await cleanUp(page).click();
    await dialog(page).waitFor();
    const title = await dialog(page).locator("h2").innerText();
    expect(/^Get .+ (GB|MB) back$/.test(title), title);
    await shot(page, "unlock");
    await page.getByRole("button", { name: "See Plans and Buy" }).click();
    await page.getByText("Your key arrives by email").waitFor();
    expect((await sent(page, "licence_buy")).length === 1, "browser not opened");
    await page.keyboard.press("Escape");
    await dialog(page).waitFor({ state: "detached" });
    expect(await cleanUp(page).isVisible(), "left the page");
    expect(!(await calls(page)).some((c) => /apply|system_clean|cleanup_preview|junk_preview/.test(c.cmd)), "something was started");
    return title;
  }),
  check("L-02", "A wrong key says why; the right one goes on with the cleanup", "/?page=review", FREE, async (page) => {
    await cleanUp(page).click();
    const box = page.getByLabel("Already have a key?"), go = dialog(page).getByRole("button", { name: "Unlock", exact: true });
    expect(await go.isDisabled(), "Unlock works without a key");
    await box.fill("nope"); await go.click();
    await page.getByRole("alert").getByText("isn't known").waitFor();
    await box.fill("FULL"); await page.keyboard.press("Enter");
    await page.getByRole("alert").getByText("all of its computers").waitFor();
    await shot(page, "unlock-problem");
    await box.fill(" GOOD-KEY-7Q2M "); await page.keyboard.press("Enter");
    await dialog(page).waitFor({ state: "detached" });
    await page.locator(".review-dialog").waitFor();
  }),
  check("L-03", "Paid: Clean Up asks nothing", "/?page=review", PORTER, async (page) => {
    await cleanUp(page).click();
    await page.locator(".review-dialog").waitFor();
    expect(!(await dialog(page).count()), "unlock window shown");
  }),
  check("L-04", "Settings: enter a key, see the plan, take it off again", "/?page=overview", FREE, async (page) => {
    await settings(page);
    await page.getByText("Scout, the free plan").waitFor();
    await shot(page, "settings-free");
    await page.getByLabel("Licence key", { exact: true }).fill("GOOD-KEY-7Q2M");
    await page.getByRole("button", { name: "Unlock", exact: true }).click();
    await page.getByText("ends in 7Q2M").waitFor();
    await shot(page, "settings-porter");
    await page.getByRole("button", { name: "Remove…" }).click();
    expect(!(await sent(page, "licence_remove")).length, "removed without asking");
    await page.getByRole("button", { name: "Remove Licence" }).click();
    await page.getByText("Scout, the free plan").waitFor();
  }),
  check("L-05", "A refunded key is named as such", "/?page=overview", { ...FREE, ended: true, keyHint: "7Q2M" }, async (page) => {
    await settings(page);
    await page.getByText("This key was refunded or switched off").waitFor();
  }),
  check("L-06", "Nothing for sale: no Licence page and no lock", "/?page=review", { ...FREE, required: false, unlocked: true }, async (page) => {
    await cleanUp(page).click();
    await page.locator(".review-dialog").waitFor();
    await page.keyboard.press("Escape");
    await page.keyboard.press("Meta+,");
    await page.locator(".st-nav").waitFor();
    expect(!(await page.locator(".st-nav").getByRole("button", { name: "Licence" }).count()), "Licence is listed");
  }),
  check("L-07", "Any other screen that is refused opens the window (delete and large files)", "/?page=overview", FREE, async (page) => {
    for (const [why, title] of [["delete", "Unlock deleting"], ["fileSize", "Send files larger than 1 GB"]]) {
      await page.evaluate((detail) => window.dispatchEvent(new CustomEvent("fp-licence-required", { detail })), why);
      await dialog(page).getByRole("heading", { name: title }).waitFor();
      if (why === "fileSize") await shot(page, "unlock-send");
      await page.getByRole("button", { name: "Not Now" }).click();
      await dialog(page).waitFor({ state: "detached" });
    }
  }),
  check("L-08", "The backend's refusal opens the window by itself", "/?page=overview", FREE, async (page) => {
    await page.evaluate(async () => { const { api } = await import("/src/backend/api.ts"); await api.operationApply({ planId: "p", confirmReplace: false }).catch(() => {}); });
    await dialog(page).getByRole("heading", { name: "Unlock deleting" }).waitFor();
  }),
]);
await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
