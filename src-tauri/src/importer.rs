use std::collections::HashMap;
use std::fs;
use std::io::{Cursor, Read, Seek};
use std::path::Path;

use jsonschema::validator_for;
use rusqlite::{Connection, OptionalExtension, Transaction, params};
use serde_json::Value;
use sha2::{Digest, Sha256};
use zip::ZipArchive;

use crate::db::{existing_run, open_database};
use crate::models::{EntityRecord, FullTextRecord, ImportResult, Manifest, PublicationRecord};

const MAX_INPUT_BYTES: u64 = 128 * 1024 * 1024;
const MAX_ENTRY_BYTES: u64 = 256 * 1024 * 1024;
const MAX_JSONL_LINE_BYTES: usize = 4 * 1024 * 1024;
const MANIFEST_SCHEMA: &str = include_str!("../schemas/manifest-0.1.schema.json");
const PUBLICATION_SCHEMA: &str = include_str!("../schemas/publication-0.1.schema.json");
const SOURCE_METRICS_SCHEMA: &str = include_str!("../schemas/source-metrics-0.1.schema.json");
const RUN_METRICS_SCHEMA: &str = include_str!("../schemas/run-metrics-0.1.schema.json");


#[derive(Debug)]
pub struct BundleInspection {
    pub monitor_key: String,
    pub run_number: Option<i64>,
    pub dry_run: Option<bool>,
}

pub fn inspect_bundle(input_path: &Path) -> Result<BundleInspection, String> {
    let metadata = fs::metadata(input_path)
        .map_err(|e| format!("Не удалось открыть ZIP: {e}"))?;
    if metadata.len() > MAX_INPUT_BYTES {
        return Err(format!("ZIP слишком велик: {} МБ (лимит 128 МБ)", metadata.len() / 1024 / 1024));
    }
    let input_bytes = fs::read(input_path)
        .map_err(|e| format!("Не удалось прочитать ZIP: {e}"))?;
    let parsed = parse_bundle(input_bytes)?;
    ensure_supported_contract(&parsed.manifest.dashboard_contract_version)?;
    Ok(BundleInspection {
        monitor_key: parsed.manifest.monitor.key.clone(),
        run_number: parsed.manifest.run.run_number,
        dry_run: parsed.manifest.run.dry_run,
    })
}

struct ParsedBundle {
    input_kind: String,
    bundle_sha256: String,
    manifest_value: Value,
    manifest: Manifest,
    publication_values: Vec<Value>,
    publications: Vec<PublicationRecord>,
    source_metrics: Vec<Value>,
    run_metrics: Value,
    full_texts: Vec<FullTextRecord>,
    entities: Vec<EntityRecord>,
    trends: Vec<Value>,
}

pub fn import_bundle(db_path: &Path, input_path: &Path) -> Result<ImportResult, String> {
    let metadata = fs::metadata(input_path)
        .map_err(|e| format!("Не удалось открыть выбранный ZIP: {e}"))?;
    if metadata.len() > MAX_INPUT_BYTES {
        return Err(format!("ZIP слишком велик: {} МБ (лимит 128 МБ)", metadata.len() / 1024 / 1024));
    }

    let input_bytes = fs::read(input_path)
        .map_err(|e| format!("Не удалось прочитать выбранный ZIP: {e}"))?;
    let parsed = parse_bundle(input_bytes)?;

    validate_and_ingest(db_path,input_path,parsed)
}

/// Import the same contract directly from the independently authenticated API feed.
/// A collector UUID is a different namespace from GitHub workflow/run numbers.
pub fn import_collector_bundle(db_path:&Path,value:Value)->Result<ImportResult,String>{
    let bytes=serde_json::to_vec(&value).map_err(|e|e.to_string())?;
    if bytes.len() as u64>MAX_INPUT_BYTES{return Err("Пакет помощника превышает 128 МБ".into());}
    let manifest_value=value.get("manifest").cloned().ok_or("Отсутствует manifest помощника")?;
    let manifest:Manifest=serde_json::from_value(manifest_value.clone()).map_err(|e|e.to_string())?;
    if manifest.monitor.key!="lukashenko"||manifest.run.collector.as_deref()!=Some("api_assistant")||manifest.run.collector_run_id.as_deref().unwrap_or("").is_empty(){return Err("Неверный контур пакета помощника".into());}
    let publication_values=value.get("publications").and_then(Value::as_array).cloned().ok_or("Отсутствуют publications помощника")?;
    let publications=publication_values.iter().map(|v|serde_json::from_value(v.clone())).collect::<Result<Vec<PublicationRecord>,_>>().map_err(|e|e.to_string())?;
    let source_metrics=value.get("source_metrics").and_then(Value::as_array).cloned().ok_or("Отсутствуют source_metrics помощника")?;
    let run_metrics=value.get("run_metrics").cloned().ok_or("Отсутствуют run_metrics помощника")?;
    let full_texts=serde_json::from_value(value.get("full_texts").cloned().unwrap_or(serde_json::json!([]))).map_err(|e|e.to_string())?;
    let mut fingerprint = Sha256::new();
    fingerprint.update(&bytes);
    if publication_values.iter().any(|record| record.pointer("/provenance/superseded_document_ids").is_some()) {
        fingerprint.update(b"publisher-alias-reconciliation-v2");
    }
    let parsed=ParsedBundle{input_kind:"collector-json".into(),bundle_sha256:hex::encode(fingerprint.finalize()),manifest_value,manifest,publication_values,publications,source_metrics,run_metrics,full_texts,entities:Vec::new(),trends:Vec::new()};
    validate_and_ingest(db_path,Path::new("L-News-Assistant"),parsed)
}

fn validate_and_ingest(db_path:&Path,input_path:&Path,mut parsed:ParsedBundle)->Result<ImportResult,String>{

    // The authenticated sync endpoint may omit records acknowledged by this
    // exact local database. Rehydrate only matching cached hashes before the
    // ordinary contract and trend membership validation.
    if parsed.manifest.monitor.key=="world_trends" {
        if let Some(omitted)=parsed.run_metrics.get("cached_publications").and_then(Value::as_object) {
            if omitted.len()>10000 {return Err("WORLD_DELTA_CACHE_LIMIT".into());}
            let conn=open_database(db_path)?;
            for (uid,hash) in omitted {
                let raw:Option<String>=conn.query_row("SELECT mi.raw_json FROM monitor_items mi JOIN documents d ON d.id=mi.document_id JOIN monitors m ON m.id=mi.monitor_id WHERE m.monitor_key='world_trends' AND d.document_uid=?1",[uid],|r|r.get(0)).optional().map_err(|e|e.to_string())?;
                let value:Value=serde_json::from_str(&raw.ok_or("WORLD_DELTA_CACHE_MISS")?).map_err(|e|e.to_string())?;
                if value.pointer("/provenance/delivery_sha256")!=Some(hash) {return Err("WORLD_DELTA_CACHE_MISS".into());}
                parsed.publications.push(serde_json::from_value(value.clone()).map_err(|e|e.to_string())?);
                parsed.publication_values.push(value);
            }
        }
    }

    ensure_supported_contract(&parsed.manifest.dashboard_contract_version)?;
    validate_json("manifest.json", MANIFEST_SCHEMA, &parsed.manifest_value)?;
    validate_json("run_metrics.json", RUN_METRICS_SCHEMA, &parsed.run_metrics)?;
    for (index, value) in parsed.publication_values.iter().enumerate() {
        validate_json(&format!("publications.jsonl:строка {}", index + 1), PUBLICATION_SCHEMA, value)?;
    }
    for (index, value) in parsed.source_metrics.iter().enumerate() {
        validate_json(&format!("source_metrics.jsonl:строка {}", index + 1), SOURCE_METRICS_SCHEMA, value)?;
    }
    validate_semantic_consistency(&parsed)?;
    if parsed.manifest.monitor.key=="world_trends" && parsed.run_metrics.get("cached_publications").and_then(Value::as_object).is_some() {
        if let Some(hash)=parsed.run_metrics.get("full_checkpoint_sha256").and_then(Value::as_str) {
            if hash.len()!=64 || !hash.bytes().all(|b|b.is_ascii_hexdigit()){return Err("WORLD_DELTA_INVALID_HASH".into());}
            parsed.bundle_sha256=hash.to_owned();
        }
    }

    let conn = open_database(db_path)?;
    ingest(&conn, input_path, parsed)
}


fn validate_semantic_consistency(parsed: &ParsedBundle) -> Result<(), String> {
    let monitor_key = &parsed.manifest.monitor.key;
    let run_monitor = str_field(&parsed.run_metrics, "monitor_key")
        .ok_or("run_metrics.json: отсутствует monitor_key")?;
    if run_monitor != monitor_key {
        return Err(format!(
            "run_metrics.monitor_key={run_monitor} не совпадает с manifest.monitor.key={monitor_key}"
        ));
    }
    if let Some(version) = str_field(&parsed.run_metrics, "schema_version") {
        ensure_supported_contract(version)?;
    }
    for (index, metric) in parsed.source_metrics.iter().enumerate() {
        let metric_monitor = str_field(metric, "monitor_key")
            .ok_or_else(|| format!("source_metrics.jsonl, строка {}: отсутствует monitor_key", index + 1))?;
        if metric_monitor != monitor_key {
            return Err(format!(
                "source_metrics.jsonl, строка {}: monitor_key={} не совпадает с manifest.monitor.key={}",
                index + 1, metric_monitor, monitor_key
            ));
        }
        if let Some(version) = str_field(metric, "schema_version") {
            ensure_supported_contract(version)?;
        }
    }
    let document_ids: std::collections::HashSet<&str> = parsed.publications.iter().map(|item| item.document_id.as_str()).collect();
    for item in &parsed.full_texts {
        ensure_supported_contract(&item.schema_version)?;
        if item.monitor_key.as_str() != monitor_key.as_str() {
            return Err(format!("full_texts.jsonl: monitor_key={} не совпадает с manifest.monitor.key={}", item.monitor_key, monitor_key));
        }
        if !document_ids.contains(item.document_id.as_str()) {
            return Err(format!("full_texts.jsonl ссылается на отсутствующий document_id={}", item.document_id));
        }
        if item.text.trim().is_empty() {
            return Err(format!("full_texts.jsonl: пустой text для document_id={}", item.document_id));
        }
    }
    for item in &parsed.entities {
        ensure_supported_contract(&item.schema_version)?;
        if item.monitor_key.as_str() != monitor_key.as_str() {
            return Err(format!("entities.jsonl: monitor_key={} не совпадает с manifest.monitor.key={}", item.monitor_key, monitor_key));
        }
        if !document_ids.contains(item.document_id.as_str()) {
            return Err(format!("entities.jsonl ссылается на отсутствующий document_id={}", item.document_id));
        }
        if item.entity_type.trim().is_empty() || item.canonical_name.trim().is_empty() || item.normalized_name.trim().is_empty() {
            return Err(format!("entities.jsonl: неполная сущность {}", item.entity_id));
        }
    }
    Ok(())
}

fn parse_bundle(input_bytes: Vec<u8>) -> Result<ParsedBundle, String> {
    let mut outer = ZipArchive::new(Cursor::new(input_bytes.as_slice()))
        .map_err(|e| format!("Файл не является читаемым ZIP: {e}"))?;

    let direct = outer.file_names().any(|name| name.as_ref().map(|n| n.as_ref() == "manifest.json").unwrap_or(false));

    let (bundle_bytes, input_kind) = if direct {
        (input_bytes.clone(), "direct_bundle".to_string())
    } else {
        let mut candidates = Vec::new();
        for i in 0..outer.len() {
            let file = outer.by_index(i).map_err(|e| format!("Ошибка чтения ZIP: {e}"))?;
            let name = file.name().map_err(|e| format!("Ошибка имени файла ZIP: {e}"))?.to_string();
            if name.to_ascii_lowercase().ends_with(".zip") && name.contains("dashboard") {
                candidates.push(name);
            }
        }
        if candidates.len() != 1 {
            return Err(format!(
                "Не найден однозначный dashboard bundle внутри GitHub artifact (найдено вложенных dashboard ZIP: {}).",
                candidates.len()
            ));
        }
        let nested = read_zip_entry(&mut outer, &candidates[0])?;
        (nested, "github_artifact_wrapper".to_string())
    };

    let bundle_sha256 = hex::encode(Sha256::digest(&bundle_bytes));
    let mut archive = ZipArchive::new(Cursor::new(bundle_bytes))
        .map_err(|e| format!("Вложенный dashboard bundle повреждён: {e}"))?;

    let manifest_bytes = read_zip_entry(&mut archive, "manifest.json")?;
    let manifest_value: Value = serde_json::from_slice(&manifest_bytes)
        .map_err(|e| format!("manifest.json содержит некорректный JSON: {e}"))?;
    let manifest: Manifest = serde_json::from_value(manifest_value.clone())
        .map_err(|e| format!("manifest.json не соответствует ожидаемой структуре: {e}"))?;

    let publication_bytes = read_zip_entry(&mut archive, &manifest.files.publications)?;
    let source_metric_bytes = read_zip_entry(&mut archive, &manifest.files.source_metrics)?;
    let run_metric_bytes = read_zip_entry(&mut archive, &manifest.files.run_metrics)?;

    let publication_values = parse_jsonl(&manifest.files.publications, &publication_bytes)?;
    let publications = publication_values
        .iter()
        .cloned()
        .enumerate()
        .map(|(index, value)| {
            serde_json::from_value::<PublicationRecord>(value)
                .map_err(|e| format!("publications.jsonl, строка {}: {e}", index + 1))
        })
        .collect::<Result<Vec<_>, _>>()?;
    let source_metrics = parse_jsonl(&manifest.files.source_metrics, &source_metric_bytes)?;
    let run_metrics: Value = serde_json::from_slice(&run_metric_bytes)
        .map_err(|e| format!("run_metrics.json содержит некорректный JSON: {e}"))?;

    let full_texts = match manifest.files.full_texts.as_deref() {
        Some(name) => {
            let bytes = read_zip_entry(&mut archive, name)?;
            parse_jsonl(name, &bytes)?.into_iter().enumerate().map(|(index, value)| {
                serde_json::from_value::<FullTextRecord>(value)
                    .map_err(|e| format!("{name}, строка {}: {e}", index + 1))
            }).collect::<Result<Vec<_>, _>>()?
        }
        None => Vec::new(),
    };
    let entities = match manifest.files.entities.as_deref() {
        Some(name) => {
            let bytes = read_zip_entry(&mut archive, name)?;
            parse_jsonl(name, &bytes)?.into_iter().enumerate().map(|(index, value)| {
                serde_json::from_value::<EntityRecord>(value)
                    .map_err(|e| format!("{name}, строка {}: {e}", index + 1))
            }).collect::<Result<Vec<_>, _>>()?
        }
        None => Vec::new(),
    };

    let trends = match manifest.files.trends.as_deref() {
        Some(name) if manifest.monitor.key == "world_trends" => {
            let bytes = read_zip_entry(&mut archive, name)?;
            serde_json::from_slice::<Vec<Value>>(&bytes).map_err(|e| format!("Некорректный trends.json: {e}"))?
        }
        _ => Vec::new(),
    };
    Ok(ParsedBundle {
        input_kind,
        bundle_sha256,
        manifest_value,
        manifest,
        publication_values,
        publications,
        source_metrics,
        run_metrics,
        full_texts,
        entities,
        trends,
    })
}

fn read_zip_entry<R: Read + Seek>(archive: &mut ZipArchive<R>, name: &str) -> Result<Vec<u8>, String> {
    let mut file = archive
        .by_name(name)
        .map_err(|_| format!("В bundle отсутствует обязательный файл: {name}"))?;
    if file.size() > MAX_ENTRY_BYTES {
        return Err(format!("Файл {name} превышает допустимый размер"));
    }
    let mut bytes = Vec::with_capacity(file.size() as usize);
    file.read_to_end(&mut bytes)
        .map_err(|e| format!("Не удалось прочитать {name}: {e}"))?;
    Ok(bytes)
}

fn parse_jsonl(name: &str, bytes: &[u8]) -> Result<Vec<Value>, String> {
    let text = std::str::from_utf8(bytes)
        .map_err(|e| format!("{name} должен быть UTF-8: {e}"))?;
    let mut out = Vec::new();
    for (index, line) in text.lines().enumerate() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if trimmed.len() > MAX_JSONL_LINE_BYTES {
            return Err(format!("{name}, строка {} слишком велика", index + 1));
        }
        out.push(
            serde_json::from_str(trimmed)
                .map_err(|e| format!("{name}, строка {}: некорректный JSON: {e}", index + 1))?,
        );
    }
    Ok(out)
}

fn ensure_supported_contract(version: &str) -> Result<(), String> {
    let major = version
        .split('.')
        .next()
        .and_then(|part| part.parse::<u32>().ok())
        .ok_or_else(|| format!("Некорректная версия Dashboard Contract: {version}"))?;
    if major != 0 {
        return Err(format!("Неподдерживаемая major-версия Dashboard Contract: {version}"));
    }
    Ok(())
}

fn validate_json(label: &str, schema_text: &str, value: &Value) -> Result<(), String> {
    let schema: Value = serde_json::from_str(schema_text)
        .map_err(|e| format!("Встроенная JSON Schema повреждена: {e}"))?;
    let validator = validator_for(&schema)
        .map_err(|e| format!("Не удалось скомпилировать JSON Schema: {e}"))?;
    let errors: Vec<String> = validator
        .iter_errors(value)
        .take(5)
        .map(|error| error.to_string())
        .collect();
    if errors.is_empty() {
        Ok(())
    } else {
        Err(format!("{label} не прошёл JSON Schema validation: {}", errors.join("; ")))
    }
}

fn ingest(conn: &Connection, input_path: &Path, parsed: ParsedBundle) -> Result<ImportResult, String> {
    let tx = conn
        .unchecked_transaction()
        .map_err(|e| format!("Не удалось начать импорт: {e}"))?;

    let monitor_id = upsert_monitor(
        &tx,
        &parsed.manifest.monitor.key,
        &parsed.manifest.monitor.display_name,
    )?;
    let external_run_key = parsed.manifest.run.collector_run_id.as_ref()
        .filter(|v|!v.trim().is_empty())
        .map(|id|format!("collector:{}:{}",parsed.manifest.run.collector.as_deref().unwrap_or("api"),id))
        .or_else(||parsed
        .manifest
        .run
        .github_run_id
        .clone()
        .filter(|v| !v.trim().is_empty()))
        .unwrap_or_else(|| {
            format!(
                "run:{}:{}",
                parsed.manifest.run.run_number.map(|v| v.to_string()).unwrap_or_else(|| "none".into()),
                parsed.manifest.run.started_at.clone().unwrap_or_else(|| "none".into())
            )
        });

    if parsed.manifest.monitor.key=="world_trends" {
        if let Some(status)=parsed.run_metrics.get("budget_status"){crate::db::cache_world_status(&tx,status)?;}
    }
    if let Some((run_id, old_hash)) = existing_run(&tx, monitor_id, &external_run_key)? {
        let mut needs_text_repair=false;
        let mut needs_translation_repair=false;
        let mut needs_history_repair=false;
        let mut needs_lead_repair=false;
        if parsed.manifest.monitor.key=="world_trends" {
            if let Some(leads)=parsed.run_metrics.get("lead_translations_ru").and_then(Value::as_object){
                for (uid,row) in leads.iter().take(10000){
                    let current:Option<String>=tx.query_row("SELECT lt.source_sha256 FROM world_lead_translations lt JOIN documents d ON d.id=lt.document_id WHERE d.document_uid=?1",[uid],|r|r.get(0)).optional().map_err(|e|e.to_string())?;
                    if current.as_deref()!=row.get("source_sha256").and_then(Value::as_str){needs_lead_repair=true;break;}
                }
            }
            if let Some(invalid)=parsed.run_metrics.get("invalidated_trend_snapshots").and_then(Value::as_array){
                for row in invalid.iter().take(100){
                    if let (Some(number),Some(trend))=(row.get("run_number").and_then(Value::as_i64),row.get("trend_id").and_then(Value::as_str)){
                        let stale:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM world_trend_history WHERE trend_id=?1 AND snapshot_at IN (SELECT started_at FROM runs WHERE monitor_id=?2 AND run_number=?3 AND id<>?4))",params![trend,monitor_id,number,run_id],|r|r.get(0)).map_err(|e|e.to_string())?;
                        if stale{needs_history_repair=true;break;}
                    }
                }
            }
            if let Some(translations)=parsed.run_metrics.get("headline_translations_ru").and_then(Value::as_object){
                for original in translations.keys().take(15000){
                    let wanted=parsed.run_metrics.get("headline_translation_revisions").and_then(|v|v.get(original)).and_then(Value::as_i64).filter(|v|(1..=100).contains(v)).unwrap_or(1);
                    let current:i64=tx.query_row("SELECT COALESCE((SELECT revision FROM world_headline_translations WHERE original=?1),0)",[original],|r|r.get(0)).map_err(|e|e.to_string())?;
                    if wanted>current{needs_translation_repair=true;break;}
                }
            }
            for text in &parsed.full_texts {
                let stored:Option<String>=tx.query_row("SELECT full_text_sha256 FROM documents WHERE document_uid=?1 AND length(full_text)>0",[&text.document_id],|r|r.get(0)).optional().map_err(|e|e.to_string())?.flatten();
                if stored.as_deref()!=text.text_sha256.as_deref(){needs_text_repair=true;break;}
            }
        }
        if old_hash == parsed.bundle_sha256 && !needs_text_repair && !needs_translation_repair && !needs_history_repair && !needs_lead_repair {
            write_import_log(
                &tx,
                Some(run_id),
                input_path,
                "already_imported",
                "Bundle hash already present; no database rows changed.",
            )?;
            let result = build_result(&tx, &parsed, run_id, "already_imported")?;
            tx.commit().map_err(|e| format!("Не удалось завершить импорт: {e}"))?;
            return Ok(result);
        }
    }

    let existing = existing_run(&tx, monitor_id, &external_run_key)?;
    let status = if existing.is_some() { "replaced" } else { "imported" };
    let run_id = upsert_run(&tx, monitor_id, &external_run_key, &parsed)?;
    if status == "replaced" {
        tx.execute("DELETE FROM run_items WHERE run_id=?1", params![run_id])
            .map_err(|e| format!("Не удалось очистить старые run_items: {e}"))?;
        tx.execute("DELETE FROM source_run_metrics WHERE run_id=?1", params![run_id])
            .map_err(|e| format!("Не удалось очистить старые source metrics: {e}"))?;
    }

    let source_ids = ingest_sources(&tx, run_id, &parsed.manifest.monitor.key, &parsed.source_metrics)?;
    let document_ids = ingest_publications(
        &tx,
        monitor_id,
        run_id,
        &parsed.manifest.monitor.key,
        parsed.manifest.run.started_at.as_deref(),
        &source_ids,
        &parsed.publications,
    )?;
    if parsed.manifest.monitor.key == "world_trends" {
        ingest_world_trends(&tx, run_id, &parsed, &document_ids)?;
        if parsed.run_metrics.get("quality_revision").and_then(Value::as_i64).unwrap_or(0)>=2 {
            if let Some(invalid)=parsed.run_metrics.get("invalidated_trend_snapshots").and_then(Value::as_array) {
                for row in invalid.iter().take(100) {
                    if let (Some(number),Some(trend))=(row.get("run_number").and_then(Value::as_i64),row.get("trend_id").and_then(Value::as_str)) {
                        if trend.starts_with("wt:") {
                            tx.execute("DELETE FROM world_trend_snapshots WHERE trend_id=?1 AND run_id IN (SELECT id FROM runs WHERE monitor_id=?2 AND run_number=?3 AND id<>?4)",params![trend,monitor_id,number,run_id]).map_err(|e|e.to_string())?;
                            tx.execute("DELETE FROM world_trend_history WHERE trend_id=?1 AND snapshot_at IN (SELECT started_at FROM runs WHERE monitor_id=?2 AND run_number=?3 AND id<>?4)",params![trend,monitor_id,number,run_id]).map_err(|e|e.to_string())?;
                        }
                    }
                }
            }
            tx.execute("UPDATE documents SET preview_image_url=NULL WHERE id IN (SELECT document_id FROM monitor_items WHERE monitor_id=?1) AND (lower(preview_image_url) LIKE '%the-ap-default-image%' OR lower(preview_image_url) LIKE '%ap-default-image%' OR lower(preview_image_url) LIKE '%apnews-logo%')",params![monitor_id]).map_err(|e|e.to_string())?;
        }
        if let Some(translations) = parsed.run_metrics.get("headline_translations_ru").and_then(Value::as_object) {
            let mut insert = tx.prepare("INSERT INTO world_headline_translations(original,translated,revision) VALUES(?1,?2,?3) ON CONFLICT(original) DO UPDATE SET translated=excluded.translated,revision=excluded.revision WHERE excluded.revision>=world_headline_translations.revision").map_err(|e|e.to_string())?;
            for (original, value) in translations.iter().take(15000) {
                if let Some(translated) = value.as_str() {
                    if !original.trim().is_empty() && original.chars().count() <= 350 && translated.chars().count() <= 700 && translated.chars().any(|c| matches!(c, 'А'..='я' | 'Ё' | 'ё')) {
                        let revision=parsed.run_metrics.get("headline_translation_revisions").and_then(|v|v.get(original)).and_then(Value::as_i64).filter(|v|(1..=100).contains(v)).unwrap_or(1);
                        insert.execute(params![original,translated,revision]).map_err(|e|e.to_string())?;
                    }
                }
            }
        }
    }
    if parsed.manifest.monitor.key=="world_trends" {
        ingest_world_leads(&tx,&parsed,&document_ids)?;
    }
    if parsed.manifest.files.full_texts.is_some() {
        ingest_full_texts(&tx, &parsed.full_texts, &document_ids)?;
    }
    if parsed.manifest.files.entities.is_some() {
        ingest_entities(&tx, &parsed.publications, &parsed.entities, &document_ids)?;
    }
    if parsed.manifest.monitor.key=="world_trends" && parsed.manifest.run.dry_run!=Some(true) {
        maintain_world_archive(&tx,&parsed,&document_ids)?;
    }
    if parsed.input_kind == "collector-json" {
        if let Some(withdrawn) = parsed.run_metrics["withdrawn_document_ids"].as_array() {
            let mut remove_orphan = tx.prepare(
                r#"DELETE FROM monitor_items
                   WHERE monitor_id = ?1
                     AND document_id = (SELECT id FROM documents WHERE document_uid = ?2)
                     AND json_extract(raw_json, '$.provenance.report') = 'L-News-Assistant'
                     AND NOT EXISTS (SELECT 1 FROM run_items WHERE monitor_item_id = monitor_items.id)"#,
            ).map_err(|e| format!("Не удалось подготовить отзыв карточек помощника: {e}"))?;
            for uid in withdrawn.iter().filter_map(Value::as_str) {
                remove_orphan.execute(params![monitor_id, uid])
                    .map_err(|e| format!("Не удалось отозвать карточку помощника: {e}"))?;
            }
        }
    }

    write_import_log(
        &tx,
        Some(run_id),
        input_path,
        status,
        &format!("Imported dashboard contract {}", parsed.manifest.dashboard_contract_version),
    )?;
    let result = build_result(&tx, &parsed, run_id, status)?;
    tx.commit().map_err(|e| format!("Не удалось завершить импорт: {e}"))?;
    Ok(result)
}

fn upsert_monitor(tx: &Transaction<'_>, key: &str, display_name: &str) -> Result<i64, String> {
    tx.execute(
        r#"INSERT INTO monitors(monitor_key, display_name)
           VALUES (?1, ?2)
           ON CONFLICT(monitor_key) DO UPDATE SET display_name=excluded.display_name"#,
        params![key, display_name],
    )
    .map_err(|e| format!("Не удалось записать monitor: {e}"))?;
    tx.query_row("SELECT id FROM monitors WHERE monitor_key=?1", params![key], |row| row.get(0))
        .map_err(|e| format!("Не удалось найти monitor после записи: {e}"))
}

fn upsert_run(
    tx: &Transaction<'_>,
    monitor_id: i64,
    external_run_key: &str,
    parsed: &ParsedBundle,
) -> Result<i64, String> {
    let manifest_json = serde_json::to_string(&parsed.manifest_value).map_err(|e| e.to_string())?;
    let metrics_json = serde_json::to_string(&parsed.run_metrics).map_err(|e| e.to_string())?;
    let dry_run = parsed.manifest.run.dry_run.map(|v| if v { 1_i64 } else { 0_i64 });
    tx.execute(
        r#"
        INSERT INTO runs(
            monitor_id, external_run_key, external_run_id, run_number, build_sha,
            started_at, lookback_hours, dry_run, contract_version, bundle_sha256,
            manifest_json, run_metrics_json, imported_at
        ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,CURRENT_TIMESTAMP)
        ON CONFLICT(monitor_id, external_run_key) DO UPDATE SET
            external_run_id=excluded.external_run_id,
            run_number=excluded.run_number,
            build_sha=excluded.build_sha,
            started_at=excluded.started_at,
            lookback_hours=excluded.lookback_hours,
            dry_run=excluded.dry_run,
            contract_version=excluded.contract_version,
            bundle_sha256=excluded.bundle_sha256,
            manifest_json=excluded.manifest_json,
            run_metrics_json=excluded.run_metrics_json,
            imported_at=CURRENT_TIMESTAMP
        "#,
        params![
            monitor_id,
            external_run_key,
            parsed.manifest.run.github_run_id,
            parsed.manifest.run.run_number,
            parsed.manifest.run.github_sha,
            parsed.manifest.run.started_at,
            parsed.manifest.run.lookback_hours,
            dry_run,
            parsed.manifest.dashboard_contract_version,
            parsed.bundle_sha256,
            manifest_json,
            metrics_json,
        ],
    )
    .map_err(|e| format!("Не удалось записать run: {e}"))?;
    tx.query_row(
        "SELECT id FROM runs WHERE monitor_id=?1 AND external_run_key=?2",
        params![monitor_id, external_run_key],
        |row| row.get(0),
    )
    .map_err(|e| format!("Не удалось найти run после записи: {e}"))
}

fn ingest_world_leads(tx:&Transaction<'_>,parsed:&ParsedBundle,documents:&HashMap<String,i64>)->Result<(),String>{
    if let Some(rows)=parsed.run_metrics.get("lead_translations_ru").and_then(Value::as_object){
        if rows.len()>10000{return Err("WORLD_LEAD_LIMIT".into());}
        for (uid,row) in rows {
            let publication=parsed.publications.iter().find(|p|&p.document_id==uid).ok_or("WORLD_LEAD_DOCUMENT")?;
            let original=str_field(row,"original").ok_or("WORLD_LEAD_ORIGINAL")?;
            let ru=str_field(row,"translated").ok_or("WORLD_LEAD_TRANSLATED")?;
            let hash=str_field(row,"source_sha256").ok_or("WORLD_LEAD_HASH")?;
            let revision=row.get("revision").and_then(Value::as_i64).filter(|v|(1..=100).contains(v)).ok_or("WORLD_LEAD_REVISION")?;
            if publication.publication.excerpt.as_deref()!=Some(original)||ru.chars().count()>5000||!ru.chars().any(|c|matches!(c,'А'..='я'|'Ё'|'ё')) {return Err("WORLD_LEAD_SOURCE_MISMATCH".into());}
            let expected=hex::encode(Sha256::digest(format!("{}\0{}",publication.publication.title,original).as_bytes()));
            if expected!=hash{return Err("WORLD_LEAD_HASH_MISMATCH".into());}
            let doc=*documents.get(uid).ok_or("WORLD_LEAD_MAPPING")?;
            tx.execute("INSERT INTO world_lead_translations(document_id,original_title,original,translated,source_sha256,revision) VALUES(?1,?2,?3,?4,?5,?6) ON CONFLICT(document_id) DO UPDATE SET original_title=excluded.original_title,original=excluded.original,translated=excluded.translated,source_sha256=excluded.source_sha256,revision=excluded.revision WHERE excluded.revision>=world_lead_translations.revision",params![doc,publication.publication.title,original,ru,hash,revision]).map_err(|e|e.to_string())?;
        }
    }
    Ok(())
}

fn maintain_world_archive(tx:&Transaction<'_>, parsed:&ParsedBundle, documents:&HashMap<String,i64>)->Result<(),String>{
    // Seed every historical participant before deleting any raw-feed cards.
    tx.execute_batch(r#"
        INSERT INTO world_published_documents(document_id,first_selected_at,last_selected_at)
        SELECT CAST(j.value AS INTEGER),MIN(r.started_at),MAX(r.started_at)
        FROM world_trend_snapshots t JOIN runs r ON r.id=t.run_id JOIN monitors m ON m.id=r.monitor_id,
             json_each(t.document_ids_json) j
        WHERE m.monitor_key='world_trends' AND r.dry_run=0
        GROUP BY CAST(j.value AS INTEGER)
        ON CONFLICT(document_id) DO UPDATE SET
          first_selected_at=MIN(first_selected_at,excluded.first_selected_at),
          last_selected_at=MAX(last_selected_at,excluded.last_selected_at);
    "#).map_err(|e|e.to_string())?;
    if let Some(history)=parsed.run_metrics.get("published_trend_history").and_then(Value::as_array){
        if history.len()>1500 {return Err("WORLD_HISTORY_LIMIT".into());}
        for row in history {
            let at=str_field(row,"at").ok_or("WORLD_HISTORY_DATE")?;
            let valid:bool=tx.query_row("SELECT datetime(?1) IS NOT NULL AND datetime(?1)<=datetime('now','+5 minutes')",[at],|r|r.get(0)).map_err(|e|e.to_string())?;
            if !valid{return Err("WORLD_HISTORY_DATE".into());}
            let trend=&row["trend"];
            let id=str_field(trend,"id").filter(|s|s.len()<=200).ok_or("WORLD_HISTORY_ID")?;
            let members=trend.get("articles").and_then(Value::as_array).filter(|a|(3..=6).contains(&a.len())).ok_or("WORLD_HISTORY_MEMBERS")?;
            let count=int_field(trend,"source_count").filter(|v|*v>=3&&*v<=30).ok_or("WORLD_HISTORY_COVERAGE")?;
            let mut ids=Vec::new();let mut newsrooms=std::collections::HashSet::new();
            for member in members {
                let uid=format!("wt-doc:{}",str_field(member,"id").ok_or("WORLD_HISTORY_MEMBER_ID")?);
                let source=str_field(member,"source_id").ok_or("WORLD_HISTORY_SOURCE")?;
                if !newsrooms.insert(source){return Err("WORLD_HISTORY_DUPLICATE_SOURCE".into());}
                let publication=parsed.publications.iter().find(|p|p.document_id==uid).ok_or("WORLD_HISTORY_MISSING_DOCUMENT")?;
                let expected=parsed.source_metrics.iter().find(|s|str_field(s,"source_id")==Some(source)).and_then(|s|str_field(s,"source"));
                if expected!=Some(publication.source.name.as_str())||str_field(member,"url")!=Some(publication.publication.url.as_str()) {return Err("WORLD_HISTORY_SOURCE_MISMATCH".into());}
                let document=*documents.get(&uid).ok_or("WORLD_HISTORY_MAPPING")?;
                ids.push(document);
                tx.execute("INSERT INTO world_published_documents(document_id,first_selected_at,last_selected_at) VALUES(?1,?2,?2) ON CONFLICT(document_id) DO UPDATE SET first_selected_at=MIN(first_selected_at,excluded.first_selected_at),last_selected_at=MAX(last_selected_at,excluded.last_selected_at)",params![document,at]).map_err(|e|e.to_string())?;
            }
            if count<newsrooms.len() as i64{return Err("WORLD_HISTORY_COVERAGE".into());}
            if let Some(coverage)=trend.get("coverage").and_then(Value::as_array){
                let actual:std::collections::HashSet<&str>=coverage.iter().filter_map(|v|str_field(v,"source_id")).collect();
                if actual.len()!=count as usize||!actual.is_superset(&newsrooms){return Err("WORLD_HISTORY_COVERAGE".into());}
            }
            tx.execute("INSERT INTO world_trend_history(trend_id,snapshot_at,title,summary,source_count,score,document_ids_json) VALUES(?1,?2,?3,?4,?5,?6,?7) ON CONFLICT(trend_id,snapshot_at) DO UPDATE SET title=excluded.title,summary=excluded.summary,source_count=excluded.source_count,score=excluded.score,document_ids_json=excluded.document_ids_json",
                params![id,at,str_field(trend,"title").ok_or("WORLD_HISTORY_TITLE")?,str_field(trend,"summary").ok_or("WORLD_HISTORY_SUMMARY")?,count,trend.get("score").and_then(Value::as_f64).unwrap_or(0.0),serde_json::to_string(&ids).map_err(|e|e.to_string())?]).map_err(|e|e.to_string())?;
        }
    }
    tx.execute_batch(r#"
        INSERT INTO world_publication_ledger(document_uid,source_id,published_at,first_observed_at)
        SELECT d.document_uid,d.source_id,d.published_at,d.first_seen_at FROM documents d JOIN world_published_documents p ON p.document_id=d.id WHERE d.source_id IS NOT NULL
        ON CONFLICT(document_uid) DO UPDATE SET published_at=COALESCE(excluded.published_at,world_publication_ledger.published_at),first_observed_at=COALESCE(world_publication_ledger.first_observed_at,excluded.first_observed_at);
    "#).map_err(|e|e.to_string())?;
    if parsed.run_metrics.get("publication_policy").and_then(Value::as_str)==Some("published_trend_members") {
        tx.execute("INSERT INTO app_settings(key,value) VALUES('world_trends.archive_policy.v1','selected') ON CONFLICT(key) DO UPDATE SET value='selected'",[]).map_err(|e|e.to_string())?;
        if let Some(membership)=parsed.run_metrics.get("selected_membership").and_then(Value::as_object){
            if membership.len()>10000{return Err("WORLD_MEMBERSHIP_LIMIT".into());}
            for (uid,row) in membership {
                let doc=*documents.get(uid).ok_or("WORLD_MEMBERSHIP_DOCUMENT")?;
                let publication=parsed.publications.iter().find(|p|&p.document_id==uid).ok_or("WORLD_MEMBERSHIP_DOCUMENT")?;
                if publication.provenance.as_ref().and_then(|p|p.get("published_trend_member")).and_then(Value::as_bool)!=Some(true){return Err("WORLD_MEMBERSHIP_PROVENANCE".into());}
                let first=str_field(row,"first_selected_at").ok_or("WORLD_MEMBERSHIP_DATE")?;
                let last=str_field(row,"last_selected_at").ok_or("WORLD_MEMBERSHIP_DATE")?;
                let valid:bool=tx.query_row("SELECT datetime(?1) IS NOT NULL AND datetime(?2) IS NOT NULL AND datetime(?1)<=datetime(?2) AND datetime(?2)<=datetime('now','+5 minutes')",params![first,last],|r|r.get(0)).map_err(|e|e.to_string())?;
                if !valid{return Err("WORLD_MEMBERSHIP_DATE".into());}
                tx.execute("INSERT INTO world_published_documents(document_id,first_selected_at,last_selected_at) VALUES(?1,?2,?3) ON CONFLICT(document_id) DO UPDATE SET first_selected_at=MIN(first_selected_at,excluded.first_selected_at),last_selected_at=MAX(last_selected_at,excluded.last_selected_at)",params![doc,first,last]).map_err(|e|e.to_string())?;
            }
            tx.execute("INSERT INTO world_publication_ledger(document_uid,source_id,published_at,first_observed_at) SELECT d.document_uid,d.source_id,d.published_at,d.first_seen_at FROM documents d JOIN world_published_documents p ON p.document_id=d.id WHERE d.source_id IS NOT NULL ON CONFLICT(document_uid) DO UPDATE SET published_at=COALESCE(excluded.published_at,world_publication_ledger.published_at),first_observed_at=COALESCE(world_publication_ledger.first_observed_at,excluded.first_observed_at)",[]).map_err(|e|e.to_string())?;
        }
    }
    let enabled:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM app_settings WHERE key='world_trends.archive_policy.v1')",[],|r|r.get(0)).map_err(|e|e.to_string())?;
    if !enabled{return Ok(());}
    // Published documents and their original texts/history have no expiry.
    // The collector's 14-day window is only a delivery buffer on GitHub.
    // Also protect drafts, past operator selections and manual text.
    tx.execute_batch(r#"
        INSERT OR IGNORE INTO world_document_pins(document_uid)
        SELECT json_extract(j.value,'$.documentUid') FROM app_settings a,
          json_each(CASE WHEN a.key='report.workspace.world_trends.v1' AND json_valid(a.value) THEN json_extract(a.value,'$.items') ELSE '[]' END) j
        WHERE json_extract(j.value,'$.documentUid') IS NOT NULL;
        INSERT OR IGNORE INTO world_document_pins(document_uid)
        SELECT document_uid FROM moderation_flags WHERE monitor_key='world_trends'
        UNION SELECT document_uid FROM moderation_exclusions WHERE monitor_key='world_trends'
        UNION SELECT d.document_uid FROM documents d JOIN monitor_items mi ON mi.document_id=d.id JOIN monitors m ON m.id=mi.monitor_id
          WHERE m.monitor_key='world_trends' AND (LOWER(COALESCE(d.full_text_transport,'')) LIKE '%manual%' OR LOWER(COALESCE(d.full_text_extraction_strategy,'')) LIKE '%manual%');
        CREATE TEMP TABLE IF NOT EXISTS world_cleanup_documents(id INTEGER PRIMARY KEY);
        DELETE FROM world_cleanup_documents;
        INSERT INTO world_cleanup_documents(id)
        SELECT d.id FROM documents d JOIN monitor_items mi ON mi.document_id=d.id JOIN monitors m ON m.id=mi.monitor_id
        LEFT JOIN world_published_documents p ON p.document_id=d.id
        WHERE m.monitor_key='world_trends' AND p.document_id IS NULL
          AND NOT EXISTS(SELECT 1 FROM world_document_pins pin WHERE pin.document_uid=d.document_uid);
        DELETE FROM monitor_items WHERE monitor_id=(SELECT id FROM monitors WHERE monitor_key='world_trends') AND document_id IN (SELECT id FROM world_cleanup_documents);
        DELETE FROM documents WHERE id IN (SELECT id FROM world_cleanup_documents) AND NOT EXISTS(SELECT 1 FROM monitor_items mi WHERE mi.document_id=documents.id);
        DELETE FROM events WHERE monitor_id=(SELECT id FROM monitors WHERE monitor_key='world_trends') AND NOT EXISTS(SELECT 1 FROM event_items ei WHERE ei.event_id=events.id);
        DELETE FROM world_headline_translations WHERE NOT EXISTS(SELECT 1 FROM documents d JOIN monitor_items mi ON mi.document_id=d.id JOIN monitors m ON m.id=mi.monitor_id WHERE m.monitor_key='world_trends' AND d.title=world_headline_translations.original);
        UPDATE runs SET run_metrics_json=json_remove(run_metrics_json,'$.headline_translations_ru','$.headline_translation_revisions','$.lead_translations_ru','$.selected_membership','$.published_trend_history','$.cached_publications')
          WHERE monitor_id=(SELECT id FROM monitors WHERE monitor_key='world_trends') AND json_valid(run_metrics_json);
        DELETE FROM world_cleanup_documents;
    "#).map_err(|e|format!("WORLD_ARCHIVE_CLEANUP: {e}"))?;
    Ok(())
}

fn ingest_world_trends(
    tx: &Transaction<'_>, run_id: i64, parsed: &ParsedBundle,
    document_ids: &HashMap<String, i64>,
) -> Result<(), String> {
    use std::collections::HashSet;
    if parsed.trends.len() > 12 { return Err("В пакете больше 12 трендов".into()); }
    let catalog: HashSet<&str> = parsed.source_metrics.iter()
        .filter_map(|s| str_field(s, "source_id")).collect();
    let mut trend_ids = HashSet::new();
    let mut used_documents = HashSet::new();
    tx.execute("DELETE FROM world_trend_snapshots WHERE run_id=?1", params![run_id]).map_err(|e|e.to_string())?;
    for trend in &parsed.trends {
        let id = str_field(trend, "id").filter(|s| !s.is_empty() && s.len() <= 200).ok_or("У тренда нет идентификатора")?;
        if !trend_ids.insert(id) { return Err("Повтор идентификатора тренда".into()); }
        let title = str_field(trend, "title").filter(|s|!s.trim().is_empty() && s.len() <= 4000).ok_or("У тренда нет заголовка")?;
        let summary = str_field(trend, "summary").filter(|s|s.len() <= 12000).ok_or("У тренда нет сводки")?;
        let count = int_field(trend, "source_count").filter(|n|*n >= 3 && *n <= 30).ok_or("Тренд не подтверждён тремя редакциями")?;
        let members = trend.get("articles").and_then(Value::as_array).filter(|a|(3..=6).contains(&a.len())).ok_or("Неверный состав тренда")?;
        let mut ids = Vec::new();
        let mut publishers = HashSet::new();
        for article in members {
            let article_id = str_field(article, "id").ok_or("У участника тренда нет идентификатора")?;
            let source_id = str_field(article, "source_id").ok_or("У участника тренда нет редакции")?;
            if !catalog.contains(source_id) || !publishers.insert(source_id) { return Err("Неизвестная или повторная редакция в тренде".into()); }
            let uid = format!("wt-doc:{article_id}");
            let publication = parsed.publications.iter().find(|p|p.document_id == uid).ok_or("Тренд ссылается на отсутствующую публикацию")?;
            let catalog_name = parsed.source_metrics.iter().find(|s|str_field(s,"source_id")==Some(source_id)).and_then(|s|str_field(s,"source"));
            if catalog_name != Some(publication.source.name.as_str()) || str_field(article,"url") != Some(publication.publication.url.as_str()) {
                return Err("Редакция или URL тренда не совпадают с публикацией".into());
            }
            let db_id = *document_ids.get(&uid).ok_or("Публикация тренда не импортирована")?;
            if !used_documents.insert(db_id) { return Err("Публикация включена в несколько трендов".into()); }
            ids.push(db_id);
        }
        let coverage: HashSet<&str> = trend.get("coverage").and_then(Value::as_array).into_iter().flatten()
            .filter_map(|row|str_field(row,"source_id")).collect();
        if count < publishers.len() as i64 || (!coverage.is_empty() &&
            (coverage.len() as i64 != count || !coverage.is_superset(&publishers) || !coverage.is_subset(&catalog))) {
            return Err("Неверный счётчик редакций тренда".into());
        }
        if coverage.is_empty() && count != publishers.len() as i64 { return Err("Нет подтверждения охвата тренда".into()); }
        tx.execute("INSERT INTO world_trend_snapshots(run_id,trend_id,title,summary,source_count,score,document_ids_json) VALUES(?1,?2,?3,?4,?5,?6,?7)",
            params![run_id,id,title,summary,count,trend.get("score").and_then(Value::as_f64).unwrap_or(0.0),serde_json::to_string(&ids).map_err(|e|e.to_string())?])
            .map_err(|e|e.to_string())?;
    }
    Ok(())
}

fn ingest_sources(
    tx: &Transaction<'_>,
    run_id: i64,
    monitor_key: &str,
    metrics: &[Value],
) -> Result<HashMap<String, i64>, String> {
    let mut by_name = HashMap::new();
    for metric in metrics {
        let name = str_field(metric, "source").ok_or("source_metrics: отсутствует source")?;
        let domain = str_field(metric, "domain");
        let generated_uid = source_uid(name, domain);
        let uid = if monitor_key=="lukashenko" || monitor_key=="world_trends" {
            let normalized_domain=domain.unwrap_or("").trim().to_lowercase().trim_start_matches("www.").to_string();
            if normalized_domain.is_empty(){generated_uid}else{
                tx.query_row("SELECT source_uid FROM sources WHERE LOWER(CASE WHEN domain LIKE 'www.%' THEN substr(domain,5) ELSE domain END)=?1 ORDER BY id LIMIT 1",params![normalized_domain],|r|r.get::<_,String>(0)).optional().map_err(|e|e.to_string())?.unwrap_or(generated_uid)
            }
        }else{generated_uid};
        tx.execute(
            r#"
            INSERT INTO sources(source_uid, canonical_name, domain, source_type, configured_region, configured_locality, priority)
            VALUES (?1,?2,?3,?4,?5,?6,?7)
            ON CONFLICT(source_uid) DO UPDATE SET
                canonical_name=excluded.canonical_name,
                domain=COALESCE(excluded.domain, sources.domain),
                source_type=COALESCE(excluded.source_type, sources.source_type),
                configured_region=COALESCE(excluded.configured_region, sources.configured_region),
                configured_locality=COALESCE(excluded.configured_locality, sources.configured_locality),
                priority=COALESCE(excluded.priority, sources.priority)
            "#,
            params![
                uid,
                name,
                domain,
                str_field(metric, "source_type"),
                str_field(metric, "source_region"),
                str_field(metric, "source_locality"),
                str_field(metric, "priority"),
            ],
        )
        .map_err(|e| format!("Не удалось записать источник {name}: {e}"))?;
        let source_id: i64 = tx
            .query_row("SELECT id FROM sources WHERE source_uid=?1", params![uid], |row| row.get(0))
            .map_err(|e| format!("Не удалось найти источник {name}: {e}"))?;
        by_name.insert(name.to_lowercase(), source_id);

        tx.execute(
            r#"
            INSERT INTO source_run_metrics(
                run_id, source_id, selected_candidates, clipped_candidates, processed, fetch_ok,
                relevance_passed, relevance_rejected, included, event_geo_resolved,
                event_signature_ready, endpoint_total, endpoint_ok, endpoint_failed,
                access_status, admission_status, blind_zone_status, results, error, metrics_json
            ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20)
            ON CONFLICT(run_id, source_id) DO UPDATE SET
                selected_candidates=excluded.selected_candidates,
                clipped_candidates=excluded.clipped_candidates,
                processed=excluded.processed,
                fetch_ok=excluded.fetch_ok,
                relevance_passed=excluded.relevance_passed,
                relevance_rejected=excluded.relevance_rejected,
                included=excluded.included,
                event_geo_resolved=excluded.event_geo_resolved,
                event_signature_ready=excluded.event_signature_ready,
                endpoint_total=excluded.endpoint_total,
                endpoint_ok=excluded.endpoint_ok,
                endpoint_failed=excluded.endpoint_failed,
                access_status=excluded.access_status,
                admission_status=excluded.admission_status,
                blind_zone_status=excluded.blind_zone_status,
                results=excluded.results,
                error=excluded.error,
                metrics_json=excluded.metrics_json
            "#,
            params![
                run_id,
                source_id,
                int_field(metric, "selected_candidates"),
                int_field(metric, "clipped_candidates"),
                int_field(metric, "processed"),
                int_field(metric, "fetch_ok"),
                int_field(metric, "relevance_passed"),
                int_field(metric, "relevance_rejected"),
                int_field(metric, "included"),
                int_field(metric, "event_geo_resolved"),
                int_field(metric, "event_signature_ready"),
                int_field(metric, "endpoint_total"),
                int_field(metric, "endpoint_ok"),
                int_field(metric, "endpoint_failed"),
                str_field(metric, "access_status"),
                str_field(metric, "admission_status"),
                str_field(metric, "blind_zone_status"),
                int_field(metric, "results"),
                str_field(metric, "error"),
                serde_json::to_string(metric).map_err(|e| e.to_string())?,
            ],
        )
        .map_err(|e| format!("Не удалось записать coverage для {name}: {e}"))?;
    }
    let _ = monitor_key;
    Ok(by_name)
}

#[allow(clippy::too_many_arguments)]
fn ingest_publications(
    tx: &Transaction<'_>,
    monitor_id: i64,
    run_id: i64,
    monitor_key: &str,
    observed_at: Option<&str>,
    source_ids: &HashMap<String, i64>,
    publications: &[PublicationRecord],
) -> Result<HashMap<String, i64>, String> {
    let mut document_ids = HashMap::new();
    for item in publications {
        if item.monitor_key != monitor_key {
            return Err(format!("monitor_key публикации {} не совпадает с manifest", item.document_id));
        }
        ensure_supported_contract(&item.schema_version)?;
        let source_id = match source_ids.get(&item.source.name.to_lowercase()).copied() {
            Some(id) => id,
            None => upsert_fallback_source(tx, &item.source)?,
        };
        let seen = observed_at.or(item.publication.published_at.as_deref());

        let mut aliases=vec![item.publication.normalized_url.clone(),item.publication.url.clone()];
        if let Some(values)=item.provenance.as_ref().and_then(|v|v.get("url_aliases")).and_then(Value::as_array){
            aliases.extend(values.iter().filter_map(Value::as_str).map(str::to_string));
        }
        if monitor_key == "lukashenko" {
            aliases.extend(crate::identity::l_monitor_aliases(&aliases));
        }
        let existing_by_url=crate::identity::find_document(tx,&item.document_id,&aliases)?;

        let document_db_id = if let Some(existing_id) = existing_by_url {
            tx.execute(
                r#"
                UPDATE documents SET
                    source_id=?2,
                    url=?3,
                    published_at=CASE
                        WHEN ?4 IS NULL OR TRIM(?4)='' THEN published_at
                        WHEN published_at IS NULL OR TRIM(published_at)='' THEN ?4
                        WHEN datetime(?4) < datetime(published_at) THEN ?4
                        ELSE published_at
                    END,
                    language=COALESCE(?5, language),
                    title=?6,
                    title_generated=?7,
                    excerpt=COALESCE(?8, excerpt),
                    text_length=COALESCE(?9, text_length),
                    preview_image_url=COALESCE(?10, preview_image_url),
                    last_seen_at=COALESCE(?11, last_seen_at)
                WHERE id=?1
                "#,
                params![
                    existing_id,
                    source_id,
                    item.publication.url,
                    item.publication.published_at,
                    item.source.language,
                    item.publication.title,
                    if item.publication.title_generated { 1_i64 } else { 0_i64 },
                    item.publication.excerpt,
                    item.publication.text_length,
                    item.publication.preview_image_url,
                    seen,
                ],
            )
            .map_err(|e| format!("Не удалось обновить document по normalized_url {}: {e}", item.publication.normalized_url))?;
            existing_id
        } else {
            tx.execute(
                r#"
                INSERT INTO documents(
                    document_uid, source_id, url, normalized_url, published_at, language, title,
                    title_generated, excerpt, text_length, preview_image_url, first_seen_at, last_seen_at
                ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?12)
                ON CONFLICT(document_uid) DO UPDATE SET
                    source_id=excluded.source_id,
                    url=excluded.url,
                    normalized_url=excluded.normalized_url,
                    published_at=CASE
                        WHEN excluded.published_at IS NULL OR TRIM(excluded.published_at)='' THEN documents.published_at
                        WHEN documents.published_at IS NULL OR TRIM(documents.published_at)='' THEN excluded.published_at
                        WHEN datetime(excluded.published_at) < datetime(documents.published_at) THEN excluded.published_at
                        ELSE documents.published_at
                    END,
                    language=COALESCE(excluded.language, documents.language),
                    title=excluded.title,
                    title_generated=excluded.title_generated,
                    excerpt=COALESCE(excluded.excerpt, documents.excerpt),
                    text_length=COALESCE(excluded.text_length, documents.text_length),
                    preview_image_url=COALESCE(excluded.preview_image_url, documents.preview_image_url),
                    last_seen_at=COALESCE(excluded.last_seen_at, documents.last_seen_at)
                "#,
                params![
                    item.document_id,
                    source_id,
                    item.publication.url,
                    item.publication.normalized_url,
                    item.publication.published_at,
                    item.source.language,
                    item.publication.title,
                    if item.publication.title_generated { 1_i64 } else { 0_i64 },
                    item.publication.excerpt,
                    item.publication.text_length,
                    item.publication.preview_image_url,
                    seen,
                ],
            )
            .map_err(|e| format!("Не удалось записать document {}: {e}", item.document_id))?;
            tx.query_row(
                "SELECT id FROM documents WHERE document_uid=?1",
                params![item.document_id],
                |row| row.get(0),
            )
            .map_err(|e| format!("Не удалось найти document {}: {e}", item.document_id))?
        };
        document_ids.insert(item.document_id.clone(), document_db_id);

        crate::identity::register(tx,document_db_id,&item.document_id,&aliases)?;
        let stable_document_uid:String=tx.query_row("SELECT document_uid FROM documents WHERE id=?1",params![document_db_id],|r|r.get(0)).map_err(|e|e.to_string())?;
        let existing_item:Option<(String,String)>=tx.query_row("SELECT monitor_item_uid,raw_json FROM monitor_items WHERE monitor_id=?1 AND document_id=?2",params![monitor_id,document_db_id],|r|Ok((r.get(0)?,r.get(1)?))).optional().map_err(|e|e.to_string())?;
        let stable_item_uid=existing_item.as_ref().map(|v|v.0.clone()).unwrap_or_else(||format!("item_{}_{}",monitor_key,stable_document_uid));
        let mut raw=serde_json::to_value(item).map_err(|e|e.to_string())?;
        raw["document_id"]=Value::String(stable_document_uid);
        raw["monitor_item_id"]=Value::String(stable_item_uid.clone());
        let mut origins=Vec::new();
        if let Some((_,old))=&existing_item{if let Ok(v)=serde_json::from_str::<Value>(old){
            if let Some(values)=v.pointer("/provenance/collectors").and_then(Value::as_array){origins.extend(values.iter().filter_map(Value::as_str).map(str::to_string));}
            if let Some(report)=v.pointer("/provenance/report").and_then(Value::as_str){origins.push(report.to_string());}
        }}
        if let Some(report)=raw.pointer("/provenance/report").and_then(Value::as_str){origins.push(report.to_string());}
        origins.sort();origins.dedup();
        if !raw["provenance"].is_object(){raw["provenance"]=serde_json::json!({});}
        raw["provenance"]["collectors"]=serde_json::json!(origins);
        let raw_json=serde_json::to_string(&raw).map_err(|e|e.to_string())?;

        tx.execute(
            r#"
            INSERT INTO monitor_items(
                monitor_item_uid, monitor_id, document_id, category, subcategory, signal_type,
                official_response, score, matched_terms, category_bonus_only, classification_schema_version, raw_json
            ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)
            ON CONFLICT(monitor_item_uid) DO UPDATE SET
                category=excluded.category,
                subcategory=excluded.subcategory,
                signal_type=excluded.signal_type,
                official_response=excluded.official_response,
                score=excluded.score,
                matched_terms=excluded.matched_terms,
                category_bonus_only=excluded.category_bonus_only,
                classification_schema_version=excluded.classification_schema_version,
                raw_json=excluded.raw_json
            "#,
            params![
                stable_item_uid,
                monitor_id,
                document_db_id,
                item.classification.category,
                item.classification.subcategory,
                item.classification.signal_type,
                item.classification.official_response.map(|v| if v { 1_i64 } else { 0_i64 }),
                item.classification.score,
                value_to_text(item.classification.matched_terms.as_ref()),
                item.classification.category_bonus_only.map(|v| if v { 1_i64 } else { 0_i64 }),
                item.schema_version,
                raw_json,
            ],
        )
        .map_err(|e| format!("Не удалось записать monitor_item {}: {e}", item.monitor_item_id))?;
        let monitor_item_db_id: i64 = tx
            .query_row(
                "SELECT id FROM monitor_items WHERE monitor_item_uid=?1",
                params![stable_item_uid],
                |row| row.get(0),
            )
            .map_err(|e| format!("Не удалось найти monitor_item {}: {e}", item.monitor_item_id))?;

        tx.execute(
            r#"INSERT INTO run_items(run_id, monitor_item_id, was_primary_result, event_echo, event_echo_anchor, event_echo_sources, also_covered_by, also_covered_urls)
               VALUES (?1,?2,1,?3,?4,?5,?6,?7)
               ON CONFLICT(run_id, monitor_item_id) DO UPDATE SET
                    event_echo=excluded.event_echo,
                    event_echo_anchor=excluded.event_echo_anchor,
                    event_echo_sources=excluded.event_echo_sources,
                    also_covered_by=excluded.also_covered_by,
                    also_covered_urls=excluded.also_covered_urls"#,
            params![
                run_id,
                monitor_item_db_id,
                value_to_text(item.event.echo.as_ref()),
                value_to_text(item.event.echo_anchor.as_ref()),
                value_to_text(item.event.echo_sources.as_ref()),
                value_to_text(item.event.also_covered_by.as_ref()),
                value_to_text(item.event.also_covered_urls.as_ref()),
            ],
        )
        .map_err(|e| format!("Не удалось связать publication с run: {e}"))?;

        let preserve_event=item.provenance.as_ref().and_then(|v|v.get("report")).and_then(Value::as_str)==Some("L-News-Assistant")
            && item.event.signature.is_none()
            && tx.query_row("SELECT EXISTS(SELECT 1 FROM event_items ei JOIN events e ON e.id=ei.event_id WHERE ei.monitor_item_id=?1 AND e.event_signature IS NOT NULL)",params![monitor_item_db_id],|r|r.get::<_,i64>(0)).map_err(|e|e.to_string())?!=0;
        if monitor_key=="world_trends" || item.provenance.as_ref().and_then(|value|value.get("report")).and_then(Value::as_str)==Some("L-News-Assistant") {
            if let Some(superseded) = item.provenance.as_ref().and_then(|value| value.get("superseded_document_ids")).and_then(Value::as_array) {
                crate::identity::merge_collector_duplicates(tx,monitor_id,monitor_item_db_id,document_db_id,&aliases,superseded)?;
            }
        }
        if !preserve_event {
        tx.execute("DELETE FROM event_items WHERE monitor_item_id=?1", params![monitor_item_db_id])
            .map_err(|e| format!("Не удалось обновить event relation: {e}"))?;
        if has_event(&item.event) {
            let event_uid = event_uid(monitor_key, item);
            tx.execute(
                r#"
                INSERT INTO events(
                    monitor_id, event_uid, event_signature, event_region, event_locality,
                    geo_status, geo_confidence, event_object, event_problem
                ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)
                ON CONFLICT(monitor_id, event_uid) DO UPDATE SET
                    event_signature=COALESCE(excluded.event_signature, events.event_signature),
                    event_region=COALESCE(excluded.event_region, events.event_region),
                    event_locality=COALESCE(excluded.event_locality, events.event_locality),
                    geo_status=excluded.geo_status,
                    geo_confidence=COALESCE(excluded.geo_confidence, events.geo_confidence),
                    event_object=COALESCE(excluded.event_object, events.event_object),
                    event_problem=COALESCE(excluded.event_problem, events.event_problem)
                "#,
                params![
                    monitor_id,
                    event_uid,
                    item.event.signature,
                    item.event.region,
                    item.event.locality,
                    item.event.geo_status.as_deref().unwrap_or("unresolved"),
                    item.event.geo_confidence,
                    item.event.object,
                    item.event.problem,
                ],
            )
            .map_err(|e| format!("Не удалось записать event: {e}"))?;
            let event_id: i64 = tx
                .query_row(
                    "SELECT id FROM events WHERE monitor_id=?1 AND event_uid=?2",
                    params![monitor_id, event_uid],
                    |row| row.get(0),
                )
                .map_err(|e| format!("Не удалось найти event после записи: {e}"))?;
            tx.execute(
                "INSERT OR REPLACE INTO event_items(event_id, monitor_item_id, relation) VALUES (?1,?2,'primary')",
                params![event_id, monitor_item_db_id],
            )
            .map_err(|e| format!("Не удалось связать event и publication: {e}"))?;
        }
        }
    }
    Ok(document_ids)
}

fn ingest_full_texts(
    tx: &Transaction<'_>,
    full_texts: &[FullTextRecord],
    document_ids: &HashMap<String, i64>,
) -> Result<(), String> {
    for item in full_texts {
        let document_db_id = document_ids
            .get(&item.document_id)
            .copied()
            .ok_or_else(|| format!("Не найден document mapping для полного текста {}", item.document_id))?;
        let changed = tx.execute(
            r#"UPDATE documents SET
                full_text=?2,
                full_text_sha256=?3,
                full_text_quality=?4,
                full_text_extraction_strategy=?5,
                full_text_transport=?6,
                text_length=COALESCE(?7, text_length)
               WHERE id=?1 AND (COALESCE(full_text_quality,'')<>'FULL_TEXT' OR ?4='FULL_TEXT')
                   AND (COALESCE(length(full_text),0)<=length(?2)
                   OR (COALESCE(full_text_quality,'')<>'FULL_TEXT' AND ?4='FULL_TEXT'))"#,
            params![
                document_db_id,
                item.text,
                item.text_sha256,
                item.quality,
                item.extraction_strategy,
                item.transport,
                item.text_length,
            ],
        ).map_err(|e| format!("Не удалось записать полный текст {}: {e}", item.document_id))?;
        let _ = changed; // A shorter/partial candidate must not downgrade a stored body.
    }
    Ok(())
}

fn ingest_entities(
    tx: &Transaction<'_>,
    publications: &[PublicationRecord],
    entities: &[EntityRecord],
    document_ids: &HashMap<String, i64>,
) -> Result<(), String> {
    for publication in publications {
        let document_db_id = document_ids
            .get(&publication.document_id)
            .copied()
            .ok_or_else(|| format!("Не найден document mapping для сущностей {}", publication.document_id))?;
        tx.execute(
            "DELETE FROM document_entities WHERE document_id=?1",
            params![document_db_id],
        ).map_err(|e| format!("Не удалось обновить сущности {}: {e}", publication.document_id))?;
    }
    for item in entities {
        tx.execute(
            r#"INSERT INTO entities(normalized_name, display_name, entity_type)
               VALUES (?1,?2,?3)
               ON CONFLICT(normalized_name, entity_type) DO UPDATE SET display_name=excluded.display_name"#,
            params![item.normalized_name, item.canonical_name, item.entity_type],
        ).map_err(|e| format!("Не удалось записать сущность {}: {e}", item.canonical_name))?;
        let entity_id: i64 = tx.query_row(
            "SELECT id FROM entities WHERE normalized_name=?1 AND entity_type=?2",
            params![item.normalized_name, item.entity_type],
            |row| row.get(0),
        ).map_err(|e| format!("Не удалось найти сущность {}: {e}", item.canonical_name))?;
        let document_id = document_ids
            .get(&item.document_id)
            .copied()
            .ok_or_else(|| format!("Не найден document mapping {} для сущности", item.document_id))?;
        tx.execute(
            r#"INSERT INTO document_entities(document_id, entity_id, mentions, confidence, method, surface_form)
               VALUES (?1,?2,?3,?4,?5,?6)
               ON CONFLICT(document_id, entity_id) DO UPDATE SET
                 mentions=excluded.mentions,
                 confidence=excluded.confidence,
                 method=excluded.method,
                 surface_form=excluded.surface_form"#,
            params![
                document_id,
                entity_id,
                item.mentions.unwrap_or(1).max(1),
                item.confidence,
                item.method,
                item.surface_form,
            ],
        ).map_err(|e| format!("Не удалось связать сущность {} с документом: {e}", item.canonical_name))?;
    }
    Ok(())
}

fn upsert_fallback_source(tx: &Transaction<'_>, source: &crate::models::PublicationSource) -> Result<i64, String> {
    let uid = source_uid(&source.name, None);
    tx.execute(
        r#"INSERT INTO sources(source_uid, canonical_name, source_type, configured_region, configured_locality, priority)
           VALUES (?1,?2,?3,?4,?5,?6)
           ON CONFLICT(source_uid) DO UPDATE SET
             source_type=COALESCE(excluded.source_type, sources.source_type),
             configured_region=COALESCE(excluded.configured_region, sources.configured_region),
             configured_locality=COALESCE(excluded.configured_locality, sources.configured_locality),
             priority=COALESCE(excluded.priority, sources.priority)"#,
        params![
            uid,
            source.name,
            source.source_type,
            source.configured_region,
            source.configured_locality,
            source.priority,
        ],
    )
    .map_err(|e| format!("Не удалось записать fallback source {}: {e}", source.name))?;
    tx.query_row("SELECT id FROM sources WHERE source_uid=?1", params![uid], |row| row.get(0))
        .map_err(|e| format!("Не удалось найти fallback source {}: {e}", source.name))
}

fn build_result(
    tx: &Transaction<'_>,
    parsed: &ParsedBundle,
    run_id: i64,
    status: &str,
) -> Result<ImportResult, String> {
    let publications: i64 = tx
        .query_row("SELECT COUNT(*) FROM reported_run_items WHERE run_id=?1", params![run_id], |row| row.get(0))
        .map_err(|e| format!("Не удалось посчитать публикации run: {e}"))?;
    let sources_in_result: i64 = tx
        .query_row(
            r#"SELECT COUNT(DISTINCT d.source_id)
               FROM reported_run_items ri
               JOIN monitor_items mi ON mi.id=ri.monitor_item_id
               JOIN documents d ON d.id=mi.document_id
               WHERE ri.run_id=?1 AND d.source_id IS NOT NULL"#,
            params![run_id],
            |row| row.get(0),
        )
        .map_err(|e| format!("Не удалось посчитать источники результата: {e}"))?;
    let sources_in_coverage: i64 = tx
        .query_row("SELECT COUNT(*) FROM source_run_metrics WHERE run_id=?1", params![run_id], |row| row.get(0))
        .map_err(|e| format!("Не удалось посчитать coverage: {e}"))?;

    Ok(ImportResult {
        status: status.to_string(),
        run_id,
        monitor_key: parsed.manifest.monitor.key.clone(),
        run_number: parsed.manifest.run.run_number,
        dry_run: parsed.manifest.run.dry_run,
        contract_version: parsed.manifest.dashboard_contract_version.clone(),
        publications,
        sources_in_result,
        sources_in_coverage,
        bundle_sha256: parsed.bundle_sha256.clone(),
        input_kind: parsed.input_kind.clone(),
    })
}

fn source_uid(name: &str, domain: Option<&str>) -> String {
    // Domain alone is not unique: multiple Telegram sources legitimately share t.me.
    // The canonical source name therefore always participates in the stable key.
    let canonical_name = name.trim().to_lowercase();
    let canonical_domain = domain.unwrap_or("").trim().to_lowercase();
    let basis = format!("name:{canonical_name}|domain:{canonical_domain}");
    format!("src_{}", &hex::encode(Sha256::digest(basis.as_bytes()))[..20])
}

fn event_uid(monitor_key: &str, item: &PublicationRecord) -> String {
    let basis = item
        .event
        .signature
        .as_deref()
        .filter(|value| !value.trim().is_empty())
        .map(|signature| format!("{monitor_key}|signature|{signature}"))
        .unwrap_or_else(|| format!("{monitor_key}|item|{}", item.monitor_item_id));
    format!("evt_{}", &hex::encode(Sha256::digest(basis.as_bytes()))[..24])
}

fn has_event(event: &crate::models::EventData) -> bool {
    event.signature.is_some()
        || event.region.is_some()
        || event.locality.is_some()
        || event.object.is_some()
        || event.problem.is_some()
}

fn str_field<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key).and_then(Value::as_str).filter(|v| !v.trim().is_empty())
}

fn int_field(value: &Value, key: &str) -> Option<i64> {
    value.get(key).and_then(|v| {
        v.as_i64().or_else(|| v.as_str().and_then(|s| s.parse::<i64>().ok()))
    })
}

fn value_to_text(value: Option<&Value>) -> Option<String> {
    match value {
        None | Some(Value::Null) => None,
        Some(Value::String(text)) => Some(text.clone()),
        Some(other) => Some(other.to_string()),
    }
}

fn write_import_log(
    tx: &Transaction<'_>,
    run_id: Option<i64>,
    input_path: &Path,
    status: &str,
    details: &str,
) -> Result<(), String> {
    tx.execute(
        "INSERT INTO import_log(run_id, source_filename, status, details) VALUES (?1,?2,?3,?4)",
        params![
            run_id,
            input_path.file_name().map(|v| v.to_string_lossy().to_string()),
            status,
            details,
        ],
    )
    .map_err(|e| format!("Не удалось записать import_log: {e}"))?;
    Ok(())
}

#[cfg(test)]
mod identity_integration_tests {
 use super::*;
 use serde_json::json;
 use std::sync::atomic::{AtomicUsize,Ordering};
 static N:AtomicUsize=AtomicUsize::new(0);
 fn test_directory(label: &str) -> std::path::PathBuf {
     let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
     std::env::temp_dir().join(format!("{label}-{}-{stamp}-{}", std::process::id(), N.fetch_add(1, Ordering::SeqCst)))
 }
 fn bundle(api:bool,uid:&str,url:&str,body:&str,quality:&str)->Value{
  let mut run=json!({"run_number":165,"github_run_id":"github-165","started_at":"2026-11-19T12:07:00Z","lookback_hours":26,"dry_run":false});
  if api {run=json!({"run_number":null,"collector":"api_assistant","collector_run_id":"pilot-uuid","collector_number":1,"started_at":"2026-11-19T12:07:00Z","lookback_hours":26,"dry_run":false});}
  json!({"manifest":{"dashboard_contract_version":"0.3","monitor":{"key":"lukashenko","display_name":"L-Monitor"},"run":run,"files":{"publications":"publications.jsonl","source_metrics":"source_metrics.jsonl","run_metrics":"run_metrics.json","full_texts":"full_texts.jsonl"},"capabilities":{}},
   "publications":[{"schema_version":"0.3","monitor_key":"lukashenko","document_id":uid,"monitor_item_id":format!("item_{uid}"),"source":{"name":if api{"Example API"}else{"Example"},"type":"media","configured_region":"Великобритания"},"publication":{"published_at":"2026-11-19T10:00:00Z","title":if api{"Лукашенко: новый заголовок"}else{"Лукашенко: заголовок"},"url":url,"normalized_url":url,"text_length":body.len()},"classification":{"category":"Политика"},"event":{},"provenance":{"report":if api{"L-News-Assistant"}else{"M-Trouble"},"content_level":quality}}],
   "source_metrics":[{"schema_version":"0.3","monitor_key":"lukashenko","source":if api{"Example API"}else{"Example"},"domain":"example.com","source_region":"Великобритания","results":1}],
   "run_metrics":{"schema_version":"0.3","monitor_key":"lukashenko","final_publications":1},
   "full_texts":[{"schema_version":"0.3","monitor_key":"lukashenko","document_id":uid,"text":body,"quality":quality,"text_length":body.len()}]})
 }
 fn import(db:&Path,v:Value){
  if v.pointer("/manifest/run/collector").is_some(){import_collector_bundle(db,v).unwrap();return;}
  // Exercise the exact common validation/import path used after ZIP parsing.
  let manifest_value=v["manifest"].clone();let manifest=serde_json::from_value(manifest_value.clone()).unwrap();
  let parsed=ParsedBundle{input_kind:"test-github".into(),bundle_sha256:hex::encode(Sha256::digest(serde_json::to_vec(&v).unwrap())),manifest_value,manifest,publication_values:v["publications"].as_array().unwrap().clone(),publications:serde_json::from_value(v["publications"].clone()).unwrap(),source_metrics:v["source_metrics"].as_array().unwrap().clone(),run_metrics:v["run_metrics"].clone(),full_texts:serde_json::from_value(v["full_texts"].clone()).unwrap(),entities:vec![],trends:vec![]};
  validate_and_ingest(db,Path::new("test"),parsed).unwrap();
 }
 fn check_order(api_first:bool){
  let dir=test_directory("monitor-identity-test");std::fs::create_dir_all(&dir).unwrap();let path=dir.join("test.sqlite");crate::db::initialize_database(&path).unwrap();
  let long="Full original publication body. ".repeat(100);
  let first=bundle(api_first,if api_first{"api-doc"}else{"gh-doc"},"https://www.example.com/News/A?utm_source=first&id=7",&long,"FULL_TEXT");
  import(&path,first.clone());let conn=crate::db::open_database(&path).unwrap();let uid:String=conn.query_row("select document_uid from documents",[],|r|r.get(0)).unwrap();
  conn.execute("insert into moderation_exclusions values('lukashenko',?1,'Operator','2026-11-19')",params![uid]).unwrap();
  conn.execute("insert into moderation_flags values('lukashenko',?1,'u1','Operator','2026-11-19')",params![uid]).unwrap();
  let second=bundle(!api_first,if api_first{"gh-doc"}else{"api-doc"},"http://example.com/News/A/?id=7&utm_source=second#top","Short publicly available lead","SNIPPET");import(&path,second.clone());import(&path,second);
  assert_eq!(conn.query_row("select count(*) from documents",[],|r|r.get::<_,i64>(0)).unwrap(),1);
  assert_eq!(conn.query_row("select count(*) from monitor_items",[],|r|r.get::<_,i64>(0)).unwrap(),1);
  assert_eq!(conn.query_row("select count(*) from runs",[],|r|r.get::<_,i64>(0)).unwrap(),2);
  assert_eq!(conn.query_row("select count(*) from sources",[],|r|r.get::<_,i64>(0)).unwrap(),1);
  assert_eq!(conn.query_row("select full_text from documents",[],|r|r.get::<_,String>(0)).unwrap(),long);
  assert_eq!(crate::identity::stable_uid(&conn,if api_first{"gh-doc"}else{"api-doc"}).unwrap(),uid);
  assert_eq!(conn.query_row("select count(*) from moderation_exclusions where document_uid=?1",params![uid],|r|r.get::<_,i64>(0)).unwrap(),1);
  assert_eq!(conn.query_row("select count(*) from moderation_flags where document_uid=?1",params![uid],|r|r.get::<_,i64>(0)).unwrap(),1);
  let runs=crate::db::list_runs(&path,"lukashenko").unwrap();assert!(runs.iter().any(|r|r.collector.as_deref()==Some("api_assistant")));
  assert_eq!(runs.iter().map(|run| run.publications).sum::<i64>(), 1);
  assert_eq!(runs.iter().map(|run| run.full_text_publications).sum::<i64>(), 1);
  assert_eq!(runs.iter().map(|run| run.cross_collector_duplicates).sum::<i64>(), 1);
  conn.execute("DELETE FROM moderation_exclusions WHERE document_uid=?1", params![uid]).unwrap();
  for run in &runs {
      let expected = usize::from(run.collector.as_deref() == Some("api_assistant"));
      assert_eq!(crate::db::l_monitor_run_publications(&path, run.id).unwrap().len(), expected);
  }
  let sources=crate::db::list_sources(&path,"lukashenko",None).unwrap();assert_eq!(sources.len(),1);
  assert_eq!(sources[0].total_results, 1);
  // A different article ID remains a separate publication.
  import(&path,bundle(true,"another-doc","https://example.com/News/A?id=8","Different article","SNIPPET"));
  assert_eq!(conn.query_row("select count(*) from documents",[],|r|r.get::<_,i64>(0)).unwrap(),2);
  drop(conn);let _=std::fs::remove_dir_all(dir);
 }
 #[test]
 fn two_assistants_share_dedup_but_keep_independent_run_numbers() {
  let dir=test_directory("monitor-two-assistants");let path=dir.join("test.sqlite");crate::db::initialize_database(&path).unwrap();
  let first=bundle(true,"helper1-doc","https://example.com/shared","Full body. ","FULL_TEXT");
  let mut second=bundle(true,"helper2-doc","https://example.com/shared?utm_source=cloro","Lead","SNIPPET");
  second["manifest"]["run"]["assistant_id"]=json!(2);
  second["manifest"]["run"]["collector_run_id"]=json!("helper2-distinct-uuid");
  import(&path,first);import(&path,second.clone());import(&path,second);
  let runs=crate::db::list_runs(&path,"lukashenko").unwrap();assert_eq!(runs.len(),2);
  assert!(runs.iter().any(|r|r.collector_assistant_id==Some(1)&&r.collector_number==Some(1)));
  assert!(runs.iter().any(|r|r.collector_assistant_id==Some(2)&&r.collector_number==Some(1)));
  let conn=crate::db::open_database(&path).unwrap();
  assert_eq!(conn.query_row("select count(*) from documents",[],|r|r.get::<_,i64>(0)).unwrap(),1);
  assert_eq!(runs.iter().map(|r|r.publications).sum::<i64>(),1);
  drop(conn);let _=std::fs::remove_dir_all(dir);
 }
 #[test]
 fn existing_desktop_database_gets_cnn_aliases_before_the_next_feed_arrives() {
  let dir=test_directory("monitor-cnn-upgrade");let path=dir.join("test.sqlite");crate::db::initialize_database(&path).unwrap();
  let route="/2026/11/27/world/putin-lukashenko-ukraine-russia-mongolia-intl";
  let mut nd=bundle(true,"old-client-cnn",&format!("https://cnn.com{route}"),"Full body. ","FULL_TEXT");nd["manifest"]["run"]["assistant_id"]=json!(3);import(&path,nd);
  let conn=crate::db::open_database(&path).unwrap();conn.execute("DELETE FROM document_url_aliases WHERE url_key LIKE 'edition:cnn.com:%'",[]).unwrap();conn.execute("DELETE FROM schema_migrations WHERE version>=11",[]).unwrap();drop(conn);
  crate::db::initialize_database(&path).unwrap();import(&path,bundle(false,"later-github-cnn",&format!("https://lite.cnn.com{route}"),"Lead","SNIPPET"));
  let conn=crate::db::open_database(&path).unwrap();assert_eq!(conn.query_row("select count(*) from documents",[],|r|r.get::<_,i64>(0)).unwrap(),1);
  drop(conn);let _=std::fs::remove_dir_all(dir);
 }
 #[test]
 fn cnn_newsdata_and_github_lite_urls_are_one_article_in_both_import_orders() {
  for newsdata_first in [true,false] {
   let dir=test_directory("monitor-cnn-newsdata");let path=dir.join("test.sqlite");crate::db::initialize_database(&path).unwrap();
   let route="/2026/11/27/world/putin-lukashenko-ukraine-russia-mongolia-intl";
   let mut nd=bundle(true,"newsdata-cnn",&format!("https://cnn.com{route}"),"Full body. ","FULL_TEXT");nd["manifest"]["run"]["assistant_id"]=json!(3);
   let gh=bundle(false,"github-cnn",&format!("https://lite.cnn.com{route}"),"Lead","SNIPPET");
   if newsdata_first{import(&path,nd);import(&path,gh);}else{import(&path,gh);import(&path,nd);}
   let conn=crate::db::open_database(&path).unwrap();assert_eq!(conn.query_row("select count(*) from documents",[],|r|r.get::<_,i64>(0)).unwrap(),1);
   drop(conn);let _=std::fs::remove_dir_all(dir);
  }
 }
 #[test]
 fn newsdata_shares_all_existing_feed_identities_and_preserves_yesterday_publication_time() {
  for newsdata_first in [false,true] {
   let dir=test_directory("monitor-newsdata");let path=dir.join("test.sqlite");crate::db::initialize_database(&path).unwrap();
   let mut feeds=vec![bundle(false,"gh-shared","https://example.com/shared","Original full body. ","FULL_TEXT")];
   for id in [1,2,3] {
    let mut b=bundle(true,&format!("feed-{id}-shared"),"https://example.com/shared?utm_source=newsdata","Preview","SNIPPET");
    b["manifest"]["run"]["assistant_id"]=json!(id);b["manifest"]["run"]["collector_run_id"]=json!(format!("collector-{id}"));feeds.push(b);
   }
   if newsdata_first {feeds.reverse();}
   for b in feeds {import(&path,b);}
   let mut unique=bundle(true,"newsdata-yesterday","https://example.com/yesterday","Publication body. ","FULL_TEXT");
   unique["manifest"]["run"]["assistant_id"]=json!(3);unique["manifest"]["run"]["collector_number"]=json!(2);
   unique["manifest"]["run"]["collector_run_id"]=json!("newsdata-yesterday-run");
   unique["manifest"]["run"]["started_at"]=json!("2026-11-28T09:17:00Z");
   unique["publications"][0]["publication"]["published_at"]=json!("2026-11-27T10:29:41Z");
   import(&path,unique.clone());import(&path,unique);
   let runs=crate::db::list_runs(&path,"lukashenko").unwrap();assert_eq!(runs.len(),5);
   assert_eq!(runs.iter().filter(|r|r.collector_assistant_id==Some(3)).count(),2);
   let conn=crate::db::open_database(&path).unwrap();
   assert_eq!(conn.query_row("select count(*) from documents",[],|r|r.get::<_,i64>(0)).unwrap(),2);
   let date:String=conn.query_row("select published_at from documents where document_uid='newsdata-yesterday'",[],|r|r.get(0)).unwrap();
   assert_eq!(date,"2026-11-27T10:29:41Z");
   assert_eq!(runs.iter().map(|r|r.publications).sum::<i64>(),2);
   drop(conn);let _=std::fs::remove_dir_all(dir);
  }
 }
 #[test]
 fn archive_countries_follow_publishers_inside_a_shared_story() {
  let dir=test_directory("monitor-archive-source-country");let path=dir.join("test.sqlite");crate::db::initialize_database(&path).unwrap();
  for (uid,domain,country) in [("cn-card","guancha.cn","Китай"),("de-card","example.de","Германия")] {
   let mut v=bundle(true,uid,&format!("https://{domain}/{uid}"),"Preview","SNIPPET");
   v["publications"][0]["source"]["name"]=json!(domain);v["publications"][0]["source"]["configured_region"]=json!(country);
   v["publications"][0]["event"]=json!({"signature":"one-cross-country-story","region":country});
   v["source_metrics"][0]["source"]=json!(domain);v["source_metrics"][0]["domain"]=json!(domain);v["source_metrics"][0]["source_region"]=json!(country);
   v["manifest"]["run"]["collector_run_id"]=json!(uid);import(&path,v);
  }
  let facets=crate::db::archive_facets(&path,"lukashenko").unwrap();assert!(facets.regions.contains(&"Китай".into()));assert!(facets.regions.contains(&"Германия".into()));
  let page=crate::db::list_publications(&path,"lukashenko","",None,"","Китай","",&[],"newest",30,0).unwrap();assert_eq!(page.total,1);assert_eq!(page.items[0].source,"guancha.cn");
  let search=crate::db::list_publications(&path,"lukashenko","Китай",None,"","","",&[],"newest",30,0).unwrap();assert_eq!(search.total,1);
  let sources=crate::db::list_sources(&path,"lukashenko",None).unwrap();assert!(sources.iter().any(|s|s.name=="guancha.cn"&&s.publications==1));
  drop(crate::db::open_database(&path).unwrap());let _=std::fs::remove_dir_all(dir);
 }
 #[test] fn github_then_api_preserves_moderation_and_body(){check_order(false);}
 #[test] fn api_then_github_preserves_moderation_and_body(){check_order(true);}

 #[test]
 fn withdrawal_removes_assistant_only_card_and_preserves_github_card() {
     let dir = test_directory("monitor-assistant-withdrawal");
     let path = dir.join("test.sqlite");
     crate::db::initialize_database(&path).unwrap();
     let mut revised = bundle(true, "api-only", "https://example.com/only", "Preview", "SNIPPET");
     import(&path, revised.clone());
     import(&path, bundle(true, "api-shared", "https://example.com/shared", "API preview", "SNIPPET"));
     import(&path, bundle(false, "gh-shared", "https://example.com/shared", "GitHub preview", "SNIPPET"));
     revised["publications"] = json!([]);
     revised["full_texts"] = json!([]);
     revised["run_metrics"]["final_publications"] = json!(0);
     revised["run_metrics"]["withdrawn_document_ids"] = json!(["api-only", "api-shared"]);
     for _ in 0..2 {
         import(&path, revised.clone());
     }
     let conn = crate::db::open_database(&path).unwrap();
     let visible: String = conn.query_row(
         "SELECT d.document_uid FROM monitor_items mi JOIN documents d ON mi.document_id=d.id",
         [],
         |row| row.get(0),
     ).unwrap();
     assert_eq!(visible, "api-shared");
     assert_eq!(conn.query_row("SELECT COUNT(*) FROM monitor_items", [], |row| row.get::<_, i64>(0)).unwrap(), 1);
     assert_eq!(conn.query_row("SELECT COUNT(*) FROM documents", [], |row| row.get::<_, i64>(0)).unwrap(), 2);
     drop(conn);
     let _ = std::fs::remove_dir_all(dir);
 }

 #[test]
 fn migration_merges_already_imported_publisher_editions() {
     let dir = test_directory("monitor-identity-migration");
     let path = dir.join("test.sqlite");
     crate::db::initialize_database(&path).unwrap();
     let mut github = bundle(false, "gh-edition", "https://www.pravda.com.ua/rus/news/2026/11/19/8063865/", "GitHub lead", "SNIPPET");
     github["manifest"]["run"]["started_at"] = json!("2026-11-19T11:00:00Z");
     import(&path, github);
     let conn = crate::db::open_database(&path).unwrap();
     conn.execute("DELETE FROM document_url_aliases WHERE url_key LIKE 'edition:%'", []).unwrap();
     let full_text = "A complete publication that should survive the migration. ".repeat(100);
     import(&path, bundle(true, "api-edition", "https://www.pravda.com.ua/news/2026/11/19/8063865/", &full_text, "FULL_TEXT"));
     conn.execute("INSERT INTO moderation_flags VALUES ('lukashenko','api-edition','u1','Editor','2026-11-19')", []).unwrap();
     assert_eq!(conn.query_row("SELECT COUNT(*) FROM monitor_items", [], |r| r.get::<_, i64>(0)).unwrap(), 2);
     conn.execute("DELETE FROM schema_migrations WHERE version>=8", []).unwrap();
     crate::db::initialize_database(&path).unwrap();
     assert_eq!(conn.query_row("SELECT COUNT(*) FROM monitor_items", [], |r| r.get::<_, i64>(0)).unwrap(), 1);
     assert_eq!(conn.query_row("SELECT full_text FROM documents WHERE document_uid='gh-edition'", [], |r| r.get::<_, String>(0)).unwrap(), full_text);
     assert_eq!(crate::identity::stable_uid(&conn, "api-edition").unwrap(), "gh-edition");
     assert_eq!(conn.query_row("SELECT COUNT(*) FROM moderation_flags WHERE document_uid='gh-edition'", [], |r| r.get::<_, i64>(0)).unwrap(), 1);
     let runs = crate::db::list_runs(&path, "lukashenko").unwrap();
     assert_eq!(runs.iter().find(|run| run.collector.is_none()).unwrap().publications, 1);
     assert_eq!(runs.iter().find(|run| run.collector.is_some()).unwrap().publications, 0);
     drop(conn);
     let _ = std::fs::remove_dir_all(dir);
 }

 #[test]
 fn reconciliation_rebinds_aliases_after_an_older_client_already_withdrew_the_duplicate() {
  let dir=test_directory("monitor-orphan-alias");let path=dir.join("test.sqlite");crate::db::initialize_database(&path).unwrap();
  let mut winner=bundle(true,"lapi_primary","https://example.com/primary","Preview","SNIPPET");
  winner["manifest"]["run"]["collector_run_id"]=json!("primary-delivery");import(&path,winner.clone());
  let mut old=bundle(true,"lapi_old_copy","https://example.com/old-copy","A full text retained from the old delivery. ".repeat(100).as_str(),"FULL_TEXT");
  old["manifest"]["run"]["collector_run_id"]=json!("old-delivery");import(&path,old.clone());
  old["publications"]=json!([]);old["full_texts"]=json!([]);old["run_metrics"]["final_publications"]=json!(0);old["run_metrics"]["withdrawn_document_ids"]=json!(["lapi_old_copy"]);import(&path,old);
  let conn=crate::db::open_database(&path).unwrap();assert_eq!(conn.query_row("SELECT count(*) FROM monitor_items",[],|r|r.get::<_,i64>(0)).unwrap(),1);
  conn.execute("INSERT INTO moderation_flags VALUES('lukashenko','lapi_old_copy','editor','Editor','2026-11-25')",[]).unwrap();
  winner["manifest"]["run"]["collector_run_id"]=json!("primary-delivery");winner["publications"][0]["provenance"]["url_aliases"]=json!(["https://example.com/old-copy"]);winner["publications"][0]["provenance"]["superseded_document_ids"]=json!(["lapi_old_copy"]);
  import(&path,winner.clone());import(&path,winner);
  assert_eq!(crate::identity::stable_uid(&conn,"lapi_old_copy").unwrap(),"lapi_primary");
  assert_eq!(conn.query_row("SELECT count(*) FROM monitor_items",[],|r|r.get::<_,i64>(0)).unwrap(),1);
  assert_eq!(conn.query_row("SELECT count(*) FROM moderation_flags WHERE document_uid='lapi_primary'",[],|r|r.get::<_,i64>(0)).unwrap(),1);
  let mut again=bundle(true,"lapi_later_revision","https://example.com/old-copy","Preview","SNIPPET");again["manifest"]["run"]["collector_run_id"]=json!("later-delivery");import(&path,again);
  assert_eq!(conn.query_row("SELECT count(*) FROM monitor_items",[],|r|r.get::<_,i64>(0)).unwrap(),1);
  drop(conn);let _=std::fs::remove_dir_all(dir);
 }

 #[test]
 fn tagesspiegel_migration_merges_repeated_helper_runs_and_keeps_liveblog_moderation_and_review_lookup() {
  let dir=test_directory("monitor-tagesspiegel-identity");let path=dir.join("test.sqlite");crate::db::initialize_database(&path).unwrap();
  let conn=crate::db::open_database(&path).unwrap();
  let body="The full article must survive consolidation. ".repeat(100);
  for (i,slug) in ["dpa-selenskyj-spottet","bin-ich-ein-koffer","selenskyj-flug-einladung"].iter().enumerate(){
   conn.execute("DELETE FROM document_url_aliases WHERE url_key LIKE 'edition:tagesspiegel.de:%'",[]).unwrap();
   let uid=format!("lapi_tag_{i}");let mut v=bundle(true,&uid,&format!("https://tagesspiegel.de/internationales/{slug}-16322662.html"),if i==2{&body}else{"Preview"},if i==2{"FULL_TEXT"}else{"SNIPPET"});
   v["manifest"]["run"]["collector_run_id"]=json!(format!("tag-run-{i}"));v["manifest"]["run"]["collector_number"]=json!(7+i);import(&path,v);
  }
  assert_eq!(conn.query_row("SELECT count(*) FROM monitor_items",[],|r|r.get::<_,i64>(0)).unwrap(),3);
  conn.execute("INSERT INTO moderation_flags VALUES('lukashenko','lapi_tag_1','editor','Editor','2026-11-25')",[]).unwrap();
  conn.execute("INSERT INTO moderation_exclusions VALUES('lukashenko','lapi_tag_2','Editor','2026-11-25')",[]).unwrap();
  let mut blog=bundle(false,"gh-liveblog","https://tagesspiegel.de/internationales/liveblog/selenskyj-16206302.html","A separate live news chronology","SNIPPET");blog["manifest"]["run"]["run_number"]=json!(166);import(&path,blog);
  conn.execute("DELETE FROM schema_migrations WHERE version>=10",[]).unwrap();
  for _ in 0..2{crate::db::initialize_database(&path).unwrap();}
  assert_eq!(conn.query_row("SELECT count(*) FROM monitor_items",[],|r|r.get::<_,i64>(0)).unwrap(),2);
  assert_eq!(crate::identity::stable_uid(&conn,"lapi_tag_2").unwrap(),"lapi_tag_0");
  assert_eq!(conn.query_row("SELECT full_text FROM documents WHERE document_uid='lapi_tag_0'",[],|r|r.get::<_,String>(0)).unwrap(),body);
  assert_eq!(conn.query_row("SELECT count(*) FROM moderation_flags WHERE document_uid='lapi_tag_0'",[],|r|r.get::<_,i64>(0)).unwrap(),1);
  assert_eq!(conn.query_row("SELECT count(*) FROM moderation_exclusions WHERE document_uid='lapi_tag_0'",[],|r|r.get::<_,i64>(0)).unwrap(),1);
  conn.execute("DELETE FROM moderation_exclusions",[]).unwrap();
  let selected=crate::db::editorial_source(&path,"lukashenko","lapi_tag_2").unwrap().unwrap();assert_eq!(selected.document_uid,"lapi_tag_0");
  assert_eq!(conn.query_row("SELECT count(*) FROM runs",[],|r|r.get::<_,i64>(0)).unwrap(),4);
  let mut refreshed=bundle(true,"lapi_new_slug","https://www.tagesspiegel.de/politik/updated-headline-16322662.html","Shorter preview","SNIPPET");
  refreshed["manifest"]["run"]["collector_run_id"]=json!("second-helper");refreshed["manifest"]["run"]["assistant_id"]=json!(2);import(&path,refreshed);
  assert_eq!(conn.query_row("SELECT count(*) FROM monitor_items",[],|r|r.get::<_,i64>(0)).unwrap(),2);
  assert_eq!(crate::identity::stable_uid(&conn,"lapi_new_slug").unwrap(),"lapi_tag_0");
  assert_eq!(conn.query_row("SELECT full_text FROM documents WHERE document_uid='lapi_tag_0'",[],|r|r.get::<_,String>(0)).unwrap(),body);
  drop(conn);let _=std::fs::remove_dir_all(dir);
 }

 #[test]
 fn assistant_story_collapses_overview_cards_and_keeps_archive_links() {
     let dir = test_directory("monitor-assistant-story");
     let path = dir.join("dashboard.sqlite");
     crate::db::initialize_database(&path).unwrap();
     let cases = [
         ("a", "Источник А", "Лукашенко похвалил россиян, скупающих дома в белорусских деревнях",
          "Россияне скупают пустующие дома в белорусских деревнях", ""),
         ("b", "Источник Б", "Россиян похвалили за покупку домов в соседней стране",
          "Похвалу гражданам России, приобретающим жильё в Белоруссии, высказал Лукашенко.", ""),
         ("c", "Источник В", "Лукашенко словами «батьку услышали» похвалил россиян",
          "Подробности на сайте.", "Лукашенко похвалил россиян, которые покупают дома в белорусских деревнях, и призвал соотечественников брать с них пример."),
         ("d", "Источник Г", "Лукашенко предложил выкупать арендное жильё",
          "Президент рассказал о решении жилищного вопроса и возможности выкупа арендного жилья.", ""),
     ];
     let mut package = bundle(true, "unused", "https://example.com/unused", "Preview", "SNIPPET");
     let template = package["publications"][0].clone();
     package["publications"] = Value::Array(cases.iter().enumerate().map(|(index, &(id, source, title, excerpt, _))| {
         let mut item = template.clone();
         let url = format!("https://example.com/{id}");
         item["document_id"] = json!(id);
         item["monitor_item_id"] = json!(format!("item_{id}"));
         item["source"]["name"] = json!(source);
         item["publication"]["title"] = json!(title);
         item["publication"]["excerpt"] = json!(excerpt);
         item["publication"]["url"] = json!(url);
         item["publication"]["normalized_url"] = json!(url);
         item["publication"]["published_at"] = json!(format!("2025-11-20T{:02}:00:00Z", 16-index));
         item["publication"]["preview_image_url"] = json!(format!("https://example.com/{id}.jpg"));
         item
     }).collect());
     package["run_metrics"]["final_publications"] = json!(4);
     let body = cases[2].4;
     package["full_texts"] = json!([{"schema_version":"0.3","monitor_key":"lukashenko","document_id":"c","text":body,"quality":"FULL_TEXT","text_length":body.chars().count()}]);
     let imported = import_collector_bundle(&path, package).unwrap();
     let overview = crate::db::dashboard_overview(&path, "lukashenko", None).unwrap();
     assert_eq!(overview.stories.len(), 1);
     assert_eq!(overview.stories[0].publications.len(), 3);
     assert_eq!(overview.recent.len(), 2);
     assert_eq!(overview.visuals.len(), 2);
     assert_eq!(crate::db::l_monitor_run_publications(&path, imported.run_id).unwrap().len(), 4);
     let _ = std::fs::remove_dir_all(dir);
 }

 #[test]
 fn assistant_package_updates_dashboard_and_country_counts() {
     let dir = test_directory("monitor-assistant-dashboard");
     let path = dir.join("dashboard.sqlite");
     crate::db::initialize_database(&path).unwrap();
     let mut package = bundle(true, "unused", "https://example.org/unused", "Preview", "SNIPPET");
     let template = package["publications"][0].clone();
     let rows = [
         ("one", "Example UK", "uk.example.org", "Великобритания", "Министр опроверг создание обменного фонда заключённых", "2025-11-19T10:00:00Z"),
         ("two", "Example PL", "pl.example.org", "Польша", "Лукашенко опроверг сообщения о создании обменного фонда заключенных", "2025-11-19T11:00:00Z"),
         ("three", "Example UK", "uk.example.org", "Великобритания", "Вышли новые правила оформления студенческих виз", "2025-11-19T12:00:00Z"),
         ("four", "Example DE", "de.example.org", "Германия", "Президент опроверг создание обменного фонда заключенных", "2025-12-19T10:00:00Z"),
     ];
     package["publications"] = Value::Array(rows.iter().map(|(id, name, domain, country, title, date)| {
         let mut row = template.clone();
         row["document_id"] = json!(id);
         row["monitor_item_id"] = json!(format!("item-{id}"));
         row["source"]["name"] = json!(name);
         row["source"]["configured_region"] = json!(country);
         row["publication"]["title"] = json!(title);
         row["publication"]["published_at"] = json!(date);
         let url = format!("https://{domain}/{id}");
         row["publication"]["url"] = json!(url);
         row["publication"]["normalized_url"] = json!(url);
         row
     }).collect());
     package["source_metrics"] = json!([
         {"schema_version":"0.3","monitor_key":"lukashenko","source":"Example UK","domain":"uk.example.org","source_region":"Великобритания","included":2},
         {"schema_version":"0.3","monitor_key":"lukashenko","source":"Example PL","domain":"pl.example.org","source_region":"Польша","included":1},
         {"schema_version":"0.3","monitor_key":"lukashenko","source":"Example DE","domain":"de.example.org","source_region":"Германия","included":1},
         {"schema_version":"0.3","monitor_key":"lukashenko","source":"Unused","domain":"unused.example.org","source_region":"США","included":0}
     ]);
     package["run_metrics"]["final_publications"] = json!(4);
     package["full_texts"] = json!([]);
     let imported = import_collector_bundle(&path, package).unwrap();
     let runs = crate::db::list_runs(&path, "lukashenko").unwrap();
     let countries = &runs[0].collector_countries;
     assert_eq!(countries.len(), 3);
     assert!(countries.iter().all(|row| row.sources == 1));
     let publications = crate::db::l_monitor_run_publications(&path, imported.run_id).unwrap();
     assert_eq!(publications.len(), 4);
     assert_eq!(publications[0].country.as_deref(), Some("Германия"));
     assert_eq!(publications[1].country.as_deref(), Some("Великобритания"));
     assert_eq!(publications[2].country.as_deref(), Some("Польша"));
     let dashboard = crate::db::dashboard_overview(&path, "lukashenko", None).unwrap();
     assert_eq!((dashboard.publications, dashboard.active_sources, dashboard.regions), (4, 3, 3));
     assert_eq!(dashboard.trend.iter().map(|point| point.count).sum::<i64>(), 4);
     assert_eq!(dashboard.region_breakdown.iter().map(|point| point.count).sum::<i64>(), 4);
     assert_eq!(dashboard.source_breakdown.iter().map(|point| point.count).sum::<i64>(), 4);
     assert_eq!(dashboard.stories.len(), 1);
     assert_eq!(dashboard.stories[0].publications.len(), 2);
     std::fs::remove_dir_all(dir).unwrap();
 }
}

