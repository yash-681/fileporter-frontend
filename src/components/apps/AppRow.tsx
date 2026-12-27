import { memo } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import type { SampleApp } from "../../data/apps";
import { cx } from "../../lib/cx";
import { fmt, sum } from "../../lib/format";
import { AppIcon, Check, lastUsedText, removesApp, removesOf } from "./parts";

interface Props {
  app: SampleApp;
  selected: boolean;
  /** The list is sorted by use: say so when the system keeps no date for an app. Otherwise the line stays away. */
  byUse?: boolean;
  open: boolean;
  chk: Record<string, boolean>;
  onToggleOpen: (app: SampleApp) => void;
  onToggleSelect: (app: SampleApp) => void;
  onToggleFile: (app: SampleApp, key: string) => void;
}

/** Ticking one app must not draw every other row again. */
export const AppRow = memo(function AppRow({ app, selected, byUse, open, chk, onToggleOpen, onToggleSelect, onToggleFile }: Props) {
  const filesId = `apps-files-${app.id}`;
  const removes = sum(removesOf(app, chk));
  return (
    <li className={cx("apps-item", selected && "sel", open && "open")}>
      <div className="apps-row">
        <Check checked={selected} label={`Select ${app.name}`} disabled={app.running} onChange={() => onToggleSelect(app)} />
        <button type="button" className="apps-row-main" aria-expanded={open} aria-controls={filesId} onClick={() => onToggleOpen(app)}>
          <AppIcon name={app.name} color={app.color} icon={app.icon} />
          <span className="apps-row-text">
            <b>{app.name}</b>
            {(app.running || selected || byUse || app.usedDaysAgo !== null) && <span className={cx(app.running && "apps-open-now")}>
              {app.running ? "Open now, quit it first"
                : selected ? <>Removes {fmt(removes)}{!removesApp(app, chk) && ", the app stays"}</>
                : lastUsedText(app.usedDaysAgo)}
            </span>}
          </span>
          <b className="apps-row-sum">{fmt(app.size)}</b>
          <span className="apps-chev" aria-hidden="true">{open ? <ChevronUp size={18} /> : <ChevronDown size={18} />}</span>
          <span className="sr">{open ? "Hide files" : "Show files"}</span>
        </button>
      </div>
      {open && (
        <div className="apps-files" id={filesId}>
          <p className="apps-files-label">Version {app.version}. Files that would be removed</p>
          <ul>
            {app.files.map((f) => (
              <li key={f.key} className={cx("apps-file", selected && !chk[f.key] && "off", !f.ready && "review")}>
                {selected
                  ? <Check checked={!!chk[f.key]} label={`Include ${f.kind} of ${app.name}`} onChange={() => onToggleFile(app, f.key)} />
                  : <span className="apps-check-spacer" aria-hidden="true" />}
                <span className="apps-file-text">
                  <b className="apps-file-kind">{f.kind}{!f.ready && ", review first"}</b>
                  <span className="apps-file-path" title={f.path}>{f.path}</span>
                </span>
                <span className="apps-file-size">{fmt(f.size)}</span>
              </li>
            ))}
          </ul>
          {!selected && <p className="apps-files-hint">{app.running ? `Quit ${app.name} to choose what to remove.` : `Select ${app.name} to choose what to remove.`}</p>}
        </div>
      )}
    </li>
  );
});
