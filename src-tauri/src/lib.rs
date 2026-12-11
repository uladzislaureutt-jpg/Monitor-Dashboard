mod db;
mod fulltext;
mod importer;
mod operator_seed;
mod identity;
mod models;
mod perf;
mod networks_sync;
mod report;
mod sync;
mod transcription_coverage;
mod updates;

use std::io::Read;
use std::path::PathBuf;
use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};

use tauri::{AppHandle, Manager, State};
use tauri_plugin_clipboard_manager::ClipboardExt;

use models::{
    ArchiveFacets, ArchivePage, DashboardOverview, DatabaseStats, EditorialSource, ImportResult, PublicationSummary, RunSummary,
    RunPublication, SourceSummary, ModerationFlagInput, ModerationExclusionInput,
};

#[derive(Clone)]
struct AppState {
    db_path: PathBuf,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct TikTokTranscriptSegment {
    start: f64,
    end: f64,
    text: String,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct TikTokTranscriptResult {
    title: String,
    url: String,
    text: String,
    language: String,
    duration: f64,
    model: String,
    segments: Vec<TikTokTranscriptSegment>,
    warnings: Vec<String>,
}


#[tauri::command]
fn get_database_stats(state: State<'_, AppState>, monitor_key: String) -> Result<DatabaseStats, String> {
    perf::measure(&state.db_path, "database_stats", &monitor_key, || db::database_stats(&state.db_path, &monitor_key))
}

#[tauri::command]
fn get_performance_report(state: State<'_, AppState>) -> String {
    perf::recent_summary(&state.db_path)
}

#[tauri::command]
fn record_ui_longtask(state: State<'_, AppState>, monitor_key: String, elapsed_ms: u64) {
    perf::record_ui_longtask(&state.db_path, &monitor_key, elapsed_ms);
}

#[tauri::command]
fn list_runs(state: State<'_, AppState>, monitor_key: String) -> Result<Vec<RunSummary>, String> {
    perf::measure(&state.db_path, "list_runs", &monitor_key, || db::list_runs(&state.db_path, &monitor_key))
}

#[tauri::command]
fn list_l_monitor_run_publications(
    state: State<'_, AppState>,
    run_id: i64,
) -> Result<Vec<RunPublication>, String> {
    db::l_monitor_run_publications(&state.db_path, run_id)
}

/** Import the public metadata-only networks.v1 export without invoking scrapers. */
#[tauri::command]
fn read_networks_jsonl(path: String) -> Result<String, String> {
    const LIMIT: u64 = 22 * 1024 * 1024;
    let path = PathBuf::from(path);
    let ext = path.extension().and_then(|v| v.to_str()).unwrap_or("").to_ascii_lowercase();
    let metadata = std::fs::metadata(&path).map_err(|e| format!("Файл недоступен: {e}"))?;
    if !metadata.is_file() || metadata.len() == 0 || metadata.len() > 80 * 1024 * 1024 {
        return Err("Некорректный или слишком большой файл Networks.".to_string());
    }
    if ext == "jsonl" {
        if metadata.len() > LIMIT { return Err("JSONL превышает лимит 22 МБ.".to_string()); }
        return std::fs::read_to_string(&path).map_err(|e| format!("Не удалось прочитать JSONL: {e}"));
    }
    if ext != "zip" { return Err("Выберите networks_cards.jsonl или ZIP-артефакт.".to_string()); }
    let file = std::fs::File::open(&path).map_err(|e| e.to_string())?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| format!("Некорректный ZIP: {e}"))?;
    let mut matching = None;
    for index in 0..archive.len() {
        let name = archive.by_index(index)
            .map_err(|e| e.to_string())?
            .name()
            .map_err(|e| format!("Некорректное имя элемента ZIP: {e}"))?
            .to_string();
        if name.rsplit('/').next() == Some("networks_cards.jsonl") {
            if matching.is_some() { return Err("В архиве несколько networks_cards.jsonl. Уточните файл.".to_string()); }
            matching = Some(index);
        }
    }
    let index = matching.ok_or_else(|| "ZIP не содержит networks_cards.jsonl.".to_string())?;
    let mut source = archive.by_index(index).map_err(|e| e.to_string())?;
    if source.size() > LIMIT { return Err("Содержимое JSONL превышает лимит 22 МБ.".to_string()); }
    let mut text = String::new();
    source.take(LIMIT + 1).read_to_string(&mut text)
        .map_err(|e| format!("Не удалось прочитать JSONL из ZIP: {e}"))?;
    if text.len() as u64 > LIMIT { return Err("Содержимое архива превышает лимит 22 МБ.".to_string()); }
    Ok(text)
}

#[tauri::command]
fn import_dashboard_bundle(path: String, state: State<'_, AppState>) -> Result<ImportResult, String> {
    let path = PathBuf::from(path);
    perf::measure(&state.db_path, "manual_import", "all", || importer::import_bundle(&state.db_path, &path))
}

#[tauri::command]
async fn get_dashboard_overview(
    monitor_key: String,
    period_days: Option<i64>,
    state: State<'_, AppState>,
) -> Result<DashboardOverview, String> {
    let path = state.db_path.clone();
    tauri::async_runtime::spawn_blocking(move || {
        perf::measure(&path, "dashboard", &monitor_key, || db::dashboard_overview(&path, &monitor_key, period_days))
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn get_world_trends_overview(period_days: i64, state: State<'_, AppState>) -> Result<crate::models::WorldTrendsOverview, String> {
    let path = state.db_path.clone();
    tauri::async_runtime::spawn_blocking(move || {
        perf::measure(&path, "world_trends", "world_trends", || db::world_trends_overview(&path, period_days))
    }).await.map_err(|e| e.to_string())?
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
fn list_publications(
    monitor_key: String,
    query: String,
    period_days: Option<i64>,
    category: String,
    region: String,
    source: String,
    sources: Option<Vec<String>>,
    sort: String,
    limit: i64,
    offset: i64,
    state: State<'_, AppState>,
) -> Result<ArchivePage, String> {
    perf::measure(&state.db_path, "archive", &monitor_key, || db::list_publications(
        &state.db_path,
        &monitor_key,
        &query,
        period_days,
        &category,
        &region,
        &source,
        sources.as_deref().unwrap_or(&[]),
        &sort,
        limit,
        offset,
    ))
}

#[tauri::command]
fn list_topic_bucket_publications(
    monitor_key: String,
    category: String,
    bucket: String,
    limit: i64,
    state: State<'_, AppState>,
) -> Result<Vec<PublicationSummary>, String> {
    db::list_topic_bucket_publications(
        &state.db_path,
        &monitor_key,
        &category,
        &bucket,
        limit,
    )
}

#[tauri::command]
fn get_archive_facets(
    monitor_key: String,
    state: State<'_, AppState>,
) -> Result<ArchiveFacets, String> {
    perf::measure(&state.db_path, "archive_facets", &monitor_key, || db::archive_facets(&state.db_path, &monitor_key))
}

#[tauri::command]
fn list_sources(
    monitor_key: String,
    period_days: Option<i64>,
    state: State<'_, AppState>,
) -> Result<Vec<SourceSummary>, String> {
    perf::measure(&state.db_path, "list_sources", &monitor_key, || db::list_sources(&state.db_path, &monitor_key, period_days))
}

#[tauri::command]
fn get_editorial_source(
    monitor_key: String,
    document_uid: String,
    state: State<'_, AppState>,
) -> Result<Option<EditorialSource>, String> {
    db::editorial_source(&state.db_path, &monitor_key, &document_uid)
}

#[tauri::command]
fn hydrate_report_full_texts(
    monitor_key: String,
    document_uids: Vec<String>,
    state: State<'_, AppState>,
) -> Result<Vec<fulltext::FullTextHydrationResult>, String> {
    fulltext::hydrate_selected(&state.db_path, &monitor_key, &document_uids)
}

#[tauri::command]
fn fetch_known_source_article(url: String, state: State<'_, AppState>) -> Result<fulltext::KnownSourceArticleResult, String> {
    fulltext::fetch_known_source_article(&state.db_path, &url)
}

#[tauri::command]
fn resolve_known_source_article(
    url: String,
    state: State<'_, AppState>,
) -> Result<fulltext::KnownSourceMetadataResult, String> {
    fulltext::resolve_known_source(&state.db_path, &url)
}

#[tauri::command]
fn read_clipboard_text(app: AppHandle) -> Result<String, String> {
    app.clipboard().read_text().map_err(|e| format!("Не удалось прочитать буфер обмена: {e}"))
}

#[tauri::command]
fn write_clipboard_text(text: String, app: AppHandle) -> Result<(), String> {
    app.clipboard().write_text(text).map_err(|e| format!("Не удалось записать в буфер обмена: {e}"))
}

#[tauri::command]
fn call_supabase_edge(
    base_url: String,
    anon_key: String,
    slug: String,
    access_token: Option<String>,
    body: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let parsed = reqwest::Url::parse(base_url.trim())
        .map_err(|e| format!("Некорректный Supabase URL: {e}"))?;
    if parsed.scheme() != "https" {
        return Err("Supabase Edge Functions разрешены только по HTTPS.".to_string());
    }
    let host = parsed.host_str().unwrap_or_default().to_lowercase();
    if !host.ends_with(".supabase.co") {
        return Err("Разрешён только домен Supabase.".to_string());
    }
    if slug.is_empty() || !slug.chars().all(|ch| ch.is_ascii_alphanumeric() || ch == '-') {
        return Err("Некорректное имя Edge Function.".to_string());
    }
    let base = base_url.trim().trim_end_matches('/');
    let url = format!("{base}/functions/v1/{slug}");
    let client = reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| format!("Не удалось создать HTTP-клиент: {e}"))?;
    let mut request = client.post(url)
        .header("apikey", anon_key.trim())
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .json(&body);
    if let Some(token) = access_token.filter(|value| !value.trim().is_empty()) {
        request = request.bearer_auth(token);
    }
    let response = request.send().map_err(|e| format!("EDGE_NETWORK: {e}"))?;
    let status = response.status();
    let text = response.text().map_err(|e| format!("EDGE_RESPONSE: {e}"))?;
    if !status.is_success() {
        return Err(format!("EDGE_{}: {}", status.as_u16(), text));
    }
    if text.trim().is_empty() {
        return Ok(serde_json::Value::Null);
    }
    serde_json::from_str(&text).map_err(|e| format!("EDGE_JSON: {e}; body={text}"))
}

// FFmpeg's silencedetect is a FREE, local acoustic check, not speech recognition.
// Failed diagnostics are nonfatal: never suppress warnings without acoustic evidence.
fn detect_acoustic_silence(audio: &std::path::Path, ffmpeg: &std::path::Path, duration: f64)
    -> Option<Vec<transcription_coverage::SilenceSpan>> {
    let output=Command::new(ffmpeg)
        .args(["-hide_banner","-loglevel","info","-nostdin","-i"])
        .arg(audio).args(["-af","silencedetect=noise=-38dB:d=0.6","-f","null","-"])
        .output().ok()?;
    if !output.status.success(){return None;}
    Some(transcription_coverage::parse_silence(&String::from_utf8_lossy(&output.stderr),duration))
}

fn transcribe_audio_chunks(audio: &std::path::Path, app: &AppHandle, base_url: &str, anon_key: &str, access_token: &str) -> Result<(String, String, f64, String, Vec<TikTokTranscriptSegment>, Vec<String>), String> {
    let ffmpeg = app.path().resolve("binaries/ffmpeg.exe", tauri::path::BaseDirectory::Resource).map_err(|e|e.to_string())?;
    let size = std::fs::metadata(audio).map_err(|e|e.to_string())?.len();
    let duration_estimate = (size as f64 * 8.0 / 32000.0).max(1.0);
    let count = (duration_estimate / 45.0).ceil().max(1.0) as usize;
    // Acoustic verification is run ONCE over the already-compressed MP3.
    // This introduces no Whisper calls or paid services.
    let silent_intervals=detect_acoustic_silence(audio,&ffmpeg,duration_estimate);
    if count > 240 { return Err("Запись слишком длинная для одного запуска.".to_string()); }
    let client=reqwest::blocking::Client::builder().timeout(std::time::Duration::from_secs(150)).build().map_err(|e|e.to_string())?;
    let endpoint=format!("{}/functions/v1/media-transcribe",base_url.trim().trim_end_matches('/'));
    let mut parts=Vec::new();
    let mut segments=Vec::new();
    let mut warnings=Vec::new();
    let mut language=String::new();
    let mut model=String::new();
    let mut duration=0.0_f64;
    // The Groq rate limit covers many requests per minute. Once a 429 was
    // observed while transcribing this video, route the remaining chunks to
    // existing CF Whisper fallback rather than repeatedly hammering Groq.
    let mut groq_rate_limited=false;
    for index in 0..count {
        // Three seconds of context on BOTH sides of each 45-second segment.
        // Select the transcript only from the segment's OWN 45-second interval.
        let boundary=index as f64*45.0;
        let offset=(boundary-3.0).max(0.0);
        let length=45.0 + (boundary-offset) + 3.0;
        let chunk=audio.with_file_name(format!("chunk-{}-{}.mp3",std::process::id(),index));
        let converted=Command::new(&ffmpeg).args(["-hide_banner","-loglevel","error","-nostdin","-y","-ss"])
            .arg(format!("{offset:.3}")).arg("-i").arg(audio).arg("-t").arg(format!("{length:.3}"))
            .args(["-ac","1","-ar","16000","-codec:a","libmp3lame","-b:a","48k"])
            .arg(&chunk).output().map_err(|e|e.to_string())?;
        if !converted.status.success() {
            let _=std::fs::remove_file(&chunk);
            return Err(format!("Не удалось выделить аудио: участок {}",index+1));
        }
        let bytes=std::fs::read(&chunk).map_err(|e|e.to_string())?;
        let _=std::fs::remove_file(&chunk);
        if bytes.len()<12000 {
            // A small final empty fragment is possible due to MP3 header/duration estimation.
            if index+1==count {break;}
            return Err(format!("Аудиофрагмент {} неожиданно пустой.",index+1));
        }
        let form=reqwest::blocking::multipart::Form::new()
            .text("app_version",env!("CARGO_PKG_VERSION").to_string())
            .text("skip_groq",groq_rate_limited.to_string())
            .part("file",reqwest::blocking::multipart::Part::bytes(bytes).file_name("audio.mp3"));
        let response=client.post(&endpoint).header("apikey",anon_key.trim()).bearer_auth(access_token.trim())
            .multipart(form).send().map_err(|e|format!("TRANSCRIBE_NETWORK (часть {}): {e}",index+1))?;
        let status=response.status();
        let raw=response.text().map_err(|e|e.to_string())?;
        if !status.is_success(){return Err(format!("TRANSCRIBE_{} (часть {}): {}",status.as_u16(),index+1,raw.chars().take(300).collect::<String>()));}
        let payload:serde_json::Value=serde_json::from_str(&raw).map_err(|e|e.to_string())?;
        if payload.get("groq_rate_limited").and_then(|v|v.as_bool()).unwrap_or(false)&&!groq_rate_limited {
            groq_rate_limited=true;
            warnings.push("Groq достиг лимита запросов 429. Остальные фрагменты направлены резервному Whisper; повторные запросы к Groq отключены до следующего ролика.".to_string());
        }
        let timing_status=payload.get("timing_status").and_then(|v|v.as_str()).unwrap_or("legacy");
        let chunk_duration=payload.get("duration").and_then(|v|v.as_f64()).unwrap_or(length).min(length);
        let chunk_end=offset+chunk_duration;
        duration=duration.max(chunk_end);
        if language.is_empty(){language=payload.get("language").and_then(|v|v.as_str()).unwrap_or("").to_string();}
        if model.is_empty(){model=payload.get("model").and_then(|v|v.as_str()).unwrap_or("").to_string();}
        let mut own_segments=Vec::new();
        if let Some(items)=payload.get("segments").and_then(|v|v.as_array()){
            for item in items {
                let text=item.get("text").and_then(|v|v.as_str()).unwrap_or("").trim();
                if text.is_empty(){continue;}
                let local_start=item.get("start").and_then(|v|v.as_f64()).unwrap_or(0.0);
                let local_end=item.get("end").and_then(|v|v.as_f64()).unwrap_or(local_start);
                let absolute_start=offset+local_start;
                let absolute_end=offset+local_end;
                // Midpoint ownership prevents duplicate phrases in overlap.
                let midpoint=(absolute_start+absolute_end)/2.0;
                if midpoint<boundary || midpoint>=boundary+45.0 {continue;}
                own_segments.push(TikTokTranscriptSegment{start:absolute_start,end:absolute_end,text:text.to_string()});
            }
        }
        own_segments.sort_by(|a,b|a.start.total_cmp(&b.start));
        let mut previous_end=boundary;
        for segment in &own_segments {
            if segment.start-previous_end>4.0 && segment.start<boundary+43.0 {
                if let Some(note)=transcription_coverage::coverage_warning(
                    previous_end,segment.start,silent_intervals.as_deref()) {
                    warnings.push(note);
                }
            }
            previous_end=previous_end.max(segment.end);
        }
        if own_segments.is_empty(){
            // Do not silently use a complete chunk transcript when segment timings
            // cannot establish its ownership or coverage.
            warnings.push(format!(
                "Участок {:.0}–{:.0} с: нет пригодных временных меток Whisper ({}); полный текст фрагмента сохранён, но точный охват речи неизвестен.",
                boundary,boundary+45.0,timing_status));
            let fallback=payload.get("text").and_then(|v|v.as_str()).unwrap_or("").trim();
            if fallback.is_empty(){return Err(format!("Whisper не распознал участок {:.0}–{:.0} с.",boundary,boundary+45.0));}
            parts.push(fallback.to_string());
        } else {
            parts.push(own_segments.iter().map(|v|v.text.as_str()).collect::<Vec<_>>().join(" "));
            segments.extend(own_segments);
        }
    }
    if parts.is_empty(){return Err("Whisper не распознал аудио.".to_string());}
    Ok((parts.join(" "),language,duration,model,segments,warnings))
}

fn prepare_transcription_audio(source: &std::path::Path, app: &AppHandle) -> Result<PathBuf, String> {
    let ffmpeg = app.path().resolve("binaries/ffmpeg.exe", tauri::path::BaseDirectory::Resource)
        .map_err(|e| format!("FFmpeg не найден: {e}"))?;
    if !ffmpeg.is_file() { return Err("Аудиоконвертер отсутствует в сборке.".to_string()); }
    let cache = app.path().app_cache_dir().map_err(|e| e.to_string())?.join("transcription");
    std::fs::create_dir_all(&cache).map_err(|e| e.to_string())?;
    let stamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_nanos();
    let output = cache.join(format!("audio-{stamp}.mp3"));
    let result = Command::new(&ffmpeg)
        .args(["-hide_banner","-loglevel","error","-nostdin","-y","-i"])
        .arg(source)
        .args(["-map","0:a:0","-vn","-ac","1","-ar","16000","-codec:a","libmp3lame","-b:a","32k"])
        .arg(&output)
        .output().map_err(|e| format!("Ошибка запуска аудиоконвертера: {e}"))?;
    if !result.status.success() {
        let _ = std::fs::remove_file(&output);
        return Err(format!("Из видео не удалось извлечь звуковую дорожку: {}",String::from_utf8_lossy(&result.stderr).chars().take(300).collect::<String>()));
    }
    let size = std::fs::metadata(&output).map_err(|e| e.to_string())?.len();
    if size == 0 || size > 22 * 1024 * 1024 {
        let _ = std::fs::remove_file(&output);
        return Err("Даже сжатая аудиодорожка превышает 22 МБ. Разделите запись на части.".to_string());
    }
    Ok(output)
}

#[tauri::command]
fn transcribe_tiktok_url(
    url: String,
    base_url: String,
    anon_key: String,
    access_token: String,
    app: AppHandle,
) -> Result<TikTokTranscriptResult, String> {
    let parsed = reqwest::Url::parse(url.trim()).map_err(|e| format!("Некорректная ссылка на видео: {e}"))?;
    if parsed.scheme() != "https" && parsed.scheme() != "http" {
        return Err("Разрешены только http/https ссылки.".to_string());
    }
    let host = parsed.host_str().unwrap_or_default().to_ascii_lowercase();
    let telegram = host == "t.me" || host == "telegram.me";
    if !(telegram || host == "tiktok.com" || host.ends_with(".tiktok.com")) {
        return Err("Поддерживаются только ссылки TikTok и публичные публикации t.me.".to_string());
    }
    if telegram && !parsed.path().starts_with("/s/") && parsed.path().split('/').filter(|part| !part.is_empty()).count() != 2 {
        return Err("Укажите прямую ссылку на публичный Telegram-пост, например https://t.me/channel/123.".to_string());
    }

    let edge_base = reqwest::Url::parse(base_url.trim())
        .map_err(|e| format!("Некорректный Supabase URL: {e}"))?;
    if edge_base.scheme() != "https" || !edge_base.host_str().unwrap_or_default().to_ascii_lowercase().ends_with(".supabase.co") {
        return Err("Некорректный адрес сервера транскрипции.".to_string());
    }

    let yt_dlp = app.path()
        .resolve("binaries/yt-dlp.exe", tauri::path::BaseDirectory::Resource)
        .map_err(|e| format!("Не удалось найти yt-dlp: {e}"))?;
    if !yt_dlp.exists() {
        return Err("Компонент TikTok-загрузки отсутствует в этой сборке приложения.".to_string());
    }

    let cache_dir = app.path().app_cache_dir()
        .map_err(|e| format!("Не удалось открыть кэш приложения: {e}"))?
        .join("transcription");
    std::fs::create_dir_all(&cache_dir).map_err(|e| format!("Не удалось создать временную папку: {e}"))?;

    let stamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis();
    let stem = format!("video-{stamp}");
    let template = cache_dir.join(format!("{stem}.%(ext)s"));

    let download_url = if telegram && !parsed.path().starts_with("/s/") {
        format!("https://t.me/s{}", parsed.path())
    } else { url.trim().to_string() };

    let output = Command::new(&yt_dlp)
        .arg("--no-playlist")
        .arg("--no-warnings")
        .arg("--quiet")
        .arg("--no-simulate")
        .arg("--max-filesize").arg("2048M")
        .arg("-f").arg("b")
        .arg("-o").arg(&template)
        .arg("--print").arg("%(title)s")
        .arg(&download_url)
        .output()
        .map_err(|e| format!("Не удалось запустить загрузчик TikTok: {e}"))?;

    if !output.status.success() {
        let detail = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(format!("Видео не удалось получить по ссылке. Для Telegram можно сохранить ролик как файл и выбрать его в Monitor. {}", if detail.is_empty() { "Попробуйте другую публичную ссылку.".to_string() } else { detail.chars().take(700).collect() }));
    }

    let title = String::from_utf8_lossy(&output.stdout)
        .lines()
        .last()
        .unwrap_or("TikTok")
        .trim()
        .to_string();

    let mut media_path: Option<PathBuf> = None;
    for entry in std::fs::read_dir(&cache_dir).map_err(|e| format!("Не удалось прочитать временную папку: {e}"))? {
        let entry = entry.map_err(|e| e.to_string())?;
        let path = entry.path();
        if path.file_stem().and_then(|v| v.to_str()).map(|v| v == stem).unwrap_or(false) {
            media_path = Some(path);
            break;
        }
    }
    let media_path = media_path.ok_or_else(|| "Загрузка не создала медиафайл.".to_string())?;
    let converted = prepare_transcription_audio(&media_path, &app);
    let _ = std::fs::remove_file(&media_path);
    let audio_path = converted?;
    let result = transcribe_audio_chunks(&audio_path, &app, &base_url, &anon_key, &access_token);
    let _ = std::fs::remove_file(&audio_path);
    let (text,language,duration,model,segments,warnings) = result?;
    Ok(TikTokTranscriptResult { title, url: url.trim().to_string(), text, language, duration, model, segments, warnings })
}
#[tauri::command]
fn recognize_video_screenshot(path: String, base_url: String, anon_key: String, access_token: String) -> Result<String, String> {
    let image = PathBuf::from(path);
    let extension = image.extension().and_then(|e|e.to_str()).unwrap_or("").to_ascii_lowercase();
    let mime = match extension.as_str() { "png"=>"image/png", "jpg"|"jpeg"=>"image/jpeg", "webp"=>"image/webp", _=>return Err("Выберите PNG, JPEG или WebP.".to_string()) };
    let size = std::fs::metadata(&image).map_err(|e| format!("Скриншот недоступен: {e}"))?.len();
    if size == 0 || size > 8*1024*1024 {return Err("Размер скриншота должен быть до 8 МБ.".to_string());}
    let url = reqwest::Url::parse(base_url.trim()).map_err(|e|e.to_string())?;
    if url.scheme() != "https" || !url.host_str().unwrap_or("").ends_with(".supabase.co") {return Err("Некорректный адрес сервера.".to_string());}
    let bytes=std::fs::read(&image).map_err(|e|e.to_string())?;
    let form=reqwest::blocking::multipart::Form::new().part("image",
        reqwest::blocking::multipart::Part::bytes(bytes).file_name(format!("frame.{extension}")).mime_str(mime).map_err(|e|e.to_string())?);
    let client=reqwest::blocking::Client::builder().timeout(std::time::Duration::from_secs(100)).build().map_err(|e|e.to_string())?;
    let endpoint=format!("{}/functions/v1/transcription-image-ocr",base_url.trim().trim_end_matches('/'));
    let response=client.post(endpoint).header("apikey",anon_key.trim()).bearer_auth(access_token.trim())
        .multipart(form).send().map_err(|e|format!("OCR_NETWORK: {e}"))?;
    let status=response.status();
    let raw=response.text().map_err(|e|e.to_string())?;
    if !status.is_success(){return Err(format!("OCR_{}: {}",status.as_u16(),raw.chars().take(400).collect::<String>()));}
    let parsed:serde_json::Value=serde_json::from_str(&raw).map_err(|e|e.to_string())?;
    let result=parsed.get("text").and_then(|x|x.as_str()).unwrap_or("").trim();
    if result.is_empty(){return Err("На скриншоте текст не обнаружен.".to_string());}
    Ok(result.to_string())
}

#[tauri::command]
fn transcribe_local_video(path: String, base_url: String, anon_key: String, access_token: String, app: AppHandle) -> Result<TikTokTranscriptResult, String> {
    let media_path = PathBuf::from(&path);
    let ext = media_path.extension().and_then(|v| v.to_str()).unwrap_or_default().to_ascii_lowercase();
    if !["mp4","mov","m4a","mp3","wav","webm","ogg","opus","mpeg","mpga"].contains(&ext.as_str()) {
        return Err("Поддерживаются видео и аудиофайлы MP4, MOV, M4A, MP3, WAV, WEBM, OGG.".to_string());
    }
    let size = std::fs::metadata(&media_path).map_err(|e| format!("Файл недоступен: {e}"))?.len();
    if size == 0 || size > 2 * 1024 * 1024 * 1024 { return Err("Поддерживаются файлы до 2 ГБ.".to_string()); }
    let title = media_path.file_name().and_then(|v| v.to_str()).unwrap_or("Видео Telegram").to_string();
    let url = String::new();
    let edge_base = reqwest::Url::parse(base_url.trim()).map_err(|e| e.to_string())?;
    if edge_base.scheme() != "https" || !edge_base.host_str().unwrap_or_default().to_ascii_lowercase().ends_with(".supabase.co") { return Err("Некорректный адрес сервера.".to_string()); }
    let audio_path = prepare_transcription_audio(&media_path, &app)?;
    let result = transcribe_audio_chunks(&audio_path, &app, &base_url, &anon_key, &access_token);
    let _ = std::fs::remove_file(&audio_path);
    let (text,language,duration,model,segments,warnings) = result?;
    Ok(TikTokTranscriptResult { title, url: url.trim().to_string(), text, language, duration, model, segments, warnings })
}


#[tauri::command]
fn export_report_docx(
    path: String,
    date: String,
    items: Vec<report::ReportExportItem>,
    monitor_key: String,
) -> Result<(), String> {
    report::export_docx(&PathBuf::from(path), &date, &items, &monitor_key)
}

#[tauri::command]
fn export_event_report_docx(path: String, report: report::EventReport) -> Result<(), String> {
    report::export_event_report_docx(&PathBuf::from(path), &report)
}

#[tauri::command]
fn export_w_review_docx(
    path: String,
    text: String,
    source_names: Vec<String>,
    section_titles: Vec<String>,
    bold_phrases: Vec<String>,
    source_links: Vec<report::WReviewSourceLink>,
) -> Result<(), String> {
    report::export_w_review_docx(&PathBuf::from(path), &text, &source_names, &section_titles, &bold_phrases, &source_links)
}

#[tauri::command]
fn extract_w_review_sample(path: String) -> Result<String, String> {
    report::extract_w_review_sample(&PathBuf::from(path))
}

#[tauri::command]
fn export_tiktok_multi_docx(path: String, items: Vec<report::TikTokMultiTranscript>) -> Result<(), String> {
    report::export_tiktok_multi_docx(&PathBuf::from(path), &items)
}

#[tauri::command]
fn export_tiktok_transcript_docx(
    path: String,
    text: String,
    comments: Vec<String>,
    accents: Vec<String>,
) -> Result<(), String> {
    report::export_tiktok_transcript_docx(&PathBuf::from(path), &text, &comments, &accents)
}

#[tauri::command]
fn sync_tiktok_network_bundles(
    base_url: String, anon_key: String, access_token: String, known_runs: Vec<i64>,
) -> Result<networks_sync::TikTokSyncResponse, String> {
    networks_sync::fetch(base_url, anon_key, access_token, known_runs)
}

#[tauri::command]
async fn sync_l_news_assistant(base_url:String,anon_key:String,access_token:String,state:State<'_,AppState>)->Result<usize,String>{
    let path=state.db_path.clone();
    tauri::async_runtime::spawn_blocking(move||perf::measure(&path,"sync_assistant","lukashenko",||sync::sync_assistant(&path,&base_url,&anon_key,&access_token))).await.map_err(|e|e.to_string())?
}

#[tauri::command]
async fn sync_server_artifacts(
    base_url: String,
    anon_key: String,
    access_token: String,
    monitor_key: String,
    state: State<'_, AppState>,
) -> Result<sync::SyncResult, String> {
    let path = state.db_path.clone();
    // The HTTP/download/import chain may take minutes; never tie it to the UI executor.
    tauri::async_runtime::spawn_blocking(move || {
        perf::measure(&path, "sync_server", &monitor_key, || {
            sync::sync_server(&path, &base_url, &anon_key, &access_token, &monitor_key)
        })
    }).await.map_err(|error| error.to_string())?
}

#[tauri::command]
fn replace_moderation_snapshot(
    monitor_key: String,
    flags: Vec<ModerationFlagInput>,
    exclusions: Vec<ModerationExclusionInput>,
    state: State<'_, AppState>,
) -> Result<(), String> {
    db::replace_moderation_snapshot(&state.db_path, &monitor_key, &flags, &exclusions)
}


#[tauri::command]
fn get_app_setting(key: String, state: State<'_, AppState>) -> Result<Option<String>, String> {
    db::get_app_setting(&state.db_path, &key)
}

#[tauri::command]
fn set_app_setting(key: String, value: String, state: State<'_, AppState>) -> Result<(), String> {
    db::set_app_setting(&state.db_path, &key, &value)
}

#[tauri::command]
fn delete_app_setting(key: String, state: State<'_, AppState>) -> Result<(), String> {
    db::delete_app_setting(&state.db_path, &key)
}

#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    let parsed = url.trim();
    if !(parsed.starts_with("https://") || parsed.starts_with("http://")) {
        return Err("Разрешены только http/https ссылки.".to_string());
    }

    #[cfg(target_os = "windows")]
    {
        Command::new("rundll32.exe")
            .arg("url.dll,FileProtocolHandler")
            .arg(parsed)
            .spawn()
            .map_err(|e| format!("Не удалось открыть ссылку в браузере: {e}"))?;
        return Ok(());
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = parsed;
        Err("Открытие внешних ссылок реализовано для Windows-сборки.".to_string())
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(updates::UpdateState::default())
        .setup(|app| {
            if let Some(window) = app.get_webview_window("main") {
                window.set_title(&format!("Monitor {}", app.package_info().version))?;
            }
            let app_data_dir = app.path().app_data_dir()?;
            let db_path = app_data_dir.join("monitor-dashboard.sqlite3");
            db::initialize_database(&db_path).map_err(std::io::Error::other)?;
            // Public update builds must not carry the private archive seed.
            // Existing databases remain unchanged; new users use normal authorized sync.
            if option_env!("MONITOR_UPDATER_ENABLED") != Some("1") {
                let seed_path = app.path().resolve(operator_seed::RESOURCE_PATH, tauri::path::BaseDirectory::Resource)?;
                operator_seed::import_if_needed(&db_path, &seed_path).map_err(std::io::Error::other)?;
            }
            app.manage(AppState { db_path });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            updates::prepare_monitor_update,
            updates::install_monitor_update,
            get_database_stats,
            get_performance_report,
            record_ui_longtask,
            list_runs,
            list_l_monitor_run_publications,
            import_dashboard_bundle,
            read_networks_jsonl,
            get_dashboard_overview,
            get_world_trends_overview,
            list_publications,
            list_topic_bucket_publications,
            get_archive_facets,
            list_sources,
            get_editorial_source,
            hydrate_report_full_texts,
            fetch_known_source_article,
            resolve_known_source_article,
            read_clipboard_text,
            write_clipboard_text,
            call_supabase_edge,
            transcribe_tiktok_url,
            transcribe_local_video,
            recognize_video_screenshot,
            export_report_docx,
            export_event_report_docx,
            export_w_review_docx,
            extract_w_review_sample,
            export_tiktok_transcript_docx,
            export_tiktok_multi_docx,
            sync_server_artifacts,
            sync_l_news_assistant,
            sync_tiktok_network_bundles,
            replace_moderation_snapshot,
            get_app_setting,
            set_app_setting,
            delete_app_setting,
            open_external_url
        ])
        .run(tauri::generate_context!())
        .expect("error while running Monitor Dashboard");
}
