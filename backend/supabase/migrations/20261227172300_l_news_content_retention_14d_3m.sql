SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

CREATE SCHEMA IF NOT EXISTS l_news_retention_private;
REVOKE ALL ON SCHEMA l_news_retention_private FROM PUBLIC, anon, authenticated, service_role;

ALTER TABLE public.l_news_items
  ADD COLUMN IF NOT EXISTS retention_rejected_at timestamptz,
  ADD COLUMN IF NOT EXISTS retention_payload_purged_at timestamptz;

CREATE OR REPLACE FUNCTION l_news_retention_private.mark_rejected_state()
RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog
AS $fn$
BEGIN
  IF NEW.state <> 'rejected' THEN
    NEW.retention_rejected_at := NULL;
    -- The same payload marker is shared with approved-publication retention.
    -- Never clear an existing/new ready stub marker on a payload-only purge.
    IF TG_OP = 'UPDATE' THEN
      IF OLD.state = 'ready' AND NEW.state = 'ready'
         AND NEW.retention_payload_purged_at IS NOT NULL
         AND NEW.original = '{}'::jsonb AND NEW.card IS NULL AND NEW.full_text IS NULL THEN
        RETURN NEW;
      END IF;
    END IF;
    NEW.retention_payload_purged_at := NULL;
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.retention_rejected_at := statement_timestamp();
    NEW.retention_payload_purged_at := NULL;
    RETURN NEW;
  END IF;
  IF OLD.state IS DISTINCT FROM 'rejected' THEN
    NEW.retention_rejected_at := statement_timestamp();
    NEW.retention_payload_purged_at := NULL;
    RETURN NEW;
  END IF;
  -- Recognize the actual purge, not a rehydration. A repeated rejection or
  -- metadata-only update must not extend the original retention period.
  IF NEW.retention_payload_purged_at IS NOT NULL
     AND NEW.original = '{}'::jsonb AND NEW.card IS NULL AND NEW.full_text IS NULL THEN
    RETURN NEW;
  END IF;
  IF OLD.retention_payload_purged_at IS NOT NULL
     OR NEW.original IS DISTINCT FROM OLD.original
     OR NEW.card IS DISTINCT FROM OLD.card
     OR NEW.full_text IS DISTINCT FROM OLD.full_text THEN
    NEW.retention_rejected_at := statement_timestamp();
    NEW.retention_payload_purged_at := NULL;
  END IF;
  RETURN NEW;
END;
$fn$;

DROP TRIGGER IF EXISTS l_news_retention_mark_rejected ON public.l_news_items;
CREATE TRIGGER l_news_retention_mark_rejected
BEFORE INSERT OR UPDATE OF state, original, card, full_text ON public.l_news_items
FOR EACH ROW
EXECUTE FUNCTION l_news_retention_private.mark_rejected_state();

-- No additional index for the current small table; bounded batches use existing
-- primary keys, and an index can be reconsidered from future size statistics.

-- Deliberately prefer an idle interval over competing with collection. Scope
-- includes all runs/jobs (not merely the item to purge); unknown future status
-- values are treated as active. Tested in the same snapshot as each batch.
CREATE OR REPLACE FUNCTION l_news_retention_private.is_l_news_idle()
RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = pg_catalog
AS $fn$
  SELECT NOT EXISTS (
    SELECT 1 FROM public.l_news_runs r
    WHERE r.status NOT IN ('completed','partial','failed','cancelled')
  ) AND NOT EXISTS (
    SELECT 1 FROM public.l_news_jobs j
    WHERE j.state NOT IN ('done','failed')
  );
$fn$;

CREATE OR REPLACE FUNCTION l_news_retention_private.purge_rejected(p_limit integer DEFAULT 400)
RETURNS TABLE (legacy_stamped integer, payloads_purged integer, checkpoints_deleted integer)
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog
SET lock_timeout = '1s'
AS $fn$
DECLARE
  v_n integer := least(500, greatest(1, coalesce(p_limit, 400)));
  v_cut timestamptz := statement_timestamp() - interval '14 days';
BEGIN
  legacy_stamped := 0;
  payloads_purged := 0;
  checkpoints_deleted := 0;
  IF NOT pg_try_advisory_xact_lock(hashtextextended('l-news-retention:rejected:v1', 0))
     OR NOT l_news_retention_private.is_l_news_idle() THEN
    RETURN NEXT; RETURN;
  END IF;

  -- Lazy legacy initialization: conservative last historical activity, not
  -- article publication day. A repeat observation does not advance a stamp
  -- once it is set. If no related history is present, begin the 14 days now.
  WITH legacy AS MATERIALIZED (
    SELECT i.id, i.first_seen_at, i.last_seen_at, i.updated_at,
           i.ready_at, i.first_run_id, i.ready_run_id
    FROM public.l_news_items i
    WHERE i.state = 'rejected' AND i.retention_rejected_at IS NULL
      AND i.retention_payload_purged_at IS NULL
      AND l_news_retention_private.is_l_news_idle()
    ORDER BY i.id
    LIMIT v_n
    FOR UPDATE OF i SKIP LOCKED
  ), run_links AS (
    SELECT id AS item_id, first_run_id AS run_id FROM legacy
    UNION
    SELECT id, ready_run_id FROM legacy
    UNION
    SELECT x.item_id, x.run_id FROM public.l_news_run_items x JOIN legacy b ON b.id=x.item_id
    UNION
    SELECT x.item_id, x.run_id FROM public.l_news_observations x JOIN legacy b ON b.id=x.item_id
    UNION
    SELECT c.item_id, c.run_id FROM l_news_external_private.article_checkpoints c JOIN legacy b ON b.id=c.item_id
    UNION
    SELECT b.id, j.run_id FROM public.l_news_jobs j JOIN legacy b ON j.payload->>'item_id'=b.id::text
  ), activity AS (
    SELECT l.item_id, greatest(r.created_at,r.updated_at,r.completed_at) AS stamp
    FROM run_links l JOIN public.l_news_runs r ON r.id=l.run_id
    UNION ALL
    SELECT b.id, greatest(j.created_at,j.updated_at)
    FROM public.l_news_jobs j JOIN legacy b ON j.payload->>'item_id'=b.id::text
    UNION ALL
    SELECT c.item_id, c.created_at
    FROM l_news_external_private.article_checkpoints c JOIN legacy b ON b.id=c.item_id
    UNION ALL
    SELECT x.item_id, x.created_at
    FROM public.l_news_observations x JOIN legacy b ON b.id=x.item_id
  ), latest AS (
    SELECT item_id, max(stamp) AS stamp FROM activity GROUP BY item_id
  )
  UPDATE public.l_news_items i
  SET retention_rejected_at = greatest(
    b.first_seen_at, b.last_seen_at, b.updated_at, b.ready_at,
    coalesce(a.stamp, statement_timestamp())
  )
  FROM legacy b LEFT JOIN latest a ON a.item_id=b.id
  WHERE i.id=b.id AND i.state='rejected' AND i.retention_rejected_at IS NULL
    AND l_news_retention_private.is_l_news_idle();
  GET DIAGNOSTICS legacy_stamped = ROW_COUNT;

  -- Keep the identity and all historical relationships. No revision bump or
  -- update to last_seen_at, updated_at, state, reason, content_level, ready_at,
  -- ready_run_id, or any other operational/metric column.
  WITH eligible AS MATERIALIZED (
    SELECT i.id
    FROM public.l_news_items i
    WHERE i.state='rejected'
      AND i.retention_rejected_at <= v_cut
      AND i.retention_payload_purged_at IS NULL
      AND l_news_retention_private.is_l_news_idle()
    ORDER BY i.retention_rejected_at, i.id
    LIMIT v_n
    FOR UPDATE OF i SKIP LOCKED
  )
  UPDATE public.l_news_items i
  SET original='{}'::jsonb, card=NULL, full_text=NULL,
      retention_payload_purged_at=statement_timestamp()
  FROM eligible e
  WHERE i.id=e.id AND i.state='rejected' AND i.retention_rejected_at<=v_cut
    AND i.retention_payload_purged_at IS NULL
    AND l_news_retention_private.is_l_news_idle();
  GET DIAGNOSTICS payloads_purged = ROW_COUNT;

  -- Done-only historical article checkpoints are redundant after item payload
  -- purge. Never delete failed checkpoints, nonterminal jobs or any mixed
  -- search chunks; no broad age-based DELETE on a processing table.
  -- Done job + terminal old run + old checkpoint + purged item are all needed.
  -- Lock the referenced old job/run/item too so a retry/recheck can win safely.
  WITH eligible AS MATERIALIZED (
    SELECT c.ctid AS tid
    FROM l_news_external_private.article_checkpoints c
    JOIN public.l_news_items i ON i.id=c.item_id
    JOIN public.l_news_jobs j ON j.id=c.job_id AND j.run_id=c.run_id
    JOIN public.l_news_runs r ON r.id=c.run_id
    WHERE i.state='rejected' AND i.retention_rejected_at<=v_cut
      AND i.retention_payload_purged_at IS NOT NULL
      AND j.state='done' AND greatest(j.created_at,j.updated_at)<=v_cut
      AND r.status IN ('completed','partial','failed','cancelled')
      AND r.completed_at IS NOT NULL
      AND greatest(r.created_at,r.updated_at,r.completed_at)<=v_cut
      AND c.created_at<=v_cut
      AND l_news_retention_private.is_l_news_idle()
    ORDER BY c.created_at,c.ctid
    LIMIT v_n
    FOR UPDATE OF c SKIP LOCKED
    FOR SHARE OF i,j,r SKIP LOCKED
  )
  DELETE FROM l_news_external_private.article_checkpoints c
  USING eligible e
  WHERE c.ctid=e.tid AND l_news_retention_private.is_l_news_idle();
  GET DIAGNOSTICS checkpoints_deleted = ROW_COUNT;

  RETURN NEXT;
END;
$fn$;

REVOKE ALL ON FUNCTION l_news_retention_private.mark_rejected_state() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION l_news_retention_private.is_l_news_idle() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION l_news_retention_private.purge_rejected(integer) FROM PUBLIC, anon, authenticated, service_role;

-- L-News / account 1. Run this migration AFTER the rejected-candidate schema migration.
-- DDL only: no cleanup invocation, no schedule, no data updates.
-- Deploy BOTH handler guards (manifest and pre-/post-download) and verify them
-- before invoking the private prune batch. Existing local archive is not a cache.

CREATE OR REPLACE FUNCTION public.l_news_retention_download_allowed(p_run uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path TO pg_catalog
SET timezone TO 'UTC'
AS $$
 SELECT EXISTS (
   SELECT 1
   FROM public.l_news_runs r
   WHERE r.id = p_run
     AND coalesce(r.completed_at, r.created_at) >= now() - interval '3 months'
     -- The primary readiness association is authoritative. A missing primary
     -- link/card is an incomplete bundle, not permission to erase local cards.
     AND NOT EXISTS (
       SELECT 1 FROM public.l_news_items i
       WHERE i.state = 'ready' AND i.ready_run_id = r.id
         AND (
           i.card IS NULL OR i.retention_payload_purged_at IS NOT NULL
           OR NOT EXISTS (
             SELECT 1 FROM public.l_news_run_items li
             WHERE li.run_id = r.id AND li.item_id = i.id
           )
         )
     )
     -- Only a real upgrade is part of a later run's delivered publications;
     -- an ordinary "seen" link must not suppress a new run.
     AND NOT EXISTS (
       SELECT 1 FROM public.l_news_run_items li
       JOIN public.l_news_items i ON i.id = li.item_id
       WHERE li.run_id = r.id AND li.role = 'upgrade'
         AND i.state = 'ready'
         AND (i.card IS NULL OR i.retention_payload_purged_at IS NOT NULL)
     )
 );
$$;

REVOKE ALL ON FUNCTION public.l_news_retention_download_allowed(uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.l_news_retention_download_allowed(uuid)
  TO service_role;

-- Same list/projection/order/limit as the legacy API, but filter first.
CREATE OR REPLACE FUNCTION public.l_news_retention_manifest()
RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path TO pg_catalog
SET timezone TO 'UTC'
AS $$
 SELECT coalesce(
   jsonb_agg(
     jsonb_build_object(
       'id', m.id, 'number', m.number, 'status', m.status, 'revision', m.revision,
       'to_at', m.to_at, 'counters', m.counters
     ) ORDER BY m.created_at DESC, m.id DESC
   ), '[]'::jsonb
 )
 FROM (
   SELECT r.id, r.number, r.status, r.revision, r.to_at, r.counters, r.created_at
   FROM public.l_news_runs r
   WHERE coalesce(r.completed_at, r.created_at) >= now() - interval '3 months'
     AND public.l_news_retention_download_allowed(r.id)
   ORDER BY r.created_at DESC, r.id DESC
   LIMIT 500
 ) m;
$$;

REVOKE ALL ON FUNCTION public.l_news_retention_manifest()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.l_news_retention_manifest()
  TO service_role;

-- Bounded, owner-only payload GC; metadata, links, state, content_level,
-- canonical aliases, known URLs, API usage, counters and all revision fields
-- are untouched. Does not mark editorial withdrawals. Old ready items remain
-- ready so the existing ingest dedup path continues to work.
-- Do not invoke on a database still served by the legacy download handler.
CREATE OR REPLACE FUNCTION l_news_private.l_news_prune_ready_payload(p_limit integer DEFAULT 100)
RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY INVOKER
SET search_path TO pg_catalog
SET timezone TO 'UTC'
SET lock_timeout TO '1s'
AS $$
DECLARE
  v_cutoff timestamptz := now() - interval '3 months';
  v_count integer;
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 500 THEN
    RAISE EXCEPTION 'invalid ready retention batch limit' USING ERRCODE = '22023';
  END IF;

  IF NOT pg_try_advisory_xact_lock(hashtextextended('l-news-retention:ready:v1', 0))
     OR NOT l_news_retention_private.is_l_news_idle() THEN
    RETURN 0;
  END IF;

  WITH picked AS MATERIALIZED (
    SELECT i.id
    FROM public.l_news_items i
    JOIN public.l_news_runs primary_run ON primary_run.id = i.ready_run_id
    WHERE i.state = 'ready'
      AND l_news_retention_private.is_l_news_idle()
      AND i.retention_payload_purged_at IS NULL
      AND (i.original <> '{}'::jsonb OR i.card IS NOT NULL OR i.full_text IS NOT NULL)
      AND i.ready_at < v_cutoff
      AND primary_run.status IN ('completed', 'partial', 'failed', 'cancelled')
      AND coalesce(primary_run.completed_at, primary_run.created_at) < v_cutoff
      -- Protect the first run even if a historical link is absent.
      AND NOT EXISTS (
        SELECT 1 FROM public.l_news_runs fr
        WHERE fr.id = i.first_run_id
          AND (fr.status IS NULL OR fr.status NOT IN ('completed', 'partial', 'failed', 'cancelled'))
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.l_news_run_items li
        JOIN public.l_news_runs linked_run ON linked_run.id = li.run_id
        WHERE li.item_id = i.id
          AND (
            linked_run.status IS NULL
            OR linked_run.status NOT IN ('completed', 'partial', 'failed', 'cancelled')
            OR (li.role = 'upgrade' AND
               (coalesce(linked_run.completed_at, linked_run.created_at) IS NULL
                OR coalesce(linked_run.completed_at, linked_run.created_at) >= v_cutoff))
          )
      )
      -- No changes to a candidate touched by a waiting/leased job or its
      -- associated run (including jobs which do not name the item directly).
      AND NOT EXISTS (
        SELECT 1 FROM public.l_news_jobs j
        WHERE j.state IN ('waiting', 'leased')
          AND (
            j.payload->>'item_id' = i.id::text
            OR j.run_id = i.ready_run_id OR j.run_id = i.first_run_id
            OR EXISTS (
              SELECT 1 FROM public.l_news_run_items li
              WHERE li.run_id = j.run_id AND li.item_id = i.id
            )
          )
      )
    ORDER BY i.ready_at, i.id
    LIMIT p_limit
    FOR UPDATE OF i SKIP LOCKED
  )
  UPDATE public.l_news_items i
    SET original = '{}'::jsonb,
        card = NULL,
        full_text = NULL,
        retention_payload_purged_at = now()
    FROM picked
    WHERE i.id = picked.id
      AND i.state = 'ready' AND i.retention_payload_purged_at IS NULL
      AND l_news_retention_private.is_l_news_idle();
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION l_news_private.l_news_prune_ready_payload(integer)
  FROM PUBLIC, anon, authenticated, service_role;

-- Optional second batch: remove redundant checkpoints of already-retained ready
-- stubs, only where the corresponding article job is done and its terminal
-- run/checkpoint are independently old. Do not delete failed checkpoints,
-- active queues, mixed search chunks, or any API expense history.
CREATE OR REPLACE FUNCTION l_news_private.l_news_prune_ready_checkpoints(p_limit integer DEFAULT 100)
RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY INVOKER
SET search_path TO pg_catalog
SET timezone TO 'UTC'
SET lock_timeout TO '1s'
AS $$
DECLARE
  v_cutoff timestamptz := now() - interval '3 months';
  v_count integer;
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 500 THEN
    RAISE EXCEPTION 'invalid ready checkpoint batch limit' USING ERRCODE = '22023';
  END IF;
  IF NOT pg_try_advisory_xact_lock(hashtextextended('l-news-retention:ready:v1', 0))
     OR NOT l_news_retention_private.is_l_news_idle() THEN
    RETURN 0;
  END IF;

  WITH picked AS MATERIALIZED (
    SELECT c.ctid AS tid
    FROM l_news_external_private.article_checkpoints c
    JOIN public.l_news_items i ON i.id = c.item_id
    JOIN public.l_news_jobs j ON j.id = c.job_id AND j.run_id = c.run_id
    JOIN public.l_news_runs r ON r.id = c.run_id
    JOIN public.l_news_runs primary_run ON primary_run.id = i.ready_run_id
    WHERE i.state = 'ready' AND i.ready_at < v_cutoff
      AND i.retention_payload_purged_at IS NOT NULL
      AND i.original = '{}'::jsonb AND i.card IS NULL AND i.full_text IS NULL
      AND primary_run.status IN ('completed','partial','failed','cancelled')
      AND coalesce(primary_run.completed_at,primary_run.created_at) < v_cutoff
      AND j.state = 'done' AND greatest(j.created_at,j.updated_at) < v_cutoff
      AND r.status IN ('completed','partial','failed','cancelled')
      AND r.completed_at IS NOT NULL
      AND greatest(r.created_at,r.updated_at,r.completed_at) < v_cutoff
      AND c.created_at < v_cutoff
      AND l_news_retention_private.is_l_news_idle()
      AND NOT EXISTS (
        SELECT 1 FROM public.l_news_run_items li
        JOIN public.l_news_runs linked_run ON linked_run.id = li.run_id
        WHERE li.item_id = i.id AND li.role = 'upgrade'
          AND coalesce(linked_run.completed_at,linked_run.created_at) >= v_cutoff
      )
    ORDER BY c.created_at,c.ctid
    LIMIT p_limit
    FOR UPDATE OF c SKIP LOCKED
    FOR SHARE OF i,j,r,primary_run SKIP LOCKED
  )
  DELETE FROM l_news_external_private.article_checkpoints c
  USING picked
  WHERE c.ctid = picked.tid AND l_news_retention_private.is_l_news_idle();
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION l_news_private.l_news_prune_ready_checkpoints(integer)
  FROM PUBLIC, anon, authenticated, service_role;

