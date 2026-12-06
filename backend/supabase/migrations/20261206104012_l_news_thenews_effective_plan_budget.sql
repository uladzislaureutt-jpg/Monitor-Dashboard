create or replace function public.l_news_thenews_plan_budget(p_run uuid)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare s jsonb; account public.l_news_provider_state; balance numeric; checked jsonb;
 run_used integer; day_used integer; month_used integer; provider_used integer; available integer;
 day_start timestamptz:=((now() at time zone 'Europe/Minsk')::date::timestamp at time zone 'Europe/Minsk');
 utc_start timestamptz:=((now() at time zone 'UTC')::date::timestamp at time zone 'UTC');
begin
 select settings into strict s from public.l_news_runs where id=p_run and assistant_id=2;
 select * into account from public.l_news_provider_state where provider='thenews';
 select count(*) filter(where u.run_id=p_run),count(*) filter(where u.created_at>=day_start),count(*)
 into run_used,day_used,month_used from public.l_news_usage u join public.l_news_runs r on r.id=u.run_id
 where u.provider='thenews' and u.billable and r.assistant_id=2 and u.created_at>=now()-interval '30 days';
 if nullif(account.info#>>'{limits,resetAt}','')::timestamptz>now() then
  select count(*) into provider_used from public.l_news_usage where provider='thenews' and billable and created_at>=account.updated_at;
  balance:=nullif(account.info#>>'{limits,remaining}','')::numeric-provider_used;
 end if;
 if balance is null then
  select count(*) into provider_used from public.l_news_usage where provider='thenews' and billable and created_at>=utc_start;
  balance:=coalesce(nullif(account.info#>>'{limits,limit}','')::numeric,25)-provider_used;
 end if;
 available:=greatest(0,least(coalesce((s->>'thenews_per_run')::integer,0)-run_used,
  coalesce((s->>'thenews_daily_requests')::integer,0)-day_used,
  coalesce((s->>'thenews_monthly_requests')::integer,0)-month_used,
  floor(balance-coalesce((s->>'thenews_reserve')::integer,1))::integer));
 select coalesce(jsonb_object_agg(domain,last_at),'{}') into checked from (
  select domain,max(u.created_at) last_at from public.l_news_usage u
  join public.l_news_jobs j on j.id=u.job_id cross join lateral jsonb_array_elements_text(j.payload->'domains') domain
  where u.provider='thenews' and u.status=200 and u.created_at>=now()-interval '30 days' group by domain
 ) coverage;
 return jsonb_build_object('available',available,'checked',checked);
end$$;
revoke all on function public.l_news_thenews_plan_budget(uuid) from public,anon,authenticated;
grant execute on function public.l_news_thenews_plan_budget(uuid) to service_role;
