use std::{fs,io::Write,path::PathBuf,sync::atomic::{AtomicU64,Ordering}};
use monitor_importer_checks::{db,importer};
use serde_json::{json,Value};
use zip::{ZipWriter,write::SimpleFileOptions};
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
 }z.finish().unwrap();p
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
 let view=db::world_trends_overview(&path,1).unwrap();assert_eq!(view.sources.iter().map(|s|s.all_time).sum::<i64>(),4);assert_eq!(view.sources.iter().map(|s|s.day).sum::<i64>(),3);
 assert_eq!(db::list_publications(&path,"world_trends","",None,"","","",&[],"newest",30,0).unwrap().total,4);assert_eq!(db::list_publications(&path,"world_trends","",Some(1),"","","",&[],"newest",30,0).unwrap().total,3);drop(conn);fs::remove_dir_all(dir).unwrap();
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
 drop(conn);
 second["publications"][0]["provenance"]=json!({"url_aliases":["https://s0.example.org/duplicate"],"superseded_document_ids":["wt-doc:duplicate"]});
 let zip=zip_bundle(&dir,&second);importer::import_bundle(&path,&zip).unwrap();
 let view=db::world_trends_overview(&path,1).unwrap();
 assert_eq!(view.trends.len(),1);assert_eq!(view.trends[0].id,"wt:corrected");
 assert_eq!(view.sources.iter().map(|s|s.all_time).sum::<i64>(),3);
 assert_eq!(db::list_publications(&path,"world_trends","",None,"","","",&[],"newest",30,0).unwrap().total,3);
 fs::remove_dir_all(dir).unwrap();
}
