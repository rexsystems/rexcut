//! Jobs that make new files from a clip's footage: playing it backwards, taking noise out of its sound,
//! and measuring how loud it is. Also the small text files the editor reads and writes (LUTs, subtitles).

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize};
use tokio::task::JoinSet;

use crate::export::f;
use crate::ffmpeg::Ffmpeg;

/* ---------------------------------------------------------------- reverse */

/// Parts reversed at the same time. Each one holds its frames in memory.
const PARALLEL: usize = 3;

fn rate(s: &str) -> Option<f64> {
    let (n, d) = s.split_once('/').unwrap_or((s, "1"));
    let v = n.parse::<f64>().ok()? / d.parse::<f64>().ok()?;
    (v.is_finite() && v > 0.0).then_some(v)
}

/// Where reversed footage goes. Projects point at these files, so they live next to them and not in a cache.
fn reversed_path(src: &Path, start: f64, duration: f64) -> PathBuf {
    let mut h = blake3::Hasher::new();
    h.update(src.to_string_lossy().as_bytes());
    if let Ok(m) = std::fs::metadata(src) {
        h.update(&m.len().to_le_bytes());
    }
    h.update(format!("{start:.4}|{duration:.4}").as_bytes());
    let stem = src.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    let stem: String = stem.chars().take(60).collect();
    crate::projects::projects_dir().join("Reversed").join(format!("{stem} reversed {}.mp4", &h.finalize().to_hex()[..8]))
}

/// Writes `duration` seconds of a video from `start` playing backwards, sound included.
///
/// FFmpeg has to hold every frame it reverses, which for a minute of HD is more memory than most computers
/// have. So the footage is reversed in short parts, and the parts are joined last to first.
pub async fn reverse(ff: Arc<Ffmpeg>, src: PathBuf, start: f64, duration: f64, cancel: Arc<AtomicBool>, mut on_progress: impl FnMut(f64)) -> Result<PathBuf> {
    reverse_to(ff, reversed_path(&src, start, duration), src, start, duration, cancel, &mut on_progress).await
}

async fn reverse_to(ff: Arc<Ffmpeg>, out: PathBuf, src: PathBuf, start: f64, duration: f64, cancel: Arc<AtomicBool>, on_progress: &mut impl FnMut(f64)) -> Result<PathBuf> {
    if out.is_file() {
        return Ok(out);
    }
    let info = ff.probe(&src).await?;
    let streams = info["streams"].as_array().cloned().unwrap_or_default();
    let video = streams.iter().find(|s| s["codec_type"] == "video").context("this file has no picture")?;
    let sound = streams.iter().any(|s| s["codec_type"] == "audio");
    let fps_text = ["avg_frame_rate", "r_frame_rate"].iter().filter_map(|k| video[*k].as_str()).find(|s| rate(s).is_some()).unwrap_or("30").to_string();
    let fps = rate(&fps_text).unwrap_or(30.0);
    let pixels = video["width"].as_u64().unwrap_or(1920) * video["height"].as_u64().unwrap_or(1080);
    let frames = (duration * fps + 0.01).floor().max(1.0) as u64;
    // About 200 MB of frames per part.
    let per_part = (130_000_000 / pixels.max(1)).clamp(4, fps.ceil() as u64);
    let parts = frames.div_ceil(per_part);

    let dir = out.parent().unwrap();
    std::fs::create_dir_all(dir)?;
    let work = std::env::temp_dir().join(format!("rexcut-reverse-{}-{}", std::process::id(), out.file_stem().unwrap().to_string_lossy().len() as u64 * 1000 + parts));
    std::fs::create_dir_all(&work)?;
    let encoder: &[&str] = if ff.has_encoder("libx264") { &["-c:v", "libx264", "-preset", "veryfast", "-crf", "15"] } else { &["-c:v", "libopenh264", "-b:v", "24M"] };

    let result = async {
        let mut jobs: JoinSet<Result<()>> = JoinSet::new();
        let (mut next, mut done) = (0, 0);
        while done < parts {
            if cancel.load(Ordering::Relaxed) {
                bail!("cancelled");
            }
            while next < parts && jobs.len() < PARALLEL {
                let n = per_part.min(frames - next * per_part);
                let mut args: Vec<OsString> = vec!["-ss".into(), f(start + (next * per_part) as f64 / fps).into(), "-t".into(), f((n + 1) as f64 / fps).into(), "-i".into(), src.clone().into()];
                args.extend(["-an", "-vf"].map(OsString::from));
                args.push(format!("fps={fps_text},trim=end_frame={n},reverse,setpts=N/({fps_text})/TB,format=yuv420p").into());
                args.extend(encoder.iter().map(OsString::from));
                args.extend(["-video_track_timescale".into(), "90000".into(), work.join(format!("{next}.mp4")).into()]);
                let ff = ff.clone();
                jobs.spawn(async move { ff.run(&args).await });
                next += 1;
            }
            jobs.join_next().await.context("no part to wait for")???;
            done += 1;
            on_progress(done as f64 / parts as f64 * 0.95);
        }

        let list: String = (0..parts).rev().map(|i| format!("file '{i}.mp4'\n")).collect();
        std::fs::write(work.join("list.txt"), format!("ffconcat version 1.0\n{list}"))?;
        let mut args: Vec<OsString> = ["-f", "concat", "-safe", "0", "-i"].map(OsString::from).to_vec();
        args.push(work.join("list.txt").into());
        if sound {
            let wav = work.join("sound.wav");
            let mut a: Vec<OsString> = vec!["-ss".into(), f(start).into(), "-t".into(), f(frames as f64 / fps).into(), "-i".into(), src.clone().into()];
            a.extend(["-vn", "-af", "areverse"].map(OsString::from));
            a.push(wav.clone().into());
            ff.run(&a).await?;
            args.extend(["-i".into(), wav.into()]);
        }
        args.extend(["-c:v", "copy", "-c:a", "aac", "-b:a", "256k", "-movflags", "+faststart", "-f", "mp4"].map(OsString::from));
        let part = out.with_extension("part");
        args.push(part.clone().into());
        ff.run(&args).await?;
        std::fs::rename(&part, &out)?;
        on_progress(1.0);
        Ok(())
    }
    .await;
    let _ = std::fs::remove_dir_all(&work);
    result.map(|()| out)
}

/* ---------------------------------------------------------------- noise */

#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Denoise {
    Light,
    Strong,
}

/// Level of the steady noise in a file, in dB: how loud its quietest moments are, leaving out true silence.
async fn noise_floor(ff: &Ffmpeg, src: &Path) -> Result<f64> {
    let out = crate::ffmpeg::command(&ff.ffmpeg)
        .args(["-hide_banner", "-nostdin", "-v", "error", "-i"])
        .arg(src)
        .args(["-vn", "-af", "aformat=sample_rates=48000:channel_layouts=mono,highpass=f=70,asetnsamples=n=4800:p=0,astats=metadata=1:reset=1:measure_perchannel=none:measure_overall=RMS_level,ametadata=print:key=lavfi.astats.Overall.RMS_level:file=-", "-f", "null", "-"])
        .output()
        .await?;
    let mut levels: Vec<f64> = String::from_utf8_lossy(&out.stdout).lines().filter_map(|l| l.split_once("RMS_level=")?.1.trim().parse().ok()).filter(|v: &f64| *v > -90.0).collect();
    levels.sort_by(f64::total_cmp);
    Ok(levels.get(levels.len() / 10).copied().unwrap_or(-60.0))
}

/// The sound of a whole file with steady noise (fans, hiss, hum) taken out. Made once and kept with the file's cache.
pub async fn denoise(ff: &Ffmpeg, src: &Path, level: Denoise, aac: bool) -> Result<PathBuf> {
    let meta = std::fs::metadata(src)?;
    let dir = crate::media::cache_dir_for(src, &meta);
    std::fs::create_dir_all(&dir)?;
    let (name, cut) = match level {
        Denoise::Light => ("light", 10),
        Denoise::Strong => ("strong", 24),
    };
    let ext = if aac { "m4a" } else { "webm" };
    let out = dir.join(format!("clean_{name}.{ext}"));
    if out.is_file() {
        return Ok(out);
    }
    let part = dir.join(format!("clean_{name}.part.{ext}"));
    let mut args: Vec<OsString> = vec!["-i".into(), src.into()];
    args.extend(["-vn", "-af"].map(OsString::from));
    // The filter needs to know where the noise ends and the voice begins; a little above the floor works for both.
    let floor = (noise_floor(ff, src).await? + 5.0).clamp(-78.0, -22.0);
    args.push(format!("highpass=f=70,afftdn=nr={cut}:nf={floor:.1}").into());
    args.extend(if aac { ["-c:a", "aac", "-b:a", "256k"] } else { ["-c:a", "libopus", "-b:a", "192k"] }.map(OsString::from));
    args.push(part.clone().into());
    ff.run(&args).await?;
    std::fs::rename(&part, &out)?;
    Ok(out)
}

/* ---------------------------------------------------------------- loudness */

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Loudness {
    /// Integrated loudness in LUFS, as streaming sites measure it.
    pub lufs: f64,
    /// Highest true peak in dB.
    pub peak: f64,
}

pub async fn loudness(ff: &Ffmpeg, src: &Path, start: f64, duration: f64) -> Result<Loudness> {
    let out = crate::ffmpeg::command(&ff.ffmpeg)
        .args(["-hide_banner", "-nostdin", "-ss", &f(start), "-t", &f(duration), "-i"])
        .arg(src)
        .args(["-vn", "-af", "loudnorm=print_format=json", "-f", "null", "-"])
        .output()
        .await?;
    let log = String::from_utf8_lossy(&out.stderr);
    let json = log.rfind('{').and_then(|a| log[a..].find('}').map(|b| &log[a..=a + b])).context("could not measure the sound")?;
    let v: serde_json::Value = serde_json::from_str(json)?;
    let num = |k: &str| v[k].as_str().and_then(|s| s.parse::<f64>().ok()).filter(|n| n.is_finite());
    match (num("input_i"), num("input_tp")) {
        (Some(lufs), Some(peak)) => Ok(Loudness { lufs, peak }),
        _ => bail!("this part is silent"),
    }
}

/* ---------------------------------------------------------------- text files */

fn has_ext(path: &Path, allowed: &[&str]) -> bool {
    path.extension().is_some_and(|e| allowed.contains(&e.to_string_lossy().to_lowercase().as_str()))
}

/// Reads a subtitle or LUT file the user picked.
pub fn read_text(path: &Path) -> Result<String> {
    if !has_ext(path, &["srt", "vtt", "cube"]) {
        bail!("this kind of file cannot be opened here");
    }
    if std::fs::metadata(path)?.len() > 40_000_000 {
        bail!("this file is too big");
    }
    // Older subtitle files are often not UTF-8; a few wrong letters are better than none at all.
    Ok(String::from_utf8_lossy(&std::fs::read(path)?).into_owned())
}

pub fn write_subtitles(path: &Path, contents: &str) -> Result<()> {
    if !has_ext(path, &["srt"]) {
        bail!("subtitles are saved as .srt");
    }
    std::fs::write(path, contents).context("writing the subtitles")
}

#[derive(Debug, Clone, Serialize)]
pub struct LutFile {
    pub id: String,
    pub name: String,
}

fn luts_dir() -> PathBuf {
    dirs::data_dir().unwrap_or_else(std::env::temp_dir).join("RexCut").join("luts")
}

/// LUTs are kept as `<id> <name>.cube`, copied so a project still works when the download folder is cleaned.
fn lut_files() -> Vec<(LutFile, PathBuf)> {
    let mut out: Vec<_> = std::fs::read_dir(luts_dir())
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let path = e.path();
            let (id, name) = path.file_stem()?.to_str()?.split_once(' ')?;
            has_ext(&path, &["cube"]).then(|| (LutFile { id: id.into(), name: name.into() }, path.clone()))
        })
        .collect();
    out.sort_by_key(|(l, _)| l.name.to_lowercase());
    out
}

pub fn list_luts() -> Vec<LutFile> {
    lut_files().into_iter().map(|(l, _)| l).collect()
}

fn lut_path(id: &str) -> Result<PathBuf> {
    lut_files().into_iter().find(|(l, _)| l.id == id).map(|(_, p)| p).context("this LUT is not in your library any more")
}

pub fn add_lut(path: &Path) -> Result<LutFile> {
    let text = read_text(path)?;
    let id = blake3::hash(text.as_bytes()).to_hex()[..12].to_string();
    if let Some((l, _)) = lut_files().into_iter().find(|(l, _)| l.id == id) {
        return Ok(l);
    }
    let name = path.file_stem().map(|s| s.to_string_lossy().chars().take(80).collect::<String>()).unwrap_or_else(|| "LUT".into());
    std::fs::create_dir_all(luts_dir())?;
    std::fs::write(luts_dir().join(format!("{id} {name}.cube")), text)?;
    Ok(LutFile { id, name })
}

pub fn read_lut(id: &str) -> Result<String> {
    read_text(&lut_path(id)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join("rexcut-test-tools").join(name);
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    async fn make(ff: &Ffmpeg, out: &Path, inputs: &[&str], rest: &[&str]) {
        let mut a: Vec<OsString> = Vec::new();
        for i in inputs {
            a.extend(["-f", "lavfi", "-i", i].map(OsString::from));
        }
        a.extend(rest.iter().map(OsString::from));
        a.push(out.into());
        ff.run(&a).await.unwrap();
    }

    async fn stdout(ff: &Ffmpeg, args: &[&str], file: &Path, rest: &[&str]) -> Vec<u8> {
        crate::ffmpeg::command(&ff.ffmpeg).args(["-v", "error"]).args(args).arg("-i").arg(file).args(rest).output().await.unwrap().stdout
    }

    #[tokio::test]
    async fn reversed_footage_runs_backwards_with_no_frame_missing() {
        let Ok(ff) = Ffmpeg::locate().await else { return };
        let ff = Arc::new(ff);
        let d = dir("reverse");
        let src = d.join("src.mp4");
        // Frame n has brightness n; the tone starts at 1.5 s.
        make(&ff, &src, &["color=black:s=64x64:r=30:d=4,format=gbrp,geq=r='2*N':g='2*N':b='2*N'", "sine=f=500:r=48000:d=4,volume='gte(t,1.5)':eval=frame"], &["-c:v", "libx264", "-qp", "2", "-c:a", "aac"]).await;
        let mut last = 0.0;
        let out = reverse_to(ff.clone(), d.join("out.mp4"), src, 0.5, 3.0, Arc::new(AtomicBool::new(false)), &mut |p| last = p).await.unwrap();
        assert_eq!(last, 1.0);
        let raw = stdout(&ff, &[], &out, &["-vf", "scale=1:1:flags=area,format=gray", ff.vfr_args()[0], "passthrough", "-f", "rawvideo", "-"]).await;
        assert_eq!(raw.len(), 90, "3 s at 30 fps");
        assert!(raw.windows(2).all(|w| w[0] >= w[1]), "never goes forwards: {raw:?}");
        assert!((raw[0] as i32 - raw[89] as i32 - 178).abs() < 30, "from the last frame to the first: {} {}", raw[0], raw[89]);
        // 0.5 to 3.5 s backwards: the tone now stops at 2 s.
        let pcm = stdout(&ff, &[], &out, &["-vn", "-ac", "1", "-ar", "8000", "-f", "s16le", "-"]).await;
        let loud = |a: usize, b: usize| pcm[a * 16..b * 16].chunks_exact(2).map(|c| i16::from_le_bytes([c[0], c[1]]).unsigned_abs()).max().unwrap();
        assert!(loud(200, 1800) > 1000 && loud(2200, 2800) < 200, "{} {}", loud(200, 1800), loud(2200, 2800));
    }

    #[tokio::test]
    async fn noise_goes_and_the_voice_stays() {
        let Ok(ff) = Ffmpeg::locate().await else { return };
        let d = dir("noise");
        let src = d.join("noisy.wav");
        // A tone for the first 3 seconds, hiss all through.
        make(&ff, &src, &["aevalsrc='0.3*sin(880*PI*t)*lt(t,3)+0.01*(random(0)*2-1)':s=48000:d=6"], &[]).await;
        let mean = async |file: &Path, from: &str| {
            let out = crate::ffmpeg::command(&ff.ffmpeg).args(["-hide_banner", "-ss", from, "-t", "1.5", "-i"]).arg(file).args(["-af", "volumedetect", "-f", "null", "-"]).output().await.unwrap();
            let log = String::from_utf8_lossy(&out.stderr).to_string();
            log.lines().find_map(|l| l.split("mean_volume:").nth(1)).unwrap().trim().trim_end_matches(" dB").parse::<f64>().unwrap()
        };
        let (tone, hiss) = (mean(&src, "1").await, mean(&src, "4").await);
        for (level, less) in [(Denoise::Light, 6.0), (Denoise::Strong, 14.0)] {
            let out = denoise(&ff, &src, level, true).await.unwrap();
            let (t, h) = (mean(&out, "1").await, mean(&out, "4").await);
            assert!((t - tone).abs() < 1.5, "{level:?}: tone {tone} became {t}");
            assert!(hiss - h > less, "{level:?}: hiss {hiss} became {h}");
        }
    }

    #[tokio::test]
    async fn loudness_of_a_part() {
        let Ok(ff) = Ffmpeg::locate().await else { return };
        let d = dir("loudness");
        let src = d.join("two.wav");
        make(&ff, &src, &["aevalsrc='(0.05+0.45*gte(t,4))*sin(2000*PI*t)':s=48000:d=8"], &[]).await;
        let (a, b) = (loudness(&ff, &src, 0.0, 3.5).await.unwrap(), loudness(&ff, &src, 4.2, 3.5).await.unwrap());
        assert!((b.lufs - a.lufs - 20.0).abs() < 0.7, "{a:?} {b:?}");
        assert!((b.peak - 20.0 * 0.5f64.log10()).abs() < 0.6, "{b:?}");
    }

    #[test]
    fn only_known_text_files_are_touched() {
        let d = dir("text");
        assert!(write_subtitles(&d.join("a.txt"), "x").is_err());
        assert!(read_text(&d.join("id_rsa")).is_err());
        write_subtitles(&d.join("a.srt"), "1\n").unwrap();
        assert_eq!(read_text(&d.join("a.srt")).unwrap(), "1\n");
    }
}
