-- Recover existing failed copies atomically, preserving cards, URLs and observation history.
do $$
declare winner public.l_news_items; duplicate public.l_news_items; urls jsonb; replaced jsonb; pair record; affected record;
begin
 for pair in
  select distinct w.id winner_id,d.id duplicate_id from public.l_news_jobs j
  join public.l_news_items d on d.id=(j.payload->>'item_id')::uuid
  join public.l_news_url_aliases a on a.alias='edition:diena.lt:'||substring(d.canonical_url from '-([0-9]{5,12})$')
  join public.l_news_items w on w.id=a.item_id and w.state='ready' and w.id<>d.id
  where j.state='failed' and j.error='invalid_publisher_edition_merge'
    and d.canonical_url ~ '^https?://([a-z0-9-]+[.])*diena[.]lt/'
 loop
  select * into winner from public.l_news_items where id=pair.winner_id for update;
  select * into duplicate from public.l_news_items where id=pair.duplicate_id for update;
  if winner.id is null or duplicate.id is null or winner.id=duplicate.id
     or winner.state<>'ready' or winner.canonical_url !~ '^https?://([a-z0-9-]+[.])*diena[.]lt/'
     or duplicate.canonical_url !~ '^https?://([a-z0-9-]+[.])*diena[.]lt/'
     or substring(winner.canonical_url from '-([0-9]{5,12})$') is distinct from substring(duplicate.canonical_url from '-([0-9]{5,12})$') then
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

  update public.l_news_jobs set state='done',error=null,lease_until=null,updated_at=now(),
   result=jsonb_build_object('duplicate',true,'recovered_from','invalid_publisher_edition_merge','winner',winner.document_uid)
  where state='failed' and error='invalid_publisher_edition_merge' and payload->>'item_id'=duplicate.id::text;
 end loop;
 for affected in select distinct run_id from public.l_news_jobs where result->>'recovered_from'='invalid_publisher_edition_merge'
 loop perform public.l_news_refresh_run(affected.run_id);end loop;
end$$;
select id,state,result from public.l_news_jobs where result->>'recovered_from'='invalid_publisher_edition_merge' order by id;
