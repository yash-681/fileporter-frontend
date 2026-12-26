// Settings → Folders: files and folders FilePorter must never clean, plus the optional "junk has piled up" reminder.
// Paths come from drag and drop or a pasted full path; the backend checks them and returns the whole list each time.
import { useEffect, useRef, useState } from "react";
import type { JunkIndexStatus } from "@bindings/JunkIndexStatus";
import type { ProtectedPaths } from "@bindings/ProtectedPaths";
import { api } from "../../backend/api";
import { isDesktop, toAppError } from "../../backend/call";
import { hasCommand } from "../../backend/features";
import { useApp } from "../../state/AppContext";
import { SettingRow, SettingsGroup, Switch } from "./SettingsControls";
import { Busy } from "../Busy";

/** The last part of a path, for the row title. The full path is always shown under it. */
const nameOf = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

/** Drops arrive in points on a Mac and in physical pixels on Windows. Asking the page what is there is right at any zoom. */
function inside(element: HTMLElement | null, position: { x: number; y: number }, mac: boolean) {
  const scale = mac ? 1 : window.devicePixelRatio;
  return !!element?.contains(document.elementFromPoint(position.x / scale, position.y / scale));
}

export function ProtectedPathsGroup({ active }: { active: boolean }) {
  const { state } = useApp();
  const ping = state.backend?.ping;
  const mac = ping?.os === "macos";
  const canPick = hasCommand(ping, "protected_paths_pick");
  const supported = hasCommand(ping, "protected_paths_list") && hasCommand(ping, "protected_paths_add") && hasCommand(ping, "protected_paths_remove");
  const [list, setList] = useState<ProtectedPaths | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [text, setText] = useState("");
  const [over, setOver] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!supported) return;
    api.protectedPathsList().then(setList, (e: unknown) => setError(toAppError(e).message));
  }, [supported]);

  const run = async (work: () => Promise<ProtectedPaths>) => {
    setBusy(true);
    setError(null);
    try { setList(await work()); return true; }
    catch (e) { setError(toAppError(e).message); return false; }
    finally { setBusy(false); }
  };
  // The backend opens the native picker and returns the whole list; closing it leaves `added` empty, which is not an error.
  const pick = async (kind: "folder" | "files") => {
    setBusy(true);
    setError(null);
    try { setList((await api.protectedPathsPick({ kind })).list); }
    catch (e) { setError(toAppError(e).message); }
    finally { setBusy(false); }
  };
  /** True when every path was accepted. */
  const add = async (paths: string[]) => { for (const path of paths) if (!(await run(() => api.protectedPathsAdd({ path })))) return false; return true; };

  // Drag a file or folder from Finder or File Explorer onto the list. Ignored unless this screen is the one showing.
  useEffect(() => {
    if (!supported || !active || !isDesktop()) return;
    let stop: (() => void) | undefined;
    let gone = false;
    import("@tauri-apps/api/webview").then(({ getCurrentWebview }) => getCurrentWebview().onDragDropEvent((event) => {
      const payload = event.payload;
      if (payload.type === "leave") { setOver(false); return; }
      const on = inside(box.current, payload.position, mac);
      if (payload.type === "drop") { setOver(false); if (on && payload.paths.length) void add(payload.paths); return; }
      setOver(on);
    })).then((unlisten) => { if (gone) unlisten(); else stop = unlisten; }, () => {});
    return () => { gone = true; stop?.(); };
  }, [supported, active, mac]);

  if (!supported) return null;
  const items = list?.items ?? [];
  const full = !!list && items.length >= list.limit;
  return <>
    <SettingsGroup title="Protected files and folders" hint="Never cleaned, moved or removed by FilePorter, including everything inside a protected folder. Applies to junk, leftover-app and system cleanups.">
      <div ref={box} className={over ? "st-drop over" : "st-drop"} aria-label="Protected files and folders">
        {!list && !error ? <SettingRow title={<Busy block={false}>Loading your protected list…</Busy>} />
          : !items.length ? <SettingRow title="Nothing is protected yet" hint="Add the folders you never want touched" />
          : items.map((entry) => <SettingRow key={entry.path} title={nameOf(entry.path)}
            hint={<><span className="st-path" title={entry.path}>{entry.path}</span>
              <span className={entry.exists ? "st-added" : "st-added warn"}>{entry.exists ? `Added ${new Date(entry.addedAt).toLocaleDateString()}` : `Not found, added ${new Date(entry.addedAt).toLocaleDateString()}`}</span></>}
            hintClassName="split">
            <button type="button" className="btn st-btn" disabled={busy} aria-label={`Stop protecting ${entry.path}`} onClick={() => { void run(() => api.protectedPathsRemove({ path: entry.path })); }}>Remove</button>
          </SettingRow>)}
        {canPick && <div className="st-actions">
          <button type="button" className="btn st-btn" aria-label="Add folder to the protected list" disabled={busy || full} onClick={() => { void pick("folder"); }}>Add Folder…</button>
          <button type="button" className="btn st-btn" aria-label="Add file to the protected list" disabled={busy || full} onClick={() => { void pick("files"); }}>Add File…</button>
        </div>}
        <form className="st-row st-protect-add" onSubmit={(event) => { event.preventDefault(); const path = text.trim(); if (path) void add([path]).then((done) => { if (done) setText(""); }); }}>
          <label className="sr" htmlFor="protect-path">Full path of a file or folder to protect</label>
          <input id="protect-path" className="st-input wide" type="text" value={text} disabled={busy || full} spellCheck={false} autoComplete="off"
            placeholder="Drop a file or folder here, or paste its full path" onChange={(event) => { setText(event.target.value); setError(null); }} />
          <button type="submit" className="btn st-btn" disabled={busy || full || !text.trim()}>Protect</button>
        </form>
      </div>
      {error && <p className="st-error" role="alert">{error}</p>}
      {full && <p className="st-note-muted">The list is full ({list?.limit.toLocaleString()}). Remove something to add more.</p>}
      <p className="st-note-muted">{mac ? "Built in: system folders and sensitive Library folders (Keychains, Messages, Mail, Safari…) are always protected and can't be removed."
        : "Built in: Windows and Program Files folders, saved passwords and security keys are always protected and can't be removed."}</p>
    </SettingsGroup>
  </>;
}

/** Off by default. A nudge is only a line on Clean; nothing is ever cleaned because of it. */
export function JunkReminderGroup() {
  const { state } = useApp();
  const ping = state.backend?.ping;
  const supported = hasCommand(ping, "junk_index_status") && hasCommand(ping, "junk_nudge_set");
  const [status, setStatus] = useState<JunkIndexStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!supported) return;
    api.junkIndexStatus().then(setStatus, (e: unknown) => setError(toAppError(e).message));
  }, [supported]);
  if (!supported) return null;
  const toggle = async (enabled: boolean) => {
    setBusy(true);
    setError(null);
    try { setStatus(await api.junkNudgeSet({ enabled })); } catch (e) { setError(toAppError(e).message); } finally { setBusy(false); }
  };
  return <SettingsGroup title="Reminders">
    <SettingRow id="junk-nudge" title="Remind me when junk piles up" hint="Shows a quiet line on Clean. FilePorter never cleans anything on its own" error={error}>
      <Switch id="junk-nudge" checked={!!status?.nudgeEnabled} disabled={busy || !status} label="Remind me when junk piles up" onChange={(on) => { void toggle(on); }} />
    </SettingRow>
  </SettingsGroup>;
}
