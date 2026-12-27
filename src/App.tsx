import { UpdateBanner } from "./components/UpdateBanner";
import { isProductionApp } from "./backend/build";
import { useEffect, useRef } from "react";
import { bootstrapBackend } from "./backend/bootstrap";
import { isDesktop } from "./backend/call";
import { isOrganizePage, LIVE_DESKTOP_PAGES } from "./lib/navigation";
import { ScopeGate } from "./components/ScopeGate";
import { startKnownScans } from "./backend/knownScans";
import { ModalHost } from "./components/ModalHost";
import { PageHeader, SpecPanel } from "./components/PageChrome";
import { Toasts } from "./components/Toasts";
import { TopBar } from "./components/TopBar";
import { TopNav } from "./components/TopNav";
import { UnlockDialog } from "./components/UnlockDialog";
import { UnsavedSettingsDialog } from "./components/UnsavedSettingsDialog";
import { SharingOverlays } from "./components/SharingOverlays";
import { FutureChip } from "./components/ui";
import { WindowChrome } from "./components/WindowChrome";
import { BrainHost } from "./brain/BrainHost";
import { SetupScreen } from "./components/setup/SetupScreen";
import { prepareStart, useSetup } from "./components/setup/setup";
import "./styles/tokens.css";
import "./styles/design.css";
import "./styles/design-clean.css";
import "./styles/design-apps.css";
import "./styles/design-organize.css";
import "./styles/design-transfer.css";
import "./styles/design-history.css";
import "./styles/design-themes.css";
import { SAMPLE_DUPLICATES, SAMPLE_RULES, SHOW_FUTURE } from "./config";
import { applyTheme } from "./data/themes";
import { requestRemoveSelected } from "./lib/removeShortcut";
import { saveViewMode } from "./lib/viewMode";
import { PAGES } from "./pages";
import { LiveOverview } from "./pages/LiveOverview";
import { LiveCleanReview } from "./pages/LiveCleanReview";
import { LiveApps } from "./pages/Apps";
import { LiveHistory } from "./pages/LiveHistory";
import { LiveScan } from "./pages/LiveScan";
import { LiveSettings } from "./pages/LiveSettings";
import { TransfersWorkspace } from "./pages/TransfersWorkspace";
import { LiveRules } from "./pages/LiveRules";
import { LiveStorage } from "./pages/LiveStorage";
import { AppProvider, useApp } from "./state/AppContext";
import { SharingProvider } from "./state/SharingContext";
import { leaveSettings, setSettingsReturn, setSettingsReturnFilter } from "./components/settings/nav";
import type { PageKey } from "./types";
import "./styles/design-windows.css";

function PageContent({ shown }: { shown: PageKey }) {
  const { state, go } = useApp();
  // Organize is a single page now; old jumps to its removed tabs land on Scan's matching view.
  useEffect(() => {
    if (!isDesktop()) return;
    if (state.page === "duplicates") go("scan", { focus: "duplicates" });
    else if (state.page === "categories") go("scan", { focus: "organise" });
  }, [state.page, go]);
  const settingsOpened = useRef(false);
  const visited = useRef(new Set<string>());
  if (state.page === "settings") settingsOpened.current = true;
  // Settings opens over the current screen: remember its filter, and keep its scroll position when Settings opens or closes.
  useEffect(() => { if (state.page === "scan") setSettingsReturnFilter(state.scanFilter); }, [state.page, state.scanFilter]);
  const last = useRef({ page: state.page, shown });
  useEffect(() => {
    const before = last.current;
    last.current = { page: state.page, shown };
    const content = document.getElementById("content");
    if (!content || before.page === state.page || before.shown !== shown) return;
    const top = content.scrollTop;
    // The shell resets scroll and plays its page animation right after this; nothing behind Settings has changed.
    queueMicrotask(() => { content.scrollTop = top; content.getAnimations().forEach((animation) => animation.cancel()); });
  }, [state.page, shown]);
  const organize = isDesktop() && isOrganizePage(shown);
  const cleanupScope = state.scopes.cleanup;
  if (organize) visited.current.add(shown);
  return (
    <>
      {!organize && <ActivePageContent page={shown} />}
      {/* Organize: one shared scope for Files and Duplicates. The page stays mounted once opened, so it keeps its filters,
          selection and progress; a new scope remounts it so no result from the previous scope can show. */}
      {isDesktop() && (organize || cleanupScope) && <div className="org-ws" hidden={!organize}>
        <ScopeGate workspace="cleanup">
          <div key={cleanupScope ? `${cleanupScope.kind}:${cleanupScope.folderId ?? ""}` : "none"}>
            {visited.current.has("scan") && <div className="org-pane" hidden={shown !== "scan"}><LiveScan /></div>}
          </div>
        </ScopeGate>
      </div>}
      {/* Draws its own window over the app; nothing is added to this column. */}
      {settingsOpened.current && (isDesktop() ? <LiveSettings /> : <SettingsBody />)}
    </>
  );
}

function SettingsBody() {
  const Body = PAGES.settings.Body;
  return <Body />;
}

function ActivePageContent({ page: pageKey }: { page: PageKey }) {
  const { go } = useApp();
  const page = PAGES[pageKey];
  const Body = page.Body;

  if (isDesktop()) {
    const LiveBody = pageKey === "overview" ? LiveOverview : pageKey === "review" ? LiveCleanReview : pageKey === "apps" ? LiveApps : pageKey === "scan" ? LiveScan : pageKey === "rules" ? LiveRules : pageKey === "storage" ? LiveStorage : pageKey === "history" ? LiveHistory : pageKey === "devices" || pageKey === "send" || pageKey === "transfers" ? TransfersWorkspace : null;
    return (
      <div key={pageKey} className="page-transition">
        {page.future && !LIVE_DESKTOP_PAGES.has(pageKey)
          ? <div className="empty future-empty"><b>{page.title} is coming in a future release</b><p>It isn’t available in this version yet.</p></div>
          : LiveBody ? <LiveBody /> : <div className="empty">This feature is not connected yet. No sample data is shown.</div>}
      </div>
    );
  }

  if ((pageKey === "duplicates" && !SAMPLE_DUPLICATES) || (pageKey === "rules" && !SAMPLE_RULES)) {
    return <div className="empty">This feature is not available yet.</div>;
  }

  if (!page.future || SHOW_FUTURE) {
    return (
      <div key={pageKey} className="page-transition">
        <Body />
      </div>
    );
  }

  return (
    <div key={pageKey} className="page-transition">
      <div className="futlock">
        <div className="futbody" aria-hidden="true" inert>
          <Body />
        </div>
        <div className="futov">
          <div className="futcard" role="status">
            <div className="futic">🔒</div>
            <FutureChip />
            <h3>{page.title} is future work</h3>
            <p>
              {page.spec.purpose} It isn’t part of the first release yet. A preview of the planned screen is shown faded
              behind this message.
            </p>
            <button className="btn pri" onClick={() => go("overview")}>
              Back to Overview
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function Shell() {
  const { state, update, modal, closeModal, live, requestShortcut, go, toast } = useApp();
  const contentRef = useRef<HTMLDivElement>(null);
  const settingUp = useSetup().active;
  // Settings is a window over the screen it was opened from, which stays visible behind it.
  const lastPage = useRef<PageKey>("overview");
  if (state.page !== "settings") lastPage.current = state.page;
  const shown = state.page === "settings" ? lastPage.current : state.page;
  useEffect(() => { setSettingsReturn(lastPage.current); }, [state.page]);

  useEffect(() => {
    if (!isDesktop()) return;
    let active = true;
    bootstrapBackend().then(
      ({ ping, capabilities, settings }) => {
        if (!active) return;
        const updated = prepareStart(ping);
        startKnownScans();
        update((s) => {
          s.backend = { ping, capabilities };
          s.pathMode = settings.pathDisplayMode;
          if (!s.platformManuallySelected) {
            if (ping.os === "macos") s.plat = "mac";
            else if (ping.os === "windows") s.plat = "win";
          }
        });
        if (updated) toast(`FilePorter was updated to version ${updated}.`);
      },
      (error: unknown) => {
        console.error("Backend startup failed.", error);
        if (active) update((s) => { s.backendError = "Backend startup failed. Check the application logs."; });
      },
    );
    return () => { active = false; };
  }, [update, toast]);

  useEffect(() => {
    document.body.classList.toggle("showspec", state.showSpec);
  }, [state.showSpec]);

  useEffect(() => applyTheme(state.theme), [state.theme]);
  useEffect(() => saveViewMode(state.mode), [state.mode]);

  useEffect(() => {
    const el = contentRef.current;
    if (!el || state.navTick === 0) return;
    el.scrollTop = 0;
    // A shortcut such as Cmd+F may already have put the cursor in a field of the new page: leave it there.
    const active = document.activeElement;
    if (!active || active === el || !el.contains(active)) el.focus({ preventScroll: true });
    if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      el.animate([{ opacity: 0, transform: "translateY(6px)" }, { opacity: 1, transform: "none" }], { duration: 220, easing: "cubic-bezier(.2,.8,.2,1)" });
    }
  }, [state.navTick]);

  useEffect(() => {
    if (settingUp) return; // no pages to go to yet
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && modal) closeModal();
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey) return;
      const key = e.key.toLowerCase();
      const target = e.target instanceof HTMLElement ? e.target : null;
      const isSearch = target?.matches('input[type="search"]') ?? false;
      if (key === "f" && isSearch) {
        e.preventDefault();
        target?.focus();
        return;
      }
      if (key === ",") {
        e.preventDefault();
        if (state.page === "settings") leaveSettings(go); else go("settings");
        return;
      }
      // A tick box keeps the focus after a click (always on Windows) but holds no text, so the shortcuts still work there.
      if (target?.isContentEditable || target?.matches("textarea, select, input:not([type=checkbox], [type=radio])")) return;
      // An open dialog may be running a clean-up; leaving the page would hide its progress and Stop button.
      if (modal || document.querySelector("dialog[open]")) return;
      if (key === "o") {
        e.preventDefault();
        requestShortcut("pickFolder");
      } else if (key === "f") {
        e.preventDefault();
        // A page with its own search uses that one; the others go to the file list.
        const own = [...document.querySelectorAll<HTMLInputElement>("main input[type=search]")].find((el) => el.offsetParent && !el.closest("[inert]"));
        if (own) { own.focus(); own.select(); } else requestShortcut("searchFiles");
      } else if (key === "z") {
        e.preventDefault();
        requestShortcut("undoLatest");
      } else if ((key === "backspace" || key === "delete") && !modal && state.page !== "settings" && !document.querySelector("dialog[open]")) {
        e.preventDefault();
        requestRemoveSelected();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [modal, closeModal, requestShortcut, go, state.page, settingUp]);

  const production = isProductionApp();
  // The Mode/Platform switches are prototype tools: the desktop app always runs in normal mode.
  const mode = production || isDesktop() ? "normal" : state.mode;
  if (settingUp) return <div className={`app-shell fp-sky plat-${state.plat}`}>
    <BrainHost key="brain" show="org" />
    <div className="fp-veil" aria-hidden="true" />
    <div className="stage"><div className="window"><SetupScreen /><Toasts /></div></div>
  </div>;
  return (
    <div className={`app-shell fp-sky ${mode}-mode plat-${state.plat}`}>
      <BrainHost key="brain" />
      <div className="fp-veil" aria-hidden="true" />
      {!production && !isDesktop() && <TopBar />}
      <div className="stage">
        <div className="window">
          <div
            className="chrome-slot"
            aria-hidden={mode !== "development"}
            inert={mode !== "development"}
          >
            {mode === "development" && <WindowChrome />}
          </div>
          <TopNav page={shown} />
          <div className="body">
            <main>
              {isDesktop() && <UpdateBanner />}
              <div className={`content${shown === "categories" ? " categories-content" : ""}`} id="content" tabIndex={-1} ref={contentRef}>
                <PageHeader page={shown} />
                <PageContent shown={shown} />
              </div>
            </main>
            {!isDesktop() && state.mode === "development" && <SpecPanel />}
          </div>
          <ModalHost />
          <UnsavedSettingsDialog />
          {isDesktop() && <UnlockDialog />}
          {isDesktop() && <SharingOverlays />}
          <Toasts />
          <div className="sr" aria-live="polite">
            {live}
          </div>
        </div>
      </div>
    </div>
  );
}

export default function App() {
  return (
    <AppProvider>
      <SharingProvider><Shell /></SharingProvider>
    </AppProvider>
  );
}
