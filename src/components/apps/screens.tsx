import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import { ChevronLeft } from "lucide-react";
import type { JunkHandling } from "@bindings/JunkHandling";
import type { SampleApp } from "../../data/apps";
import { cx } from "../../lib/cx";
import { binName, fmt, sum } from "../../lib/format";
import { useApp } from "../../state/AppContext";
import type { Platform } from "../../types";
import { AppIcon, plural, removesApp, removesOf, reviewOf, Ring, type Mark } from "./parts";
import { closeRemoval, shares, stopRemoval, undoRemoval, useRemoval, type AppOutcome, type RemoveResult } from "./removal";

const count = (n: number) => plural(n, "app");
const nameList = (names: string[]) => names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
/** "Remove 2 apps", or "Remove files of Xcode" when none of the apps themselves is going. */
export const whatGoes = (apps: SampleApp[], chk: Record<string, boolean>) => {
  const whole = apps.filter((a) => removesApp(a, chk)).length;
  return whole ? count(whole) : `files of ${apps.length === 1 ? apps[0].name : count(apps.length)}`;
};

let screenLeft = false;
/** True once after one of these screens closed: its buttons are gone, so the list has to pick up the focus. */
export const tookFocus = () => { const was = screenLeft; screenLeft = false; return was; };

/**
 * Focus starts on the title so a screen reader says where it is. Return presses the main button and Esc goes back one step.
 * Focus is left alone when it is somewhere else, for example in the Settings window.
 */
function useScreen(main: RefObject<HTMLButtonElement | null>, onBack?: () => void) {
  const { state } = useApp();
  const title = useRef<HTMLHeadingElement>(null);
  const keys = useRef({ onBack, active: true });
  keys.current = { onBack, active: state.page === "apps" };
  useEffect(() => {
    const at = document.activeElement;
    if (!at || at === document.body || at.closest("#content")) title.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat || e.isComposing || !keys.current.active || document.querySelector("dialog[open],.scrim.on,.pair-scrim")) return;
      if (e.key === "Escape" && keys.current.onBack) { e.preventDefault(); keys.current.onBack(); }
      if (e.key === "Enter" && document.activeElement === title.current && main.current && !main.current.disabled) { e.preventDefault(); main.current.click(); }
    };
    document.addEventListener("keydown", onKey);
    return () => { screenLeft = true; document.removeEventListener("keydown", onKey); };
  }, [main]);
  return title;
}

function Screen({ title, titleRef, sub, mark, onBack, head, children, foot }: {
  title: string; titleRef: RefObject<HTMLHeadingElement | null>; sub?: ReactNode; mark?: Mark; onBack?: () => void;
  /** Extra part under the line below the title, such as the progress bar. */
  head?: ReactNode; children: ReactNode; foot: ReactNode;
}) {
  return (
    <section className="apps-page apps-screen" aria-labelledby="apps-title">
      <header className="apps-head">
        {onBack && <button type="button" className="apps-back" onClick={onBack}><ChevronLeft size={18} strokeWidth={2.4} aria-hidden="true" />Apps</button>}
        <div className="apps-titlerow">
          {mark && <Ring mark={mark} size={56} />}
          <h1 id="apps-title" ref={titleRef} tabIndex={-1} className={cx(title.length > 24 ? "t44" : title.length > 15 && "t50")}>{title}</h1>
        </div>
        {sub && <p>{sub}</p>}
        {head}
      </header>
      <div className="apps-scroll">{children}</div>
      <div className="apps-foot">{foot}</div>
    </section>
  );
}

/** What the backend says it would do, checked before the button is enabled. */
export interface RemoveCheck {
  status: "loading" | "ready" | "error";
  /** Bytes that would really move; apps that are open are left out. */
  bytes: number;
  /** Ids of chosen apps that are open right now and will be skipped. */
  open: string[];
  /** Chosen files FilePorter isn't able to move, by app id. */
  left: Record<string, number>;
  error?: string;
  onRecheck: () => void;
}

/** "Remove 2 apps?": what goes, where it goes, and anything to know first. Nothing changes before the button is pressed. */
export function AskScreen({ apps, chk, plat, check, handling, onHandling, onConfirm, onBack }: {
  apps: SampleApp[]; chk: Record<string, boolean>; plat: Platform; check: RemoveCheck;
  handling: JunkHandling; onHandling: (handling: JunkHandling) => void; onConfirm: () => void; onBack: () => void;
}) {
  const main = useRef<HTMLButtonElement>(null);
  const title = useScreen(main, onBack);
  const bin = binName(plat);
  const checking = check.status === "loading";
  const going = apps.filter((a) => !check.open.includes(a.id));
  const whole = going.filter((a) => removesApp(a, chk));
  const filesOnly = !apps.some((a) => removesApp(a, chk));
  const nothing = check.status === "ready" && !going.length;
  const kept = sum(apps.flatMap((a) => reviewOf(a, chk)));
  const dataGoes = apps.some((a) => a.files.some((f) => !f.ready && chk[f.key]));
  const extras = apps.some((a) => removesOf(a, chk).length > 1);
  const here = plat === "mac" ? "this Mac" : "this PC";
  const them = apps.length === 1 && !filesOnly ? "it" : "them";
  const names = (ids: string[]) => nameList(apps.filter((a) => ids.includes(a.id)).map((a) => a.name));
  const leftIds = Object.keys(check.left);
  const locked = whole.filter((a) => a.needsAdmin);
  // Windows: the app's own uninstaller removes it; only its other files are moved.
  const own = whole.filter((a) => a.uninstaller);
  const moves = going.some((a) => removesOf(a, chk).length > (removesApp(a, chk) && a.uninstaller ? 1 : 0));
  const amount = fmt(check.status === "ready" ? check.bytes : sum(going.flatMap((a) => removesOf(a, chk))));
  return (
    <Screen title={`Remove ${whatGoes(apps, chk)}?`} titleRef={title} onBack={onBack}
      sub={kept > 0 ? (dataGoes ? `Some settings and data stay on ${here}` : `Settings and data stay on ${here}`)
        : dataGoes ? "Their settings and leftover files go too" : filesOnly ? "Only their files go, the apps stay" : extras ? "Their leftover files go too" : undefined}
      foot={<>
        <div className="apps-btns">
          <button ref={main} type="button" className="btn pri" disabled={check.status !== "ready" || nothing} aria-busy={checking} onClick={onConfirm}>
            {checking ? "Checking…" : own.length ? `Remove ${plural(whole.length, "App")}, ${amount}` : `Move ${whole.length || "Files"} to ${handling === "reviewFolder" ? "Review Folder" : bin}, ${amount}`}
          </button>
          <button type="button" className="btn" onClick={onBack}>Cancel</button>
        </div>
        <div className="apps-foot-line" role="status">
          {checking ? "Checking what can be removed…"
            : check.status === "error" ? <span className="err">Couldn’t check what can be removed. {check.error}</span>
            : check.open.length ? <span className="warn">{names(check.open)} {check.open.length === 1 ? "is" : "are"} open and can’t be removed until you quit {check.open.length === 1 ? "it" : "them"}.{!nothing && " The rest can go now."}</span>
            : `${apps.length === 1 ? `${apps[0].name} isn’t open.` : "None of these apps is open."} ${own.length ? `To get ${apps.length === 1 ? "it" : "an app"} back later, install it again.` : handling === "reviewFolder" ? `You can look through ${them} on your Desktop.` : `You can put ${them} back until you empty the ${bin}.`}`}
          {(check.status === "error" || check.open.length > 0) && <> <button type="button" className="apps-link" onClick={check.onRecheck}>Check Again</button></>}
        </div>
        {own.length > 0 && <p className="apps-foot-line">{own.length === 1 ? `${own[0].name}’s own uninstaller removes it` : "Each app’s own uninstaller removes it"} and may ask you something.{moves && ` The other files go to ${handling === "reviewFolder" ? "a review folder" : `the ${bin}`}.`}</p>}
        {locked.length > 0 && own.length > 0 && <p className="apps-foot-line">Windows will ask for permission to remove {nameList(locked.map((a) => a.name))}.</p>}
        {locked.length > 0 && !own.length && (handling === "trash"
          ? <p className="apps-foot-line">macOS will ask for an administrator password to remove {nameList(locked.map((a) => a.name))}. FilePorter never sees it.</p>
          : <p className="apps-foot-line warn">{nameList(locked.map((a) => a.name))} can only go to the {bin}, not to a review folder.</p>)}
        {leftIds.length > 0 && <p className="apps-foot-line warn">Some files of {names(leftIds)} can’t be moved and will stay.</p>}
        {dataGoes && <p className="apps-foot-line warn">Settings and sign-in data will also be removed. You may need to sign in again if you reinstall.</p>}
        {kept > 0 && <p className="apps-foot-line">{fmt(kept)} of settings and sign-in data is kept.</p>}
      </>}>
      <ul className="apps-lines" aria-label={own.length ? "What will be removed" : `Moving to the ${handling === "reviewFolder" ? "review folder" : bin}`}>
        {apps.map((a) => {
          const open = check.open.includes(a.id), files = removesOf(a, chk);
          return (
            <li key={a.id}>
              <AppIcon name={a.name} color={a.color} icon={a.icon} />
              <span className="apps-row-text"><b>{a.name}</b>
                <span className={cx(open && "warn")}>{open ? "Open now, it will be skipped" : `${plural(files.length, "item")}${removesApp(a, chk) ? "" : ", the app stays"}`}</span></span>
              <span className="apps-line-fig">{fmt(sum(files))}</span>
            </li>
          );
        })}
      </ul>
      {(!own.length || moves) && <fieldset className="apps-where">
        <legend>{own.length ? "Where the other files go" : "Where they go"}</legend>
        {([["trash", `Move to the ${bin}`], ["reviewFolder", "Move to a review folder on the Desktop"]] as [JunkHandling, string][]).map(([id, label]) => (
          <label key={id}><input type="radio" name="apps-where" checked={handling === id} onChange={() => onHandling(id)} />{label}</label>
        ))}
      </fieldset>}
    </Screen>
  );
}

/** One line per app while it works. */
export function RunScreen() {
  const run = useRemoval();
  const main = useRef<HTMLButtonElement>(null);
  const title = useScreen(main);
  if (!run || run.stage !== "running") return null;
  const { lines, progress, stopping } = run;
  const total = lines.reduce((t, l) => t + l.items, 0);
  const pct = progress && total ? Math.min(100, Math.round((progress.done / total) * 100)) : null;
  const share = shares(run);
  const password = run.handling === "trash" && lines.some(({ app }) => app.needsAdmin && removesApp(app, run.chk));
  const own = lines.some(({ app }) => app.uninstaller && removesApp(app, run.chk));
  const now = share.findIndex((s) => s < 1);
  const state = (i: number) => progress?.checking ? "Checking"
    : share[i] === 1 ? (progress?.clean ? "Done" : "Checking")
    // Without a count from the backend nothing says which app it is on.
    : !progress || i === now ? "Working" : "Waiting";
  return (
    <Screen title={`Removing ${whatGoes(lines.map((l) => l.app), run.chk)}`} titleRef={title}
      sub={progress?.checking ? "Checking what was removed" : stopping ? "Stopping after the current item" : run.stop ? "You can stop at any time" : "Please keep FilePorter open"}
      head={<div className="apps-pct">
        <div className={cx("bar", pct === null && "indeterminate")} role="progressbar" aria-label="Removing apps" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct ?? undefined}><i style={pct === null ? undefined : { width: `${pct}%` }} /></div>
        {pct !== null && <span aria-hidden="true">{pct}%</span>}
      </div>}
      foot={<>
        {run.stop && <div className="apps-btns"><button type="button" className="btn" disabled={stopping || progress?.checking} onClick={stopRemoval}>{stopping ? "Stopping…" : "Stop"}</button></div>}
        {own && <p className="apps-foot-line">If Windows asks for permission, or an uninstaller asks something, answer it to go on.</p>}
        {password && !own && <p className="apps-foot-line">If macOS asks for a password or to allow Finder, answer it to go on.</p>}
        <p className="apps-foot-line">You can use the other tabs meanwhile.</p>
      </>}>
      <ul className="apps-lines">
        {lines.map(({ app }, i) => (
          <li key={app.id}>
            <Ring share={share[i]} mark={share[i] === 1 && state(i) === "Done" ? "done" : undefined} />
            <span className="apps-row-text"><b>{app.name}</b></span>
            <span className="apps-line-fig">{state(i)}</span>
          </li>
        ))}
      </ul>
    </Screen>
  );
}

const MARK_OF: Record<AppOutcome["state"], Mark> = { removed: "done", files: "done", kept: "partial", unknown: "partial" };

/** Title, line under it and badge, saying only what is known to have happened. */
function headline(r: RemoveResult, where: string): { title: string; sub: string; mark: Mark } {
  const of = (state: AppOutcome["state"]) => r.apps.filter((a) => a.state === state);
  const removed = of("removed"), files = of("files"), kept = of("kept"), unknown = of("unknown");
  const wanted = r.apps.filter((a) => a.wanted);
  const complete = !kept.length && !unknown.length && !r.notes.length && !r.error && !r.apps.some((a) => a.note);
  const mark: Mark = complete ? "done" : "partial";
  const amount = fmt(r.freed);
  if (removed.length) {
    return {
      title: removed.length < wanted.length ? `Removed ${removed.length} of ${count(wanted.length)}` : `Removed ${count(removed.length)}`,
      sub: `Removed ${removed.length === 1 ? removed[0].name : count(removed.length)}${(r.moved ?? 0) > removed.length ? " and leftover files" : ""}${r.freed ? `, ${amount}` : ""}`,
      mark,
    };
  }
  if (r.error) return { title: r.untouched ? "Nothing was removed" : "Removal didn’t finish", sub: r.error, mark: "failed" };
  if (unknown.length) {
    return { title: "Couldn’t confirm the removal", sub: `${r.freed ? `${amount} moved ${where}, but` : ""} FilePorter couldn’t check which apps are gone`.trim(), mark };
  }
  if (files.length) {
    return { title: `Removed files of ${files.length === 1 ? files[0].name : count(files.length)}`, sub: `${amount} moved ${where}. ${files.length === 1 ? "The app itself stays" : "The apps themselves stay"}`, mark };
  }
  if (r.moved) {
    return { title: kept.length === 1 ? `${kept[0].name} wasn’t removed` : "No app was removed", sub: `Only ${plural(r.moved, "file")}, ${amount}, moved ${where}`, mark };
  }
  return { title: "Nothing was removed", sub: r.moved === 0 ? "No files were changed" : "FilePorter couldn’t check what was moved", mark: "failed" };
}

/** What happened to each app, with Undo where it is really possible. */
export function ResultScreen({ plat, installed, onRetry, onHistory, explain }: {
  plat: Platform;
  /** The apps installed now, to notice an undo made somewhere else. Null when unknown. */
  installed: SampleApp[] | null;
  onRetry: (ids: string[], chk: Record<string, boolean>) => void;
  onHistory: () => void;
  explain: (e: unknown) => string;
}) {
  const run = useRemoval();
  const main = useRef<HTMLButtonElement>(null);
  const title = useScreen(main, closeRemoval);
  const result = run?.stage === "result" ? run.result : null;
  if (!run || !result) return null;
  const { undone, undoing, undoError } = run;
  const bin = binName(plat);
  const where = run.handling === "reviewFolder" ? "to a review folder on your Desktop" : `to the ${bin}`;
  const removed = result.apps.filter((a) => a.state === "removed");
  // Put back from History while this was open.
  const elsewhere = !undone && !undoing && removed.length > 0 && !!installed && removed.every((o) => installed.some((a) => a.id === o.id));
  const again = result.apps.filter((a) => a.state === "kept").map((a) => a.id);
  const changed = result.freed > 0 || (result.moved ?? 0) > 0;
  const canUndo = result.undoable && !elsewhere && (!undone || undone.retry > 0);
  const canRetry = !undone && !elsewhere && again.length > 0;
  const uninstalled = result.uninstalled ?? 0;
  const files = result.freed - uninstalled;
  const own = uninstalled > 0;
  const reinstall = `To get ${removed.length === 1 ? removed[0].name : "an app"} back, install it again.`;

  const head = elsewhere ? { title: "Undone", sub: removed.length === 1 ? "The app is installed again" : "The apps are installed again", mark: "undone" as Mark }
    : undone ? (undone.restored > 0
      ? { title: undone.left ? "Partly undone" : "Undone", sub: undone.left ? `${plural(undone.restored, "item")} put back, ${undone.left} couldn’t be. Look in the ${bin}` : "Everything is back where it was", mark: (undone.left ? "partial" : "undone") as Mark }
      : { title: "Nothing could be put back", sub: undone.left ? `Look in the ${bin}` : "Everything was put back already", mark: "partial" as Mark })
    : headline(result, where);

  const line = (o: AppOutcome): { mark: Mark; fig: string; note?: string } => {
    const back = elsewhere || (undone && (undone.left ? undone.restored > 0 && o.state === "removed" && !!undone.back?.includes(o.id) : undone.restored > 0));
    const moved = o.state === "removed" || o.state === "files";
    if (moved && back) return { mark: "undone", fig: "Restored" };
    if (moved && undone) return { mark: "partial", fig: o.state === "removed" && undone.back && !undone.back.includes(o.id) ? "Not put back" : "" };
    return { mark: o.state === "removed" || o.state === "files" ? (o.note ? "partial" : "done") : result.error ? "failed" : MARK_OF[o.state], fig: o.bytes ? fmt(o.bytes) : "", note: o.note };
  };

  return (
    <Screen title={head.title} titleRef={title} sub={head.sub} mark={head.mark}
      foot={<>
        <div className="apps-btns">
          {canRetry
            ? <button ref={main} type="button" className="btn pri" disabled={undoing} onClick={() => onRetry(again, run.chk)}>Try Again…</button>
            : <button ref={main} type="button" className="btn pri" disabled={undoing} onClick={closeRemoval}>Done</button>}
          {canUndo && <button type="button" className="btn" disabled={undoing} aria-busy={undoing} onClick={() => { void undoRemoval(explain); }}>{undoing ? "Putting Back…" : "Undo"}</button>}
          {canRetry ? <button type="button" className="btn" disabled={undoing} onClick={closeRemoval}>Done</button>
            : changed && <button type="button" className="btn" disabled={undoing} onClick={onHistory}>View in History</button>}
        </div>
        {undoError && <p className="apps-foot-line err" role="alert">Couldn’t put {removed.length === 1 ? "the app" : "the files"} back. {undoError}</p>}
        {!undone && !elsewhere && <>
          {changed && (
            <p className="apps-foot-line">
              {files > 0 || !own ? `${fmt(files)} moved ${where}.` : ""}{files > 0 && !result.undoable && ` ${run.handling === "reviewFolder" ? "You can find it there." : `Open the ${bin} to put it back.`}`}{own && ` ${reinstall}`}{result.keptData && " Settings and data were kept."}
            </p>
          )}
          {removed.length > 0 && result.error && <p className="apps-foot-line err" role="alert">{result.error}</p>}
          {result.notes.map((n) => <p key={n} className="apps-foot-line warn">{n}</p>)}
        </>}
      </>}>
      <ul className="apps-lines">
        {result.apps.map((o) => {
          const l = line(o);
          return (
            <li key={o.id}>
              <Ring mark={l.mark} />
              <span className="apps-row-text"><b>{o.name}</b>{l.note && <span className="warn">{l.note}</span>}</span>
              <span className="apps-line-fig">{l.fig}</span>
            </li>
          );
        })}
      </ul>
    </Screen>
  );
}
