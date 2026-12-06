-- Diena regional editions share a publisher-assigned article ID. No cross-outlet title matching.
create or replace function public.l_news_same_publisher_edition(a text,b text)
returns boolean language sql immutable strict security invoker set search_path='' as $$
 select coalesce(
  a ~ '^https?://([a-z0-9-]+[.])*diena[.]lt/' and b ~ '^https?://([a-z0-9-]+[.])*diena[.]lt/'
  and substring(split_part(split_part(a,'?',1),'#',1) from '-([0-9]{5,12})/?$') is not null
  and substring(split_part(split_part(a,'?',1),'#',1) from '-([0-9]{5,12})/?$')
    =substring(split_part(split_part(b,'?',1),'#',1) from '-([0-9]{5,12})/?$'),false);
$$;
revoke all on function public.l_news_same_publisher_edition(text,text) from public,anon,authenticated;
grant execute on function public.l_news_same_publisher_edition(text,text) to service_role;

