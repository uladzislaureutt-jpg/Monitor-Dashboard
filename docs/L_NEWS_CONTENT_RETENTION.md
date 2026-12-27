# L-News content retention — monitor-workroom (account 1)

Approved 2026-12-27: rejected contents 14 days; ready server copies 3 calendar months. Desktop SQLite archives remain indefinitely.

Migration 20261227172300 is installed; collector v73 uses the restricted manifest and double download guard. Expired or incomplete runs return HTTP 410 before any payload is returned. Do not replace this handler with a version that bypasses the retention RPCs. Older clients may retry a sync once if the cutoff crosses an in-flight request; the next manifest omits that run. This change never uses a partial HTTP 200 for expired content.

Payload GC keeps the item row (identity, aliases, state, reason, counters, links, revisions); clears original/card/full_text; only done and old checkpoints associated with purged items are eligible. Legacy rejection timestamps initialized from conservative historical metadata in batches. No changes to publication history on the operator device, expenses, pending/leased work, failed checkpoints or mixed search chunks. Storage blocks may remain allocated for reuse; no VACUUM FULL.

## Scheduling order
1. Apply migration (DDL only); verify permission and manifest projections.
2. Deploy and verify retention-aware collector, preserving existing auth settings.
3. Schedule bounded maintenance, only after step 2. Production clock GMT: 00:53 (03:53 Minsk).
```sql
SELECT cron.schedule('monitor-lnews-content-retention-14d-3m','53 0 * * *',$job$
SET lock_timeout = '2s';
SET statement_timeout = '45s';
SELECT * FROM l_news_retention_private.purge_rejected(400);
SELECT l_news_private.l_news_prune_ready_payload(200);
SELECT l_news_private.l_news_prune_ready_checkpoints(200);
$job$);
```
If rolling back collector, **disable this maintenance before rollback**; never send an old incomplete bundle. Keep the migration/guard as long as any retired items exist.

Test evidence: isolated exact v72→v73 handler suite 18/18 (baseline 15/15, plus expired request, crossing cutoff, invalid UUID); typecheck passed. Synthetic local PostgreSQL/PGlite rejected and ready fixtures passed, including 55 ready checks. No paid real collection or publication data download. 
