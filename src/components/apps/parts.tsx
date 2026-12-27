import { useState, type CSSProperties } from "react";
import type { SampleApp } from "../../data/apps";
import { cx } from "../../lib/cx";

export function plural(n: number, word: string) {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/** `null` when the system keeps no date for the app: that says nothing about whether it is used. */
export function lastUsedText(days: number | null) {
  if (days === null) return "Last use not known";
  if (days <= 0) return "Used today";
  if (days === 1) return "Used yesterday";
  if (days < 14) return `Used ${days} days ago`;
  if (days < 60) return `Used ${Math.round(days / 7)} weeks ago`;
  if (days < 365) return `Used ${Math.round(days / 30)} months ago`;
  return "Not used for over a year";
}

export const removesOf = (app: SampleApp, chk: Record<string, boolean>) => app.files.filter((f) => chk[f.key]);
export const reviewOf = (app: SampleApp, chk: Record<string, boolean>) => app.files.filter((f) => !f.ready && !chk[f.key]);
/** The app itself among its files; the others are caches, settings and data. */
export const bundleOf = (app: SampleApp) => app.files.find((f) => f.kind === "Application");
/** The app itself would go, not just some of its files. */
export const removesApp = (app: SampleApp, chk: Record<string, boolean>) => { const b = bundleOf(app); return !!b && !!chk[b.key]; };

/** The letter on an app's tile, in the list and on the brain. */
export const letterOf = (name: string) => name.trim().slice(0, 1).toUpperCase();

/** Letter tile standing in for the app icon. */
export function AppIcon({ name, color, size = "md", icon }: { name: string; color: string; size?: "sm" | "md"; icon?: string }) {
  const [broken, setBroken] = useState(false);
  if (icon && !broken) {
    return <img className={cx("apps-icon", "real", size === "sm" && "sm")} src={icon} alt="" aria-hidden="true" onError={() => setBroken(true)} />;
  }
  return (
    <span className={cx("apps-icon", size === "sm" && "sm")} style={{ "--ac": color } as CSSProperties} aria-hidden="true">
      {letterOf(name)}
    </span>
  );
}

/** Native checkbox inside a 28px label so the hit target is comfortable. */
export function Check({ checked, label, onChange, disabled }: { checked: boolean; label: string; onChange: () => void; disabled?: boolean }) {
  return (
    <label className="apps-check">
      <input type="checkbox" checked={checked} onChange={onChange} disabled={disabled} aria-label={label} />
    </label>
  );
}

export type Mark = "done" | "partial" | "failed" | "undone";
const MARKS: Record<Mark, [string, string]> = {
  done: ["var(--done)", "M7 12.4l3.4 3.4L17 9"],
  partial: ["var(--partial)", "M12 6.8v6M12 16.6v.1"],
  failed: ["var(--failed)", "M8.4 8.4l7.2 7.2M15.6 8.4l-7.2 7.2"],
  undone: ["var(--neutral)", "M7 12.4l3.4 3.4L17 9"],
};

/** The 24px status ring of a row: fills while working, then a solid mark. Also the 56px badge beside a result title. */
export function Ring({ share = 0, mark, size = 24 }: { share?: number; mark?: Mark; size?: number }) {
  if (mark) {
    return (
      <svg className="apps-ring" width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <circle cx="12" cy="12" r="12" fill={MARKS[mark][0]} />
        <path d={MARKS[mark][1]} stroke="#14161b" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  return (
    <svg className="apps-ring" width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="10" stroke="rgba(255,255,255,.38)" strokeWidth="2" />
      <circle className="apps-ring-arc" cx="12" cy="12" r="10" stroke="var(--progress)" strokeWidth="2.6" strokeDasharray="63" strokeDashoffset={63 * (1 - share)} transform="rotate(-90 12 12)" />
    </svg>
  );
}
