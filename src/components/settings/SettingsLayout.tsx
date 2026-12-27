import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { ThemeId } from "../../data/themes";
import { useApp } from "../../state/AppContext";
import { zoomLevel } from "../../lib/zoom";
import { leaveSettings } from "./nav";
import "../../styles/settings.css";

export interface SettingsSectionDef<T extends string> { id: T; label: string }

/** Icon paths from the approved design, on a 24 px grid. */
const SECTION_ICONS: Record<string, string> = {
  general: "M4 7h10M18 7h2M4 17h2M10 17h10M16 4.8a2.2 2.2 0 1 0 0 4.4 2.2 2.2 0 0 0 0-4.4M8 14.8a2.2 2.2 0 1 0 0 4.4 2.2 2.2 0 0 0 0-4.4",
  folders: "M3 6h6l2 2h10v11H3z",
  appearance: "M12 3a9 9 0 1 0 0 18zM12 3a9 9 0 0 1 0 18",
  scanning: "M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13M15.5 15.5L21 21",
  transfers: "M4 9h14l-4-4M20 15H6l4 4",
  licence: "M8 11a4 4 0 1 0 0 8 4 4 0 0 0 0-8M10.8 12.2L20 3M16 7l3 3",
  about: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M12 11v5.5M12 7.6v.1",
};

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(Math.max(low, high), value));

/**
 * The Settings window: a glass window over the screen you came from, icon sections across the top, the chosen
 * section below. Drag it by its header; Esc or the red button closes it. The screen behind stays mounted but inert.
 */
export function SettingsLayout<T extends string>({ theme, sub, sections, section, onSection, banners, children, footer }: {
  theme: ThemeId;
  sub: string;
  sections: SettingsSectionDef<T>[];
  section: T;
  onSection: (section: T) => void;
  banners?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const { state, go } = useApp();
  const open = state.page === "settings";
  const navRef = useRef<HTMLElement>(null);
  const winRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const offset = useRef({ x: 0, y: 0 });
  const drag = useRef<{ x: number; y: number; ox: number; oy: number; scale: number } | null>(null);
  const [host, setHost] = useState<Element | null>(null);
  // Drawn in the app window rather than the text column, so no scroll box or fade there can clip it.
  useLayoutEffect(() => { setHost(document.querySelector(".fp-sky .window") ?? document.body); }, []);

  useLayoutEffect(() => {
    const main = document.querySelector<HTMLElement>(".fp-sky main");
    if (!main || !open) return;
    main.inert = true;
    return () => { main.inert = false; };
  }, [open]);

  useEffect(() => {
    if (!open || !host) return;
    winRef.current?.focus({ preventScroll: true });
    const onKey = (event: globalThis.KeyboardEvent) => {
      // A dialog or pairing request above Settings answers Esc first.
      if (event.key !== "Escape" || event.defaultPrevented || document.querySelector("dialog[open], .scrim.on, .pair-scrim")) return;
      event.preventDefault();
      leaveSettings(go);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, host, go]);

  /** Moves the window, keeping its header below the top bar and within reach. */
  const place = (x: number, y: number) => {
    const win = winRef.current, area = overlayRef.current;
    if (!win || !area) return;
    const side = Math.max(0, area.offsetWidth / 2 - 100);
    offset.current = { x: clamp(x, -side, side), y: clamp(y, 68 - win.offsetTop, area.offsetHeight - win.offsetTop - 110) };
    win.style.transform = offset.current.x || offset.current.y ? `translate(${offset.current.x}px, ${offset.current.y}px)` : "";
  };
  // A smaller app window, or a larger zoom, must not leave Settings out of reach.
  useEffect(() => {
    if (!open || !overlayRef.current) return;
    place(0, 0); // opens in its usual spot, wherever it was dragged last time
    const watch = new ResizeObserver(() => place(offset.current.x, offset.current.y));
    watch.observe(overlayRef.current);
    return () => watch.disconnect();
  }, [open, host]);
  useLayoutEffect(() => { if (bodyRef.current) bodyRef.current.scrollTop = 0; }, [section]);

  const current = sections.find((item) => item.id === section) ?? sections[0];
  const onKeyNav = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const step = event.key === "ArrowDown" || event.key === "ArrowRight" ? 1 : event.key === "ArrowUp" || event.key === "ArrowLeft" ? -1 : 0;
    const next = event.key === "Home" ? 0 : event.key === "End" ? sections.length - 1 : step ? (index + step + sections.length) % sections.length : -1;
    if (next < 0) return;
    event.preventDefault();
    onSection(sections[next].id);
    navRef.current?.querySelectorAll<HTMLButtonElement>("button")[next]?.focus();
  };
  const down = (event: PointerEvent<HTMLElement>) => {
    const win = winRef.current;
    if (!win || event.button !== 0 || (event.target as HTMLElement).closest("button")) return;
    drag.current = { x: event.clientX, y: event.clientY, ox: offset.current.x, oy: offset.current.y, scale: zoomLevel() };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const move = (event: PointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (d) place(d.ox + (event.clientX - d.x) / d.scale, d.oy + (event.clientY - d.y) / d.scale);
  };
  const up = () => { drag.current = null; };

  if (!host) return null;
  return createPortal(
    <div className="settings-overlay" hidden={!open} ref={overlayRef}>
      {/* Clicks stay in the window: the brain behind answers clicks anywhere else. */}
      <div className="settings-page settings-win settings-window" data-theme={theme} role="dialog" aria-label="Settings" aria-describedby="st-about"
        tabIndex={-1} ref={winRef} onClick={(event) => event.stopPropagation()}>
        <header className="st-bar" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
          <button type="button" className="st-close" aria-label="Close settings" title="Close" onClick={() => leaveSettings(go)}><span /></button>
          <i className="st-light" aria-hidden="true" /><i className="st-light two" aria-hidden="true" />
          <h2 id="st-section-title">{current.label}</h2>
          <nav className="st-nav" aria-label="Settings sections" ref={navRef}>
            {sections.map((item, index) => (
              <button key={item.id} type="button" aria-current={item.id === section ? "true" : undefined}
                onClick={() => onSection(item.id)} onKeyDown={(event) => onKeyNav(event, index)}>
                <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                  <path d={SECTION_ICONS[item.id]} /></svg>
                <span>{item.label}</span>
              </button>
            ))}
          </nav>
        </header>
        <p className="sr" id="st-about">{sub}</p>
        {banners && <div className="st-banners">{banners}</div>}
        <section className="st-panel" aria-labelledby="st-section-title" ref={bodyRef}>
          <div key={section} className="st-fade">{children}</div>
        </section>
        {footer}
      </div>
    </div>, host);
}

/** Placeholder rows while settings load. */
export function SettingsSkeleton() {
  return <div className="st-skeleton" role="status" aria-label="Loading settings">
    {[0, 1, 2, 3].map((row) => <div key={row}><i /><i /></div>)}
  </div>;
}
