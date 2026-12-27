// Lets another screen open Settings on a given section (e.g. the "protected" link in the Clean up dialog).
import type { ScanFilter } from "../../lib/navigation";
import type { PageKey } from "../../types";

export type RequestedSection = "general" | "folders" | "licence";
let requested: RequestedSection | null = null;
export const requestSettingsSection = (section: RequestedSection) => { requested = section; };
export function takeRequestedSection(): RequestedSection | null { const value = requested; requested = null; return value; }

// The screen Settings was opened over; closing the Settings window goes back to it.
let returnPage: PageKey = "overview";
export const setSettingsReturn = (page: PageKey) => { returnPage = page; };
export const settingsReturnPage = (): PageKey => returnPage;
// Files keeps its filter in the URL, which Settings replaces while it is open.
let returnFilter: ScanFilter | null = null;
export const setSettingsReturnFilter = (filter: ScanFilter | null) => { returnFilter = filter; };

/** Closes Settings through the normal navigation, so the unsaved-changes question still comes first. */
export const leaveSettings = (go: (page: PageKey, filter?: ScanFilter | null) => void) =>
  go(returnPage, returnPage === "scan" ? returnFilter : undefined);
