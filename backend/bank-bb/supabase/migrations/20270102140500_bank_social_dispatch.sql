-- Account #2 only. Compact administrative receipt ledger; no publication or user identifiers.
CREATE TABLE public.bank_social_dispatches (
 request_id uuid PRIMARY KEY,
 module text NOT NULL CHECK (module IN ('threads','tiktok')),
 hours integer NOT NULL CHECK (hours IN (24,48,72,96,168)),
 created_at timestamptz NOT NULL DEFAULT now(),
 outcome text NOT NULL DEFAULT 'pending' CHECK (outcome IN ('pending','observed','rejected'))
);
CREATE UNIQUE INDEX bank_social_one_pending ON public.bank_social_dispatches(module) WHERE outcome='pending';
ALTER TABLE public.bank_social_dispatches ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.bank_social_dispatches FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT ON public.bank_social_dispatches TO service_role;
GRANT UPDATE (outcome) ON public.bank_social_dispatches TO service_role;
CREATE FUNCTION public.bank_social_claim_dispatch(p_module text,p_request_id uuid,p_hours integer)
RETURNS boolean LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path='' AS $$
 WITH inserted AS (
   INSERT INTO public.bank_social_dispatches(module,request_id,hours)
   VALUES(p_module,p_request_id,p_hours) ON CONFLICT DO NOTHING RETURNING 1
 ) SELECT EXISTS(SELECT 1 FROM inserted)
$$;
REVOKE ALL ON FUNCTION public.bank_social_claim_dispatch(text,uuid,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.bank_social_claim_dispatch(text,uuid,integer) TO service_role;
