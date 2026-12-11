use serde::Serialize;
use std::time::{Duration, Instant};
use tauri::{AppHandle, State};
use tauri::async_runtime::Mutex;
use tauri_plugin_updater::{Update, UpdaterExt};

const RELEASE_ROOT: &str = "https://github.com/uladzislaureutt-jpg/Monitor-Updates/releases/download/";
const CHECK_INTERVAL: Duration = Duration::from_secs(4 * 3600);
const RETRY_INTERVAL: Duration = Duration::from_secs(10 * 60);

struct Prepared {
    update: Update,
    bytes: Vec<u8>,
}
#[derive(Default)]
struct Inner {
    prepared: Option<Prepared>,
    last_check: Option<Instant>,
    last_failed: bool,
}
#[derive(Default)]
pub struct UpdateState(Mutex<Inner>);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStatus {
    state: &'static str,
    version: Option<String>,
}
fn status(state: &'static str, version: Option<String>) -> UpdateStatus {
    UpdateStatus { state, version }
}

fn trusted_asset(version: &str, url: &str) -> bool {
    // The release channel is fixed at build time; no URL or key is accepted from the webview.
    !version.is_empty()
        && version.split('.').count() == 3
        && version.split('.').all(|part| !part.is_empty() && part.bytes().all(|c| c.is_ascii_digit()))
        && url == format!("{RELEASE_ROOT}v{version}/Monitor_{version}_x64-setup.exe")
}

#[tauri::command]
pub async fn prepare_monitor_update(app: AppHandle, state: State<'_, UpdateState>) -> Result<UpdateStatus, String> {
    if option_env!("MONITOR_UPDATER_ENABLED") != Some("1") {
        return Ok(status("disabled", None));
    }
    let mut inner = state.0.lock().await;
    if let Some(prepared) = &inner.prepared {
        return Ok(status("ready", Some(prepared.update.version.clone())));
    }
    let interval = if inner.last_failed { RETRY_INTERVAL } else { CHECK_INTERVAL };
    if inner.last_check.is_some_and(|t| t.elapsed() < interval) {
        return Ok(status(if inner.last_failed { "unavailable" } else { "current" }, None));
    }
    inner.last_check = Some(Instant::now());
    inner.last_failed = true;
    let updater = app.updater_builder().timeout(Duration::from_secs(180)).build()
        .map_err(|_| "UPDATE_CONFIGURATION_UNAVAILABLE".to_string())?;
    let Some(update) = updater.check().await.map_err(|_| "UPDATE_CHECK_FAILED".to_string())? else {
        inner.last_failed = false;
        return Ok(status("current", None));
    };
    if !trusted_asset(&update.version, update.download_url.as_str()) {
        return Err("UPDATE_ASSET_NOT_ALLOWED".into());
    }
    let bytes = update.download(|_, _| {}, || {}).await
        .map_err(|_| "UPDATE_DOWNLOAD_OR_SIGNATURE_FAILED".to_string())?;
    // The plugin enforces the signature and version binding on download and again on install.
    let version = update.version.clone();
    inner.prepared = Some(Prepared { update, bytes });
    inner.last_failed = false;
    Ok(status("ready", Some(version)))
}

#[tauri::command]
pub async fn install_monitor_update(state: State<'_, UpdateState>, version: String) -> Result<(), String> {
    let mut inner = state.0.lock().await;
    let prepared = inner.prepared.as_ref().ok_or_else(|| "UPDATE_NOT_PREPARED".to_string())?;
    if version != prepared.update.version || !trusted_asset(&version, prepared.update.download_url.as_str()) {
        return Err("UPDATE_VERSION_MISMATCH".into());
    }
    // On Windows the trusted installer restarts the application. No local data files are touched.
    prepared.update.install(&prepared.bytes).map_err(|_| "UPDATE_INSTALL_FAILED".to_string())?;
    inner.prepared = None;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn accepts_only_exact_public_release_asset() {
        assert!(trusted_asset("0.9.68", &format!("{RELEASE_ROOT}v0.9.68/Monitor_0.9.68_x64-setup.exe")));
        for url in ["https://example.com/Monitor_0.9.68_x64-setup.exe",
            "https://github.com/uladzislaureutt-jpg/Monitor-Updates/releases/download/v0.9.67/Monitor_0.9.67_x64-setup.exe",
            "https://github.com/uladzislaureutt-jpg/Monitor-Updates/releases/download/v0.9.68/Monitor_0.9.68_x64-setup.exe?token=secret"] {
            assert!(!trusted_asset("0.9.68", url));
        }
    }
}
