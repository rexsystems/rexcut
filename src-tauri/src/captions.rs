//! Auto captions: speech-to-text that runs entirely on this computer.
//!
//! The timeline's audio is mixed exactly as the exporter mixes it, turned into
//! 16 kHz mono samples by FFmpeg and transcribed by whisper.cpp with one
//! timestamp per word. Words are then grouped into short caption lines.
//!
//! The speech model is not shipped with the app. It is downloaded once, after
//! the user agrees in the UI, from the whisper.cpp model repository on Hugging
//! Face, and checked against the SHA-256 that Hugging Face publishes for it.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::export::{AudioClip, Inputs, audio_graph, f};
use crate::ffmpeg::Ffmpeg;

const HF_REPO: &str = "ggerganov/whisper.cpp";

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Model {
    Tiny,
    Base,
    Small,
}

impl Model {
    pub const ALL: [Model; 3] = [Model::Tiny, Model::Base, Model::Small];

    fn file(self) -> &'static str {
        match self {
            Model::Tiny => "ggml-tiny.bin",
            Model::Base => "ggml-base.bin",
            Model::Small => "ggml-small.bin",
        }
    }

    /// Approximate download size, shown before the user agrees to download.
    fn approx_mb(self) -> u32 {
        match self {
            Model::Tiny => 75,
            Model::Base => 142,
            Model::Small => 466,
        }
    }
}

pub fn models_dir() -> PathBuf {
    dirs::data_dir().unwrap_or_else(std::env::temp_dir).join("RexCut").join("models")
}

fn model_path(m: Model) -> PathBuf {
    models_dir().join(m.file())
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelInfo {
    pub id: Model,
    pub size_mb: u32,
    pub downloaded: bool,
}

pub fn list_models() -> Vec<ModelInfo> {
    Model::ALL.iter().map(|&m| ModelInfo { id: m, size_mb: m.approx_mb(), downloaded: model_path(m).is_file() }).collect()
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptionProgress {
    /// "download" or "transcribe".
    pub phase: &'static str,
    pub progress: f64,
}

/// Downloads a model once, verifying its size and SHA-256 against Hugging Face's own listing.
pub async fn download_model(m: Model, cancel: Arc<AtomicBool>, mut on_progress: impl FnMut(f64)) -> Result<PathBuf> {
    let dest = model_path(m);
    if dest.is_file() {
        return Ok(dest);
    }
    std::fs::create_dir_all(models_dir())?;
    let client = reqwest::Client::builder().user_agent(concat!("RexCut/", env!("CARGO_PKG_VERSION"))).build()?;

    // The repository listing carries the LFS sha256 and size of every file.
    let tree: serde_json::Value = client
        .get(format!("https://huggingface.co/api/models/{HF_REPO}/tree/main"))
        .send()
        .await
        .context("could not reach Hugging Face to download the speech model")?
        .error_for_status()?
        .json()
        .await?;
    let entry = tree
        .as_array()
        .and_then(|a| a.iter().find(|e| e["path"] == m.file()))
        .with_context(|| format!("{} is not listed in the model repository", m.file()))?;
    let expected_sha = entry["lfs"]["oid"].as_str().context("the model listing has no checksum")?.to_lowercase();
    let expected_size = entry["lfs"]["size"].as_u64().or_else(|| entry["size"].as_u64()).unwrap_or(0);

    let mut res = client
        .get(format!("https://huggingface.co/{HF_REPO}/resolve/main/{}", m.file()))
        .send()
        .await
        .context("could not download the speech model")?
        .error_for_status()?;
    let total = res.content_length().unwrap_or(expected_size).max(1);
    let part = dest.with_extension("part");
    let mut file = tokio::fs::File::create(&part).await?;
    let mut hasher = Sha256::new();
    let mut got: u64 = 0;
    use tokio::io::AsyncWriteExt;
    while let Some(chunk) = res.chunk().await? {
        if cancel.load(Ordering::Relaxed) {
            drop(file);
            let _ = std::fs::remove_file(&part);
            bail!("cancelled");
        }
        hasher.update(&chunk);
        file.write_all(&chunk).await?;
        got += chunk.len() as u64;
        on_progress(got as f64 / total as f64);
    }
    file.flush().await?;
    drop(file);
    let sha: String = hasher.finalize().iter().map(|b| format!("{b:02x}")).collect();
    if sha != expected_sha || (expected_size > 0 && got != expected_size) {
        let _ = std::fs::remove_file(&part);
        bail!("the downloaded speech model is damaged (checksum mismatch); please try again");
    }
    std::fs::rename(&part, &dest)?;
    Ok(dest)
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscribeRequest {
    pub audio: Vec<AudioClip>,
    pub duration: f64,
    pub model: Model,
    /// ISO 639-1 code, or "auto".
    #[serde(default = "auto")]
    pub language: String,
    /// Translate the speech into English instead of transcribing it as spoken.
    #[serde(default)]
    pub translate: bool,
    /// Longest caption line, in words.
    #[serde(default = "four")]
    pub max_words: usize,
    /// Longest caption line, in seconds.
    #[serde(default = "two_and_half")]
    pub max_seconds: f64,
}

fn auto() -> String { "auto".into() }
fn four() -> usize { 4 }
fn two_and_half() -> f64 { 2.5 }

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Word {
    pub text: String,
    pub start: f64,
    pub end: f64,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Caption {
    pub start: f64,
    pub end: f64,
    pub text: String,
    pub words: Vec<Word>,
}

/// Mixes the timeline audio down to 16 kHz mono f32 samples, the format whisper.cpp wants.
async fn timeline_samples(ff: &Ffmpeg, audio: &[AudioClip], total: f64, work: &Path) -> Result<Vec<f32>> {
    let mut inputs = Inputs::default();
    let mut graph = String::new();
    audio_graph(&mut inputs, audio, total, &mut graph)?;
    let script = work.join("captions-graph.txt");
    std::fs::write(&script, &graph)?;
    let raw = work.join("captions.f32");
    let mut args: Vec<OsString> = inputs.args;
    args.push(ff.filter_script_flag().into());
    args.push(script.into());
    args.extend(["-map", "[aout]", "-ac", "1", "-ar", "16000", "-f", "f32le", "-c:a", "pcm_f32le", "-t"].map(OsString::from));
    args.push(f(total).into());
    args.push(raw.clone().into());
    ff.run(&args).await?;
    let bytes = std::fs::read(&raw)?;
    Ok(bytes.chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect())
}

/// Whisper marks sounds like music or laughter in brackets; those are not words to caption.
fn is_noise(word: &str) -> bool {
    let w = word.trim();
    w.is_empty() || (w.starts_with('[') && w.ends_with(']')) || (w.starts_with('(') && w.ends_with(')')) || w.starts_with("[_")
}

fn ends_sentence(word: &str) -> bool {
    word.trim_end().ends_with(['.', '!', '?', '…', '。', '！', '？'])
}

/// Groups timed words into caption lines: a new line after `max_words` words, after
/// `max_seconds`, at the end of a sentence, or across a pause of more than 0.6 s.
pub fn group_words(words: &[Word], max_words: usize, max_seconds: f64) -> Vec<Caption> {
    let max_words = max_words.max(1);
    let mut out: Vec<Caption> = Vec::new();
    let mut cur: Vec<Word> = Vec::new();
    let flush = |cur: &mut Vec<Word>, out: &mut Vec<Caption>| {
        if cur.is_empty() {
            return;
        }
        let start = cur[0].start;
        let end = cur.last().unwrap().end.max(start + 0.3);
        let text = cur.iter().map(|w| w.text.trim()).collect::<Vec<_>>().join(" ");
        out.push(Caption { start, end, text, words: std::mem::take(cur) });
    };
    for w in words.iter().filter(|w| !is_noise(&w.text)) {
        if let Some(last) = cur.last() {
            let long = w.end - cur[0].start > max_seconds;
            let pause = w.start - last.end > 0.6;
            if cur.len() >= max_words || long || pause || ends_sentence(&last.text) {
                flush(&mut cur, &mut out);
            }
        }
        cur.push(Word { text: w.text.trim().to_string(), start: w.start, end: w.end.max(w.start) });
    }
    flush(&mut cur, &mut out);
    // Close tiny gaps so captions do not flicker off between lines, and never overlap.
    for i in 0..out.len().saturating_sub(1) {
        let next = out[i + 1].start;
        if next - out[i].end < 0.3 || out[i].end > next {
            out[i].end = next.max(out[i].start + 0.05);
        }
    }
    out
}

pub async fn transcribe(ff: Arc<Ffmpeg>, req: TranscribeRequest, cancel: Arc<AtomicBool>, on_progress: impl Fn(f64) + Send + Sync + 'static) -> Result<Vec<Caption>> {
    if req.duration <= 0.0 || req.audio.is_empty() {
        bail!("there is no sound on the timeline to caption");
    }
    let model = model_path(req.model);
    if !model.is_file() {
        bail!("the speech model has not been downloaded yet");
    }
    let work = std::env::temp_dir().join(format!("rexcut-captions-{}", std::process::id()));
    std::fs::create_dir_all(&work)?;
    let samples = timeline_samples(&ff, &req.audio, req.duration, &work).await;
    let _ = std::fs::remove_dir_all(&work);
    let samples = samples?;
    if cancel.load(Ordering::Relaxed) {
        bail!("cancelled");
    }

    let words = tokio::task::spawn_blocking(move || run_whisper(&model, &samples, &req.language, req.translate, cancel, on_progress).map(|w| (w, req.max_words, req.max_seconds)))
        .await
        .context("speech recognition stopped unexpectedly")??;
    Ok(group_words(&words.0, words.1, words.2))
}

fn run_whisper(model: &Path, samples: &[f32], language: &str, translate: bool, cancel: Arc<AtomicBool>, on_progress: impl Fn(f64) + Send + Sync + 'static) -> Result<Vec<Word>> {
    use whisper_rs::{FullParams, SamplingStrategy, WhisperContext, WhisperContextParameters};

    let path = model.to_str().context("the model path is not valid UTF-8")?;
    let ctx = WhisperContext::new_with_params(path, WhisperContextParameters::default()).context("could not load the speech model")?;
    let mut state = ctx.create_state().context("could not start speech recognition")?;

    let mut params = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
    let threads = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4).clamp(1, 8) as i32;
    params.set_n_threads(threads);
    params.set_language(Some(if language.is_empty() { "auto" } else { language }));
    params.set_translate(translate);
    params.set_print_special(false);
    params.set_print_progress(false);
    params.set_print_realtime(false);
    params.set_print_timestamps(false);
    params.set_suppress_blank(true);
    // One segment per word gives a start and end time for every word.
    params.set_token_timestamps(true);
    params.set_max_len(1);
    params.set_split_on_word(true);
    params.set_progress_callback_safe(move |p: i32| on_progress(p as f64 / 100.0));
    let stop = cancel.clone();
    params.set_abort_callback_safe(move || stop.load(Ordering::Relaxed));

    state.full(params, samples).map_err(|e| anyhow::anyhow!("speech recognition failed: {e}"))?;
    if cancel.load(Ordering::Relaxed) {
        bail!("cancelled");
    }

    let mut words = Vec::new();
    let n = state.full_n_segments();
    for i in 0..n {
        let Some(seg) = state.get_segment(i) else { continue };
        let Ok(text) = seg.to_str_lossy() else { continue };
        // Timestamps are in units of 10 ms.
        let (t0, t1) = (seg.start_timestamp() as f64 / 100.0, seg.end_timestamp() as f64 / 100.0);
        let text = text.to_string();
        // A segment that does not start with a space continues the previous word (split punctuation).
        match words.last_mut() {
            Some(Word { text: prev, end, .. }) if !text.starts_with(' ') && !text.trim().is_empty() && !prev.is_empty() => {
                prev.push_str(text.trim());
                *end = t1;
            }
            _ => words.push(Word { text: text.trim().to_string(), start: t0, end: t1 }),
        }
    }
    Ok(words)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn w(text: &str, start: f64, end: f64) -> Word {
        Word { text: text.into(), start, end }
    }

    #[test]
    fn groups_by_word_count() {
        let words: Vec<Word> = (0..9).map(|i| w(&format!("w{i}"), i as f64 * 0.3, i as f64 * 0.3 + 0.25)).collect();
        let caps = group_words(&words, 4, 10.0);
        assert_eq!(caps.iter().map(|c| c.words.len()).collect::<Vec<_>>(), vec![4, 4, 1]);
        assert_eq!(caps[0].text, "w0 w1 w2 w3");
        assert_eq!(caps[0].start, 0.0);
        // The small gap to the next line is closed so the captions do not flicker.
        assert_eq!(caps[0].end, caps[1].start);
    }

    #[test]
    fn breaks_at_sentences_and_pauses() {
        let words = vec![w("Hello", 0.0, 0.4), w("there.", 0.4, 0.8), w("New", 0.9, 1.1), w("line", 1.1, 1.4), w("later", 3.0, 3.4)];
        let caps = group_words(&words, 10, 10.0);
        let texts: Vec<_> = caps.iter().map(|c| c.text.as_str()).collect();
        assert_eq!(texts, vec!["Hello there.", "New line", "later"]);
        // Across a long pause the caption ends with its last word instead of filling the silence.
        assert!((caps[1].end - 1.4).abs() < 1e-9);
    }

    #[test]
    fn breaks_long_lines_and_drops_noise() {
        let words = vec![w("[MUSIC]", 0.0, 2.0), w("one", 2.0, 3.0), w("two", 3.0, 4.0), w("three", 4.0, 5.0), w("(laughs)", 5.0, 5.5)];
        let caps = group_words(&words, 10, 2.5);
        let texts: Vec<_> = caps.iter().map(|c| c.text.as_str()).collect();
        assert_eq!(texts, vec!["one two", "three"]);
    }

    #[test]
    fn captions_never_overlap() {
        let words = vec![w("a", 0.0, 1.2), w("b", 1.0, 1.5), w("c.", 1.5, 2.0), w("d", 1.9, 2.4)];
        let caps = group_words(&words, 2, 10.0);
        for pair in caps.windows(2) {
            assert!(pair[0].end <= pair[1].start + 1e-9, "{caps:?}");
            assert!(pair[0].end > pair[0].start);
        }
    }

    /// End-to-end on a real model: set REXCUT_TEST_WHISPER_MODEL to a ggml model file to run it.
    #[tokio::test]
    async fn transcribes_speech_with_word_times() {
        let Ok(model) = std::env::var("REXCUT_TEST_WHISPER_MODEL") else { return };
        let Ok(samples_path) = std::env::var("REXCUT_TEST_SPEECH_F32") else { return };
        let bytes = std::fs::read(samples_path).unwrap();
        let samples: Vec<f32> = bytes.chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect();
        let words = run_whisper(Path::new(&model), &samples, "en", false, Arc::new(AtomicBool::new(false)), |_| {}).unwrap();
        assert!(!words.is_empty());
        for w in &words {
            assert!(w.end >= w.start);
        }
    }
}
