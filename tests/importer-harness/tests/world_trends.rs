use std::{fs,io::Write,path::PathBuf,sync::atomic::{AtomicU64,Ordering}};
use monitor_importer_checks::{db,importer};
use serde_json::{json,Value};
use zip::{ZipWriter,write::SimpleFileOptions};
use sha2::{Digest,Sha256};
static NEXT:AtomicU64=AtomicU64::new(0);
fn temp()->PathBuf{let p=std::env::temp_dir().join(format!("world-trends-{}-{}",std::process::id(),NEXT.fetch_add(1,Ordering::SeqCst)));fs::create_dir_all(&p).unwrap();p}
fn package(db_path:&std::path::Path,run:i64,days:i64,catalog_size:usize)->Value{
 let conn=db::open_database(db_path).unwrap();
 let at:String=conn.query_row("SELECT strftime('%Y-%m-%dT%H:%M:%SZ','now','-'||?1||' days','-1 hour')",[days],|r|r.get(0)).unwrap();
 let sources:Vec<Value>=(0..catalog_size).map(|i|json!({"schema_version":"0.3","monitor_key":"world_trends","source":format!("Editor {i}"),"source_id":format!("s{i}"),"domain":format!("s{i}.example.org"),"results":if i<3{1}else{0}})).collect();
 let publications:Vec<Value>=(0..3).map(|i|json!({"schema_version":"0.3","monitor_key":"world_trends","document_id":format!("wt-doc:a{days}-{i}"),"monitor_item_id":format!("wt-item:a{days}-{i}"),"source":{"name":format!("Editor {i}"),"type":"media"},"publication":{"title":format!("Actual publication {i}"),"url":format!("https://s{i}.example.org/news/{days}"),"normalized_url":format!("https://s{i}.example.org/news/{days}"),"published_at":at,"preview_image_url":"https://img.example.org/a.jpg"},"classification":{"category":"Мировая повестка"},"event":{}})).collect();
 let articles:Vec<Value>=(0..3).map(|i|json!({"id":format!("a{days}-{i}"),"source_id":format!("s{i}"),"url":format!("https://s{i}.example.org/news/{days}")})).collect();
 json!({"manifest":{"dashboard_contract_version":"0.3","monitor":{"key":"world_trends","display_name":"World Trends"},"run":{"run_number":run,"github_run_id":run.to_string(),"started_at":at,"dry_run":false,"collector":"world_trends"},"files":{"publications":"publications.jsonl","source_metrics":"source_metrics.jsonl","run_metrics":"run_metrics.json","trends":"trends.json"},"capabilities":{}},"publications":publications,"source_metrics":sources,"run_metrics":{"schema_version":"0.3","monitor_key":"world_trends","final_publications":3},"trends":[{"id":format!("event-{days}"),"title":"Проверенный сюжет","summary":"Сводка по фактическим публикациям","source_count":3,"score":3.0,"articles":articles}]})
}
fn zip_bundle(dir:&std::path::Path,value:&Value)->PathBuf{
 let p=dir.join("dashboard_bundle.zip");let mut z=ZipWriter::new(fs::File::create(&p).unwrap());
 for (key,name,jsonl) in [("manifest","manifest.json",false),("publications","publications.jsonl",true),("source_metrics","source_metrics.jsonl",true),("run_metrics","run_metrics.json",false),("trends","trends.json",false)]{
 z.start_file(name,SimpleFileOptions::default()).unwrap();
 let text=if jsonl {value[key].as_array().unwrap().iter().map(|v|v.to_string()+"\n").collect::<String>()}else{value[key].to_string()};z.write_all(text.as_bytes()).unwrap();
 }
 if let Some(rows)=value.get("full_texts").and_then(Value::as_array){
  z.start_file("full_texts.jsonl",SimpleFileOptions::default()).unwrap();
  z.write_all(rows.iter().map(|v|v.to_string()+"\n").collect::<String>().as_bytes()).unwrap();
 }
 z.finish().unwrap();p
}

#[test]
fn belarus_card_is_imported_without_trends_and_respects_period_and_empty_updates() {
 let dir=temp();let path=dir.join("db.sqlite");db::initialize_database(&path).unwrap();
 let mut bundle=package(&path,1,0,12);
 let published=package(&path,2,2,12)["manifest"]["run"]["started_at"].clone();
 bundle["publications"]=json!([]);
 bundle["trends"]=json!([]);
 bundle["run_metrics"]["final_publications"]=json!(0);
 bundle["run_metrics"]["belarus_media"]=json!([{
  "document_id":"wt-doc:belarus","source":"PAP","title":"Białoruś zmienia zasady",
  "url":"https://infopakiety.pap.pl/aktualnosci/news,123,belarus","published_at":published,
  "observed_at":published,"information":"В Беларуси изменились правила пропуска.",
  "reason":"Публикация сообщает о конкретном изменении правил.","kind":"fact",
  "text_status":"headline_lead","evidence":"Białoruś zmienia zasady"
 }]);
 importer::import_bundle(&path,&zip_bundle(&dir,&bundle)).unwrap();
 let today=db::world_trends_overview(&path,1).unwrap();
 assert!(today.belarus_media.is_empty());
 let days=db::world_trends_overview(&path,3).unwrap();
 assert!(days.trends.is_empty());
 assert_eq!(days.belarus_media.len(),1);
 assert_eq!(days.belarus_media[0].source,"PAP");
 assert!(!days.belarus_media[0].adds_to_source_day);
 bundle["manifest"]["run"]["run_number"]=json!(2);
 bundle["manifest"]["run"]["github_run_id"]=json!("2");
 bundle["run_metrics"]["belarus_media"]=json!([]);
 importer::import_bundle(&path,&zip_bundle(&dir,&bundle)).unwrap();
 assert!(db::world_trends_overview(&path,7).unwrap().belarus_media.is_empty());
 fs::remove_dir_all(dir).unwrap();
}

#[test]
fn source_day_counts_only_new_belarus_publications_outside_the_trend_archive() {
 let dir=temp();let path=dir.join("db.sqlite");db::initialize_database(&path).unwrap();
 let mut bundle=package(&path,1,0,12);
 let at=bundle["manifest"]["run"]["started_at"].clone();
 let mut card=json!({
  "document_id":"wt-doc:standalone","source":"Editor 11","title":"Belarus changes entry rules",
  "url":"https://s11.example.org/belarus","published_at":null,
  "observed_at":at,"information":"Беларусь изменила условия въезда.",
  "reason":"Указано конкретное решение.","kind":"fact",
  "text_status":"headline","evidence":"Belarus changes entry rules"
 });
 let mut archived=card.clone();
 archived["document_id"]=json!("wt-doc:a0-0");
 archived["source"]=json!("Editor 0");
 archived["url"]=bundle["publications"][0]["publication"]["url"].clone();
 card["adds_to_source_day"]=json!(false);
 archived["adds_to_source_day"]=json!(true);
 bundle["run_metrics"]["belarus_media"]=json!([card,archived]);
 importer::import_bundle(&path,&zip_bundle(&dir,&bundle)).unwrap();
 for period in [1,3,7] {
  let view=db::world_trends_overview(&path,period).unwrap();
  assert_eq!(view.belarus_media.len(),2);
  assert!(view.belarus_media.iter().find(|card|card.source=="Editor 11").unwrap().adds_to_source_day);
  assert!(!view.belarus_media.iter().find(|card|card.source=="Editor 0").unwrap().adds_to_source_day);
  assert_eq!(view.sources.iter().find(|source|source.name=="Editor 11").unwrap().day,0);
 }
 fs::remove_dir_all(dir).unwrap();
}

#[test]fn translated_lead_is_displayed_and_searchable_while_original_and_reimport_are_preserved(){
 let dir=temp();let path=dir.join("db.sqlite");db::initialize_database(&path).unwrap();
 let mut v=package(&path,1,0,11);let original="The vote allows exports to 36 countries.";v["publications"][0]["publication"]["excerpt"]=json!(original);
 let hash=hex::encode(Sha256::digest(format!("Actual publication 0\0{original}").as_bytes()));
 v["run_metrics"]["lead_translations_ru"]=json!({"wt-doc:a0-0":{"original":original,"translated":"Голосование разрешает экспорт в 36 стран.","revision":1,"source_sha256":hash}});
 let zip=zip_bundle(&dir,&v);importer::import_bundle(&path,&zip).unwrap();
 let page=db::list_publications(&path,"world_trends","Голосование",None,"","","",&[],"newest",30,0).unwrap();assert_eq!(page.total,1);assert_eq!(page.items[0].excerpt.as_deref(),Some("Голосование разрешает экспорт в 36 стран."));
 let conn=db::open_database(&path).unwrap();assert_eq!(conn.query_row("SELECT excerpt FROM documents WHERE document_uid='wt-doc:a0-0'",[],|r|r.get::<_,String>(0)).unwrap(),original);
 conn.execute("DELETE FROM world_lead_translations",[]).unwrap();drop(conn);
 assert_eq!(importer::import_bundle(&path,&zip).unwrap().status,"replaced");assert_eq!(importer::import_bundle(&path,&zip).unwrap().status,"already_imported");
 v["manifest"]["run"]["run_number"]=json!(2);v["manifest"]["run"]["github_run_id"]=json!("2");v["publications"][0]["publication"]["excerpt"]=json!("An updated original lead.");v["run_metrics"]["lead_translations_ru"]=json!({});
 let zip=zip_bundle(&dir,&v);importer::import_bundle(&path,&zip).unwrap();
 assert_eq!(db::world_trends_overview(&path,1).unwrap().trends[0].publications.iter().find(|p|p.document_uid=="wt-doc:a0-0").unwrap().excerpt.as_deref(),Some("An updated original lead."));
 fs::remove_dir_all(dir).unwrap();
}

#[test]fn budget_status_cache_never_rolls_back_when_an_old_package_is_imported(){
 let dir=temp();let path=dir.join("db.sqlite");db::initialize_database(&path).unwrap();
 let conn=db::open_database(&path).unwrap();let value=json!({"version":1,"monitor_key":"world_trends","checked_at":"2026-11-30T09:00:00Z","rows":[{"key":"groq","day_remaining":88000}]});
 db::cache_world_status(&conn,&value).unwrap();let mut older=value.clone();older["checked_at"]=json!("2026-11-29T09:00:00Z");older["rows"][0]["day_remaining"]=json!(0);db::cache_world_status(&conn,&older).unwrap();drop(conn);
 let cached:Value=serde_json::from_str(&db::get_app_setting(&path,"world_trends.runtime_status.v1").unwrap().unwrap()).unwrap();assert_eq!(cached["rows"][0]["day_remaining"],88000);fs::remove_dir_all(dir).unwrap();
}

#[test]fn selected_policy_cleans_raw_cards_but_keeps_operator_work(){
 let dir=temp();let path=dir.join("db.sqlite");db::initialize_database(&path).unwrap();
 let mut first=package(&path,1,0,11);
 for name in ["saved","noise"] {
  let mut p=first["publications"][0].clone();p["document_id"]=json!(format!("wt-doc:{name}"));p["monitor_item_id"]=json!(format!("wt-item:{name}"));
  p["publication"]["url"]=json!(format!("https://s0.example.org/{name}"));p["publication"]["normalized_url"]=p["publication"]["url"].clone();
  first["publications"].as_array_mut().unwrap().push(p);
 }
 let zip=zip_bundle(&dir,&first);importer::import_bundle(&path,&zip).unwrap();
 db::set_app_setting(&path,"report.workspace.world_trends.v1",r#"{"items":[{"documentUid":"wt-doc:saved","editorialText":"Operator's edited work"}]}"#).unwrap();
 let mut next=package(&path,2,0,11);next["run_metrics"]["publication_policy"]=json!("published_trend_members");
 let zip=zip_bundle(&dir,&next);importer::import_bundle(&path,&zip).unwrap();
 let conn=db::open_database(&path).unwrap();
 assert_eq!(conn.query_row("SELECT COUNT(*) FROM documents WHERE document_uid='wt-doc:noise'",[],|r|r.get::<_,i64>(0)).unwrap(),0);
 assert_eq!(conn.query_row("SELECT COUNT(*) FROM documents WHERE document_uid='wt-doc:saved'",[],|r|r.get::<_,i64>(0)).unwrap(),1);
 assert!(db::get_app_setting(&path,"report.workspace.world_trends.v1").unwrap().unwrap().contains("Operator's edited work"));
 assert_eq!(db::world_trends_overview(&path,1).unwrap().sources.iter().map(|s|s.all_time).sum::<i64>(),3);
 drop(conn);fs::remove_dir_all(dir).unwrap();
}

#[test]fn selected_archive_keeps_old_articles_texts_and_history_without_operator_pins(){
 let dir=temp();let path=dir.join("db.sqlite");db::initialize_database(&path).unwrap();
 let old=package(&path,1,20,11);let zip=zip_bundle(&dir,&old);importer::import_bundle(&path,&zip).unwrap();
 db::set_app_setting(&path,"report.workspace.world_trends.v1",r#"{"items":[{"documentUid":"wt-doc:a20-0"}]}"#).unwrap();
 let conn=db::open_database(&path).unwrap();conn.execute("UPDATE documents SET full_text='Original preserved text',full_text_quality='FULL_TEXT' WHERE document_uid='wt-doc:a20-0'",[]).unwrap();
 conn.execute("UPDATE documents SET full_text='Unpinned full original',full_text_quality='FULL_TEXT' WHERE document_uid='wt-doc:a20-2'",[]).unwrap();
 conn.execute("INSERT INTO world_trend_history(trend_id,snapshot_at,title,summary,source_count,score,document_ids_json) SELECT trend_id,r.started_at,title,summary,source_count,score,document_ids_json FROM world_trend_snapshots t JOIN runs r ON r.id=t.run_id",[]).unwrap();
 conn.execute("INSERT INTO monitors(monitor_key,display_name) VALUES('other','Other')",[]).unwrap();
 conn.execute("INSERT INTO monitor_items(monitor_item_uid,monitor_id,document_id,raw_json) SELECT 'other-copy',(SELECT id FROM monitors WHERE monitor_key='other'),id,'{}' FROM documents WHERE document_uid='wt-doc:a20-1'",[]).unwrap();drop(conn);
 let mut next=package(&path,2,0,11);next["run_metrics"]["publication_policy"]=json!("published_trend_members");next["run_metrics"]["selected_retention_days"]=json!(14);let zip=zip_bundle(&dir,&next);importer::import_bundle(&path,&zip).unwrap();
 let conn=db::open_database(&path).unwrap();
 assert_eq!(conn.query_row("SELECT COUNT(*) FROM documents WHERE document_uid='wt-doc:a20-2'",[],|r|r.get::<_,i64>(0)).unwrap(),1);
 assert_eq!(db::editorial_source(&path,"world_trends","wt-doc:a20-2").unwrap().unwrap().full_text.unwrap(),"Unpinned full original");
 assert_eq!(conn.query_row("SELECT COUNT(*) FROM world_trend_snapshots WHERE trend_id='event-20'",[],|r|r.get::<_,i64>(0)).unwrap(),1);
 assert_eq!(conn.query_row("SELECT COUNT(*) FROM world_trend_history WHERE trend_id='event-20'",[],|r|r.get::<_,i64>(0)).unwrap(),1);
 assert_eq!(conn.query_row("SELECT COUNT(*) FROM documents WHERE document_uid='wt-doc:a20-1'",[],|r|r.get::<_,i64>(0)).unwrap(),1);
 assert_eq!(db::editorial_source(&path,"world_trends","wt-doc:a20-0").unwrap().unwrap().full_text.unwrap(),"Original preserved text");
 assert_eq!(db::world_trends_overview(&path,1).unwrap().sources.iter().map(|s|s.all_time).sum::<i64>(),6);
 assert_eq!(db::list_publications(&path,"world_trends","",None,"","","",&[],"newest",30,0).unwrap().total,6);
 assert_eq!(conn.query_row("SELECT COUNT(*) FROM monitor_items mi JOIN monitors m ON m.id=mi.monitor_id WHERE m.monitor_key='other'",[],|r|r.get::<_,i64>(0)).unwrap(),1);
 drop(conn);fs::remove_dir_all(dir).unwrap();
}

#[test]fn one_recovery_package_restores_displaced_trends(){
 let dir=temp();let path=dir.join("db.sqlite");db::initialize_database(&path).unwrap();
 let old=package(&path,1,2,11);let mut next=package(&path,2,0,11);
 next["publications"].as_array_mut().unwrap().extend(old["publications"].as_array().unwrap().clone());
 next["run_metrics"]["publication_policy"]=json!("published_trend_members");
 next["run_metrics"]["published_trend_history"]=json!([{"at":old["manifest"]["run"]["started_at"],"trend":old["trends"][0]}]);
 let zip=zip_bundle(&dir,&next);importer::import_bundle(&path,&zip).unwrap();
 assert_eq!(db::world_trends_overview(&path,1).unwrap().trends.len(),1);
 assert_eq!(db::world_trends_overview(&path,3).unwrap().trends.len(),2);
 assert_eq!(db::world_trends_overview(&path,3).unwrap().sources.iter().map(|s|s.week).sum::<i64>(),6);
 fs::remove_dir_all(dir).unwrap();
}

#[test]fn delta_rehydrates_only_exact_cached_records_and_keeps_import_idempotent(){
 let dir=temp();let path=dir.join("db.sqlite");db::initialize_database(&path).unwrap();
 let mut first=package(&path,1,0,11);let hash="a".repeat(64);let mut cache=serde_json::Map::new();
 for p in first["publications"].as_array_mut().unwrap(){p["provenance"]=json!({"delivery_sha256":hash});cache.insert(p["document_id"].as_str().unwrap().into(),json!(hash));}
 let zip=zip_bundle(&dir,&first);importer::import_bundle(&path,&zip).unwrap();
 let conn=db::open_database(&path).unwrap();let original:String=conn.query_row("SELECT bundle_sha256 FROM runs WHERE run_number=1",[],|r|r.get(0)).unwrap();drop(conn);
 let mut delta=first.clone();delta["publications"]=json!([]);delta["run_metrics"]["cached_publications"]=json!(cache);delta["run_metrics"]["full_checkpoint_sha256"]=json!(original);
 let zip=zip_bundle(&dir,&delta);assert_eq!(importer::import_bundle(&path,&zip).unwrap().status,"already_imported");
 delta["manifest"]["run"]["run_number"]=json!(2);delta["manifest"]["run"]["github_run_id"]=json!("2");delta["run_metrics"]["full_checkpoint_sha256"]=json!("b".repeat(64));
 delta["manifest"]["files"]["full_texts"]=json!("full_texts.jsonl");
 delta["full_texts"]=json!([{"schema_version":"0.3","monitor_key":"world_trends","document_id":"wt-doc:a0-0","text":"Complete original body for subsequent editorial work.","quality":"FULL_TEXT","text_sha256":"body-hash","text_length":51}]);
 let zip=zip_bundle(&dir,&delta);importer::import_bundle(&path,&zip).unwrap();
 assert_eq!(db::editorial_source(&path,"world_trends","wt-doc:a0-0").unwrap().unwrap().full_text.unwrap(),"Complete original body for subsequent editorial work.");
 delta["run_metrics"]["cached_publications"]["wt-doc:a0-0"]=json!("wrong-cache-version");let zip=zip_bundle(&dir,&delta);assert!(importer::import_bundle(&path,&zip).unwrap_err().contains("WORLD_DELTA_CACHE_MISS"));
 assert_eq!(db::world_trends_overview(&path,1).unwrap().trends.len(),1);fs::remove_dir_all(dir).unwrap();
}
#[test]fn overlapping_runs_are_unique_and_catalog_is_dynamic(){
 let dir=temp();let path=dir.join("db.sqlite");db::initialize_database(&path).unwrap();
 let first=package(&path,1,0,11);let zip=zip_bundle(&dir,&first);importer::import_bundle(&path,&zip).unwrap();
 let view=db::world_trends_overview(&path,1).unwrap();assert_eq!(view.sources.len(),11);assert_eq!(view.trends.len(),1);assert_eq!(view.sources.iter().map(|s|s.day).sum::<i64>(),3);assert_eq!(view.sources.iter().find(|s|s.name=="Editor 3").unwrap().day,0);
 let second=package(&path,2,0,15);let zip=zip_bundle(&dir,&second);importer::import_bundle(&path,&zip).unwrap();
 assert_eq!(importer::import_bundle(&path,&zip).unwrap().status,"already_imported");
 let view=db::world_trends_overview(&path,1).unwrap();assert_eq!(view.sources.len(),15);assert_eq!(view.trends.len(),1);assert_eq!(view.sources.iter().map(|s|s.all_time).sum::<i64>(),3);
 assert_eq!(db::list_publications(&path,"world_trends","",None,"","","",&[],"newest",30,0).unwrap().total,3);
 assert_eq!(db::list_publications(&path,"social_economic","",None,"","","",&[],"newest",30,0).unwrap().total,0);
 assert!(view.trends[0].publications[0].preview_image_url.is_some());
 fs::remove_dir_all(dir).unwrap();
}
#[test]fn periods_keep_historical_trends_and_real_publication_dates(){
 let dir=temp();let path=dir.join("db.sqlite");db::initialize_database(&path).unwrap();
 for (run,days) in [(1,2),(2,0)]{let zip=zip_bundle(&dir,&package(&path,run,days,11));importer::import_bundle(&path,&zip).unwrap();}
 assert_eq!(db::world_trends_overview(&path,1).unwrap().trends.len(),1);
 let view=db::world_trends_overview(&path,3).unwrap();assert_eq!(view.trends.len(),2);assert_eq!(view.sources.iter().map(|s|s.day).sum::<i64>(),3);assert_eq!(view.sources.iter().map(|s|s.week).sum::<i64>(),6);
 assert!(db::world_trends_overview(&path,30).is_err());fs::remove_dir_all(dir).unwrap();
}
#[test]fn fabricated_members_and_under_threshold_reports_are_rejected_atomically(){
 let dir=temp();let path=dir.join("db.sqlite");db::initialize_database(&path).unwrap();
 let mut v=package(&path,1,0,11);v["trends"][0]["source_count"]=json!(2);let zip=zip_bundle(&dir,&v);assert!(importer::import_bundle(&path,&zip).is_err());
 v["trends"][0]["source_count"]=json!(3);v["trends"][0]["articles"][0]["url"]=json!("https://evil.example.org/fabricated");let zip=zip_bundle(&dir,&v);assert!(importer::import_bundle(&path,&zip).is_err());
 assert_eq!(db::list_runs(&path,"world_trends").unwrap().len(),0);fs::remove_dir_all(dir).unwrap();
}
#[test]fn removed_sources_disappear_from_current_catalog_and_zero_sources_remain(){
 let dir=temp();let path=dir.join("db.sqlite");db::initialize_database(&path).unwrap();
 let zip=zip_bundle(&dir,&package(&path,1,0,15));importer::import_bundle(&path,&zip).unwrap();
 let mut v=package(&path,2,0,11);v["source_metrics"][0]["source"]=json!("Renamed Editor");v["publications"][0]["source"]["name"]=json!("Renamed Editor");
 let zip=zip_bundle(&dir,&v);importer::import_bundle(&path,&zip).unwrap();let view=db::world_trends_overview(&path,1).unwrap();assert_eq!(view.sources.len(),11);assert_eq!(view.sources.iter().find(|s|s.name=="Renamed Editor").unwrap().all_time,1);fs::remove_dir_all(dir).unwrap();
}
#[test]fn imports_the_actual_collector_production_contract(){
 let dir=temp();let path=dir.join("db.sqlite");db::initialize_database(&path).unwrap();
 let zip=dir.join("actual.zip");fs::write(&zip,include_bytes!("../../fixtures/world-trends-production-20261129.zip")).unwrap();
 let result=importer::import_bundle(&path,&zip).unwrap();assert_eq!(result.publications,504);assert_eq!(result.sources_in_coverage,11);
 assert_eq!(db::list_publications(&path,"world_trends","",None,"","","",&[],"newest",600,0).unwrap().total,504);
 let conn=db::open_database(&path).unwrap();assert_eq!(conn.query_row("SELECT COUNT(*) FROM world_trend_snapshots",[],|r|r.get::<_,i64>(0)).unwrap(),9);
 assert_eq!(conn.query_row("SELECT COUNT(*) FROM documents WHERE preview_image_url IS NOT NULL",[],|r|r.get::<_,i64>(0)).unwrap(),119);
 assert_eq!(conn.query_row("SELECT COUNT(*) FROM documents WHERE published_at IS NULL",[],|r|r.get::<_,i64>(0)).unwrap(),6);
 let gallery=db::dashboard_overview(&path,"world_trends",None).unwrap().visuals;
 assert!(gallery.len() <= 72);
 let first:std::collections::HashSet<_>=gallery.iter().take(5).map(|p|p.source.as_str()).collect();assert!(first.len()>=3,"first gallery candidates should span newsrooms: {first:?}");
 assert_eq!(importer::import_bundle(&path,&zip).unwrap().status,"already_imported");drop(conn);fs::remove_dir_all(dir).unwrap();
}
#[test]fn unknown_dates_and_review_flags_have_consistent_archive_counters(){
 let dir=temp();let path=dir.join("db.sqlite");db::initialize_database(&path).unwrap();
 let mut v=package(&path,1,0,11);let mut unknown=v["publications"][0].clone();unknown["document_id"]=json!("wt-doc:unknown");unknown["monitor_item_id"]=json!("wt-item:unknown");unknown["publication"]["url"]=json!("https://s0.example.org/unknown");unknown["publication"]["normalized_url"]=json!("https://s0.example.org/unknown");unknown["publication"]["published_at"]=Value::Null;v["publications"].as_array_mut().unwrap().push(unknown);v["run_metrics"]["final_publications"]=json!(4);
 let zip=zip_bundle(&dir,&v);importer::import_bundle(&path,&zip).unwrap();
 let conn=db::open_database(&path).unwrap();conn.execute("INSERT INTO moderation_flags VALUES('world_trends','wt-doc:a0-0','editor','Editor',datetime('now'))",[]).unwrap();
 let view=db::world_trends_overview(&path,1).unwrap();assert_eq!(view.sources.iter().map(|s|s.all_time).sum::<i64>(),3);assert_eq!(view.sources.iter().map(|s|s.day).sum::<i64>(),3);
 assert_eq!(db::list_publications(&path,"world_trends","",None,"","","",&[],"newest",30,0).unwrap().total,4);assert_eq!(db::list_publications(&path,"world_trends","",Some(1),"","","",&[],"newest",30,0).unwrap().total,4);drop(conn);fs::remove_dir_all(dir).unwrap();
}

#[test]fn selected_unknown_date_matches_source_counter_and_can_be_corrected_later(){
 let dir=temp();let path=dir.join("db.sqlite");db::initialize_database(&path).unwrap();
 let mut first=package(&path,1,0,11);first["publications"][0]["publication"]["published_at"]=Value::Null;
 let zip=zip_bundle(&dir,&first);importer::import_bundle(&path,&zip).unwrap();
 let view=db::world_trends_overview(&path,1).unwrap();let source=view.sources.iter().find(|s|s.name=="Editor 0").unwrap();
 assert_eq!(source.day,1);assert_eq!(source.all_time,1);
 assert_eq!(db::list_publications(&path,"world_trends","",Some(1),"","","Editor 0",&[],"newest",30,0).unwrap().total,source.day);
 let conn=db::open_database(&path).unwrap();assert!(conn.query_row("SELECT published_at IS NULL FROM documents WHERE document_uid='wt-doc:a0-0'",[],|r|r.get::<_,bool>(0)).unwrap());
 let old:String=conn.query_row("SELECT datetime('now','-20 days')",[],|r|r.get(0)).unwrap();drop(conn);
 let mut next=first.clone();next["manifest"]["run"]["run_number"]=json!(2);next["manifest"]["run"]["github_run_id"]=json!("2");next["publications"][0]["publication"]["published_at"]=json!(old);
 let zip=zip_bundle(&dir,&next);importer::import_bundle(&path,&zip).unwrap();
 let view=db::world_trends_overview(&path,1).unwrap();let source=view.sources.iter().find(|s|s.name=="Editor 0").unwrap();assert_eq!(source.day,0);assert_eq!(source.all_time,1);
 assert_eq!(db::list_publications(&path,"world_trends","",Some(1),"","","Editor 0",&[],"newest",30,0).unwrap().total,0);
 fs::remove_dir_all(dir).unwrap();
}

#[test]fn upgrade_backfills_observation_dates_for_existing_selected_documents(){
 let dir=temp();let path=dir.join("db.sqlite");db::initialize_database(&path).unwrap();
 let mut v=package(&path,1,0,11);v["publications"][0]["publication"]["published_at"]=Value::Null;
 let zip=zip_bundle(&dir,&v);importer::import_bundle(&path,&zip).unwrap();
 let conn=db::open_database(&path).unwrap();conn.execute_batch("ALTER TABLE world_publication_ledger DROP COLUMN first_observed_at; ALTER TABLE world_headline_translations DROP COLUMN revision; DELETE FROM schema_migrations WHERE version>=15;").unwrap();drop(conn);
 db::initialize_database(&path).unwrap();let view=db::world_trends_overview(&path,1).unwrap();assert_eq!(view.sources.iter().find(|s|s.name=="Editor 0").unwrap().day,1);
 fs::remove_dir_all(dir).unwrap();
}

#[test]fn improved_translation_replaces_old_copy_without_downgrade_or_original_changes(){
 let dir=temp();let path=dir.join("db.sqlite");db::initialize_database(&path).unwrap();
 let mut v=package(&path,1,0,11);v["run_metrics"]["headline_translations_ru"]=json!({"Actual publication 0":"Герой нападения"});
 let zip=zip_bundle(&dir,&v);importer::import_bundle(&path,&zip).unwrap();
 v["manifest"]["run"]["run_number"]=json!(2);v["manifest"]["run"]["github_run_id"]=json!("2");
 v["run_metrics"]["headline_translations_ru"]=json!({"Actual publication 0":"Спасший людей мужчина получил награду"});v["run_metrics"]["headline_translation_revisions"]=json!({"Actual publication 0":2});
 let zip=zip_bundle(&dir,&v);importer::import_bundle(&path,&zip).unwrap();
 v["manifest"]["run"]["run_number"]=json!(3);v["manifest"]["run"]["github_run_id"]=json!("3");v["run_metrics"]["headline_translations_ru"]=json!({"Actual publication 0":"Герой нападения"});v["run_metrics"]["headline_translation_revisions"]=json!({});
 let zip=zip_bundle(&dir,&v);importer::import_bundle(&path,&zip).unwrap();
 let conn=db::open_database(&path).unwrap();assert_eq!(conn.query_row("SELECT translated FROM world_headline_translations WHERE original='Actual publication 0'",[],|r|r.get::<_,String>(0)).unwrap(),"Спасший людей мужчина получил награду");assert_eq!(conn.query_row("SELECT title FROM documents WHERE document_uid='wt-doc:a0-0'",[],|r|r.get::<_,String>(0)).unwrap(),"Actual publication 0");drop(conn);fs::remove_dir_all(dir).unwrap();
}

#[test]fn translated_republication_with_same_analysis_time_prefers_newer_packet(){
 let dir=temp();let path=dir.join("db.sqlite");db::initialize_database(&path).unwrap();
 let mut first=package(&path,5,0,11);first["trends"][0]["title"]=json!("Неудачная старая формулировка");
 let zip=zip_bundle(&dir,&first);importer::import_bundle(&path,&zip).unwrap();
 let mut next=first.clone();next["manifest"]["run"]["run_number"]=json!(6);next["manifest"]["run"]["github_run_id"]=json!("6");next["trends"][0]["title"]=json!("Исправленный русский заголовок");
 let zip=zip_bundle(&dir,&next);importer::import_bundle(&path,&zip).unwrap();
 assert_eq!(db::world_trends_overview(&path,1).unwrap().trends[0].title,"Исправленный русский заголовок");
 fs::remove_dir_all(dir).unwrap();
}

#[test]fn same_package_repairs_translation_cache_after_application_upgrade(){
 let dir=temp();let path=dir.join("db.sqlite");db::initialize_database(&path).unwrap();
 let mut v=package(&path,6,0,11);v["run_metrics"]["headline_translations_ru"]=json!({"Actual publication 0":"Исправленный перевод"});v["run_metrics"]["headline_translation_revisions"]=json!({"Actual publication 0":2});
 let zip=zip_bundle(&dir,&v);importer::import_bundle(&path,&zip).unwrap();
 let conn=db::open_database(&path).unwrap();conn.execute("UPDATE world_headline_translations SET translated='Прежний неудачный перевод',revision=1",[]).unwrap();drop(conn);
 assert_eq!(importer::import_bundle(&path,&zip).unwrap().status,"replaced");
 assert_eq!(db::world_trends_overview(&path,1).unwrap().trends[0].publications.iter().find(|p|p.document_uid=="wt-doc:a0-0").unwrap().title,"Исправленный перевод");
 assert_eq!(importer::import_bundle(&path,&zip).unwrap().status,"already_imported");
 fs::remove_dir_all(dir).unwrap();
}

#[test]fn translated_titles_enrich_existing_archive_without_overwriting_originals(){
 let dir=temp();let path=dir.join("db.sqlite");db::initialize_database(&path).unwrap();
 let first=package(&path,1,0,11);let zip=zip_bundle(&dir,&first);importer::import_bundle(&path,&zip).unwrap();
 let mut second=package(&path,2,0,11);
 second["run_metrics"]["headline_translations_ru"]=json!({"Actual publication 0":"Русский заголовок"});
 let zip=zip_bundle(&dir,&second);importer::import_bundle(&path,&zip).unwrap();
 let view=db::world_trends_overview(&path,1).unwrap();
 assert!(view.trends[0].publications.iter().any(|p|p.title=="Русский заголовок"));
 let archive=db::list_publications(&path,"world_trends","Русский",None,"","","",&[],"newest",30,0).unwrap();
 assert_eq!(archive.total,1);assert_eq!(archive.items[0].title,"Русский заголовок");
 let conn=db::open_database(&path).unwrap();assert_eq!(conn.query_row("SELECT title FROM documents WHERE document_uid='wt-doc:a0-0'",[],|r|r.get::<_,String>(0)).unwrap(),"Actual publication 0");
 drop(conn);fs::remove_dir_all(dir).unwrap();
}

#[test]fn world_quality_revision_retracts_only_invalid_snapshot_and_reconciles_aliases(){
 let dir=temp();let path=dir.join("db.sqlite");db::initialize_database(&path).unwrap();
 let mut first=package(&path,1,0,11);
 let mut duplicate=first["publications"][0].clone();
 duplicate["document_id"]=json!("wt-doc:duplicate");
 duplicate["monitor_item_id"]=json!("wt-item:duplicate");
 duplicate["publication"]["url"]=json!("https://s0.example.org/duplicate");
 duplicate["publication"]["normalized_url"]=json!("https://s0.example.org/duplicate");
 first["publications"].as_array_mut().unwrap().push(duplicate);
 first["run_metrics"]["final_publications"]=json!(4);
 let zip=zip_bundle(&dir,&first);importer::import_bundle(&path,&zip).unwrap();
 let mut second=package(&path,2,0,11);
 second["trends"][0]["id"]=json!("wt:corrected");
 second["run_metrics"]["quality_revision"]=json!(2);
 second["run_metrics"]["invalidated_trend_snapshots"]=json!([{"run_number":1,"trend_id":"wt:invalid"}]);
 let conn=db::open_database(&path).unwrap();
 conn.execute("UPDATE world_trend_snapshots SET trend_id='wt:invalid'",[]).unwrap();
 conn.execute("INSERT INTO world_trend_history(trend_id,snapshot_at,title,summary,source_count,score,document_ids_json) SELECT t.trend_id,r.started_at,t.title,t.summary,t.source_count,t.score,t.document_ids_json FROM world_trend_snapshots t JOIN runs r ON r.id=t.run_id",[]).unwrap();
 drop(conn);
 second["publications"][0]["provenance"]=json!({"url_aliases":["https://s0.example.org/duplicate"],"superseded_document_ids":["wt-doc:duplicate"]});
 let zip=zip_bundle(&dir,&second);importer::import_bundle(&path,&zip).unwrap();
 let view=db::world_trends_overview(&path,1).unwrap();
 assert_eq!(view.trends.len(),1);assert_eq!(view.trends[0].id,"wt:corrected");
 let conn=db::open_database(&path).unwrap();
 conn.execute("INSERT INTO world_trend_history(trend_id,snapshot_at,title,summary,source_count,score,document_ids_json) SELECT 'wt:invalid',(SELECT started_at FROM runs WHERE run_number=1),title,summary,source_count,score,document_ids_json FROM world_trend_snapshots LIMIT 1",[]).unwrap();drop(conn);
 assert_eq!(importer::import_bundle(&path,&zip).unwrap().status,"replaced");
 assert_eq!(db::world_trends_overview(&path,1).unwrap().trends.len(),1);
 assert_eq!(view.sources.iter().map(|s|s.all_time).sum::<i64>(),3);
 assert_eq!(db::list_publications(&path,"world_trends","",None,"","","",&[],"newest",30,0).unwrap().total,3);
 fs::remove_dir_all(dir).unwrap();
}

