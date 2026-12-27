#!/usr/bin/env node
// Clicks through the real desktop app: the real interface on the real backend, in a throwaway home folder.
//
//   node e2e/desktop/run.mjs --app <build> [--out <new folder>] [--no-peer | --setup | --update | --licence] [--peer-app <another build>] [--only name,name] [--port 47911]
//
// <build> comes from the backend: cargo build -p fileporter --features e2e,custom-protocol (after `npm run build` here).
// Home, app data, Trash and received files are all folders inside <out>, so no real file is ever touched. After every
// step that changes files this script looks at the disk itself, instead of trusting what the screen says.
import { spawn } from "node:child_process";
import http from "node:http";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : fallback; };
const app = path.resolve(opt("app", ""));
const out = path.resolve(opt("out", path.join(fs.realpathSync(os.tmpdir()), `fileporter-desktop-${Date.now()}`)));
const setup = args.includes("--setup"); // only the first start of a new installation
const update = args.includes("--update"); // only the update to the newest release, up to installing it (needs the internet)
const licence = args.includes("--licence"); // the free plan, a key, and taking it off, against a pretend Dodo on this computer
// The same steps against Dodo's own test mode: FILEPORTER_TEST_KEY=<key of a pretend purchase> run.mjs --licence --dodo <product id>. Uses one of the key's places, then frees it.
const product = opt("dodo", ""), key = product ? process.env.FILEPORTER_TEST_KEY ?? "" : "TEST-KEY-7Q2M";
if (!key) { console.error("Set FILEPORTER_TEST_KEY to a key from Dodo's test mode."); process.exit(2); }
const peerOn = !setup && !update && !licence && !args.includes("--no-peer"), only = opt("only", "");
const peerApp = path.resolve(opt("peer-app", app)); // an older build as the other computer: do both versions understand each other?
const limit = Number(opt("timeout", "420")) * 1000;
const port = Number(opt("port", "47911")); // uses this one and the next two; give each run its own to run several at once
if (!opt("app") || !fs.existsSync(app)) { console.error("Usage: run.mjs --app <build with the e2e feature> [--out <new folder>]"); process.exit(2); }
// FilePorter protects everything under /private except the user's own temporary folder, so it rightly refuses to clean junk elsewhere in there.
if (/^\/(private\/)?tmp\//.test(out)) { console.error(`Choose a folder outside /tmp, or leave --out away: FilePorter protects ${out}.`); process.exit(2); }
if (fs.existsSync(out)) { console.error(`${out} already exists. Choose a new folder.`); process.exit(2); }

fs.mkdirSync(out, { recursive: true });
const base = fs.realpathSync(out); // the app shows and stores the real path: /private/var/…, not /var/…
const at = (...parts) => path.join(base, ...parts);
const home = at("home"), trash = at("trash"), received = at("peer-received");
for (const dir of [home, trash, received, at("data"), at("peer-home"), at("peer-data"), at("peer-trash"), at("received")]) fs.mkdirSync(dir, { recursive: true });

// ---- The files of the throwaway home ----
const DAY = 864e5;
const put = (rel, data, days = 0) => {
  const file = path.join(home, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
  if (days) { const when = new Date(Date.now() - days * DAY); fs.utimesSync(file, when, when); }
};
function png(w, h, rgb) {
  const crc = (buf) => { let c = ~0; for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; } return ~c >>> 0; };
  const chunk = (type, data) => { const n = Buffer.alloc(4), e = Buffer.alloc(4), body = Buffer.concat([Buffer.from(type), data]); n.writeUInt32BE(data.length); e.writeUInt32BE(crc(body)); return Buffer.concat([n, body, e]); };
  const head = Buffer.alloc(13); head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const o = y * (w * 3 + 1) + 1 + x * 3; raw[o] = rgb[0] + x; raw[o + 1] = rgb[1] + y; raw[o + 2] = rgb[2]; }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
const photo = png(320, 200, [40, 90, 160]), installer = randomBytes(1_600_000);
put("Downloads/Report 2026.pdf", randomBytes(90_000));
put("Downloads/Receipt taxi.pdf", randomBytes(40_000));
put("Downloads/Receipt coffee.pdf", randomBytes(41_000));
put("Downloads/notes.txt", "Notes from today\n");
put("Downloads/Documents/notes.txt", "Older notes with the same name\n"); // a name clash for Organize
put("Downloads/holiday.png", photo);
put("Downloads/holiday copy.png", photo);
put("Downloads/sunset.png", png(256, 160, [200, 80, 30]));
put("Downloads/song.mp3", randomBytes(60_000));
put("Downloads/clip.mp4", randomBytes(300_000));
put("Downloads/backup.zip", randomBytes(120_000));
put("Downloads/script.py", "print('hello')\n");
put("Downloads/setup.bin", installer);
put("Downloads/Old/setup (1).bin", installer, 90);
put("Downloads/Backup/setup.bin", installer, 30);
put("Downloads/Old/old letter.docx", randomBytes(30_000), 800);
for (const name of ["beach.raw", "harbour.raw"]) { const picture = randomBytes(1_300_000); put(`Downloads/Trip/${name}`, picture, 40); put(`Downloads/Trip copy/${name}`, picture, 20); } // a folder twice
put("Downloads/webapp/package.json", '{ "name": "webapp" }\n', 40);
put("Downloads/webapp/index.js", "console.log('hi');\n", 40);
put("Downloads/webapp/node_modules/lib/package.json", '{ "name": "lib" }\n', 40);
put("Downloads/webapp/node_modules/lib/index.js", `module.exports = ${"1 + ".repeat(60_000)}1;\n`, 40);
// The oldest copies of all sit in a code project: they must never go, and never be the copy that is relied on either.
put("Downloads/webapp/public/setup.bin", installer, 400);
put("Downloads/webapp/public/holiday.png", photo, 400);
put("Downloads/webapp/node_modules/lib/holiday.png", photo, 400);
put("Documents/Private/diary.txt", "Keep out\n");
put("Library/Caches/com.example.notes/cache.db", randomBytes(2_000_000), 12);
put("Library/Caches/com.example.player/covers.bin", randomBytes(1_000_000), 20);
put("Library/Caches/com.fileporter.desktop/own.db", randomBytes(50_000), 12); // FilePorter's own: skipped by the backend while an installed FilePorter is open, and then not to be mentioned
put("Library/Logs/Example/old.log", "old log line\n".repeat(20_000), 60);
put("Library/Application Support/com.gone.oldapp/state.bin", randomBytes(700_000), 300); // of an app that is gone: old, and with a second trace
put("Library/Caches/com.gone.oldapp/cache.db", randomBytes(300_000), 300);
const plist = (id, name) => `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${id}</string><key>CFBundleName</key><string>${name}</string><key>CFBundleShortVersionString</key><string>1.0</string><key>CFBundlePackageType</key><string>APPL</string><key>CFBundleExecutable</key><string>fptest</string></dict></plist>`;
put("Applications/FP Test App.app/Contents/Info.plist", plist("com.fileporter.selftest", "FP Test App"));
put("Applications/FP Test App.app/Contents/MacOS/fptest", randomBytes(3_000_000));
put("Library/Caches/com.fileporter.selftest/cache.bin", randomBytes(500_000));
put("Library/Preferences/com.fileporter.selftest.plist", plist("com.fileporter.selftest.prefs", "prefs"));
if (args.includes("--locked")) {
  put("Applications/FP Locked App.app/Contents/Info.plist", plist("com.fileporter.lockedtest", "FP Locked App"));
  put("Applications/FP Locked App.app/Contents/MacOS/fplocked", randomBytes(2_000_000));
  put("Library/Preferences/com.fileporter.lockedtest.plist", plist("com.fileporter.lockedtest.prefs", "prefs"));
  fs.chmodSync(path.join(home, "Applications/FP Locked App.app"), 0o555); // moving a folder needs the right to change it
}
// --big 20000: that many extra files, one in ten of them a copy, for measuring speed.
const big = Number(opt("big", "0"));
for (let i = 0, last; i < big; i++) {
  const data = i % 10 === 9 ? last : randomBytes(2_000 + (i % 7) * 1_500);
  put(`Downloads/Many/part ${Math.floor(i / 100)}/item ${i}.${["txt", "pdf", "jpg", "csv", "log"][i % 5]}`, data);
  last = data;
}
for (const dir of ["Desktop", "Pictures", "Movies", "Music"]) fs.mkdirSync(path.join(home, dir), { recursive: true });
/** The app looks at the dates of folders too, not only of the files in them: old means old all the way down. */
const age = (rel, days) => {
  const dir = path.join(home, rel), when = new Date(Date.now() - days * DAY);
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) if (entry.isDirectory()) age(path.join(rel, entry.name), days);
  fs.utimesSync(dir, when, when);
};
age("Library/Application Support/com.gone.oldapp", 300);
age("Library/Caches/com.gone.oldapp", 300);
age("Downloads/webapp/node_modules", 40);

/** Every file under a folder with a short hash. What the app and the web view keep for themselves is left out. */
const OWN = /^Library\/(WebKit|Caches\/(com\.fileporter\.desktop|fileporter)|HTTPStorages|Saved Application State|Application Support\/(com\.fileporter\.desktop|CrashReporter))|(^|\/)\.(DS_Store|localized)$/;
function tree(root) {
  const found = {};
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name), rel = path.relative(root, full);
      if (OWN.test(rel)) continue;
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) try { found[rel] = createHash("sha1").update(fs.readFileSync(full)).digest("hex").slice(0, 12); } catch { /* it went away while reading */ }
    }
  };
  walk(root);
  return found;
}
const gone = (a, b) => Object.keys(a).filter((rel) => !(rel in b));
const same = (a, b) => Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([rel, hash]) => b[rel] === hash);
const differ = (a, b) => [...gone(a, b).map((rel) => `missing ${rel}`), ...gone(b, a).map((rel) => `extra ${rel}`), ...Object.keys(a).filter((rel) => b[rel] && b[rel] !== a[rel]).map((rel) => `changed ${rel}`)];

const start = { home: tree(home), trash: {} };
const snaps = { start };
const disk = [];
const verdict = (name, ok, detail) => { disk.push({ name, ok, detail }); console.log(`${ok ? "✔" : "✘"} disk after ${name}: ${detail}`); };
const inTrash = (snap, rels) => { const hashes = new Set(Object.values(snap.trash)); return rels.filter((rel) => !hashes.has(start.home[rel])); };
/** Copies only: everything that left the home is in the Trash, and one of each stays. */
const copies = (s) => { const left = gone(start.home, s.home), stay = new Set(Object.values(s.home)); return [left.length > 0 && left.every((rel) => stay.has(start.home[rel])) && !inTrash(s, left).length && !gone(s.home, start.home).length, `${left.length} copies in the Trash, one of each stays`]; };
/** What each step must have done to the files. */
const EXPECT = {
  "still-locked": (s) => { const off = differ(start.home, s.home); return [!off.length, off.length ? off.slice(0, 6).join("; ") : "nothing was deleted"]; },
  "clean": copies,
  "dup-files": copies,
  "dup-folder": (s) => { const left = gone(start.home, s.home), dirs = new Set(left.map((rel) => path.dirname(rel))); return [left.length === 2 && dirs.size === 1 && /^Downloads\/Trip( copy)?$/.test([...dirs][0]) && copies(s)[0], `${[...dirs].join()} is in the Trash, the other copy stays`]; },
  "rebuildable": (s) => { const left = gone(start.home, s.home); return [left.length === 2 && left.every((rel) => rel.startsWith("Downloads/webapp/node_modules/")) && !inTrash(s, left).length, `${left.length} files of node_modules in the Trash, the project stays`]; },
  "rule": (s) => { const left = gone(start.home, s.home).sort(), added = gone(s.home, start.home); return [left.join() === "Downloads/Receipt coffee.pdf,Downloads/Receipt taxi.pdf" && added.length === 2 && left.every((rel) => s.home[`Downloads/Finance/Receipts/${path.basename(rel)}`] === start.home[rel]), `${left.length} receipts now in ${[...new Set(added.map((rel) => path.dirname(rel)))].join() || "nowhere"}`]; },
  "zip": (s) => { const left = gone(start.home, s.home), zips = gone(s.home, start.home).filter((rel) => rel.endsWith(".zip")); return [left.length > 0 && zips.length === 1 && !inTrash(s, left).length, `${zips.join() || "no zip"}, ${left.length} originals in the Trash`]; },
  "review-folder": (s) => { const left = gone(start.home, s.home), added = gone(s.home, start.home); return [left.length > 0 && left.length === added.length && left.every((rel) => added.some((now) => s.home[now] === start.home[rel])), `${left.length} moved to ${added[0] ? path.dirname(added[0]) : "nowhere"}`]; },
  "junk": (s) => { const left = gone(start.home, s.home); return [left.length > 0 && left.every((rel) => /^Library\/(Caches|Logs)\//.test(rel)), `${left.length} cache and log files gone, nothing else`]; },
  "leftovers": (s) => { const left = gone(start.home, s.home); return [left.length > 0 && left.every((rel) => rel.includes("com.gone.oldapp")), `${left.length} leftover files gone, nothing else`]; },
  "junk-leftovers": (s) => { const left = gone(start.home, s.home); return [left.length > 0 && left.every((rel) => /^Library\/(Caches|Logs)\//.test(rel) || rel.includes("com.gone.oldapp")) && ["Application Support", "Caches"].every((dir) => !Object.keys(s.home).some((rel) => rel.startsWith(`Library/${dir}/com.gone.oldapp/`))), `${left.length} files gone, both folders of the removed app among them, nothing else`]; },
  "organize": (s) => { const before = Object.values(start.home).sort().join(), after = Object.values(s.home).sort().join(); return [before === after && gone(start.home, s.home).length > 0 && s.home["Downloads/Documents/notes.txt"] === start.home["Downloads/Documents/notes.txt"], `${gone(start.home, s.home).length} files moved, every file still there, the older notes.txt untouched`]; },
  "replace": (s) => { const old = start.home["Downloads/Documents/notes.txt"]; return [s.home["Downloads/Documents/notes.txt"] === start.home["Downloads/notes.txt"] && Object.values(s.trash).includes(old), "the new notes.txt is in place and the older one is in the Trash"]; },
  "song-to-audio": (s) => [s.home["Downloads/Audio/song.mp3"] === start.home["Downloads/song.mp3"] && !("Downloads/song.mp3" in s.home) && gone(s.home, start.home).length === 1, "song.mp3 is in Downloads/Audio, nothing else moved"],
  "trash-one": (s) => { const left = gone(start.home, s.home); return [left.length === 1 && !inTrash(s, left).length, `${left.join()} is in the Trash`]; },
  "app": (s) => { const left = gone(start.home, s.home); return [left.some((rel) => rel.startsWith("Applications/FP Test App.app/")) && left.every((rel) => /FP Test App\.app|com\.fileporter\.selftest/.test(rel)) && !inTrash(s, left).length, `${left.length} files of the test app in the Trash, nothing else`]; },
};
const back = (s) => { const off = differ(start.home, s.home); return [!off.length, off.length ? off.slice(0, 6).join("; ") : "everything is back where it was"]; };

function look(name) {
  if (name === "access-granted") { fs.writeFileSync(at("full-disk"), "granted"); return; }
  const snap = { home: tree(home), trash: tree(trash) };
  snaps[name] = snap;
  if (name === "start") { Object.assign(start, snap); return; }
  const rule = EXPECT[name] ?? (name.endsWith("-undone") ? back : null);
  if (!rule) { console.log(`  disk ${name}: ${differ(start.home, snap.home).slice(0, 8).join("; ") || "same as the start"}`); return; }
  verdict(name, ...rule(snap));
}

// ---- Start the app, once as this computer and once as the other one ----
const script = path.join(path.dirname(fileURLToPath(import.meta.url)), "steps.js");
const log = [];
function launch(role, env) {
  const child = spawn(role === "peer" ? peerApp : app, [], { detached: true, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, FILEPORTER_E2E_SCRIPT: script, FILEPORTER_LOG: "info", ...env } });
  let rest = "";
  const read = (chunk) => {
    const lines = (rest + chunk).split(/\r?\n/);
    rest = lines.pop();
    for (const raw of lines) {
      const line = raw.replace(/\x1b\[[0-9;]*m/g, "").trim();
      const said = /^\[e2e\] "(.*)"$/.exec(line)?.[1]?.replace(/\\"/g, '"');
      if (said?.startsWith("DISK ")) look(said.slice(5));
      else if (said || /\b(ERROR|WARN)\b|panicked/.test(line)) { log.push(`${role}: ${said ?? line}`); console.log(`${role}: ${said ?? line}`); }
    }
  };
  child.stdout.on("data", read);
  child.stderr.on("data", read);
  return child;
}
// CFFIXED_USER_HOME: macOS, and with it the web view's saved settings, looks there instead of in the real home folder.
const common = (who) => ({ HOME: who === "main" ? home : at("peer-home"), CFFIXED_USER_HOME: who === "main" ? home : at("peer-home"), FILEPORTER_DATA_DIR: at(who === "main" ? "data" : "peer-data"), FILEPORTER_TRASH_DIR: who === "main" ? trash : at("peer-trash"), FILEPORTER_E2E_DOWNLOADS: who === "main" ? at("received") : received });
// The steps begin by clearing the interface's saved settings, so first prove that those are inside the throwaway home:
// a script that only saves one word, and a look at where it ended up.
{
  const probe = at("probe.js");
  fs.writeFileSync(probe, `(() => { if (window.__FP_PROBE__) return; window.__FP_PROBE__ = true; localStorage.setItem("fp-probe", "1"); setTimeout(() => { localStorage.removeItem("fp-probe"); setTimeout(() => window.__TAURI_INTERNALS__.invoke("plugin:event|emit", { event: "e2e://report", payload: {} }), 400); }, 1500); })();`);
  const child = launch("probe", { ...common("main"), FILEPORTER_DATA_DIR: at("probe-data"), FILEPORTER_PORT: String(port + 2), FILEPORTER_E2E_SCRIPT: probe, FILEPORTER_E2E_REPORT: at("probe.json"), FILEPORTER_E2E_CONFIG: "{}" });
  await Promise.race([new Promise((done) => child.on("exit", done)), new Promise((done) => setTimeout(done, 40_000))]);
  if (child.exitCode === null) child.kill();
  const stores = [];
  const walk = (dir, depth = 0) => { for (const entry of fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }) : []) { const full = path.join(dir, entry.name); if (/^localstorage/i.test(entry.name)) stores.push(full); else if (entry.isDirectory() && depth < 8) walk(full, depth + 1); } };
  walk(path.join(home, "Library/WebKit"));
  if (!stores.length || !fs.existsSync(at("probe.json"))) {
    console.error("Stopped before the first step: the interface's saved settings are not kept inside the throwaway home, so this run would clear real ones.");
    process.exit(3);
  }
  console.log("✔ the interface's saved settings are inside the throwaway home");
}
let peer = null;
if (peerOn) {
  peer = launch("peer", { ...common("peer"), FILEPORTER_PORT: String(port), FILEPORTER_E2E_CONFIG: JSON.stringify({ role: "peer", name: "Test PC" }) });
  await new Promise((done) => setTimeout(done, 5000));
}
// Answers like Dodo's three licence calls: one key, for two computers, one of them taken.
const dodo = { asked: [], used: 1 };
const shop = licence && !product && http.createServer((req, res) => {
  let body = "";
  req.on("data", (part) => { body += part; }).on("end", () => {
    const ask = JSON.parse(body), what = req.url.split("/").pop();
    dodo.asked.push({ url: req.url, ...ask });
    const say = (status, answer) => res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(answer ?? null));
    if (ask.license_key !== "TEST-KEY-7Q2M") return say(404, { code: "NOT_FOUND" });
    if (what === "activate") return dodo.used >= 2 ? say(422, { code: "LIMIT" }) : (dodo.used++, say(201, { id: "lki_test", name: ask.name, product: { product_id: "pdt_porter", name: "Porter" }, customer: {} }));
    if (what === "deactivate") { dodo.used--; return say(200); }
    return say(200, { valid: true });
  });
}).listen(port + 3, "127.0.0.1");
const began = Date.now();
const main = launch("main", { ...common("main"), FILEPORTER_PORT: String(port + 1), FILEPORTER_E2E_PICK: path.join(home, "Downloads"), FILEPORTER_E2E_REPORT: at("report.json"),
  ...(update ? { FILEPORTER_E2E_UPDATE: "1" } : {}),
  ...(licence ? { FILEPORTER_LICENCE_URL: product ? "https://test.dodopayments.com" : `http://127.0.0.1:${port + 3}`, FILEPORTER_LICENCE_PORTER: product || "pdt_porter" } : {}),
  ...(setup ? { FILEPORTER_E2E_HOLD_SHARING: "5000", FILEPORTER_E2E_FULL_DISK: at("full-disk") } : {}),
  FILEPORTER_E2E_CONFIG: JSON.stringify({ role: setup ? "setup" : update ? "update" : licence ? "licence" : "main", files: Object.keys(start.home).filter((rel) => !/^Library\/|\.app\/|(^|\/)\./.test(rel)).length, name: "Test Mac", key, only: only ? only.split(",") : null, peer: peerOn ? { name: "Test PC", port } : null, privateDir: path.join(home, "Documents/Private"), diskWait: 500 + big * 0.4 }) });
// During setup the app restarts itself: it is only over once the second start has written its report.
const over = setup ? new Promise((done) => { const wait = setInterval(() => { if (fs.existsSync(at("report.json"))) { clearInterval(wait); setTimeout(() => done("reported"), 500); } }, 300); })
  : new Promise((done) => main.on("exit", (code) => done(`exit ${code}`)));
const ended = await Promise.race([over, new Promise((done) => setTimeout(() => done("timeout"), limit))]);
if (ended === "timeout") try { process.kill(-main.pid); } catch { /* already gone */ }
peer?.kill();
if (shop) {
  shop.close();
  const said = dodo.asked.map((a) => a.url.split("/").pop()).join();
  verdict("pretend-dodo", said === "activate,activate,deactivate" && dodo.used === 1 && dodo.asked[1].name === "Mac" && dodo.asked[2].license_key_instance_id === "lki_test", `asked ${said}; ${dodo.used} computer in use at the end`);
}
await new Promise((done) => setTimeout(done, 800));

let report;
try { report = JSON.parse(fs.readFileSync(at("report.json"), "utf8")); } catch { report = { steps: [], errors: [`The app ended without a report (${ended}).`] }; }
if (peerOn && report.steps.some((s) => s.name.startsWith("Send files"))) {
  const got = Object.values(tree(received)), sent = Object.entries(start.home).filter(([rel]) => /^Downloads\/[^/]+$/.test(rel)).map(([, hash]) => hash);
  verdict("sending", got.length > 0 && sent.every((hash) => got.includes(hash)), `${got.length} files arrived on the other computer, ${sent.filter((hash) => got.includes(hash)).length} of ${sent.length} identical`);
}
const failed = [...report.steps.filter((s) => s.status === "fail"), ...disk.filter((d) => !d.ok)];
fs.writeFileSync(at("result.json"), JSON.stringify({ at: new Date().toISOString(), seconds: Math.round((Date.now() - began) / 1000), ended, ...report, disk, log }, null, 1));
console.log(`\n${report.steps.length} steps and ${disk.length} disk checks in ${Math.round((Date.now() - began) / 1000)} s, ${failed.length} failed. ${report.errors.length} errors in the page.`);
report.errors.slice(0, 20).forEach((e) => console.log(`  page error: ${e}`));
if (args.includes("--times")) {
  console.log("\nWhat a person waits for (press to answer; up to 0.3 s of it is this script looking):");
  for (const w of report.waits ?? []) console.log(`  ${(w.ms / 1000).toFixed(1).padStart(6)} s  ${w.what}`);
  console.log("Backend calls (longest / middle / how many):");
  for (const [cmd, ms] of Object.entries(report.calls ?? {}).map(([cmd, ms]) => [cmd, [...ms].sort((a, b) => a - b)]).sort((a, b) => b[1].at(-1) - a[1].at(-1))) console.log(`  ${String(ms.at(-1)).padStart(6)} ms ${String(ms[ms.length >> 1]).padStart(6)} ms ${String(ms.length).padStart(4)}×  ${cmd}`);
}
console.log(`Details: ${at("result.json")}`);
process.exit(failed.length || report.errors.length ? 1 : 0);
