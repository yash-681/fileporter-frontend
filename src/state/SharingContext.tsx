import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { AppError } from "@bindings/AppError";
import type { Device } from "@bindings/Device";
import type { InterruptReason } from "@bindings/InterruptReason";
import type { PairIncoming } from "@bindings/PairIncoming";
import type { PickedItems } from "@bindings/PickedItems";
import type { TransferConflict } from "@bindings/TransferConflict";
import type { TransferIncoming } from "@bindings/TransferIncoming";
import type { TransferState } from "@bindings/TransferState";
import type { TransferSummary } from "@bindings/TransferSummary";
import { api } from "../backend/api";
import { isDesktop, toAppError } from "../backend/call";
import { onAppWideEvent, track } from "../backend/events";
import { feedBrain } from "../brain/feed";
import { FINAL_TRANSFER_STATES } from "../lib/transfers";
import { clearTransferProgress, setTransferProgress } from "./transferProgress";
import { useApp } from "./AppContext";

export interface Pairing {
  pairingId: string;
  deviceId: string;
  deviceName: string;
  code: string;
  expiresAt: string;
  incoming: boolean;
  approved: boolean;
}

export interface OutgoingTransfer {
  selection: PickedItems | null;
  deviceId: string | null;
  transferId: string | null;
  state: TransferState | null;
  error: AppError | null;
  reason: InterruptReason | null;
}

const emptySend = (): OutgoingTransfer => ({ selection: null, deviceId: null, transferId: null, state: null, error: null, reason: null });
const terminal = (state: TransferState) => FINAL_TRANSFER_STATES.includes(state);

interface SharingValue {
  devices: Device[];
  refreshDevices: () => Promise<void>;
  addDevice: (device: Device) => void;
  pair: (device: Device) => Promise<void>;
  pairings: Pairing[];
  respondPair: (pairing: Pairing, accept: boolean) => Promise<void>;
  incoming: TransferIncoming[];
  conflicts: TransferConflict[];
  accept: (transferId: string, folderId?: string) => Promise<void>;
  decline: (transferId: string) => Promise<void>;
  resolve: (conflict: TransferConflict, choice: "keepBoth" | "replace" | "skip", applyToAll: boolean) => Promise<void>;
  transferVersion: number;
  send: OutgoingTransfer;
  selectItems: (mode: "files" | "folder") => Promise<void>;
  selectDevice: (id: string) => void;
  startSend: () => Promise<void>;
  cancelSend: () => Promise<void>;
  retrySend: () => Promise<void>;
  resumeTransfer: (transferId: string) => Promise<void>;
  /** Sends an earlier transfer again and follows it on the Send screen. */
  retryTransfer: (entry: Pick<TransferSummary, "transferId" | "deviceId" | "title" | "fileCount" | "totalBytes">) => Promise<void>;
  resetSend: () => void;
}

const SharingContext = createContext<SharingValue | null>(null);

export function SharingProvider({ children }: { children: ReactNode }) {
  const { toast, go } = useApp();
  const [devices, setDevices] = useState<Device[]>([]);
  const [pairings, setPairings] = useState<Pairing[]>([]);
  const [incoming, setIncoming] = useState<TransferIncoming[]>([]);
  const [conflicts, setConflicts] = useState<TransferConflict[]>([]);
  const [transferVersion, setTransferVersion] = useState(0);
  const [send, setSend] = useState<OutgoingTransfer>(emptySend);
  const deviceRevision = useRef(0);
  const pairStops = useRef(new Map<string, () => void>());
  const sendStop = useRef<(() => void) | null>(null);
  const applyAll = useRef(new Set<string>());
  const devicesNow = useRef(devices);
  devicesNow.current = devices;
  /** The transfer the brain is showing while files move, and the computer it goes to. */
  const moving = useRef<string | null>(null);
  const dest = useRef<"mac" | "pc">("mac");

  const addDevice = useCallback((device: Device) => {
    deviceRevision.current++;
    setDevices((items) => [...items.filter((item) => item.deviceId !== device.deviceId), device]);
  }, []);

  const refreshDevices = useCallback(async () => {
    const revision = deviceRevision.current;
    const items = await api.devicesList();
    if (revision !== deviceRevision.current) return refreshDevices();
    setDevices(items);
  }, []);

  const followPair = useCallback((pairingId: string) => {
    if (pairStops.current.has(pairingId)) return;
    let stop = () => {};
    stop = track(pairingId, (event) => {
      if (event.name !== "pair://result") return;
      setPairings((items) => items.filter((item) => item.pairingId !== pairingId));
      const { outcome, error } = event.payload;
      toast(outcome === "approved" ? "Pairing approved on both computers." : error?.message ?? `Pairing ${outcome}.`);
      void refreshDevices().catch((e: unknown) => toast(toAppError(e).message));
      queueMicrotask(() => { stop(); pairStops.current.delete(pairingId); });
    });
    pairStops.current.set(pairingId, stop);
  }, [refreshDevices, toast]);

  useEffect(() => {
    if (!isDesktop()) return;
    const onIncomingPair = (payload: PairIncoming) => {
      setPairings((items) => items.some((item) => item.pairingId === payload.pairingId) ? items : [
        ...items,
        { pairingId: payload.pairingId, deviceId: payload.device.deviceId, deviceName: payload.device.name, code: payload.code, expiresAt: payload.expiresAt, incoming: true, approved: false },
      ]);
      followPair(payload.pairingId);
    };
    const aim = (deviceId: string) => {
      const os = devicesNow.current.find((item) => item.deviceId === deviceId)?.os;
      if (os) dest.current = os === "macos" ? "mac" : "pc";
    };
    const off = onAppWideEvent((event) => {
      if (event.name === "device://found" || event.name === "device://updated") addDevice(event.payload.device);
      else if (event.name === "device://lost") {
        deviceRevision.current++;
        setDevices((items) => items.filter((item) => item.deviceId !== event.payload.deviceId));
      } else if (event.name === "pair://incoming") onIncomingPair(event.payload);
      else if (event.name === "transfer://incoming") {
        setIncoming((items) => items.some((item) => item.transferId === event.payload.transferId) ? items : [...items, event.payload]);
        toast(`Incoming transfer from ${event.payload.device.name}.`, "Open", () => go("transfers"), 10000);
      } else if (event.name === "transfer://conflict") {
        if (!applyAll.current.has(event.payload.transferId)) {
          setConflicts((items) => items.some((item) => item.transferId === event.payload.transferId && item.itemId === event.payload.itemId) ? items : [...items, event.payload]);
        }
      } else if (event.name === "transfer://progress") {
        const { transferId, deviceId, bytesDone, totalBytes } = event.payload;
        setTransferProgress(event.payload);
        moving.current = transferId;
        aim(deviceId);
        feedBrain("send", { live: true, p: totalBytes ? Math.min(1, Math.round((bytesDone / totalBytes) * 1000) / 1000) : 0, dest: dest.current });
      } else if (event.name === "transfer://state") {
        setTransferVersion((value) => value + 1);
        if (["transferring", "verifying", "completed", "failed", "cancelled", "declined"].includes(event.payload.state)) {
          setIncoming((items) => items.filter((item) => item.transferId !== event.payload.transferId));
        }
        if (terminal(event.payload.state)) {
          setConflicts((items) => items.filter((item) => item.transferId !== event.payload.transferId));
          clearTransferProgress(event.payload.transferId);
          if (moving.current === event.payload.transferId) {
            moving.current = null;
            const ok = event.payload.state === "completed";
            feedBrain("send", ok ? { live: false, p: 1, ok, dest: dest.current } : { live: false, p: 0, dest: dest.current });
          }
          applyAll.current.delete(event.payload.transferId);
        }
      }
    });
    void refreshDevices().catch((e: unknown) => toast(toAppError(e).message));
    return () => { off(); };
  }, [addDevice, followPair, refreshDevices, toast, go]);

  // At rest the brain shows the computer chosen on the Send screen; a new transfer starts from an empty one.
  const chosenOs = devices.find((item) => item.deviceId === send.deviceId)?.os;
  useEffect(() => {
    if (chosenOs) dest.current = chosenOs === "macos" ? "mac" : "pc";
    if (moving.current) return;
    const ok = send.state === "completed";
    feedBrain("send", ok ? { live: false, p: 1, ok, dest: dest.current } : { live: false, p: 0, dest: dest.current });
  }, [chosenOs, send.transferId, send.state]);

  const pair = async (device: Device) => {
    const started = await api.pairRequest({ deviceId: device.deviceId });
    setPairings((items) => [...items, { ...started, deviceName: device.name, incoming: false, approved: false }]);
    followPair(started.pairingId);
  };
  const respondPair = async (pairing: Pairing, accept: boolean) => {
    if (accept) {
      await api.pairRespond({ pairingId: pairing.pairingId, accept: true });
      setPairings((items) => items.map((item) => item.pairingId === pairing.pairingId ? { ...item, approved: true } : item));
    } else {
      if (pairing.incoming && !pairing.approved) await api.pairRespond({ pairingId: pairing.pairingId, accept: false });
      else await api.pairCancel({ pairingId: pairing.pairingId });
      setPairings((items) => items.filter((item) => item.pairingId !== pairing.pairingId));
    }
  };
  const accept = async (transferId: string, folderId?: string) => {
    await api.transferAccept({ transferId, ...(folderId ? { destFolderId: folderId } : {}) });
    setIncoming((items) => items.filter((item) => item.transferId !== transferId));
  };
  const decline = async (transferId: string) => {
    await api.transferDecline({ transferId });
    setIncoming((items) => items.filter((item) => item.transferId !== transferId));
  };
  const resolve = async (conflict: TransferConflict, choice: "keepBoth" | "replace" | "skip", all: boolean) => {
    await api.transferResolveConflict({ transferId: conflict.transferId, itemId: conflict.itemId, choice, applyToAll: all });
    if (all) applyAll.current.add(conflict.transferId);
    setConflicts((items) => items.filter((item) => item.transferId !== conflict.transferId || (!all && item.itemId !== conflict.itemId)));
  };
  const followSend = (transferId: string) => {
    sendStop.current?.();
    setSend((previous) => ({ ...previous, transferId, state: "queued", error: null, reason: null }));
    let stop = () => {};
    stop = track(transferId, (event) => {
      if (event.name === "transfer://state") {
        setSend((previous) => previous.transferId === transferId ? { ...previous, state: event.payload.state, error: event.payload.error ?? null, reason: event.payload.reason ?? null } : previous);
        if (terminal(event.payload.state)) queueMicrotask(() => { stop(); if (sendStop.current === stop) sendStop.current = null; });
      }
    });
    sendStop.current = stop;
  };
  const selectItems = async (mode: "files" | "folder") => {
    const selection = await api.transferPickItems({ mode });
    if (selection.selectionId) setSend((previous) => ({ ...emptySend(), deviceId: previous.deviceId, selection }));
  };
  const selectDevice = (id: string) => setSend((previous) => ({ ...previous, deviceId: id }));
  const startSend = async () => {
    if (!send.deviceId || !send.selection?.selectionId) return;
    const device = devices.find((item) => item.deviceId === send.deviceId);
    if (device?.state !== "trusted") throw { code: "E_NOT_PAIRED", message: "Choose a trusted device.", retryable: false } satisfies AppError;
    const started = await api.transferSend({ deviceId: send.deviceId, selectionId: send.selection.selectionId });
    followSend(started.transferId);
  };
  const cancelSend = async () => {
    if (send.transferId) await api.transferCancel({ transferId: send.transferId });
  };
  const retrySend = async () => {
    if (!send.transferId) return;
    const started = await api.transferRetry({ transferId: send.transferId });
    followSend(started.transferId);
  };
  const resumeTransfer = async (transferId: string) => {
    await api.transferResume({ transferId });
  };
  const retryTransfer = async ({ transferId, deviceId, title, fileCount, totalBytes }: Parameters<SharingValue["retryTransfer"]>[0]) => {
    if (send.transferId && send.state && !terminal(send.state)) {
      throw { code: "E_INVALID_INPUT", message: "Finish or cancel the current transfer before retrying another.", retryable: false } satisfies AppError;
    }
    const started = await api.transferRetry({ transferId });
    // The files were picked earlier, so the whole transfer is shown as one line.
    setSend({ ...emptySend(), deviceId, selection: { items: [{ name: title, isFolder: fileCount > 1, fileCount, sizeBytes: totalBytes }], totalBytes } });
    followSend(started.transferId);
  };
  const resetSend = () => {
    if (send.transferId && send.state && !terminal(send.state)) return;
    sendStop.current?.();
    sendStop.current = null;
    setSend(emptySend());
  };

  return <SharingContext.Provider value={{ devices, refreshDevices, addDevice, pair, pairings, respondPair, incoming, conflicts, accept, decline, resolve, transferVersion, send, selectItems, selectDevice, startSend, cancelSend, retrySend, resumeTransfer, retryTransfer, resetSend }}>{children}</SharingContext.Provider>;
}

export function useSharing() {
  const value = useContext(SharingContext);
  if (!value) throw new Error("useSharing must be used inside SharingProvider");
  return value;
}
