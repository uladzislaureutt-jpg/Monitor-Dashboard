//! The verified initial World Trends dataset travels with the installer.
use std::{fs, path::Path};
use sha2::{Digest, Sha256};
use crate::{db, importer};

pub const RESOURCE_PATH: &str = "seed/world-trends-23.zip";
pub const RUN_NUMBER: i64 = 23;
pub const SHA256: &str = "b1c623a295b23823100a7dea394051884051aecba2518d8d7c4b894066675099";
const SETTING: &str = "world_trends.operator_seed.sha256";

/// Import once, before online synchronization, without rolling back a newer
/// completed dataset. The normal importer preserves operator work and bodies.
pub fn import_if_needed(db_path: &Path, bundle_path: &Path) -> Result<bool, String> {
    if db::get_app_setting(db_path, SETTING)?.as_deref() == Some(SHA256) {
        return Ok(false);
    }
    let conn = db::open_database(db_path)?;
    let latest: Option<i64> = conn.query_row(
        "SELECT MAX(r.run_number) FROM runs r JOIN monitors m ON m.id=r.monitor_id \
         WHERE m.monitor_key='world_trends' AND COALESCE(r.dry_run,0)=0",
        [], |r| r.get(0),
    ).map_err(|e| e.to_string())?;
    drop(conn);
    if latest.is_some_and(|number| number >= RUN_NUMBER) {
        return Ok(false);
    }
    let bytes = fs::read(bundle_path)
        .map_err(|e| format!("Не удалось прочитать начальный пакет World Trends: {e}"))?;
    if hex::encode(Sha256::digest(&bytes)) != SHA256 {
        return Err("Нарушена целостность начального пакета World Trends №23.".into());
    }
    importer::import_bundle(db_path, bundle_path)?;
    db::set_app_setting(db_path, SETTING, SHA256)?;
    Ok(true)
}
