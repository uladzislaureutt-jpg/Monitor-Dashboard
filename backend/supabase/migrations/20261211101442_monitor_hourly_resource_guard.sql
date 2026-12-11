create schema monitor_resource_private;
revoke all on schema monitor_resource_private from public,anon,authenticated;
grant usage on schema monitor_resource_private to service_role;
create table monitor_resource_private.hourly (
 bucket timestamptz primary key,
 sampled_at timestamptz not null,
 db_reset timestamptz,
 stmt_reset timestamptz,
 stmt_dealloc bigint not null,
 transactions bigint not null,
 api_calls bigint not null,
 transaction_delta bigint,
 api_delta bigint,
 baseline_api numeric,
 alert text
);
alter table monitor_resource_private.hourly enable row level security;
revoke all on monitor_resource_private.hourly from public,anon,authenticated,service_role;
grant select on monitor_resource_private.hourly to service_role;

-- Rate signals, NOT billable network bytes or log ingestion.
create function monitor_resource_private.classify(p_calls bigint,p_tx bigint,p_baseline numeric)
returns text language sql immutable security invoker set search_path='' as $$
 select case when p_calls>=6000 then 'api_absolute'
 when p_calls>=1500 and p_baseline is not null and p_calls>=3*p_baseline then 'api_spike'
 when p_tx>=20000 then 'transactions_absolute' else null end;
$$;
revoke all on function monitor_resource_private.classify(bigint,bigint,numeric) from public,anon,authenticated,service_role;

create function monitor_resource_private.sample()
returns void language plpgsql security invoker set search_path='' as $$
declare t timestamptz:=clock_timestamp(); b timestamptz:=date_trunc('hour',t,'UTC');
 prev monitor_resource_private.hourly%rowtype;
 dbreset timestamptz; sreset timestamptz; dealloc bigint; tx bigint; calls bigint;
 dt bigint; dc bigint; base numeric; alarm text;
begin
 perform pg_advisory_xact_lock(hashtext('monitor-resource-hourly-v1'));
 if exists(select 1 from monitor_resource_private.hourly where bucket=b) then return;end if;
 select stats_reset,xact_commit+xact_rollback into dbreset,tx from pg_catalog.pg_stat_database where datname=current_database();
 select stats_reset,i.dealloc into sreset,dealloc from extensions.pg_stat_statements_info i;
 select coalesce(sum(s.calls),0)::bigint into calls from extensions.pg_stat_statements s
 join pg_catalog.pg_roles r on r.oid=s.userid
 where s.dbid=(select oid from pg_catalog.pg_database where datname=current_database())
 and r.rolname in ('authenticated','anon','service_role') and s.toplevel;
 select * into prev from monitor_resource_private.hourly order by bucket desc limit 1;
 -- Reject intervals spanning resets, evictions or a missed hour.
 if prev.bucket=b-interval '1 hour' and t-prev.sampled_at between interval '45 minutes' and interval '75 minutes' then
  if dbreset is not distinct from prev.db_reset and tx>=prev.transactions then
   dt:=round((tx-prev.transactions)*3600.0/extract(epoch from t-prev.sampled_at))::bigint;
  end if;
  if sreset is not distinct from prev.stmt_reset and dealloc=prev.stmt_dealloc and calls>=prev.api_calls then
   dc:=round((calls-prev.api_calls)*3600.0/extract(epoch from t-prev.sampled_at))::bigint;
  end if;
 end if;
 select case when count(*)>=6 then percentile_cont(.5) within group(order by api_delta)::numeric end into base
 from monitor_resource_private.hourly where bucket>=b-interval '7 days' and api_delta is not null;
 alarm:=monitor_resource_private.classify(dc,dt,base);
 insert into monitor_resource_private.hourly values(b,t,dbreset,sreset,dealloc,tx,calls,dt,dc,base,alarm);
 if alarm is not null and not exists(select 1 from monitor_resource_private.hourly
  where bucket<b and bucket>=b-interval '6 hours' and alert=alarm) then
  raise warning 'monitor_resource_alert code=% api_sql_per_hour=% transactions_per_hour=% baseline=%',alarm,dc,dt,base;
 end if;
 delete from monitor_resource_private.hourly where bucket<b-interval '45 days';
end;$$;
revoke all on function monitor_resource_private.sample() from public,anon,authenticated,service_role;

create function public.monitor_resource_summary()
returns jsonb language sql stable security invoker set search_path='' as $$
 select jsonb_build_object(
 'latest',(select jsonb_build_object('sampled_at',sampled_at,'api_per_hour',api_delta,'transactions_per_hour',transaction_delta,'baseline_api',baseline_api,'alert',alert) from monitor_resource_private.hourly order by bucket desc limit 1),
 'alerts_24h',coalesce((select jsonb_agg(jsonb_build_object('sampled_at',sampled_at,'alert',alert,'api_per_hour',api_delta,'transactions_per_hour',transaction_delta) order by sampled_at desc) from monitor_resource_private.hourly where sampled_at>=now()-interval '24 hours' and alert is not null),'[]'::jsonb),
 'valid_hours_24h',(select count(*) from monitor_resource_private.hourly where sampled_at>=now()-interval '24 hours' and api_delta is not null)
 );
$$;
revoke all on function public.monitor_resource_summary() from public,anon,authenticated;
grant execute on function public.monitor_resource_summary() to service_role;
select cron.schedule('monitor-resource-hourly','13 * * * *','select monitor_resource_private.sample();');
select monitor_resource_private.sample();

