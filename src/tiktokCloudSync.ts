/** TikTok / Сети — shared Supabase archive and moderation.
 * GitHub bundles remain the evidence source. The cloud database makes final
 * cards and deletion/flag decisions converge across Windows devices.
 * Transcription drafts remain intentionally device-local.
 */
import { ensureWorkroomSession, loadWorkroomConfig, loadWorkroomSession } from "./workroom.ts";
import { isNetworkOperatorVisible, selectOperatorArchive, type NetworkCard, type NetworkModeration, type TikTokMoveSection } from "./networks.ts";
import { cloudModerationToLocal, type CloudModerationRow } from "./tiktokCloudCore.ts";
import { canonicalCloudJson, cloudCopyIsFresh, reconcileProjection, validCloudRevision, type CloudRevision } from "./cloudProjectionCache.ts";

type CloudCardRow = CloudRevision & { card: NetworkCard };
type VersionedModerationRow = CloudRevision & CloudModerationRow;
type SnapshotCache = {
  scope: string;
  cards: Map<string, CloudCardRow>;
  moderation: Map<string, VersionedModerationRow>;
  uploads: Map<string, { fingerprint: string; generatedAt: string | null | undefined }>;
};
let cache: SnapshotCache | undefined;
function sessionScope() {
  const session = loadWorkroomSession();
  if (!session) { cache = undefined; throw new Error("TIKTOK_CLOUD_AUTH_REQUIRED"); }
  return loadWorkroomConfig().url.replace(/\/+$/, "") + "::" + session.userId;
}
function scopedCache(): SnapshotCache {
  const scope = sessionScope();
  if (!cache || cache.scope !== scope) cache = { scope, cards: new Map(), moderation: new Map(), uploads: new Map() };
  return cache;
}
export function clearTikTokCloudCache() { cache = undefined; }
if (typeof window !== "undefined") window.addEventListener("monitor-workroom-session-cleared", clearTikTokCloudCache);

const PAGE_SIZE = 500;
const PUSH_SIZE = 100;
const MAX_REMOTE = 20_000;

async function request(path: string, init: RequestInit = {}, expectedScope = sessionScope()): Promise<unknown> {
  if (sessionScope() !== expectedScope) throw new Error("TIKTOK_CLOUD_ACCOUNT_CHANGED");
  const config = loadWorkroomConfig();
  const session = loadWorkroomSession();
  if (!session) throw new Error("TIKTOK_CLOUD_AUTH_REQUIRED");
  const active = await ensureWorkroomSession(config, session);
  if (session.userId !== active.userId) throw new Error("TIKTOK_CLOUD_ACCOUNT_CHANGED");
  const response = await fetch(`${config.url.replace(/\/+$/, "")}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: config.anonKey,
      Authorization: `Bearer ${active.accessToken}`,
      "Content-Type": "application/json",
      ...(init.headers || {}),
    },
  });
  const body = await response.text();
  if (sessionScope() !== expectedScope) throw new Error("TIKTOK_CLOUD_ACCOUNT_CHANGED");
  let payload: unknown = null;
  try { payload = body ? JSON.parse(body) : null; } catch { payload = body; }
  if (!response.ok) {
    const detail = typeof payload === "object" && payload && "message" in payload
      ? String((payload as { message: unknown }).message)
      : String(body);
    throw new Error(`TIKTOK_CLOUD_HTTP_${response.status}: ${detail.slice(0, 240)}`);
  }
  return payload;
}

async function readManifest(table: string, scope: string): Promise<CloudRevision[]> {
  const all: CloudRevision[] = [];
  let last = "";
  for (let offset = 0; offset < MAX_REMOTE; offset += PAGE_SIZE) {
    const params = new URLSearchParams({ select: "item_id,updated_at", order: "item_id.asc", limit: String(PAGE_SIZE) });
    if (last) params.set("item_id", "gt." + last);
    if (table === "tiktok_network_cards") params.set("cloud_expires_at", "gt." + new Date().toISOString());
    const rows = await request(`${table}?${params}`, {}, scope);
    if (!Array.isArray(rows) || rows.some(row => !validCloudRevision(row))) throw new Error("TIKTOK_CLOUD_INVALID_MANIFEST");
    for (const row of rows as CloudRevision[]) {
      if (last && row.item_id <= last) throw new Error("TIKTOK_CLOUD_INVALID_MANIFEST_ORDER");
      all.push(row);
      last = row.item_id;
    }
    if (rows.length < PAGE_SIZE) return all;
  }
  throw new Error("TIKTOK_CLOUD_ARCHIVE_LIMIT");
}

async function readChanged<T extends CloudRevision>(table: string, columns: string, keys: string[], scope: string): Promise<T[]> {
  const params = new URLSearchParams({ select: columns, item_id: "in.(" + keys.join(",") + ")" });
  if (table === "tiktok_network_cards") params.set("cloud_expires_at", "gt." + new Date().toISOString());
  const rows = await request(`${table}?${params}`, {}, scope);
  if (!Array.isArray(rows)) throw new Error("TIKTOK_CLOUD_INVALID_LIST");
  return rows as T[];
}

export async function downloadTikTokCloud(): Promise<{ cards: NetworkCard[]; moderation: NetworkModeration }> {
  const current = scopedCache();
  try {
    const [cardManifest, moderationManifest] = await Promise.all([
      readManifest("tiktok_network_cards", current.scope),
      readManifest("tiktok_network_moderation", current.scope),
    ]);
    const [cardRows, moderationRows] = await Promise.all([
      reconcileProjection(current.cards, cardManifest, keys => readChanged<CloudCardRow>("tiktok_network_cards", "item_id,updated_at,card", keys, current.scope)),
      reconcileProjection(current.moderation, moderationManifest, keys => readChanged<VersionedModerationRow>("tiktok_network_moderation", "item_id,updated_at,flagged,deleted,operator_section", keys, current.scope)),
    ]);
    const cards = [...cardRows.values()].map(row => {
      if (!row.card || row.card.item_id !== row.item_id || row.card.platform !== "tiktok" || !isNetworkOperatorVisible(row.card))
        throw new Error("TIKTOK_CLOUD_INVALID_CARDS");
      return row.card;
    }).filter(card => cloudCopyIsFresh(card.generated_at));
    if (scopedCache() !== current) throw new Error("TIKTOK_CLOUD_ACCOUNT_CHANGED");
    // Do not keep expired content in the memory cache. Never add persistent
    // operator copies to localStorage; the admin's existing local archive is separate.
    current.cards = new Map([...cardRows].filter(([, row]) => cloudCopyIsFresh(row.card.generated_at)));
    current.moderation = moderationRows;
    return { cards, moderation: cloudModerationToLocal([...moderationRows.values()]) };
  } catch (error) {
    if (cache === current) clearTikTokCloudCache();
    throw error;
  }
}

/** Only recent, existing operator-visible cloud copies; never send unchanged
 * records repeatedly. The server separately enforces the same retention. */
export async function uploadTikTokFinalCards(cards: NetworkCard[]): Promise<number> {
  const current = scopedCache();
  const approved = selectOperatorArchive(cards).filter(card => cloudCopyIsFresh(card.generated_at));
  for (const [id, receipt] of current.uploads) if (!cloudCopyIsFresh(receipt.generatedAt)) current.uploads.delete(id);
  const changed = approved.map(card => ({ card, fingerprint: canonicalCloudJson(card) }))
    .filter(({ card, fingerprint }) => current.uploads.get(card.item_id)?.fingerprint !== fingerprint);
  // Entries are bounded to the recent archive supplied by the caller.
  let sent = 0;
  for (let i = 0; i < changed.length; i += PUSH_SIZE) {
    const batch = changed.slice(i, i + PUSH_SIZE);
    await request("rpc/tiktok_upsert_cards", {
      method: "POST", body: JSON.stringify({ p_cards: batch.map(({ card }) => card) }),
    }, current.scope);
    if (scopedCache() !== current) throw new Error("TIKTOK_CLOUD_ACCOUNT_CHANGED");
    for (const { card, fingerprint } of batch) current.uploads.set(card.item_id, { fingerprint, generatedAt: card.generated_at });
    sent += batch.length;
  }
  // Manual moderation may pass just one card; don't evict other upload receipts.
  if (current.uploads.size > MAX_REMOTE) current.uploads.clear();
  return sent;
}

/** One-time monotonic migration of each old PC's local deletions and flags. */
export async function migrateTikTokLocalModeration(local: NetworkModeration): Promise<void> {
  await request("rpc/tiktok_migrate_moderation", {
    method: "POST",
    body: JSON.stringify({ p_deleted: local.deleted, p_flagged: local.flagged }),
  });
}

export async function applyTikTokCloudModeration(
  itemId: string, change: { flagged?: boolean; delete?: boolean },
): Promise<{ item_id: string; flagged: boolean; deleted: boolean }> {
  const response = await request("rpc/tiktok_apply_moderation", {
    method: "POST",
    body: JSON.stringify({
      p_item_id: itemId, p_flagged: change.flagged ?? null, p_delete: change.delete === true,
    }),
  });
  const row = response as CloudModerationRow;
  if (!row || row.item_id !== itemId || typeof row.deleted !== "boolean" || typeof row.flagged !== "boolean") {
    throw new Error("TIKTOK_CLOUD_MODERATION_INVALID_RESPONSE");
  }
  return row;
}

export async function moveTikTokReviewCard(itemId: string, section: TikTokMoveSection | null): Promise<void> {
  const result = await request("rpc/tiktok_move_review_card", {
    method: "POST",
    body: JSON.stringify({ p_item_id: itemId, p_section: section }),
  }) as { item_id?: string; operator_section?: string | null } | null;
  if (result?.item_id !== itemId || result.operator_section !== section) {
    throw new Error("TIKTOK_CLOUD_MOVE_INVALID_RESPONSE");
  }
}
