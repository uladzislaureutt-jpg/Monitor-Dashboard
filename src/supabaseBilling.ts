export type BillingDay = { date: string; egressMb: number; logsMb: number };
export const BILLING_KEY = "monitor.admin.supabase.billing-days.v1";
const dayMs = 86_400_000;
export const validDate = (value: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
export function parseMb(value: string): number | null {
  const clean = value.trim().replace(",", ".");
  if (!/^\d+(?:\.\d+)?$/.test(clean)) return null;
  const n = Number(clean);
  return Number.isFinite(n) && n >= 0 && n <= 1_000_000_000 ? n : null;
}
export function normalizeDays(value: unknown): BillingDay[] {
  if (!Array.isArray(value)) return [];
  const byDate = new Map<string, BillingDay>();
  for (const row of value) {
    if (!row || typeof row.date !== "string" || !validDate(row.date)) continue;
    if (![row.egressMb, row.logsMb].every(n => typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 1_000_000_000)) continue;
    byDate.set(row.date, {date:row.date, egressMb:row.egressMb, logsMb:row.logsMb});
  }
  return [...byDate.values()].sort((a,b) => a.date.localeCompare(b.date)).slice(-400);
}
export function summarizeDays(value: BillingDay[], today: string) {
  if (!validDate(today)) throw new Error("Invalid current date");
  const todayMs = Date.parse(today);
  const days = normalizeDays(value).filter(row => row.date < today);
  const last = days.at(-1) ?? null;
  const recent = days.filter(row => Date.parse(row.date) >= todayMs - 7 * dayMs);
  // Forecast is an extrapolated 30-day run rate, not the official bill.
  // Missing days are not zero. Require at least three actual complete days.
  const forecast = recent.length >= 3 ? {
    egressGb: recent.reduce((s,r) => s+r.egressMb,0) * 30 / (recent.length * 1000),
    logsGb: recent.reduce((s,r) => s+r.logsMb,0) * 30 / (recent.length * 1000)
  } : null;
  return {last, recentCount:recent.length, forecast, stale:!last || Date.parse(last.date) < todayMs-dayMs};
}
