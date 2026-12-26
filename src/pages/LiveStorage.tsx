import { useCallback, useEffect, useState } from "react";
import type { AppError } from "@bindings/AppError";
import type { FileKind } from "@bindings/FileKind";
import type { OverviewSummary } from "@bindings/OverviewSummary";
import type { SpaceInsightsSummary } from "@bindings/SpaceInsightsSummary";
import { api } from "../backend/api";
import { toAppError } from "../backend/call";
import { onBackendEvent } from "../backend/events";
import { hasCommand } from "../backend/features";
import { Busy } from "../components/Busy";
import { useComputerAccess } from "../components/ComputerAccess";
import { OrganizeHead } from "../components/ScopeGate";
import { InsightRows } from "../components/SpaceInsights";
import { useIndexedBreakdown } from "../components/StorageBreakdown";
import { Bar, Fact, VolumeList, useVolumeStorage } from "../components/VolumeStorage";
import { CATEGORY_LABELS } from "../lib/categoryFiles";
import { fmt } from "../lib/format";
import { withContextSort } from "../lib/navigation";
import { KIND_SQUARES } from "../components/organize/planText";
import { useApp } from "../state/AppContext";
import { useScope } from "../state/scope";
import { PlanScreen, PlanStatus, usePlanFlow } from "./LivePlan";

const KINDS = Object.keys(CATEGORY_LABELS) as FileKind[];
const many = (count: number, one: string) => `${count.toLocaleString()} ${count === 1 ? one : `${one}s`}`;
const names = (list: string[]) => list.length < 2 ? list.join("") : `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}`;

/** Organize → Storage: disk space, files by type, what FilePorter has done and known storage locations. */
export function LiveStorage() {
  const { go, state } = useApp();
  const ping = state.backend?.ping;
  const volumes = useVolumeStorage(ping);
  const access = useComputerAccess();
  const scope = useScope("cleanup");
  const [summary, setSummary] = useState<OverviewSummary | null>(null);
  const [error, setError] = useState<AppError | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const reload = useCallback(async () => {
    try { setSummary(await api.overviewSummary()); setError(null); } catch (e) { setError(toAppError(e)); throw e; }
  }, []);
  useEffect(() => {
    void reload().catch(() => {});
    return onBackendEvent((event) => {
      if (event.name === "scan://completed" || event.name === "op://completed" || event.name === "folder://changed") void reload().catch(() => {});
    });
  }, [reload]);
  // Reload after the allowed folders change.
  const folderCount = access.folders?.length;
  useEffect(() => { if (folderCount !== undefined) void reload().catch(() => {}); }, [folderCount, reload]);
  const breakdown = useIndexedBreakdown(access.folders, summary);

  const canMeasure = hasCommand(ping, "space_insights");
  const [insights, setInsights] = useState<SpaceInsightsSummary | null>(null);
  const [insightsError, setInsightsError] = useState<string | null>(null);
  const measure = useCallback(async () => {
    if (!canMeasure) return;
    try { setInsights(await api.spaceInsights()); setInsightsError(null); } catch (e) { setInsightsError(toAppError(e).message); }
  }, [canMeasure]);
  useEffect(() => { void measure(); }, [measure]);
  const flow = usePlanFlow(() => { void measure(); });
  if (flow.open) return <PlanScreen flow={flow} />;

  const refresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await Promise.all([reload(), volumes.reload(), measure()]);
      if (breakdown.locations.length) await access.index(breakdown.locations);
    } catch (e) { setError(toAppError(e)); } finally { setRefreshing(false); }
  };
  const main = volumes.summary?.volumes.find((volume) => volume.isStartup) ?? volumes.summary?.volumes[0];
  const room = main ? main.availableBytes ?? main.freeBytes : null;
  const types = KINDS.map((kind) => breakdown.categories.find((row) => row.kind === kind)).filter((row) => !!row && row.totalBytes > 0) as typeof breakdown.categories;
  const done = summary?.lifetime;
  const indexed = breakdown.indexed.map((folder) => folder.displayName);
  const pending = breakdown.pending.map((folder) => folder.displayName);
  const working = refreshing || !!access.run;
  return <>
    <OrganizeHead sub={main && room !== null && main.totalBytes !== null ? `${main.displayName} has ${fmt(room)} available of ${fmt(main.totalBytes)}` : "Disk use and files by type"} />
    {error && <div className="scn-note err" role="alert"><span>Couldn’t load storage. {error.message}</span></div>}
    <PlanStatus flow={flow} />
    <VolumeList {...volumes} mac={ping?.os === "macos"} />
    <section aria-label="Files by type">
      <h2 className="org-section">Files by type{types.length > 0 && <span>{fmt(types.reduce((sum, row) => sum + row.totalBytes, 0))}, {many(types.reduce((sum, row) => sum + row.fileCount, 0), "file")}</span>}</h2>
      {types.length ? <><Bar label="Files by type" parts={types.map((row) => ({ key: row.kind, value: row.totalBytes, color: KIND_SQUARES[row.kind] }))} />
        <ul className="org-rows">{types.map((row) => <li key={row.kind}><button type="button" className="org-row" title={`Show ${CATEGORY_LABELS[row.kind].toLowerCase()} in Files`} onClick={() => { if (access.folders) scope.chooseAll(access.folders); go("scan", withContextSort({ kind: row.kind })); }}>
          <i className="org-square" style={{ background: KIND_SQUARES[row.kind] }} aria-hidden="true" /><span className="org-row-text"><b>{CATEGORY_LABELS[row.kind]}</b><span>{many(row.fileCount, "file")}</span></span><span className="plan-count">{fmt(row.totalBytes)}</span></button></li>)}</ul></>
        : <p className="org-fact">{breakdown.loading ? "Counting…" : "File types appear once a folder has been scanned."}</p>}
    </section>
    {done && <section aria-label="What FilePorter has done for you"><h2 className="org-section">What FilePorter has done for you</h2><ul className="org-rows">
      {done.bytesFreed !== null && <Fact name="Space freed" value={fmt(done.bytesFreed)} />}
      <Fact name="Duplicates removed" value={done.duplicatesRemoved.toLocaleString()} /><Fact name="Files organized" value={done.filesOrganised.toLocaleString()} /></ul></section>}
    {canMeasure && ping && <section aria-label="Known storage locations"><h2 className="org-section">Known storage locations</h2>
      {insightsError && <p className="org-fact err" role="alert">Couldn’t measure them. {insightsError}</p>}
      {!insights && !insightsError && <Busy className="op-wait">Measuring. Large folders take longer…</Busy>}
      {insights && <InsightRows summary={insights} os={ping.os} canPreview={hasCommand(ping, "space_insights_preview")} busy={flow.busy}
        onPreview={(id) => { void flow.preview(() => api.spaceInsightsPreview({ ids: [id] })); }} />}
    </section>}
    <div className="org-foot"><p className="org-fact">
      {indexed.length > 0 && `${names(indexed)} ${indexed.length === 1 ? "is" : "are"} indexed. `}{pending.length > 0 && `${names(pending)} ${pending.length === 1 ? "is" : "are"} not. `}
      {pending.length > 0 && <><button type="button" className="org-link" disabled={working} onClick={() => { void access.index(breakdown.pending); }}>{access.run ? "Scanning…" : pending.length === 1 ? "Scan It" : "Scan Them"}</button>, </>}
      <button type="button" className="org-link" aria-label="Refresh disk space and indexed files" disabled={working} onClick={() => { void refresh(); }}>{refreshing ? "Refreshing…" : "Refresh"}</button></p></div>
  </>;
}
