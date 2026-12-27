import { useEffect, useState } from "react";
import type { JunkHandling } from "@bindings/JunkHandling";
import type { JunkPlan } from "@bindings/JunkPlan";
import { api } from "../../backend/api";
import { toAppError } from "../../backend/call";
import { hasCommand } from "../../backend/features";
import type { SampleApp } from "../../data/apps";
import { useApp } from "../../state/AppContext";
import type { Platform } from "../../types";
import { loadApps, previewApps, removeLive, undoLive } from "./liveApps";
import { withLicence } from "../../backend/licence";
import { startRemoval } from "./removal";
import { AskScreen, type RemoveCheck } from "./screens";

type Preview = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; plan: JunkPlan };

/** The question on real apps: checked with apps_preview first, then the checked plan is applied with junk_apply. */
export function LiveAsk({ apps, chk, plat, onBack, onStarted }: {
  apps: SampleApp[]; chk: Record<string, boolean>; plat: Platform; onBack: () => void; onStarted: () => void;
}) {
  const { state: { backend } } = useApp();
  const ping = backend?.ping;
  const icons = hasCommand(ping, "apps_icons");
  const [handling, setHandling] = useState<JunkHandling>("trash");
  const [attempt, setAttempt] = useState(0);
  const [preview, setPreview] = useState<Preview>({ status: "loading" });

  useEffect(() => {
    let active = true;
    setPreview({ status: "loading" });
    previewApps(apps, chk, handling).then(
      (plan) => { if (active) setPreview({ status: "ready", plan }); },
      (e: unknown) => {
        if (!active) return;
        setPreview({ status: "error", message: toAppError(e).message });
        // The apps may have changed since the list was read; have a fresh one ready behind this screen.
        loadApps({ icons }).catch(() => {});
      },
    );
    return () => { active = false; };
  }, [apps, chk, handling, attempt, icons]);

  const plan = preview.status === "ready" ? preview.plan : null;
  const groups = plan?.groups ?? [];
  // An app that is open is skipped as a whole when the plan is applied.
  const free = groups.filter((g) => !g.ownerBusyCount && g.itemCount > 0);
  const check: RemoveCheck = {
    status: preview.status,
    bytes: free.reduce((t, g) => t + g.bytes, 0),
    open: groups.filter((g) => g.ownerBusyCount > 0).map((g) => g.id),
    left: Object.fromEntries(groups.filter((g) => g.skippedCount > 0).map((g) => [g.id, g.skippedCount])),
    error: preview.status === "error" ? preview.message : undefined,
    onRecheck: () => setAttempt((n) => n + 1),
  };

  const confirm = () => {
    if (!plan) return;
    startRemoval({
      lines: apps.map((app) => { const g = groups.find((x) => x.id === app.id); return { app, items: g?.itemCount ?? 0, bytes: g?.bytes ?? 0 }; }),
      chk, handling,
      stop: hasCommand(ping, "junk_cancel") ? () => { api.junkCancel().catch(() => {}); } : undefined,
      undo: (result, checked) => undoLive(result, apps, icons, checked),
    }, (report) => removeLive({ apps, chk, plan, trashUndoable: !!backend?.capabilities.trashUndo, history: hasCommand(ping, "junk_history"), icons }, report));
    onStarted();
  };

  return <AskScreen apps={apps} chk={chk} plat={plat} check={check} handling={handling} onHandling={setHandling} onConfirm={() => withLicence(check.bytes, confirm)} onBack={onBack} />;
}
