import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowDownWideNarrow, ArrowUpNarrowWide, Search, X } from "lucide-react";
import { AppRow } from "../components/apps/AppRow";
import { AppsBrain } from "../components/apps/AppsBrain";
import { LiveAsk } from "../components/apps/LiveAsk";
import { loadApps, openApps, useAppsLoad } from "../components/apps/liveApps";
import { plural, removesApp, removesOf, reviewOf } from "../components/apps/parts";
import { closeRemoval, startRemoval, useRemovalStage } from "../components/apps/removal";
import { AskScreen, ResultScreen, RunScreen, tookFocus } from "../components/apps/screens";
import { StartupList, logIn } from "../components/apps/StartupList";
import { setAppsState, useAppsState, type AppsSort, type AppsState, type AppsView } from "../components/apps/store";
import { SAMPLE_STARTUP, sampleApps, type SampleApp } from "../data/apps";
import type { JunkHandling } from "@bindings/JunkHandling";
import { toAppError } from "../backend/call";
import { hasCommand } from "../backend/features";
import type { Platform } from "../types";
import { binName, fmt, sum } from "../lib/format";
import { useRemoveShortcut } from "../lib/removeShortcut";
import { useApp } from "../state/AppContext";
import type { PageDef } from "../types";
import "../styles/apps.css";

const SORTS: [AppsSort, string, string][] = [
  ["size", "App size", "Biggest first"],
  ["name", "Name", "A to Z"],
  ["used", "Last used", "Longest ago first"],
  ["installed", "Installed", "Newest first"],
];

const compare: Record<AppsSort, (a: SampleApp, b: SampleApp) => number> = {
  size: (a, b) => b.size - a.size,
  name: (a, b) => a.name.localeCompare(b.name),
  // Unknown dates sort last.
  used: (a, b) => (b.usedDaysAgo ?? -1) - (a.usedDaysAgo ?? -1),
  installed: (a, b) => (a.installedDaysAgo ?? Infinity) - (b.installedDaysAgo ?? Infinity),
};

const NONE: Record<string, boolean> = {};
const set = (recipe: (s: AppsState) => Partial<AppsState>) => setAppsState((s) => ({ ...s, ...recipe(s) }));

function Heading({ children }: { children?: ReactNode }) {
  return (
    <header className="apps-head">
      <div>
        <h1 tabIndex={-1} id="apps-title">Apps</h1>
        <p>Remove apps along with the files they leave behind</p>
      </div>
      {children}
    </header>
  );
}

interface PaneProps {
  apps: SampleApp[];
  plat: Platform;
  /** The Uninstall/Startup switch only exists in the browser prototype: there is no backend for startup items. */
  startup?: boolean;
  emptyText: string;
  /** Small note under the list (for example how many system apps are left out). */
  note?: ReactNode;
  /** Remove was pressed: ask about the chosen apps. */
  onRemove: (asked: Asked) => void;
}

/** The apps the confirmation is about, with their ticked files as they were when Remove was pressed. */
interface Asked { apps: SampleApp[]; chk: Record<string, boolean> }

/** Where the list was scrolled to, so Cancel comes back to the same place. */
let listTop = 0;

/** The Apps page itself: search, sort, selection and the Remove bar, on whatever list it is given. */
function AppsPane({ apps: installed, plat, startup, emptyText, note, onRemove }: PaneProps) {
  const { toast } = useApp();
  const s = useAppsState();
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const view = startup ? s.view : "uninstall";
  const q = s.q.trim().toLowerCase();
  const shown = installed
    .filter((a) => !q || a.name.toLowerCase().includes(q))
    .sort((a, b) => s.dir * compare[s.sort](a, b));
  const selected = s.sel.map((id) => installed.find((a) => a.id === id)).filter((a): a is SampleApp => !!a);
  const total = sum(selected.flatMap((a) => removesOf(a, s.chk)));
  const whole = selected.filter((a) => removesApp(a, s.chk)).length;
  const dataLeft = selected.some((a) => reviewOf(a, s.chk).length > 0);

  const toggleSelect = useCallback((app: SampleApp) => set((p) => {
    const on = !p.sel.includes(app.id);
    if (on && app.running) return {};
    // Choosing an app always starts from its default ticks: "review first" files stay until they are ticked by hand.
    const chk = { ...p.chk, ...Object.fromEntries(app.files.map((f) => [f.key, on && f.ready])) };
    return on ? { sel: [...p.sel, app.id], chk, open: { ...p.open, [app.id]: true } } : { sel: p.sel.filter((id) => id !== app.id), chk };
  }), []);
  const toggleOpen = useCallback((app: SampleApp) => set((p) => ({ open: { ...p.open, [app.id]: !p.open[app.id] } })), []);
  const toggleFile = useCallback((app: SampleApp, key: string) => set((p) => {
    const chk = { ...p.chk, [key]: !p.chk[key] };
    // Nothing left to remove: the app is no longer selected.
    if (!app.files.some((f) => chk[f.key])) return { chk, sel: p.sel.filter((id) => id !== app.id) };
    return { chk };
  }), []);

  const toggleData = () => set((p) => {
    const chk = { ...p.chk };
    selected.forEach((a) => a.files.forEach((f) => { if (!f.ready) chk[f.key] = dataLeft; }));
    return { chk };
  });
  const clearSelection = () => set(() => ({ sel: [], chk: {} }));
  const askRemove = () => { if (selected.length) onRemove({ apps: selected, chk: s.chk }); };
  useRemoveShortcut(() => { if (view === "uninstall") askRemove(); });

  // The list can change under the selection (an app was opened or uninstalled elsewhere).
  useEffect(() => {
    const ids = new Set(installed.filter((a) => !a.running).map((a) => a.id));
    if (s.sel.some((id) => !ids.has(id))) set((p) => ({ sel: p.sel.filter((id) => ids.has(id)) }));
  }, [installed, s.sel]);

  // Back from the confirmation or a result: same place in the list, and focus stays on the page.
  useEffect(() => {
    if (listRef.current) listRef.current.scrollTop = listTop;
    if (tookFocus() && document.activeElement === document.body) {
      (document.querySelector<HTMLElement>(".apps-remove:not(:disabled)") ?? document.getElementById("apps-title"))?.focus({ preventScroll: true });
    }
  }, []);

  const setView = (view: AppsView) => set(() => ({ view }));
  const sortLabel = SORTS.find(([k]) => k === s.sort)!;
  const reversed = s.dir === -1;

  const seg = startup && (
    <div className="seg apps-seg" role="group" aria-label="Apps view">
      {([["uninstall", "Uninstall"], ["startup", "Startup"]] as [AppsView, string][]).map(([k, l]) => (
        <button key={k} type="button" className={view === k ? "on" : ""} aria-pressed={view === k} onClick={() => setView(k)}>{l}</button>
      ))}
    </div>
  );

  return (
    <section className="apps-page" aria-labelledby="apps-title">
      <Heading>{seg}</Heading>

      {view === "startup" ? (
        <StartupList items={SAMPLE_STARTUP} on={s.startup} plat={plat} onToggle={(item) => {
          const next = !s.startup[item.id];
          set((p) => ({ startup: { ...p.startup, [item.id]: next } }));
          toast(`${item.name} ${next ? "will open" : "won’t open"} when you ${logIn(plat)}`);
        }} />
      ) : (
        <>
          <div className="apps-tools">
            <label className="apps-search">
              <Search size={18} aria-hidden="true" />
              <input ref={searchRef} type="search" value={s.q} placeholder={`Search ${plural(installed.length, "app")}`} aria-label="Search apps"
                onChange={(e) => set(() => ({ q: e.target.value }))} />
              {s.q && (
                <button type="button" className="apps-search-clear" aria-label="Clear search"
                  onClick={() => { set(() => ({ q: "" })); searchRef.current?.focus(); }}>
                  <X size={14} aria-hidden="true" />
                </button>
              )}
            </label>
            <label className="apps-sort">
              <span className="sr">Sort by</span>
              <select value={s.sort} onChange={(e) => set(() => ({ sort: e.target.value as AppsSort, dir: 1 }))}>
                {SORTS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </select>
            </label>
            <button type="button" className="btn sm apps-dir" onClick={() => set((p) => ({ dir: p.dir === 1 ? -1 : 1 }))}
              aria-label={`Sort order: ${reversed ? "reversed" : sortLabel[2]}. Change order`} title="Change order">
              {reversed ? <ArrowUpNarrowWide size={15} aria-hidden="true" /> : <ArrowDownWideNarrow size={15} aria-hidden="true" />}
            </button>
          </div>

          <div className="apps-scroll" ref={listRef} onScroll={(e) => { listTop = e.currentTarget.scrollTop; }}>
            <div className="apps-sectionhead">
              <h2>Installed apps</h2>
              <span className="apps-total">{plural(installed.length, "app")}, {fmt(sum(installed))}</span>
            </div>

            {!installed.length ? (
              <div className="apps-empty">
                <b>No apps to show</b>
                <span>{emptyText}</span>
              </div>
            ) : !shown.length ? (
              <div className="apps-empty" role="status">
                <b>No apps match</b>
                <span>Nothing is called “{s.q.trim()}”. Try a different name.</span>
                <button type="button" className="btn" onClick={() => { set(() => ({ q: "" })); searchRef.current?.focus(); }}>Clear Search</button>
              </div>
            ) : (
              <ul className="apps-list">
                {shown.map((a) => (
                  <AppRow key={a.id} app={a} selected={s.sel.includes(a.id)} open={!!s.open[a.id]} chk={s.sel.includes(a.id) ? s.chk : NONE}
                    onToggleOpen={toggleOpen} onToggleSelect={toggleSelect} onToggleFile={toggleFile} />
                ))}
              </ul>
            )}
          </div>

          <div className="apps-foot" role="region" aria-label="Selected apps">
            <div className="apps-btns">
              <button type="button" className="btn pri apps-remove" disabled={!selected.length} onClick={askRemove}>
                {!selected.length ? "Remove" : whole ? `Remove ${plural(whole, "App")}…` : "Remove Files…"}
              </button>
              {selected.length > 0 && <button type="button" className="btn" onClick={clearSelection}>Clear</button>}
            </div>
            {selected.length > 0 ? (
              <>
                <p className="apps-foot-line">{!whole ? `Only files of ${plural(selected.length, "app")}` : whole < selected.length ? `${plural(whole, "app")} and files of ${selected.length - whole} more` : plural(whole, "app")}, {fmt(total)}.</p>
                <p className="apps-foot-line">{dataLeft ? "Settings and data stay." : "Settings and data go too."}{" "}
                  <button type="button" className="apps-link" onClick={toggleData}>{dataLeft ? "Remove Data Too" : "Keep Data"}</button>
                </p>
              </>
            ) : (
              <p className="apps-foot-line">Tick an app to remove it.{note}</p>
            )}
          </div>
        </>
      )}
    </section>
  );
}

/** Browser prototype: the full Apps page on sample data. */
function AppsBody() {
  const { state: { plat }, go } = useApp();
  const s = useAppsState();
  const stage = useRemovalStage();
  const [asked, setAsked] = useState<Asked | null>(null);
  const [handling, setHandling] = useState<JunkHandling>("trash");
  const apps = useMemo(() => sampleApps(plat), [plat]);
  const installed = useMemo(() => apps.filter((a) => !s.gone[a.id]), [apps, s.gone]);

  const confirm = () => {
    if (!asked) return;
    const { apps: chosen, chk } = asked;
    const lines = chosen.map((app) => ({ app, items: removesOf(app, chk).length, bytes: sum(removesOf(app, chk)) }));
    const items = lines.reduce((t, l) => t + l.items, 0);
    const setGone = (on: boolean) => set((p) => ({ gone: { ...p.gone, ...Object.fromEntries(chosen.filter((a) => removesApp(a, chk)).map((a) => [a.id, on])) } }));
    startRemoval({
      lines, chk, handling,
      undo: async () => { setGone(false); return { restored: items, left: 0, retry: 0, back: chosen.map((a) => a.id) }; },
    }, async (report) => {
      for (let done = 0; done <= items; done++) {
        report({ done, clean: true, checking: false });
        await new Promise((r) => setTimeout(r, 160));
      }
      setGone(true);
      return {
        apps: lines.map(({ app, items: moved, bytes }) => ({ id: app.id, name: app.name, state: removesApp(app, chk) ? "removed" : "files", wanted: removesApp(app, chk), moved, bytes })),
        freed: sum(lines.map((l) => ({ size: l.bytes }))), moved: items, notes: [], undoable: true, opId: null, keptData: chosen.some((a) => reviewOf(a, chk).length > 0),
      };
    });
    setAsked(null);
  };

  return (
    <>
      <AppsBrain installed={installed} />
      {stage === "running" ? <RunScreen />
        : stage === "result" ? <ResultScreen plat={plat} installed={installed} onRetry={closeRemoval} onHistory={() => { closeRemoval(); go("history"); }} explain={() => ""} />
        : asked ? <AskScreen {...asked} plat={plat} handling={handling} onHandling={setHandling} onConfirm={confirm} onBack={() => setAsked(null)}
            check={{ status: "ready", bytes: sum(asked.apps.flatMap((a) => removesOf(a, asked.chk))), open: [], left: {}, onRecheck: () => {} }} />
        : <AppsPane apps={installed} plat={plat} startup emptyText={`Every app here has been moved to the ${binName(plat)}.`} onRemove={setAsked} />}
    </>
  );
}

const unavailable = (plat: Platform, title: string, body: string) => (
  <section className="apps-page" aria-labelledby="apps-title">
    <Heading />
    <div className="apps-unavailable" role="status">
      <b>{title}</b>
      <p>{body} Nothing on your {plat === "mac" ? "Mac" : "PC"} is checked or changed here.</p>
    </div>
  </section>
);

/** Desktop: the installed apps from the backend, removed through the same preview, apply and undo steps as junk clean-up. */
export function LiveApps() {
  const { state: { plat, backend }, go } = useApp();
  const supportedByBackend = hasCommand(backend?.ping, "apps_list");
  const icons = hasCommand(backend?.ping, "apps_icons");
  const load = useAppsLoad();
  const stage = useRemovalStage();
  const [asked, setAsked] = useState<Asked | null>(null);
  useEffect(() => { if (supportedByBackend) openApps(icons); }, [supportedByBackend, icons]);
  const installed = load.status === "ready" ? load.apps : null;

  const retry = (ids: string[], chk: Record<string, boolean>) => {
    closeRemoval();
    // Files that did go are no longer in the list, so only what is left is asked about again.
    const apps = (installed ?? []).filter((a) => ids.includes(a.id) && removesOf(a, chk).length);
    if (apps.length) setAsked({ apps, chk });
  };

  return (
    <>
      <AppsBrain installed={installed} />
      {stage === "running" ? <RunScreen />
        : stage === "result" ? <ResultScreen plat={plat} installed={installed} onRetry={retry} onHistory={() => { closeRemoval(); go("history"); }} explain={(e) => toAppError(e).message} />
        : asked ? <LiveAsk {...asked} plat={plat} onBack={() => setAsked(null)} onStarted={() => setAsked(null)} />
        : <LiveList supportedByBackend={supportedByBackend} icons={icons} onRemove={setAsked} />}
    </>
  );
}

function LiveList({ supportedByBackend, icons, onRemove }: { supportedByBackend: boolean; icons: boolean; onRemove: PaneProps["onRemove"] }) {
  const { state: { plat } } = useApp();
  const load = useAppsLoad();
  if (!supportedByBackend) {
    return unavailable(plat, "Removing apps isn’t available in this version yet",
      "Finding your installed apps and the files they leave behind needs a FilePorter update.");
  }
  if (load.status === "loading") {
    return (
      <section className="apps-page" aria-labelledby="apps-title">
        <Heading />
        <div className="apps-loading" role="status" aria-busy="true" aria-label="Finding your apps">
          <span className="sr">Finding your apps…</span>
          {[0, 1, 2, 3, 4].map((i) => <div key={i} className="apps-skel" aria-hidden="true" />)}
        </div>
      </section>
    );
  }
  if (load.status === "error") {
    return (
      <section className="apps-page" aria-labelledby="apps-title">
        <Heading />
        <div className="apps-empty" role="alert">
          <b>Couldn’t load your apps</b>
          <span>{load.error.message || "Something went wrong while looking for your apps."}</span>
          <button type="button" className="btn" onClick={() => { loadApps({ icons, quiet: false }).catch(() => {}); }}>Try Again</button>
        </div>
      </section>
    );
  }
  if (!load.supported) {
    return unavailable(plat, `Apps can’t be listed on this ${plat === "mac" ? "Mac" : "PC"} yet`,
      "FilePorter doesn’t support finding installed apps on this system.");
  }
  const hidden = load.hidden;
  return (
    <AppsPane apps={load.apps} plat={plat} emptyText="No apps were found that you can remove."
      note={hidden > 0 ? <> {plural(hidden, "system app")} {hidden === 1 ? "is" : "are"} not shown.</> : null}
      onRemove={onRemove} />
  );
}

export const appsPage: PageDef = {
  title: "Apps",
  sub: "Installed apps and the files they leave behind.",
  ownHeading: true,
  spec: {
    purpose: "Uninstall apps you no longer use, along with the files they leave behind, and choose what opens at login.",
    avail: [],
    flow: ["Select apps", "Review related files", "Confirm", "Move to the Trash", "Result with Undo"],
    cmds: [],
    states: ["list", "selected", "confirm", "removing", "partial failure", "no match", "startup"],
  },
  Body: AppsBody,
};
