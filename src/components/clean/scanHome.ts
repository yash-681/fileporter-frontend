// "Scan this Mac": allows the home folder, which holds all of the user's own files, and scans it. No folder picker.
import type { PingResponse } from "@bindings/PingResponse";
import { api } from "../../backend/api";
import { hasCommand } from "../../backend/features";
import { reloadGrantedFolders } from "../../state/scope";
import { saveSkippedFolders, skippedFolders } from "./choice";
import { clearRunError, startScan } from "./liveStore";

export const canScanHome = (ping: PingResponse | null | undefined) => hasCommand(ping, "computer_access_grant");

/** Resolves once the scan has started; Clean shows how it goes on. */
export async function scanHome(ping: PingResponse | null | undefined) {
  const { results: [home] } = await api.computerAccessGrant({ ids: ["home"] });
  if (!home?.folder) throw { code: "E_PERMISSION_DENIED", message: home?.message ?? "FilePorter couldn’t open your home folder.", retryable: true };
  const { id } = home.folder;
  await reloadGrantedFolders();
  saveSkippedFolders([...skippedFolders()].filter((skipped) => skipped !== id));
  clearRunError();
  void startScan([home.folder], ping);
}
