import { useLayoutEffect, useRef, useState } from "react";
import { AppWindow, ArrowLeftRight, Clock, FolderOpen, Settings, Sparkles } from "lucide-react";
import { useVolumeStorage } from "./VolumeStorage";
import { size as fmt } from "./clean/model";
import logo from "../assets/logo.png";
import logoMark from "../assets/logo-mark.png";
import { isDesktop } from "../backend/call";
import { isOrganizePage, rememberedScanFilter } from "../lib/navigation";
import { cx } from "../lib/cx";
import { useApp } from "../state/AppContext";
import { useSharing } from "../state/SharingContext";
import type { PageKey } from "../types";

type Tab = { label: string; page: PageKey; icon: typeof Sparkles; on: (p: PageKey) => boolean };

/** Top-level sections. Each tab opens `page` and stays highlighted for every page key it owns. */
export const TABS: readonly Tab[] = [
  { label: "Clean", icon: Sparkles, page: "overview", on: (p) => p === "overview" || p === "review" },
  { label: "Apps", icon: AppWindow, page: "apps", on: (p) => p === "apps" },
  { label: "Organize", icon: FolderOpen, page: "scan", on: (p) => isOrganizePage(p) || p === "rules" || p === "storage" },
  { label: "Transfer", icon: ArrowLeftRight, page: "transfers", on: (p) => p === "transfers" || p === "send" || p === "devices" },
  { label: "History", icon: Clock, page: "history", on: (p) => p === "history" },
];

/** `page` is the screen on show, which stays the same while Settings floats over it. */
export function TopNav({ page }: { page: PageKey }) {
  const { state, go } = useApp();
  const { incoming, devices } = useSharing();
  const navRef = useRef<HTMLElement>(null);
  const [ind, setInd] = useState<{ x: number; w: number; ready: boolean } | null>(null);
  const vol = useVolumeStorage(state.backend?.ping).summary?.volumes[0];
  const avail = vol?.availableBytes ?? vol?.freeBytes ?? null;
  const badge = isDesktop()
    ? incoming.length + devices.filter((d) => d.state === "new").length
    : (state.incoming ? 1 : 0) + state.devices.filter((d) => d.state === "new").length;

  // Slide the underline to the active tab; re-measured when the bar resizes.
  useLayoutEffect(() => {
    const nav = navRef.current;
    if (!nav) return;
    const measure = () => {
      const el = nav.querySelector<HTMLElement>(".topnav-tab.on");
      setInd((prev) => (el ? { x: el.offsetLeft, w: el.offsetWidth, ready: !!prev } : null));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(nav);
    return () => ro.disconnect();
  }, [page, badge > 0]);

  return (
    <header className="topnav">
      <div className="topnav-brand">
        <img className="logo" src={logo} alt="" />
        <b>FilePorter</b>
      </div>
      <nav className="topnav-tabs" aria-label="Main" ref={navRef}>
        <img className="topnav-logo" src={logoMark} alt="FilePorter" />
        {TABS.map((t) => {
          const on = t.on(page);
          return (
            <button key={t.label} type="button" className={cx("topnav-tab", on && "on")} aria-current={on ? "page" : undefined}
              onClick={() => go(t.page, t.page === "scan" ? rememberedScanFilter() : undefined)}>
              <t.icon size={16} strokeWidth={1.75} aria-hidden="true" />{t.label}
              {t.page === "transfers" && badge > 0 && <span className="topnav-badge" aria-label={`${badge} waiting`}>{badge}</span>}
            </button>
          );
        })}
        {ind && <span className={cx("topnav-ind", ind.ready && "ready")} aria-hidden="true" style={{ transform: `translateX(${ind.x}px) scaleX(${ind.w / 100})` }} />}
      </nav>
      <div className="topnav-end">
        {avail != null && <span className="topnav-pill">{fmt(avail)} available</span>}
        <button type="button" className={cx("topnav-icon", state.page === "settings" && "on")} aria-label="Settings" title="Settings"
          aria-current={state.page === "settings" ? "page" : undefined} onClick={() => go("settings")}>
          <Settings size={18} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>
    </header>
  );
}
