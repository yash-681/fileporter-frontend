import { isProductionApp } from "../backend/build";
import { onWindows } from "./osWords";

const EDITABLE = "input:not([type=checkbox], [type=radio], [type=range], [type=button]), textarea, [contenteditable=true]";

/**
 * The Windows webview is a whole browser: F5, Ctrl+R and "Refresh" in its right-click menu would start the interface again in
 * the middle of a clean-up, and Ctrl+P prints the window. The keys are switched off in tauri.conf.json too
 * (browserAcceleratorKeys). Copy and Paste stay: the menu still opens on text fields and on selected text.
 */
export function installWindowsShell() {
  if (!onWindows() || !isProductionApp()) return;
  window.addEventListener("contextmenu", (e) => {
    const at = e.target instanceof Element ? e.target : null;
    if (!at?.closest(EDITABLE) && !window.getSelection()?.toString()) e.preventDefault();
  });
  window.addEventListener("keydown", (e) => {
    const key = e.key.toLowerCase(), ctrl = e.ctrlKey && !e.altKey;
    if (["f3", "f5", "f7", "browserback", "browserforward", "browserrefresh"].includes(key) || (ctrl && ["r", "p", "g", "j", "u", "s", "h"].includes(key))
      || (e.altKey && !e.ctrlKey && (key === "arrowleft" || key === "arrowright"))) e.preventDefault();
  });
}
