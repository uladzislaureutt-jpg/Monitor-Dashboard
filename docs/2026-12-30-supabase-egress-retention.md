# Supabase account 1: egress prevention and cloud-copy retention

## Incident
On 29 December the organization dashboard reported 325.965 MB of PostgREST egress (90.5% of the approximately 360 MB daily total). Aggregated API logs showed 95 full archive reads of 1,294 TikTok cloud cards (three pages each), plus 95 moderation reads, from 09:00–13:00 UTC. The response lengths for these chunked requests were unavailable, so no exact per-route byte attribution is claimed.

## Desktop changes (next release)
* Networks: a two-minute poll reads only the ID/revision manifest and fetches rows whose revision changed. Removed rows expire from the in-memory snapshot. The cache is scoped to the current account and is cleared on logout/error. The first connection downloads only unexpired cloud copies; reopening the tab within the same authenticated process does not download unchanged payloads. Existing administrator local archive remains independent; ordinary operators do **not** acquire a new persistent archive.
* Uploads omit copies older than 168 hours by producer generation time; unchanged recent uploads are suppressed within the session. The server also enforces this, including for older installations.
* W-Review: existing local baseline and server revision/updated_at are compared. Unchanged workspaces receive only metadata; a local-only edit performs a revision-guarded write without fetching the old body. Changed remote workspaces are fetched once, with conflict-safe merge and checkpointing. No schema or retention change in this section.
* Core SE, L, World paths already use run/artifact or revision manifests and local data on the standard tabs. Bank draft/Threads views fetch a selected release, rather than periodically rereading the archive. Workroom polling is bounded to recent messages/counts.

## Account 1 database
Migration 20261230100814 adds generation-based cloud_expires_at to tiktok_network_cards, an insert/update trigger preventing old copies from reappearing, operator read restriction, indexed bounded private cleanup and a database-local pg_cron job (every 15 minutes, 250 per transaction, SKIP LOCKED, 2s lock and 15s statement timeout). No storage, other monitoring tables, local admin archive, moderation decisions or API usage history is changed. Expired cloud-only cards are no longer available to operators; shared review movement requiring the original expired cloud copy is intentionally no longer available. The expiry cutoff is 168 hours; physical deletion is periodic. Autovacuum will allow reuse of space; this migration does not VACUUM FULL.

After deployment, the compact aggregate showed 65 active and 1,229 expired copies queued for incremental cleanup (1,294 pre-cleanup) and 201 moderation records, unchanged. Do not expect relation size to decrease immediately.

For legacy desktop builds the server-side retention is effective, but complete polling of the much smaller active archive will continue until installations are upgraded. Version remains 0.9.75; per repository instructions, 0.9.76 is reserved for the next explicitly requested build.

## Offline verification
- `node --experimental-strip-types --test tests/networks.test.mjs src/wReviewCloud.test.mjs` (including actual mocked client transport with 95 repeat polls).
- `npm run check`; `npm run build`.
- PGlite 0.3.15, isolated with synthetic records and mock cron scheduling; no production data required: `PGLITE_MODULE=/absolute/path/to/@electric-sql/pglite/dist/index.js node tests/sql/tiktok_cloud_copy_retention.test.mjs`.

### Additional pre-build edge case: incompatible W-Review drafts

When reconciliation deterministically rejects two different final drafts, the same local fingerprint, accepted baseline and remote revision/timestamp now use revision-only polling. An in-memory, account-scoped conflict marker contains only fingerprints, revision metadata and the conflict reason. Manual sync, local edits and a remote revision/timestamp change retry reconciliation; network/CAS failures are not memoized. The accepted baseline and both drafts remain intact. No database changes or version bump are needed.
