//! Finding and installing new versions. Updates come from the project's GitHub releases and are only
//! installed when they carry a signature made with the release key (see `plugins.updater` in tauri.conf.json).

use anyhow::{Context, Result, bail};
use serde::Serialize;
use tauri::AppHandle;
use tauri_plugin_updater::UpdaterExt;

const RELEASES: &str = "https://github.com/rexsystems/rexcut/releases/latest";

#[derive(Debug, Clone, Serialize)]
pub struct UpdateInfo {
    pub version: String,
    pub notes: String,
}

/// The newest version when it is newer than this one. Development builds never look.
pub async fn check(app: &AppHandle) -> Result<Option<UpdateInfo>> {
    if cfg!(debug_assertions) {
        return Ok(None);
    }
    let found = app.updater()?.check().await?;
    Ok(found.map(|u| UpdateInfo { version: u.version.clone(), notes: u.body.clone().unwrap_or_default() }))
}

/// Downloads, checks and installs the newest version, then starts it.
pub async fn install(app: &AppHandle, on_progress: impl Fn(f64)) -> Result<()> {
    let update = app.updater()?.check().await?.context("there is no new version")?;
    let mut got = 0u64;
    let mut last = 0.0;
    update
        .download_and_install(
            |n, total| {
                got += n as u64;
                let p = total.map_or(0.0, |t| got as f64 / t.max(1) as f64);
                if p - last > 0.01 {
                    last = p;
                    on_progress(p);
                }
            },
            || {},
        )
        .await?;
    app.restart()
}

/// Opens the download page, for copies that cannot replace themselves.
pub fn open_download_page() -> Result<()> {
    #[cfg(target_os = "windows")]
    let mut cmd = {
        let mut c = std::process::Command::new("explorer");
        c.arg(RELEASES);
        c
    };
    #[cfg(target_os = "macos")]
    let mut cmd = {
        let mut c = std::process::Command::new("open");
        c.arg(RELEASES);
        c
    };
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    let mut cmd = {
        let mut c = std::process::Command::new("xdg-open");
        c.arg(RELEASES);
        c
    };
    if let Err(e) = cmd.spawn() {
        bail!("could not open the browser: {e}. The page is {RELEASES}");
    }
    Ok(())
}
