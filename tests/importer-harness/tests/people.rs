use monitor_importer_checks::db;
use rusqlite::params;

#[test]
fn people_keep_monitor_period_moderation_type_and_distinct_item_semantics() {
    let nonce = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
    let dir = std::env::temp_dir().join(format!("dashboard-people-{}-{nonce}",std::process::id()));
    let path = dir.join("db.sqlite");
    db::initialize_database(&path).unwrap();
    let conn = db::open_database(&path).unwrap();
    conn.execute_batch("INSERT INTO monitors(monitor_key,display_name) VALUES
      ('social_economic','Social economic'),('lukashenko','L-Monitor');
      INSERT INTO sources(id,source_uid,canonical_name) VALUES(1,'fixture-source','Fixture source');").unwrap();
    conn.execute_batch("INSERT INTO entities(id,normalized_name,display_name,entity_type) VALUES
      (1,'alice','Alice','person'),(2,'bob','Bob','person'),(3,'alice','Alice','organization');").unwrap();
    let monitor: i64 = conn.query_row("SELECT id FROM monitors WHERE monitor_key='social_economic'",[],|r|r.get(0)).unwrap();
    let other: i64 = conn.query_row("SELECT id FROM monitors WHERE monitor_key='lukashenko'",[],|r|r.get(0)).unwrap();
    for i in 1..=7 {
        conn.execute("INSERT INTO documents(id,document_uid,url,normalized_url,title,published_at,source_id) VALUES(?1,?2,?3,?3,'Test',datetime('now',?4),1)",
            params![i,format!("doc-{i}"),format!("https://example.org/{i}"),if i==5 {"-90 days"} else if i==6 {"+5 days"} else {"-1 day"}]).unwrap();
        conn.execute("INSERT INTO monitor_items(id,monitor_item_uid,monitor_id,document_id,raw_json) VALUES(?1,?2,?3,?1,'{}')",
            params![i,format!("item-{i}"),if i==7 {other} else {monitor}]).unwrap();
        conn.execute("INSERT INTO document_entities(document_id,entity_id,mentions) VALUES(?1,1,20)",[i]).unwrap();
        conn.execute("INSERT INTO document_entities(document_id,entity_id,mentions) VALUES(?1,3,1)",[i]).unwrap();
    }
    conn.execute_batch("INSERT INTO document_entities(document_id,entity_id) VALUES(1,2);
      INSERT INTO moderation_flags VALUES('social_economic','doc-3','user','User',datetime('now'));
      INSERT INTO moderation_exclusions VALUES('social_economic','doc-4','User',datetime('now'));").unwrap();
    // Duplicate event joins must not count the same publication twice.
    for i in 1..=2 {
        conn.execute("INSERT INTO events(id,monitor_id,event_uid) VALUES(?1,?2,?3)",params![i,monitor,format!("event-{i}")]).unwrap();
        conn.execute("INSERT INTO event_items(event_id,monitor_item_id) VALUES(?1,1)",[i]).unwrap();
    }
    drop(conn);
    let recent=db::dashboard_overview(&path,"social_economic",Some(30)).unwrap();
    assert_eq!(recent.person_breakdown.len(),1);
    assert_eq!(recent.person_breakdown[0].label,"Alice");
    assert_eq!(recent.person_breakdown[0].count,2);
    let all=db::dashboard_overview(&path,"social_economic",None).unwrap();
    assert_eq!(all.person_breakdown[0].count,3);
    let other=db::dashboard_overview(&path,"lukashenko",Some(30)).unwrap();
    assert!(other.person_breakdown.is_empty()); // one mention is below the two-publication threshold
    assert_eq!(db::database_stats(&path,"social_economic").unwrap().schema_version,17);
    let _=std::fs::remove_dir_all(dir);
}
