create table public.monitor_user_presence (
 user_id uuid primary key references public.monitor_profiles(id) on delete cascade,
 last_opened_at timestamptz,
 last_active_at timestamptz
);
alter table public.monitor_user_presence enable row level security;
revoke all on public.monitor_user_presence from public, anon, authenticated;
grant select, insert, update, delete on public.monitor_user_presence to service_role;
create function public.monitor_record_presence(p_user_id uuid, p_event text) returns void
language plpgsql security invoker set search_path = '' as $$
declare t timestamptz := clock_timestamp();
begin
 if p_event not in ('open','activity') or p_event is null then raise exception 'invalid presence event'; end if;
 if not exists (select 1 from public.monitor_profiles where id=p_user_id and status='active') then raise exception 'active profile required'; end if;
 insert into public.monitor_user_presence as x (user_id,last_opened_at,last_active_at)
 values (p_user_id,case when p_event='open' then t end,case when p_event='activity' then t end)
 on conflict (user_id) do update set
 last_opened_at=case when p_event='open' then greatest(x.last_opened_at,t) else x.last_opened_at end,
 last_active_at=case when p_event='activity' then greatest(x.last_active_at,t) else x.last_active_at end
 where (p_event='open' and (x.last_opened_at is null or x.last_opened_at<t-interval '5 seconds'))
 or (p_event='activity' and (x.last_active_at is null or x.last_active_at<=t-interval '5 minutes'));
end $$;
revoke all on function public.monitor_record_presence(uuid,text) from public, anon, authenticated;
grant execute on function public.monitor_record_presence(uuid,text) to service_role;
