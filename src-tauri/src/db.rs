use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::Path;

use rusqlite::{params, params_from_iter, types::Value, Connection, OptionalExtension, Row};

use crate::models::{
    ArchiveFacets, ArchivePage, CollectorCountryCount, CountPoint, DashboardOverview, DatabaseStats,
    PublicationSummary, RunPublication, RunSummary, SourceSummary, StorySummary, TopicTrendPoint, SourceDiversitySummary, CoverageHealthSummary,
    ModerationFlagInput, ModerationExclusionInput, EditorialSource, EditorialEntity,
};

const MIGRATION_0001: &str = include_str!("../migrations/0001_init.sql");
const MIGRATION_0002: &str = include_str!("../migrations/0002_sync.sql");
const MIGRATION_0003: &str = include_str!("../migrations/0003_preview_images.sql");
const MIGRATION_0004: &str = include_str!("../migrations/0004_moderation.sql");
const MIGRATION_0005: &str = include_str!("../migrations/0005_editorial_sources.sql");
const MIGRATION_0006: &str = include_str!("../migrations/0006_persistent_settings.sql");
const MIGRATION_0007: &str = include_str!("../migrations/0007_publication_identity.sql");
const MIGRATION_0008: &str = include_str!("../migrations/0008_l_monitor_run_identity.sql");

const MIGRATION_0009: &str = include_str!("../migrations/0009_l_monitor_two_assistants.sql");
const MIGRATION_0012: &str = include_str!("../migrations/0012_world_trends.sql");

pub fn open_database(path: &Path) -> Result<Connection, String> {
    let conn = Connection::open(path).map_err(|e| format!("Не удалось открыть SQLite: {e}"))?;
    conn.execute_batch(
        "PRAGMA foreign_keys = ON;\nPRAGMA journal_mode = WAL;\nPRAGMA synchronous = NORMAL;\nPRAGMA busy_timeout = 5000;",
    )
    .map_err(|e| format!("Не удалось настроить SQLite: {e}"))?;
    Ok(conn)
}

pub fn initialize_database(path: &Path) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Не удалось создать каталог данных: {e}"))?;
    }
    let conn = open_database(path)?;
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);",
    )
    .map_err(|e| format!("Не удалось создать таблицу миграций: {e}"))?;

    let current: i64 = conn
        .query_row(
            "SELECT COALESCE(MAX(version), 0) FROM schema_migrations",
            [],
            |row| row.get(0),
        )
        .map_err(|e| format!("Не удалось прочитать версию БД: {e}"))?;

    if current < 1 {
        let tx = conn
            .unchecked_transaction()
            .map_err(|e| format!("Не удалось начать миграцию: {e}"))?;
        tx.execute_batch(MIGRATION_0001)
            .map_err(|e| format!("Миграция 0001 завершилась ошибкой: {e}"))?;
        tx.execute("INSERT INTO schema_migrations(version) VALUES (1)", [])
            .map_err(|e| format!("Не удалось записать версию миграции: {e}"))?;
        tx.commit()
            .map_err(|e| format!("Не удалось завершить миграцию: {e}"))?;
    }

    if current < 2 {
        let tx = conn
            .unchecked_transaction()
            .map_err(|e| format!("Не удалось начать миграцию 0002: {e}"))?;
        tx.execute_batch(MIGRATION_0002)
            .map_err(|e| format!("Миграция 0002 завершилась ошибкой: {e}"))?;
        tx.execute("INSERT OR IGNORE INTO schema_migrations(version) VALUES (2)", [])
            .map_err(|e| format!("Не удалось записать версию миграции 0002: {e}"))?;
        tx.commit()
            .map_err(|e| format!("Не удалось завершить миграцию 0002: {e}"))?;
    }

    if current < 3 {
        let tx = conn.unchecked_transaction().map_err(|e| format!("Не удалось начать миграцию 0003: {e}"))?;
        tx.execute_batch(MIGRATION_0003).map_err(|e| format!("Миграция 0003 завершилась ошибкой: {e}"))?;
        tx.execute("INSERT OR IGNORE INTO schema_migrations(version) VALUES (3)", []).map_err(|e| format!("Не удалось записать версию миграции 0003: {e}"))?;
        tx.commit().map_err(|e| format!("Не удалось завершить миграцию 0003: {e}"))?;
    }
    if current < 4 {
        let tx = conn.unchecked_transaction().map_err(|e| format!("Не удалось начать миграцию 0004: {e}"))?;
        tx.execute_batch(MIGRATION_0004).map_err(|e| format!("Миграция 0004 завершилась ошибкой: {e}"))?;
        tx.execute("INSERT OR IGNORE INTO schema_migrations(version) VALUES (4)", []).map_err(|e| format!("Не удалось записать версию миграции 0004: {e}"))?;
        tx.commit().map_err(|e| format!("Не удалось завершить миграцию 0004: {e}"))?;
    }
    if current < 5 {
        let tx = conn.unchecked_transaction().map_err(|e| format!("Не удалось начать миграцию 0005: {e}"))?;
        tx.execute_batch(MIGRATION_0005).map_err(|e| format!("Миграция 0005 завершилась ошибкой: {e}"))?;
        tx.execute("INSERT OR IGNORE INTO schema_migrations(version) VALUES (5)", []).map_err(|e| format!("Не удалось записать версию миграции 0005: {e}"))?;
        tx.commit().map_err(|e| format!("Не удалось завершить миграцию 0005: {e}"))?;
    }
    if current < 6 {
        let tx = conn.unchecked_transaction().map_err(|e| format!("Не удалось начать миграцию 0006: {e}"))?;
        tx.execute_batch(MIGRATION_0006).map_err(|e| format!("Миграция 0006 завершилась ошибкой: {e}"))?;
        tx.execute("INSERT OR IGNORE INTO schema_migrations(version) VALUES (6)", []).map_err(|e| format!("Не удалось записать версию миграции 0006: {e}"))?;
        tx.commit().map_err(|e| format!("Не удалось завершить миграцию 0006: {e}"))?;
    }
    if current < 7 {
        let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
        tx.execute_batch(MIGRATION_0007).map_err(|e| e.to_string())?;
        crate::identity::seed_aliases(&tx)?;
        tx.execute("INSERT OR IGNORE INTO schema_migrations(version) VALUES (7)", []).map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
    }
    if current < 8 {
        let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
        tx.execute_batch(MIGRATION_0008).map_err(|e| e.to_string())?;
        crate::identity::reconcile_l_monitor_identity(&tx)?;
        tx.execute("INSERT OR IGNORE INTO schema_migrations(version) VALUES (8)", []).map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
    }
    if current < 9 {
        let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
        tx.execute_batch(MIGRATION_0009).map_err(|e| e.to_string())?;
        tx.execute("INSERT OR IGNORE INTO schema_migrations(version) VALUES (9)", []).map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
    }
    if current < 10 {
        let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
        crate::identity::reconcile_l_monitor_identity(&tx)?;
        tx.execute("INSERT OR IGNORE INTO schema_migrations(version) VALUES (10)", []).map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
    }
    if current < 11 {
        let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
        crate::identity::reconcile_l_monitor_identity(&tx)?;
        tx.execute("INSERT OR IGNORE INTO schema_migrations(version) VALUES (11)", []).map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
    }
    if current < 12 {
        let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
        tx.execute_batch(MIGRATION_0012).map_err(|e| e.to_string())?;
        tx.execute("INSERT OR IGNORE INTO schema_migrations(version) VALUES (12)", []).map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
    }
    if current < 13 {
        let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
        tx.execute_batch("CREATE TABLE IF NOT EXISTS world_headline_translations (original TEXT PRIMARY KEY, translated TEXT NOT NULL);").map_err(|e| e.to_string())?;
        tx.execute("INSERT OR IGNORE INTO schema_migrations(version) VALUES (13)", []).map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
    }
    if current < 14 {
        let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
        tx.execute_batch(include_str!("../migrations/0014_world_selected_archive.sql")).map_err(|e| e.to_string())?;
        tx.execute("INSERT OR IGNORE INTO schema_migrations(version) VALUES (14)", []).map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
    }
    if current < 15 {
        let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
        let observed:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM pragma_table_info('world_publication_ledger') WHERE name='first_observed_at')",[],|r|r.get(0)).map_err(|e|e.to_string())?;
        if !observed {tx.execute_batch("ALTER TABLE world_publication_ledger ADD COLUMN first_observed_at TEXT;").map_err(|e|e.to_string())?;}
        let revised:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM pragma_table_info('world_headline_translations') WHERE name='revision')",[],|r|r.get(0)).map_err(|e|e.to_string())?;
        if !revised {tx.execute_batch("ALTER TABLE world_headline_translations ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;").map_err(|e|e.to_string())?;}
        tx.execute_batch(include_str!("../migrations/0015_world_dates_and_translations.sql")).map_err(|e| e.to_string())?;
        tx.execute("INSERT OR IGNORE INTO schema_migrations(version) VALUES (15)", []).map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
    }
    if current < 16 {
        let tx=conn.unchecked_transaction().map_err(|e|e.to_string())?;
        tx.execute_batch(include_str!("../migrations/0016_world_lead_translations.sql")).map_err(|e|e.to_string())?;
        tx.execute("INSERT OR IGNORE INTO schema_migrations(version) VALUES (16)",[]).map_err(|e|e.to_string())?;
        tx.commit().map_err(|e|e.to_string())?;
    }
    if current < 17 {
        let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
        tx.execute_batch(include_str!("../migrations/0017_dashboard_indexes.sql")).map_err(|e| e.to_string())?;
        tx.execute("INSERT OR IGNORE INTO schema_migrations(version) VALUES (17)", []).map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub fn cache_world_status(conn:&Connection,value:&serde_json::Value)->Result<(),String>{
    if value.get("version").and_then(serde_json::Value::as_i64)!=Some(1)
        || value.get("monitor_key").and_then(serde_json::Value::as_str)!=Some("world_trends")
        || value.get("rows").and_then(serde_json::Value::as_array).is_none_or(|v|v.len()>20) {return Ok(());}
    let raw=serde_json::to_string(value).map_err(|e|e.to_string())?;
    if raw.len()>65536{return Ok(());}
    conn.execute("INSERT INTO app_settings(key,value) VALUES('world_trends.runtime_status.v1',?1) ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE datetime(json_extract(excluded.value,'$.checked_at'))>=COALESCE(datetime(json_extract(CASE WHEN json_valid(app_settings.value) THEN app_settings.value ELSE '{}' END,'$.checked_at')),'1970-01-01')",[raw]).map_err(|e|e.to_string())?;
    Ok(())
}

pub fn schema_version(conn: &Connection) -> Result<i64, String> {
    conn.query_row(
        "SELECT COALESCE(MAX(version), 0) FROM schema_migrations",
        [],
        |row| row.get(0),
    )
    .map_err(|e| format!("Не удалось прочитать версию БД: {e}"))
}

pub fn database_stats(path: &Path, monitor_key: &str) -> Result<DatabaseStats, String> {
    let conn = open_database(path)?;
    let count = |sql: &str, label: &str| -> Result<i64, String> {
        conn.query_row(sql, params![monitor_key], |row| row.get(0))
            .map_err(|e| format!("Не удалось посчитать {label}: {e}"))
    };

    Ok(DatabaseStats {
        database_path: path.to_string_lossy().into_owned(),
        database_size_bytes: fs::metadata(path).map(|m| m.len()).unwrap_or(0),
        schema_version: schema_version(&conn)?,
        monitors: count("SELECT COUNT(*) FROM monitors WHERE monitor_key=?1", "мониторы")?,
        runs: count("SELECT COUNT(*) FROM runs r JOIN monitors m ON m.id=r.monitor_id WHERE m.monitor_key=?1", "запуски")?,
        documents: count("SELECT COUNT(DISTINCT d.id) FROM documents d JOIN monitor_items mi ON mi.document_id=d.id JOIN monitors m ON m.id=mi.monitor_id WHERE m.monitor_key=?1", "публикации")?,
        sources: count("SELECT COUNT(DISTINCT srm.source_id) FROM source_run_metrics srm JOIN runs r ON r.id=srm.run_id JOIN monitors m ON m.id=r.monitor_id WHERE m.monitor_key=?1 AND srm.source_id IS NOT NULL", "источники")?,
        monitor_items: count("SELECT COUNT(*) FROM monitor_items mi JOIN monitors m ON m.id=mi.monitor_id WHERE m.monitor_key=?1", "элементы мониторинга")?,
    })
}

/// Cheap synchronization cursor; intentionally avoids the expensive reported_run_items
/// views and per-run aggregation used by the operator's history screen.
pub fn sync_run_numbers(path: &Path, monitor_key: &str) -> Result<Vec<(i64, bool)>, String> {
    let conn = open_database(path)?;
    let mut stmt = conn.prepare(
        "SELECT r.run_number, COALESCE(r.dry_run,0) FROM runs r
         JOIN monitors m ON m.id=r.monitor_id
         WHERE m.monitor_key=?1 AND r.run_number IS NOT NULL"
    ).map_err(|e| e.to_string())?;
    let rows = stmt.query_map(params![monitor_key], |row| {
        Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)? != 0))
    }).map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

pub fn list_runs(path: &Path, monitor_key: &str) -> Result<Vec<RunSummary>, String> {
    let conn = open_database(path)?;
    let mut stmt = conn
        .prepare(
            r#"
            SELECT
                r.id,
                m.monitor_key,
                m.display_name,
                r.run_number,
                r.external_run_id,
                r.started_at,
                r.lookback_hours,
                r.dry_run,
                r.contract_version,
                r.imported_at,
                (SELECT COUNT(*) FROM reported_run_items ri WHERE ri.run_id = r.id) AS publications,
                (SELECT COUNT(DISTINCT d.source_id)
                   FROM reported_run_items ri
                   JOIN monitor_items mi ON mi.id = ri.monitor_item_id
                   JOIN documents d ON d.id = mi.document_id
                  WHERE ri.run_id = r.id AND d.source_id IS NOT NULL) AS sources_in_result,
                (SELECT COUNT(*) FROM source_run_metrics srm WHERE srm.run_id = r.id) AS sources_in_coverage,
                json_extract(r.manifest_json,'$.run.collector'),
                json_extract(r.manifest_json,'$.run.collector_number'),
                CASE WHEN json_extract(r.manifest_json,'$.run.collector') = 'api_assistant' THEN (
                    SELECT json_group_array(json_object('country', country, 'sources', source_count))
                    FROM (
                        SELECT COALESCE(NULLIF(TRIM(json_extract(srm.metrics_json, '$.source_region')), ''),
                                        'Не определено') AS country,
                               COUNT(DISTINCT COALESCE(NULLIF(json_extract(srm.metrics_json, '$.domain'), ''),
                                                       CAST(srm.source_id AS TEXT))) AS source_count
                        FROM reported_source_run_metrics srm
                        WHERE srm.run_id = r.id AND COALESCE(srm.included, srm.results, 0) > 0
                        GROUP BY country
                        ORDER BY source_count DESC, country
                    )
                ) END,
                json_extract(r.manifest_json,'$.run.collector_run_id'),
                (SELECT COUNT(*) FROM reported_run_items ri
                   JOIN monitor_items mi ON mi.id = ri.monitor_item_id
                   JOIN documents d ON d.id = mi.document_id
                  WHERE ri.run_id = r.id AND d.full_text IS NOT NULL
                    AND UPPER(COALESCE(d.full_text_quality, '')) IN ('FULL_TEXT', 'FULL')),
                (SELECT COUNT(*) FROM suppressed_l_monitor_run_items WHERE run_id = r.id),
                CASE WHEN json_extract(r.manifest_json,'$.run.collector') = 'api_assistant'
                     THEN COALESCE(json_extract(r.manifest_json,'$.run.assistant_id'), 1) END
            FROM runs r
            JOIN monitors m ON m.id = r.monitor_id
            WHERE m.monitor_key = ?1
            ORDER BY COALESCE(datetime(r.started_at), datetime(r.imported_at)) DESC, r.id DESC
            LIMIT 120
            "#,
        )
        .map_err(|e| format!("Не удалось подготовить список запусков: {e}"))?;

    let rows = stmt
        .query_map(params![monitor_key], |row| {
            let dry: Option<i64> = row.get(7)?;
            let countries: Option<String> = row.get(15)?;
            let collector_countries: Vec<CollectorCountryCount> = countries.as_deref()
                .map(serde_json::from_str)
                .transpose()
                .map_err(|error| rusqlite::Error::FromSqlConversionFailure(
                    15, rusqlite::types::Type::Text, Box::new(error),
                ))?
                .unwrap_or_default();
            Ok(RunSummary {
                id: row.get(0)?,
                monitor_key: row.get(1)?,
                monitor_name: row.get(2)?,
                run_number: row.get(3)?,
                external_run_id: row.get(4)?,
                started_at: row.get(5)?,
                lookback_hours: row.get(6)?,
                dry_run: dry.map(|v| v != 0),
                contract_version: row.get(8)?,
                imported_at: row.get(9)?,
                publications: row.get(10)?,
                sources_in_result: row.get(11)?,
                sources_in_coverage: row.get(12)?,
                collector: row.get(13)?,
                collector_number: row.get(14)?,
                collector_assistant_id: row.get(19)?,
                collector_countries,
                collector_run_id: row.get(16)?,
                full_text_publications: row.get(17)?,
                cross_collector_duplicates: row.get(18)?,
            })
        })
        .map_err(|e| format!("Не удалось прочитать список запусков: {e}"))?;

    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("Не удалось прочитать запуск: {e}"))
}

pub fn l_monitor_run_publications(path: &Path, run_id: i64) -> Result<Vec<RunPublication>, String> {
    let conn = open_database(path)?;
    let mut stmt = conn.prepare(r#"
        SELECT mi.id, NULLIF(TRIM(s.canonical_name), ''), d.title, d.url,
               NULLIF(TRIM(s.configured_region), '')
        FROM reported_run_items ri
        JOIN runs r ON r.id = ri.run_id
        JOIN monitors m ON m.id = r.monitor_id
        JOIN monitor_items mi ON mi.id = ri.monitor_item_id AND mi.monitor_id = m.id
        JOIN documents d ON d.id = mi.document_id
        LEFT JOIN sources s ON s.id = d.source_id
        WHERE ri.run_id = ?1 AND m.monitor_key = 'lukashenko'
          AND COALESCE(r.dry_run, 0) = 0
          AND NOT EXISTS (
              SELECT 1 FROM moderation_exclusions mx
              WHERE mx.monitor_key = m.monitor_key AND mx.document_uid = d.document_uid
          )
        ORDER BY datetime(d.published_at) DESC, mi.id DESC
    "#).map_err(|e| format!("Не удалось подготовить публикации запуска: {e}"))?;
    let rows = stmt.query_map(params![run_id], |row| {
        Ok(RunPublication {
            id: row.get(0)?,
            source: row.get(1)?,
            title: row.get(2)?,
            url: row.get(3)?,
            country: row.get(4)?,
        })
    }).map_err(|e| format!("Не удалось прочитать публикации запуска: {e}"))?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("Не удалось собрать публикации запуска: {e}"))
}

pub fn existing_run(
    conn: &Connection,
    monitor_id: i64,
    external_run_key: &str,
) -> Result<Option<(i64, String)>, String> {
    conn.query_row(
        "SELECT id, bundle_sha256 FROM runs WHERE monitor_id=?1 AND external_run_key=?2",
        params![monitor_id, external_run_key],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )
    .optional()
    .map_err(|e| format!("Не удалось проверить существующий run: {e}"))
}

fn period_clause(alias: &str, parameter: &str) -> String {
    format!(
        "({alias}.published_at IS NOT NULL AND datetime({alias}.published_at) <= datetime('now', '+1 day') AND ({parameter} IS NULL OR datetime({alias}.published_at) >= datetime('now', '-' || {parameter} || ' days')))"
    )
}

fn monitor_period_clause(monitor_key: &str, alias: &str, parameter: &str) -> String {
    let dated = period_clause(alias, parameter);
    if monitor_key == "world_trends" {
        format!("(datetime(COALESCE({alias}.published_at,{alias}.first_seen_at))<=datetime('now','+5 minutes') AND ({parameter} IS NULL OR datetime(COALESCE({alias}.published_at,{alias}.first_seen_at))>=datetime('now','-'||{parameter}||' days')))")
    } else { dated }
}

fn publication_row(row: &Row<'_>) -> rusqlite::Result<PublicationSummary> {
    let official: Option<i64> = row.get(13)?;
    Ok(PublicationSummary {
        id: row.get(0)?,
        document_uid: row.get(1)?,
        title: row.get(2)?,
        url: row.get(3)?,
        published_at: row.get(4)?,
        source: row.get(5)?,
        category: row.get(6)?,
        subcategory: row.get(7)?,
        region: row.get(8)?,
        locality: row.get(9)?,
        event_object: row.get(10)?,
        event_problem: row.get(11)?,
        excerpt: row.get(12)?,
        official_response: official.map(|value| value != 0),
        score: row.get(14)?,
        preview_image_url: row.get(15)?,
        has_full_text: row.get::<_, i64>(16)? != 0,
        seen_in_runs: row.get(17)?,
    })
}

// L-Monitor geography is publisher geography; a shared story can span countries.
const PUBLICATION_REGION: &str = "CASE WHEN m.monitor_key='lukashenko' THEN COALESCE(NULLIF(TRIM(s.configured_region),''), e.event_region) ELSE e.event_region END";

fn publication_select() -> String {
    format!(r#"
        SELECT
            mi.id,
            d.document_uid,
            CASE WHEN m.monitor_key='world_trends' THEN COALESCE((SELECT translated FROM world_headline_translations WHERE original=d.title),d.title) ELSE d.title END,
            d.url,
            d.published_at,
            s.canonical_name,
            mi.category,
            mi.subcategory,
            {PUBLICATION_REGION},
            e.event_locality,
            e.event_object,
            e.event_problem,
            CASE WHEN m.monitor_key='world_trends' THEN COALESCE((SELECT translated FROM world_lead_translations lt WHERE lt.document_id=d.id AND lt.original_title=d.title AND lt.original=d.excerpt),d.excerpt) ELSE d.excerpt END,
            mi.official_response,
            mi.score,
            d.preview_image_url,
            CASE WHEN NULLIF(TRIM(d.full_text),'') IS NOT NULL THEN 1 ELSE 0 END AS has_full_text,
            (SELECT COUNT(*) FROM reported_run_items ri2 WHERE ri2.monitor_item_id = mi.id) AS seen_in_runs,
            julianday(d.published_at) AS published_day,
            CASE WHEN m.monitor_key='lukashenko' THEN substr(d.full_text,1,280) END
        FROM monitor_items mi
        JOIN monitors m ON m.id = mi.monitor_id
        JOIN documents d ON d.id = mi.document_id
        LEFT JOIN sources s ON s.id = d.source_id
        LEFT JOIN event_items ei ON ei.monitor_item_id = mi.id AND ei.relation = 'primary'
        LEFT JOIN events e ON e.id = ei.event_id
    "#)
}

fn count_points(
    conn: &Connection,
    sql: &str,
    monitor_key: &str,
    period_days: Option<i64>,
) -> Result<Vec<CountPoint>, String> {
    let mut stmt = conn.prepare(sql).map_err(|e| format!("Не удалось подготовить агрегацию: {e}"))?;
    let rows = stmt
        .query_map(params![monitor_key, period_days], |row| {
            Ok(CountPoint { label: row.get(0)?, count: row.get(1)? })
        })
        .map_err(|e| format!("Не удалось выполнить агрегацию: {e}"))?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| format!("Не удалось прочитать агрегацию: {e}"))
}


fn topic_trend_points(conn:&Connection,base:&str,monitor_key:&str,period_days:Option<i64>,trend_bucket:&str,categories:&[CountPoint])->Result<Vec<TopicTrendPoint>,String>{let mut result=Vec::new();for category in categories.iter().filter(|i|!i.label.eq_ignore_ascii_case("Без категории")).take(4){let sql=format!("SELECT {trend_bucket} AS bucket, COUNT(DISTINCT mi.id) AS count {base} AND d.published_at IS NOT NULL AND mi.category=?3 GROUP BY bucket ORDER BY bucket");let mut stmt=conn.prepare(&sql).map_err(|e|format!("Не удалось подготовить динамику темы: {e}"))?;let rows=stmt.query_map(params![monitor_key,period_days,category.label.as_str()],|row|Ok(TopicTrendPoint{bucket:row.get(0)?,category:category.label.clone(),count:row.get(1)?})).map_err(|e|format!("Не удалось рассчитать динамику темы: {e}"))?;result.extend(rows.collect::<Result<Vec<_>,_>>().map_err(|e|format!("Не удалось прочитать динамику темы: {e}"))?);}Ok(result)}
fn person_breakdown(conn:&Connection,base:&str,monitor_key:&str,period_days:Option<i64>)->Result<Vec<CountPoint>,String>{
    // Filter/moderate the monitoring items once, before expanding their entities.
    // Starting from every person repeats the full dashboard joins for each
    // mention, which is particularly costly on a large operator archive.
    let sql=format!(
        "WITH filtered_items AS MATERIALIZED (SELECT DISTINCT mi.id AS item_id, d.id AS document_id {base}) \
         SELECT ent.display_name AS label, COUNT(DISTINCT fi.item_id) AS count \
         FROM filtered_items fi CROSS JOIN document_entities de ON de.document_id=fi.document_id \
         JOIN entities ent ON ent.id=de.entity_id WHERE ent.entity_type='person' \
         GROUP BY ent.normalized_name, ent.display_name HAVING COUNT(DISTINCT fi.item_id)>=2 \
         ORDER BY count DESC, label LIMIT 8"
    );
    count_points(conn,&sql,monitor_key,period_days)
}

fn source_diversity_summary(conn:&Connection,base:&str,monitor_key:&str,period_days:Option<i64>)->Result<SourceDiversitySummary,String>{
    let sql=format!("SELECT COALESCE(NULLIF(TRIM(s.canonical_name),''),'Неизвестный источник') AS label, COUNT(DISTINCT mi.id) AS count {base} GROUP BY label ORDER BY count DESC, label");
    let mut stmt=conn.prepare(&sql).map_err(|e|format!("Не удалось подготовить расчёт разнообразия источников: {e}"))?;
    let rows=stmt.query_map(params![monitor_key,period_days],|row|Ok((row.get::<_,String>(0)?,row.get::<_,i64>(1)?)))
        .map_err(|e|format!("Не удалось рассчитать разнообразие источников: {e}"))?;
    let mut counts=Vec::new();
    for row in rows{counts.push(row.map_err(|e|format!("Не удалось прочитать доли источников: {e}"))?);}
    let total:i64=counts.iter().map(|(_,count)|*count).sum();
    if total<=0{return Ok(SourceDiversitySummary{active_sources:0,top_source:None,top_source_share:0.0,top_five_share:0.0,diversity_index:0.0,effective_sources:0.0});}
    let total_f=total as f64;
    let shares:Vec<f64>=counts.iter().map(|(_,count)|*count as f64/total_f).collect();
    let hhi: f64=shares.iter().map(|share|share*share).sum();
    let top_source_share=shares.first().copied().unwrap_or(0.0)*100.0;
    let top_five_share=shares.iter().take(5).sum::<f64>()*100.0;
    let diversity_index=(1.0-hhi).clamp(0.0,1.0)*100.0;
    let effective_sources=if hhi>0.0{1.0/hhi}else{0.0};
    Ok(SourceDiversitySummary{
        active_sources:counts.len() as i64,
        top_source:counts.first().map(|(name,_)|name.clone()),
        top_source_share,
        top_five_share,
        diversity_index,
        effective_sources,
    })
}

fn coverage_health_summary(conn:&Connection,monitor_key:&str)->Result<CoverageHealthSummary,String>{
    let latest=conn.query_row(r#"
        SELECT r.id, r.run_number FROM runs r
        JOIN monitors m ON m.id=r.monitor_id
        WHERE m.monitor_key=?1 AND r.dry_run=0
          AND json_extract(r.manifest_json,'$.run.collector') IS NULL
        ORDER BY COALESCE(datetime(r.started_at),datetime(r.imported_at)) DESC, r.id DESC LIMIT 1
    "#,params![monitor_key],|row|Ok((row.get::<_,i64>(0)?,row.get::<_,Option<i64>>(1)?))).optional()
        .map_err(|e|format!("Не удалось определить последний production-запуск: {e}"))?;
    let Some((run_id,run_number))=latest else{return Ok(CoverageHealthSummary{run_number:None,total_sources:0,stable_sources:0,recovery_sources:0,limited_sources:0,attention_sources:0});};
    let mut stmt=conn.prepare(r#"
        SELECT access_status, admission_status, blind_zone_status, endpoint_total, endpoint_ok, endpoint_failed, error
        FROM source_run_metrics WHERE run_id=?1
    "#).map_err(|e|format!("Не удалось подготовить сводку здоровья источников: {e}"))?;
    let rows=stmt.query_map(params![run_id],|row|Ok((
        row.get::<_,Option<String>>(0)?,row.get::<_,Option<String>>(1)?,row.get::<_,Option<String>>(2)?,
        row.get::<_,Option<i64>>(3)?,row.get::<_,Option<i64>>(4)?,row.get::<_,Option<i64>>(5)?,row.get::<_,Option<String>>(6)?
    ))).map_err(|e|format!("Не удалось прочитать сводку здоровья источников: {e}"))?;
    let(mut total,mut stable,mut recovery,mut limited,mut attention)=(0,0,0,0,0);
    for row in rows{
        let(access,admission,blind,total_ep,ok_ep,failed_ep,error)=row.map_err(|e|format!("Не удалось прочитать источник в health summary: {e}"))?;
        total+=1;
        let access=access.unwrap_or_default(); let admission=admission.unwrap_or_default(); let blind=blind.unwrap_or_default();
        let has_error=error.as_deref().map(str::trim).is_some_and(|v|!v.is_empty());
        let endpoints_bad=failed_ep.unwrap_or(0)>0 && ok_ep.unwrap_or(0)==0 && total_ep.unwrap_or(0)>0;
        if has_error || endpoints_bad || (!access.is_empty() && access!="healthy_active" && access!="protected_recovery") {attention+=1;}
        else if matches!(admission.as_str(),"soft_admission_limited"|"source_clipped") || blind=="source_clipped" {limited+=1;}
        else if access=="protected_recovery" {recovery+=1;}
        else {stable+=1;}
    }
    Ok(CoverageHealthSummary{run_number,total_sources:total,stable_sources:stable,recovery_sources:recovery,limited_sources:limited,attention_sources:attention})
}

struct StoryHeadline {
    day: Option<f64>,
    title: HashSet<String>,
    lead: HashSet<String>,
}

impl StoryHeadline {
    fn terms(text: &str) -> HashSet<String> {
        let common = [
            "лукаше", "белару", "белору", "презид", "сообщи", "расска", "заявил", "назвал",
            "объясн", "высказ", "сказал", "новост", "подроб", "заявле", "которы",
            "после", "почему", "сегодн", "стало", "приэто", "алекса", "страны", "главы",
            "глава", "респуб", "активн", "сайте", "сайт", "читайт",
        ];
        let normalized = text.to_lowercase().replace('ё', "е");
        normalized.split(|character: char| !character.is_alphanumeric())
            .filter(|word| word.chars().count() >= 4 || *word == "дом")
            .map(|word| {
                // Known variants often used by different outlets in reports on the same fact.
                if ["покуп", "скуп", "приобр"].into_iter().any(|stem| word.starts_with(stem)) {
                    "покуп".to_owned()
                } else if matches!(word, "дом" | "дома" | "доме" | "дому" | "домом")
                    || ["домов", "домик", "домам", "домах", "жиль"].into_iter().any(|stem| word.starts_with(stem)) {
                    "дом".to_owned()
                } else if ["деревн", "деревен", "сельск", "село", "селе"].into_iter().any(|stem| word.starts_with(stem)) {
                    "деревн".to_owned()
                } else {
                    word.chars().take(6).collect()
                }
            })
            .filter(|term| !common.contains(&term.as_str()))
            .collect()
    }

    fn new(title: &str, lead: &str, opening: &str, day: Option<f64>) -> Self {
        let title = Self::terms(title);
        let lead = Self::terms(&lead.chars().take(210).collect::<String>());
        let lead = if lead.len() >= 3 { lead } else { Self::terms(opening) };
        Self { day, title, lead }
    }

    fn overlap(&self, other: &Self) -> Option<usize> {
        if (self.day? - other.day?).abs() > 2.0 {
            return None;
        }
        let title_overlap = self.title.intersection(&other.title).next().is_some();
        [(&self.title, &other.title), (&self.title, &other.lead),
         (&self.lead, &other.title), (&self.lead, &other.lead)]
            .into_iter().take(if title_overlap { 4 } else { 3 }).filter_map(|(left, right)| {
                let shared = left.intersection(right).count();
                let smaller = left.len().min(right.len());
                (shared >= 3 && shared * 5 >= smaller * 3).then_some(shared)
            }).max()
    }

    fn day_key(&self) -> Option<i64> {
        self.day.map(|day| day.floor() as i64)
    }
}

fn story_publication(row: &Row<'_>) -> rusqlite::Result<(PublicationSummary, StoryHeadline)> {
    let publication = publication_row(row)?;
    let opening: Option<String> = row.get(19)?;
    let headline = StoryHeadline::new(
        &publication.title, publication.excerpt.as_deref().unwrap_or_default(),
        opening.as_deref().unwrap_or_default(), row.get(18)?,
    );
    Ok((publication, headline))
}

fn l_monitor_stories(
    conn: &Connection,
    monitor_key: &str,
    period_days: Option<i64>,
) -> Result<Vec<StorySummary>, String> {
    if monitor_key != "lukashenko" {
        return Ok(Vec::new());
    }
    let period = monitor_period_clause(monitor_key, "d", "?2");
    let story_sql = format!(r#"
        SELECT e.id,
               COALESCE(NULLIF(TRIM(e.event_object),''), MIN(d.title)) AS story_title,
               COUNT(DISTINCT mi.id) AS publication_count,
               COUNT(DISTINCT d.source_id) AS newsroom_count,
               MAX(COALESCE(datetime(d.published_at), datetime(d.last_seen_at), datetime(d.first_seen_at))) AS latest_at
        FROM events e
        JOIN event_items ei ON ei.event_id=e.id AND ei.relation='primary'
        JOIN monitor_items mi ON mi.id=ei.monitor_item_id
        JOIN monitors m ON m.id=mi.monitor_id
        JOIN documents d ON d.id=mi.document_id
        WHERE m.monitor_key=?1 AND {period}
          AND NOT EXISTS (SELECT 1 FROM moderation_flags mf WHERE mf.monitor_key=m.monitor_key AND mf.document_uid=d.document_uid)
          AND NOT EXISTS (SELECT 1 FROM moderation_exclusions mx WHERE mx.monitor_key=m.monitor_key AND mx.document_uid=d.document_uid)
        GROUP BY e.id
        HAVING COUNT(DISTINCT mi.id) > 1
        ORDER BY newsroom_count DESC, publication_count DESC, latest_at DESC
        LIMIT 18
    "#);
    let mut story_stmt = conn.prepare(&story_sql)
        .map_err(|e| format!("Не удалось подготовить сюжеты L-Monitor: {e}"))?;
    let story_rows = story_stmt.query_map(params![monitor_key, period_days], |row| {
        Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
    }).map_err(|e| format!("Не удалось прочитать сюжеты L-Monitor: {e}"))?;

    let mut stories = Vec::new();
    let mut headlines = Vec::new();
    let mut grouped_publications = HashSet::new();
    for story_row in story_rows {
        let (event_id, story_title) = story_row
            .map_err(|e| format!("Не удалось прочитать сюжет L-Monitor: {e}"))?;
        let member_sql = format!(
            "{} WHERE m.monitor_key=?1 AND {} AND e.id=?3 \
             AND NOT EXISTS (SELECT 1 FROM moderation_flags mf WHERE mf.monitor_key=m.monitor_key AND mf.document_uid=d.document_uid) \
             AND NOT EXISTS (SELECT 1 FROM moderation_exclusions mx WHERE mx.monitor_key=m.monitor_key AND mx.document_uid=d.document_uid) \
             ORDER BY CASE WHEN d.title=?4 THEN 0 ELSE 1 END, \
             COALESCE(mi.score,0) DESC, COALESCE(datetime(d.published_at),datetime(d.last_seen_at),datetime(d.first_seen_at)) DESC, mi.id DESC",
            publication_select(), period
        );
        let mut member_stmt = conn.prepare(&member_sql)
            .map_err(|e| format!("Не удалось подготовить публикации сюжета: {e}"))?;
        let member_rows = member_stmt.query_map(
            params![monitor_key, period_days, event_id, story_title.as_str()],
            story_publication,
        ).map_err(|e| format!("Не удалось прочитать публикации сюжета: {e}"))?;
        let (publications, group_headlines): (Vec<_>, Vec<_>) = member_rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("Не удалось собрать публикации сюжета: {e}"))?
            .into_iter().unzip();
        if let Some(representative) = publications.first().cloned() {
            grouped_publications.extend(publications.iter().map(|item| item.id));
            stories.push(StorySummary {
                title: if story_title.trim().is_empty() { representative.title.clone() } else { story_title },
                representative,
                publications,
            });
            headlines.push(group_headlines);
        }
    }

    // API cards can also enter the database before a GitHub story has been assigned.
    // Compare their headlines within a short time window and keep existing groups intact.
    let existing_count = stories.len();
    let mut headline_days: HashMap<i64, Vec<(usize, usize)>> = HashMap::new();
    for (group_index, group) in headlines.iter().enumerate() {
        for (headline_index, headline) in group.iter().take(8).enumerate() {
            if let Some(day) = headline.day_key() {
                headline_days.entry(day).or_default().push((group_index, headline_index));
            }
        }
    }
    let assistant_sql = format!(
        r#"{} WHERE m.monitor_key=?1 AND {}
           AND NOT EXISTS (SELECT 1 FROM moderation_flags mf WHERE mf.monitor_key=m.monitor_key AND mf.document_uid=d.document_uid)
           AND NOT EXISTS (SELECT 1 FROM moderation_exclusions mx WHERE mx.monitor_key=m.monitor_key AND mx.document_uid=d.document_uid)
           AND EXISTS (SELECT 1 FROM reported_run_items ri JOIN runs r ON r.id=ri.run_id
                       WHERE ri.monitor_item_id=mi.id AND json_extract(r.manifest_json,'$.run.collector')='api_assistant')
           ORDER BY datetime(d.published_at) DESC, mi.id DESC"#,
        publication_select(), period
    );
    let mut assistant_stmt = conn.prepare(&assistant_sql)
        .map_err(|e| format!("Не удалось подготовить публикации помощника для сюжетов: {e}"))?;
    let assistant_rows = assistant_stmt.query_map(params![monitor_key, period_days], story_publication)
        .map_err(|e| format!("Не удалось прочитать публикации помощника для сюжетов: {e}"))?;
    for row in assistant_rows {
        let (publication, headline) = row.map_err(|e| format!("Не удалось прочитать публикацию сюжета: {e}"))?;
        if !grouped_publications.insert(publication.id) {
            continue;
        }
        let Some(day) = headline.day_key() else { continue; };
        let matching_group = (day - 2..=day + 2).filter_map(|key| headline_days.get(&key))
            .flatten().filter_map(|&(group_index, headline_index)| {
                headline.overlap(&headlines[group_index][headline_index]).map(|shared| (group_index, shared))
            }).max_by_key(|(index, shared)| (*shared, std::cmp::Reverse(*index)));
        if let Some((index, _)) = matching_group {
            stories[index].publications.push(publication);
        } else {
            // Index only the first headline of a new group to avoid chaining matches.
            headline_days.entry(day).or_default().push((stories.len(), 0));
            stories.push(StorySummary {
                title: publication.title.clone(),
                representative: publication.clone(),
                publications: vec![publication],
            });
            headlines.push(vec![headline]);
        }
    }
    let mut stories: Vec<_> = stories.into_iter().enumerate().filter_map(|(index, story)| {
        let more_than_one_source = story.publications.iter().any(|item| item.source != story.representative.source);
        (index < existing_count || more_than_one_source).then_some(story)
    }).collect();
    // One newsroom issuing many dispatches must not outrank several independent outlets.
    let distinct_newsrooms = |story: &StorySummary| {
        story.publications.iter()
            .map(|item| item.source.trim().to_lowercase())
            .collect::<HashSet<_>>().len()
    };
    stories.sort_by(|a, b| {
        distinct_newsrooms(b).cmp(&distinct_newsrooms(a))
            .then_with(|| b.publications.len().cmp(&a.publications.len()))
    });
    stories.truncate(6);
    Ok(stories)
}

fn latest_overview_cards(
    conn: &Connection,
    sql: &str,
    monitor_key: &str,
    period_days: Option<i64>,
    story_ids: &HashMap<i64, i64>,
) -> Result<Vec<PublicationSummary>, String> {
    let mut stmt = conn.prepare(sql).map_err(|e| format!("Не удалось подготовить публикации обзора: {e}"))?;
    let rows = stmt.query_map(params![monitor_key, period_days], publication_row)
        .map_err(|e| format!("Не удалось прочитать публикации обзора: {e}"))?;
    let mut displayed = HashSet::new();
    let mut cards = Vec::with_capacity(8);
    for row in rows {
        let card = row.map_err(|e| format!("Не удалось собрать публикации обзора: {e}"))?;
        if displayed.insert(story_ids.get(&card.id).copied().unwrap_or(card.id)) {
            cards.push(card);
            if cards.len() == 8 {
                break;
            }
        }
    }
    Ok(cards)
}

pub fn dashboard_overview(path: &Path, monitor_key: &str, period_days: Option<i64>) -> Result<DashboardOverview, String> {
    let conn = open_database(path)?;
    let period = monitor_period_clause(monitor_key, "d", "?2");
    let base = format!(
        "FROM monitor_items mi JOIN monitors m ON m.id=mi.monitor_id JOIN documents d ON d.id=mi.document_id LEFT JOIN sources s ON s.id=d.source_id LEFT JOIN event_items ei ON ei.monitor_item_id=mi.id AND ei.relation='primary' LEFT JOIN events e ON e.id=ei.event_id WHERE m.monitor_key=?1 AND {period} AND NOT EXISTS (SELECT 1 FROM moderation_flags mf WHERE mf.monitor_key=m.monitor_key AND mf.document_uid=d.document_uid) AND NOT EXISTS (SELECT 1 FROM moderation_exclusions mx WHERE mx.monitor_key=m.monitor_key AND mx.document_uid=d.document_uid)"
    );

    let geo_expr = if monitor_key == "lukashenko" { "s.configured_region" } else { "e.event_region" };
    // Count the five headline KPIs in ONE scan of the same filtered rows.
    // Previously five separate SELECTs repeated the full joins and moderation
    // exclusions while a background import might also be writing to SQLite.
    let (publications, active_sources, regions, categories, official_responses) =
        crate::perf::measure(path, "dashboard_kpi", monitor_key, || {
            let sql = format!(
                "SELECT COUNT(DISTINCT mi.id), COUNT(DISTINCT d.source_id), \
                 COUNT(DISTINCT NULLIF(TRIM({geo_expr}),'')), \
                 COUNT(DISTINCT NULLIF(TRIM(mi.category),'')), \
                 COUNT(DISTINCT CASE WHEN mi.official_response=1 THEN mi.id END) {base}"
            );
            conn.query_row(&sql, params![monitor_key, period_days], |row| {
                Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?,
                    row.get::<_, i64>(2)?, row.get::<_, i64>(3)?, row.get::<_, i64>(4)?))
            }).map_err(|e| format!("Не удалось рассчитать dashboard KPI: {e}"))
        })?;

    let trend_bucket = if period_days.is_none() || period_days.unwrap_or(0) > 90 {
        "substr(d.published_at,1,7)"
    } else {
        "substr(d.published_at,1,10)"
    };
    let trend_sql = format!(
        "SELECT {trend_bucket} AS label, COUNT(DISTINCT mi.id) AS count {base} AND d.published_at IS NOT NULL GROUP BY label ORDER BY label"
    );
    let trend = crate::perf::measure(path, "dashboard_trend", monitor_key, || count_points(&conn, &trend_sql, monitor_key, period_days))?;

    let category_sql = format!(
        "SELECT COALESCE(NULLIF(TRIM(mi.category),''),'Без категории') AS label, COUNT(DISTINCT mi.id) AS count {base} GROUP BY label ORDER BY count DESC, label LIMIT 12"
    );
    let category_breakdown = crate::perf::measure(path, "dashboard_categories", monitor_key, || count_points(&conn, &category_sql, monitor_key, period_days))?;
    let topic_trend = crate::perf::measure(path, "dashboard_topics", monitor_key, || topic_trend_points(&conn, &base, monitor_key, period_days, trend_bucket, &category_breakdown))?;

    let source_sql = format!(
        "SELECT COALESCE(NULLIF(TRIM(s.canonical_name),''),'Неизвестный источник') AS label, COUNT(DISTINCT mi.id) AS count {base} GROUP BY label ORDER BY count DESC, label LIMIT 16"
    );
    let source_breakdown = crate::perf::measure(path, "dashboard_sources", monitor_key, || count_points(&conn, &source_sql, monitor_key, period_days))?;

    let region_sql = format!(
        "SELECT COALESCE(NULLIF(TRIM({geo_expr}),''),'Не определено') AS label, COUNT(DISTINCT mi.id) AS count {base} GROUP BY label ORDER BY count DESC, label LIMIT 12"
    );
    let region_breakdown = crate::perf::measure(path, "dashboard_regions", monitor_key, || count_points(&conn, &region_sql, monitor_key, period_days))?;
    let concept_expr = if monitor_key == "lukashenko" {
        "NULLIF(TRIM(mi.subcategory),'')"
    } else {
        "COALESCE(NULLIF(TRIM(e.event_object),''), NULLIF(TRIM(mi.subcategory),''))"
    };
    let concept_sql = format!("SELECT {concept_expr} AS label, COUNT(DISTINCT mi.id) AS count {base} AND {concept_expr} IS NOT NULL GROUP BY label ORDER BY count DESC, label LIMIT 12");
    let concept_breakdown = crate::perf::measure(path, "dashboard_concepts", monitor_key, || count_points(&conn, &concept_sql, monitor_key, period_days))?;
    let person_breakdown = crate::perf::measure(path, "dashboard_people", monitor_key, || person_breakdown(&conn, &base, monitor_key, period_days))?;
    let stories = crate::perf::measure(path, "dashboard_stories", monitor_key, || l_monitor_stories(&conn, monitor_key, period_days))?;
    let story_ids = stories.iter().flat_map(|story| story.publications.iter()
        .map(move |publication| (publication.id, story.representative.id)))
        .collect::<HashMap<_, _>>();
    let card_limit = if story_ids.is_empty() { "LIMIT 8" } else { "" };

    // SEP dashboard: prefer stories with explicit cross-media coverage.
    // A primary publication + at least one `also_covered_by`/echo source is
    // already a multi-outlet story. Moderation flags/exclusions are omitted
    // because flagged material must not influence analytical blocks.
    let resonance_sql = format!(
        "{} WHERE m.monitor_key=?1 AND {} \
         AND NOT EXISTS (SELECT 1 FROM moderation_flags mf WHERE mf.monitor_key=m.monitor_key AND mf.document_uid=d.document_uid) \
         AND NOT EXISTS (SELECT 1 FROM moderation_exclusions mx WHERE mx.monitor_key=m.monitor_key AND mx.document_uid=d.document_uid) \
         AND EXISTS (SELECT 1 FROM reported_run_items ri WHERE ri.monitor_item_id=mi.id AND (\
             NULLIF(TRIM(ri.also_covered_by),'') IS NOT NULL OR \
             NULLIF(TRIM(ri.event_echo_sources),'') IS NOT NULL OR \
             LOWER(COALESCE(ri.event_echo,'')) IN ('1','true','yes')\
         )) \
         ORDER BY (SELECT COUNT(*) FROM reported_run_items ri2 WHERE ri2.monitor_item_id=mi.id AND (\
             NULLIF(TRIM(ri2.also_covered_by),'') IS NOT NULL OR \
             NULLIF(TRIM(ri2.event_echo_sources),'') IS NOT NULL OR \
             LOWER(COALESCE(ri2.event_echo,'')) IN ('1','true','yes')\
         )) DESC, COALESCE(mi.score,0) DESC, \
         COALESCE(datetime(d.published_at),datetime(d.last_seen_at),datetime(d.first_seen_at)) DESC, mi.id DESC LIMIT 4",
        publication_select(), period
    );
    let mut resonance_stmt = conn.prepare(&resonance_sql).map_err(|e| format!("Не удалось подготовить резонансные сюжеты: {e}"))?;
    let resonance_rows = resonance_stmt.query_map(params![monitor_key, period_days], publication_row)
        .map_err(|e| format!("Не удалось прочитать резонансные сюжеты: {e}"))?;
    let mut resonance_items = resonance_rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("Не удалось собрать резонансные сюжеты: {e}"))?;
    let resonance_fallback = resonance_items.is_empty();
    if resonance_fallback {
        let fallback_sql = format!(
            "{} WHERE m.monitor_key=?1 AND {} \
             AND NOT EXISTS (SELECT 1 FROM moderation_flags mf WHERE mf.monitor_key=m.monitor_key AND mf.document_uid=d.document_uid) \
             AND NOT EXISTS (SELECT 1 FROM moderation_exclusions mx WHERE mx.monitor_key=m.monitor_key AND mx.document_uid=d.document_uid) \
             ORDER BY COALESCE(mi.score,0) DESC, \
             COALESCE(datetime(d.published_at),datetime(d.last_seen_at),datetime(d.first_seen_at)) DESC, mi.id DESC LIMIT 4",
            publication_select(), period
        );
        let mut fallback_stmt = conn.prepare(&fallback_sql).map_err(|e| format!("Не удалось подготовить fallback резонансных сюжетов: {e}"))?;
        let fallback_rows = fallback_stmt.query_map(params![monitor_key, period_days], publication_row)
            .map_err(|e| format!("Не удалось прочитать fallback резонансных сюжетов: {e}"))?;
        resonance_items = fallback_rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("Не удалось собрать fallback резонансных сюжетов: {e}"))?;
    }

    let source_diversity = crate::perf::measure(path, "dashboard_diversity", monitor_key, || source_diversity_summary(&conn, &base, monitor_key, period_days))?;
    let coverage_health = crate::perf::measure(path, "dashboard_coverage", monitor_key, || coverage_health_summary(&conn, monitor_key))?;

    let visuals_sql = format!(
        "{} WHERE m.monitor_key=?1 AND {} AND NOT EXISTS (SELECT 1 FROM moderation_flags mf WHERE mf.monitor_key=m.monitor_key AND mf.document_uid=d.document_uid) AND NOT EXISTS (SELECT 1 FROM moderation_exclusions mx WHERE mx.monitor_key=m.monitor_key AND mx.document_uid=d.document_uid) AND NULLIF(TRIM(d.preview_image_url),'') IS NOT NULL ORDER BY COALESCE(datetime(d.published_at), datetime(d.last_seen_at), datetime(d.first_seen_at)) DESC, mi.id DESC {card_limit}",
        publication_select(), period
    );
    let visuals = crate::perf::measure(path, "dashboard_visuals", monitor_key, || {
        if monitor_key != "world_trends" {
            return latest_overview_cards(&conn, &visuals_sql, monitor_key, period_days, &story_ids);
        }
        // A bounded candidate pool, ordered by per-newsroom rank rather than
        // global recency. Prefer confirmed world events within each newsroom.
        let sql = format!(
            "{} WHERE m.monitor_key=?1 AND {} AND NOT EXISTS (SELECT 1 FROM moderation_flags mf WHERE mf.monitor_key=m.monitor_key AND mf.document_uid=d.document_uid) AND NOT EXISTS (SELECT 1 FROM moderation_exclusions mx WHERE mx.monitor_key=m.monitor_key AND mx.document_uid=d.document_uid) AND NULLIF(TRIM(d.preview_image_url),'') IS NOT NULL ORDER BY ROW_NUMBER() OVER (PARTITION BY d.source_id ORDER BY CASE WHEN mi.signal_type='world_trend' THEN 0 ELSE 1 END, COALESCE(datetime(d.published_at),datetime(d.last_seen_at),datetime(d.first_seen_at)) DESC, mi.id DESC), CASE WHEN mi.signal_type='world_trend' THEN 0 ELSE 1 END, COALESCE(datetime(d.published_at),datetime(d.last_seen_at),datetime(d.first_seen_at)) DESC, mi.id DESC LIMIT 72",
            publication_select(), period
        );
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let rows = stmt.query_map(params![monitor_key, period_days], publication_row).map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    })?;

    let recent_sql = format!(
        "{} WHERE m.monitor_key=?1 AND {} AND NOT EXISTS (SELECT 1 FROM moderation_exclusions mx WHERE mx.monitor_key=m.monitor_key AND mx.document_uid=d.document_uid) ORDER BY COALESCE(datetime(d.published_at), datetime(d.last_seen_at), datetime(d.first_seen_at)) DESC, mi.id DESC {card_limit}",
        publication_select(), period
    );
    let recent = crate::perf::measure(path, "dashboard_recent", monitor_key, || latest_overview_cards(&conn, &recent_sql, monitor_key, period_days, &story_ids))?;

    Ok(DashboardOverview {
        period_days,
        publications,
        active_sources,
        regions,
        categories,
        official_responses,
        trend,
        topic_trend,
        category_breakdown,
        source_breakdown,
        region_breakdown,
        concept_breakdown,
        person_breakdown,
        stories,
        resonance_items,
        resonance_fallback,
        source_diversity,
        coverage_health,
        visuals,
        recent,
    })
}

#[allow(clippy::too_many_arguments)]
pub fn list_publications(
    path: &Path,
    monitor_key: &str,
    query: &str,
    period_days: Option<i64>,
    category: &str,
    region: &str,
    source: &str,
    sources: &[String],
    sort: &str,
    limit: i64,
    offset: i64,
) -> Result<ArchivePage, String> {
    let conn = open_database(path)?;
    let safe_limit = limit.clamp(1, 200);
    let safe_offset = offset.max(0);
    let order = match sort {
        "oldest" => "COALESCE(datetime(d.published_at), datetime(d.first_seen_at)) ASC, mi.id ASC",
        "score" => "COALESCE(mi.score, 0) DESC, COALESCE(datetime(d.published_at), datetime(d.first_seen_at)) DESC",
        _ => "COALESCE(datetime(d.published_at), datetime(d.last_seen_at), datetime(d.first_seen_at)) DESC, mi.id DESC",
    };
    let period = monitor_period_clause(monitor_key, "d", "?2");
    let selected_sources: Vec<String> = if sources.is_empty() {
        if source.trim().is_empty() { Vec::new() } else { vec![source.trim().to_string()] }
    } else {
        let mut unique = HashSet::new();
        sources.iter().filter_map(|value| {
            let value = value.trim();
            (!value.is_empty() && unique.insert(value.to_string())).then(|| value.to_string())
        }).take(200).collect()
    };
    let source_filter = if selected_sources.is_empty() {
        "1=1".to_string()
    } else {
        let placeholders = (6..6 + selected_sources.len()).map(|index| format!("?{index}")).collect::<Vec<_>>().join(", ");
        format!("s.canonical_name IN ({placeholders})")
    };
    let filters = format!(
        r#"
        m.monitor_key=?1
        AND {period}
        AND (?3='' OR
             d.title LIKE '%' || ?3 || '%' OR
             (m.monitor_key='world_trends' AND EXISTS(SELECT 1 FROM world_headline_translations ht WHERE ht.original=d.title AND ht.translated LIKE '%' || ?3 || '%')) OR
             COALESCE(d.excerpt,'') LIKE '%' || ?3 || '%' OR
             (m.monitor_key='world_trends' AND EXISTS(SELECT 1 FROM world_lead_translations lt WHERE lt.document_id=d.id AND lt.original_title=d.title AND lt.original=d.excerpt AND lt.translated LIKE '%' || ?3 || '%')) OR
             COALESCE(s.canonical_name,'') LIKE '%' || ?3 || '%' OR
             COALESCE(mi.category,'') LIKE '%' || ?3 || '%' OR
             COALESCE(mi.subcategory,'') LIKE '%' || ?3 || '%' OR
             COALESCE(mi.matched_terms,'') LIKE '%' || ?3 || '%' OR
             COALESCE({PUBLICATION_REGION},'') LIKE '%' || ?3 || '%' OR
             COALESCE(e.event_locality,'') LIKE '%' || ?3 || '%' OR
             COALESCE(e.event_object,'') LIKE '%' || ?3 || '%' OR
             COALESCE(e.event_problem,'') LIKE '%' || ?3 || '%')
        AND (?4='' OR mi.category=?4)
        AND (?5='' OR {PUBLICATION_REGION}=?5)
        AND {source_filter}
        AND NOT EXISTS (SELECT 1 FROM moderation_exclusions mx WHERE mx.monitor_key=m.monitor_key AND mx.document_uid=d.document_uid)
        "#
    );

    let from = r#"
        FROM monitor_items mi
        JOIN monitors m ON m.id=mi.monitor_id
        JOIN documents d ON d.id=mi.document_id
        LEFT JOIN sources s ON s.id=d.source_id
        LEFT JOIN event_items ei ON ei.monitor_item_id=mi.id AND ei.relation='primary'
        LEFT JOIN events e ON e.id=ei.event_id
    "#;

    let mut filter_values = vec![
        Value::Text(monitor_key.to_string()),
        period_days.map(Value::Integer).unwrap_or(Value::Null),
        Value::Text(query.trim().to_string()),
        Value::Text(category.to_string()),
        Value::Text(region.to_string()),
    ];
    filter_values.extend(selected_sources.iter().cloned().map(Value::Text));

    let total: i64 = conn.query_row(
        &format!("SELECT COUNT(DISTINCT mi.id) {from} WHERE {filters}"),
        params_from_iter(filter_values.iter()),
        |row| row.get(0),
    ).map_err(|e| format!("Не удалось посчитать результаты архива: {e}"))?;

    let sql = format!(
        "{} WHERE {} ORDER BY {} LIMIT ?{} OFFSET ?{}",
        publication_select(), filters, order, filter_values.len() + 1, filter_values.len() + 2
    );
    let mut stmt = conn.prepare(&sql).map_err(|e| format!("Не удалось подготовить архив: {e}"))?;
    let mut page_values = filter_values;
    page_values.push(Value::Integer(safe_limit));
    page_values.push(Value::Integer(safe_offset));
    let rows = stmt.query_map(
        params_from_iter(page_values.iter()),
        publication_row,
    ).map_err(|e| format!("Не удалось выполнить запрос архива: {e}"))?;
    let items = rows.collect::<Result<Vec<_>, _>>().map_err(|e| format!("Не удалось прочитать архив: {e}"))?;

    Ok(ArchivePage { total, items })
}

/// Returns the publications represented by one point in the 3D topic trend.
/// `bucket` is deliberately restricted to the ISO day/month values that the
/// dashboard itself produces, rather than being interpolated into SQL.
pub fn list_topic_bucket_publications(
    path: &Path,
    monitor_key: &str,
    category: &str,
    bucket: &str,
    limit: i64,
) -> Result<Vec<PublicationSummary>, String> {
    let bucket = bucket.trim();
    let is_month = bucket.len() == 7
        && bucket.as_bytes().get(4) == Some(&b'-')
        && bucket.chars().enumerate().all(|(index, ch)| index == 4 || ch.is_ascii_digit());
    let is_day = bucket.len() == 10
        && bucket.as_bytes().get(4) == Some(&b'-')
        && bucket.as_bytes().get(7) == Some(&b'-')
        && bucket.chars().enumerate().all(|(index, ch)| index == 4 || index == 7 || ch.is_ascii_digit());
    if !is_month && !is_day {
        return Err("Некорректный период точки динамики".to_string());
    }

    let conn = open_database(path)?;
    let prefix_length = if is_day { 10 } else { 7 };
    let safe_limit = limit.clamp(1, 12);
    let filters = r#"
        m.monitor_key=?1
        AND mi.category=?2
        AND substr(d.published_at,1,?3)=?4
        AND NOT EXISTS (SELECT 1 FROM moderation_exclusions mx WHERE mx.monitor_key=m.monitor_key AND mx.document_uid=d.document_uid)
    "#;
    let sql = format!(
        "{} WHERE {} ORDER BY COALESCE(datetime(d.published_at), datetime(d.last_seen_at), datetime(d.first_seen_at)) DESC, mi.id DESC LIMIT ?5",
        publication_select(),
        filters,
    );
    let mut stmt = conn.prepare(&sql).map_err(|e| format!("Не удалось подготовить публикации точки динамики: {e}"))?;
    let rows = stmt.query_map(
        params![monitor_key, category.trim(), prefix_length, bucket, safe_limit],
        publication_row,
    ).map_err(|e| format!("Не удалось получить публикации точки динамики: {e}"))?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| format!("Не удалось прочитать публикации точки динамики: {e}"))
}

fn string_list(conn: &Connection, sql: &str, monitor_key: &str) -> Result<Vec<String>, String> {
    let mut stmt = conn.prepare(sql).map_err(|e| format!("Не удалось подготовить список фильтра: {e}"))?;
    let rows = stmt.query_map(params![monitor_key], |row| row.get(0)).map_err(|e| format!("Не удалось получить фильтр: {e}"))?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| format!("Не удалось прочитать фильтр: {e}"))
}

pub fn archive_facets(path: &Path, monitor_key: &str) -> Result<ArchiveFacets, String> {
    let conn = open_database(path)?;
    let categories = string_list(&conn,
        "SELECT DISTINCT mi.category FROM monitor_items mi JOIN monitors m ON m.id=mi.monitor_id JOIN documents d ON d.id=mi.document_id WHERE m.monitor_key=?1 AND mi.category IS NOT NULL AND TRIM(mi.category)<>'' AND NOT EXISTS (SELECT 1 FROM moderation_exclusions mx WHERE mx.monitor_key=m.monitor_key AND mx.document_uid=d.document_uid) ORDER BY mi.category",
        monitor_key)?;
    let regions = string_list(&conn,
        &format!("SELECT DISTINCT {PUBLICATION_REGION} FROM monitor_items mi JOIN monitors m ON m.id=mi.monitor_id JOIN documents d ON d.id=mi.document_id LEFT JOIN sources s ON s.id=d.source_id LEFT JOIN event_items ei ON ei.monitor_item_id=mi.id AND ei.relation='primary' LEFT JOIN events e ON e.id=ei.event_id WHERE m.monitor_key=?1 AND NULLIF(TRIM({PUBLICATION_REGION}),'') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM moderation_exclusions mx WHERE mx.monitor_key=m.monitor_key AND mx.document_uid=d.document_uid) ORDER BY 1"),
        monitor_key)?;
    let sources = string_list(&conn,
        "SELECT DISTINCT s.canonical_name FROM sources s WHERE EXISTS (SELECT 1 FROM documents d JOIN monitor_items mi ON mi.document_id=d.id JOIN monitors m ON m.id=mi.monitor_id WHERE d.source_id=s.id AND m.monitor_key=?1 AND NOT EXISTS (SELECT 1 FROM moderation_exclusions mx WHERE mx.monitor_key=m.monitor_key AND mx.document_uid=d.document_uid)) ORDER BY s.canonical_name",
        monitor_key)?;
    Ok(ArchiveFacets { categories, regions, sources })
}

pub fn world_trends_overview(path: &Path, period_days: i64) -> Result<crate::models::WorldTrendsOverview, String> {
    use crate::models::{WorldSourceStats, WorldTrendSummary, WorldTrendsOverview};
    if ![1, 3, 7].contains(&period_days) { return Err("Период World Trends: 1, 3 или 7 дней".into()); }
    let conn = open_database(path)?;
    let generated_at: Option<String> = conn.query_row(
        "SELECT MAX(r.started_at) FROM runs r JOIN monitors m ON m.id=r.monitor_id WHERE m.monitor_key='world_trends' AND r.dry_run=0", [], |r|r.get(0)).map_err(|e|e.to_string())?;
    let sql = r#"
        WITH latest_catalog AS (
            SELECT srm.source_id FROM source_run_metrics srm WHERE srm.run_id=(
                SELECT r.id FROM runs r JOIN monitors m ON m.id=r.monitor_id
                WHERE m.monitor_key='world_trends' AND r.dry_run=0
                ORDER BY datetime(COALESCE(r.started_at,r.imported_at)) DESC,r.id DESC LIMIT 1)
        ), counts AS (
            SELECT d.source_id,
                SUM(CASE WHEN datetime(COALESCE(d.published_at,d.first_observed_at))>=datetime('now','-1 day') THEN 1 ELSE 0 END) AS day,
                SUM(CASE WHEN datetime(COALESCE(d.published_at,d.first_observed_at))>=datetime('now','-7 days') THEN 1 ELSE 0 END) AS week,
                SUM(CASE WHEN datetime(COALESCE(d.published_at,d.first_observed_at))>=datetime('now','-30 days') THEN 1 ELSE 0 END) AS month,
                SUM(CASE WHEN datetime(COALESCE(d.published_at,d.first_observed_at))>=datetime('now','-365 days') THEN 1 ELSE 0 END) AS year,
                COUNT(*) AS all_time
            FROM world_publication_ledger d
            WHERE 1=1
              AND (d.published_at IS NULL OR datetime(d.published_at)<=datetime('now','+5 minutes'))
              AND NOT EXISTS (SELECT 1 FROM moderation_exclusions mx WHERE mx.monitor_key='world_trends' AND mx.document_uid=d.document_uid)
            GROUP BY d.source_id
        )
        SELECT s.id,s.canonical_name,s.domain,COALESCE(c.day,0),COALESCE(c.week,0),COALESCE(c.month,0),COALESCE(c.year,0),COALESCE(c.all_time,0),
            COALESCE((SELECT selected_candidates FROM source_run_metrics WHERE source_id=s.id AND run_id=(SELECT r.id FROM runs r JOIN monitors m ON m.id=r.monitor_id WHERE m.monitor_key='world_trends' AND r.dry_run=0 ORDER BY datetime(r.started_at) DESC,r.id DESC LIMIT 1)),0)
        FROM sources s LEFT JOIN counts c ON c.source_id=s.id
        WHERE s.id IN (SELECT source_id FROM latest_catalog) ORDER BY LOWER(s.canonical_name),s.id
    "#;
    let mut stmt=conn.prepare(sql).map_err(|e|e.to_string())?;
    let sources=stmt.query_map([],|r|Ok(WorldSourceStats{id:r.get(0)?,name:r.get(1)?,domain:r.get(2)?,day:r.get(3)?,week:r.get(4)?,month:r.get(5)?,year:r.get(6)?,all_time:r.get(7)?,found_day:r.get(8)?}))
        .map_err(|e|e.to_string())?.collect::<Result<Vec<_>,_>>().map_err(|e|e.to_string())?;
    let mut stmt=conn.prepare(r#"
        WITH all_snapshots AS (
            SELECT t.trend_id,t.title,t.summary,t.source_count,t.score,t.document_ids_json,r.started_at,r.run_number AS revision
            FROM world_trend_snapshots t JOIN runs r ON r.id=t.run_id JOIN monitors m ON m.id=r.monitor_id
            WHERE m.monitor_key='world_trends' AND r.dry_run=0
              AND datetime(r.started_at)>=datetime('now','-'||?1||' days')
            UNION ALL
            SELECT trend_id,title,summary,source_count,score,document_ids_json,snapshot_at AS started_at,0 AS revision
            FROM world_trend_history WHERE datetime(snapshot_at)>=datetime('now','-'||?1||' days')
        ), snapshots AS (
            SELECT *,ROW_NUMBER() OVER(PARTITION BY trend_id ORDER BY datetime(started_at) DESC,revision DESC) AS position FROM all_snapshots
        ) SELECT trend_id,title,summary,source_count,started_at,document_ids_json
          FROM snapshots WHERE position=1 ORDER BY datetime(started_at) DESC,score DESC,trend_id
    "#).map_err(|e|e.to_string())?;
    let snapshots=stmt.query_map(params![period_days],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?,r.get::<_,i64>(3)?,r.get::<_,String>(4)?,r.get::<_,String>(5)?)))
        .map_err(|e|e.to_string())?.collect::<Result<Vec<_>,_>>().map_err(|e|e.to_string())?;
    let member_sql=format!("{} WHERE m.monitor_key='world_trends' AND d.id IN (SELECT value FROM json_each(?1)) AND NOT EXISTS (SELECT 1 FROM moderation_flags mf WHERE mf.monitor_key=m.monitor_key AND mf.document_uid=d.document_uid) AND NOT EXISTS (SELECT 1 FROM moderation_exclusions mx WHERE mx.monitor_key=m.monitor_key AND mx.document_uid=d.document_uid) ORDER BY datetime(d.published_at) DESC,mi.id DESC",publication_select());
    let mut members=conn.prepare(&member_sql).map_err(|e|e.to_string())?;
    let mut trends=Vec::new();
    for (id,title,summary,source_count,last_seen_at,ids) in snapshots {
        let publications=members.query_map(params![ids],publication_row).map_err(|e|e.to_string())?
            .collect::<Result<Vec<_>,_>>().map_err(|e|e.to_string())?;
        if publications.iter().map(|p|p.source.as_str()).collect::<HashSet<_>>().len()>=3 {
            trends.push(WorldTrendSummary{id,title,summary,source_count,last_seen_at,publications});
        }
    }
    let belarus_media = world_belarus_media(&conn, period_days)?;
    Ok(WorldTrendsOverview{generated_at,sources,trends,belarus_media})
}

fn world_belarus_media(conn: &Connection, period_days: i64) -> Result<Vec<crate::models::WorldBelarusPublication>, String> {
    use crate::models::WorldBelarusPublication;
    let mut query = conn.prepare(r#"
        WITH snapshot AS (
            SELECT json_extract(r.run_metrics_json,'$.belarus_media') AS items
            FROM runs r JOIN monitors m ON m.id=r.monitor_id
            WHERE m.monitor_key='world_trends' AND r.dry_run=0
                AND json_type(r.run_metrics_json,'$.belarus_media')='array'
            ORDER BY datetime(COALESCE(r.started_at,r.imported_at)) DESC,r.run_number DESC,r.id DESC
            LIMIT 1
        ), cards AS (
            SELECT card.value AS item, json_extract(card.value,'$.document_id') AS uid,
                datetime(COALESCE(json_extract(card.value,'$.published_at'),json_extract(card.value,'$.observed_at'))) AS published
            FROM snapshot, json_each(snapshot.items) card WHERE card.type='object'
        )
        SELECT item, published >= datetime('now','-1 day') AND NOT EXISTS (
            SELECT 1 FROM world_publication_ledger d
            WHERE d.document_uid=cards.uid
              AND datetime(COALESCE(d.published_at,d.first_observed_at))
                  BETWEEN datetime('now','-1 day') AND datetime('now','+5 minutes')
        ) AS adds_to_source_day
        FROM cards
        WHERE published BETWEEN datetime('now','-'||?1||' days') AND datetime('now','+5 minutes')
            AND NOT EXISTS (SELECT 1 FROM moderation_flags f WHERE f.monitor_key='world_trends' AND f.document_uid=cards.uid)
            AND NOT EXISTS (SELECT 1 FROM moderation_exclusions e WHERE e.monitor_key='world_trends' AND e.document_uid=cards.uid)
        ORDER BY published DESC,uid LIMIT 200
    "#).map_err(|error| error.to_string())?;
    let mut seen = HashSet::new();
    let mut publications = Vec::new();
    let rows = query.query_map([period_days], |row| Ok((row.get::<_, String>(0)?, row.get::<_, bool>(1)?)))
        .map_err(|error| error.to_string())?;
    for row in rows {
        let (raw, adds_to_source_day) = row.map_err(|error| error.to_string())?;
        let Ok(mut card) = serde_json::from_str::<WorldBelarusPublication>(&raw) else { continue };
        if card.document_id.starts_with("wt-doc:") && card.url.starts_with("https://")
            && !card.information.trim().is_empty() && !card.reason.trim().is_empty()
            && !card.evidence.trim().is_empty() && seen.insert(card.document_id.clone()) {
            card.adds_to_source_day = adds_to_source_day;
            publications.push(card);
        }
    }
    Ok(publications)
}

pub fn list_sources(path: &Path, monitor_key: &str, period_days: Option<i64>) -> Result<Vec<SourceSummary>, String> {
    let conn = open_database(path)?;
    let sql = r#"
        WITH latest_runs AS (
            SELECT id FROM (
                SELECT r.id, ROW_NUMBER() OVER (
                    PARTITION BY CASE WHEN json_extract(r.manifest_json,'$.run.collector')='api_assistant'
                        THEN 'api_assistant:' || COALESCE(json_extract(r.manifest_json,'$.run.assistant_id'),1)
                        ELSE COALESCE(json_extract(r.manifest_json,'$.run.collector'),'github') END
                    ORDER BY CASE WHEN r.dry_run=0 THEN 0 ELSE 1 END,
                        COALESCE(r.started_at,r.imported_at) DESC,r.id DESC
                ) AS position
                FROM runs r JOIN monitors m ON m.id=r.monitor_id WHERE m.monitor_key=?1
            ) WHERE position=1
        ), visible_sources AS (
            SELECT srm.source_id FROM source_run_metrics srm JOIN latest_runs lr ON lr.id=srm.run_id
            UNION
            -- A scoped or zero-result run must not erase publishers of archived cards.
            SELECT d.source_id FROM documents d JOIN monitor_items mi ON mi.document_id=d.id
            JOIN monitors m ON m.id=mi.monitor_id
            WHERE m.monitor_key=?1 AND m.monitor_key='lukashenko' AND d.source_id IS NOT NULL
              AND NOT EXISTS (SELECT 1 FROM moderation_flags mf WHERE mf.monitor_key=m.monitor_key AND mf.document_uid=d.document_uid)
              AND NOT EXISTS (SELECT 1 FROM moderation_exclusions mx WHERE mx.monitor_key=m.monitor_key AND mx.document_uid=d.document_uid)
        )
        SELECT
            s.id,
            s.canonical_name,
            s.domain,
            s.source_type,
            s.configured_region,
            s.configured_locality,
            s.priority,
            (SELECT COUNT(DISTINCT mi.document_id)
               FROM documents d
               JOIN monitor_items mi ON mi.document_id=d.id
               JOIN monitors m ON m.id=mi.monitor_id
              WHERE d.source_id=s.id AND m.monitor_key=?1
                AND (d.published_at IS NOT NULL AND datetime(d.published_at) <= datetime('now', '+1 day') AND (?2 IS NULL OR datetime(d.published_at) >= datetime('now', '-' || ?2 || ' days')))
                AND NOT EXISTS (SELECT 1 FROM moderation_flags mf WHERE mf.monitor_key=m.monitor_key AND mf.document_uid=d.document_uid)
                AND NOT EXISTS (SELECT 1 FROM moderation_exclusions mx WHERE mx.monitor_key=m.monitor_key AND mx.document_uid=d.document_uid)) AS publications,
            COALESCE((SELECT SUM(COALESCE(srm.results,0))
               FROM reported_source_run_metrics srm
               JOIN runs r ON r.id=srm.run_id
               JOIN monitors m ON m.id=r.monitor_id
              WHERE srm.source_id=s.id AND m.monitor_key=?1
                AND (?2 IS NULL OR datetime(COALESCE(r.started_at,r.imported_at)) >= datetime('now', '-' || ?2 || ' days'))),0) AS total_results,
            (SELECT MAX(d.published_at) FROM documents d
              WHERE d.source_id=s.id
                AND (d.published_at IS NOT NULL AND datetime(d.published_at) <= datetime('now', '+1 day') AND (?2 IS NULL OR datetime(d.published_at) >= datetime('now', '-' || ?2 || ' days')))) AS last_seen_at,
            (SELECT srm.access_status
               FROM source_run_metrics srm
               JOIN runs r ON r.id=srm.run_id
               JOIN monitors m ON m.id=r.monitor_id
              WHERE srm.source_id=s.id AND m.monitor_key=?1
                AND (?2 IS NULL OR datetime(COALESCE(r.started_at,r.imported_at)) >= datetime('now', '-' || ?2 || ' days'))
              ORDER BY CASE WHEN srm.access_status='api_outside_run_scope' THEN 1 ELSE 0 END, COALESCE(r.started_at,r.imported_at) DESC, r.id DESC LIMIT 1) AS access_status,
            (SELECT srm.admission_status
               FROM source_run_metrics srm
               JOIN runs r ON r.id=srm.run_id
               JOIN monitors m ON m.id=r.monitor_id
              WHERE srm.source_id=s.id AND m.monitor_key=?1
                AND (?2 IS NULL OR datetime(COALESCE(r.started_at,r.imported_at)) >= datetime('now', '-' || ?2 || ' days'))
              ORDER BY CASE WHEN srm.access_status='api_outside_run_scope' THEN 1 ELSE 0 END, COALESCE(r.started_at,r.imported_at) DESC, r.id DESC LIMIT 1) AS admission_status
        FROM sources s
        WHERE s.id IN (SELECT source_id FROM visible_sources)
        ORDER BY LOWER(s.canonical_name), s.id
    "#;
    let mut stmt = conn.prepare(sql).map_err(|e| format!("Не удалось подготовить каталог источников: {e}"))?;
    let rows = stmt.query_map(params![monitor_key, period_days], |row| {
        Ok(SourceSummary {
            id: row.get(0)?,
            name: row.get(1)?,
            domain: row.get(2)?,
            source_type: row.get(3)?,
            region: row.get(4)?,
            locality: row.get(5)?,
            priority: row.get(6)?,
            publications: row.get(7)?,
            total_results: row.get(8)?,
            last_seen_at: row.get(9)?,
            access_status: row.get(10)?,
            admission_status: row.get(11)?,
        })
    }).map_err(|e| format!("Не удалось получить каталог источников: {e}"))?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| format!("Не удалось прочитать источник: {e}"))
}

pub fn editorial_source(path: &Path, monitor_key: &str, document_uid: &str) -> Result<Option<EditorialSource>, String> {
    let conn = open_database(path)?;
    let document_uid = crate::identity::stable_uid(&conn, document_uid)?;
    let document = conn.query_row(
        r#"
        SELECT d.id, d.document_uid, d.title, d.url, COALESCE(s.canonical_name,''),
               d.full_text, d.full_text_sha256, d.full_text_quality,
               d.full_text_extraction_strategy, d.full_text_transport
        FROM documents d
        JOIN monitor_items mi ON mi.document_id=d.id
        JOIN monitors m ON m.id=mi.monitor_id
        LEFT JOIN sources s ON s.id=d.source_id
        WHERE m.monitor_key=?1 AND d.document_uid=?2
          AND NOT EXISTS (SELECT 1 FROM moderation_exclusions mx WHERE mx.monitor_key=m.monitor_key AND mx.document_uid=d.document_uid)
        LIMIT 1
        "#,
        params![monitor_key, document_uid],
        |row| Ok((
            row.get::<_,i64>(0)?, row.get::<_,String>(1)?, row.get::<_,String>(2)?,
            row.get::<_,String>(3)?, row.get::<_,String>(4)?, row.get::<_,Option<String>>(5)?,
            row.get::<_,Option<String>>(6)?, row.get::<_,Option<String>>(7)?,
            row.get::<_,Option<String>>(8)?, row.get::<_,Option<String>>(9)?,
        )),
    ).optional().map_err(|e| format!("Не удалось прочитать редакционный источник: {e}"))?;
    let Some((document_id, document_uid, title, url, source, full_text, text_sha256, quality, extraction_strategy, transport)) = document else {
        return Ok(None);
    };
    let mut stmt = conn.prepare(
        r#"
        SELECT ent.entity_type, ent.display_name, de.surface_form, de.confidence, de.mentions, de.method
        FROM document_entities de
        JOIN entities ent ON ent.id=de.entity_id
        WHERE de.document_id=?1
        ORDER BY ent.entity_type, de.mentions DESC, ent.display_name
        "#
    ).map_err(|e| format!("Не удалось подготовить сущности публикации: {e}"))?;
    let rows = stmt.query_map(params![document_id], |row| Ok(EditorialEntity {
        entity_type: row.get(0)?, name: row.get(1)?, surface_form: row.get(2)?,
        confidence: row.get(3)?, mentions: row.get(4)?, method: row.get(5)?,
    })).map_err(|e| format!("Не удалось прочитать сущности публикации: {e}"))?;
    let entities = rows.collect::<Result<Vec<_>, _>>().map_err(|e| format!("Не удалось собрать сущности публикации: {e}"))?;
    Ok(Some(EditorialSource {
        document_uid, title, url, source, full_text, text_sha256, quality,
        extraction_strategy, transport, entities,
    }))
}

pub fn replace_moderation_snapshot(
    path: &Path,
    monitor_key: &str,
    flags: &[ModerationFlagInput],
    exclusions: &[ModerationExclusionInput],
) -> Result<(), String> {
    let conn = open_database(path)?;
    let tx = conn.unchecked_transaction().map_err(|e| format!("Не удалось начать синхронизацию модерации: {e}"))?;
    tx.execute("DELETE FROM moderation_flags WHERE monitor_key=?1", params![monitor_key])
        .map_err(|e| format!("Не удалось очистить локальные флаги модерации: {e}"))?;
    tx.execute("DELETE FROM moderation_exclusions WHERE monitor_key=?1", params![monitor_key])
        .map_err(|e| format!("Не удалось очистить локальные исключения модерации: {e}"))?;
    for flag in flags {
        tx.execute(
            "INSERT OR REPLACE INTO moderation_flags(monitor_key,document_uid,user_id,user_name,flagged_at) VALUES (?1,?2,?3,?4,?5)",
            params![monitor_key, crate::identity::stable_uid(&tx,&flag.document_uid)?, flag.user_id, flag.user_name, flag.flagged_at],
        ).map_err(|e| format!("Не удалось сохранить локальный флаг модерации: {e}"))?;
    }
    for exclusion in exclusions {
        tx.execute(
            "INSERT OR REPLACE INTO moderation_exclusions(monitor_key,document_uid,excluded_by_name,excluded_at) VALUES (?1,?2,?3,?4)",
            params![monitor_key, crate::identity::stable_uid(&tx,&exclusion.document_uid)?, exclusion.excluded_by_name, exclusion.excluded_at],
        ).map_err(|e| format!("Не удалось сохранить локальное исключение модерации: {e}"))?;
    }
    tx.commit().map_err(|e| format!("Не удалось завершить синхронизацию модерации: {e}"))?;
    Ok(())
}


pub fn get_app_setting(path: &Path, key: &str) -> Result<Option<String>, String> {
    let conn = open_database(path)?;
    conn.query_row(
        "SELECT value FROM app_settings WHERE key=?1",
        params![key],
        |row| row.get(0),
    )
    .optional()
    .map_err(|e| format!("Не удалось прочитать настройку {key}: {e}"))
}

pub fn set_app_setting(path: &Path, key: &str, value: &str) -> Result<(), String> {
    let conn = open_database(path)?;
    conn.execute(
        r#"
        INSERT INTO app_settings(key,value,updated_at) VALUES (?1,?2,CURRENT_TIMESTAMP)
        ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=CURRENT_TIMESTAMP
        "#,
        params![key, value],
    )
    .map_err(|e| format!("Не удалось сохранить настройку {key}: {e}"))?;
    if key == "report.workspace.world_trends.v1" {
        if let Ok(report) = serde_json::from_str::<serde_json::Value>(value) {
            if let Some(items) = report.get("items").and_then(serde_json::Value::as_array) {
                for uid in items.iter().filter_map(|v|v.get("documentUid").and_then(serde_json::Value::as_str)) {
                    conn.execute("INSERT OR IGNORE INTO world_document_pins(document_uid) VALUES(?1)",[uid]).map_err(|e|e.to_string())?;
                }
            }
        }
    }
    Ok(())
}

pub fn delete_app_setting(path: &Path, key: &str) -> Result<(), String> {
    let conn = open_database(path)?;
    conn.execute("DELETE FROM app_settings WHERE key=?1", params![key])
        .map_err(|e| format!("Не удалось удалить настройку {key}: {e}"))?;
    Ok(())
}

pub fn sync_skipped_run_numbers(path: &Path, monitor_key: &str) -> Result<HashSet<i64>, String> {
    let conn = open_database(path)?;
    let mut stmt = conn
        .prepare("SELECT run_number FROM sync_run_status WHERE monitor_key=?1 AND status='dry_run'")
        .map_err(|e| format!("Не удалось подготовить sync status: {e}"))?;
    let rows = stmt
        .query_map(params![monitor_key], |row| row.get::<_, i64>(0))
        .map_err(|e| format!("Не удалось прочитать sync status: {e}"))?;
    rows.collect::<Result<HashSet<_>, _>>()
        .map_err(|e| format!("Не удалось собрать sync status: {e}"))
}

pub fn sync_dry_artifacts(path: &Path, monitor_key: &str) -> Result<HashMap<i64, u64>, String> {
    let conn = open_database(path)?;
    let mut stmt = conn
        .prepare("SELECT run_number, artifact_id FROM sync_run_status WHERE monitor_key=?1 AND status='dry_run' AND artifact_id IS NOT NULL")
        .map_err(|e| format!("Не удалось подготовить список dry-run sync status: {e}"))?;
    let rows = stmt
        .query_map(params![monitor_key], |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)? as u64)))
        .map_err(|e| format!("Не удалось прочитать список dry-run sync status: {e}"))?;
    rows.collect::<Result<HashMap<_, _>, _>>()
        .map_err(|e| format!("Не удалось собрать dry-run sync status: {e}"))
}

pub fn sync_failed_artifacts(path: &Path, monitor_key: &str) -> Result<HashMap<i64, u64>, String> {
    let conn = open_database(path)?;
    let mut stmt = conn
        .prepare("SELECT run_number, artifact_id FROM sync_run_status WHERE monitor_key=?1 AND status='failed' AND artifact_id IS NOT NULL")
        .map_err(|e| format!("Не удалось подготовить список ошибок sync: {e}"))?;
    let rows = stmt
        .query_map(params![monitor_key], |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)? as u64)))
        .map_err(|e| format!("Не удалось прочитать список ошибок sync: {e}"))?;
    rows.collect::<Result<HashMap<_, _>, _>>()
        .map_err(|e| format!("Не удалось собрать список ошибок sync: {e}"))
}

pub fn mark_sync_failed_run(path: &Path, monitor_key: &str, run_number: i64, artifact_id: u64) -> Result<(), String> {
    let conn = open_database(path)?;
    conn.execute(
        r#"
        INSERT INTO sync_run_status(monitor_key, run_number, status, artifact_id, updated_at)
        VALUES (?1,?2,'failed',?3,CURRENT_TIMESTAMP)
        ON CONFLICT(monitor_key, run_number) DO UPDATE SET
            status='failed', artifact_id=excluded.artifact_id, updated_at=CURRENT_TIMESTAMP
        "#,
        params![monitor_key, run_number, artifact_id as i64],
    )
    .map_err(|e| format!("Не удалось сохранить failed sync status: {e}"))?;
    Ok(())
}

pub fn clear_sync_status(path: &Path, monitor_key: &str, run_number: i64) -> Result<(), String> {
    let conn = open_database(path)?;
    conn.execute(
        "DELETE FROM sync_run_status WHERE monitor_key=?1 AND run_number=?2",
        params![monitor_key, run_number],
    )
    .map_err(|e| format!("Не удалось очистить sync status: {e}"))?;
    Ok(())
}

pub fn mark_sync_dry_run(path: &Path, monitor_key: &str, run_number: i64, artifact_id: u64) -> Result<(), String> {
    let conn = open_database(path)?;
    conn.execute(
        r#"
        INSERT INTO sync_run_status(monitor_key, run_number, status, artifact_id, updated_at)
        VALUES (?1,?2,'dry_run',?3,CURRENT_TIMESTAMP)
        ON CONFLICT(monitor_key, run_number) DO UPDATE SET
            status='dry_run', artifact_id=excluded.artifact_id, updated_at=CURRENT_TIMESTAMP
        "#,
        params![monitor_key, run_number, artifact_id as i64],
    )
    .map_err(|e| format!("Не удалось сохранить dry-run sync status: {e}"))?;
    Ok(())
}

