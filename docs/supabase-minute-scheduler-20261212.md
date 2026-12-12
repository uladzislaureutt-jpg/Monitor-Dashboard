# Production scheduler consolidation — 2026-12-12

Applied to monitor-workroom using SQL on 12 December 2026. Old watchdog is retained inactive for rollback. Minute-level checks, exact assistant schedule settings, direct/manual wake calls, and independent exception handling are retained. No assistant migration or key changes.

```sql
begin;
create function l_news_private.minute_tick()
returns void language plpgsql security invoker set search_path='' as $fn$
begin
 begin
  if exists(select 1 from public.l_news_runs where status in ('queued','discovering','processing'))
    or exists(select 1 from public.l_news_jobs where state in ('waiting','leased')) then
   perform l_news_private.wake();
  end if;
 exception when others then
  raise warning 'l_news_minute_tick recovery sqlstate=% error=%',SQLSTATE,left(SQLERRM,250);
 end;
 begin
  perform l_news_private.daily_all();
 exception when others then
  raise warning 'l_news_minute_tick schedule sqlstate=% error=%',SQLSTATE,left(SQLERRM,250);
 end;
end
$fn$;
revoke all on function l_news_private.minute_tick() from public,anon,authenticated,service_role;
select cron.alter_job(jobid,command:='select l_news_private.minute_tick();') from cron.job where jobname='l-news-schedule-dispatch';
select cron.alter_job(jobid,active:=false) from cron.job where jobname='l-news-pilot-worker';
commit;
```

Rollback (only if configuration still matches the consolidated deployment):

```sql
begin;
select cron.alter_job(jobid,command:='select l_news_private.daily_all();') from cron.job where jobname='l-news-schedule-dispatch';
select cron.alter_job(jobid,active:=true) from cron.job where jobname='l-news-pilot-worker';
commit;
```

The hourly resource sampler is unchanged. Verified the cron configuration and successful minute ticks after cutover. Full scheduled run acceptance still required. The expected reduction is 1,440 cron invocations/day, not a measured billing byte reduction.
