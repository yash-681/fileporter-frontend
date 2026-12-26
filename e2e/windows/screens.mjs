// The screens the Windows suite starts from, and what must hold on every one of them.
import { event, send } from "./world.mjs";

/** Organize asks what to work on first: everything. */
export const everything = async (page) => {
  const card = page.getByRole("button", { name: /Entire computer|Everything|All folders/i }).first();
  if (await card.count()) { await card.click(); await page.waitForTimeout(700); }
};
const got = (name, file, n) => async (page) => { await send(page, name, event(file, n)); await page.waitForTimeout(500); };
/** `within`: the crawl from that other start reaches every one of its controls, so it is not crawled twice. */
export const SCREENS = [
  { id: "clean", title: "Clean", url: "/?page=overview", page: "overview" },
  { id: "review", title: "Clean › Ready to clean", url: "/?page=review", page: "review" },
  { id: "apps", title: "Apps", url: "/?page=apps", page: "apps" },
  { id: "organize-choose", within: "organize-files", title: "Organize › choose a folder", url: "/?page=scan", page: "scan" },
  { id: "organize-files", title: "Organize › Files", url: "/?page=scan", page: "scan", setup: everything },
  { id: "organize-toorganize", title: "Organize › To organize", url: "/?page=scan&show=organise", page: "scan", setup: everything },
  { id: "organize-duplicates", within: "organize-files", title: "Organize › Duplicates", url: "/?page=scan&show=duplicates", page: "scan", setup: everything },
  { id: "organize-large", within: "organize-files", title: "Organize › Large files", url: "/?page=scan&show=large", page: "scan", setup: everything },
  { id: "organize-rules", title: "Organize › Rules", url: "/?page=rules", page: "rules" },
  { id: "organize-storage", title: "Organize › Storage", url: "/?page=storage", page: "storage" },
  { id: "transfer", title: "Transfer", url: "/?page=transfers", page: "transfers" },
  { id: "transfer-send", title: "Transfer › Send", url: "/?page=send", page: "send" },
  { id: "transfer-devices", title: "Transfer › Nearby devices", url: "/?page=devices", page: "devices" },
  { id: "transfer-asked", title: "Transfer › someone sends files", url: "/?page=transfers", page: "transfers", setup: got("transfer://incoming", "transfer_incoming") },
  { id: "transfer-conflict", title: "Transfer › a file is already there", url: "/?page=transfers", page: "transfers", setup: got("transfer://conflict", "transfer_conflict") },
  { id: "transfer-pairing", title: "Transfer › a new computer wants to pair", url: "/?page=devices", page: "devices", setup: got("pair://incoming", "pair_incoming") },
  { id: "history", title: "History", url: "/?page=history", page: "history" },
  { id: "settings", title: "Settings", url: "/?page=settings", page: "settings" },
];

/** Names of the other computers in the sample data, which may be Macs. */
const OTHERS = /Pavan's MacBook Pro|Studio iMac|macOS 1[45]/g;
const MAC = /\b(Trash|Finder|macOS|Mac|iMac|MacBook|Keychain|Spotlight|System Settings|Full Disk Access|Purgeable|Startup volume)\b|[⌘⌥⇧⌫]|\bCmd\b|~\/|\/Users\/|\/Volumes\/|…\/[^\s]/;
const LEAKED = /\bundefined\b|\bNaN\b|\[object Object\]|\bnull\b|\bE_[A-Z]+/;
export function problemsOf(found) {
  const out = [];
  for (const text of found.texts) {
    const own = text.replace(OTHERS, "");
    const mac = MAC.exec(own), leak = LEAKED.exec(own);
    if (mac) out.push(`Mac wording “${mac[0]}” in “${own.slice(0, 140)}”`);
    if (leak) out.push(`leaked “${leak[0]}” in “${own.slice(0, 140)}”`);
  }
  if (found.wide > 1) out.push(`the page is ${found.wide} px wider than the window`);
  return [...new Set(out)];
}

/** Lives in the page: names, finds and watches controls. */
export const IN_PAGE = () => {
  const norm = (s) => (s ?? "").replace(/\s+/g, " ").trim();
  const SELECT = "button,a[href],select,summary,textarea,input,[role=tab],[role=button],[role=menuitem],[role=menuitemradio],[role=option],[role=switch],[role=radio],[role=checkbox]";
  const visible = (el) => {
    if (!el.isConnected || el.closest("[hidden],[inert],[aria-hidden=true]") || !(el.checkVisibility() || el.matches("input"))) return false; // checkVisibility: also not inside a closed section
    const box = el.getBoundingClientRect(), style = getComputedStyle(el);
    if (style.visibility === "hidden" || style.display === "none") return false;
    return (box.width > 0 && box.height > 0) || (el.matches("input") && !!el.closest("label")?.getClientRects().length);
  };
  const top = () => [...document.querySelectorAll("dialog[open],[role=dialog],[role=alertdialog]")].filter(visible).pop();
  const menu = () => [...document.querySelectorAll("[role=menu],[role=listbox]")].filter(visible).pop();
  const named = (el) => norm(el.getAttribute("aria-label") || (el.getAttribute("aria-labelledby") ?? "").split(" ").map((id) => document.getElementById(id)?.textContent ?? "").join(" ") || el.labels?.[0]?.innerText || el.getAttribute("placeholder") || el.innerText || el.getAttribute("title"));
  const context = () => {
    const d = top(), heading = (root) => norm([...root.querySelectorAll("h1,h2")].find(visible)?.innerText);
    const page = document.querySelector("main") ?? document.body;
    const on = [...document.querySelectorAll(".org-tabs [aria-current],.org-tabs [aria-selected=true],.org-tabs .on,.xfer-tabs .on,.xfer-tabs [aria-selected=true],.st-nav .on,.st-nav [aria-current]")].filter(visible).map((e) => norm(e.innerText)).join(" · ");
    return [heading(d ?? page) || (d ? norm(d.getAttribute("aria-label")) || "dialog" : "page"), on, menu() ? "menu" : ""].filter(Boolean).join(" › ").replace(/\d[\d.,]*/g, "#");
  };
  const list = () => {
    const seen = new Map(), root = document.querySelector(".pop-layer") ?? top() ?? document.body, out = []; // an open menu takes every click
    for (const el of root.querySelectorAll(SELECT)) {
      if (!visible(el) || el.type === "hidden") continue;
      const label = named(el).slice(0, 110), type = el.type ?? "", tag = el.tagName.toLowerCase();
      const kind = tag === "select" ? "select" : tag === "textarea" || (tag === "input" && !/checkbox|radio|range|button|submit/.test(type)) ? "text" : /checkbox|radio/.test(type) ? "tick" : "button";
      const base = `${tag}|${el.getAttribute("role") ?? type}|${label.replace(/\d[\d.,]*/g, "#")}`, n = (seen.get(base) ?? 0) + 1;
      seen.set(base, n);
      const about = { el, tag, type, kind, label, n, shell: !!el.closest(".topnav"), disabled: el.disabled || el.getAttribute("aria-disabled") === "true",
        on: el.checked === true || ["aria-current", "aria-selected", "aria-pressed", "aria-checked"].some((a) => !["false", null].includes(el.getAttribute(a))) };
      if (kind === "select") for (const option of [...el.options].filter((o) => !o.disabled && o.value !== el.value)) out.push({ ...about, option: option.value, key: `${base}#${n}=${option.value}`, label: `${label}: ${norm(option.text)}` });
      else out.push({ ...about, key: `${base}#${n}` });
    }
    return out;
  };
  let changes = 0;
  new MutationObserver((l) => { changes += l.length; }).observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
  window.__CRAWL__ = {
    find: (c) => list().find((x) => x.key === c.key)?.el ?? null,
    scan: () => {
      const texts = new Set(document.body.innerText.split("\n").map(norm).filter(Boolean));
      for (const el of document.querySelectorAll("[aria-label],[title],[placeholder],[alt]")) if (visible(el)) for (const a of ["aria-label", "title", "placeholder", "alt"]) if (el.getAttribute(a)) texts.add(norm(el.getAttribute(a)));
      return { context: context(), page: new URLSearchParams(location.search).get("page"), texts: [...texts], wide: document.documentElement.scrollWidth - innerWidth, controls: list().map(({ el: _, ...c }) => c) };
    },
    mark: () => { window.__WIN__.calls.length = 0; changes = 0; },
    since: () => ({ calls: window.__WIN__.calls.map(({ cmd, error }) => ({ cmd, error })), changes }),
    quiet: async (still, most) => {
      const end = performance.now() + most;
      for (let last = -1, since = performance.now(); performance.now() < end;) {
        const now = changes + window.__WIN__.calls.length;
        if (now !== last) { last = now; since = performance.now(); } else if (performance.now() - since > still) return;
        await new Promise((r) => setTimeout(r, 40));
      }
    },
  };
};
