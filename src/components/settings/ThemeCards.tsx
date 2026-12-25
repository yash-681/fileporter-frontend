import { useRef, type KeyboardEvent } from "react";
import { THEMES, type ThemeId } from "../../data/themes";

/**
 * The seven themes as rows, each with a strip of its own colours.
 * A radio group: Tab reaches the chosen theme, arrow keys move the choice.
 */
export function ThemeCards({ value, onChange, disabled = false }: { value: ThemeId; onChange: (theme: ThemeId) => void; disabled?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const onKey = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const next = (index + step + THEMES.length) % THEMES.length;
    onChange(THEMES[next].id);
    ref.current?.querySelectorAll<HTMLButtonElement>("button")[next]?.focus();
  };
  return (
    <div className="st-themes" role="radiogroup" aria-label="Theme" ref={ref}>
      {THEMES.map((theme, index) => {
        const on = value === theme.id;
        return (
          <button key={theme.id} type="button" role="radio" aria-checked={on} tabIndex={on ? 0 : -1} disabled={disabled} title={theme.tags}
            className="st-themerow" onClick={() => onChange(theme.id)} onKeyDown={(event) => onKey(event, index)}>
            <i className="st-radio" aria-hidden="true" />
            <span>{theme.name.replace(" – ", ", ")}</span>
            <span className="st-swatches" aria-hidden="true">{theme.preview.swatches.map((colour) => <i key={colour} style={{ background: colour }} />)}</span>
          </button>
        );
      })}
    </div>
  );
}
