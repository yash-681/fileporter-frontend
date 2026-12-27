import type { SpaceInsightsSummary } from "@bindings/SpaceInsightsSummary";
import { fmt } from "../lib/format";

/** What each place holds, and who looks after it when Clean doesn't empty it. */
const ABOUT: Record<string, string> = {
  "user-caches": "Files apps keep to start faster. They make them again",
  "crash-reports": "Notes about apps that crashed",
  "xcode-derived-data": "Made by Xcode while building. It makes them again",
  "xcode-documentation-cache": "Xcode’s help pages. It downloads them again",
  "xcode-archives": "App versions you built. Manage them in Xcode, Organizer",
  "xcode-device-support": "Made when you connect an iPhone to Xcode",
  "simulator-caches": "Made by the iOS Simulator",
  "simulator-devices": "Simulated iPhones and iPads. Manage them in Xcode",
  "ios-backups": "Backups of your iPhone or iPad. Manage them in Finder",
  "user-temp": "Leftovers from running apps",
  "crash-dumps": "Notes about apps that crashed",
  "directx-shader-cache": "Made by games and graphics apps. They make them again",
  "windows-error-reports": "Error reports kept by Windows",
};

/** The known places where other apps keep files. One that isn't on this computer is left out: there is nothing to say about it. */
export function InsightRows({ summary }: { summary: SpaceInsightsSummary }) {
  if (!summary.supported) return <p className="org-fact">This can’t be measured on this computer.</p>;
  const missing = (item: SpaceInsightsSummary["items"][number]) => item.status === "unavailable" && /does not exist/.test(item.note ?? "");
  const items = summary.items.filter((item) => !missing(item)).sort((a, b) => (b.bytes ?? 0) - (a.bytes ?? 0));
  if (!items.length) return <p className="org-fact">None of the usual places are on this computer.</p>;
  return <ul className="org-rows">{items.map((item) => <li key={item.id} className="plan-file">
    <span className="org-row-text"><b>{item.label}</b><span title={[item.location, item.note].filter(Boolean).join(". ")}>{ABOUT[item.id] ?? item.location}</span></span>
    <span className="plan-count">{item.bytes === undefined ? "No access" : `${item.status === "partial" ? "Over " : ""}${fmt(item.bytes)}`}</span>
  </li>)}</ul>;
}
