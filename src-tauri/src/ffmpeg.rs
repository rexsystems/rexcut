//! Locating and running the FFmpeg / FFprobe binaries.
//!
//! RexCut drives FFmpeg as a separate process instead of linking it. That keeps
//! the build simple on every platform, lets users drop in any FFmpeg build they
//! like (with or without hardware encoders), and isolates decoder crashes from
//! the editor.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::process::Stdio;

use anyhow::{Context, Result, anyhow, bail};
use serde::Serialize;
use tokio::process::Command;

#[derive(Debug, Clone)]
pub struct Ffmpeg {
    pub ffmpeg: PathBuf,
    pub ffprobe: PathBuf,
    pub version: String,
    pub major: u32,
    pub encoders: HashSet<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FfmpegStatus {
    pub found: bool,
    pub version: String,
    pub path: String,
    /// The FFmpeg that ships inside the installer is being used.
    #[serde(default)]
    pub bundled: bool,
    pub error: Option<String>,
}

fn exe(name: &str) -> String {
    if cfg!(windows) { format!("{name}.exe") } else { name.to_string() }
}

/// Candidate locations, most specific first:
/// 1. `REXCUT_FFMPEG_DIR` environment variable
/// 2. next to the RexCut executable: the copy bundled with the installers (`rexcut-ffmpeg`),
///    then a plain `ffmpeg` the user dropped there
/// 3. `PATH`
fn candidates(name: &str) -> Vec<PathBuf> {
    let exe_dir = std::env::current_exe().ok().and_then(|me| me.parent().map(Path::to_path_buf));
    let path = std::env::var_os("PATH").map(|p| std::env::split_paths(&p).collect()).unwrap_or_default();
    candidates_in(name, std::env::var_os("REXCUT_FFMPEG_DIR").map(PathBuf::from), exe_dir, path)
}

fn candidates_in(name: &str, env_dir: Option<PathBuf>, exe_dir: Option<PathBuf>, path: Vec<PathBuf>) -> Vec<PathBuf> {
    let file = exe(name);
    let suffix = if cfg!(windows) { ".exe" } else { "" };
    let mut out = Vec::new();
    if let Some(dir) = env_dir {
        out.push(dir.join(&file));
    }
    if let Some(dir) = exe_dir {
        // Installers ship the sidecar as `rexcut-ffmpeg` so Linux packages never clash with /usr/bin/ffmpeg.
        out.push(dir.join(exe(&format!("rexcut-{name}"))));
        out.push(dir.join(&file));
        // During `tauri dev` sidecars keep their target-triple suffix.
        out.push(dir.join(format!("rexcut-{name}-{}{suffix}", env!("TARGET_TRIPLE"))));
        out.push(dir.join(format!("{name}-{}{suffix}", env!("TARGET_TRIPLE"))));
    }
    for dir in path {
        out.push(dir.join(&file));
    }
    // Common install locations that are often missing from a GUI app's PATH on macOS.
    for dir in ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"] {
        out.push(Path::new(dir).join(&file));
    }
    out
}

fn sibling_probe(ffmpeg: &Path) -> Option<PathBuf> {
    let name = ffmpeg.file_name()?.to_str()?.replacen("ffmpeg", "ffprobe", 1);
    let p = ffmpeg.with_file_name(name);
    p.is_file().then_some(p)
}

/// True when the FFmpeg in use is the copy that came with RexCut.
pub fn is_bundled(path: &Path) -> bool {
    path.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.starts_with("rexcut-"))
}

fn find(name: &str) -> Option<PathBuf> {
    candidates(name).into_iter().find(|p| p.is_file())
}

/// Builds a command that never pops up a console window on Windows.
pub fn command(program: &Path) -> Command {
    let mut cmd = Command::new(program);
    cmd.stdin(Stdio::null());
    cmd.kill_on_drop(true);
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

impl Ffmpeg {
    pub async fn locate() -> Result<Self> {
        let ffmpeg = find("ffmpeg").ok_or_else(|| anyhow!("ffmpeg was not found"))?;
        // Keep the pair together: the ffprobe next to the chosen ffmpeg wins over one elsewhere.
        let ffprobe = sibling_probe(&ffmpeg).or_else(|| find("ffprobe")).ok_or_else(|| anyhow!("ffprobe was not found"))?;

        let out = command(&ffmpeg).arg("-version").output().await.context("running ffmpeg -version")?;
        let text = String::from_utf8_lossy(&out.stdout).to_string();
        let first = text.lines().next().unwrap_or_default().to_string();
        let version = first
            .strip_prefix("ffmpeg version ")
            .and_then(|s| s.split_whitespace().next())
            .unwrap_or("unknown")
            .to_string();
        let major = version
            .trim_start_matches(|c: char| !c.is_ascii_digit())
            .split(|c: char| !c.is_ascii_digit())
            .next()
            .and_then(|s| s.parse().ok())
            // Git builds report "N-12345-g..."; they are always recent.
            .unwrap_or(99);

        let out = command(&ffmpeg).args(["-hide_banner", "-encoders"]).output().await?;
        let encoders = String::from_utf8_lossy(&out.stdout)
            .lines()
            .filter_map(|l| {
                let mut it = l.split_whitespace();
                let flags = it.next()?;
                let name = it.next()?;
                (flags.len() == 6 && !name.starts_with('=')).then(|| name.to_string())
            })
            .collect();

        Ok(Self { ffmpeg, ffprobe, version, major, encoders })
    }

    pub fn has_encoder(&self, name: &str) -> bool {
        self.encoders.contains(name)
    }

    pub async fn probe(&self, path: &Path) -> Result<serde_json::Value> {
        let out = command(&self.ffprobe)
            .args(["-v", "error", "-print_format", "json", "-show_format", "-show_streams"])
            .arg(path)
            .output()
            .await
            .context("running ffprobe")?;
        if !out.status.success() {
            let err = String::from_utf8_lossy(&out.stderr);
            bail!("{}", err.lines().last().unwrap_or("ffprobe could not read this file").trim());
        }
        Ok(serde_json::from_slice(&out.stdout)?)
    }

    /// Runs ffmpeg to completion, returning a readable error with the tail of stderr on failure.
    pub async fn run(&self, args: &[std::ffi::OsString]) -> Result<()> {
        let out = command(&self.ffmpeg)
            .args(["-hide_banner", "-nostdin", "-y", "-loglevel", "error"])
            .args(args)
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .output()
            .await?;
        if !out.status.success() {
            bail!("{}", tail(&String::from_utf8_lossy(&out.stderr), 6));
        }
        Ok(())
    }

    /// Variable frame rate output: `-fps_mode` since FFmpeg 5.1, `-vsync` before (Ubuntu 22.04 still ships 4.4).
    pub fn vfr_args(&self) -> [&'static str; 2] {
        if self.major >= 5 { ["-fps_mode", "vfr"] } else { ["-vsync", "vfr"] }
    }

    /// Flag that passes a filter graph from a file (needed for long timelines,
    /// since Windows caps command lines at 32k characters).
    pub fn filter_script_flag(&self) -> &'static str {
        if self.major >= 7 { "-/filter_complex" } else { "-filter_complex_script" }
    }
}

/// Runs ffmpeg while parsing `-progress` output. `on_progress` receives seconds
/// of output written so far. Returns early with an error if `cancel` flips to true.
pub async fn run_with_progress(
    ff: &Ffmpeg,
    args: &[std::ffi::OsString],
    cancel: Option<std::sync::Arc<std::sync::atomic::AtomicBool>>,
    mut on_progress: impl FnMut(f64, f64),
) -> Result<()> {
    use std::sync::atomic::Ordering;
    use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};

    let mut child = command(&ff.ffmpeg)
        .args(["-hide_banner", "-nostdin", "-y", "-loglevel", "error", "-nostats", "-progress", "pipe:1"])
        .args(args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .context("starting ffmpeg")?;

    let stdout = child.stdout.take().unwrap();
    let mut stderr = child.stderr.take().unwrap();
    let err_task = tokio::spawn(async move {
        let mut buf = String::new();
        let _ = stderr.read_to_string(&mut buf).await;
        buf
    });

    let mut lines = BufReader::new(stdout).lines();
    let mut speed = 0.0;
    loop {
        if cancel.as_ref().is_some_and(|c| c.load(Ordering::Relaxed)) {
            let _ = child.kill().await;
            bail!("cancelled");
        }
        let line = tokio::select! {
            l = lines.next_line() => l?,
            _ = tokio::time::sleep(std::time::Duration::from_millis(250)) => continue,
        };
        let Some(line) = line else { break };
        if let Some(v) = line.strip_prefix("speed=") {
            speed = v.trim().trim_end_matches('x').parse().unwrap_or(speed);
        } else if let Some(v) = line.strip_prefix("out_time_us=")
            && let Ok(us) = v.trim().parse::<i64>() {
                on_progress(us.max(0) as f64 / 1_000_000.0, speed);
            }
    }

    let status = child.wait().await?;
    let err = err_task.await.unwrap_or_default();
    if !status.success() {
        bail!("{}", tail(&err, 6));
    }
    Ok(())
}

pub fn tail(text: &str, lines: usize) -> String {
    let all: Vec<&str> = text.lines().filter(|l| !l.trim().is_empty()).collect();
    let start = all.len().saturating_sub(lines);
    let msg = all[start..].join("\n");
    if msg.is_empty() { "ffmpeg failed without an error message".into() } else { msg }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lookup_order_prefers_env_then_bundled_then_path() {
        let c = candidates_in("ffmpeg", Some("/env".into()), Some("/app".into()), vec!["/path".into()]);
        let names: Vec<String> = c.iter().map(|p| p.to_string_lossy().replace('\\', "/")).collect();
        let pos = |s: &str| names.iter().position(|n| n == s).unwrap_or_else(|| panic!("{s} missing from {names:?}"));
        let x = if cfg!(windows) { ".exe" } else { "" };
        assert_eq!(pos(&format!("/env/ffmpeg{x}")), 0);
        assert_eq!(pos(&format!("/app/rexcut-ffmpeg{x}")), 1);
        assert!(pos(&format!("/app/ffmpeg{x}")) < pos(&format!("/path/ffmpeg{x}")));
    }

    #[test]
    fn bundled_copy_is_recognised() {
        assert!(is_bundled(Path::new("/Applications/RexCut.app/Contents/MacOS/rexcut-ffmpeg")));
        assert!(is_bundled(Path::new("C:/Program Files/RexCut/rexcut-ffmpeg.exe")));
        assert!(!is_bundled(Path::new("/usr/bin/ffmpeg")));
    }
}
