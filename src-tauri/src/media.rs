//! Importing media: probing, preview proxies, timeline thumbnails and waveforms.
//!
//! The editor UI plays media inside the system webview. Webviews only decode a
//! handful of codecs, and which ones depends on the OS, so the frontend reports
//! what it can play (`PlaybackCaps`). Anything else gets a lightweight proxy
//! that is used only for preview; export always reads the original file.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use anyhow::{Result, anyhow};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

use crate::ffmpeg::{Ffmpeg, run_with_progress};
use crate::server::MediaServer;

#[derive(Debug, Clone, Copy, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PlaybackCaps {
    pub mp4_h264: bool,
    pub mp4_hevc: bool,
    pub mp4_av1: bool,
    pub webm_vp8: bool,
    pub webm_vp9: bool,
    pub webm_av1: bool,
    pub aac: bool,
    pub mp3: bool,
    pub opus: bool,
    pub vorbis: bool,
    pub flac: bool,
    pub wav: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MediaKind {
    Video,
    Audio,
    Image,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaInfo {
    pub id: String,
    pub path: String,
    pub name: String,
    pub kind: MediaKind,
    pub duration: f64,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub has_audio: bool,
    pub video_codec: Option<String>,
    pub audio_codec: Option<String>,
    pub size: u64,
    /// URL the preview player loads (original or proxy). `None` while a proxy is still being made.
    pub preview_url: Option<String>,
    pub proxy: ProxyState,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ProxyState {
    None,
    Pending,
    Ready,
    Failed,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct MediaPatch {
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preview_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub proxy: Option<ProxyState>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub proxy_progress: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thumbs: Option<Thumbs>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub waveform: Option<Waveform>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Thumbs {
    pub url: String,
    pub count: u32,
    pub tile_width: u32,
    pub tile_height: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Waveform {
    pub peaks_per_second: u32,
    pub peaks: Vec<u8>,
}

pub const THUMB_HEIGHT: u32 = 72;
const PEAKS_PER_SECOND: u32 = 50;
const WAVE_RATE: u32 = 8000;

fn cache_root() -> PathBuf {
    dirs::cache_dir().unwrap_or_else(std::env::temp_dir).join("rexcut")
}

/// Stable per-file cache directory, invalidated when the file changes.
pub(crate) fn cache_dir_for(path: &Path, meta: &std::fs::Metadata) -> PathBuf {
    let mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_nanos())
        .unwrap_or_default();
    let mut h = blake3::Hasher::new();
    h.update(path.to_string_lossy().as_bytes());
    h.update(&meta.len().to_le_bytes());
    h.update(&mtime.to_le_bytes());
    cache_root().join(&h.finalize().to_hex()[..24])
}

fn parse_rate(s: &str) -> f64 {
    let mut it = s.split('/');
    let n: f64 = it.next().and_then(|v| v.parse().ok()).unwrap_or(0.0);
    let d: f64 = it.next().and_then(|v| v.parse().ok()).unwrap_or(1.0);
    if d > 0.0 { n / d } else { 0.0 }
}

fn stream_rotation(s: &serde_json::Value) -> i64 {
    if let Some(r) = s["tags"]["rotate"].as_str().and_then(|v| v.parse::<i64>().ok()) {
        return r;
    }
    s["side_data_list"]
        .as_array()
        .and_then(|l| l.iter().find_map(|d| d["rotation"].as_f64()))
        .map(|r| r as i64)
        .unwrap_or(0)
}

const IMAGE_CODECS: &[&str] = &["png", "mjpeg", "webp", "bmp", "tiff", "jpeg2000", "jpegxl", "heif", "hevc", "av1", "qoi", "exr", "dpx", "sgi", "targa", "pcx", "ppm", "pgm", "psd", "photocd", "xbm", "xpm"];
const WEB_IMAGE_EXT: &[&str] = &["png", "jpg", "jpeg", "webp", "gif", "bmp", "avif", "svg"];

struct Probed {
    info: MediaInfo,
    container: String,
    pix_fmt: String,
}

async fn probe(ff: &Ffmpeg, path: &Path) -> Result<Probed> {
    let meta = std::fs::metadata(path)?;
    let json = ff.probe(path).await?;
    let format = &json["format"];
    let container = format["format_name"].as_str().unwrap_or_default().to_string();
    let streams = json["streams"].as_array().cloned().unwrap_or_default();

    let video = streams.iter().find(|s| {
        s["codec_type"] == "video" && s["disposition"]["attached_pic"].as_i64().unwrap_or(0) == 0
    });
    let audio = streams.iter().find(|s| s["codec_type"] == "audio");

    let duration = format["duration"]
        .as_str()
        .and_then(|d| d.parse::<f64>().ok())
        .or_else(|| video.and_then(|v| v["duration"].as_str()?.parse().ok()))
        .unwrap_or(0.0);

    let ext = path.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    let video_codec = video.and_then(|v| v["codec_name"].as_str()).map(String::from);
    let is_image = match &video_codec {
        Some(c) => {
            let frames = video.and_then(|v| v["nb_frames"].as_str()?.parse::<u64>().ok());
            container.ends_with("_pipe")
                || container == "image2"
                || (audio.is_none() && IMAGE_CODECS.contains(&c.as_str()) && (duration <= 0.05 || frames == Some(1)))
        }
        None => false,
    };

    let kind = if is_image {
        MediaKind::Image
    } else if video.is_some() {
        MediaKind::Video
    } else if audio.is_some() {
        MediaKind::Audio
    } else {
        return Err(anyhow!("no audio or video stream in this file"));
    };

    let (mut width, mut height, fps, pix_fmt) = match video {
        Some(v) => (
            v["width"].as_u64().unwrap_or(0) as u32,
            v["height"].as_u64().unwrap_or(0) as u32,
            parse_rate(v["avg_frame_rate"].as_str().unwrap_or("0/1")),
            v["pix_fmt"].as_str().unwrap_or_default().to_string(),
        ),
        None => (0, 0, 0.0, String::new()),
    };
    if let Some(v) = video
        && stream_rotation(v).rem_euclid(180) == 90 {
            std::mem::swap(&mut width, &mut height);
        }

    let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let id = blake3::hash(path.to_string_lossy().as_bytes()).to_hex()[..16].to_string();
    let _ = ext;

    Ok(Probed {
        info: MediaInfo {
            id,
            path: path.to_string_lossy().to_string(),
            name,
            kind,
            duration: if kind == MediaKind::Image { 0.0 } else { duration },
            width,
            height,
            fps: if fps.is_finite() && fps > 0.0 { fps } else { 30.0 },
            has_audio: audio.is_some() && kind != MediaKind::Image,
            video_codec,
            audio_codec: audio.and_then(|a| a["codec_name"].as_str()).map(String::from),
            size: meta.len(),
            preview_url: None,
            proxy: ProxyState::None,
        },
        container,
        pix_fmt,
    })
}

fn audio_playable(codec: &str, caps: &PlaybackCaps, webm: bool) -> bool {
    match codec {
        "opus" => caps.opus,
        "vorbis" => caps.vorbis && webm,
        "aac" => caps.aac && !webm,
        "mp3" => caps.mp3 && !webm,
        _ => false,
    }
}

/// Can the webview play the original file directly?
fn playable(p: &Probed, ext: &str, caps: &PlaybackCaps) -> bool {
    let i = &p.info;
    match i.kind {
        MediaKind::Image => WEB_IMAGE_EXT.contains(&ext),
        MediaKind::Audio => {
            let c = i.audio_codec.as_deref().unwrap_or_default();
            match ext {
                "mp3" => c == "mp3" && caps.mp3,
                "m4a" | "aac" | "mp4" => c == "aac" && caps.aac,
                "ogg" | "oga" | "opus" | "webm" => (c == "opus" && caps.opus) || (c == "vorbis" && caps.vorbis),
                "flac" => c == "flac" && caps.flac,
                "wav" => c.starts_with("pcm_s16") && caps.wav,
                _ => false,
            }
        }
        MediaKind::Video => {
            let is_mp4 = p.container.contains("mp4") && matches!(ext, "mp4" | "m4v" | "mov");
            let is_webm = p.container.contains("webm") && ext == "webm";
            let eight_bit = matches!(p.pix_fmt.as_str(), "yuv420p" | "yuvj420p");
            let v = match i.video_codec.as_deref().unwrap_or_default() {
                "h264" => is_mp4 && caps.mp4_h264 && eight_bit,
                "hevc" => is_mp4 && caps.mp4_hevc,
                "av1" => (is_mp4 && caps.mp4_av1) || (is_webm && caps.webm_av1),
                "vp9" => is_webm && caps.webm_vp9,
                "vp8" => is_webm && caps.webm_vp8,
                _ => false,
            };
            let a = match &i.audio_codec {
                Some(c) => audio_playable(c, caps, is_webm),
                None => true,
            };
            v && a && (is_mp4 || is_webm)
        }
    }
}

pub struct ImportCtx {
    pub app: AppHandle,
    pub ff: Arc<Ffmpeg>,
    pub server: Arc<MediaServer>,
    pub jobs: Arc<tokio::sync::Semaphore>,
}

/// Probes the files and returns their info right away; proxies, thumbnails and
/// waveforms are produced in the background and delivered as `media-update` events.
pub async fn import(ctx: Arc<ImportCtx>, paths: Vec<String>, caps: PlaybackCaps) -> Vec<Result<MediaInfo, String>> {
    let mut out = Vec::with_capacity(paths.len());
    for p in paths {
        let path = PathBuf::from(&p);
        match probe(&ctx.ff, &path).await {
            Ok(mut probed) => {
                let ext = path.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
                let meta = std::fs::metadata(&path).ok();
                let dir = meta.as_ref().map(|m| cache_dir_for(&path, m)).unwrap_or_else(|| cache_root().join("misc"));
                let _ = std::fs::create_dir_all(&dir);

                let direct = playable(&probed, &ext, &caps);
                if direct {
                    probed.info.preview_url = Some(ctx.server.register(&path));
                } else {
                    let proxy = proxy_path(&dir, &probed.info, &caps);
                    if proxy.is_file() {
                        probed.info.preview_url = Some(ctx.server.register(&proxy));
                        probed.info.proxy = ProxyState::Ready;
                    } else {
                        probed.info.proxy = ProxyState::Pending;
                    }
                }

                let info = probed.info.clone();
                let task_ctx = ctx.clone();
                tokio::spawn(async move { background(task_ctx, info, path, dir, caps).await });
                out.push(Ok(probed.info));
            }
            Err(e) => out.push(Err(format!("{}: {e}", path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or(p)))),
        }
    }
    out
}

fn proxy_path(dir: &Path, info: &MediaInfo, caps: &PlaybackCaps) -> PathBuf {
    match info.kind {
        MediaKind::Image => dir.join("proxy.png"),
        MediaKind::Audio => dir.join(if caps.aac { "proxy.m4a" } else { "proxy.webm" }),
        MediaKind::Video => dir.join(if caps.mp4_h264 { "proxy.mp4" } else { "proxy.webm" }),
    }
}

fn emit(app: &AppHandle, patch: MediaPatch) {
    let _ = app.emit("media-update", patch);
}

async fn background(ctx: Arc<ImportCtx>, info: MediaInfo, path: PathBuf, dir: PathBuf, caps: PlaybackCaps) {
    let id = info.id.clone();

    // Thumbnails and waveform are cheap and make the timeline usable immediately.
    let thumbs = async {
        if info.kind != MediaKind::Video {
            return;
        }
        let _permit = ctx.jobs.acquire().await;
        match thumbnails(&ctx.ff, &path, &dir, &info).await {
            Ok(mut t) => {
                t.url = ctx.server.register(Path::new(&t.url));
                emit(&ctx.app, MediaPatch { id: id.clone(), thumbs: Some(t), ..Default::default() });
            }
            Err(e) => eprintln!("thumbnails failed for {}: {e}", info.name),
        }
    };
    let wave = async {
        if !info.has_audio {
            return;
        }
        let _permit = ctx.jobs.acquire().await;
        match waveform(&ctx.ff, &path, &dir).await {
            Ok(w) => emit(&ctx.app, MediaPatch { id: id.clone(), waveform: Some(w), ..Default::default() }),
            Err(e) => eprintln!("waveform failed for {}: {e}", info.name),
        }
    };
    tokio::join!(thumbs, wave);

    if info.proxy == ProxyState::Pending {
        let _permit = ctx.jobs.acquire().await;
        let out = proxy_path(&dir, &info, &caps);
        let app = ctx.app.clone();
        let pid = id.clone();
        let mut last = -1.0;
        let res = make_proxy(&ctx.ff, &path, &out, &info, &caps, |p| {
            if p - last >= 0.02 {
                last = p;
                emit(&app, MediaPatch { id: pid.clone(), proxy_progress: Some(p), ..Default::default() });
            }
        })
        .await;
        match res {
            Ok(()) => emit(
                &ctx.app,
                MediaPatch {
                    id,
                    preview_url: Some(ctx.server.register(&out)),
                    proxy: Some(ProxyState::Ready),
                    ..Default::default()
                },
            ),
            Err(e) => {
                let _ = std::fs::remove_file(&out);
                emit(&ctx.app, MediaPatch { id, proxy: Some(ProxyState::Failed), error: Some(e.to_string()), ..Default::default() })
            }
        }
    }
}

async fn thumbnails(ff: &Ffmpeg, src: &Path, dir: &Path, info: &MediaInfo) -> Result<Thumbs> {
    let aspect = if info.height > 0 { info.width as f64 / info.height as f64 } else { 16.0 / 9.0 };
    let tile_h = THUMB_HEIGHT;
    let tile_w = ((tile_h as f64 * aspect).round() as u32).clamp(24, 256) & !1;
    // One thumbnail every ~2 s, at most 80: enough detail for the timeline at any zoom.
    let count = ((info.duration / 2.0).ceil() as u32).clamp(1, 80);
    let out = dir.join(format!("strip_{count}.jpg"));
    if !out.is_file() {
        let rate = count as f64 / info.duration.max(0.1);
        // Frames stop at the last keyframe; repeating it fills the strip, which would end in black otherwise.
        let vf = format!("fps={rate:.6},scale={tile_w}:{tile_h}:force_original_aspect_ratio=increase,crop={tile_w}:{tile_h},tpad=stop=-1:stop_mode=clone,tile={count}x1");
        // Decoding keyframes only makes this roughly 10x faster on long files.
        let args: Vec<OsString> = vec![
            "-skip_frame".into(), "nokey".into(),
            "-i".into(), src.into(),
            "-an".into(), "-vf".into(), vf.into(),
            ff.vfr_args()[0].into(), ff.vfr_args()[1].into(),
            "-frames:v".into(), "1".into(),
            "-q:v".into(), "5".into(),
            out.clone().into(),
        ];
        if ff.run(&args).await.is_err() {
            // Some codecs/containers report no keyframes; fall back to a full decode.
            let mut args = args;
            args.drain(0..2);
            ff.run(&args).await?;
        }
    }
    Ok(Thumbs { url: out.to_string_lossy().to_string(), count, tile_width: tile_w, tile_height: tile_h })
}

async fn waveform(ff: &Ffmpeg, src: &Path, dir: &Path) -> Result<Waveform> {
    let cache = dir.join("wave.bin");
    if let Ok(peaks) = std::fs::read(&cache) {
        return Ok(Waveform { peaks_per_second: PEAKS_PER_SECOND, peaks });
    }
    let out = crate::ffmpeg::command(&ff.ffmpeg)
        .args(["-hide_banner", "-nostdin", "-loglevel", "error", "-i"])
        .arg(src)
        .args(["-vn", "-ac", "1", "-ar", &WAVE_RATE.to_string(), "-f", "s16le", "-"])
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .output()
        .await?;
    let samples = out.stdout.chunks_exact(2).map(|c| i16::from_le_bytes([c[0], c[1]]).unsigned_abs());
    let per_peak = (WAVE_RATE / PEAKS_PER_SECOND) as usize;
    let mut peaks = Vec::with_capacity(out.stdout.len() / 2 / per_peak + 1);
    let mut max = 0u16;
    for (i, s) in samples.enumerate() {
        max = max.max(s);
        if (i + 1) % per_peak == 0 {
            peaks.push(((max as f32 / 32768.0).sqrt() * 255.0) as u8);
            max = 0;
        }
    }
    let _ = std::fs::write(&cache, &peaks);
    Ok(Waveform { peaks_per_second: PEAKS_PER_SECOND, peaks })
}

async fn make_proxy(ff: &Ffmpeg, src: &Path, out: &Path, info: &MediaInfo, caps: &PlaybackCaps, mut progress: impl FnMut(f64)) -> Result<()> {
    let tmp = out.with_extension(format!("part.{}", out.extension().unwrap().to_string_lossy()));
    let mut args: Vec<OsString> = vec!["-i".into(), src.into()];
    match info.kind {
        MediaKind::Image => {
            args.extend(["-frames:v".into(), "1".into(), "-update".into(), "1".into()]);
        }
        MediaKind::Audio => {
            args.push("-vn".into());
            if caps.aac {
                args.extend(["-c:a", "aac", "-b:a", "192k"].map(OsString::from));
            } else {
                args.extend(["-c:a", "libopus", "-b:a", "160k"].map(OsString::from));
            }
        }
        MediaKind::Video => {
            // Short side capped at 720 px, frequent keyframes so scrubbing stays snappy.
            let vf = "scale=w='trunc(min(1,720/min(iw,ih))*iw/2)*2':h='trunc(min(1,720/min(iw,ih))*ih/2)*2',format=yuv420p";
            args.extend(["-map", "0:v:0", "-map", "0:a:0?", "-vf", vf, "-g", "15", "-keyint_min", "15"].map(OsString::from));
            if caps.mp4_h264 {
                if ff.has_encoder("libx264") {
                    args.extend(["-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-tune", "fastdecode"].map(OsString::from));
                } else {
                    args.extend(["-c:v", "libopenh264", "-b:v", "4M"].map(OsString::from));
                }
                args.extend(["-c:a", "aac", "-b:a", "160k", "-ac", "2", "-movflags", "+faststart"].map(OsString::from));
            } else {
                args.extend(["-c:v", "libvpx-vp9", "-deadline", "realtime", "-cpu-used", "8", "-row-mt", "1", "-b:v", "3M"].map(OsString::from));
                args.extend(["-c:a", "libopus", "-b:a", "128k", "-ac", "2"].map(OsString::from));
            }
        }
    }
    args.push(tmp.clone().into());
    let total = info.duration.max(0.001);
    run_with_progress(ff, &args, None, |t, _| progress((t / total).clamp(0.0, 1.0))).await?;
    std::fs::rename(&tmp, out)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn caps_h264() -> PlaybackCaps {
        PlaybackCaps { mp4_h264: true, aac: true, mp3: true, opus: true, webm_vp9: true, ..Default::default() }
    }

    /// Probe, thumbnails, waveform and proxy against real files; skipped without FFmpeg.
    #[tokio::test]
    async fn import_pipeline() {
        let Ok(ff) = Ffmpeg::locate().await else { return };
        let dir = std::env::temp_dir().join("rexcut-test-media");
        std::fs::create_dir_all(&dir).unwrap();
        let mkv = dir.join("clip.mkv");
        let a: Vec<OsString> = ["-f", "lavfi", "-i", "testsrc2=s=320x240:r=25:d=3", "-f", "lavfi", "-i", "sine=d=3", "-c:v", "mpeg4", "-c:a", "ac3"]
            .map(OsString::from).into_iter().chain([mkv.clone().into()]).collect();
        ff.run(&a).await.unwrap();
        let png = dir.join("still.png");
        let a: Vec<OsString> = ["-f", "lavfi", "-i", "color=c=red:s=64x48", "-frames:v", "1"].map(OsString::from).into_iter().chain([png.clone().into()]).collect();
        ff.run(&a).await.unwrap();

        let p = probe(&ff, &mkv).await.unwrap();
        assert_eq!(p.info.kind, MediaKind::Video);
        assert_eq!((p.info.width, p.info.height), (320, 240));
        assert!((p.info.duration - 3.0).abs() < 0.2);
        assert!(p.info.has_audio);
        // MPEG-4 Part 2 + AC-3 in Matroska is not playable in any webview.
        assert!(!playable(&p, "mkv", &caps_h264()));

        let img = probe(&ff, &png).await.unwrap();
        assert_eq!(img.info.kind, MediaKind::Image);
        assert!(playable(&img, "png", &caps_h264()));

        let t = thumbnails(&ff, &mkv, &dir, &p.info).await.unwrap();
        assert!(Path::new(&t.url).is_file());
        assert_eq!(t.tile_height, THUMB_HEIGHT);

        let _ = std::fs::remove_file(dir.join("wave.bin"));
        let w = waveform(&ff, &mkv, &dir).await.unwrap();
        assert!((w.peaks.len() as f64 / PEAKS_PER_SECOND as f64 - 3.0).abs() < 0.2);
        assert!(w.peaks.iter().any(|&v| v > 60), "a -18 dB sine should register");

        let out = dir.join("proxy.mp4");
        let _ = std::fs::remove_file(&out);
        make_proxy(&ff, &mkv, &out, &p.info, &caps_h264(), |_| {}).await.unwrap();
        let pp = probe(&ff, &out).await.unwrap();
        assert!(playable(&pp, "mp4", &caps_h264()), "proxy must be playable: {:?} {:?}", pp.info.video_codec, pp.info.audio_codec);
    }
}
