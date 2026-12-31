//! Project files on disk: the projects folder, the recent list and poster thumbnails.
//!
//! Projects live in `<Videos>/RexCut/*.rexcut` by default. Files opened from
//! elsewhere are remembered in a small recent list so they show up on the home
//! screen too. Poster frames are cached outside the project folder.

use std::path::{Path, PathBuf};

use anyhow::{Context, Result};
use base64::Engine;
use serde::Serialize;

use crate::server::MediaServer;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSummary {
    pub path: String,
    pub name: String,
    pub width: u32,
    pub height: u32,
    pub duration: f64,
    pub clips: usize,
    /// Milliseconds since the Unix epoch.
    pub modified: u64,
    pub thumb_url: Option<String>,
}

pub fn projects_dir() -> PathBuf {
    let base = dirs::video_dir().or_else(dirs::document_dir).or_else(dirs::home_dir).unwrap_or_else(std::env::temp_dir);
    let dir = base.join("RexCut");
    let _ = std::fs::create_dir_all(&dir);
    dir
}

fn config_dir() -> PathBuf {
    let dir = dirs::config_dir().unwrap_or_else(std::env::temp_dir).join("rexcut");
    let _ = std::fs::create_dir_all(&dir);
    dir
}

fn thumb_path(project: &Path) -> PathBuf {
    let dir = dirs::cache_dir().unwrap_or_else(std::env::temp_dir).join("rexcut").join("posters");
    let _ = std::fs::create_dir_all(&dir);
    dir.join(format!("{}.jpg", &blake3::hash(project.to_string_lossy().as_bytes()).to_hex()[..20]))
}

fn recent_file() -> PathBuf {
    config_dir().join("recent.json")
}

fn read_recent() -> Vec<String> {
    std::fs::read_to_string(recent_file()).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}

fn write_recent(list: &[String]) {
    if let Ok(s) = serde_json::to_string(list) {
        let _ = std::fs::write(recent_file(), s);
    }
}

pub fn remember(path: &str) {
    let mut list = read_recent();
    list.retain(|p| p != path);
    list.insert(0, path.to_string());
    list.truncate(50);
    write_recent(&list);
}

fn forget(path: &str) {
    let mut list = read_recent();
    list.retain(|p| p != path);
    write_recent(&list);
}

/// Length in seconds and number of clips of a saved project.
fn extent(p: &serde_json::Value) -> (f64, usize) {
    let mut duration = 0f64;
    let mut clips = 0;
    for t in p["tracks"].as_array().into_iter().flatten() {
        for c in t["clips"].as_array().into_iter().flatten() {
            clips += 1;
            duration = duration.max(c["start"].as_f64().unwrap_or(0.0) + c["duration"].as_f64().unwrap_or(0.0));
        }
    }
    (duration, clips)
}

fn summarize(path: &Path, server: &MediaServer) -> Option<ProjectSummary> {
    let meta = std::fs::metadata(path).ok()?;
    let json: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(path).ok()?).ok()?;
    let p = &json["project"];
    if json["format"] != "rexcut" {
        return None;
    }
    let (duration, clips) = extent(p);
    let thumb = thumb_path(path);
    let modified = meta.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?.as_millis() as u64;
    Some(ProjectSummary {
        path: path.to_string_lossy().to_string(),
        name: p["name"].as_str().unwrap_or("Untitled").to_string(),
        width: p["width"].as_u64().unwrap_or(1920) as u32,
        height: p["height"].as_u64().unwrap_or(1080) as u32,
        duration,
        clips,
        modified,
        // The query string changes with every save so the webview does not show a stale poster.
        thumb_url: thumb.is_file().then(|| format!("{}?v={modified}", server.register(&thumb))),
    })
}

pub fn list(server: &MediaServer) -> Vec<ProjectSummary> {
    let mut paths: Vec<PathBuf> = std::fs::read_dir(projects_dir())
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|e| e == "rexcut"))
        .collect();
    for r in read_recent() {
        let p = PathBuf::from(r);
        if !paths.contains(&p) {
            paths.push(p);
        }
    }
    let mut out: Vec<ProjectSummary> = paths.iter().filter_map(|p| summarize(p, server)).collect();
    out.sort_by_key(|p| std::cmp::Reverse(p.modified));
    out
}

fn sanitize(name: &str) -> String {
    let s: String = name.chars().map(|c| if "\\/:*?\"<>|".contains(c) || c.is_control() { '_' } else { c }).collect();
    let s = s.trim().trim_matches('.').to_string();
    if s.is_empty() { "Untitled".into() } else { s.chars().take(80).collect() }
}

/// A path in the projects folder that does not exist yet: `Name.rexcut`, `Name 2.rexcut`, ...
pub fn new_path(name: &str) -> PathBuf {
    let dir = projects_dir();
    let base = sanitize(name);
    let mut p = dir.join(format!("{base}.rexcut"));
    let mut n = 2;
    while p.exists() {
        p = dir.join(format!("{base} {n}.rexcut"));
        n += 1;
    }
    p
}

pub fn save(path: &str, contents: &str, thumb_jpeg_b64: Option<&str>) -> Result<()> {
    let p = Path::new(path);
    if let Some(dir) = p.parent() {
        std::fs::create_dir_all(dir)?;
    }
    if let Err(e) = back_up(p, &backups_dir(p), now_ms(), false) {
        eprintln!("no backup of {path}: {e}");
    }
    let tmp = p.with_extension("rexcut.tmp");
    std::fs::write(&tmp, contents).context("writing project")?;
    std::fs::rename(&tmp, p).context("replacing project")?;
    if let Some(b64) = thumb_jpeg_b64 {
        let data = b64.split_once(',').map(|(_, d)| d).unwrap_or(b64);
        if let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(data) {
            let _ = std::fs::write(thumb_path(p), bytes);
        }
    }
    remember(path);
    Ok(())
}

pub fn load(path: &str) -> Result<String> {
    let s = std::fs::read_to_string(path).with_context(|| format!("reading {path}"))?;
    remember(path);
    Ok(s)
}

pub fn delete(path: &str) -> Result<()> {
    let p = Path::new(path);
    if p.is_file() {
        std::fs::remove_file(p)?;
    }
    let _ = std::fs::remove_file(thumb_path(p));
    let _ = std::fs::remove_dir_all(backups_dir(p));
    forget(path);
    Ok(())
}

/* ---------------------------------------------------------------- earlier versions */

/// While someone edits, the project is saved every few seconds; a version is kept this often.
const BACKUP_EVERY_MS: u64 = 3 * 60 * 1000;
const HOUR_MS: u64 = 60 * 60 * 1000;
const MAX_BACKUPS: usize = 60;

#[derive(Debug, Clone, Serialize)]
pub struct Backup {
    /// When this version was saved, in milliseconds. Also its name.
    pub saved: u64,
    pub duration: f64,
    pub clips: usize,
}

fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn backups_dir(project: &Path) -> PathBuf {
    let base = dirs::data_dir().unwrap_or_else(std::env::temp_dir).join("RexCut").join("backups");
    base.join(&blake3::hash(project.to_string_lossy().as_bytes()).to_hex()[..20])
}

/// Times of the kept versions, newest first.
fn backup_times(dir: &Path) -> Vec<u64> {
    let mut t: Vec<u64> = std::fs::read_dir(dir).into_iter().flatten().flatten().filter_map(|e| e.path().file_stem()?.to_str()?.parse().ok()).collect();
    t.sort_unstable_by(|a, b| b.cmp(a));
    t
}

/// Which versions to keep: all from the last hour, then one an hour for a day, then one a day.
fn keep(times: &[u64], now: u64) -> Vec<u64> {
    let mut out: Vec<u64> = Vec::new();
    let mut last_slot = None;
    for &t in times {
        let age = now.saturating_sub(t);
        let slot = if age < HOUR_MS { (0, t) } else if age < 24 * HOUR_MS { (1, t / HOUR_MS) } else { (2, t / (24 * HOUR_MS)) };
        if last_slot != Some(slot) && out.len() < MAX_BACKUPS {
            out.push(t);
            last_slot = Some(slot);
        }
    }
    out
}

/// Copies the project file as it is on disk, unless a recent copy exists (`force` makes one anyway).
fn back_up(project: &Path, dir: &Path, now: u64, force: bool) -> Result<()> {
    if !project.is_file() {
        return Ok(());
    }
    let times = backup_times(dir);
    if !force && times.first().is_some_and(|t| now.saturating_sub(*t) < BACKUP_EVERY_MS) {
        return Ok(());
    }
    std::fs::create_dir_all(dir)?;
    std::fs::copy(project, dir.join(format!("{now}.rexcut")))?;
    let times = backup_times(dir);
    let kept = keep(&times, now);
    for t in times.iter().filter(|t| !kept.contains(t)) {
        let _ = std::fs::remove_file(dir.join(format!("{t}.rexcut")));
    }
    Ok(())
}

pub fn list_backups(path: &str) -> Vec<Backup> {
    let dir = backups_dir(Path::new(path));
    backup_times(&dir)
        .into_iter()
        .filter_map(|saved| {
            let json: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(dir.join(format!("{saved}.rexcut"))).ok()?).ok()?;
            let (duration, clips) = extent(&json["project"]);
            Some(Backup { saved, duration, clips })
        })
        .collect()
}

/// Puts an earlier version back. The version it replaces is kept too, so this can be undone the same way.
pub fn restore_backup(path: &str, saved: u64) -> Result<()> {
    restore_from(Path::new(path), &backups_dir(Path::new(path)), saved, now_ms())
}

fn restore_from(project: &Path, dir: &Path, saved: u64, now: u64) -> Result<()> {
    let contents = std::fs::read(dir.join(format!("{saved}.rexcut"))).context("this version is no longer there")?;
    back_up(project, dir, now, true)?;
    let tmp = project.with_extension("rexcut.tmp");
    std::fs::write(&tmp, contents)?;
    std::fs::rename(&tmp, project).context("replacing project")
}

pub fn duplicate(path: &str) -> Result<String> {
    let mut json: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(path)?)?;
    let name = format!("{} copy", json["project"]["name"].as_str().unwrap_or("Untitled"));
    json["project"]["name"] = serde_json::Value::String(name.clone());
    let out = new_path(&name);
    std::fs::write(&out, serde_json::to_string(&json)?)?;
    let thumb = thumb_path(Path::new(path));
    if thumb.is_file() {
        let _ = std::fs::copy(thumb, thumb_path(&out));
    }
    let s = out.to_string_lossy().to_string();
    remember(&s);
    Ok(s)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_strips_path_characters() {
        assert_eq!(sanitize("a/b:c*d"), "a_b_c_d");
        assert_eq!(sanitize("   "), "Untitled");
        assert_eq!(sanitize("..hidden.."), "hidden");
    }

    #[test]
    fn versions_thin_out_with_age() {
        let now = 100 * 24 * HOUR_MS;
        let minute = 60_000;
        // Every 3 minutes for three days, newest first.
        let times: Vec<u64> = (0..1440).map(|i| now - i * 3 * minute).collect();
        let kept = keep(&times, now);
        assert_eq!(kept[0], now);
        assert_eq!(kept.iter().filter(|t| now - **t < HOUR_MS).count(), 20);
        assert!((44..=48).contains(&kept.len()), "{}", kept.len());
        assert!(kept.windows(2).all(|w| w[0] > w[1]));
        // Thinning again later must not eat what is left.
        assert_eq!(keep(&kept, now), kept);
    }

    #[test]
    fn an_earlier_version_can_be_put_back_and_undone() {
        let root = std::env::temp_dir().join(format!("rexcut-test-backups-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let (p, dir) = (root.join("a.rexcut"), root.join("kept"));
        let t0 = 1_000_000_000_000;
        back_up(&p, &dir, t0, false).unwrap();
        assert!(backup_times(&dir).is_empty(), "nothing saved yet");
        std::fs::write(&p, "one").unwrap();
        back_up(&p, &dir, t0, false).unwrap();
        std::fs::write(&p, "two").unwrap();
        back_up(&p, &dir, t0 + 1000, false).unwrap();
        assert_eq!(backup_times(&dir), [t0], "too soon for another");
        restore_from(&p, &dir, t0, t0 + 2000).unwrap();
        assert_eq!(std::fs::read_to_string(&p).unwrap(), "one");
        restore_from(&p, &dir, t0 + 2000, t0 + 3000).unwrap();
        assert_eq!(std::fs::read_to_string(&p).unwrap(), "two");
        std::fs::remove_dir_all(&root).unwrap();
    }
}
