// The design's pop-up button: a small button with an up/down arrow that opens a glass menu with a tick on the current choice.
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { cx } from "../../lib/cx";
import "../../styles/design-settings.css";

const ROW = 34, WIDTH = 244, EDGE = 8;

export function PopMenu<T extends string>({ id, label, value, options, onChange, disabled, title, describedBy, className }: {
  id?: string;
  /** What the choice is about; read out with the current value. */
  label: string;
  value: T;
  options: readonly (readonly [T, string])[];
  onChange: (value: T) => void;
  disabled?: boolean;
  title?: string;
  describedBy?: string;
  className?: string;
}) {
  const [place, setPlace] = useState<{ host: Element; x: number; y: number; height: number } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const text = options.find(([option]) => option === value)?.[1] ?? "";

  const open = () => {
    const host = document.querySelector<HTMLElement>(".fp-sky .window") ?? document.body;
    const box = button.current!.getBoundingClientRect(), area = host.getBoundingClientRect();
    // The interface can be zoomed: measure in the window's own pixels.
    const scale = area.width / host.offsetWidth || 1;
    const height = Math.min(options.length * ROW + 12, host.offsetHeight - 2 * EDGE);
    const below = (box.bottom - area.top) / scale + 6, above = (box.top - area.top) / scale - height - 6;
    setPlace({
      host, height,
      x: Math.max(EDGE, Math.min((box.right - area.left) / scale - WIDTH, host.offsetWidth - WIDTH - EDGE)),
      y: below + height <= host.offsetHeight - EDGE ? below : Math.max(EDGE, above),
    });
  };
  const close = () => { setPlace(null); button.current?.focus({ preventScroll: true }); };

  const shown = place !== null;
  useLayoutEffect(() => {
    if (!shown) return;
    (menu.current?.querySelector<HTMLElement>("[aria-checked=true]") ?? menu.current?.querySelector("button"))?.focus();
  }, [shown]);
  // A new window size moves the button away from its menu.
  useEffect(() => {
    if (!shown) return;
    const drop = () => setPlace(null);
    window.addEventListener("resize", drop);
    window.addEventListener("fp-zoom", drop);
    return () => { window.removeEventListener("resize", drop); window.removeEventListener("fp-zoom", drop); };
  }, [shown]);

  const onKey = (event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey) { setPlace(null); return; } // a shortcut goes on to the app
    event.stopPropagation();
    if (event.key === "Escape" || event.key === "Tab") { event.preventDefault(); close(); return; }
    const items = [...menu.current!.querySelectorAll("button")];
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === "ArrowDown" ? (at + 1) % items.length : event.key === "ArrowUp" ? (at - 1 + items.length) % items.length
      : event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : -1;
    if (next < 0) return;
    event.preventDefault();
    items[next].focus();
  };

  return <>
    <button id={id} ref={button} type="button" className={cx("pop-btn", className)} aria-haspopup="menu" aria-expanded={shown} aria-label={`${label}, ${text}`}
      aria-describedby={describedBy} title={title} disabled={disabled} onClick={open}
      onKeyDown={(event) => { if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); open(); } }}>
      <span>{text}</span>
      <svg width="10" height="14" viewBox="0 0 10 14" aria-hidden="true"><path d="M2 5l3-3 3 3M2 9l3 3 3-3" /></svg>
    </button>
    {place && createPortal(
      // Clicks stay here: the brain answers clicks anywhere else.
      <div className="pop-layer" onKeyDown={onKey} onClick={(event) => { event.stopPropagation(); if (event.target === event.currentTarget) close(); }}>
        <div ref={menu} className="pop-menu" role="menu" aria-label={label} style={{ left: place.x, top: place.y, maxHeight: place.height }}>
          {options.map(([option, name]) => (
            <button key={option} type="button" role="menuitemradio" aria-checked={option === value} title={name}
              onClick={() => { close(); if (option !== value) onChange(option); }}>
              <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">{option === value && <path d="M4 8.5l2.8 2.8L12 5.5" />}</svg>
              <span>{name}</span>
            </button>
          ))}
        </div>
      </div>, place.host)}
  </>;
}
