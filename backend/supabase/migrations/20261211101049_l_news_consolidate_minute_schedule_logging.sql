-- Three minute-by-minute schedule checks share one cron invocation.
-- Keep existing daily functions, individual exception handling and independent
-- queue recovery. Old cron entries remain available for a reversible cutover.
create function l_news_private.daily_all()
returns void language plpgsql security invoker set search_path='' as $$
begin
 begin
  perform l_news_private.daily();
 exception when others then
  raise warning 'l_news_schedule helper=1 sqlstate=% error=%',SQLSTATE,left(SQLERRM,250);
 end;
 begin
  perform l_news_private.daily_assistant2();
 exception when others then
  raise warning 'l_news_schedule helper=2 sqlstate=% error=%',SQLSTATE,left(SQLERRM,250);
 end;
 begin
  perform l_news_private.daily_newsdata();
 exception when others then
  raise warning 'l_news_schedule helper=3 sqlstate=% error=%',SQLSTATE,left(SQLERRM,250);
 end;
end;$$;
revoke all on function l_news_private.daily_all() from public,anon,authenticated,service_role;

do $migration$
declare j record;
begin
 if (select count(*) from cron.job where active and schedule='* * * * *'
  and username=current_user and database=current_database() and
  ((jobname='l-news-pilot-daily' and command='select l_news_private.daily();')
  or (jobname='l-news-assistant2-daily' and command='select l_news_private.daily_assistant2();')
  or (jobname='l-news-newsdata-daily' and command='select l_news_private.daily_newsdata();')))<>3 then
  raise exception 'unexpected existing assistant schedules; migration aborted';
 end if;
 if not exists(select 1 from cron.job where jobname='l-news-pilot-worker'
  and active and schedule='* * * * *' and command='select l_news_private.wake();') then
  raise exception 'independent queue recovery not configured';
 end if;
 perform cron.schedule('l-news-schedule-dispatch','* * * * *','select l_news_private.daily_all();');
 for j in select jobid from cron.job where jobname in ('l-news-pilot-daily','l-news-assistant2-daily','l-news-newsdata-daily') loop
  perform cron.alter_job(j.jobid,active:=false);
 end loop;
end $migration$;
-- Rollback (if needed): reactivate the three old daily jobs and disable
-- l-news-schedule-dispatch in one transaction. Keep the worker job active.

