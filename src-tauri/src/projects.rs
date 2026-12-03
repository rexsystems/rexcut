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

fn summarize(path: &Path, server: &MediaServer) -> Option<ProjectSummary> {
    let meta = std::fs::metadata(path).ok()?;
    let json: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(path).ok()?).ok()?;
    let p = &json["project"];
    if json["format"] != "rexcut" {
        return None;
    }
    let mut duration = 0f64;
    let mut clips = 0;
    for t in p["tracks"].as_array().into_iter().flatten() {
        for c in t["clips"].as_array().into_iter().flatten() {
            clips += 1;
            duration = duration.max(c["start"].as_f64().unwrap_or(0.0) + c["duration"].as_f64().unwrap_or(0.0));
        }
    }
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
    forget(path);
    Ok(())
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
}
