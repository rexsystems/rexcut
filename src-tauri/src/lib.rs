// RexCut: a fast, simple, open-source video editor.
// Copyright (C) 2026 RexCut contributors
//
// This program is free software: you can redistribute it and/or modify it
// under the terms of the GNU Affero General Public License as published by the
// Free Software Foundation, either version 3 of the License, or (at your
// option) any later version. See the LICENSE file for details.

mod captions;
mod export;
mod ffmpeg;
mod media;
mod projects;
mod record;
mod server;
mod tools;
mod update;

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use parking_lot::Mutex;
use tauri::{Emitter, Manager, State};
use tokio::sync::OnceCell;

use export::{ExportRequest, HardwareSupport};
use ffmpeg::{Ffmpeg, FfmpegStatus};
use media::{ImportCtx, MediaInfo, PlaybackCaps};
use server::MediaServer;

struct AppState {
    ff: OnceCell<Result<Arc<Ffmpeg>, String>>,
    server: Arc<MediaServer>,
    jobs: Arc<tokio::sync::Semaphore>,
    hardware: OnceCell<HardwareSupport>,
    export_cancel: Mutex<Option<Arc<AtomicBool>>>,
    captions_cancel: Mutex<Option<Arc<AtomicBool>>>,
    reverse_cancel: Mutex<Option<Arc<AtomicBool>>>,
    recorder: Mutex<Option<record::Recorder>>,
}

impl AppState {
    async fn ffmpeg(&self) -> Result<Arc<Ffmpeg>, String> {
        self.ff
            .get_or_init(|| async { Ffmpeg::locate().await.map(Arc::new).map_err(|e| e.to_string()) })
            .await
            .clone()
    }
}

#[tauri::command]
async fn ffmpeg_status(state: State<'_, AppState>) -> Result<FfmpegStatus, String> {
    Ok(match state.ffmpeg().await {
        Ok(ff) => FfmpegStatus {
            found: true,
            version: ff.version.clone(),
            path: ff.ffmpeg.to_string_lossy().into(),
            bundled: ffmpeg::is_bundled(&ff.ffmpeg),
            error: None,
        },
        Err(e) => FfmpegStatus { found: false, version: String::new(), path: String::new(), bundled: false, error: Some(e) },
    })
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct ImportResult {
    media: Vec<MediaInfo>,
    errors: Vec<String>,
}

#[tauri::command]
async fn import_media(app: tauri::AppHandle, state: State<'_, AppState>, paths: Vec<String>, caps: PlaybackCaps) -> Result<ImportResult, String> {
    let ff = state.ffmpeg().await?;
    let ctx = Arc::new(ImportCtx { app, ff, server: state.server.clone(), jobs: state.jobs.clone() });
    let mut res = ImportResult { media: vec![], errors: vec![] };
    for r in media::import(ctx, paths, caps).await {
        match r {
            Ok(m) => res.media.push(m),
            Err(e) => res.errors.push(e),
        }
    }
    Ok(res)
}

#[tauri::command]
async fn detect_hardware(state: State<'_, AppState>) -> Result<HardwareSupport, String> {
    let ff = state.ffmpeg().await?;
    Ok(state.hardware.get_or_init(|| export::detect_hardware(ff.clone())).await.clone())
}

#[tauri::command]
async fn export_video(app: tauri::AppHandle, state: State<'_, AppState>, request: ExportRequest) -> Result<(), String> {
    let ff = state.ffmpeg().await?;
    let hw = if request.hardware { state.hardware.get_or_init(|| export::detect_hardware(ff.clone())).await.clone() } else { HardwareSupport::default() };
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut slot = state.export_cancel.lock();
        if slot.is_some() {
            return Err("an export is already running".into());
        }
        *slot = Some(cancel.clone());
    }
    let res = export::run(ff, hw, request, cancel, |p| {
        let _ = app.emit("export-progress", p);
    })
    .await;
    *state.export_cancel.lock() = None;
    res.map_err(|e| e.to_string())
}

#[tauri::command]
fn cancel_export(state: State<'_, AppState>) {
    if let Some(c) = state.export_cancel.lock().as_ref() {
        c.store(true, Ordering::Relaxed);
    }
}

#[tauri::command]
fn caption_models() -> Vec<captions::ModelInfo> {
    captions::list_models()
}

/// Starts a captions job, refusing a second one while the first runs.
fn caption_job(state: &AppState) -> Result<Arc<AtomicBool>, String> {
    let mut slot = state.captions_cancel.lock();
    if slot.is_some() {
        return Err("captions are already being made".into());
    }
    let cancel = Arc::new(AtomicBool::new(false));
    *slot = Some(cancel.clone());
    Ok(cancel)
}

/// Downloads a speech model. Only called after the user agreed to the download in the UI.
#[tauri::command]
async fn download_caption_model(app: tauri::AppHandle, state: State<'_, AppState>, model: captions::Model) -> Result<(), String> {
    let cancel = caption_job(&state)?;
    let res = captions::download_model(model, cancel, |p| {
        let _ = app.emit("caption-progress", captions::CaptionProgress { phase: "download", progress: p });
    })
    .await;
    *state.captions_cancel.lock() = None;
    res.map(|_| ()).map_err(|e| e.to_string())
}

#[tauri::command]
async fn transcribe_captions(app: tauri::AppHandle, state: State<'_, AppState>, request: captions::TranscribeRequest) -> Result<Vec<captions::Caption>, String> {
    let ff = state.ffmpeg().await?;
    let cancel = caption_job(&state)?;
    let res = captions::transcribe(ff, request, cancel, move |p| {
        let _ = app.emit("caption-progress", captions::CaptionProgress { phase: "transcribe", progress: p });
    })
    .await;
    *state.captions_cancel.lock() = None;
    res.map_err(|e| e.to_string())
}

#[tauri::command]
fn cancel_captions(state: State<'_, AppState>) {
    if let Some(c) = state.captions_cancel.lock().as_ref() {
        c.store(true, Ordering::Relaxed);
    }
}

#[tauri::command]
async fn save_project(path: String, contents: String, thumb: Option<String>) -> Result<(), String> {
    tokio::task::spawn_blocking(move || projects::save(&path, &contents, thumb.as_deref()))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn load_project(path: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || projects::load(&path)).await.map_err(|e| e.to_string())?.map_err(|e| e.to_string())
}

#[tauri::command]
async fn list_projects(state: State<'_, AppState>) -> Result<Vec<projects::ProjectSummary>, String> {
    let server = state.server.clone();
    tokio::task::spawn_blocking(move || projects::list(&server)).await.map_err(|e| e.to_string())
}

#[tauri::command]
fn new_project_path(name: String) -> String {
    projects::new_path(&name).to_string_lossy().to_string()
}

#[tauri::command]
fn projects_folder() -> String {
    projects::projects_dir().to_string_lossy().to_string()
}

#[tauri::command]
fn delete_project(path: String) -> Result<(), String> {
    projects::delete(&path).map_err(|e| e.to_string())
}

#[tauri::command]
fn duplicate_project(path: String) -> Result<String, String> {
    projects::duplicate(&path).map_err(|e| e.to_string())
}

#[tauri::command]
fn list_backups(path: String) -> Vec<projects::Backup> {
    projects::list_backups(&path)
}

#[tauri::command]
fn restore_backup(path: String, saved: u64) -> Result<(), String> {
    projects::restore_backup(&path, saved).map_err(|e| e.to_string())
}

/// Makes a backwards copy of part of a video and returns where it is.
#[tauri::command]
async fn reverse_clip(app: tauri::AppHandle, state: State<'_, AppState>, path: String, start: f64, duration: f64) -> Result<String, String> {
    let ff = state.ffmpeg().await?;
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut slot = state.reverse_cancel.lock();
        if slot.is_some() {
            return Err("another clip is being reversed".into());
        }
        *slot = Some(cancel.clone());
    }
    let res = tools::reverse(ff, path.into(), start, duration, cancel, |p| {
        let _ = app.emit("reverse-progress", p);
    })
    .await;
    *state.reverse_cancel.lock() = None;
    res.map(|p| p.to_string_lossy().into()).map_err(|e| e.to_string())
}

#[tauri::command]
fn cancel_reverse(state: State<'_, AppState>) {
    if let Some(c) = state.reverse_cancel.lock().as_ref() {
        c.store(true, Ordering::Relaxed);
    }
}

#[derive(serde::Serialize)]
struct CleanAudio {
    path: String,
    url: String,
}

/// The file's sound with the noise taken out; made the first time and remembered.
#[tauri::command]
async fn denoise_audio(state: State<'_, AppState>, path: String, level: tools::Denoise, caps: PlaybackCaps) -> Result<CleanAudio, String> {
    let ff = state.ffmpeg().await?;
    let _permit = state.jobs.acquire().await;
    let out = tools::denoise(&ff, path.as_ref(), level, caps.aac).await.map_err(|e| e.to_string())?;
    Ok(CleanAudio { url: state.server.register(&out), path: out.to_string_lossy().into() })
}

#[tauri::command]
async fn measure_loudness(state: State<'_, AppState>, path: String, start: f64, duration: f64) -> Result<tools::Loudness, String> {
    let ff = state.ffmpeg().await?;
    tools::loudness(&ff, path.as_ref(), start, duration).await.map_err(|e| e.to_string())
}

#[tauri::command]
fn read_text_file(path: String) -> Result<String, String> {
    tools::read_text(path.as_ref()).map_err(|e| e.to_string())
}

#[tauri::command]
fn write_subtitles(path: String, contents: String) -> Result<(), String> {
    tools::write_subtitles(path.as_ref(), &contents).map_err(|e| e.to_string())
}

#[tauri::command]
fn list_luts() -> Vec<tools::LutFile> {
    tools::list_luts()
}

#[tauri::command]
fn add_lut(path: String) -> Result<tools::LutFile, String> {
    tools::add_lut(path.as_ref()).map_err(|e| e.to_string())
}

#[tauri::command]
fn read_lut(id: String) -> Result<String, String> {
    tools::read_lut(&id).map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn start_recording(app: tauri::AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    let mut slot = state.recorder.lock();
    if slot.is_some() {
        return Err("already recording".into());
    }
    let level = move |l: f64| {
        let _ = app.emit("record-level", l);
    };
    *slot = Some(record::Recorder::start(&projects::projects_dir().join("Recordings"), level).map_err(|e| e.to_string())?);
    Ok(())
}

#[tauri::command(async)]
fn stop_recording(state: State<'_, AppState>) -> Result<String, String> {
    let r = state.recorder.lock().take().ok_or("nothing is being recorded")?;
    r.stop().map(|p| p.to_string_lossy().into()).map_err(|e| e.to_string())
}

#[tauri::command]
async fn check_update(app: tauri::AppHandle) -> Result<Option<update::UpdateInfo>, String> {
    update::check(&app).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn install_update(app: tauri::AppHandle) -> Result<(), String> {
    update::install(&app, |p| {
        let _ = app.emit("update-progress", p);
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
fn open_download_page() -> Result<(), String> {
    update::open_download_page().map_err(|e| e.to_string())
}

/// Shows a file in the system file manager (selected where the platform supports it).
#[tauri::command]
fn reveal_path(path: String) -> Result<(), String> {
    let p = std::path::PathBuf::from(&path);
    if !p.exists() {
        return Err("the file is no longer there".into());
    }
    #[cfg(target_os = "windows")]
    let res = {
        use std::os::windows::process::CommandExt;
        std::process::Command::new("explorer").raw_arg(format!("/select,\"{}\"", p.display())).spawn()
    };
    #[cfg(target_os = "macos")]
    let res = std::process::Command::new("open").arg("-R").arg(&p).spawn();
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    let res = std::process::Command::new("xdg-open").arg(p.parent().unwrap_or(&p)).spawn();
    res.map(|_| ()).map_err(|e| format!("could not open the file manager: {e}"))
}

/// `rexcut render <request.json>`: renders an export request without opening a window.
/// Handy for automation and for reproducing export bugs from a saved request.
pub fn cli_render(path: &str) -> anyhow::Result<()> {
    let req: ExportRequest = serde_json::from_str(&std::fs::read_to_string(path)?)?;
    let rt = tokio::runtime::Runtime::new()?;
    rt.block_on(async {
        let ff = Arc::new(Ffmpeg::locate().await?);
        let hw = if req.hardware { export::detect_hardware(ff.clone()).await } else { HardwareSupport::default() };
        let output = req.output.clone();
        export::run(ff, hw, req, Arc::new(AtomicBool::new(false)), |p| {
            eprint!("\r{:5.1}%  {:4.1}x", p.progress * 100.0, p.speed);
        })
        .await?;
        eprintln!("\nwrote {output}");
        Ok(())
    })
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let server = tauri::async_runtime::block_on(MediaServer::start())?;
            let workers = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4);
            app.manage(AppState {
                ff: OnceCell::new(),
                server,
                // FFmpeg is multithreaded already; a few concurrent jobs keep the CPU busy without thrashing.
                jobs: Arc::new(tokio::sync::Semaphore::new((workers / 4).clamp(1, 3))),
                hardware: OnceCell::new(),
                export_cancel: Mutex::new(None),
                captions_cancel: Mutex::new(None),
                reverse_cancel: Mutex::new(None),
                recorder: Mutex::new(None),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            ffmpeg_status,
            import_media,
            detect_hardware,
            export_video,
            cancel_export,
            caption_models,
            download_caption_model,
            transcribe_captions,
            cancel_captions,
            save_project,
            load_project,
            list_projects,
            new_project_path,
            projects_folder,
            delete_project,
            duplicate_project,
            reveal_path,
            list_backups,
            restore_backup,
            reverse_clip,
            cancel_reverse,
            denoise_audio,
            measure_loudness,
            read_text_file,
            write_subtitles,
            list_luts,
            add_lut,
            read_lut,
            start_recording,
            stop_recording,
            check_update,
            install_update,
            open_download_page
        ])
        .run(tauri::generate_context!())
        .expect("error while running RexCut");
}
