use std::collections::HashSet;
use std::fs;
use std::path::Path;
use std::time::Duration;

use reqwest::blocking::Client;
use serde::{Deserialize, Serialize};

use crate::{db, importer};

const SOCIAL_MONITOR_KEY: &str = "social_economic";
const L_MONITOR_KEY: &str = "lukashenko";
const APP_VERSION: &str = env!("CARGO_PKG_VERSION");

// Private Supabase fallback IDs occupy this reserved, positive u64 range.
// Unlike historical GitHub artifacts, late-published missing fallback runs
// must be imported even if this device has already imported newer runs.
const STORAGE_FALLBACK_ID_BASE: u64 = 1_000_000_000_000;
const RECENT_MISSING_GITHUB_RUN_WINDOW: i64 = 8;

/// Reconcile a bounded number of missed GitHub runs even if the operator has
/// already imported a later run (e.g. #223 while #221–222 are still missing).
/// Avoid downloading the entire historical archive on every synchronization.
fn skip_historical_server_artifact(
    run_number: i64,
    artifact_id: u64,
    latest_imported: Option<i64>,
    latest_remote: Option<i64>,
    existing_runs: &HashSet<i64>,
) -> bool {
    let Some(latest) = latest_imported else { return false };
    if run_number >= latest {
        // The current newest run can have an updated artifact under the same
        // number, so leave its hash check to the importer.
        return false;
    }
    if existing_runs.contains(&run_number) {
        return true;
    }
    if artifact_id >= STORAGE_FALLBACK_ID_BASE {
        // Preserve previous late-published private Supabase backfill support.
        return false;
    }
    let remote_head = latest_remote.unwrap_or(latest);
    run_number < remote_head.saturating_sub(RECENT_MISSING_GITHUB_RUN_WINDOW)
}

fn artifact_prefix(monitor_key: &str) -> Result<&'static str, String> {
    match monitor_key {
        SOCIAL_MONITOR_KEY => Ok("dashboard-bundle-social-"),
        L_MONITOR_KEY => Ok("dashboard-bundle-l-monitor-"),
        "world_trends" => Ok("dashboard-bundle-world-trends-"),
        _ => Err(format!("Неизвестный ключ мониторинга: {monitor_key}")),
    }
}

#[derive(Debug, Deserialize)]
struct ArtifactList {
    artifacts: Vec<GitHubArtifact>,
}

#[derive(Debug, Deserialize)]
struct GitHubArtifact {
    id: u64,
    name: String,
    expired: bool,
    archive_download_url: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncResult {
    checked_artifacts: usize,
    latest_available_run: Option<i64>,
    latest_remote_run: Option<i64>,
    latest_imported_run: Option<i64>,
    imported_runs: Vec<i64>,
    assistant_imported_runs: usize,
    skipped_dry_runs: Vec<i64>,
    already_present: usize,
    errors: Vec<String>,
}

fn validate_repository(value: &str) -> Result<&str, String> {
    let trimmed = value.trim().trim_matches('/');
    let parts: Vec<&str> = trimmed.split('/').collect();
    if parts.len() != 2 || parts.iter().any(|part| part.is_empty()) {
        return Err("Репозиторий должен быть указан как owner/repository.".to_string());
    }
    let valid = |part: &str| {
        part.chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.'))
    };
    if !valid(parts[0]) || !valid(parts[1]) {
        return Err("Имя репозитория содержит недопустимые символы.".to_string());
    }
    Ok(trimmed)
}

fn artifact_run_number(name: &str, prefix: &str) -> Option<i64> {
    name.strip_prefix(prefix)?.parse::<i64>().ok()
}

fn keep_latest_artifact_per_run(artifacts: &mut Vec<(i64, GitHubArtifact)>) {
    // GitHub can temporarily contain more than one artifact for the same logical
    // monitor run after a corrected bundle is rebuilt. Prefer the newest
    // artifact (higher immutable GitHub artifact ID) so a stale bundle cannot
    // shadow its replacement.
    artifacts.sort_by(|(run_a, artifact_a), (run_b, artifact_b)| {
        run_a
            .cmp(run_b)
            .then_with(|| artifact_b.id.cmp(&artifact_a.id))
    });
    artifacts.dedup_by_key(|(run, _)| *run);
}

fn record_artifact_error(
    errors: &mut Vec<String>,
    db_path: &Path,
    monitor_key: &str,
    run_number: i64,
    artifact_id: u64,
    detail: String,
) {
    let message = format!("run {run_number}: {detail}");
    if let Err(status_error) = db::mark_sync_failed_run(db_path, monitor_key, run_number, artifact_id) {
        errors.push(format!("{message}; не удалось сохранить статус ошибки: {status_error}"));
    } else {
        errors.push(message);
    }
}

pub fn sync_github(db_path: &Path, repository: &str, token: &str, monitor_key: &str) -> Result<SyncResult, String> {
    let repository = validate_repository(repository)?;
    let prefix = artifact_prefix(monitor_key)?;
    let client = Client::builder()
        .user_agent("Monitor-Dashboard/0.4.1")
        .timeout(Duration::from_secs(60))
        .build()
        .map_err(|e| format!("Не удалось создать GitHub client: {e}"))?;

    let mut artifacts: Vec<(i64, GitHubArtifact)> = Vec::new();
    for page in 1..=10 {
        let url = format!(
            "https://api.github.com/repos/{repository}/actions/artifacts?per_page=100&page={page}"
        );
        let mut request = client
            .get(url)
            .header("Accept", "application/vnd.github+json")
            .header("X-GitHub-Api-Version", "2022-11-28");
        if !token.trim().is_empty() {
            request = request.bearer_auth(token.trim());
        }
        let response = request
            .send()
            .map_err(|e| format!("Не удалось обратиться к GitHub Actions API: {e}"))?;
        let status = response.status();
        if !status.is_success() {
            let body = response.text().unwrap_or_default();
            let hint = if status.as_u16() == 401 || status.as_u16() == 403 || status.as_u16() == 404 {
                " Проверьте owner/repository и fine-grained token с read-only доступом к Actions."
            } else {
                ""
            };
            return Err(format!("GitHub API вернул {status}.{hint} {}", body.chars().take(240).collect::<String>()));
        }
        let page_payload: ArtifactList = response
            .json()
            .map_err(|e| format!("GitHub API вернул неожиданный JSON: {e}"))?;
        let page_len = page_payload.artifacts.len();
        for artifact in page_payload.artifacts {
            if artifact.expired {
                continue;
            }
            if let Some(run_number) = artifact_run_number(&artifact.name, prefix) {
                artifacts.push((run_number, artifact));
            }
        }
        if page_len < 100 {
            break;
        }
    }

    keep_latest_artifact_per_run(&mut artifacts);
    let checked_artifacts = artifacts.len();
    let latest_remote_run = artifacts.iter().map(|(run, _)| *run).max();

    let existing_runs: HashSet<i64> = db::sync_run_numbers(db_path, monitor_key)?
        .into_iter()
        .map(|(number, _dry)| number)
        .collect();
    let latest_imported_run = existing_runs.iter().copied().max();
    let known_dry_artifacts = db::sync_dry_artifacts(db_path, monitor_key)?;

    let mut imported_runs = Vec::new();
    let mut skipped_dry_runs = Vec::new();
    let mut already_present = 0usize;
    let mut errors = Vec::new();

    for (run_number, artifact) in artifacts {
        // Fill missed GitHub runs from the recent window even when a newer
        // snapshot was imported first. The older full archive stays cheap.
        if skip_historical_server_artifact(
            run_number, artifact.id, latest_imported_run, latest_remote_run,
            &existing_runs,
        ) {
            continue;
        }
        if known_dry_artifacts.get(&run_number) == Some(&artifact.id) {
            skipped_dry_runs.push(run_number);
            continue;
        }
        let mut request = client
            .get(&artifact.archive_download_url)
            .header("Accept", "application/vnd.github+json")
            .header("X-GitHub-Api-Version", "2022-11-28");
        if !token.trim().is_empty() {
            request = request.bearer_auth(token.trim());
        }
        let response = match request.send() {
            Ok(value) => value,
            Err(error) => {
                record_artifact_error(&mut errors, db_path, monitor_key, run_number, artifact.id, format!("download error: {error}"));
                continue;
            }
        };
        if !response.status().is_success() {
            record_artifact_error(&mut errors, db_path, monitor_key, run_number, artifact.id, format!("GitHub download returned {}", response.status()));
            continue;
        }
        let bytes = match response.bytes() {
            Ok(value) => value,
            Err(error) => {
                record_artifact_error(&mut errors, db_path, monitor_key, run_number, artifact.id, format!("cannot read artifact: {error}"));
                continue;
            }
        };

        let temp_path = std::env::temp_dir().join(format!(
            "monitor-dashboard-artifact-{}-{}.zip",
            artifact.id, run_number
        ));
        if let Err(error) = fs::write(&temp_path, &bytes) {
            record_artifact_error(&mut errors, db_path, monitor_key, run_number, artifact.id, format!("cannot write temporary ZIP: {error}"));
            continue;
        }

        let inspection = importer::inspect_bundle(&temp_path);
        let outcome = match inspection {
            Ok(meta) => {
                if meta.monitor_key != monitor_key {
                    Err(format!("unexpected monitor_key={}", meta.monitor_key))
                } else if meta.run_number.is_some() && meta.run_number != Some(run_number) {
                    Err(format!("artifact name says run {run_number}, bundle says run {:?}", meta.run_number))
                } else if meta.dry_run == Some(true) {
                    db::mark_sync_dry_run(db_path, monitor_key, run_number, artifact.id)?;
                    skipped_dry_runs.push(run_number);
                    Ok(None)
                } else {
                    importer::import_bundle(db_path, &temp_path).map(Some)
                }
            }
            Err(error) => Err(error),
        };

        let _ = fs::remove_file(&temp_path);
        match outcome {
            Ok(Some(result)) => {
                db::clear_sync_status(db_path, monitor_key, run_number)?;
                if result.status == "imported" || result.status == "replaced" {
                    imported_runs.push(run_number);
                } else {
                    already_present += 1;
                }
            }
            Ok(None) => {}
            Err(error) => record_artifact_error(&mut errors, db_path, monitor_key, run_number, artifact.id, error),
        }
    }

    let latest_imported_run = db::sync_run_numbers(db_path, monitor_key)?
        .into_iter()
        .filter(|(_, dry)| !dry)
        .map(|(number, _)| number)
        .max();
    let latest_available_run = latest_imported_run;

    Ok(SyncResult {
        checked_artifacts,
        latest_available_run,
        latest_remote_run,
        latest_imported_run,
        imported_runs,
        assistant_imported_runs: 0,
        skipped_dry_runs,
        already_present,
        errors,
    })
}


#[derive(Debug, Deserialize)]
struct ServerArtifactList {
    artifacts: Vec<ServerArtifact>,
    latest_remote_run: Option<i64>,
    #[serde(default)]
    world_status: Option<serde_json::Value>,
}

#[derive(Debug, Deserialize)]
struct ServerArtifact {
    id: u64,
    name: String,
    run_number: i64,
    #[serde(default)]
    revision: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ServerDownload {
    artifact_id: u64,
    run_number: i64,
    zip_base64: String,
}

fn validate_supabase_base_url(value: &str) -> Result<String, String> {
    let parsed = reqwest::Url::parse(value.trim())
        .map_err(|e| format!("Некорректный Supabase URL: {e}"))?;
    if parsed.scheme() != "https" {
        return Err("Supabase sync разрешён только по HTTPS.".to_string());
    }
    let host = parsed.host_str().unwrap_or_default().to_lowercase();
    if !host.ends_with(".supabase.co") {
        return Err("Разрешён только домен Supabase.".to_string());
    }
    Ok(value.trim().trim_end_matches('/').to_string())
}

fn server_post_json<T: for<'de> Deserialize<'de>>(
    client: &Client,
    base_url: &str,
    anon_key: &str,
    access_token: &str,
    body: serde_json::Value,
) -> Result<T, String> {
    let url = format!("{base_url}/functions/v1/monitor-sync");
    let response = client
        .post(url)
        .header("apikey", anon_key.trim())
        .bearer_auth(access_token.trim())
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .json(&body)
        .send()
        .map_err(|e| format!("Не удалось обратиться к серверу синхронизации: {e}"))?;
    let status = response.status();
    let text = response.text().map_err(|e| format!("Не удалось прочитать ответ сервера синхронизации: {e}"))?;
    if !status.is_success() {
        return Err(format!("SERVER_SYNC_{}: {}", status.as_u16(), text));
    }
    serde_json::from_str(&text).map_err(|e| format!("Сервер синхронизации вернул неожиданный JSON: {e}; body={text}"))
}

fn validate_download_digest(bytes: &[u8], expected: &str) -> Result<(), String> {
    use sha2::{Digest, Sha256};
    if hex::encode(Sha256::digest(bytes)) != expected {
        return Err("SERVER_SYNC_ZIP_CHECKSUM_MISMATCH".into());
    }
    Ok(())
}

// The previous server ignores response_format and returns JSON. Accept that
// contract too, so server and desktop can be upgraded independently.
fn server_download_zip(
    client: &Client, base_url: &str, anon_key: &str, access_token: &str,
    mut body: serde_json::Value, artifact_id: u64, run_number: i64,
) -> Result<Vec<u8>, String> {
    body["response_format"] = serde_json::json!("zip-v1");
    let expected_revision = body["fallback_revision"].as_str().map(str::to_owned);
    let response = client.post(format!("{base_url}/functions/v1/monitor-sync"))
        .header("apikey", anon_key.trim())
        .bearer_auth(access_token.trim())
        .json(&body).send()
        .map_err(|e| format!("Не удалось скачать ZIP: {e}"))?;
    let status = response.status();
    if !status.is_success() {
        let detail = response.text().unwrap_or_default();
        return Err(format!("SERVER_SYNC_{}: {}", status.as_u16(), detail.chars().take(400).collect::<String>()));
    }
    let is_zip = response.headers().get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.split(';').next().is_some_and(|v| v.trim().eq_ignore_ascii_case("application/zip")));
    if is_zip {
        let header = |name: &str| response.headers().get(name)
            .and_then(|v| v.to_str().ok()).unwrap_or("").to_owned();
        if header("x-monitor-artifact-id").parse::<u64>().ok() != Some(artifact_id)
            || header("x-monitor-run-number").parse::<i64>().ok() != Some(run_number) {
            return Err("SERVER_SYNC_ZIP_METADATA_MISMATCH".into());
        }
        if let Some(expected) = expected_revision.as_deref() {
            if header("x-monitor-revision") != expected {
                return Err("SERVER_SYNC_FALLBACK_REVISION_MISMATCH".into());
            }
        }
        let digest = header("x-monitor-sha256");
        let bytes = response.bytes().map_err(|e| e.to_string())?.to_vec();
        validate_download_digest(&bytes, &digest)?;
        return Ok(bytes);
    }
    if expected_revision.is_some() {
        return Err("SERVER_SYNC_FALLBACK_REVISION_UNCONFIRMED".into());
    }
    let download: ServerDownload = response.json().map_err(|e| format!("SERVER_SYNC_INVALID_LEGACY_RESPONSE: {e}"))?;
    if download.artifact_id != artifact_id || download.run_number != run_number {
        return Err("SERVER_SYNC_ARTIFACT_METADATA_MISMATCH".into());
    }
    use base64::Engine as _;
    base64::engine::general_purpose::STANDARD.decode(download.zip_base64.as_bytes())
        .map_err(|e| format!("invalid base64 artifact: {e}"))
}

fn world_sync_cache(db_path:&Path)->Result<serde_json::Value,String>{
    let conn=db::open_database(db_path)?;
    let mut stmt=conn.prepare("SELECT d.document_uid,json_extract(mi.raw_json,'$.provenance.delivery_sha256'),CASE WHEN d.full_text_quality='FULL_TEXT' AND length(d.full_text)>0 THEN d.full_text_sha256 ELSE NULL END FROM documents d JOIN monitor_items mi ON mi.document_id=d.id JOIN monitors m ON m.id=mi.monitor_id WHERE m.monitor_key='world_trends' LIMIT 10000").map_err(|e|e.to_string())?;
    let mut documents=serde_json::Map::new();let mut texts=serde_json::Map::new();
    let rows=stmt.query_map([],|r|Ok((r.get::<_,String>(0)?,r.get::<_,Option<String>>(1)?,r.get::<_,Option<String>>(2)?))).map_err(|e|e.to_string())?;
    for row in rows {let(uid,hash,body)=row.map_err(|e|e.to_string())?;
        if let Some(hash)=hash {documents.insert(uid.clone(),serde_json::Value::String(hash));}
        if let Some(hash)=body {texts.insert(uid,serde_json::Value::String(hash));}
    }
    Ok(serde_json::json!({"documents":documents,"full_texts":texts}))
}

fn verified_artifact_key(base_url: &str, monitor_key: &str, artifact_id: u64) -> String {
    format!("sync.verified-artifact.v1:{base_url}:{monitor_key}:{artifact_id}")
}

fn server_artifact_unchanged(
    db_path: &Path, base_url: &str, monitor_key: &str, run_number: i64,
    artifact_id: u64, existing_runs: &HashSet<i64>,
) -> Result<bool, String> {
    // GitHub artifact IDs are immutable. Private storage IDs can keep their ID
    // after replacement, so their content must continue to be checked.
    if artifact_id >= STORAGE_FALLBACK_ID_BASE || !existing_runs.contains(&run_number) {
        return Ok(false);
    }
    let expected = format!("{APP_VERSION}:{run_number}");
    Ok(db::get_app_setting(db_path, &verified_artifact_key(base_url, monitor_key, artifact_id))?
        .as_deref() == Some(expected.as_str()))
}

fn fallback_receipt_value(run: i64, revision: Option<&str>) -> Option<String> {
    revision.filter(|v| v.len() == 64 && v.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase()))
        .map(|v| format!("{APP_VERSION}:{run}:{v}"))
}

fn fallback_artifact_unchanged(
    db_path: &Path, base_url: &str, monitor_key: &str, run: i64, id: u64,
    revision: Option<&str>, existing_runs: &HashSet<i64>,
) -> Result<bool, String> {
    if id < STORAGE_FALLBACK_ID_BASE || !existing_runs.contains(&run) { return Ok(false); }
    let Some(expected) = fallback_receipt_value(run, revision) else { return Ok(false); };
    Ok(db::get_app_setting(db_path, &verified_artifact_key(base_url, monitor_key, id))?
        .as_deref() == Some(expected.as_str()))
}

fn sync_server_github(
    db_path: &Path,
    base_url: &str,
    anon_key: &str,
    access_token: &str,
    monitor_key: &str,
) -> Result<SyncResult, String> {
    if anon_key.trim().is_empty() || access_token.trim().is_empty() {
        return Err("Для серверной синхронизации требуется активная Supabase-сессия.".to_string());
    }
    let base_url = validate_supabase_base_url(base_url)?;
    let prefix = artifact_prefix(monitor_key)?;
    let client = Client::builder()
        .user_agent("Monitor-Dashboard/0.7.37")
        .timeout(Duration::from_secs(90))
        .build()
        .map_err(|e| format!("Не удалось создать server sync client: {e}"))?;

    let payload: ServerArtifactList = server_post_json(
        &client,
        &base_url,
        anon_key,
        access_token,
        serde_json::json!({ "action": "list", "monitor_key": monitor_key, "app_version": APP_VERSION }),
    )?;

    if monitor_key=="world_trends" {
        if let Some(status)=&payload.world_status {let conn=db::open_database(db_path)?;db::cache_world_status(&conn,status)?;}
    }
    let mut artifacts: Vec<(i64, ServerArtifact)> = payload.artifacts.into_iter()
        .filter(|artifact| artifact_run_number(&artifact.name, prefix) == Some(artifact.run_number))
        .map(|artifact| (artifact.run_number, artifact))
        .collect();
    artifacts.sort_by_key(|(run, _)| *run);

    let checked_artifacts = artifacts.len();
    let latest_remote_run = payload.latest_remote_run.or_else(|| artifacts.iter().map(|(run, _)| *run).max());

    let existing_runs: HashSet<i64> = db::sync_run_numbers(db_path, monitor_key)?
        .into_iter()
        .map(|(number, _dry)| number)
        .collect();
    let latest_imported_run = existing_runs.iter().copied().max();
    let known_dry_artifacts = db::sync_dry_artifacts(db_path, monitor_key)?;

    let mut imported_runs = Vec::new();
    let mut skipped_dry_runs = Vec::new();
    let mut already_present = 0usize;
    let mut errors = Vec::new();

    for (run_number, artifact) in artifacts {
        if skip_historical_server_artifact(
            run_number, artifact.id, latest_imported_run, latest_remote_run,
            &existing_runs,
        ) {
            continue;
        }
        if known_dry_artifacts.get(&run_number) == Some(&artifact.id) {
            skipped_dry_runs.push(run_number);
            continue;
        }

        let fallback_revision = if artifact.id >= STORAGE_FALLBACK_ID_BASE
            && fallback_receipt_value(run_number, artifact.revision.as_deref()).is_some() {
            artifact.revision.as_deref()
        } else { None };
        if server_artifact_unchanged(db_path, &base_url, monitor_key, run_number, artifact.id, &existing_runs)?
            || fallback_artifact_unchanged(db_path, &base_url, monitor_key, run_number, artifact.id, fallback_revision, &existing_runs)? {
            already_present += 1;
            continue;
        }

        let bytes = match server_download_zip(
            &client,
            &base_url,
            anon_key,
            access_token,
            serde_json::json!({
                "action": "download",
                "monitor_key": monitor_key,
                "artifact_id": artifact.id,
                "app_version": APP_VERSION,
                "fallback_revision": fallback_revision,
                "world_cache": if monitor_key=="world_trends" {world_sync_cache(db_path)?} else {serde_json::Value::Null},
            }),
            artifact.id, run_number,
        ) {
            Ok(value) => value,
            Err(error) => {
                record_artifact_error(&mut errors, db_path, monitor_key, run_number, artifact.id, error);
                continue;
            }
        };
        let temp_path = std::env::temp_dir().join(format!(
            "monitor-dashboard-server-artifact-{}-{}.zip",
            artifact.id, run_number
        ));
        if let Err(error) = fs::write(&temp_path, &bytes) {
            record_artifact_error(&mut errors, db_path, monitor_key, run_number, artifact.id, format!("cannot write temporary ZIP: {error}"));
            continue;
        }

        let inspection = importer::inspect_bundle(&temp_path);
        let outcome = match inspection {
            Ok(meta) => {
                if meta.monitor_key != monitor_key {
                    Err(format!("unexpected monitor_key={}", meta.monitor_key))
                } else if meta.run_number.is_some() && meta.run_number != Some(run_number) {
                    Err(format!("artifact name says run {run_number}, bundle says run {:?}", meta.run_number))
                } else if meta.dry_run == Some(true) {
                    db::mark_sync_dry_run(db_path, monitor_key, run_number, artifact.id)?;
                    skipped_dry_runs.push(run_number);
                    Ok(None)
                } else {
                    let result=importer::import_bundle(db_path, &temp_path);
                    if monitor_key=="world_trends" && result.as_ref().err().is_some_and(|e|e.contains("WORLD_DELTA_CACHE_MISS")) {
                        let bytes=server_download_zip(&client,&base_url,anon_key,access_token,serde_json::json!({"action":"download","monitor_key":monitor_key,"artifact_id":artifact.id,"app_version":APP_VERSION}),artifact.id,run_number)?;
                        fs::write(&temp_path,bytes).map_err(|e|e.to_string())?;
                        let meta=importer::inspect_bundle(&temp_path)?;
                        if meta.monitor_key!=monitor_key||meta.run_number!=Some(run_number)||meta.dry_run==Some(true){return Err("WORLD_RECOVERY_BUNDLE_MISMATCH".into());}
                        importer::import_bundle(db_path,&temp_path).map(Some)
                    } else {result.map(Some)}
                }
            }
            Err(error) => Err(error),
        };

        let _ = fs::remove_file(&temp_path);
        match outcome {
            Ok(Some(result)) => {
                // Commit the marker only after a fully validated successful
                // import/hash check. A new app version rechecks it once.
                let receipt = if artifact.id < STORAGE_FALLBACK_ID_BASE {
                    Some(format!("{APP_VERSION}:{run_number}"))
                } else { fallback_receipt_value(run_number, fallback_revision) };
                if let Some(receipt) = receipt {
                    db::set_app_setting(db_path,
                        &verified_artifact_key(&base_url, monitor_key, artifact.id), &receipt)?;
                }
                db::clear_sync_status(db_path, monitor_key, run_number)?;
                if result.status == "imported" || result.status == "replaced" {
                    imported_runs.push(run_number);
                } else {
                    already_present += 1;
                }
            }
            Ok(None) => {}
            Err(error) => record_artifact_error(&mut errors, db_path, monitor_key, run_number, artifact.id, error),
        }
    }

    let latest_imported_run = db::sync_run_numbers(db_path, monitor_key)?
        .into_iter()
        .filter(|(_, dry)| !dry)
        .map(|(number, _)| number)
        .max();

    Ok(SyncResult {
        checked_artifacts,
        latest_available_run: latest_imported_run,
        latest_remote_run,
        latest_imported_run,
        imported_runs,
        assistant_imported_runs: 0,
        skipped_dry_runs,
        already_present,
        errors,
    })
}


#[cfg(test)]
mod tests {
    use super::*;

    // Exercise the real reqwest transport and both negotiated response formats.
    #[test]
    fn zip_transport_accepts_binary_and_legacy_and_rejects_mismatch() {
        use std::io::{Read, Write};
        use std::net::TcpListener;
        fn download(headers: &str, body: &[u8]) -> Result<Vec<u8>, String> {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let addr = listener.local_addr().unwrap();
            let reply = format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n{}\r\n", body.len(), headers);
            let body = body.to_vec();
            let handle = std::thread::spawn(move || {
                let (mut stream, _) = listener.accept().unwrap();
                stream.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
                let mut received = Vec::new();
                let mut buf = [0u8; 4096];
                loop {
                    let n = stream.read(&mut buf).unwrap();
                    if n == 0 { break; }
                    received.extend_from_slice(&buf[..n]);
                    if let Some(pos) = received.windows(4).position(|w| w == b"\r\n\r\n") {
                        let head = String::from_utf8_lossy(&received[..pos]);
                        let length = head.lines().find_map(|line| {
                            let (key, val) = line.split_once(':')?;
                            if key.eq_ignore_ascii_case("content-length") { val.trim().parse::<usize>().ok() } else { None }
                        }).unwrap_or(0);
                        if received.len() >= pos + 4 + length {
                            assert!(String::from_utf8_lossy(&received[pos + 4..]).contains("zip-v1"));
                            break;
                        }
                    }
                }
                stream.write_all(reply.as_bytes()).unwrap();
                stream.write_all(&body).unwrap();
            });
            let client = Client::builder().timeout(Duration::from_secs(5)).no_proxy().build().unwrap();
            let result = server_download_zip(&client, &format!("http://{addr}"), "anon", "token",
                serde_json::json!({"action":"download"}), 123, 17);
            handle.join().unwrap();
            result
        }
        let good = "Content-Type: application/zip\r\nX-Monitor-Artifact-Id: 123\r\nX-Monitor-Run-Number: 17\r\nX-Monitor-Sha256: ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad\r\n";
        assert_eq!(download(good, b"abc").unwrap(), b"abc");
        assert!(download(good, b"abd").is_err());
        assert!(download(&good.replace("Id: 123", "Id: 124"), b"abc").is_err());
        assert_eq!(download("Content-Type: application/json\r\n",
            br#"{"artifact_id":123,"run_number":17,"zip_base64":"YWJj"}"#).unwrap(), b"abc");
    }

    #[test]
    fn fallback_receipt_requires_current_revision_and_existing_run() {
        let nonce = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("fallback-sync-{}-{nonce}", std::process::id()));
        let path = dir.join("db.sqlite");
        db::initialize_database(&path).unwrap();
        let runs = HashSet::from([17]);
        let base = "https://project.supabase.co";
        let key = "social_economic";
        let id = STORAGE_FALLBACK_ID_BASE + 17;
        let rev = "a".repeat(64);
        let changed = "b".repeat(64);
        assert!(!fallback_artifact_unchanged(&path, base, key, 17, id, Some(&rev), &runs).unwrap());
        db::set_app_setting(&path, &verified_artifact_key(base, key, id), &fallback_receipt_value(17, Some(&rev)).unwrap()).unwrap();
        assert!(fallback_artifact_unchanged(&path, base, key, 17, id, Some(&rev), &runs).unwrap());
        assert!(!fallback_artifact_unchanged(&path, base, key, 17, id, Some(&changed), &runs).unwrap());
        assert!(!fallback_artifact_unchanged(&path, base, key, 17, id, None, &runs).unwrap());
        assert!(!fallback_artifact_unchanged(&path, base, key, 17, id, Some(&rev), &HashSet::new()).unwrap());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn binary_download_rejects_missing_or_corrupted_checksum() {
        let expected = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        assert!(validate_download_digest(b"abc", expected).is_ok());
        assert!(validate_download_digest(b"abd", expected).is_err());
        assert!(validate_download_digest(b"abc", "").is_err());
    }

    #[test]
    fn verified_artifact_skips_download_only_for_the_same_endpoint_run_and_app_version() {
        let nonce = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("verified-sync-{}-{nonce}", std::process::id()));
        let path = dir.join("db.sqlite");
        db::initialize_database(&path).unwrap();
        let runs = HashSet::from([17]);
        let base = "https://project.supabase.co";
        let key = verified_artifact_key(base, "world_trends", 123);
        assert!(!server_artifact_unchanged(&path, base, "world_trends", 17, 123, &runs).unwrap());
        db::set_app_setting(&path, &key, &format!("{APP_VERSION}:17")).unwrap();
        assert!(server_artifact_unchanged(&path, base, "world_trends", 17, 123, &runs).unwrap());
        assert!(!server_artifact_unchanged(&path, base, "world_trends", 17, 124, &runs).unwrap());
        assert!(!server_artifact_unchanged(&path, base, "lukashenko", 17, 123, &runs).unwrap());
        assert!(!server_artifact_unchanged(&path, "https://other.supabase.co", "world_trends", 17, 123, &runs).unwrap());
        assert!(!server_artifact_unchanged(&path, base, "world_trends", 18, 123, &HashSet::from([18])).unwrap());
        assert!(!server_artifact_unchanged(&path, base, "world_trends", 17, 123, &HashSet::new()).unwrap());
        db::set_app_setting(&path, &key, "previous-version:17").unwrap();
        assert!(!server_artifact_unchanged(&path, base, "world_trends", 17, 123, &runs).unwrap());
        let fallback = STORAGE_FALLBACK_ID_BASE + 17;
        db::set_app_setting(&path, &verified_artifact_key(base, "world_trends", fallback), &format!("{APP_VERSION}:17")).unwrap();
        assert!(!server_artifact_unchanged(&path, base, "world_trends", 17, fallback, &runs).unwrap());
        let _ = fs::remove_dir_all(dir);
    }

    fn artifact(id: u64, name: &str) -> GitHubArtifact {
        GitHubArtifact {
            id,
            name: name.to_string(),
            expired: false,
            archive_download_url: format!("https://example.test/{id}.zip"),
        }
    }

    #[test]
    fn run_221_222_missing_after_223_are_backfilled_from_github() {
        let existing = HashSet::from([220_i64, 223_i64, 224_i64]);
        for run in [221, 222] {
            assert!(!skip_historical_server_artifact(
                run, 15_000_000_000 + run as u64, Some(224), Some(224),
                &existing,
            ));
        }
        // Downloading all earlier history would make startup expensive.
        assert!(skip_historical_server_artifact(
            210, 15_000_000_210, Some(224), Some(224), &existing,
        ));
        // Known runs are not re-downloaded unless they are the latest.
        assert!(skip_historical_server_artifact(
            220, 15_000_000_220, Some(224), Some(224), &existing,
        ));
        assert!(!skip_historical_server_artifact(
            224, 15_000_000_224, Some(224), Some(224), &existing,
        ));
    }

    #[test]
    fn private_supabase_late_publish_remains_backfillable() {
        let existing = HashSet::from([222_i64, 224_i64]);
        assert!(!skip_historical_server_artifact(
            223, STORAGE_FALLBACK_ID_BASE + 223, Some(224), Some(224),
            &existing,
        ));
        assert!(skip_historical_server_artifact(
            222, STORAGE_FALLBACK_ID_BASE + 222, Some(224), Some(224),
            &existing,
        ));
        // Much older missing GitHub runs remain excluded; Supabase objects
        // preserve the special late-publication behaviour.
        assert!(!skip_historical_server_artifact(
            180, STORAGE_FALLBACK_ID_BASE + 180, Some(224), Some(224),
            &existing,
        ));
    }

    #[test]
    fn duplicate_run_prefers_newest_artifact() {
        let mut artifacts = vec![
            (137, artifact(11272837363, "dashboard-bundle-l-monitor-137")),
            (136, artifact(11270000000, "dashboard-bundle-l-monitor-136")),
            (137, artifact(11274343220, "dashboard-bundle-l-monitor-137")),
        ];

        keep_latest_artifact_per_run(&mut artifacts);

        assert_eq!(artifacts.len(), 2);
        assert_eq!(artifacts[0].0, 136);
        assert_eq!(artifacts[1].0, 137);
        assert_eq!(artifacts[1].1.id, 11274343220);
    }
}


/// Each feed is attempted even when the other one is temporarily unavailable.
pub fn sync_server(db_path:&Path,base_url:&str,anon_key:&str,access_token:&str,monitor_key:&str)->Result<SyncResult,String>{
    if monitor_key!=L_MONITOR_KEY{return sync_server_github(db_path,base_url,anon_key,access_token,monitor_key);}
    let assistant=sync_assistant(db_path,base_url,anon_key,access_token);
    let github=sync_server_github(db_path,base_url,anon_key,access_token,monitor_key);
    match (github,assistant){
        (Ok(mut result),Ok(n))=>{result.assistant_imported_runs=n;Ok(result)},
        (Ok(mut result),Err(error))=>{result.errors.push(format!("Помощник: {error}"));Ok(result)},
        (Err(error),Ok(n))=>Ok(SyncResult{checked_artifacts:0,latest_available_run:None,latest_remote_run:None,latest_imported_run:None,imported_runs:vec![],assistant_imported_runs:n,skipped_dry_runs:vec![],already_present:0,errors:vec![format!("GitHub: {error}")]}),
        (Err(a),Err(b))=>Err(format!("GitHub: {a}; помощник: {b}")),
    }
}

pub fn sync_assistant(db_path:&Path,base_url:&str,anon_key:&str,access_token:&str)->Result<usize,String>{
    let base_url=validate_supabase_base_url(base_url)?;
    let client=Client::builder().timeout(Duration::from_secs(120)).build().map_err(|e|e.to_string())?;
    let post=|body:serde_json::Value|->Result<serde_json::Value,String>{
        let response=client.post(format!("{base_url}/functions/v1/l-news-collector")).header("apikey",anon_key).bearer_auth(access_token).json(&body).send().map_err(|e|e.to_string())?;
        let status=response.status();let value:serde_json::Value=response.json().map_err(|e|e.to_string())?;
        if !status.is_success(){return Err(format!("HTTP {}: {}",status.as_u16(),value));}Ok(value)
    };
    let manifest=post(serde_json::json!({"action":"manifest"}))?;
    let runs=manifest["runs"].as_array().ok_or("Нет списка запусков помощника")?;
    let mut imported=0;
    for run in runs.iter().rev(){
        let id=run["id"].as_str().ok_or("Нет UUID запуска помощника")?;
        let revision=run["revision"].to_string();let key=format!("l-assistant-revision:v3:{base_url}:{id}");
        if db::get_app_setting(db_path,&key)?.as_deref()==Some(&revision){continue;}
        let bundle=post(serde_json::json!({"action":"download","run_id":id}))?;
        // Save the revision actually downloaded, since collection may advance
        // while the manifest is in flight.
        let downloaded_revision=bundle["revision"].to_string();
        importer::import_collector_bundle(db_path,bundle)?;
        db::set_app_setting(db_path,&key,&downloaded_revision)?;imported+=1;
    }
    Ok(imported)
}

