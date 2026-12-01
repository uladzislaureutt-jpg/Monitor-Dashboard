use std::{fs, path::{Path, PathBuf}, sync::atomic::{AtomicU64, Ordering}};
use monitor_importer_checks::{db, operator_seed};

static NEXT: AtomicU64 = AtomicU64::new(0);
fn temp() -> PathBuf {
    let dir = std::env::temp_dir().join(format!("operator-seed-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::SeqCst)));
    fs::create_dir_all(&dir).unwrap(); dir
}
fn seed() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../src-tauri/seed/world-trends-23.zip")
}

#[test]
fn fresh_operator_gets_the_actual_verified_archive_and_repeated_startup_is_cheap() {
    let dir=temp(); let path=dir.join("monitor.sqlite3");
    db::initialize_database(&path).unwrap();
    db::set_app_setting(&path,"operator.preference","keep this preference").unwrap();
    assert!(operator_seed::import_if_needed(&path,&seed()).unwrap());
    let conn=db::open_database(&path).unwrap();
    for (sql,expected) in [
        ("SELECT COUNT(*) FROM documents",190),
        ("SELECT COUNT(*) FROM documents WHERE full_text IS NOT NULL AND length(full_text)>0",98),
        ("SELECT COUNT(*) FROM world_trend_snapshots",9),
        ("SELECT COUNT(*) FROM world_lead_translations",190),
        ("SELECT COUNT(*) FROM world_headline_translations",188),
        ("SELECT COUNT(*) FROM runs",1),
    ] { assert_eq!(conn.query_row(sql,[],|r|r.get::<_,i64>(0)).unwrap(),expected, "{sql}"); }
    let translated: String=conn.query_row("SELECT translated FROM world_headline_translations WHERE original=(SELECT title FROM documents WHERE document_uid='wt-doc:398b350f6ac1564f63649d16')",[],|r|r.get(0)).unwrap();
    assert!(translated.contains("два китайских"));
    let bad: i64=conn.query_row("SELECT COUNT(*) FROM world_trend_history WHERE trend_id='wt:8d7c2fb88a7c93d7faf2' AND title LIKE '%Дроны Украины%'",[],|r|r.get(0)).unwrap(); assert_eq!(bad,0);
    drop(conn);
    assert_eq!(db::get_app_setting(&path,"operator.preference").unwrap().as_deref(),Some("keep this preference"));
    assert!(!operator_seed::import_if_needed(&path,&dir.join("missing.zip")).unwrap());
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn newer_completed_world_data_is_never_replaced_by_the_bundled_snapshot() {
    let dir=temp(); let path=dir.join("monitor.sqlite3");
    db::initialize_database(&path).unwrap();
    operator_seed::import_if_needed(&path,&seed()).unwrap();
    db::delete_app_setting(&path,"world_trends.operator_seed.sha256").unwrap();
    let conn=db::open_database(&path).unwrap();
    conn.execute("UPDATE runs SET run_number=24",[]).unwrap();
    conn.execute("UPDATE documents SET title='More recent title' WHERE document_uid='wt-doc:398b350f6ac1564f63649d16'",[]).unwrap();drop(conn);
    assert!(!operator_seed::import_if_needed(&path,&dir.join("missing.zip")).unwrap());
    let conn=db::open_database(&path).unwrap();
    let title: String=conn.query_row("SELECT title FROM documents WHERE document_uid='wt-doc:398b350f6ac1564f63649d16'",[],|r|r.get(0)).unwrap();assert_eq!(title,"More recent title");drop(conn);
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn corrupt_embedded_data_cannot_partially_populate_a_fresh_profile() {
    let dir=temp(); let path=dir.join("monitor.sqlite3");
    db::initialize_database(&path).unwrap();let invalid=dir.join("invalid.zip");fs::write(&invalid,b"invalid package").unwrap();
    assert!(operator_seed::import_if_needed(&path,&invalid).unwrap_err().contains("целостность"));
    let conn=db::open_database(&path).unwrap();assert_eq!(conn.query_row("SELECT COUNT(*) FROM documents",[],|r|r.get::<_,i64>(0)).unwrap(),0);drop(conn);
    fs::remove_dir_all(dir).unwrap();
}
