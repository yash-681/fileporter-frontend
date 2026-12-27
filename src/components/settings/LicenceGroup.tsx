import { useState } from "react";
import type { LicenceStatus } from "@bindings/LicenceStatus";
import { api } from "../../backend/api";
import { toAppError } from "../../backend/call";
import { removeLicence } from "../../backend/licence";
import { LicenceKey } from "../LicenceKey";
import { SettingRow, SettingsGroup, Status } from "./SettingsControls";
import "../../styles/licence.css";

const NAMES = { scout: "Scout", porter: "Porter", fleet: "Fleet" } as const;

/** Settings, Licence: the plan of this computer, entering a key and taking it off again. */
export function LicenceGroup({ licence, onMessage }: { licence: LicenceStatus; onMessage: (message: { type: "error" | "success"; text: string }) => void }) {
  const [busy, setBusy] = useState(false);
  const [sure, setSure] = useState(false);
  const fail = (e: unknown) => onMessage({ type: "error", text: toAppError(e).message });
  const remove = async () => {
    setBusy(true);
    try { await removeLicence(); onMessage({ type: "success", text: "Licence removed. The key can be used on another computer." }); }
    catch (e) { fail(e); }
    finally { setBusy(false); setSure(false); }
  };
  const paid = licence.unlocked;
  return <>
    <SettingsGroup>
      <SettingRow title={`${NAMES[licence.tier]}${paid ? "" : ", the free plan"}`}
        hint={paid ? "Cleaning is unlocked and files of any size can be sent" : "Scan, organize and send files up to 1 GB each. Deleting needs a licence"}>
        {paid ? <Status tone="ok">Active</Status>
          : <button type="button" className="btn pri st-btn" onClick={() => { api.licenceBuy().catch(fail); }}>See Plans</button>}
      </SettingRow>
      {paid && <SettingRow title="Computers" hint="One key works on this many computers"><span className="st-value quiet">{licence.computers}</span></SettingRow>}
      {licence.keyHint && <SettingRow title="Key" hint={licence.ended ? "This key was refunded or switched off" : undefined}>
        <span className="st-value quiet">ends in {licence.keyHint}</span>{licence.ended && <Status tone="err">Not active</Status>}</SettingRow>}
      {paid && <SettingRow title="Remove from this computer" hint={sure ? "Cleaning is locked here until you enter the key again" : "Frees the key for another computer"}>
        {sure && <button type="button" className="btn st-btn" disabled={busy} onClick={() => setSure(false)}>Keep</button>}
        <button type="button" className="btn st-btn" disabled={busy} onClick={() => { if (sure) void remove(); else setSure(true); }}>{busy ? "Removing…" : sure ? "Remove Licence" : "Remove…"}</button>
      </SettingRow>}
    </SettingsGroup>
    <SettingsGroup title={paid ? "Use another key" : "Enter a licence key"} hint={paid ? "Replaces the key on this computer" : "It is in the email you got after paying"}>
      <LicenceKey label="Licence key" onDone={() => onMessage({ type: "success", text: "Licence active on this computer." })} />
    </SettingsGroup>
  </>;
}
