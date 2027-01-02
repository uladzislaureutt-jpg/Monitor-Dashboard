-- Apply only to account 2. No changes to bank_threads_runs or general TikTok.
CREATE TABLE public.bank_tiktok_runs (
 run_id text PRIMARY KEY CHECK (run_id ~ '^[1-9][0-9]{0,21}$'),
 run_number bigint NOT NULL CHECK (run_number > 0), generated_at timestamptz NOT NULL,
 week_key text NOT NULL, lookback_hours integer NOT NULL CHECK (lookback_hours BETWEEN 1 AND 744),
 item_count integer NOT NULL CHECK (item_count BETWEEN 0 AND 500),
 items jsonb NOT NULL CHECK (jsonb_typeof(items)='array' AND jsonb_array_length(items)=item_count),
 content_hash text NOT NULL CHECK (content_hash ~ '^[0-9a-f]{64}$'),
 decisions jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(decisions)='object'),
 revision bigint NOT NULL DEFAULT 1 CHECK (revision>0)
);
CREATE INDEX bank_tiktok_runs_latest ON public.bank_tiktok_runs (generated_at DESC, run_id DESC);
ALTER TABLE public.bank_tiktok_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.bank_tiktok_runs FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON public.bank_tiktok_runs TO service_role;
GRANT UPDATE (decisions, revision) ON public.bank_tiktok_runs TO service_role;

CREATE FUNCTION public.bank_tiktok_moderate(p_run_id text,p_item_id text,p_bucket text,p_revision bigint)
RETURNS bigint LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
 UPDATE public.bank_tiktok_runs AS r
 SET decisions = jsonb_set(r.decisions,ARRAY[p_item_id],to_jsonb(p_bucket),true),revision = r.revision+1
 WHERE r.run_id=p_run_id AND r.revision=p_revision
   AND p_bucket IN ('accepted','comparison','review','hidden')
   AND p_item_id ~ '^[1-9][0-9]{0,21}$'
   AND r.items @> jsonb_build_array(jsonb_build_object('item_id',p_item_id))
 RETURNING r.revision
$$;
REVOKE ALL ON FUNCTION public.bank_tiktok_moderate(text,text,text,bigint) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.bank_tiktok_moderate(text,text,text,bigint) TO service_role;
