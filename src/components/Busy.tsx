import type { ReactNode } from "react";
import "../styles/busy.css";

/** Calm "something is happening" line for waits. Render it only while waiting; it fades in after a short delay so instant loads never flash it. */
export function Busy({ children, className, block = true }: { children: ReactNode; className?: string; block?: boolean }) {
  const Tag = block ? "p" : "span";
  return <Tag className={`busy${className ? ` ${className}` : ""}`} role="status"><span className="busy-dot" aria-hidden="true" /><span>{children}</span></Tag>;
}
