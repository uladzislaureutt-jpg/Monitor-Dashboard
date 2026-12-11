-- RLS remains authoritative. These read-only snapshots never bypass it.
create function public.monitor_access_snapshot()
returns jsonb language sql stable security invoker set search_path='' as $$
 with me as (
  select id,display_name,email,is_admin,name_confirmed,status,locale
  from public.monitor_profiles where id=(select auth.uid())
 ), globals as (
  select monitor_key,enabled,maintenance_message_ru,maintenance_message_be
  from public.monitor_access order by monitor_key
 ), personal as (
  select monitor_key,enabled from public.user_monitor_access
  where user_id=(select auth.uid())
 )
 select jsonb_build_object(
  'profile',(select to_jsonb(me) from me),
  'globals',coalesce((select jsonb_agg(to_jsonb(g) order by g.monitor_key) from globals g),'[]'::jsonb),
  'personal',coalesce((select jsonb_agg(to_jsonb(p) order by p.monitor_key) from personal p),'[]'::jsonb)
 );
$$;
revoke all on function public.monitor_access_snapshot() from public,anon;
grant execute on function public.monitor_access_snapshot() to authenticated;

create function public.monitor_moderation_snapshot(p_room_key text,p_monitor_key text,p_revision text default null)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare f jsonb;e jsonb;rev text;begin
 if auth.uid() is null or not exists(select 1 from public.monitor_profiles where id=auth.uid() and status='active') then
  raise exception 'access_denied' using errcode='42501';
 end if;
 select coalesce(jsonb_agg(jsonb_build_object('document_uid',document_uid,'user_id',user_id,'user_name',user_name,'created_at',created_at)
  order by created_at,document_uid,user_id),'[]'::jsonb) into f
 from public.publication_flags where room_key=p_room_key and monitor_key=p_monitor_key;
 select coalesce(jsonb_agg(jsonb_build_object('document_uid',document_uid,'excluded_by_name',excluded_by_name,'created_at',created_at)
  order by created_at,document_uid),'[]'::jsonb) into e
 from public.publication_exclusions where room_key=p_room_key and monitor_key=p_monitor_key;
 rev:=encode(sha256(convert_to(jsonb_build_array(f,e)::text,'UTF8')),'hex');
 if rev=p_revision then return jsonb_build_object('revision',rev,'unchanged',true);end if;
 return jsonb_build_object('revision',rev,'unchanged',false,'flags',f,'exclusions',e);
end;$$;
revoke all on function public.monitor_moderation_snapshot(text,text,text) from public,anon;
grant execute on function public.monitor_moderation_snapshot(text,text,text) to authenticated;

