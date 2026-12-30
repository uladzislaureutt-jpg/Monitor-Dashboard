-- TikTok cloud transport copies only. Local files and moderation are not changed.
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '20s';

ALTER TABLE public.tiktok_network_cards ADD COLUMN IF NOT EXISTS cloud_expires_at timestamptz;

CREATE OR REPLACE FUNCTION private.tiktok_cloud_copy_expire_stamp()
RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER
SET search_path TO pg_catalog
SET timezone TO 'UTC'
AS $$
DECLARE
  v_raw text := NEW.card->>'generated_at';
  v_at timestamptz;
  v_now timestamptz := statement_timestamp();
BEGIN
  -- Old clients upload full local archives. Silently skip old/invalid version
  -- payloads rather than error on the whole RPC batch or refresh their age.
  IF v_raw IS NULL OR v_raw !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]+)?(Z|[+-]00:00)$'
    OR NOT pg_input_is_valid(v_raw, 'timestamptz') THEN
    RETURN NULL;
  END IF;
  v_at := v_raw::timestamptz;
  IF v_at <= v_now - interval '168 hours' OR v_at > v_now + interval '5 minutes' THEN
    RETURN NULL;
  END IF;
  NEW.cloud_expires_at := least(v_at, v_now) + interval '168 hours';
  IF TG_OP = 'UPDATE' AND OLD.card->>'generated_at' = v_raw AND OLD.cloud_expires_at IS NOT NULL THEN
    NEW.cloud_expires_at := least(NEW.cloud_expires_at, OLD.cloud_expires_at);
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.tiktok_cloud_copy_expire_stamp() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS tiktok_cloud_copy_expire_stamp ON public.tiktok_network_cards;
CREATE TRIGGER tiktok_cloud_copy_expire_stamp
  BEFORE INSERT OR UPDATE ON public.tiktok_network_cards
  FOR EACH ROW EXECUTE FUNCTION private.tiktok_cloud_copy_expire_stamp();

-- Trigger skips expired/invalid rows; recent copies receive their immutable
-- generation-based expiry. Legacy updated_at timestamps are unchanged.
UPDATE public.tiktok_network_cards SET cloud_expires_at = NULL WHERE cloud_expires_at IS NULL;
CREATE INDEX IF NOT EXISTS tiktok_cloud_expires_idx ON public.tiktok_network_cards(cloud_expires_at);

-- No extension of existing RLS rights. Hide expired copies from operators
-- immediately. Admin exception is needed for an authorized old-client upsert
-- to replace an expired version with a fresh one during bounded purge.
DROP POLICY IF EXISTS tiktok_cards_cloud_retention_select ON public.tiktok_network_cards;
CREATE POLICY tiktok_cards_cloud_retention_select ON public.tiktok_network_cards
  AS RESTRICTIVE FOR SELECT TO authenticated
  USING ((SELECT private.monitor_is_admin((SELECT auth.uid()))) OR cloud_expires_at > statement_timestamp());

-- Private owner-only bounded removal; independent moderation/tombstones and
-- every other monitoring table are unaffected. Schedule after compatibility
-- and aggregate schema checks in deployment, not in this DDL migration.
CREATE OR REPLACE FUNCTION private.tiktok_prune_cloud_copies(p_limit int DEFAULT 250)
RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY INVOKER
SET search_path TO pg_catalog
SET lock_timeout TO '2s'
AS $$
DECLARE v_count int;
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 500 THEN
    RAISE EXCEPTION 'invalid TikTok cloud retention limit' USING ERRCODE = '22023';
  END IF;
  IF NOT pg_try_advisory_xact_lock(hashtextextended('tiktok-cloud-copy-retention:v1',0)) THEN
    RETURN 0;
  END IF;
  WITH picked AS MATERIALIZED (
    SELECT item_id
    FROM public.tiktok_network_cards
    WHERE cloud_expires_at IS NULL OR cloud_expires_at <= statement_timestamp()
    ORDER BY cloud_expires_at NULLS FIRST, item_id
    LIMIT p_limit
    FOR UPDATE SKIP LOCKED
  )
  DELETE FROM public.tiktok_network_cards n
  USING picked
  WHERE n.item_id = picked.item_id
    AND (n.cloud_expires_at IS NULL OR n.cloud_expires_at <= statement_timestamp());
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;
REVOKE ALL ON FUNCTION private.tiktok_prune_cloud_copies(int) FROM PUBLIC, anon, authenticated, service_role;

-- Schedule only database-local, bounded cleanup. No HTTP or content exports.
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '20s';
SELECT cron.schedule(
  'tiktok-cloud-copy-retention-7d',
  '2,17,32,47 * * * *',
  $job$SET LOCAL lock_timeout='2s'; SET LOCAL statement_timeout='15s'; SELECT private.tiktok_prune_cloud_copies(250);$job$
);
