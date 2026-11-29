# World Trends · Monitor 0.9.51

Based on the deployed Windows branch `feature/yesterdays-express` (0.9.50, d28048e), including both helpers, NewsData, publication identity, startup caches, zoom and translation fixes. The older main branch does not contain those features.

World Trends is an independent monitor key (`world_trends`). Overview contains optional article photos, World News Trends for 1/3/7 days, expandable newsroom publication lists for the last 24 hours, the current newsroom catalog with unique publication counts for 1/7/30/365 days and all time, and recent materials linking to the archive. Archive, editorial workspace/DOCX and analytics reuse existing app workflows, with independent monitor filters and persisted drafts.

The Dashboard 0.3 ZIP now exports all eligible discovered publications, not only the 3–6 samples in each trend. Publication time is never replaced by discovery time. Canonical IDs and the existing importer reconcile repeated and overlapping runs. Missing publication dates are retained as unknown: these records count in all-time catalog totals, not dated counters. Current catalog membership comes from all source_metrics rows in the latest production bundle, including zero-result sources. Additions, removals and renames in the collector therefore reach the UI on the next successful import. Existing archive history stays intact.

`trends.json` is validated against actual imported publication IDs, URLs and distinct configured newsrooms. The transaction rejects invented references, repeated newsrooms, repeated memberships and fewer than three sources. Separate SQLite snapshots preserve earlier trends when the latest report changes membership. The 1/3/7 day trend selector refers to the time the trend was observed; source counters refer to actual publication time.

## Delivery and the one new secret

Use the existing server pull flow:

GitHub Actions `dashboard-bundle-world-trends-RUN` → Supabase `monitor-sync` → authenticated Monitor → local SQLite.

Add **GITHUB_WORLD_TRENDS_TOKEN** to the existing Supabase project's Edge Function secrets. Create a fine-grained PAT under **vogan446-commits**, select only **World-Trends-Monitor**, grant **Actions: Read-only** (Metadata read access is automatic). The token stays on the server; it is not distributed to operators. No Supabase service-role key, upload token, new database project or additional secret in the collector repository is required for this pull route.

The server checks active profiles, application version and individual/global monitor access. Administrators can see World Trends by default. Other operators require the existing per-user access checkbox. Adding the monitor row does not grant access to all operators.

A ZIP can also be imported manually from Data. Full production runs upload importable bundles; snapshots and incomplete/fixture/diagnostic runs are not offered to auto-import. GitHub artifact retention is 30 days; previously imported publications and trend snapshots remain in the local database. 365-day and all-time values accumulate as the app imports reports; missing pre-launch history is not manufactured.

## Verification

- `npm run check` and `npm run build`.
- Existing startup-cache, event-period and zoom/translation tests.
- Rust importer harness: overlapping runs, repeated hashes, cross-monitor isolation, exact date windows, historical trends, changing catalogs including zero sources and renames, invalid trend rejection with transaction rollback.
- Browser interaction checks: 1/3/7 day trends, source expansion and pagination, a 15-newsroom catalog, absent/present photos, archive navigation and responsive layout.

UI regression: start `npx vite --config tests/world-ui/vite.config.ts --host 127.0.0.1`, then run `node tests/world-ui/check.cjs` with Playwright installed. Fixtures are explicitly synthetic and only used in the isolated test entrypoint.

Production package numbers use a shared durable sequence across all workflow callers. The server ignores trial bundles created before the full archive contract was introduced on 2026-11-29T09:16:00Z.
