import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronLeft } from "lucide-react";
import { useApp } from "../state/AppContext";
import { useSharing } from "../state/SharingContext";
import { LiveDevices } from "./LiveDevices";
import { LiveSend } from "./LiveSend";
import { LiveTransfers, type TransfersView } from "./LiveTransfers";
import { XferBadge, XferHeadContext, type XferHeadState } from "./xferHead";

type Tab = "send" | TransfersView | "devices";
const TABS: [Tab, string][] = [["send", "Send"], ["incoming", "Incoming"], ["outgoing", "Outgoing"], ["history", "History"], ["devices", "Devices"]];
const TAB_SUB: Record<Tab, string> = {
  send: "What do you want to send?",
  incoming: "Files other computers want to send you",
  outgoing: "Files on their way to other computers",
  history: "Finished transfers, both ways",
  devices: "Computers you can send files to",
};
// Kept across visits so returning to Transfers shows the same tab.
let lastTab: Tab | null = null;

/**
 * Transfers: one place to send, receive, follow and review transfers, and to pair computers. The Send tab is the
 * existing send flow and the other tabs are views of the existing transfer list and device list; all state and events
 * live in SharingContext, so switching tabs never interrupts a transfer. `?page=send` still opens the Send tab and
 * `?page=devices` the Devices tab.
 */
export function TransfersWorkspace() {
  const { state } = useApp();
  const { incoming } = useSharing();
  const [tab, setTab] = useState<Tab>(() => state.page === "send" ? "send" : state.page === "devices" ? "devices" : lastTab ?? (incoming.length ? "incoming" : "send"));
  // Closing Settings comes back to the same address, which must not switch the tab the user was on.
  const lastPage = useRef(state.page);
  useEffect(() => {
    const fromSettings = lastPage.current === "settings";
    lastPage.current = state.page;
    if (fromSettings) return;
    if (state.page === "send") setTab("send"); else if (state.page === "devices") setTab("devices");
  }, [state.page, state.navTick]);
  useEffect(() => { lastTab = tab; }, [tab]);
  // A new request shows up where the user will look for it.
  const requests = incoming.length;
  useEffect(() => { if (requests > 0 && tab === "send" && state.page !== "send") setTab("incoming"); }, [requests]);
  const [head, setHeadState] = useState<XferHeadState | null>(null);
  const setHead = useCallback((next: XferHeadState | null) => setHeadState(next), []);
  const title = head?.title ?? "Transfer";
  const size = title.length > 24 ? "s" : title.length > 15 ? "m" : "l";

  return <XferHeadContext.Provider value={setHead}><div className="xfer-ws">
    <header className="xfer-head">
      {head?.back && <button type="button" className="xfer-back" onClick={head.back.onClick}><ChevronLeft size={18} aria-hidden="true" />{head.back.label}</button>}
      <h1 className={`xfer-title ${size}`}>{head?.badge && <XferBadge tone={head.badge} />}{title}</h1>
      <p className="xfer-sub">{head?.sub ?? TAB_SUB[tab]}</p>
      {!head?.title && <div className="xfer-tabs" role="tablist" aria-label="Transfers">
        {TABS.map(([key, label]) => <button key={key} type="button" role="tab" aria-selected={tab === key} className={tab === key ? "on" : ""} onClick={() => setTab(key)}>
          {label}
          {key === "incoming" && requests > 0 && <span className="org-tab-n" aria-label={`${requests} waiting`}>{requests}</span>}
        </button>)}
      </div>}
    </header>
    <div key={tab} className="xfer-pane" role="tabpanel">
      {tab === "send" ? <LiveSend /> : tab === "devices" ? <LiveDevices /> : <LiveTransfers view={tab} />}
    </div>
  </div></XferHeadContext.Provider>;
}
