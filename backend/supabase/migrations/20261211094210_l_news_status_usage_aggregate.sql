create function public.l_news_status_usage(p_now timestamptz)
returns jsonb
language sql stable security invoker
set search_path = ''
as $$
 select jsonb_build_object(
  'newscatcher_usage',jsonb_build_object(
   'days',30,
   'credits',coalesce(sum(credits) filter(where provider='newscatcher' and created_at>=p_now-interval '720 hours'),0),
   'assistant',coalesce(sum(credits) filter(where provider='newscatcher' and endpoint='articles' and created_at>=p_now-interval '720 hours'),0),
   'event',coalesce(sum(credits) filter(where provider='newscatcher' and endpoint='event_articles' and created_at>=p_now-interval '720 hours'),0),
   'diagnostic',coalesce(sum(credits) filter(where provider='newscatcher' and endpoint not in ('articles','event_articles') and created_at>=p_now-interval '720 hours'),0),
   'unconfirmed',count(*) filter(where provider='newscatcher' and credits is null and created_at>=p_now-interval '720 hours')),
  'diagnostic_usage',jsonb_build_object(
   'days',30,
   'cloro_credits',coalesce(sum(credits) filter(where provider='cloro' and left(endpoint,11)='assistant2_' and created_at>=p_now-interval '720 hours'),0),
   'currents_requests',count(*) filter(where provider='currents' and billable is not false and left(endpoint,11)='assistant2_' and created_at>=p_now-interval '720 hours'),
   'thenews_requests',count(*) filter(where provider='thenews' and billable is not false and left(endpoint,11)='assistant2_' and created_at>=p_now-interval '720 hours')),
  'newsdata_usage',jsonb_build_object('unconfirmed',count(*) filter(where provider='newsdata' and credits is null))
 )
 from public.l_news_usage
 where created_at>=p_now-interval '768 hours'
 and provider in ('newscatcher','cloro','currents','thenews','newsdata');
$$;
revoke all on function public.l_news_status_usage(timestamptz) from public, anon, authenticated;
grant execute on function public.l_news_status_usage(timestamptz) to service_role;
