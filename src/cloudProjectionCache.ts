/** Non-persistent projection cache. A fresh, authorized manifest is required
 * before reusing any row: missing revisions are removed, and payloads are read
 * only for new/changed rows. The transport never queries more than the stated
 * batch limit. */
export type CloudRevision = { item_id: string; updated_at: string };
export type CloudVersionedRow = CloudRevision;
const ID = /^tiktok:[0-9]{10,25}$/;
export function validCloudRevision(row: unknown): row is CloudRevision {
  if (!row || typeof row !== "object") return false;
  const r = row as Partial<CloudRevision>;
  return typeof r.item_id === "string" && ID.test(r.item_id)
      && typeof r.updated_at === "string" && Number.isFinite(Date.parse(r.updated_at));
}

export async function reconcileProjection<T extends CloudVersionedRow>(
  previous: ReadonlyMap<string, T>,
  manifest: readonly CloudRevision[],
  readChanged: (keys: string[]) => Promise<T[]>,
  batchSize = 75,
): Promise<Map<string, T>> {
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 100) throw new Error("CLOUD_INVALID_BATCH");
  const next = new Map<string, T>();
  const changed: string[] = [];
  const seen = new Set<string>();
  for (const row of manifest) {
    if (!validCloudRevision(row) || seen.has(row.item_id)) throw new Error("CLOUD_INVALID_MANIFEST");
    seen.add(row.item_id);
    const saved = previous.get(row.item_id);
    if (saved?.updated_at === row.updated_at) next.set(row.item_id, saved);
    else changed.push(row.item_id);
  }
  for (let i = 0; i < changed.length; i += batchSize) {
    const keys = changed.slice(i, i + batchSize);
    const allowed = new Set(keys);
    for (const row of await readChanged(keys)) {
      if (!validCloudRevision(row) || !allowed.delete(row.item_id)) throw new Error("CLOUD_INVALID_PAYLOAD");
      // Store the actual returned revision, not the earlier manifest revision.
      // A deletion racing the manifest leaves no row; next poll reconciles.
      next.set(row.item_id, row);
    }
  }
  return next;
}

export function cloudCopyIsFresh(generatedAt: unknown, now = Date.now()): boolean {
  if (typeof generatedAt !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]00:00)$/.test(generatedAt)) return false;
  const at = Date.parse(generatedAt);
  return Number.isFinite(at) && at > now - 7 * 24 * 60 * 60 * 1000 && at <= now + 5 * 60 * 1000;
}

export function canonicalCloudJson(value: unknown): string {
  return JSON.stringify(value, (_key, current) => {
    if (current && typeof current === "object" && !Array.isArray(current))
      return Object.fromEntries(Object.keys(current).sort().map(key => [key, current[key]]));
    return current;
  });
}
