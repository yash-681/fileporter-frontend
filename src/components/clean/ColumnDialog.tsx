// A modal that fills the text column: confirming, running and the result of a clean-up are screens, not popups.
import { useLayoutEffect, useRef, type ReactNode } from "react";
import { cx } from "../../lib/cx";

export function ColumnDialog({ className, onEscape, children }: { className?: string; /** Esc; leave out while it must stay open. */ onEscape?: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    dialog.showModal();
    // Start on the title, not on whichever control comes first (Stop, or the scrolling list).
    dialog.querySelector<HTMLElement>("h2")?.focus({ preventScroll: true });
    return () => { dialog.close(); };
  }, []);
  return <dialog ref={ref} className={cx("review-dialog", className)} aria-labelledby="review-dialog-title" aria-describedby="review-dialog-lead"
    onCancel={(event) => { event.preventDefault(); onEscape?.(); }}>{children}</dialog>;
}

/** The dialog's title. It takes focus when the screen changes, so readers announce it. */
export function ColumnTitle({ children, length, badge }: { children: ReactNode; length: number; badge?: ReactNode }) {
  return <h2 id="review-dialog-title" tabIndex={-1} className={cx(!!badge && "review-result", length > 24 ? "t44" : length > 15 && "t50")}>{badge}{children}</h2>;
}
