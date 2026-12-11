-- Finish a claimed job and refresh its run atomically. Never accept an old lease.
create function public.l_news_finish_job(
 p_job bigint,p_attempt integer,p_lease_until timestamptz,p_outcome text,
 p_result jsonb,p_error text,p_available_at timestamptz
) returns jsonb language plpgsql security invoker set search_path='' as $$
declare j public.l_news_jobs%rowtype; rid uuid; counts jsonb; helper smallint;
begin
 if p_outcome is null or p_outcome not in ('done','defer','retry','failed') or
    (p_outcome in ('defer','retry','failed') and p_available_at is null) then
  raise exception 'invalid_job_outcome' using errcode='22023';
 end if;
 select run_id into rid from public.l_news_jobs where id=p_job;
 -- Serialize completions of the same run before updating counters.
 if rid is not null then perform 1 from public.l_news_runs where id=rid for update;end if;
 update public.l_news_jobs
 set state=case when p_outcome in ('defer','retry') then 'waiting' else p_outcome end,
  attempts=case when p_outcome='defer' then greatest(attempts-1,0) else attempts end,
  result=case when p_outcome='done' then p_result else result end,
  error=case when p_outcome='done' then null when p_outcome='defer' then error else left(p_error,350) end,
  available_at=case when p_outcome='done' then available_at else p_available_at end,
  lease_until=null,updated_at=now()
 where id=p_job and state='leased' and attempts=p_attempt and lease_until=p_lease_until
 returning * into j;
 if not found then return jsonb_build_object('accepted',false,'wake',false);end if;
 if p_outcome='failed' and j.kind='article' then
  update public.l_news_items set state='failed',reason=left(p_error,250)
   where id=(j.payload->>'item_id')::uuid and state<>'ready';
 end if;
 if j.run_id is not null then
  counts:=public.l_news_refresh_run(j.run_id);
  if (counts->>'jobs_pending')::bigint=0 then
   select assistant_id into helper from public.l_news_runs where id=j.run_id;
   insert into public.l_news_jobs(run_id,kind,payload,dedupe_key)
    values(null,case helper when 3 then 'newsdata_probe' when 2 then 'assistant2_probe' else 'probe' end,
    '{"pages":[]}'::jsonb,j.run_id::text||':quota-final')
    on conflict(dedupe_key) do nothing;
  end if;
 end if;
 return jsonb_build_object('accepted',true,'wake',exists(
  select 1 from public.l_news_jobs
  where (state='waiting' or (state='leased' and lease_until<now())) and available_at<=now() and attempts<4
 ));
end;$$;
revoke all on function public.l_news_finish_job(bigint,integer,timestamptz,text,jsonb,text,timestamptz) from public,anon,authenticated;
grant execute on function public.l_news_finish_job(bigint,integer,timestamptz,text,jsonb,text,timestamptz) to service_role;

-- Keep cron reconciliation and lease recovery separate from the hot dispatch path.
create function l_news_private.dispatch() returns bigint language plpgsql set search_path='' as $$
declare secret_value text;r bigint;begin
 if (select count(*) from public.l_news_jobs where state='leased' and lease_until>now())>=3 then return null;end if;
 if not exists(select 1 from public.l_news_jobs where (state='waiting' or (state='leased' and lease_until<now())) and available_at<=now() and attempts<4) then return null;end if;
 select decrypted_secret into secret_value from vault.decrypted_secrets where name='l_news_worker_token';
 select net.http_post(url:='https://kcmmnngcjfmyjzzczvko.supabase.co/functions/v1/l-news-collector',
  headers:=jsonb_build_object('content-type','application/json','x-l-news-worker',secret_value),
  body:='{"action":"worker"}'::jsonb,timeout_milliseconds:=120000) into r;
 return r;
end;$$;
revoke all on function l_news_private.dispatch() from public,anon,authenticated;
create or replace function l_news_private.wake() returns bigint language plpgsql set search_path='' as $$
declare run_row record;begin
 update public.l_news_jobs set state='failed',error='worker_lease_exhausted',updated_at=now()
 where state='leased' and lease_until<now() and attempts>=4;
 for run_row in select id from public.l_news_runs where status in ('queued','discovering','processing') order by id loop
  perform public.l_news_refresh_run(run_row.id);
 end loop;
 return l_news_private.dispatch();
end;$$;
-- Existing restricted wrapper; preserve its security context and signature.
create or replace function public.l_news_wake() returns bigint language sql security definer set search_path='' as $$
 select l_news_private.dispatch();
$$;
revoke all on function public.l_news_wake() from public,anon,authenticated;
grant execute on function public.l_news_wake() to service_role;

