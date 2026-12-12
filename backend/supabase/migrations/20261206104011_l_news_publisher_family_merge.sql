CREATE OR REPLACE FUNCTION public.l_news_merge_edition(p_winner uuid, p_duplicate uuid)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  winner public.l_news_items;
  duplicate public.l_news_items;
  urls jsonb;
  replaced jsonb;
begin
  select * into winner from public.l_news_items where id=p_winner for update;
  select * into duplicate from public.l_news_items where id=p_duplicate for update;
  if winner.id is null or duplicate.id is null or winner.id=duplicate.id
     or winner.state<>'ready' or (winner.source_domain is distinct from duplicate.source_domain
       and not public.l_news_same_publisher_edition(winner.canonical_url,duplicate.canonical_url)) then
    raise exception 'invalid_publisher_edition_merge';
  end if;

  select jsonb_agg(value order by value) into urls from (
    select jsonb_array_elements_text(coalesce(winner.card#>'{provenance,url_aliases}','[]'))
    union select jsonb_array_elements_text(coalesce(duplicate.card#>'{provenance,url_aliases}','[]'))
    union select winner.canonical_url
    union select duplicate.canonical_url
  ) merged(value);
  replaced:=coalesce(winner.card#>'{provenance,superseded_document_ids}','[]');
  if duplicate.card is not null then
    select jsonb_agg(value order by value) into replaced from (
      select jsonb_array_elements_text(replaced)
      union select duplicate.document_uid
      union select jsonb_array_elements_text(coalesce(duplicate.card#>'{provenance,superseded_document_ids}','[]'))
    ) merged(value);
  end if;
  update public.l_news_items
  set card=case when replaced='[]'::jsonb then jsonb_set(winner.card,'{provenance,url_aliases}',urls)
                else jsonb_set(jsonb_set(winner.card,'{provenance,url_aliases}',urls),'{provenance,superseded_document_ids}',replaced) end,
      revision=nextval('public.l_news_revision_seq'),updated_at=now()
  where id=winner.id;

  update public.l_news_url_aliases set item_id=winner.id where item_id=duplicate.id;
  update public.l_news_observations set item_id=winner.id,disposition='canonical_duplicate' where item_id=duplicate.id;
  insert into public.l_news_run_items(run_id,item_id,role)
  select run_id,winner.id,case when run_id=winner.ready_run_id then 'new' when role='upgrade' then 'upgrade' else 'seen' end
  from public.l_news_run_items where item_id=duplicate.id on conflict (run_id,item_id) do nothing;
  delete from public.l_news_run_items where item_id=duplicate.id;
  update public.l_news_known_urls set document_uid=winner.document_uid
  where document_uid=duplicate.document_uid and origin='api_collector';
  update public.l_news_items set state='rejected',reason='canonical_duplicate',updated_at=now() where id=duplicate.id;
  update public.l_news_runs set revision=nextval('public.l_news_revision_seq'),updated_at=now() where id=winner.ready_run_id;
end;
$function$

