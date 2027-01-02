import { invoke } from "@tauri-apps/api/core";
import { getVersion } from "@tauri-apps/api/app";
import type {
  WorkroomConfig,
  WorkroomMessage,
  WorkroomProfile,
  WorkroomSession,
  PublicationModerationFlag,
  PublicationModerationExclusion,
  PublicationModerationSnapshot,
  AccessRequestLocalState,
  AdminSnapshot,
  MonitorAccessState,
} from "./types";

const CONFIG_KEY = "monitor-workroom-network-config-v1";
const SESSION_KEY = "monitor-workroom-network-session-v1";
const PERSIST_CONFIG_KEY = "workroom.config.v1";
const PERSIST_SESSION_KEY = "workroom.session.v1";
const DEFAULT_WORKROOM_CONFIG: WorkroomConfig = {
  url: "https://kcmmnngcjfmyjzzczvko.supabase.co",
  anonKey: "sb_publishable_YBBgEf75Jl6TRlSIgILGgQ_uz15ucef",
  roomKey: "sep-monitor",
};
const CACHE_PREFIX = "monitor-workroom-message-cache-v1";
const READ_PREFIX = "monitor-workroom-last-read-v1";
const ACCESS_REQUEST_KEY = "monitor-access-request-v1";

function normalizeBaseUrl(value: string) {
  return value.trim().replace(/\/+$/, "");
}

function configScope(config: WorkroomConfig) {
  return `${normalizeBaseUrl(config.url)}::${config.roomKey.trim() || "sep-monitor"}`;
}

function cacheKey(config: WorkroomConfig, userId: string) {
  return `${CACHE_PREFIX}:${configScope(config)}:${userId}`;
}

function readKey(config: WorkroomConfig, userId: string) {
  return `${READ_PREFIX}:${configScope(config)}:${userId}`;
}

function parseJson<T>(raw: string | null): T | null {
  if (!raw) return null;
  try { return JSON.parse(raw) as T; } catch { return null; }
}

export function loadWorkroomConfig(): WorkroomConfig {
  const parsed = parseJson<Partial<WorkroomConfig>>(localStorage.getItem(CONFIG_KEY));
  return {
    url: typeof parsed?.url === "string" && parsed.url.trim() ? parsed.url : DEFAULT_WORKROOM_CONFIG.url,
    anonKey: typeof parsed?.anonKey === "string" && parsed.anonKey.trim() ? parsed.anonKey : DEFAULT_WORKROOM_CONFIG.anonKey,
    roomKey: typeof parsed?.roomKey === "string" && parsed.roomKey.trim() ? parsed.roomKey : DEFAULT_WORKROOM_CONFIG.roomKey,
  };
}

async function persistentGet(key: string) {
  try { return await invoke<string | null>("get_app_setting", { key }); } catch { return null; }
}
async function persistentSet(key: string, value: string) {
  try { await invoke<void>("set_app_setting", { key, value }); } catch { /* localStorage remains compatibility fallback */ }
}
async function persistentDelete(key: string) {
  try { await invoke<void>("delete_app_setting", { key }); } catch { /* best effort */ }
}

export async function hydrateWorkroomPersistence() {
  const localConfig = loadWorkroomConfig();
  const storedConfigRaw = await persistentGet(PERSIST_CONFIG_KEY);
  const storedConfig = parseJson<Partial<WorkroomConfig>>(storedConfigRaw);
  const config: WorkroomConfig = storedConfig ? {
    url: typeof storedConfig.url === "string" && storedConfig.url.trim() ? storedConfig.url : DEFAULT_WORKROOM_CONFIG.url,
    anonKey: typeof storedConfig.anonKey === "string" && storedConfig.anonKey.trim() ? storedConfig.anonKey : DEFAULT_WORKROOM_CONFIG.anonKey,
    roomKey: typeof storedConfig.roomKey === "string" && storedConfig.roomKey.trim() ? storedConfig.roomKey : DEFAULT_WORKROOM_CONFIG.roomKey,
  } : localConfig;
  localStorage.setItem(CONFIG_KEY, JSON.stringify(config));
  if (!storedConfigRaw) await persistentSet(PERSIST_CONFIG_KEY, JSON.stringify(config));

  const localSession = loadWorkroomSession();
  const storedSessionRaw = await persistentGet(PERSIST_SESSION_KEY);
  const storedSession = parseJson<WorkroomSession>(storedSessionRaw);
  const session = storedSession ?? localSession;
  if (session) {
    localStorage.setItem(SESSION_KEY, JSON.stringify(session));
    if (!storedSessionRaw) await persistentSet(PERSIST_SESSION_KEY, JSON.stringify(session));
  }
  return { config, session };
}

export function saveWorkroomConfig(config: WorkroomConfig) {
  const normalized = {
    url: normalizeBaseUrl(config.url),
    anonKey: config.anonKey.trim(),
    roomKey: config.roomKey.trim() || "sep-monitor",
  };
  localStorage.setItem(CONFIG_KEY, JSON.stringify(normalized));
  void persistentSet(PERSIST_CONFIG_KEY, JSON.stringify(normalized));
  return normalized;
}

export function clearWorkroomConfig() {
  localStorage.removeItem(CONFIG_KEY);
  void persistentDelete(PERSIST_CONFIG_KEY);
  clearWorkroomSession();
}

export function loadWorkroomSession(): WorkroomSession | null {
  return parseJson<WorkroomSession>(localStorage.getItem(SESSION_KEY));
}

export function saveWorkroomSession(session: WorkroomSession) {
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  void persistentSet(PERSIST_SESSION_KEY, JSON.stringify(session));
}

export function clearWorkroomSession() {
  if (typeof window !== "undefined") window.dispatchEvent(new Event("monitor-workroom-session-cleared"));
  localStorage.removeItem(SESSION_KEY);
  moderationRevisions.clear();
  void persistentDelete(PERSIST_SESSION_KEY);
}

export function loadCachedMessages(config: WorkroomConfig, userId?: string): WorkroomMessage[] {
  return userId ? parseJson<WorkroomMessage[]>(localStorage.getItem(cacheKey(config, userId))) ?? [] : [];
}

function saveCachedMessages(config: WorkroomConfig, userId: string, messages: WorkroomMessage[]) {
  localStorage.setItem(cacheKey(config, userId), JSON.stringify(messages.slice(0, 120)));
}

export function loadLastRead(config: WorkroomConfig, userId: string): string {
  return localStorage.getItem(readKey(config, userId)) ?? "";
}

export function markWorkroomRead(config: WorkroomConfig, userId: string, at: string) {
  if (Date.parse(at) > (Date.parse(loadLastRead(config, userId)) || 0)) {
    localStorage.setItem(readKey(config, userId), at);
  }
}

function assertConfigured(config: WorkroomConfig) {
  if (!config.url.trim() || !config.anonKey.trim()) throw new Error("WORKROOM_NOT_CONFIGURED");
}

async function readResponse(response: Response) {
  const text = await response.text();
  if (!text) return null;
  try { return JSON.parse(text) as unknown; } catch { return text; }
}

function messageFromRow(row: Record<string, unknown>): WorkroomMessage {
  return {
    id: String(row.id ?? ""),
    roomKey: String(row.room_key ?? "sep-monitor"),
    kind: row.kind === "announcement" ? "announcement" : "note",
    authorId: String(row.author_id ?? ""),
    authorName: String(row.author_name ?? ""),
    text: String(row.text ?? ""),
    publicationTitle: row.publication_title ? String(row.publication_title) : null,
    publicationUrl: row.publication_url ? String(row.publication_url) : null,
    pinned: Boolean(row.pinned),
    createdAt: String(row.created_at ?? ""),
    updatedAt: String(row.updated_at ?? row.created_at ?? ""),
    recipientId: row.recipient_id ? String(row.recipient_id) : undefined,
    readAt: row.read_at ? String(row.read_at) : null,
  };
}

function sessionFromAuth(payload: Record<string, unknown>): WorkroomSession {
  const user = (payload.user ?? {}) as Record<string, unknown>;
  const expiresIn = Number(payload.expires_in ?? 3600);
  return {
    accessToken: String(payload.access_token ?? ""),
    refreshToken: String(payload.refresh_token ?? ""),
    expiresAt: Date.now() + Math.max(60, expiresIn) * 1000,
    userId: String(user.id ?? ""),
    email: String(user.email ?? ""),
  };
}

async function authRequest(config: WorkroomConfig, path: string, body: unknown) {
  assertConfigured(config);
  const response = await fetch(`${normalizeBaseUrl(config.url)}${path}`, {
    method: "POST",
    headers: {
      apikey: config.anonKey,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  const payload = await readResponse(response);
  if (!response.ok) {
    const detail = typeof payload === "string" ? payload : JSON.stringify(payload);
    throw new Error(`AUTH_${response.status}: ${detail}`);
  }
  return payload as Record<string, unknown>;
}

export async function signInWorkroom(config: WorkroomConfig, email: string, password: string) {
  const payload = await authRequest(config, "/auth/v1/token?grant_type=password", { email, password });
  const session = sessionFromAuth(payload);
  if (!session.accessToken || !session.refreshToken || !session.userId) throw new Error("AUTH_INVALID_RESPONSE");
  saveWorkroomSession(session);
  return session;
}

export async function requestExistingUserMagicLink(config: WorkroomConfig, email: string) {
  await authRequest(config, "/auth/v1/otp", {
    email: email.trim().toLowerCase(),
    create_user: false,
  });
}

function parseSupabaseAuthLink(link: string) {
  let url: URL;
  try { url = new URL(link.trim()); }
  catch { throw new Error("AUTH_LINK_INVALID"); }
  const tokenHash = url.searchParams.get("token_hash") || url.searchParams.get("token") || "";
  const type = url.searchParams.get("type") || "";
  if (!tokenHash || !["magiclink", "recovery", "email"].includes(type)) throw new Error("AUTH_LINK_INVALID");
  return { tokenHash, type };
}

export async function verifySupabaseAuthLink(config: WorkroomConfig, link: string) {
  const { tokenHash, type } = parseSupabaseAuthLink(link);
  const payload = await authRequest(config, "/auth/v1/verify", {
    token_hash: tokenHash,
    type,
  });
  const session = sessionFromAuth(payload);
  if (!session.accessToken || !session.refreshToken || !session.userId) throw new Error("AUTH_INVALID_RESPONSE");
  saveWorkroomSession(session);
  return session;
}

export async function setWorkroomPassword(config: WorkroomConfig, session: WorkroomSession, password: string) {
  const active = await ensureWorkroomSession(config, session);
  const response = await fetch(`${normalizeBaseUrl(config.url)}/auth/v1/user`, {
    method: "PUT",
    headers: {
      apikey: config.anonKey,
      Authorization: `Bearer ${active.accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ password }),
  });
  const payload = await readResponse(response);
  if (!response.ok) {
    const detail = typeof payload === "string" ? payload : JSON.stringify(payload);
    throw new Error(`AUTH_${response.status}: ${detail}`);
  }
  return active;
}

async function refreshSession(config: WorkroomConfig, session: WorkroomSession) {
  const payload = await authRequest(config, "/auth/v1/token?grant_type=refresh_token", { refresh_token: session.refreshToken });
  const next = sessionFromAuth(payload);
  saveWorkroomSession(next);
  return next;
}

export async function ensureWorkroomSession(config: WorkroomConfig, session: WorkroomSession | null) {
  if (!session) throw new Error("AUTH_REQUIRED");
  if (session.expiresAt - Date.now() > 60_000) return session;
  try { return await refreshSession(config, session); }
  catch (error) { clearWorkroomSession(); throw error; }
}

async function apiRequest(
  config: WorkroomConfig,
  session: WorkroomSession,
  path: string,
  init: RequestInit = {},
) {
  const active = await ensureWorkroomSession(config, session);
  const response = await fetch(`${normalizeBaseUrl(config.url)}${path}`, {
    ...init,
    headers: {
      apikey: config.anonKey,
      Authorization: `Bearer ${active.accessToken}`,
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
  });
  const payload = await readResponse(response);
  if (response.status === 401) {
    clearWorkroomSession();
    throw new Error("AUTH_REQUIRED");
  }
  if (!response.ok) {
    const detail = typeof payload === "string" ? payload : JSON.stringify(payload);
    throw new Error(`WORKROOM_${response.status}: ${detail}`);
  }
  return { payload, session: active };
}

export async function getWorkroomProfile(config: WorkroomConfig, session: WorkroomSession) {
  const params = new URLSearchParams({
    select: "id,display_name,email,is_admin,name_confirmed,status,locale",
    id: `eq.${session.userId}`,
    limit: "1",
  });
  const { payload, session: active } = await apiRequest(config, session, `/rest/v1/monitor_profiles?${params.toString()}`);
  const rows = Array.isArray(payload) ? payload as Array<Record<string, unknown>> : [];
  const row = rows[0];
  if (!row) throw new Error("PROFILE_NOT_FOUND");
  return { profile: profileFromRow(row, session), session: active };
}

function profileFromRow(row: Record<string, unknown>, session: WorkroomSession): WorkroomProfile {
  return {
    id: session.userId,
    displayName: row.display_name ? String(row.display_name) : session.email,
    email: row.email ? String(row.email) : session.email,
    isAdmin: Boolean(row.is_admin),
    nameConfirmed: Boolean(row.name_confirmed),
    status: row.status === "suspended" ? "suspended" : "active",
    locale: row.locale === "be" ? "be" : "ru",
  };
}

export async function updateWorkroomProfileName(config: WorkroomConfig, session: WorkroomSession, displayName: string) {
  const value = displayName.trim(); if (value.length < 2 || value.length > 80) throw new Error("PROFILE_NAME_INVALID");
  const params = new URLSearchParams({ id: `eq.${session.userId}` });
  const { payload, session: active } = await apiRequest(config, session, `/rest/v1/monitor_profiles?${params.toString()}`, { method: "PATCH", headers: { Prefer: "return=representation" }, body: JSON.stringify({ display_name: value, name_confirmed: true }) });
  const rows = Array.isArray(payload) ? payload as Array<Record<string, unknown>> : []; const row=rows[0];
  const profile: WorkroomProfile = { id: session.userId, displayName: row?.display_name ? String(row.display_name) : value, email: row?.email ? String(row.email) : session.email, isAdmin: Boolean(row?.is_admin), nameConfirmed: Boolean(row?.name_confirmed ?? true), status: row?.status === "suspended" ? "suspended" : "active", locale: row?.locale === "be" ? "be" : "ru" };
  return { profile, session: active };
}

export async function updateWorkroomProfileLocale(config: WorkroomConfig, session: WorkroomSession, locale: "ru" | "be") {
  const params = new URLSearchParams({ id: `eq.${session.userId}` });
  const { session: active } = await apiRequest(config, session, `/rest/v1/monitor_profiles?${params.toString()}`, {
    method: "PATCH",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ locale }),
  });
  return active;
}

// In-memory, one authenticated common-room view. Never seed this from the disk cache:
// its contents might be from an older login or a different access policy.
export type CommonFeedSnapshot = {
  scope: string; token: string; stamp: string; messages: WorkroomMessage[];
};

function commonFeedStamp(rows: unknown): string | null {
  if (!Array.isArray(rows) || rows.length > 100) return null;
  const ids = new Set<string>();
  const versions: string[][] = [];
  for (const row of rows) {
    if (!row || typeof row.id !== "string" || !UUID.test(row.id) || ids.has(row.id)
      || typeof row.updated_at !== "string" || !Number.isFinite(Date.parse(row.updated_at))) return null;
    ids.add(row.id);
    // Preserve order and PostgreSQL's exact timestamp (including microseconds).
    versions.push([row.id, row.updated_at]);
  }
  return JSON.stringify(versions);
}

export async function listWorkroomMessages(config: WorkroomConfig, session: WorkroomSession, signal?: AbortSignal, previous?: CommonFeedSnapshot | null) {
  const scope = JSON.stringify([normalizeBaseUrl(config.url), config.roomKey, config.anonKey, session.userId]);
  const params = new URLSearchParams({
    select: "id,updated_at", room_key: `eq.${config.roomKey}`, order: "created_at.desc,id.desc", limit: "100",
  });
  let readSession = session;
  const read = () => apiRequest(config, readSession, `/rest/v1/workroom_messages?${params}`, { signal, cache: "no-store" });
  const current = (active: WorkroomSession) => {
    if (signal?.aborted || loadWorkroomSession()?.accessToken !== active.accessToken) {
      throw new DOMException("Workroom session changed", "AbortError");
    }
  };
  // Same RLS, filters, stable sort, and window as the body read. A count or
  // a newest timestamp alone misses deletions, pin changes, and window rollover.
  if (previous && previous.scope === scope && previous.token === session.accessToken) {
    const probe = await read();
    current(probe.session);
    readSession = probe.session;
    if (previous.token === probe.session.accessToken && commonFeedStamp(probe.payload) === previous.stamp) {
      return { messages: previous.messages, session: probe.session, snapshot: previous };
    }
  }
  params.set("select", "id,room_key,kind,author_id,author_name,text,publication_title,publication_url,pinned,created_at,updated_at");
  const { payload, session: active } = await read();
  current(active);
  if (!Array.isArray(payload)) throw new Error("INVALID_WORKROOM_FEED");
  const messages = payload.map((row) => messageFromRow(row as Record<string, unknown>));
  // Baseline always describes the bodies we actually received, not an earlier
  // manifest: an edit between the two requests must not poison the next poll.
  const stamp = commonFeedStamp(payload);
  const snapshot = stamp === null ? null : { scope, token: active.accessToken, stamp, messages };
  saveCachedMessages(config, active.userId, messages);
  return { messages, session: active, snapshot };
}

export type WorkroomContact = { id: string; name: string; canReceive: boolean };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function listWorkroomContacts(config: WorkroomConfig, session: WorkroomSession, signal: AbortSignal) {
  const { payload } = await apiRequest(config, session, "/rest/v1/rpc/workroom_list_contacts", {
    method: "POST", body: JSON.stringify({ p_room_key: config.roomKey }), signal,
  });
  return (Array.isArray(payload) ? payload : []).map((row): WorkroomContact => ({
    id: String(row.id), name: String(row.display_name), canReceive: row.can_receive === true,
  }));
}

export async function listWorkroomUnread(config: WorkroomConfig, session: WorkroomSession, signal: AbortSignal) {
  const { payload } = await apiRequest(config, session, "/rest/v1/rpc/workroom_unread_counts", {
    method: "POST", body: JSON.stringify({
      p_room_key: config.roomKey, p_public_since: loadLastRead(config, session.userId) || null,
    }), signal,
  });
  const counts = { common: 0, contacts: {} as Record<string, number> };
  for (const row of Array.isArray(payload) ? payload : []) {
    const count = Number(row.unread_count) || 0;
    if (row.author_id === null) counts.common = count;
    else counts.contacts[String(row.author_id)] = count;
  }
  return counts;
}

export async function listWorkroomConversation(
  config: WorkroomConfig, session: WorkroomSession, contact: string, signal: AbortSignal,
) {
  if (!UUID.test(contact) || !UUID.test(session.userId)) throw new Error("WORKROOM_CONTACT_INVALID");
  const user = session.userId;
  const params = new URLSearchParams({
    select: "id,room_key,author_id,recipient_id,text,created_at,read_at",
    room_key: `eq.${config.roomKey}`,
    or: `(and(author_id.eq.${user},recipient_id.eq.${contact}),and(author_id.eq.${contact},recipient_id.eq.${user}))`,
    order: "created_at.desc,id.desc", limit: "100",
  });
  const { payload } = await apiRequest(config, session, `/rest/v1/workroom_private_messages?${params}`, { signal });
  return (Array.isArray(payload) ? payload : []).map((row) => messageFromRow(row));
}

export async function sendWorkroomPrivateMessage(
  config: WorkroomConfig, session: WorkroomSession, recipientId: string, text: string,
) {
  if (!UUID.test(recipientId) || recipientId === session.userId) throw new Error("WORKROOM_CONTACT_INVALID");
  return apiRequest(config, session, "/rest/v1/workroom_private_messages", {
    method: "POST", headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ room_key: config.roomKey, recipient_id: recipientId, text: text.trim() }),
  });
}

export async function markConversationRead(
  config: WorkroomConfig, session: WorkroomSession, messages: WorkroomMessage[], signal: AbortSignal,
) {
  const newest = messages.find((item) => item.recipientId === session.userId && item.readAt === null);
  if (!newest || !UUID.test(newest.authorId) || !Number.isFinite(Date.parse(newest.createdAt))) return;
  const params = new URLSearchParams({
    room_key: `eq.${config.roomKey}`, author_id: `eq.${newest.authorId}`,
    recipient_id: `eq.${session.userId}`, read_at: "is.null",
    created_at: `lte.${newest.createdAt}`,
  });
  await apiRequest(config, session, `/rest/v1/workroom_private_messages?${params}`, {
    method: "PATCH", headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ read_at: new Date().toISOString() }), signal,
  });
}

export async function createWorkroomMessage(
  config: WorkroomConfig,
  session: WorkroomSession,
  input: {
    kind: "note" | "announcement";
    text: string;
    publicationTitle?: string | null;
    publicationUrl?: string | null;
  },
) {
  const { payload, session: active } = await apiRequest(config, session, "/rest/v1/workroom_messages", {
    method: "POST",
    headers: { Prefer: "return=representation" },
    body: JSON.stringify({
      room_key: config.roomKey,
      kind: input.kind,
      text: input.text,
      publication_title: input.publicationTitle || null,
      publication_url: input.publicationUrl || null,
    }),
  });
  const rows = Array.isArray(payload) ? payload as Array<Record<string, unknown>> : [];
  const message = rows[0] ? messageFromRow(rows[0]) : null;
  return { message, session: active };
}

export async function deleteWorkroomMessage(config: WorkroomConfig, session: WorkroomSession, id: string) {
  const params = new URLSearchParams({ id: `eq.${id}` });
  const { session: active } = await apiRequest(config, session, `/rest/v1/workroom_messages?${params.toString()}`, {
    method: "DELETE",
  });
  return active;
}


function moderationFlagFromRow(row: Record<string, unknown>): PublicationModerationFlag {
  return {
    documentUid: String(row.document_uid ?? ""),
    userId: String(row.user_id ?? ""),
    userName: String(row.user_name ?? ""),
    flaggedAt: String(row.created_at ?? ""),
  };
}

function moderationExclusionFromRow(row: Record<string, unknown>): PublicationModerationExclusion {
  return {
    documentUid: String(row.document_uid ?? ""),
    excludedByName: String(row.excluded_by_name ?? ""),
    excludedAt: String(row.created_at ?? ""),
  };
}

const moderationRevisions = new Map<string, { revision: string; snapshot: PublicationModerationSnapshot }>();

export async function listPublicationModeration(config: WorkroomConfig, session: WorkroomSession, monitorKey = "social_economic") {
  const key = JSON.stringify([configScope(config), session.userId, monitorKey]);
  const previous = moderationRevisions.get(key);
  try {
    const { payload, session: active } = await apiRequest(config, session, "/rest/v1/rpc/monitor_moderation_snapshot", {
      method: "POST", body: JSON.stringify({ p_room_key: config.roomKey, p_monitor_key: monitorKey, p_revision: previous?.revision ?? null }),
    });
    const row = payload as Record<string, unknown> | null;
    if (!row || typeof row.revision !== "string") throw new Error("INVALID_MODERATION_SNAPSHOT");
    if (row.unchanged === true) {
      if (!previous || previous.revision !== row.revision) throw new Error("INVALID_MODERATION_REVISION");
      return { snapshot: previous.snapshot, session: active };
    }
    if (!Array.isArray(row.flags) || !Array.isArray(row.exclusions)) throw new Error("INVALID_MODERATION_SNAPSHOT");
    const snapshot = { flags: row.flags.map(moderationFlagFromRow), exclusions: row.exclusions.map(moderationExclusionFromRow) };
    if (loadWorkroomSession()?.userId === active.userId) moderationRevisions.set(key, { revision: row.revision, snapshot });
    return { snapshot, session: active };
  } catch (error) {
    // Only an absent RPC permits legacy fallback, not auth or transport failures.
    if (!String(error).includes("PGRST202")) throw error;
  }
  return listPublicationModerationLegacy(config, session, monitorKey);
}

async function listPublicationModerationLegacy(config: WorkroomConfig, session: WorkroomSession, monitorKey: string) {
  const common = { room_key: `eq.${config.roomKey}`, monitor_key: `eq.${monitorKey}` };
  const flagParams = new URLSearchParams({
    select: "document_uid,user_id,user_name,created_at",
    ...common,
    order: "created_at.asc",
  });
  const exclusionParams = new URLSearchParams({
    select: "document_uid,excluded_by_name,created_at",
    ...common,
    order: "created_at.asc",
  });
  const first = await apiRequest(config, session, `/rest/v1/publication_flags?${flagParams.toString()}`);
  const second = await apiRequest(config, first.session, `/rest/v1/publication_exclusions?${exclusionParams.toString()}`);
  const snapshot: PublicationModerationSnapshot = {
    flags: (Array.isArray(first.payload) ? first.payload : []).map((row) => moderationFlagFromRow(row as Record<string, unknown>)),
    exclusions: (Array.isArray(second.payload) ? second.payload : []).map((row) => moderationExclusionFromRow(row as Record<string, unknown>)),
  };
  return { snapshot, session: second.session };
}

export async function flagPublication(config: WorkroomConfig, session: WorkroomSession, documentUid: string, monitorKey = "social_economic") {
  const cleared = await unflagPublication(config, session, documentUid, monitorKey);
  const { session: active } = await apiRequest(config, cleared, "/rest/v1/publication_flags", {
    method: "POST",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ room_key: config.roomKey, monitor_key: monitorKey, document_uid: documentUid, user_id: cleared.userId }),
  });
  return active;
}

export async function unflagPublication(config: WorkroomConfig, session: WorkroomSession, documentUid: string, monitorKey = "social_economic") {
  const query = new URLSearchParams({
    room_key: `eq.${config.roomKey}`,
    monitor_key: `eq.${monitorKey}`,
    document_uid: `eq.${documentUid}`,
    user_id: `eq.${session.userId}`,
  });
  const { session: active } = await apiRequest(config, session, `/rest/v1/publication_flags?${query.toString()}`, { method: "DELETE" });
  return active;
}

export async function clearPublicationFlags(config: WorkroomConfig, session: WorkroomSession, documentUid: string, monitorKey = "social_economic") {
  const query = new URLSearchParams({
    room_key: `eq.${config.roomKey}`,
    monitor_key: `eq.${monitorKey}`,
    document_uid: `eq.${documentUid}`,
  });
  const { session: active } = await apiRequest(config, session, `/rest/v1/publication_flags?${query.toString()}`, { method: "DELETE" });
  return active;
}

export async function excludePublication(config: WorkroomConfig, session: WorkroomSession, documentUid: string, monitorKey = "social_economic") {
  const query = new URLSearchParams({ room_key: `eq.${config.roomKey}`, monitor_key: `eq.${monitorKey}`, document_uid: `eq.${documentUid}` });
  const cleared = await apiRequest(config, session, `/rest/v1/publication_exclusions?${query.toString()}`, { method: "DELETE" });
  const { session: active } = await apiRequest(config, cleared.session, "/rest/v1/publication_exclusions", {
    method: "POST",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ room_key: config.roomKey, monitor_key: monitorKey, document_uid: documentUid, excluded_by: cleared.session.userId }),
  });
  return clearPublicationFlags(config, active, documentUid, monitorKey);
}


function randomRequestToken() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join("");
}

export function loadAccessRequest(): AccessRequestLocalState | null {
  return parseJson<AccessRequestLocalState>(localStorage.getItem(ACCESS_REQUEST_KEY));
}

export function clearAccessRequest() {
  localStorage.removeItem(ACCESS_REQUEST_KEY);
}

async function edgeRequest(config: WorkroomConfig, slug: string, body: unknown, session?: WorkroomSession | null) {
  assertConfigured(config);
  const active = session ? await ensureWorkroomSession(config, session) : null;
  const appVersion = await getVersion().catch(() => "0.0.0");
  const versionedBody = body && typeof body === "object" && !Array.isArray(body)
    ? { ...(body as Record<string, unknown>), app_version: appVersion }
    : body;
  const payload = await invoke<Record<string, unknown>>("call_supabase_edge", {
    baseUrl: normalizeBaseUrl(config.url),
    anonKey: config.anonKey,
    slug,
    accessToken: active?.accessToken ?? null,
    body: versionedBody,
  });
  return { payload, session: active };
}

export async function publishDashboardFallback(
  config: WorkroomConfig,
  session: WorkroomSession,
  file: File,
): Promise<{ runNumber: number; publications: number; status: string }> {
  const maxBytes = 8 * 1024 * 1024;
  if (!file.name.toLowerCase().endsWith(".zip") || file.size > maxBytes || file.size < 100) {
    throw new Error("Выберите ZIP-бандл размером до 8 МБ.");
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  const { payload } = await edgeRequest(config, "monitor-sync", {
    action: "publish",
    monitor_key: "social_economic",
    zip_base64: btoa(binary),
  }, session);
  if (payload.ok !== true) throw new Error("Не удалось опубликовать резервный бандл.");
  return {
    runNumber: Number(payload.run_number),
    publications: Number(payload.publications),
    status: String(payload.status || "published"),
  };
}

export async function getRuntimeConfig(config: WorkroomConfig, session: WorkroomSession) {
  const { payload, session: active } = await edgeRequest(config, "monitor-access", { action: "runtime" }, session);
  return {
    minimumSupportedVersion: String(payload.minimum_supported_version || "0.0.0"),
    latestVersion: String(payload.latest_version || payload.minimum_supported_version || "0.0.0"),
    updateMode: payload.update_mode === "required" ? "required" as const : "optional" as const,
    effectiveMinimumVersion: String(payload.effective_minimum_version || payload.minimum_supported_version || "0.0.0"),
    updatedAt: payload.updated_at ? String(payload.updated_at) : null,
    session: active!,
  };
}

export async function requestMonitorAccess(config: WorkroomConfig, displayName: string, email: string, locale: "ru" | "be") {
  const requestToken = randomRequestToken();
  const { payload } = await edgeRequest(config, "monitor-access", {
    action: "request",
    display_name: displayName.trim(),
    email: email.trim().toLowerCase(),
    locale,
    request_token: requestToken,
  });
  const state: AccessRequestLocalState = {
    requestId: String(payload.request_id ?? ""),
    requestToken,
    email: email.trim().toLowerCase(),
    displayName: displayName.trim(),
    locale,
  };
  if (!state.requestId) throw new Error("ACCESS_REQUEST_INVALID_RESPONSE");
  localStorage.setItem(ACCESS_REQUEST_KEY, JSON.stringify(state));
  return state;
}

export async function checkMonitorAccessRequest(config: WorkroomConfig, state: AccessRequestLocalState) {
  const { payload } = await edgeRequest(config, "monitor-access", {
    action: "status",
    request_id: state.requestId,
    request_token: state.requestToken,
  });
  return {
    status: String(payload.status ?? "pending") as "pending" | "approved" | "rejected",
    registered: Boolean(payload.registered),
  };
}

export async function completeMonitorRegistration(config: WorkroomConfig, state: AccessRequestLocalState, password: string) {
  await edgeRequest(config, "monitor-access", {
    action: "complete",
    request_id: state.requestId,
    request_token: state.requestToken,
    password,
  });
  clearAccessRequest();
}

export async function requestPasswordRecovery(config: WorkroomConfig, email: string) {
  await authRequest(config, "/auth/v1/recover", { email: email.trim().toLowerCase() });
}

function monitorAccessFromRow(row: Record<string, unknown>): MonitorAccessState {
  return {
    monitorKey: String(row.monitor_key ?? ""),
    enabled: Boolean(row.enabled),
    maintenanceMessageRu: String(row.maintenance_message_ru ?? "Технические работы"),
    maintenanceMessageBe: String(row.maintenance_message_be ?? "Тэхнічныя работы"),
  };
}

export async function getWorkroomAccessSnapshot(config: WorkroomConfig, session: WorkroomSession) {
  try {
    const { payload, session: active } = await apiRequest(config, session, "/rest/v1/rpc/monitor_access_snapshot", { method: "POST", body: "{}" });
    const data = payload as { profile?: Record<string, unknown>; globals?: Record<string, unknown>[]; personal?: Record<string, unknown>[] } | null;
    if (!data?.profile || data.profile.id !== active.userId) throw new Error("PROFILE_NOT_FOUND");
    if (!Array.isArray(data.globals) || !Array.isArray(data.personal)) throw new Error("INVALID_ACCESS_SNAPSHOT");
    const profile = profileFromRow(data.profile, active);
    return { profile, session: active, monitors: effectiveMonitorAccess(data.globals, data.personal, profile.isAdmin) };
  } catch (error) {
    if (!String(error).includes("PGRST202")) throw error;
    const identity = await getWorkroomProfile(config, session);
    if (identity.profile.status !== "active") return { ...identity, monitors: [] };
    const access = await listMonitorAccess(config, identity.session, identity.profile);
    return { profile: identity.profile, ...access };
  }
}

function effectiveMonitorAccess(globals: Record<string, unknown>[], personalRows: Record<string, unknown>[], isAdmin: boolean) {
  const personal = new Map(personalRows.map(row => [String(row.monitor_key ?? ""), Boolean(row.enabled)]));
  return globals.map(monitorAccessFromRow).map(item => {
    if (isAdmin) return item;
    const allowed = personal.get(item.monitorKey) === true;
    if (item.enabled && !allowed) return { ...item, enabled: false, maintenanceMessageRu: "Нет доступа", maintenanceMessageBe: "Няма доступу" };
    return { ...item, enabled: item.enabled && allowed };
  });
}

export async function listMonitorAccess(config: WorkroomConfig, session: WorkroomSession, identity?: WorkroomProfile) {
  const params = new URLSearchParams({
    select: "monitor_key,enabled,maintenance_message_ru,maintenance_message_be",
    order: "monitor_key.asc",
  });
  const globalResult = await apiRequest(config, session, `/rest/v1/monitor_access?${params.toString()}`);
  const profileParams = new URLSearchParams({ select: "is_admin", id: `eq.${session.userId}`, limit: "1" });
  const profileResult = identity?.id === session.userId ? null : await apiRequest(config, globalResult.session, `/rest/v1/monitor_profiles?${profileParams.toString()}`);
  const profileRows = Array.isArray(profileResult?.payload) ? profileResult.payload as Array<Record<string, unknown>> : [];
  const isAdmin = profileResult ? Boolean(profileRows[0]?.is_admin) : identity!.isAdmin;

  let personal = new Map<string, boolean>();
  let active = profileResult?.session ?? globalResult.session;
  if (!isAdmin) {
    const personalParams = new URLSearchParams({
      select: "monitor_key,enabled",
      user_id: `eq.${session.userId}`,
    });
    const personalResult = await apiRequest(config, active, `/rest/v1/user_monitor_access?${personalParams.toString()}`);
    active = personalResult.session;
    const rows = Array.isArray(personalResult.payload) ? personalResult.payload as Array<Record<string, unknown>> : [];
    personal = new Map(rows.map((row) => [String(row.monitor_key ?? ""), Boolean(row.enabled)]));
  }

  const globals = (Array.isArray(globalResult.payload) ? globalResult.payload : []).map((row) => monitorAccessFromRow(row as Record<string, unknown>));
  return {
    monitors: globals.map((item) => {
      if (isAdmin) return item;
      const personallyAllowed = personal.get(item.monitorKey) === true;
      if (item.enabled && !personallyAllowed) {
        return {
          ...item,
          enabled: false,
          maintenanceMessageRu: "Нет доступа",
          maintenanceMessageBe: "Няма доступу",
        };
      }
      return { ...item, enabled: item.enabled && personallyAllowed };
    }),
    session: active,
  };
}

export async function recordMonitorPresence(config: WorkroomConfig, session: WorkroomSession, event: "open" | "activity") {
  assertConfigured(config);
  // Presence is best effort: never refresh or clear a login session from telemetry.
  if (session.expiresAt <= Date.now()) throw new Error("PRESENCE_SESSION_EXPIRED");
  const payload = await invoke<Record<string, unknown>>("call_supabase_edge", {
    baseUrl: normalizeBaseUrl(config.url), anonKey: config.anonKey, slug: "monitor-presence",
    accessToken: session.accessToken, body: { event },
  });
  if (payload.ok !== true) throw new Error("PRESENCE_WRITE_FAILED");
}

export async function adminAccessAction(config: WorkroomConfig, session: WorkroomSession, body: Record<string, unknown>) {
  const { payload, session: active } = await edgeRequest(config, "monitor-admin", body, session);
  return { payload, session: active! };
}

export async function getAdminSnapshot(config: WorkroomConfig, session: WorkroomSession) {
  const { payload, session: active } = await adminAccessAction(config, session, { action: "list" });
  const requests = (Array.isArray(payload.requests) ? payload.requests : []).map((row: any) => ({
    id: String(row.id),
    displayName: String(row.display_name ?? ""),
    email: String(row.email ?? ""),
    locale: row.locale === "be" ? "be" as const : "ru" as const,
    status: (row.status === "approved" || row.status === "rejected" ? row.status : "pending") as "pending" | "approved" | "rejected",
    requestedAt: String(row.requested_at ?? ""),
    reviewedAt: row.reviewed_at ? String(row.reviewed_at) : null,
    registeredAt: row.registered_at ? String(row.registered_at) : null,
  }));
  const users = (Array.isArray(payload.users) ? payload.users : []).map((row: any) => ({
    id: String(row.id),
    displayName: String(row.display_name ?? ""),
    email: String(row.email ?? ""),
    isAdmin: Boolean(row.is_admin),
    status: row.status === "suspended" ? "suspended" as const : "active" as const,
    locale: row.locale === "be" ? "be" as const : "ru" as const,
    createdAt: String(row.created_at ?? ""),
    lastSignInAt: row.last_sign_in_at ? String(row.last_sign_in_at) : null,
    lastOpenedAt: row.last_opened_at ? String(row.last_opened_at) : null,
    lastActiveAt: row.last_active_at ? String(row.last_active_at) : null,
  }));
  const monitors = (Array.isArray(payload.monitors) ? payload.monitors : []).map((row: any) => monitorAccessFromRow(row));
  const userMonitors = (Array.isArray(payload.user_monitors) ? payload.user_monitors : []).map((row: any) => ({
    userId: String(row.user_id ?? ""),
    monitorKey: String(row.monitor_key ?? ""),
    enabled: Boolean(row.enabled),
  }));
  const audit = (Array.isArray(payload.audit) ? payload.audit : []).map((row: any) => ({
    id: Number(row.id),
    action: String(row.action ?? ""),
    targetUserId: row.target_user_id ? String(row.target_user_id) : null,
    monitorKey: row.monitor_key ? String(row.monitor_key) : null,
    createdAt: String(row.created_at ?? ""),
  }));
  const resource = payload.resource_health as AdminSnapshot["resourceHealth"];
  const snapshot: AdminSnapshot = { requests, users, monitors, userMonitors, audit,
    presenceAvailable: payload.presence_available === true,
    resourceHealth: resource && Array.isArray(resource.alerts_24h) && typeof resource.valid_hours_24h === "number" ? resource : null,
  };
  return { snapshot, session: active };
}
