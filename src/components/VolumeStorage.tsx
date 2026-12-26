import { useCallback, useEffect, useState } from "react";
import type { PingResponse } from "@bindings/PingResponse";
import type { VolumeStorage } from "@bindings/VolumeStorage";
import type { VolumeStorageSummary } from "@bindings/VolumeStorageSummary";
import { api } from "../backend/api";
import { hasCommand } from "../backend/features";
import { fmt } from "../lib/format";
import { Busy } from "./Busy";

export function useVolumeStorage(ping?: PingResponse | null) {
  const [summary, setSummary] = useState<VolumeStorageSummary | null>(null);
  const [error, setError] = useState(false);
  const supported = hasCommand(ping, "storage_volumes");
  const reload = useCallback(async () => {
    if (!supported) { setSummary(null); return; }
    try { setSummary(await api.storageVolumes()); setError(false); }
    catch (e) { setError(true); throw e; }
  }, [supported]);
  useEffect(() => { void reload().catch(() => {}); }, [reload]);
  return { summary, error, supported, reload };
}

export function Bar({ label, parts }: { label: string; parts: { key: string; value: number; color: string }[] }) {
  return <div className="org-bar" role="img" aria-label={label}>{parts.filter((part) => part.value > 0).map((part) => <i key={part.key} style={{ flexGrow: part.value, background: part.color }} />)}</div>;
}
export function Fact({ name, about, value, color }: { name: string; about?: string; value: string; color?: string }) {
  return <li className="plan-file">{color && <i className="org-square" style={{ background: color }} aria-hidden="true" />}<span className="org-row-text"><b>{name}</b>{about && <span>{about}</span>}</span><span className="plan-count">{value}</span></li>;
}

const size = (bytes: number | null | undefined) => bytes == null ? "Unavailable" : fmt(bytes);

/** One disk. A figure the system didn't give says "Unavailable"; it is never guessed or shown as 0. */
function Volume({ volume, mac }: { volume: VolumeStorage; mac: boolean }) {
  const { totalBytes: total, purgeableBytes: purgeable, importantUsageAvailableBytes: important, snapshotCount, purgeableSnapshotCount } = volume;
  const free = volume.availableBytes ?? volume.freeBytes;
  const used = total != null && free != null ? Math.max(0, total - free - (purgeable ?? 0)) : null;
  return <section aria-label={volume.displayName}>
    <h2 className="org-section">{volume.displayName}{!volume.isStartup && <span>{volume.mountPath}</span>}</h2>
    {used !== null && <Bar label={`${fmt(used)} used of ${size(total)}`} parts={[{ key: "used", value: used, color: "var(--group-large)" }, { key: "purgeable", value: purgeable ?? 0, color: "var(--group-unneeded)" }, { key: "free", value: free!, color: "var(--control)" }]} />}
    <ul className="org-rows">
      <Fact name="Used" value={size(used)} color="var(--group-large)" />
      {/* Purgeable space and snapshots are macOS ideas: other systems never report them, so there is no row to fill. */}
      {(mac || purgeable != null) && <Fact name="Purgeable" about={purgeable != null ? "macOS frees this when it needs to" : undefined} value={size(purgeable)} color="var(--group-unneeded)" />}
      <Fact name="Free" about={important != null ? `${fmt(important)} for important use` : undefined} value={size(free)} color="rgba(255, 255, 255, .35)" />
      {(mac || snapshotCount != null) && <Fact name="Snapshots" about={purgeableSnapshotCount != null ? `${purgeableSnapshotCount.toLocaleString()} purgeable` : undefined}
        value={snapshotCount == null ? "Unavailable" : `${snapshotCount.toLocaleString()} local`} />}
    </ul>
  </section>;
}

export function VolumeList({ summary, error, supported, mac }: { summary: VolumeStorageSummary | null; error: boolean; supported: boolean; mac: boolean }) {
  if (!supported) return <p className="org-fact">Disk figures need a newer backend.</p>;
  if (error) return <p className="org-fact err" role="alert">Couldn’t load your disks. Refresh to try again.</p>;
  if (!summary) return <Busy className="op-wait">Reading your disks…</Busy>;
  if (!summary.supported) return <p className="org-fact">Disk figures are not supported on this computer.</p>;
  if (!summary.volumes.length) return <p className="org-fact">No local disks found.</p>;
  return <>{[...summary.volumes].sort((a, b) => Number(b.isStartup) - Number(a.isStartup)).map((volume) => <Volume key={volume.mountPath} volume={volume} mac={mac} />)}
    <p className="org-fact">Disks can share space, so these figures are not additive.</p></>;
}
