-- Same explicit, per-user grant model as other Monitor modules.
-- This only registers the module: no operator is granted access by migration.
insert into public.monitor_access(monitor_key,enabled,maintenance_message_ru,maintenance_message_be)
values ('bank_bb',true,'Технические работы','Тэхнічныя работы')
on conflict(monitor_key) do nothing;

-- RLS stays authoritative; no service credential or privilege escalation.
-- The only result is the caller's role for the Banks content API. Admin
-- privileges are not granted by a module permission.
create or replace function public.monitor_bank_content_access()
returns jsonb language sql stable security invoker set search_path='' as $$
 select jsonb_build_object('uid',p.id,'role',case when p.is_admin then 'admin' else 'operator' end)
 from public.monitor_profiles p
 where p.id=(select auth.uid()) and p.status='active' and p.password_change_required=false
 and (p.is_admin=true or exists(
   select 1 from public.monitor_access g join public.user_monitor_access u using(monitor_key)
   where g.monitor_key='bank_bb' and g.enabled=true and u.user_id=p.id and u.enabled=true
 ));
$$;
revoke all on function public.monitor_bank_content_access() from public,anon,authenticated,service_role;
grant execute on function public.monitor_bank_content_access() to authenticated;
