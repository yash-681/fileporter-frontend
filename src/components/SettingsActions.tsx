/** The save bar at the bottom of the Settings window, shown only while there are unsaved changes. */
export function SettingsActions({ dirty, busy, onSave, onDiscard, problem }: {
  dirty: boolean;
  busy: boolean;
  onSave: () => void;
  onDiscard: () => void;
  /** A short reason the changes can't be saved yet, such as a field that needs fixing. */
  problem?: string | null;
}) {
  if (!dirty) return null;
  return (
    <div className="st-save settings-actions" role="region" aria-label="Unsaved changes">
      <span className="st-save-text" role="status">{busy ? "Saving your changes…" : problem ?? "You have unsaved changes"}</span>
      <button type="button" className="btn st-btn" disabled={busy} onClick={onDiscard}>Discard</button>
      <button type="button" className="btn pri st-btn" disabled={busy} onClick={onSave}>{busy ? "Saving…" : "Save Changes"}</button>
    </div>
  );
}
