import { useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import type { AppError } from "@bindings/AppError";
import type { ConflictPolicy } from "@bindings/ConflictPolicy";
import type { DuplicateAction } from "@bindings/DuplicateAction";
import type { FileKind } from "@bindings/FileKind";
import type { GrantedFolder } from "@bindings/GrantedFolder";
import type { PathDisplayMode } from "@bindings/PathDisplayMode";
import type { Settings } from "@bindings/Settings";
import type { OverviewSummary } from "@bindings/OverviewSummary";
import { api } from "../backend/api";
import { BACKEND_CONTRACT_VERSION } from "../backend/bootstrap";
import { toAppError } from "../backend/call";
import { hasCommand } from "../backend/features";
import { JunkReminderGroup, ProtectedPathsGroup } from "../components/settings/ProtectedPaths";
import { takeRequestedSection } from "../components/settings/nav";
import { accessSummary, computerAccessSupported, coverage, homePickerTitle, useComputerAccess } from "../components/ComputerAccess";
import { useFileViewSize } from "../components/FileVisuals";
import { ago, plural, size } from "../components/clean/model";
import { SettingsActions } from "../components/SettingsActions";
import { UpdateSteps } from "../components/UpdateBanner";
import { checkForUpdates, installUpdate, useUpdates } from "../backend/updates";
import { useLicence } from "../backend/licence";
import { LicenceGroup } from "../components/settings/LicenceGroup";
import { PopMenu } from "../components/settings/PopMenu";
import { Keys, RetentionSelect, SettingRow, SettingsGroup, SettingsMore, Status, Switch, describedBy, hintId } from "../components/settings/SettingsControls";
import { SettingsLayout, SettingsSkeleton, type SettingsSectionDef } from "../components/settings/SettingsLayout";
import { ThemeCards } from "../components/settings/ThemeCards";
import { applyTheme, saveTheme } from "../data/themes";
import { CATEGORY_LABELS } from "../lib/categoryFiles";
import { errorDetail } from "../lib/duplicates";
import { modKey } from "../lib/format";
import { pickerButton } from "../lib/osWords";
import { changedBackendSettings } from "../lib/settingsPrefs";
import { kbpsToMegabytesPerSecond, megabytesPerSecondToKbps } from "../lib/transfers";
import { useApp } from "../state/AppContext";
import { Busy } from "../components/Busy";
import type { FileViewSize } from "../lib/categoryFiles";
import "../styles/design-settings.css";

const lines = (values?: string[]) => (values ?? []).join("\n");
// Keep a trailing empty line while typing so Enter starts a new entry; changedBackendSettings drops blanks before saving.
const parseLines = (text: string) => text.split("\n").map((line, index, all) => index === all.length - 1 ? line : line.trim()).filter((line, index, all) => line !== "" || index === all.length - 1);

type Section = "general" | "folders" | "appearance" | "scanning" | "transfers" | "licence" | "about";
const SECTIONS: SettingsSectionDef<Section>[] = [
  { id: "general", label: "General" },
  { id: "folders", label: "Folder access" },
  { id: "appearance", label: "Appearance" },
  { id: "scanning", label: "Scanning" },
  { id: "transfers", label: "Transfers" },
  { id: "licence", label: "Licence" },
  { id: "about", label: "About" },
];

const nameProblem = (name: string) => name.trim() ? null : "Enter a name for this computer.";

export function LiveSettings() {
  const { state, update, setSettingsGuard } = useApp();
  const mac = state.plat === "mac";
  const mod = modKey(state.plat);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [draft, setDraft] = useState<Settings | null>(null);
  const [savedTheme, setSavedTheme] = useState(state.theme);
  const [theme, setTheme] = useState(state.theme);
  const access = useComputerAccess();
  const folders = access.folders ?? [];
  const foldersLoaded = access.folders !== null;
  const [error, setError] = useState<AppError | null>(null);
  const [message, setMessage] = useState<{ type: "error" | "success"; text: string } | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState<"home" | "folder" | null>(null);
  const patch = settings && draft ? changedBackendSettings(settings, draft) : {};
  const updates = useUpdates();
  const licence = useLicence().status;
  const [upToDate, setUpToDate] = useState(false);
  // "You're on the latest version" fades out after 10 seconds.
  useEffect(() => {
    if (!upToDate) return;
    const timer = window.setTimeout(() => setUpToDate(false), 10_000);
    return () => window.clearTimeout(timer);
  }, [upToDate]);
  const [section, setSection] = useState<Section>("general");
  // Another screen can ask for a section (Settings stays mounted, so this runs whenever the page is shown).
  useEffect(() => { if (state.page === "settings") { const wanted = takeRequestedSection(); if (wanted) setSection(wanted); } }, [state.page]);
  // Success messages clear themselves; errors stay until the next change or save.
  useEffect(() => {
    if (message?.type !== "success") return;
    const timer = window.setTimeout(() => setMessage(null), 4000);
    return () => window.clearTimeout(timer);
  }, [message]);
  const [overview, setOverview] = useState<OverviewSummary | null>(null);
  const [savedView, saveView] = useFileViewSize();
  const [view, setView] = useState(savedView);
  // A theme shows on the whole app while it is being chosen; Discard brings the saved one back.
  useEffect(() => applyTheme(theme), [theme]);
  const canNudge = hasCommand(state.backend?.ping, "junk_index_status") && hasCommand(state.backend?.ping, "junk_nudge_set");
  const [savedNudge, setSavedNudge] = useState<boolean | null>(null);
  const [nudge, setNudge] = useState(false);
  useEffect(() => {
    if (!canNudge) return;
    api.junkIndexStatus().then(({ nudgeEnabled }) => { setSavedNudge(nudgeEnabled); setNudge(nudgeEnabled); }, (e: unknown) => setError(toAppError(e)));
  }, [canNudge]);
  useEffect(() => {
    // Settings stays mounted, so the totals are read again each time it opens.
    if (state.page !== "settings" || !hasCommand(state.backend?.ping, "overview_summary")) return;
    let active = true;
    api.overviewSummary().then((value) => { if (active) setOverview(value); })
      .catch((e: unknown) => console.error("Could not load the overview summary.", e));
    return () => { active = false; };
  }, [state.backend?.ping, state.page]);
  const dirty = Object.keys(patch).length > 0 || theme !== savedTheme || view !== savedView || (savedNudge !== null && nudge !== savedNudge);
  const nameError = draft ? nameProblem(draft.deviceName) : null;

  const load = async () => {
    setError(null);
    try {
      const next = await api.settingsGet();
      setSettings(next);
      setDraft(next);
      update((s) => { s.pathMode = next.pathDisplayMode; });
    } catch (e) {
      setError(toAppError(e));
    }
  };
  useEffect(() => { void load(); }, []);

  const change = (next: Partial<Settings>) => {
    setDraft((current) => current && { ...current, ...next });
    setError(null);
    setMessage(null);
    if (next.categoryExtensions) setFieldErrors((current) => Object.fromEntries(Object.entries(current).filter(([key]) => !key.startsWith("category-"))));
  };

  const save = async (): Promise<boolean> => {
    if (!settings || !draft || !dirty || busy) return false;
    if (nameError) {
      setSection("general");
      setMessage({ type: "error", text: "Computer name cannot be empty." });
      window.requestAnimationFrame(() => document.getElementById("device-name")?.focus());
      return false;
    }
    setBusy(true);
    setError(null);
    setMessage(null);
    let backendSaved = false;
    try {
      if (Object.keys(patch).length) {
        const next = await api.settingsSet(patch);
        setSettings(next);
        setDraft(next);
        update((s) => { s.pathMode = next.pathDisplayMode; });
        backendSaved = true;
      }
      if (savedNudge !== null && nudge !== savedNudge) {
        const { nudgeEnabled } = await api.junkNudgeSet({ enabled: nudge });
        setSavedNudge(nudgeEnabled);
        setNudge(nudgeEnabled);
        backendSaved = true;
      }
      if (view !== savedView) saveView(view);
      if (theme !== savedTheme) {
        saveTheme(theme);
        setSavedTheme(theme);
        update((s) => { s.theme = theme; });
      }
      setFieldErrors({});
      setMessage({ type: "success", text: patch.categoryExtensions ? "Settings saved. Rescan your folders to apply the new categories." : "Settings saved." });
      return true;
    } catch (e) {
      console.error("Could not save settings.", e);
      const error = toAppError(e);
      const extension = errorDetail(error, "extension");
      if (!backendSaved && extension) {
        // Point at the category whose field holds the rejected extension.
        const kind = (Object.keys(draft.categoryExtensions) as FileKind[]).find((key) => draft.categoryExtensions[key]?.some((value) => value.trim() === extension));
        if (kind) {
          setFieldErrors({ [`category-${kind}`]: `“${extension}” can’t be used: ${error.message}` });
          setSection("scanning");
        }
      }
      setMessage({
        type: "error",
        text: backendSaved
          ? "Some settings were saved, but not all of them. Try again."
          : error.code === "E_INTERNAL" ? "Could not save settings. Your changes are still pending."
            : extension ? `“${extension}” can’t be used as a category extension: ${error.message}` : error.message,
      });
      return false;
    } finally {
      setBusy(false);
    }
  };

  const discard = () => {
    setDraft(settings);
    setTheme(savedTheme);
    setView(savedView);
    setNudge(savedNudge ?? false);
    setError(null);
    setMessage(null);
    setFieldErrors({});
  };
  useLayoutEffect(() => { setSettingsGuard({ dirty, busy, save, discard }); });
  useLayoutEffect(() => () => { setSettingsGuard(null); }, [setSettingsGuard]);

  /** Folder access changes apply straight away; they are not part of the draft. */
  const grant = async (title: string, mode: "home" | "folder" = "folder") => {
    setBusy(true);
    setPicking(mode);
    setMessage(null);
    const before = new Set(folders.map((folder) => folder.id));
    const { folder } = await access.grant(title);
    setPicking(null);
    setBusy(false);
    if (folder) setMessage({ type: "success", text: before.has(folder.id) ? `${folder.displayName} already had access. Nothing changed.` : `FilePorter can now use ${folder.displayName}.` });
  };

  const revoke = async (folder: GrantedFolder) => {
    setBusy(true);
    setMessage(null);
    await access.revoke(folder.id);
    setBusy(false);
  };

  const restoreSuggestions = async () => {
    setBusy(true);
    setError(null);
    try {
      const { changed } = await api.suggestionsRestore({ all: true });
      setMessage({ type: "success", text: changed ? `${changed} dismissed ${changed === 1 ? "suggestion is" : "suggestions are"} back.` : "No suggestions were dismissed." });
    } catch (e) {
      setError(toAppError(e));
    } finally {
      setBusy(false);
    }
  };

  const checkUpdates = async () => { setUpToDate(await checkForUpdates() === null); };
  const startUpdate = async () => { if (await installUpdate() === "current") setUpToDate(true); };
  const trashLabel = state.backend?.capabilities.trashLabel ?? (mac ? "Trash" : "Recycle Bin");
  const scanning = state.liveScan.status === "scanning";

  const content = (): ReactNode => {
    if (!draft) return null;
    switch (section) {
      case "general": return <>
        <SettingsGroup>
          <SettingRow id="device-name" title="Computer name" error={nameError}>
            <input id="device-name" className="st-input" type="text" value={draft.deviceName} maxLength={63} disabled={busy} autoComplete="off" spellCheck={false}
              title="What nearby computers see when you share files" aria-invalid={!!nameError} aria-describedby={describedBy("device-name", false, nameError)} onChange={(e) => change({ deviceName: e.target.value })} />
          </SettingRow>
          <SettingRow id="conflict-policy" title="If a file name already exists">
            <PopMenu<ConflictPolicy> id="conflict-policy" label="If a file name already exists" value={draft.defaultConflictPolicy} disabled={busy} title="Used when organizing or moving files"
              options={[["keepBoth", "Keep both"], ["skip", "Skip the file"], ["replace", "Replace, ask first"]]} onChange={(value) => change({ defaultConflictPolicy: value })} />
          </SettingRow>
          <SettingRow id="history-retention" title="Keep undo history for" hint="After this, entries stay listed but can’t be undone">
            <RetentionSelect id="history-retention" value={draft.historyRetentionDays} disabled={busy} describedBy={hintId("history-retention")}
              onChange={(days) => change({ historyRetentionDays: Math.max(0, Math.round(days)) })} />
          </SettingRow>
        </SettingsGroup>
        <SettingsGroup title="What FilePorter has done for you">
          {overview ? <>
            <SettingRow title="Space freed"><span className="st-value">{overview.lifetime.bytesFreed == null ? "Unavailable" : size(overview.lifetime.bytesFreed)}</span></SettingRow>
            <SettingRow title="Duplicates removed"><span className="st-value">{overview.lifetime.duplicatesRemoved.toLocaleString()}</span></SettingRow>
            <SettingRow title="Files organized"><span className="st-value">{overview.lifetime.filesOrganised.toLocaleString()}</span></SettingRow>
          </> : <SettingRow title="Nothing yet" hint="Totals appear here once FilePorter has cleaned up or organized files" />}
        </SettingsGroup>
        {overview && <SettingsGroup title="At a glance">
          <SettingRow title="Last scan" hint={overview.latestScan ? `${overview.latestScan.folderName}, ${plural(overview.latestScan.filesScanned, "file")}` : undefined}>
            <span className="st-value" title={overview.latestScan ? new Date(overview.latestScan.finishedAt).toLocaleString() : undefined}>{overview.latestScan ? ago(overview.latestScan.finishedAt) : "No scan yet"}</span>
          </SettingRow>
          <SettingRow title="Paired computers">
            <span className="st-value">{overview.devices.paired ? `${overview.devices.online.toLocaleString()} of ${overview.devices.paired.toLocaleString()} online` : "None"}</span>
          </SettingRow>
          <SettingRow title="Folders FilePorter can use" hint={plural(overview.folders.length, "folder")}>
            <button type="button" className="btn st-btn" onClick={() => setSection("folders")}>Manage</button>
          </SettingRow>
          {overview.folders.filter((folder) => folder.available && folder.freeBytes !== undefined && folder.totalBytes).slice(0, 3).map((folder) =>
            <SettingRow key={folder.folderId} title={`Free space on ${folder.displayName}`}>
              <span className="st-value">{size(folder.freeBytes!)} of {size(folder.totalBytes!)}</span>
            </SettingRow>)}
        </SettingsGroup>}
      </>;

      case "folders": {
        const summary = accessSummary(access);
        const home = access.locations.find((location) => location.key === "home");
        const homeName = home?.path?.split(/[\\/]/).filter(Boolean).pop();
        const homeGranted = !!home?.path && summary.homeCovered;
        const missing = access.locations.filter((location) => location.key !== "home" && location.path && coverage(location, folders).state === "missing");
        return <>
          <SettingsGroup title="Allowed folders" hint="FilePorter can only look inside these. Changes apply right away. Removing one never deletes or moves any files.">
            {!foldersLoaded ? <SettingRow title={<Busy block={false}>Loading folders…</Busy>} />
              : !folders.length ? <SettingRow title="No folders yet" hint="Add a folder so FilePorter can scan, clean up and organize it" />
              : folders.map((folder) => (
                <SettingRow key={folder.id} title={folder.displayName} hintClassName="split"
                  hint={<><span className={folder.available ? "st-state" : "st-state warn"}>{folder.available ? "Allowed" : "Not reachable"}</span><span className="st-path" title={folder.path}>{folder.path}</span></>}>
                  <button type="button" className="btn st-btn" disabled={busy || scanning} title={scanning ? "Wait for the current scan to finish" : undefined}
                    aria-label={`Remove access to ${folder.displayName}`} onClick={() => { void revoke(folder); }}>Remove Access</button>
                </SettingRow>
              ))}
            {missing.map((location) => (
              <SettingRow key={location.key} title={location.label} hintClassName="split"
                hint={<><span className="st-state">Not allowed</span><span className="st-path" title={location.path ?? undefined}>{location.path}</span></>}>
                <button type="button" className="btn st-btn" disabled={busy} aria-label={`Allow access to ${location.label}`}
                  onClick={() => { void grant(`Choose your ${location.label} folder, then click ${pickerButton()}`); }}>Allow Access…</button>
              </SettingRow>
            ))}
            <div className="st-actions">
              <button type="button" className="btn st-btn" disabled={busy} onClick={() => { void grant("Choose a folder for FilePorter to work with"); }}>
                {picking === "folder" ? "Waiting for the picker…" : "Add a Folder…"}</button>
            </div>
          </SettingsGroup>
          <ProtectedPathsGroup active={state.page === "settings" && section === "folders"} />
          {canNudge && <JunkReminderGroup enabled={nudge} disabled={busy || savedNudge === null} onChange={(on) => { setNudge(on); setMessage(null); }} />}
          <SettingsGroup title="Computer permissions">
            <SettingRow title="Home folder"
              hint={picking === "home" && homeName ? mac ? `In the window that opened, click “${homeName}” under Locations, then click Open.` : `In the window that opened, go to ${home?.path}, then click ${pickerButton()}.`
                : homeGranted ? "Allowed. FilePorter can reach Desktop, Documents, Downloads and your other folders"
                : "Includes Desktop, Documents, Downloads, Pictures and your other folders in one step"}>
              {homeGranted ? null
                : <button type="button" className="btn st-btn" disabled={busy || !foldersLoaded} onClick={() => { void grant(homePickerTitle(home?.path), "home"); }}>
                  {picking === "home" ? "Waiting for the picker…" : "Allow…"}</button>}
            </SettingRow>
            <SettingRow title={mac ? "Full Disk Access" : "Controlled folder access"}
              hint={mac ? "Lets FilePorter see protected places like Mail and Library. Optional. Turn it on in System Settings, Privacy & Security."
                : "Windows Security can block changes in protected folders. If changes fail, allow FilePorter under Ransomware protection."}>
              <Status tone="mute">{computerAccessSupported(state.backend?.ping) ? "Managed by the system" : "Not checked by this version"}</Status>
            </SettingRow>
          </SettingsGroup>
        </>;
      }

      case "appearance": return <>
        <SettingsGroup title="Theme" hint="Shows right away. Save to keep it">
          <ThemeCards value={theme} disabled={busy || !settings} onChange={(next) => { setTheme(next); setMessage(null); }} />
        </SettingsGroup>
        <SettingsGroup>
          <SettingRow id="path-mode" title="Show file locations as"
            hint={draft.pathDisplayMode === "friendly" ? "Like Downloads › Work" : draft.pathDisplayMode === "short" ? (mac ? "Like …/Work/file" : "Like …\\Work\\file") : "Every folder, from the start of the disk"}>
            <PopMenu<PathDisplayMode> id="path-mode" label="Show file locations as" value={draft.pathDisplayMode} disabled={busy} describedBy={hintId("path-mode")}
              options={[["friendly", "Friendly labels"], ["short", "Shortened path"], ["full", "Full path"]]} onChange={(value) => change({ pathDisplayMode: value })} />
          </SettingRow>
          <SettingRow id="view-size" title="File view size" hint={view === "small" ? "One line for each file" : view === "large" ? "With a picture of each file" : "Name, folder, size and date"}>
            <PopMenu<FileViewSize> id="view-size" label="File view size" value={view} disabled={busy} describedBy={hintId("view-size")}
              options={[["small", "Small"], ["medium", "Medium"], ["large", "Large"]]} onChange={(size) => { setView(size); setMessage(null); }} />
          </SettingRow>
        </SettingsGroup>
      </>;

      case "scanning": return <>
        <SettingsGroup>
          <SettingRow id="watch-folders" title="Watch folders for changes">
            <Switch id="watch-folders" checked={draft.watchFolders} disabled={busy} onChange={(on) => change({ watchFolders: on })} />
          </SettingRow>
          <SettingRow id="duplicate-action" title="Remove duplicates by">
            <PopMenu<DuplicateAction> id="duplicate-action" label="Remove duplicates by" value={draft.defaultDuplicateAction} disabled={busy} title="The method offered first when you remove duplicates"
              options={[["trash", `Moving to the ${trashLabel}`], ["moveToReview", "Moving to a review folder"]]} onChange={(value) => change({ defaultDuplicateAction: value })} />
          </SettingRow>
          <SettingRow title="Dismissed suggestions" hint="Brings back the ones you chose Not Now for. Applies at once">
            <button type="button" className="btn st-btn" disabled={busy} onClick={() => { void restoreSuggestions(); }}>Show Again</button>
          </SettingRow>
        </SettingsGroup>
        <SettingRow id="dup-exclude-folders" title="Never check these folders" hint="One per line, inside a folder you’ve allowed, like code/archive. Duplicate checks skip them" stack>
          <textarea id="dup-exclude-folders" className="st-textarea" rows={3} disabled={busy} value={lines(draft.duplicateExclusions?.folders)} aria-describedby={hintId("dup-exclude-folders")}
            onChange={(e) => change({ duplicateExclusions: { folders: parseLines(e.target.value), patterns: draft.duplicateExclusions?.patterns ?? [] } })} />
        </SettingRow>
        <SettingRow id="dup-exclude-patterns" title="Never check these names" hint="One per line. Use * for any text, like *.tf or LICENSE" stack>
          <textarea id="dup-exclude-patterns" className="st-textarea" rows={3} disabled={busy} value={lines(draft.duplicateExclusions?.patterns)} aria-describedby={hintId("dup-exclude-patterns")}
            onChange={(e) => change({ duplicateExclusions: { folders: draft.duplicateExclusions?.folders ?? [], patterns: parseLines(e.target.value) } })} />
        </SettingRow>
        <SettingsMore title="File categories" hint="Add extensions to a category, separated by commas, like heic, raw. Applies from the next scan."
          show={`Show ${Object.keys(CATEGORY_LABELS).length - 1} Categories`} hide="Hide Categories" reveal={Object.keys(fieldErrors).length > 0}>
          {(Object.keys(CATEGORY_LABELS) as FileKind[]).filter((kind) => kind !== "other").map((kind) => {
            const id = `category-${kind}`;
            const problem = fieldErrors[id];
            return <SettingRow key={kind} id={id} title={CATEGORY_LABELS[kind]} error={problem}>
              <input id={id} className="st-input wide" type="text" disabled={busy} placeholder="Built-in extensions" autoComplete="off" spellCheck={false}
                aria-invalid={!!problem} aria-describedby={describedBy(id, false, problem)}
                value={(draft.categoryExtensions[kind] ?? []).join(", ")}
                onChange={(e) => {
                  const values = e.target.value.split(",").map((value) => value.trim().replace(/^\./, "").toLowerCase()).filter((value, index, all) => value || index === all.length - 1);
                  const next = { ...draft.categoryExtensions };
                  if (values.some(Boolean) || e.target.value.includes(",")) next[kind] = values; else delete next[kind];
                  change({ categoryExtensions: next });
                }} />
            </SettingRow>;
          })}
          <div className="st-actions">
            <button type="button" className="btn st-btn" disabled={busy || !Object.keys(draft.categoryExtensions).length} onClick={() => change({ categoryExtensions: {} })}>Reset to Built-in Categories</button>
          </div>
        </SettingsMore>
      </>;

      case "transfers": {
        const limit = draft.bandwidthLimitKbps ? kbpsToMegabytesPerSecond(draft.bandwidthLimitKbps) : "";
        return <>
          <SettingsGroup>
            <SettingRow id="discoverable" title="Visible to nearby computers" hint="When off, new pairing requests are refused. Paired computers can still send">
              <Switch id="discoverable" checked={draft.discoverable} disabled={busy} describedBy={hintId("discoverable")} onChange={(on) => change({ discoverable: on })} />
            </SettingRow>
            {state.backend?.capabilities.keepAwake && <SettingRow id="keep-awake" title="Stay awake during transfers" hint={mac ? "Closing the lid still puts the computer to sleep" : "Closing the lid or pressing the power button still sleeps the computer"}>
              <Switch id="keep-awake" checked={draft.keepAwakeDuringTransfers} disabled={busy} describedBy={hintId("keep-awake")} onChange={(on) => change({ keepAwakeDuringTransfers: on })} />
            </SettingRow>}
            <SettingRow id="upload-limit" title="Upload speed limit" hint="In MB/s. Leave empty for no limit">
              <input id="upload-limit" className="st-input num" type="number" inputMode="decimal" min={0} step={0.5} placeholder="None" disabled={busy}
                aria-describedby={hintId("upload-limit")} value={limit}
                onChange={(e) => change({ bandwidthLimitKbps: megabytesPerSecondToKbps(Math.max(0, Number(e.target.value) || 0)) })} />
            </SettingRow>
            <SettingRow id="receive-folder" title="Save received files to">
              <PopMenu id="receive-folder" label="Save received files to" value={draft.defaultReceiveFolderId ?? ""} disabled={busy || !foldersLoaded} title="Choose one of the folders you’ve allowed"
                options={[["", "Downloads"], ...folders.filter((folder) => folder.available || folder.id === draft.defaultReceiveFolderId).map((folder) => [folder.id, folder.displayName] as const)]}
                onChange={(value) => change({ defaultReceiveFolderId: value || undefined })} />
            </SettingRow>
          </SettingsGroup>
        </>;
      }

      case "licence":
        return licence && <LicenceGroup licence={licence} onMessage={setMessage} />;

      case "about": {
        const backend = state.backend;
        const caps = backend?.capabilities;
        const ping = backend?.ping;
        const contractOk = ping?.contractVersion === BACKEND_CONTRACT_VERSION;
        const yes = (on?: boolean) => <Status tone={on ? "ok" : "mute"}>{on ? "Yes" : "No"}</Status>;
        const system = ping ? (/mac|windows|linux/i.test(ping.osVersion) ? ping.osVersion : `${ping.os === "macos" ? "macOS" : ping.os === "windows" ? "Windows" : ping.os} ${ping.osVersion}`) : null;
        const diagnostics = {
          app: ping?.appVersion, build: import.meta.env.DEV ? "development" : "release", frontendContract: BACKEND_CONTRACT_VERSION,
          backendContract: ping?.contractVersion, protocol: ping?.protocolVersion, os: ping?.os, osVersion: ping?.osVersion,
          database: ping?.dbReady ? "ready" : "not ready", commands: ping?.commands?.length ?? 0, capabilities: caps,
          update: updates.update ?? null, lastUpdateCheck: updates.lastChecked?.toISOString() ?? null,
        };
        const updateHint = updates.installing ? <UpdateSteps progress={updates.progress} />
          : updates.failed ? <span className="update-failed">{updates.failed}</span>
          : updates.checking ? "Asking the download server for a newer version."
          : updates.update ? (updates.update.notes ?? `You have ${updates.update.currentVersion}. Updates are signed and checked before installing; FilePorter restarts to finish.`)
          : updates.error ?? (upToDate ? "You’re on the latest version."
            : import.meta.env.DEV ? "Development builds don’t update themselves. Installed releases check at launch and daily."
            : `Checked at launch and once a day. Last checked: ${updates.lastChecked ? updates.lastChecked.toLocaleString() : "not yet in this session"}.`);
        return <>
          <SettingsGroup>
            <SettingRow title={ping?.appVersion ? `FilePorter ${ping.appVersion}` : "FilePorter"} hint={`${import.meta.env.DEV ? "Development build" : "Release build"}${system ? `, ${system}` : ""}`} />
            <SettingRow title={updates.installing && updates.update ? `Updating to version ${updates.update.version}` : updates.update ? `Version ${updates.update.version} is available` : "Updates"} hint={updateHint}>
              {!updates.supported ? <Status tone="mute">Not available in this version</Status>
                : updates.update ? <button type="button" className="btn pri st-btn" disabled={updates.installing} onClick={() => { void startUpdate(); }}>{updates.installing ? "Updating…" : updates.failed ? "Try Again" : "Update Now"}</button>
                : <button type="button" className="btn st-btn" disabled={updates.checking} onClick={() => { void checkUpdates(); }}>{updates.checking ? "Checking…" : "Check for Updates"}</button>}
            </SettingRow>
            <SettingRow title="Diagnostics" hint="For support requests. Versions and capabilities only, no file names or paths">
              <button type="button" className="btn st-btn" aria-label="Copy diagnostics" onClick={() => {
                navigator.clipboard.writeText(JSON.stringify(diagnostics, null, 2))
                  .then(() => setMessage({ type: "success", text: "Diagnostics copied. Paste them into a bug report." }))
                  .catch(() => setMessage({ type: "error", text: "Couldn’t copy diagnostics." }));
              }}>Copy</button>
            </SettingRow>
          </SettingsGroup>
          <SettingsGroup title="Keyboard shortcuts">
            <SettingRow title="Settings"><Keys keys={[mod, ","]} /></SettingRow>
            <SettingRow title="Choose a folder"><Keys keys={[mod, "O"]} /></SettingRow>
            <SettingRow title="Search"><Keys keys={[mod, "F"]} /></SettingRow>
            <SettingRow title="Undo the latest action"><Keys keys={[mod, "Z"]} /></SettingRow>
            <SettingRow title="Clean or remove the selection" hint="Always asks before anything is removed"><Keys keys={[mod, "Delete"]} /></SettingRow>
            <SettingRow title="Make everything larger or smaller"><Keys keys={[mod, "+"]} /><Keys keys={[mod, "−"]} /></SettingRow>
            <SettingRow title="Close Settings or a dialog"><Keys keys={["Esc"]} /></SettingRow>
          </SettingsGroup>
          <SettingsMore title="System details">
            {!ping ? <SettingRow title="Backend" hint={state.backendError ?? "Connecting…"} />
              : <>
                <SettingRow title="Backend contract" hint={contractOk ? "Matches this app" : `This app expects ${BACKEND_CONTRACT_VERSION}`}>
                  <span className="st-value quiet">{ping.contractVersion}</span>{contractOk ? <Status tone="ok">Matches</Status> : <Status tone="warn">Different</Status>}
                </SettingRow>
                <SettingRow title="Sharing protocol"><span className="st-value quiet">v{ping.protocolVersion}</span></SettingRow>
                <SettingRow title="Database">{ping.dbReady ? <Status tone="ok">Ready</Status> : <Status tone="err">Not ready</Status>}</SettingRow>
                <SettingRow title="Commands available"><span className="st-value quiet">{ping.commands?.length ?? "Not reported (older backend)"}</span></SettingRow>
              </>}
            {caps && <>
              <SettingRow title="Removed files go to" hint={caps.trash ? `Can be put back from the ${caps.trashLabel}` : undefined}>
                <span className="st-value quiet">{caps.trash ? caps.trashLabel : "Not available"}</span>{caps.trash && yes(caps.trashUndo)}
              </SettingRow>
              <SettingRow title="Show files in"><span className="st-value quiet">{caps.fileManagerLabel}</span></SettingRow>
              <SettingRow title="Find nearby computers">{yes(caps.lanDiscovery)}</SettingRow>
              <SettingRow title="Watch folders for changes">{yes(caps.folderMonitoring)}</SettingRow>
              <SettingRow title="Resume interrupted transfers">{yes(caps.resumableTransfers)}</SettingRow>
              <SettingRow title="Stay awake during transfers">{yes(caps.keepAwake)}</SettingRow>
              <SettingRow title="Long file paths">{yes(caps.longPaths)}</SettingRow>
            </>}
          </SettingsMore>
        </>;
      }
    }
  };

  const failure = error ?? access.error;
  const banners = <>
    {message && <div className={`banner ${message.type === "error" ? "err" : "ok"}`} role={message.type === "error" ? "alert" : "status"}>{message.text}</div>}
    {failure && <div className="banner err" role="alert">
      <span>{failure.code === "E_INTERNAL" ? "Something went wrong. Please try again." : failure.message}</span>
      {!draft && error?.retryable ? <button type="button" className="btn st-btn" onClick={() => { void load(); }}>Try Again</button>
        : !error && <button type="button" className="btn st-btn" onClick={() => access.setError(null)}>Dismiss</button>}
    </div>}
    {!draft && !error && <p className="sr" role="status">Loading settings…</p>}
  </>;

  return (
    <SettingsLayout theme={theme} sub="Choose how FilePorter works on this computer. Changes count once you save them."
      sections={licence ? SECTIONS : SECTIONS.filter((item) => item.id !== "licence")} section={section} onSection={setSection} banners={banners}
      footer={<SettingsActions dirty={dirty} busy={busy} problem={nameError ? "Enter a computer name to save" : null} onSave={() => { void save(); }} onDiscard={discard} />}>
      {draft ? content() : error ? <p className="st-note-muted">Settings couldn’t be loaded. Your saved settings haven’t changed.</p> : <SettingsSkeleton />}
    </SettingsLayout>
  );
}
