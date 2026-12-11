import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { desktopApi } from "./api";
import { useMonitorAccess } from "./access";
import type { PublicationModerationFlag, PublicationModerationSnapshot, PublicationSummary, WorkroomProfile } from "./types";
import {
  clearPublicationFlags,
  excludePublication,
  flagPublication,
  listPublicationModeration,
  loadWorkroomConfig,
  loadWorkroomSession,
  unflagPublication,
} from "./workroom";

const CACHE_KEY = "monitor-publication-moderation-cache-v1";
const EMPTY: PublicationModerationSnapshot = { flags: [], exclusions: [] };

type ModerationContextValue = {
  snapshot: PublicationModerationSnapshot;
  profile: WorkroomProfile | null;
  ready: boolean;
  busyDocumentUid: string | null;
  flagsFor: (documentUid: string) => PublicationModerationFlag[];
  isOwnFlag: (documentUid: string) => boolean;
  toggleFlag: (item: PublicationSummary) => Promise<void>;
  clearFlags: (item: PublicationSummary) => Promise<void>;
  exclude: (item: PublicationSummary) => Promise<void>;
  refresh: (announce?: boolean) => Promise<void>;
};

const ModerationContext = createContext<ModerationContextValue | null>(null);

function loadCached(monitorKey = desktopApi.activeMonitorKey()): PublicationModerationSnapshot {
  try {
    const parsed = JSON.parse(localStorage.getItem(`${CACHE_KEY}:${monitorKey}`) ?? (monitorKey === "social_economic" ? localStorage.getItem(CACHE_KEY) : null) ?? "null") as PublicationModerationSnapshot | null;
    return parsed && Array.isArray(parsed.flags) && Array.isArray(parsed.exclusions) ? parsed : EMPTY;
  } catch {
    return EMPTY;
  }
}

function saveCached(snapshot: PublicationModerationSnapshot, monitorKey: string) {
  localStorage.setItem(`${CACHE_KEY}:${monitorKey}`, JSON.stringify(snapshot));
}

function sameSnapshot(a: PublicationModerationSnapshot, b: PublicationModerationSnapshot) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function openWorkroom() {
  window.dispatchEvent(new CustomEvent("monitor:workroom-compose", { detail: null }));
}

export function ModerationProvider({ children }: { children: ReactNode }) {
  const [monitorKey, setMonitorKey] = useState(desktopApi.activeMonitorKey);
  useEffect(() => {
    const changed = () => { setMonitorKey(desktopApi.activeMonitorKey()); setSnapshot(loadCached()); setReady(false); };
    window.addEventListener("monitor:changed", changed);
    return () => window.removeEventListener("monitor:changed", changed);
  }, []);
  const [snapshot, setSnapshot] = useState<PublicationModerationSnapshot>(loadCached);
  const { profile } = useMonitorAccess();
  const applied = useRef<{ monitorKey: string; userId: string; snapshot: PublicationModerationSnapshot } | null>(null);
  const inFlight = useRef<Promise<void> | null>(null);
  const [ready, setReady] = useState(false);
  const [busyDocumentUid, setBusyDocumentUid] = useState<string | null>(null);
  const snapshotRef = useRef(snapshot);
  useEffect(() => { snapshotRef.current = snapshot; }, [snapshot]);

  const refresh = useCallback(async (announce = false) => {
    // Serialize periodic and explicit refreshes; an action must get a fresh
    // snapshot after any older in-flight read, never reuse that older result.
    if (inFlight.current) {
      if (!announce) return;
      await inFlight.current;
    }
    if (inFlight.current) return;
    const task = (async () => {
      const config = loadWorkroomConfig();
      const session = loadWorkroomSession();
      if (!config.url.trim() || !config.anonKey.trim() || !session) { setReady(false); return; }
      const current = () => desktopApi.activeMonitorKey() === monitorKey &&
        loadWorkroomSession()?.userId === session.userId;
      try {
        const result = await listPublicationModeration(config, session, monitorKey);
        if (!current()) return;
        const previous = applied.current;
        if (!previous || previous.monitorKey !== monitorKey || previous.userId !== session.userId || !sameSnapshot(previous.snapshot, result.snapshot)) {
          await desktopApi.replaceModerationSnapshotFor(monitorKey, result.snapshot);
          if (!current()) return;
          applied.current = { monitorKey, userId: session.userId, snapshot: result.snapshot };
        }
        const changed = !sameSnapshot(snapshotRef.current, result.snapshot);
        snapshotRef.current = result.snapshot;
        if (changed) { setSnapshot(result.snapshot); saveCached(result.snapshot, monitorKey); }
        setReady(true);
        if (changed || announce) window.dispatchEvent(new Event("monitor:moderation-changed"));
      } catch {
        if (current()) setReady(false);
      }
    })();
    inFlight.current = task;
    try { await task; }
    finally { if (inFlight.current === task) inFlight.current = null; }
  }, [monitorKey]);

  useEffect(() => {
    void refresh(true);
    const interval = window.setInterval(() => refresh(false), 30_000);
    const onAuth = () => refresh(true);
    window.addEventListener("monitor:workroom-session-changed", onAuth);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("monitor:workroom-session-changed", onAuth);
    };
  }, [refresh]);

  const action = useCallback(async (documentUid: string, run: (config: ReturnType<typeof loadWorkroomConfig>, session: NonNullable<ReturnType<typeof loadWorkroomSession>>) => Promise<unknown>) => {
    const config = loadWorkroomConfig();
    const session = loadWorkroomSession();
    if (!config.url.trim() || !config.anonKey.trim() || !session) {
      openWorkroom();
      return;
    }
    setBusyDocumentUid(documentUid);
    try {
      await run(config, session);
      await refresh(true);
    } finally {
      setBusyDocumentUid(null);
    }
  }, [refresh]);

  const flagsByDocument = useMemo(() => {
    const map = new Map<string, PublicationModerationFlag[]>();
    for (const flag of snapshot.flags) {
      const list = map.get(flag.documentUid) ?? [];
      list.push(flag);
      map.set(flag.documentUid, list);
    }
    return map;
  }, [snapshot.flags]);

  const flagsFor = useCallback((documentUid: string) => flagsByDocument.get(documentUid) ?? [], [flagsByDocument]);
  const isOwnFlag = useCallback((documentUid: string) => Boolean(profile && flagsFor(documentUid).some((flag) => flag.userId === profile.id)), [flagsFor, profile]);

  const toggleFlag = useCallback(async (item: PublicationSummary) => {
    const own = isOwnFlag(item.documentUid);
    await action(item.documentUid, (config, session) => own
      ? unflagPublication(config, session, item.documentUid, monitorKey)
      : flagPublication(config, session, item.documentUid, monitorKey));
  }, [action, isOwnFlag, monitorKey]);

  const clearFlags = useCallback(async (item: PublicationSummary) => {
    if (!profile?.isAdmin) return;
    await action(item.documentUid, (config, session) => clearPublicationFlags(config, session, item.documentUid, monitorKey));
  }, [action, profile?.isAdmin, monitorKey]);

  const exclude = useCallback(async (item: PublicationSummary) => {
    if (!profile?.isAdmin) return;
    await action(item.documentUid, (config, session) => excludePublication(config, session, item.documentUid, monitorKey));
  }, [action, profile?.isAdmin, monitorKey]);

  const value = useMemo<ModerationContextValue>(() => ({
    snapshot,
    profile,
    ready,
    busyDocumentUid,
    flagsFor,
    isOwnFlag,
    toggleFlag,
    clearFlags,
    exclude,
    refresh,
  }), [snapshot, profile, ready, busyDocumentUid, flagsFor, isOwnFlag, toggleFlag, clearFlags, exclude, refresh]);

  return <ModerationContext.Provider value={value}>{children}</ModerationContext.Provider>;
}

export function useModeration() {
  const value = useContext(ModerationContext);
  if (!value) throw new Error("useModeration must be used inside ModerationProvider");
  return value;
}
