import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { AppError } from "@bindings/AppError";
import type { DeviceSelf } from "@bindings/DeviceSelf";
import { api } from "../backend/api";
import { toAppError } from "../backend/call";
import { hasCommand } from "../backend/features";
import { cx } from "../lib/cx";
import { useApp } from "../state/AppContext";
import { useSharing } from "../state/SharingContext";
import { DeviceStatus, osText } from "../components/ShareVisuals";
import { XferHead } from "./xferHead";
import type { Device } from "@bindings/Device";
import { Check, ChevronDown, Square } from "lucide-react";
import { Busy } from "../components/Busy";

const MIN_SEARCH_MS = 1800;

export function LiveDevices() {
  const { state, go } = useApp();
  const { devices, refreshDevices, addDevice, pair, selectDevice } = useSharing();
  const [highlight, setHighlight] = useState<string | null>(null);
  const [host, setHost] = useState("");
  const [port, setPort] = useState("");
  const [error, setError] = useState<AppError | null>(null);
  const [busy, setBusy] = useState(false);
  const [forgetId, setForgetId] = useState<string | null>(null);
  const [formError, setFormError] = useState<AppError | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const [self, setSelf] = useState<DeviceSelf | null>(null);

  // Discovery starts almost instantly; keep "Searching…" up for a steady moment so the panel doesn't flicker,
  // and ignore repeat clicks while a search is already running.
  const searchingRef = useRef(false);
  const mounted = useRef(true);
  const runSearch = useCallback(async () => {
    if (searchingRef.current) return;
    searchingRef.current = true;
    setSearching(true);
    setError(null);
    const started = Date.now();
    try { await api.devicesDiscoverStart(); if (mounted.current) await refreshDevices(); }
    catch (e) { if (mounted.current) setError(toAppError(e)); }
    finally {
      window.setTimeout(() => {
        searchingRef.current = false;
        if (mounted.current) setSearching(false);
      }, Math.max(0, MIN_SEARCH_MS - (Date.now() - started)));
    }
  }, [refreshDevices]);
  const discover = runSearch;
  useEffect(() => {
    mounted.current = true;
    void runSearch();
    return () => {
      mounted.current = false;
      void api.devicesDiscoverStop().catch((e: unknown) => console.error("Could not stop discovery.", e));
    };
  }, [runSearch]);

  useEffect(() => {
    if (!hasCommand(state.backend?.ping, "device_self")) return;
    let active = true;
    api.deviceSelf().then((value) => { if (active) setSelf(value); })
      .catch((e: unknown) => console.error("Could not load this computer's address.", e));
    return () => { active = false; };
  }, [state.backend?.ping]);

  const manual = async () => {
    const clean = host.trim();
    const parsedPort = port.trim() ? Number(port) : undefined;
    if (!clean || (parsedPort !== undefined && (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535))) {
      setFormError({ code: "E_INVALID_INPUT", message: "Enter a host and a port between 1 and 65535.", retryable: false });
      return;
    }
    setBusy(true);
    setFormError(null);
    try {
      const added = await api.devicesAddManual({ host: clean, ...(parsedPort === undefined ? {} : { port: parsedPort }) });
      addDevice(added);
      setHighlight(added.deviceId);
      setHost("");
      setPort("");
    } catch (e) { setFormError(toAppError(e)); }
    finally { setBusy(false); }
  };
  const startPair = async (device: Device) => {
    setBusy(true);
    setError(null);
    try { await pair(device); }
    catch (e) { setError(toAppError(e)); }
    finally { setBusy(false); }
  };
  const forgetDevice = async (device: Device) => {
    setBusy(true);
    setError(null);
    try { await api.devicesForget({ deviceId: device.deviceId }); await refreshDevices(); setForgetId(null); }
    catch (e) { setError(toAppError(e)); }
    finally { setBusy(false); }
  };

  const copyAddress = async (address: string) => {
    try { await navigator.clipboard.writeText(address); setCopied(address); window.setTimeout(() => setCopied((value) => value === address ? null : value), 2000); }
    catch (e) { console.error("Could not copy the address.", e); }
  };

  const nearby = devices.filter((item) => item.state === "new" || item.state === "pairing");
  const paired = devices.filter((item) => item.state === "trusted" || item.state === "unavailable");
  const online = paired.filter((item) => item.state === "trusted").length;
  const selfAddress = self?.addresses[0] ? `${self.addresses[0]}${self.port !== 47800 ? `:${self.port}` : ""}` : null;
  const detailsBody = (item: Device) => <dl className="nd-dl">
    <div><dt>System</dt><dd>{osText(item.os, item.osVersion)}</dd></div>
    {item.address && <div><dt>Address</dt><dd className="path">{item.address}</dd></div>}
    {item.lastSeenAt && <div><dt>Last seen</dt><dd>{new Date(item.lastSeenAt).toLocaleString()}</dd></div>}
    <div><dt>Fingerprint</dt><dd className="path" title={item.fingerprint}>{item.fingerprint}</dd></div>
  </dl>;
  /** The arrow at the end of a row; what it opens appears below the row. */
  const details = (item: Device, action?: ReactNode) => <details className="nd-details"><summary aria-label={`Details for ${item.name}`}><ChevronDown size={18} aria-hidden="true" /></summary>{detailsBody(item)}{action}</details>;

  return (
    <div className="nd-page xfer-devs">
      <XferHead sub={paired.length ? `${online} of ${paired.length} paired ${paired.length === 1 ? "computer" : "computers"} online` : "Pair a computer to send files securely"} />
      {error && <div className="op-banner err" role="alert"><div className="op-banner-body"><b>{error.code === "E_DISCOVERY_BLOCKED" ? "Can’t search the network" : "Couldn’t reach nearby computers"}</b><span>{error.code === "E_INTERNAL" ? "Something unexpected went wrong." : error.message}{error.code === "E_DISCOVERY_BLOCKED" && " You can still add a computer by address."}</span></div>
        {error.retryable && <button className="btn sm" onClick={() => { void discover(); }}>Try Again</button>}</div>}
      {state.backend && !state.backend.capabilities.lanDiscovery && <div className="op-banner warn"><div className="op-banner-body"><span>Automatic discovery isn’t available on this computer. Add one by address.</span></div></div>}
      <div className="xfer-section">
        <div className="xfer-list">
          <section className="nd-discovery" aria-labelledby="nd-nearby-title">
            <div className="xfer-group-head"><h2 id="nd-nearby-title" className="xfer-group-title">Nearby computers</h2><span className="nd-status" role="status">{searching ? "Searching…" : `${nearby.length} found`}</span></div>
            {!nearby.length ? <p className="xfer-empty-line">{searching ? "Looking for computers running FilePorter on this network." : "No computers found yet. Make sure both computers are running FilePorter on the same network."}</p> : <ul className="xfer-rows">
              {nearby.map((item) => <li key={item.deviceId} className={cx("xfer-row nd-card", item.deviceId === highlight && "is-new")}>
                <div className="xfer-main">
                  <div className="xfer-text"><b className="xfer-name" title={item.name}>{item.name}</b><span className="xfer-about">{osText(item.os, item.osVersion)}{item.state === "pairing" ? ", compare the code on both computers" : ""}</span></div>
                  <span className="sr"><DeviceStatus state={item.state} /></span>
                  {item.state === "new" && <button className="btn sm" disabled={busy} aria-label={`Pair with ${item.name}…`} onClick={() => { void startPair(item); }}>Pair…</button>}
                </div>
                {details(item)}
              </li>)}
            </ul>}
          </section>

          <section className="nd-paired" aria-labelledby="nd-paired-title">
            <div className="xfer-group-head"><h2 id="nd-paired-title" className="xfer-group-title">Paired computers</h2></div>
            {!paired.length ? <p className="xfer-empty-line">No paired computers yet. Pair one from Nearby computers to start sending files.</p> : <ul className="xfer-rows">
              {paired.map((item) => <li key={item.deviceId} className={cx("xfer-row nd-card", item.state === "trusted" && "online", item.deviceId === highlight && "is-new")}>
                <div className="xfer-main">
                  <span className={cx("xfer-ico", item.state === "trusted" ? "ok" : "mute")} aria-hidden="true">{item.state === "trusted" ? <Check size={14} strokeWidth={2.6} /> : <Square size={12} strokeWidth={3} />}</span>
                  <div className="xfer-text"><b className="xfer-name" title={item.name}>{item.name}</b><span className="xfer-about">{osText(item.os, item.osVersion)}, {item.state === "trusted" ? "online" : item.lastSeenAt ? `last seen ${ago(item.lastSeenAt)}` : "offline"}</span></div>
                  {item.state === "trusted" && <button className="btn sm" onClick={() => { selectDevice(item.deviceId); go("send"); }}>Send Files</button>}
                </div>
                {forgetId === item.deviceId ? <div className="nd-confirm" role="alert"><span><b>Forget {item.name}?</b> You’ll need to pair again to send files.</span>
                  <span className="xfer-btns"><button className="btn sm" onClick={() => setForgetId(null)}>Cancel</button><button className="btn sm dan" disabled={busy} onClick={() => { void forgetDevice(item); }}>Forget</button></span></div>
                  : details(item, <button className="btn sm" onClick={() => setForgetId(item.deviceId)}>Forget…</button>)}
              </li>)}
            </ul>}
          </section>

          <section className="nd-add" aria-labelledby="nd-add-title">
            <div className="xfer-group-head"><h2 id="nd-add-title" className="xfer-group-title">Add a computer by address</h2></div>
            <form className="nd-form" noValidate onSubmit={(e) => { e.preventDefault(); void manual(); }}>
              <label className="nd-field nd-field-host"><span>Address</span>
                <input type="text" aria-label="IP address or host name" placeholder="192.168.1.20" value={host} aria-invalid={!!formError && (formError.code !== "E_INVALID_INPUT" || !host.trim())} aria-describedby={formError ? "nd-form-error" : undefined}
                  onChange={(e) => { setHost(e.target.value); setFormError(null); }} />
              </label>
              <label className="nd-field nd-field-port"><span>Port</span>
                <input type="text" inputMode="numeric" placeholder="47800" value={port} aria-invalid={formError?.code === "E_INVALID_INPUT" && !!host.trim()}
                  onChange={(e) => { setPort(e.target.value); setFormError(null); }} />
              </label>
              {formError && <p id="nd-form-error" className="nd-form-error" role="alert">{formError.message}</p>}
              <div className="xfer-line"><span className="xfer-line-text wrap"><b>Add this computer</b><span>For when it doesn’t show up on its own</span></span><button className="btn sm" aria-label="Add this computer" disabled={busy || !host.trim()}>Add</button></div>
            </form>
          </section>

          <section className="nd-self-wrap" aria-labelledby="nd-self-title">
            <div className="xfer-group-head"><h2 id="nd-self-title" className="xfer-group-title">This computer</h2></div>
            {self ? <div className="xfer-line nd-self">
              <span className="xfer-line-text"><b title={self.name}>{self.name}</b><span>{selfAddress ? <>{self.addresses[0]}, port {self.port}</> : "No network address right now"}</span></span>
              {selfAddress && <button type="button" className="btn sm" onClick={() => { void copyAddress(selfAddress); }} aria-label={`Copy address ${selfAddress}`}>{copied === selfAddress ? "Copied" : "Copy"}</button>}
            </div> : <p className="xfer-empty-line">{hasCommand(state.backend?.ping, "device_self") ? <Busy block={false}>Loading this device…</Busy> : "Not available in this version."}</p>}
          </section>
        </div>
        <div className="xfer-foot"><div className="xfer-btns"><button className="btn pri" disabled={searching} onClick={() => { void discover(); }}>{searching ? "Searching…" : "Search Again"}</button></div></div>
      </div>
    </div>
  );
}

function ago(iso: string) {
  const minutes = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));
  if (!Number.isFinite(minutes)) return "";
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} ${hours === 1 ? "hour" : "hours"} ago`;
  const days = Math.round(hours / 24);
  return `${days} ${days === 1 ? "day" : "days"} ago`;
}
