//! Rendering a timeline to a file with a single FFmpeg filter graph.
//!
//! The frontend sends a flattened description of the timeline: visual layers
//! from bottom to top and the audio clips. Text is rasterised by the frontend
//! with the same code the preview uses, so exported text matches the preview
//! exactly and no font files are needed here.

use std::collections::HashMap;
use std::ffi::OsString;
use std::fmt::Write as _;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use anyhow::{Context, Result, bail};
use base64::Engine;
use serde::{Deserialize, Serialize};

use crate::ffmpeg::{Ffmpeg, run_with_progress};

#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
pub enum LayerKind {
    #[default]
    Video,
    Image,
    /// Full-frame transparent PNG (rendered text) placed at 0,0 without transforms.
    Frame,
    /// A full-frame solid colour, used by fade-to-colour transitions (`dip`).
    Color,
}

/// A transition at a cut on the main track, centred on the cut.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Cut {
    pub kind: String,
    /// Time of the cut on the timeline.
    pub at: f64,
    pub duration: f64,
}

impl Cut {
    fn eased(&self) -> bool {
        self.kind.starts_with("wipe") || self.kind.starts_with("push")
    }

    /// FFmpeg expression for the transition's progress 0..1 at time `var` (global timeline seconds
    /// minus `offset`), eased exactly like `cutProgress` in the preview. Uses register 0.
    fn progress(&self, var: &str, offset: f64) -> String {
        let begin = self.at - self.duration / 2.0 - offset;
        let p = format!("st(0,clip(({var}-({}))/{},0,1))", f(begin), f(self.duration.max(1e-3)));
        if self.eased() { format!("({p};ld(0)*ld(0)*(3-2*ld(0)))") } else { format!("({p};ld(0))") }
    }
}

/// One keyframe: a value at `t` seconds from the start of the clip, and how it eases to the next one.
#[derive(Debug, Clone, Deserialize, Default)]
pub struct Key {
    pub t: f64,
    pub v: f64,
    #[serde(default)]
    pub ease: Option<String>,
}

/// Animated clip properties. An empty list means the plain value on the layer is used.
#[derive(Debug, Clone, Deserialize, Default)]
pub struct Keyframes {
    #[serde(default)]
    pub x: Vec<Key>,
    #[serde(default)]
    pub y: Vec<Key>,
    #[serde(default)]
    pub scale: Vec<Key>,
    #[serde(default)]
    pub rotation: Vec<Key>,
    #[serde(default)]
    pub opacity: Vec<Key>,
}

impl Keyframes {
    fn moves(&self) -> bool {
        !(self.x.is_empty() && self.y.is_empty() && self.scale.is_empty() && self.rotation.is_empty())
    }
}

fn ease_of(k: &Key) -> &str {
    k.ease.as_deref().unwrap_or("smooth")
}

/// Value of keyframes at clip time `t`; the same sum over segments as `valueAt` in the preview.
pub(crate) fn key_value(keys: &[Key], t: f64) -> f64 {
    let mut v = keys[0].v;
    for w in keys.windows(2) {
        let (a, b) = (&w[0], &w[1]);
        let span = b.t - a.t;
        let p = if span <= 1e-9 { if t >= b.t { 1.0 } else { 0.0 } } else { ((t - a.t) / span).clamp(0.0, 1.0) };
        let k = match ease_of(a) {
            "hold" => if p >= 1.0 { 1.0 } else { 0.0 },
            "linear" => p,
            _ => p * p * (3.0 - 2.0 * p),
        };
        v += (b.v - a.v) * k;
    }
    v
}

/// The same value as an FFmpeg expression of `var` (clip time in seconds). Uses register 1.
fn key_expr(keys: &[Key], var: &str) -> String {
    let mut e = format!("({}", f(keys[0].v));
    for w in keys.windows(2) {
        let (a, b) = (&w[0], &w[1]);
        let dv = b.v - a.v;
        if dv.abs() < 1e-12 {
            continue;
        }
        let span = b.t - a.t;
        let shape = if span <= 1e-9 || ease_of(a) == "hold" {
            format!("gte({var},{})", f(b.t))
        } else {
            let p = format!("clip(({var}-({}))/{},0,1)", f(a.t), f(span));
            if ease_of(a) == "linear" { p } else { format!("(st(1,{p});ld(1)*ld(1)*(3-2*ld(1)))") }
        };
        e.push_str(&format!("+({})*{shape}", f(dv)));
    }
    e.push(')');
    e
}

/// Expression for a property: its keyframes when it has any, otherwise its plain value.
fn prop_expr(keys: &[Key], plain: f64, var: &str) -> String {
    if keys.is_empty() { format!("({})", f(plain)) } else { key_expr(keys, var) }
}

/// Size of the padded working frame for a moving layer: the canvas grown by `s` and kept centred
/// on whole pixels.
fn padded(w: u32, h: u32, s: f64) -> (u32, u32) {
    let grow = |v: u32| v + 2 * ((v as f64 * (s - 1.0)) / 2.0).ceil().max(0.0) as u32;
    (grow(w), grow(h))
}

/// How much bigger than the canvas a moving layer is rendered so it stays sharp when it grows.
pub(crate) fn oversample(max_scale: f64) -> f64 {
    max_scale.clamp(1.0, 2.0)
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Layer {
    pub kind: LayerKind,
    #[serde(default)]
    pub path: Option<String>,
    /// Base64 PNG for `Frame` layers.
    #[serde(default)]
    pub png: Option<String>,
    pub start: f64,
    pub duration: f64,
    #[serde(default)]
    pub in_point: f64,
    #[serde(default = "one")]
    pub speed: f64,
    #[serde(default)]
    pub src_width: u32,
    #[serde(default)]
    pub src_height: u32,
    #[serde(default = "one")]
    pub opacity: f64,
    /// Offset of the layer centre from the canvas centre, as a fraction of canvas width/height.
    #[serde(default)]
    pub x: f64,
    #[serde(default)]
    pub y: f64,
    #[serde(default = "one")]
    pub scale: f64,
    /// Degrees, clockwise.
    #[serde(default)]
    pub rotation: f64,
    #[serde(default)]
    pub flip_h: bool,
    #[serde(default)]
    pub brightness: f64,
    #[serde(default = "one")]
    pub contrast: f64,
    #[serde(default = "one")]
    pub saturation: f64,
    #[serde(default)]
    pub fade_in: f64,
    #[serde(default)]
    pub fade_out: f64,
    /// Seconds the layer shows before the clip itself starts / after it ends (transition handles).
    /// The clip's own fades are placed inside them.
    #[serde(default)]
    pub lead: f64,
    #[serde(default)]
    pub tail: f64,
    /// Seconds of the first / last frame held because the file has no more footage for a handle.
    #[serde(default)]
    pub hold_start: f64,
    #[serde(default)]
    pub hold_end: f64,
    #[serde(default)]
    pub transition_in: Option<Cut>,
    #[serde(default)]
    pub transition_out: Option<Cut>,
    /// Colour of a `Color` layer.
    #[serde(default)]
    pub color: Option<String>,
    /// A `Color` layer that fades up to full strength at its middle and back down (fade to black/white).
    #[serde(default)]
    pub dip: bool,
    #[serde(default)]
    pub keyframes: Option<Keyframes>,
    /// For a moving `Frame` layer: the PNG is drawn untransformed at this scale on a padded canvas
    /// (see `padded`), and the exporter moves it like any other layer.
    #[serde(default)]
    pub frame_scale: f64,
    /// For a `Frame` layer whose picture changes (animated words): each picture and the layer time
    /// it shows from. The first one starts at 0.
    #[serde(default)]
    pub states: Vec<FrameState>,
}

#[derive(Debug, Clone, Deserialize, Default)]
pub struct FrameState {
    pub at: f64,
    pub png: String,
}

fn write_png(work: &Path, name: &str, b64: &str) -> Result<PathBuf> {
    let bytes = base64::engine::general_purpose::STANDARD.decode(b64.trim_start_matches("data:image/png;base64,"))?;
    let p = work.join(name);
    std::fs::write(&p, bytes)?;
    Ok(p)
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioClip {
    pub path: String,
    pub start: f64,
    pub duration: f64,
    #[serde(default)]
    pub in_point: f64,
    #[serde(default = "one")]
    pub speed: f64,
    #[serde(default = "one")]
    pub volume: f64,
    #[serde(default)]
    pub fade_in: f64,
    #[serde(default)]
    pub fade_out: f64,
}

#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Codec {
    H264,
    Hevc,
    Av1,
    Vp9,
    Prores,
}

#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Quality {
    High,
    Medium,
    Low,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportRequest {
    pub output: String,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub duration: f64,
    #[serde(default = "black")]
    pub background: String,
    pub codec: Codec,
    pub quality: Quality,
    #[serde(default)]
    pub hardware: bool,
    #[serde(default = "audio_kbps")]
    pub audio_bitrate: u32,
    pub layers: Vec<Layer>,
    pub audio: Vec<AudioClip>,
}

fn one() -> f64 { 1.0 }
fn black() -> String { "#000000".into() }
fn audio_kbps() -> u32 { 192 }

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportProgress {
    pub progress: f64,
    pub speed: f64,
    pub eta_seconds: Option<f64>,
}

/// Hardware encoders that were verified to actually work on this machine.
#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct HardwareSupport {
    pub encoders: Vec<String>,
}

const HW_CANDIDATES: &[(&str, Codec)] = &[
    ("h264_nvenc", Codec::H264),
    ("hevc_nvenc", Codec::Hevc),
    ("av1_nvenc", Codec::Av1),
    ("h264_videotoolbox", Codec::H264),
    ("hevc_videotoolbox", Codec::Hevc),
    ("h264_qsv", Codec::H264),
    ("hevc_qsv", Codec::Hevc),
    ("av1_qsv", Codec::Av1),
    ("h264_amf", Codec::H264),
    ("hevc_amf", Codec::Hevc),
    ("av1_amf", Codec::Av1),
    ("h264_vaapi", Codec::H264),
    ("hevc_vaapi", Codec::Hevc),
    ("av1_vaapi", Codec::Av1),
];

const VAAPI_DEVICE: &str = "/dev/dri/renderD128";

/// Listing an encoder does not mean the GPU/driver supports it, so each one is test-encoded.
pub async fn detect_hardware(ff: Arc<Ffmpeg>) -> HardwareSupport {
    let names: Vec<&'static str> = HW_CANDIDATES.iter().filter(|(n, _)| ff.has_encoder(n)).map(|(n, _)| *n).collect();
    let tests = names.into_iter().map(|name| {
        let ff = ff.clone();
        async move {
        let mut args: Vec<OsString> = Vec::new();
        let vaapi = name.ends_with("_vaapi");
        if vaapi {
            if !Path::new(VAAPI_DEVICE).exists() {
                return None;
            }
            args.extend(["-vaapi_device", VAAPI_DEVICE].map(OsString::from));
        }
        args.extend(["-f", "lavfi", "-i", "color=s=640x360:r=30:d=0.2"].map(OsString::from));
        if vaapi {
            args.extend(["-vf", "format=nv12,hwupload"].map(OsString::from));
        } else {
            args.extend(["-pix_fmt", "yuv420p"].map(OsString::from));
        }
        args.extend(["-c:v", name, "-f", "null", "-"].map(OsString::from));
        let ok = tokio::time::timeout(std::time::Duration::from_secs(8), ff.run(&args)).await;
        matches!(ok, Ok(Ok(()))).then(|| name.to_string())
        }
    });
    let encoders = futures_join_all(tests).await.into_iter().flatten().collect();
    HardwareSupport { encoders }
}

async fn futures_join_all<F>(futs: impl Iterator<Item = F>) -> Vec<F::Output>
where
    F: std::future::Future + Send + 'static,
    F::Output: Send + 'static,
{
    let mut set = tokio::task::JoinSet::new();
    let mut n = 0;
    for (i, f) in futs.enumerate() {
        set.spawn(async move { (i, f.await) });
        n += 1;
    }
    let mut out: Vec<Option<F::Output>> = (0..n).map(|_| None).collect();
    while let Some(Ok((i, v))) = set.join_next().await {
        out[i] = Some(v);
    }
    out.into_iter().flatten().collect()
}

struct Encoder {
    name: String,
    /// Args placed before the inputs (hardware device setup).
    global: Vec<String>,
    args: Vec<String>,
    /// Filter applied to the final video stream.
    tail_filter: String,
}

fn pick_encoder(ff: &Ffmpeg, req: &ExportRequest, hw: &HardwareSupport) -> Result<Encoder> {
    let q = |h: u32, m: u32, l: u32| match req.quality {
        Quality::High => h,
        Quality::Medium => m,
        Quality::Low => l,
    }
    .to_string();
    let s = |v: &[&str]| v.iter().map(|x| x.to_string()).collect::<Vec<_>>();

    if req.hardware && req.codec != Codec::Prores && req.codec != Codec::Vp9 {
        let prefix = match req.codec {
            Codec::H264 => "h264_",
            Codec::Hevc => "hevc_",
            Codec::Av1 => "av1_",
            _ => unreachable!(),
        };
        if let Some(name) = hw.encoders.iter().find(|e| e.starts_with(prefix)) {
            let backend = name.rsplit('_').next().unwrap_or_default();
            let cq = q(19, 24, 30);
            let mut enc = Encoder { name: name.clone(), global: vec![], args: vec![], tail_filter: "format=yuv420p".into() };
            match backend {
                "nvenc" => enc.args = s(&["-preset", "p5", "-tune", "hq", "-rc", "vbr", "-cq", &cq, "-b:v", "0"]),
                "qsv" => enc.args = s(&["-preset", "medium", "-global_quality", &cq]),
                "amf" => enc.args = s(&["-quality", "quality", "-rc", "cqp", "-qp_i", &cq, "-qp_p", &cq]),
                "videotoolbox" => enc.args = s(&["-q:v", &q(70, 58, 45), "-allow_sw", "1"]),
                "vaapi" => {
                    enc.global = s(&["-vaapi_device", VAAPI_DEVICE]);
                    enc.args = s(&["-rc_mode", "CQP", "-qp", &cq]);
                    enc.tail_filter = "format=nv12,hwupload".into();
                }
                _ => {}
            }
            if req.codec == Codec::Hevc {
                enc.args.extend(s(&["-tag:v", "hvc1"]));
            }
            return Ok(enc);
        }
    }

    let need = |name: &str| -> Result<String> {
        if ff.has_encoder(name) { Ok(name.to_string()) } else { bail!("this FFmpeg build has no {name} encoder") }
    };
    let enc = match req.codec {
        Codec::H264 => {
            let preset = match req.quality { Quality::High => "medium", Quality::Medium => "fast", Quality::Low => "veryfast" };
            Encoder {
                name: need("libx264")?,
                global: vec![],
                args: s(&["-preset", preset, "-crf", &q(18, 23, 28), "-profile:v", "high"]),
                tail_filter: "format=yuv420p".into(),
            }
        }
        Codec::Hevc => Encoder {
            name: need("libx265")?,
            global: vec![],
            args: s(&["-preset", "fast", "-crf", &q(20, 26, 31), "-tag:v", "hvc1"]),
            tail_filter: "format=yuv420p".into(),
        },
        Codec::Av1 => Encoder {
            name: need("libsvtav1")?,
            global: vec![],
            args: s(&["-preset", &q(6, 8, 10), "-crf", &q(28, 35, 42)]),
            tail_filter: "format=yuv420p".into(),
        },
        Codec::Vp9 => Encoder {
            name: need("libvpx-vp9")?,
            global: vec![],
            args: s(&["-crf", &q(24, 32, 40), "-b:v", "0", "-row-mt", "1", "-deadline", "good", "-cpu-used", "3"]),
            tail_filter: "format=yuv420p".into(),
        },
        Codec::Prores => Encoder {
            name: need("prores_ks")?,
            global: vec![],
            args: s(&["-profile:v", &q(3, 2, 0), "-vendor", "apl0"]),
            tail_filter: "format=yuv422p10le".into(),
        },
    };
    Ok(enc)
}

/// Collects inputs, reusing one input when the same file segment feeds both a video layer and an audio clip.
#[derive(Default)]
pub(crate) struct Inputs {
    pub(crate) args: Vec<OsString>,
    index: HashMap<String, usize>,
    count: usize,
}

impl Inputs {
    pub(crate) fn add(&mut self, key: String, args: Vec<OsString>) -> usize {
        if let Some(&i) = self.index.get(&key) {
            return i;
        }
        self.args.extend(args);
        let i = self.count;
        self.count += 1;
        self.index.insert(key, i);
        i
    }
}

pub(crate) fn f(v: f64) -> String {
    format!("{:.6}", v).trim_end_matches('0').trim_end_matches('.').to_string()
}

fn atempo_chain(mut speed: f64) -> String {
    let mut parts = Vec::new();
    while speed > 2.0 {
        parts.push("atempo=2".to_string());
        speed /= 2.0;
    }
    while speed < 0.5 {
        parts.push("atempo=0.5".to_string());
        speed /= 0.5;
    }
    if (speed - 1.0).abs() > 1e-6 {
        parts.push(format!("atempo={}", f(speed)));
    }
    parts.join(",")
}

fn color_hex(c: &str) -> String {
    let hex: String = c.trim_start_matches('#').chars().filter(|c| c.is_ascii_hexdigit()).take(6).collect();
    if hex.len() == 6 { format!("0x{hex}") } else { "0x000000".into() }
}

fn contain(sw: u32, sh: u32, w: u32, h: u32) -> (f64, f64) {
    if sw == 0 || sh == 0 {
        return (w as f64, h as f64);
    }
    let k = (w as f64 / sw as f64).min(h as f64 / sh as f64);
    (sw as f64 * k, sh as f64 * k)
}

fn even(v: f64) -> u32 {
    ((v.round() as u32).max(2) + 1) & !1
}

/// Mixes the audio clips into `[aout]`: 48 kHz stereo, exactly `total` seconds long.
/// Shared by the exporter and by captions, which transcribe the same mix.
pub(crate) fn audio_graph(inputs: &mut Inputs, audio: &[AudioClip], total: f64, graph: &mut String) -> Result<()> {
    writeln!(graph, "anullsrc=r=48000:cl=stereo,atrim=0:{}[asil];", f(total))?;
    let mut mix = vec!["[asil]".to_string()];
    for (n, a) in audio.iter().enumerate() {
        if a.duration <= 0.0 || a.start >= total || a.volume <= 0.0 {
            continue;
        }
        let dur = a.duration.min(total - a.start);
        let speed = a.speed.clamp(0.05, 100.0);
        let src_dur = dur * speed;
        let idx = inputs.add(
            format!("{}|{}|{}", a.path, f(a.in_point), f(src_dur)),
            vec!["-ss".into(), f(a.in_point).into(), "-t".into(), f(src_dur + 0.05).into(), "-i".into(), a.path.clone().into()],
        );
        let mut chain = format!("[{idx}:a]aformat=sample_rates=48000:channel_layouts=stereo,asetpts=PTS-STARTPTS,");
        let tempo = atempo_chain(speed);
        if !tempo.is_empty() {
            write!(chain, "{tempo},")?;
        }
        write!(chain, "atrim=0:{},volume={},", f(dur), f(a.volume.clamp(0.0, 10.0)))?;
        if a.fade_in > 0.0 {
            write!(chain, "afade=t=in:st=0:d={},", f(a.fade_in.min(dur)))?;
        }
        if a.fade_out > 0.0 {
            let d = a.fade_out.min(dur);
            write!(chain, "afade=t=out:st={}:d={},", f(dur - d), f(d))?;
        }
        let ms = (a.start * 1000.0).round() as i64;
        writeln!(chain, "adelay={ms}:all=1[a{n}];")?;
        graph.push_str(&chain);
        mix.push(format!("[a{n}]"));
    }
    writeln!(graph, "{}amix=inputs={}:normalize=0:dropout_transition=0,atrim=0:{}[aout]", mix.join(""), mix.len(), f(total))?;

    Ok(())
}

/// Builds the ffmpeg argument list and filter graph. Split out from `run` so it can be unit-tested.
fn build(req: &ExportRequest, ff: &Ffmpeg, enc: &Encoder, work: &Path) -> Result<(Vec<OsString>, String)> {
    if req.width < 16 || req.height < 16 || req.duration <= 0.0 {
        bail!("nothing to export");
    }
    let (w, h, fps, total) = (req.width, req.height, req.fps.clamp(1.0, 240.0), req.duration);
    let mut inputs = Inputs::default();
    let mut graph = String::new();

    writeln!(graph, "color=c={}:s={w}x{h}:r={}:d={},format=yuv420p[base0];", color_hex(&req.background), f(fps), f(total))?;

    let mut last = "base0".to_string();
    for (n, l) in req.layers.iter().enumerate() {
        if l.duration <= 0.0 || l.start >= total {
            continue;
        }
        let dur = l.duration.min(total - l.start);
        let speed = l.speed.clamp(0.05, 100.0);
        let (hold_start, hold_end) = (l.hold_start.max(0.0), l.hold_end.max(0.0));
        let idx = match l.kind {
            LayerKind::Color => inputs.add(
                format!("color{n}"),
                vec!["-f".into(), "lavfi".into(), "-i".into(), format!("color=c={}:s={w}x{h}:r={}:d={}", color_hex(l.color.as_deref().unwrap_or("#000000")), f(fps), f(dur)).into()],
            ),
            LayerKind::Video => {
                let path = l.path.as_deref().context("video layer without a path")?;
                let src_dur = ((dur - hold_start - hold_end) * speed).max(0.05);
                inputs.add(
                    format!("{path}|{}|{}", f(l.in_point), f(src_dur)),
                    vec!["-ss".into(), f(l.in_point).into(), "-t".into(), f(src_dur + 0.05).into(), "-i".into(), path.into()],
                )
            }
            LayerKind::Frame if l.states.len() > 1 => {
                // A run of pictures, each shown until the next one starts.
                let mut list = String::from("ffconcat version 1.0\n");
                let mut last = PathBuf::new();
                for (i, st) in l.states.iter().enumerate() {
                    let p = write_png(work, &format!("layer_{n}_{i}.png"), &st.png)?;
                    let until = l.states.get(i + 1).map_or(dur + 1.0, |next| next.at);
                    writeln!(list, "file '{}'\nduration {}", p.to_string_lossy().replace('\'', "'\\''"), f((until - st.at.max(0.0)).max(0.001)))?;
                    last = p;
                }
                writeln!(list, "file '{}'", last.to_string_lossy().replace('\'', "'\\''"))?;
                let list_path = work.join(format!("layer_{n}.ffconcat"));
                std::fs::write(&list_path, list)?;
                inputs.add(format!("states{n}"), vec!["-f".into(), "concat".into(), "-safe".into(), "0".into(), "-i".into(), list_path.into()])
            }
            LayerKind::Image | LayerKind::Frame => {
                let path: PathBuf = match (&l.png, &l.path) {
                    (Some(b64), _) => write_png(work, &format!("layer_{n}.png"), b64)?,
                    (None, Some(p)) => PathBuf::from(p),
                    _ => bail!("image layer without data"),
                };
                inputs.add(
                    format!("img{n}"),
                    vec!["-loop".into(), "1".into(), "-framerate".into(), f(fps).into(), "-t".into(), f(dur).into(), "-i".into(), path.into()],
                )
            }
        };

        let mut chain = format!("[{idx}:v]");
        match l.kind {
            LayerKind::Video => {
                write!(chain, "setpts=(PTS-STARTPTS)/{},fps={},", f(speed), f(fps))?;
                if hold_start > 1e-3 || hold_end > 1e-3 {
                    write!(chain, "tpad=start_mode=clone:start_duration={}:stop_mode=clone:stop_duration={},", f(hold_start), f(hold_end))?;
                }
            }
            LayerKind::Frame if l.states.len() > 1 => write!(chain, "fps={},setpts=PTS-STARTPTS,", f(fps))?,
            _ => chain.push_str("setpts=PTS-STARTPTS,"),
        }
        // Keyframed position, size or angle: the layer is drawn on a padded canvas-shaped frame
        // and placed by one `perspective` per frame, which follows the same curves as the preview.
        let no_keys = Keyframes::default();
        let kf = l.keyframes.as_ref().unwrap_or(&no_keys);
        let moves = kf.moves() && l.kind != LayerKind::Color;
        let media = !matches!(l.kind, LayerKind::Frame | LayerKind::Color);
        let over = if moves {
            if media {
                oversample(kf.scale.iter().map(|k| k.v).fold(if kf.scale.is_empty() { l.scale } else { 0.0 }, f64::max))
            } else {
                oversample(if l.frame_scale > 0.0 { l.frame_scale } else { 1.0 })
            }
        } else {
            1.0
        };
        if media {
            let (cw, ch) = contain(l.src_width, l.src_height, w, h);
            let sc = if moves { over } else { l.scale.clamp(0.01, 20.0) };
            write!(chain, "scale={}:{}:flags=bicubic,", even(cw * sc), even(ch * sc))?;
            if l.brightness.abs() > 1e-3 || (l.contrast - 1.0).abs() > 1e-3 || (l.saturation - 1.0).abs() > 1e-3 {
                write!(chain, "eq=brightness={}:contrast={}:saturation={},", f(l.brightness.clamp(-1.0, 1.0)), f(l.contrast.clamp(0.0, 3.0)), f(l.saturation.clamp(0.0, 3.0)))?;
            }
        }
        chain.push_str("format=rgba,");
        if l.flip_h {
            chain.push_str("hflip,");
        }
        // The clip's own fades sit inside any transition handles, as in the preview.
        let (lead, tail) = (l.lead.clamp(0.0, dur), l.tail.clamp(0.0, dur));
        let own = (dur - lead - tail).max(0.0);
        if moves {
            // A clear 2 px border all round: `perspective` repeats the edge pixels outside the frame.
            let (pw, ph) = padded(w, h, over);
            let (pw, ph) = (pw + 4, ph + 4);
            if media {
                write!(chain, "pad={pw}:{ph}:(ow-iw)/2:(oh-ih)/2:color=black@0,")?;
            } else {
                write!(chain, "scale={}:{},pad={pw}:{ph}:2:2:color=black@0,", pw - 4, ph - 4)?;
            }
            // Clip time of this frame: frames arrive at a steady rate and `in` counts from 1. Over
            // transition handles the values hold, as in the preview.
            let t = format!("clip((in-1)/{}-{},0,{})", f(fps), f(lead), f(own));
            let x = prop_expr(&kf.x, l.x, &t);
            let y = prop_expr(&kf.y, l.y, &t);
            let k = format!("{}/{}", prop_expr(&kf.scale, l.scale, &t), f(over));
            let a = format!("{}*PI/180", prop_expr(&kf.rotation, l.rotation, &t));
            let (hw, hh) = (pw as f64 / 2.0, ph as f64 / 2.0);
            let corner = |ux: f64, uy: f64| {
                (
                    format!("{}+{x}*{w}+{k}*({}*cos({a})-({})*sin({a}))", f(hw), f(ux), f(uy)),
                    format!("{}+{y}*{h}+{k}*({}*sin({a})+({})*cos({a}))", f(hh), f(ux), f(uy)),
                )
            };
            let c = [corner(-hw, -hh), corner(hw, -hh), corner(-hw, hh), corner(hw, hh)];
            write!(
                chain,
                "perspective=x0='{}':y0='{}':x1='{}':y1='{}':x2='{}':y2='{}':x3='{}':y3='{}':sense=destination:eval=frame:interpolation=cubic,format=rgba,crop={w}:{h}:{}:{},",
                c[0].0, c[0].1, c[1].0, c[1].1, c[2].0, c[2].1, c[3].0, c[3].1, (pw - w) / 2, (ph - h) / 2
            )?;
        } else if media && l.rotation.rem_euclid(360.0).abs() > 1e-3 {
            let rad = l.rotation.to_radians();
            write!(chain, "rotate=a={}:ow=rotw({}):oh=roth({}):c=none,", f(rad), f(rad), f(rad))?;
        }
        if !kf.opacity.is_empty() {
            // Opacity changes frame by frame through commands; only changes are sent.
            let frames = (dur * fps).ceil() as usize;
            let mut cmds = String::new();
            let mut last_v = f64::NAN;
            for i in 0..=frames {
                let lt = i as f64 / fps;
                let v = key_value(&kf.opacity, (lt - lead).clamp(0.0, own)).clamp(0.0, 1.0);
                if (v - last_v).abs() > 1.0 / 512.0 || i == 0 {
                    write!(cmds, "{} colorchannelmixer@op{n} aa {};", f(lt), f(v))?;
                    last_v = v;
                }
            }
            write!(chain, "sendcmd=c='{cmds}',colorchannelmixer@op{n}=aa={},", f(key_value(&kf.opacity, 0.0).clamp(0.0, 1.0)))?;
        } else if l.opacity < 0.999 {
            write!(chain, "colorchannelmixer=aa={},", f(l.opacity.clamp(0.0, 1.0)))?;
        }
        if l.fade_in > 0.0 {
            write!(chain, "fade=t=in:st={}:d={}:alpha=1,", f(lead), f(l.fade_in.min(own.max(1e-3))))?;
        }
        if l.fade_out > 0.0 {
            let d = l.fade_out.min(own.max(1e-3));
            write!(chain, "fade=t=out:st={}:d={}:alpha=1,", f(lead + own - d), f(d))?;
        }
        if l.kind == LayerKind::Color && l.dip {
            let half = dur / 2.0;
            write!(chain, "fade=t=in:st=0:d={}:alpha=1,fade=t=out:st={}:d={}:alpha=1,", f(half), f(half), f(half))?;
        }
        // The canvas-space left edge of this layer, used by wipes (the layer is centred, then offset).
        let full = !media || moves;
        let left = if full { "0".to_string() } else { format!("({w}-W)/2+{}", f(l.x * w as f64)) };
        let top = if full { "0".to_string() } else { format!("({h}-H)/2+{}", f(l.y * h as f64)) };
        if let Some(c) = &l.transition_in {
            let local = c.at - c.duration / 2.0 - l.start;
            let end = f(local + c.duration);
            let p = c.progress("T", l.start);
            match c.kind.as_str() {
                "dissolve" => write!(chain, "fade=t=in:st={}:d={}:alpha=1,", f(local.max(0.0)), f(c.duration))?,
                k if k.starts_with("wipe") => {
                    let keep = match k {
                        "wipeLeft" => format!("gte(X+{left},{w}*(1-{p}))"),
                        "wipeRight" => format!("lt(X+{left},{w}*{p})"),
                        "wipeUp" => format!("gte(Y+{top},{h}*(1-{p}))"),
                        _ => format!("lt(Y+{top},{h}*{p})"),
                    };
                    write!(chain, "geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='alpha(X,Y)*{keep}':enable='lte(t,{end})',")?;
                }
                _ => {}
            }
        }
        write!(chain, "trim=duration={},setpts=PTS+{}/TB[v{n}];", f(dur), f(l.start))?;
        graph.push_str(&chain);

        let (mut x, y) = if full {
            ("0".to_string(), "0".to_string())
        } else {
            (format!("(W-w)/2+{}", f(l.x * w as f64)), format!("(H-h)/2+{}", f(l.y * h as f64)))
        };
        // Pushes slide the incoming clip in from one side and the outgoing one out of the other.
        let mut shifts = Vec::new();
        for (c, incoming) in [(&l.transition_in, true), (&l.transition_out, false)] {
            let Some(c) = c else { continue };
            let sign = match c.kind.as_str() {
                "pushLeft" => 1.0,
                "pushRight" => -1.0,
                _ => continue,
            };
            let p = c.progress("t", 0.0);
            shifts.push(if incoming { format!("{}*(1-{p})", f(sign * w as f64)) } else { format!("({})*{p}", f(-sign * w as f64)) });
        }
        if !shifts.is_empty() {
            x = format!("'{x}+{}'", shifts.join("+"));
        }
        let next = format!("b{n}");
        writeln!(
            graph,
            "[{last}][v{n}]overlay=x={x}:y={y}:eof_action=pass:enable='between(t,{},{})'[{next}];",
            f(l.start),
            f(l.start + dur)
        )?;
        last = next;
    }
    writeln!(graph, "[{last}]{}[vout];", enc.tail_filter)?;

    audio_graph(&mut inputs, &req.audio, total, &mut graph)?;

    let out_ext = Path::new(&req.output).extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    let audio_codec: &[&str] = match (out_ext.as_str(), req.codec) {
        (_, Codec::Prores) => &["-c:a", "pcm_s16le"],
        ("webm", _) => &["-c:a", "libopus"],
        _ => &["-c:a", "aac"],
    };

    let script = work.join("graph.txt");
    std::fs::write(&script, &graph)?;

    let mut args: Vec<OsString> = enc.global.iter().map(OsString::from).collect();
    args.extend(inputs.args);
    args.push(ff.filter_script_flag().into());
    args.push(script.into());
    args.extend(["-map", "[vout]", "-map", "[aout]", "-c:v"].map(OsString::from));
    args.push(enc.name.clone().into());
    args.extend(enc.args.iter().map(OsString::from));
    args.extend(["-r".into(), f(fps).into()]);
    args.extend(audio_codec.iter().map(OsString::from));
    if audio_codec[1] != "pcm_s16le" {
        args.extend(["-b:a".into(), format!("{}k", req.audio_bitrate.clamp(64, 512)).into()]);
    }
    args.extend(["-t".into(), f(total).into()]);
    if matches!(out_ext.as_str(), "mp4" | "mov" | "m4v") {
        args.extend(["-movflags", "+faststart"].map(OsString::from));
    }
    args.push(req.output.clone().into());
    Ok((args, graph))
}

pub async fn run(
    ff: Arc<Ffmpeg>,
    hw: HardwareSupport,
    req: ExportRequest,
    cancel: Arc<AtomicBool>,
    mut on_progress: impl FnMut(ExportProgress),
) -> Result<()> {
    let work = std::env::temp_dir().join(format!("rexcut-export-{}-{}", std::process::id(), std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0)));
    std::fs::create_dir_all(&work)?;
    let enc = pick_encoder(&ff, &req, &hw)?;
    let (args, _graph) = build(&req, &ff, &enc, &work)?;

    let total = req.duration;
    let started = std::time::Instant::now();
    let res = run_with_progress(&ff, &args, Some(cancel.clone()), |t, speed| {
        let progress = (t / total).clamp(0.0, 1.0);
        let elapsed = started.elapsed().as_secs_f64();
        let eta = (progress > 0.02).then(|| elapsed / progress - elapsed);
        on_progress(ExportProgress { progress, speed, eta_seconds: eta });
    })
    .await;
    let _ = std::fs::remove_dir_all(&work);
    if res.is_err() && cancel.load(Ordering::Relaxed) {
        let _ = std::fs::remove_file(&req.output);
        bail!("cancelled");
    }
    if res.is_err() {
        let _ = std::fs::remove_file(&req.output);
    }
    res
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn atempo_splits_extreme_speeds() {
        assert_eq!(atempo_chain(1.0), "");
        assert_eq!(atempo_chain(4.0), "atempo=2,atempo=2");
        assert_eq!(atempo_chain(0.25), "atempo=0.5,atempo=0.5");
        assert_eq!(atempo_chain(1.5), "atempo=1.5");
    }

    #[test]
    fn number_formatting_is_compact() {
        assert_eq!(f(2.0), "2");
        assert_eq!(f(0.5), "0.5");
        assert_eq!(f(1.0 / 3.0), "0.333333");
    }

    #[test]
    fn even_rounds_up_to_even() {
        assert_eq!(even(1919.6), 1920);
        assert_eq!(even(1081.0), 1082);
        assert_eq!(even(0.2), 2);
    }
}

#[cfg(test)]
mod render_tests {
    use super::*;

    /// End-to-end render through a real FFmpeg; skipped when FFmpeg is not installed.
    #[tokio::test]
    async fn renders_layers_text_and_audio() {
        let Ok(ff) = Ffmpeg::locate().await else { return };
        let dir = std::env::temp_dir().join("rexcut-test-render");
        std::fs::create_dir_all(&dir).unwrap();
        let src = dir.join("src.mp4");
        ff.run(&[
            "-f", "lavfi", "-i", "testsrc2=s=640x360:r=30:d=4",
            "-f", "lavfi", "-i", "sine=f=440:d=4",
            "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
        ].map(OsString::from).into_iter().chain([src.clone().into()]).collect::<Vec<_>>()).await.unwrap();
        let png = dir.join("text.png");
        ff.run(&["-f", "lavfi", "-i", "color=c=white@0.5:s=320x180,format=rgba", "-frames:v", "1"].map(OsString::from).into_iter().chain([png.clone().into()]).collect::<Vec<_>>()).await.unwrap();
        let png_b64 = base64::engine::general_purpose::STANDARD.encode(std::fs::read(&png).unwrap());

        let p = src.to_string_lossy().to_string();
        let video = |start: f64, in_point: f64, speed: f64, rot: f64, scale: f64| Layer {
            kind: LayerKind::Video, path: Some(p.clone()), png: None, start, duration: 2.0, in_point, speed,
            src_width: 640, src_height: 360, opacity: 0.8, x: 0.1, y: -0.1, scale, rotation: rot, flip_h: rot > 0.0,
            brightness: 0.1, contrast: 1.2, saturation: 1.3, fade_in: 0.3, fade_out: 0.3, ..Layer::default()
        };
        let out = dir.join("out.mp4");
        let req = ExportRequest {
            output: out.to_string_lossy().to_string(),
            width: 720, height: 1280, fps: 30.0, duration: 4.0, background: "#202020".into(),
            codec: Codec::H264, quality: Quality::Low, hardware: false, audio_bitrate: 128,
            layers: vec![
                video(0.0, 0.0, 1.0, 0.0, 1.0),
                video(2.0, 1.0, 2.0, 15.0, 0.5),
                Layer { kind: LayerKind::Frame, path: None, png: Some(png_b64), start: 0.5, duration: 3.0, in_point: 0.0, speed: 1.0,
                    src_width: 0, src_height: 0, opacity: 1.0, x: 0.0, y: 0.0, scale: 1.0, rotation: 0.0, flip_h: false,
                    brightness: 0.0, contrast: 1.0, saturation: 1.0, fade_in: 0.5, fade_out: 0.0, ..Layer::default() },
            ],
            audio: vec![
                AudioClip { path: p.clone(), start: 0.0, duration: 2.0, in_point: 0.0, speed: 1.0, volume: 1.0, fade_in: 0.0, fade_out: 0.5 },
                AudioClip { path: p.clone(), start: 2.0, duration: 2.0, in_point: 1.0, speed: 2.0, volume: 0.5, fade_in: 0.2, fade_out: 0.0 },
            ],
        };
        let enc = pick_encoder(&ff, &req, &HardwareSupport::default()).unwrap();
        let (args, graph) = build(&req, &ff, &enc, &dir).unwrap();
        if let Err(e) = run_with_progress(&ff, &args, None, |_, _| {}).await {
            panic!("render failed: {e}\n{graph}");
        }
        let probe = ff.probe(&out).await.unwrap();
        let d: f64 = probe["format"]["duration"].as_str().unwrap().parse().unwrap();
        assert!((d - 4.0).abs() < 0.15, "duration {d}");
        let v = probe["streams"].as_array().unwrap().iter().find(|s| s["codec_type"] == "video").unwrap();
        assert_eq!(v["width"], 720);
        assert_eq!(v["height"], 1280);
        assert!(probe["streams"].as_array().unwrap().iter().any(|s| s["codec_type"] == "audio"));
    }
}

#[cfg(test)]
mod transition_tests {
    use super::*;

    /// Reads one RGB pixel of an exported frame.
    async fn pixel(ff: &Ffmpeg, file: &Path, t: f64, x: u32, y: u32) -> [u8; 3] {
        let out = crate::ffmpeg::command(&ff.ffmpeg)
            .args(["-v", "error", "-ss", &f(t), "-i"])
            .arg(file)
            .args(["-frames:v", "1", "-vf", &format!("crop=1:1:{x}:{y},format=rgb24"), "-f", "rawvideo", "-"])
            .output()
            .await
            .unwrap();
        assert!(out.stdout.len() >= 3, "no pixel at {t}");
        [out.stdout[0], out.stdout[1], out.stdout[2]]
    }

    fn near(p: [u8; 3], want: [u8; 3]) -> bool {
        p.iter().zip(want).all(|(a, b)| (*a as i32 - b as i32).abs() < 40)
    }

    /// Two solid clips (red then blue, cut at 2 s) through each transition kind; skipped without FFmpeg.
    #[tokio::test]
    async fn renders_transitions_like_the_preview() {
        let Ok(ff) = Ffmpeg::locate().await else { return };
        let dir = std::env::temp_dir().join("rexcut-test-transitions");
        std::fs::create_dir_all(&dir).unwrap();
        let mk = |name: &str, color: &str| {
            let p = dir.join(name);
            (p.clone(), ["-f", "lavfi", "-i", &format!("color=c={color}:s=320x180:r=30:d=2.2")].map(String::from).into_iter().map(OsString::from).chain(["-c:v", "libx264", "-pix_fmt", "yuv420p"].map(OsString::from)).chain([p.into()]).collect::<Vec<_>>())
        };
        let (red, args) = mk("red.mp4", "red");
        ff.run(&args).await.unwrap();
        let (blue, args) = mk("blue.mp4", "blue");
        ff.run(&args).await.unwrap();

        // Mirrors what the frontend sends for a 1 s transition at the cut at 2 s.
        let cut = |kind: &str| Cut { kind: kind.into(), at: 2.0, duration: 1.0 };
        let clip = |path: &Path, start: f64, lead: f64, tail: f64, hold_start: f64, hold_end: f64, tin: Option<Cut>, tout: Option<Cut>| Layer {
            kind: LayerKind::Video, path: Some(path.to_string_lossy().into()), start: start - lead, duration: 2.0 + lead + tail,
            lead, tail, hold_start, hold_end, in_point: 0.0, speed: 1.0, src_width: 320, src_height: 180, opacity: 1.0, scale: 1.0,
            contrast: 1.0, saturation: 1.0, transition_in: tin, transition_out: tout, ..Layer::default()
        };
        for kind in ["wipeLeft", "pushLeft", "dissolve", "dipBlack"] {
            let overlapping = kind != "dipBlack";
            let h = if overlapping { 0.5 } else { 0.0 };
            let mut layers = vec![
                clip(&red, 0.0, 0.0, h, 0.0, if overlapping { 0.3 } else { 0.0 }, None, overlapping.then(|| cut(kind))),
                clip(&blue, 2.0, h, 0.0, h, 0.0, overlapping.then(|| cut(kind)), None),
            ];
            if !overlapping {
                layers.push(Layer { kind: LayerKind::Color, color: Some("#000000".into()), dip: true, start: 1.5, duration: 1.0, speed: 1.0, opacity: 1.0, scale: 1.0, ..Layer::default() });
            }
            let out = dir.join(format!("{kind}.mp4"));
            let req = ExportRequest {
                output: out.to_string_lossy().into(), width: 320, height: 180, fps: 30.0, duration: 4.0, background: "#00ff00".into(),
                codec: Codec::H264, quality: Quality::High, hardware: false, audio_bitrate: 128, layers, audio: vec![],
            };
            let enc = pick_encoder(&ff, &req, &HardwareSupport::default()).unwrap();
            let (args, graph) = build(&req, &ff, &enc, &dir).unwrap();
            if let Err(e) = run_with_progress(&ff, &args, None, |_, _| {}).await {
                panic!("{kind} failed: {e}\n{graph}");
            }
            let (red_px, blue_px) = ([255, 0, 0], [0, 0, 255]);
            // Before and after the transition window each clip shows alone.
            assert!(near(pixel(&ff, &out, 1.2, 160, 90).await, red_px), "{kind} before");
            assert!(near(pixel(&ff, &out, 2.8, 160, 90).await, blue_px), "{kind} after");
            // Halfway through (2.0 s), each kind looks the way the preview draws it.
            let (l, r) = (pixel(&ff, &out, 2.0, 40, 90).await, pixel(&ff, &out, 2.0, 280, 90).await);
            match kind {
                "wipeLeft" | "pushLeft" => assert!(near(l, red_px) && near(r, blue_px), "{kind}: {l:?} {r:?}"),
                "dissolve" => assert!(near(l, [128, 0, 128]), "{kind}: {l:?}"),
                _ => assert!(near(l, [0, 0, 0]), "{kind}: {l:?}"),
            }
        }
    }
}

#[cfg(test)]
mod keyframe_tests {
    use super::*;

    fn key(t: f64, v: f64, ease: &str) -> Key {
        Key { t, v, ease: Some(ease.into()) }
    }

    #[test]
    fn values_follow_each_ease() {
        let k = [key(1.0, 0.0, "linear"), key(3.0, 10.0, "smooth"), key(5.0, 0.0, "hold"), key(6.0, 4.0, "linear")];
        assert_eq!(key_value(&k, 0.0), 0.0, "held before the first keyframe");
        assert!((key_value(&k, 2.0) - 5.0).abs() < 1e-9, "linear halfway");
        assert!((key_value(&k, 3.5) - (10.0 - 10.0 * 0.15625)).abs() < 1e-9, "smooth a quarter of the way");
        assert_eq!(key_value(&k, 5.9), 0.0, "hold keeps the value");
        assert_eq!(key_value(&k, 6.0), 4.0, "hold jumps at the next keyframe");
        assert_eq!(key_value(&k, 9.0), 4.0, "held after the last keyframe");
    }

    #[test]
    fn expressions_name_every_segment() {
        let k = [key(0.0, 1.0, "linear"), key(1.0, 3.0, "smooth"), key(2.0, 3.0, "linear"), key(3.0, 0.0, "hold")];
        let e = key_expr(&k, "T");
        assert!(e.starts_with("(1+(2)*clip((T-(0))/1,0,1)"), "{e}");
        assert!(!e.contains("st(1,"), "a flat segment adds nothing: {e}");
        assert!(e.ends_with("+(-3)*clip((T-(2))/1,0,1))"), "{e}");
        let h = key_expr(&[key(0.0, 0.0, "hold"), key(1.0, 1.0, "linear")], "T");
        assert_eq!(h, "(0+(1)*gte(T,1))");
        assert_eq!(padded(1920, 1080, 1.5), (1920 + 960, 1080 + 540));
        assert_eq!(padded(1920, 1080, 1.0), (1920, 1080));
    }

    async fn pixel(ff: &Ffmpeg, file: &Path, t: f64, x: u32, y: u32) -> [u8; 3] {
        let out = crate::ffmpeg::command(&ff.ffmpeg)
            .args(["-v", "error", "-ss", &f(t), "-i"])
            .arg(file)
            .args(["-frames:v", "1", "-vf", &format!("crop=1:1:{x}:{y},format=rgb24"), "-f", "rawvideo", "-"])
            .output()
            .await
            .unwrap();
        assert!(out.stdout.len() >= 3, "no pixel at {t}");
        [out.stdout[0], out.stdout[1], out.stdout[2]]
    }

    fn near(p: [u8; 3], want: [u8; 3]) -> bool {
        p.iter().zip(want).all(|(a, b)| (*a as i32 - b as i32).abs() < 40)
    }

    /// A small red clip slides left to right and then disappears; skipped without FFmpeg.
    #[tokio::test]
    async fn renders_keyframes_like_the_preview() {
        let Ok(ff) = Ffmpeg::locate().await else { return };
        let dir = std::env::temp_dir().join("rexcut-test-keyframes");
        std::fs::create_dir_all(&dir).unwrap();
        let red = dir.join("red.mp4");
        let args: Vec<OsString> = ["-f", "lavfi", "-i", "color=c=red:s=320x180:r=30:d=2", "-c:v", "libx264", "-pix_fmt", "yuv420p"].map(OsString::from).into_iter().chain([red.clone().into()]).collect();
        ff.run(&args).await.unwrap();

        let layer = Layer {
            kind: LayerKind::Video, path: Some(red.to_string_lossy().into()), start: 0.0, duration: 2.0, speed: 1.0, src_width: 320, src_height: 180,
            opacity: 1.0, scale: 0.25, contrast: 1.0, saturation: 1.0,
            keyframes: Some(Keyframes {
                x: vec![key(0.0, -0.25, "linear"), key(1.0, 0.25, "linear")],
                opacity: vec![key(0.0, 1.0, "hold"), key(1.5, 0.0, "linear")],
                ..Keyframes::default()
            }),
            ..Layer::default()
        };
        let out = dir.join("moving.mp4");
        let req = ExportRequest {
            output: out.to_string_lossy().into(), width: 320, height: 180, fps: 30.0, duration: 2.0, background: "#00ff00".into(),
            codec: Codec::H264, quality: Quality::High, hardware: false, audio_bitrate: 128, layers: vec![layer], audio: vec![],
        };
        let enc = pick_encoder(&ff, &req, &HardwareSupport::default()).unwrap();
        let (args, graph) = build(&req, &ff, &enc, &dir).unwrap();
        if let Err(e) = run_with_progress(&ff, &args, None, |_, _| {}).await {
            panic!("keyframes failed: {e}\n{graph}");
        }
        let (red_px, green) = ([255, 0, 0], [0, 255, 0]);
        // An 80 x 45 box whose centre moves from x = 80 to x = 240 over the first second.
        assert!(near(pixel(&ff, &out, 0.0, 82, 90).await, red_px), "starts on the left");
        assert!(near(pixel(&ff, &out, 0.5, 160, 90).await, red_px), "centre at 0.5 s");
        assert!(near(pixel(&ff, &out, 0.5, 210, 90).await, green), "box is a quarter of the frame wide");
        assert!(near(pixel(&ff, &out, 1.2, 240, 90).await, red_px), "ends on the right");
        assert!(near(pixel(&ff, &out, 1.2, 80, 90).await, green), "left side is empty again");
        assert!(near(pixel(&ff, &out, 1.7, 240, 90).await, green), "hidden after the opacity keyframe");
    }
}

#[cfg(test)]
mod text_state_tests {
    use super::*;

    async fn pixel(ff: &Ffmpeg, file: &Path, t: f64) -> [u8; 3] {
        let out = crate::ffmpeg::command(&ff.ffmpeg)
            .args(["-v", "error", "-ss", &f(t), "-i"])
            .arg(file)
            .args(["-frames:v", "1", "-vf", "crop=1:1:80:45,format=rgb24", "-f", "rawvideo", "-"])
            .output()
            .await
            .unwrap();
        assert!(out.stdout.len() >= 3, "no pixel at {t}");
        [out.stdout[0], out.stdout[1], out.stdout[2]]
    }

    fn near(p: [u8; 3], want: [u8; 3]) -> bool {
        p.iter().zip(want).all(|(a, b)| (*a as i32 - b as i32).abs() < 40)
    }

    /// A text layer whose picture changes twice (as animated words do); skipped without FFmpeg.
    #[tokio::test]
    async fn shows_each_text_picture_in_turn() {
        let Ok(ff) = Ffmpeg::locate().await else { return };
        let dir = std::env::temp_dir().join("rexcut-test-text-states");
        std::fs::create_dir_all(&dir).unwrap();
        let mut pngs = Vec::new();
        for color in ["red", "blue", "white"] {
            let p = dir.join(format!("{color}.png"));
            let args: Vec<OsString> = ["-f", "lavfi", "-i", &format!("color=c={color}:s=160x90"), "-frames:v", "1"].map(OsString::from).into_iter().chain([p.clone().into()]).collect();
            ff.run(&args).await.unwrap();
            pngs.push(base64::engine::general_purpose::STANDARD.encode(std::fs::read(&p).unwrap()));
        }
        let states = vec![
            FrameState { at: 0.0, png: pngs[0].clone() },
            FrameState { at: 0.7, png: pngs[1].clone() },
            FrameState { at: 1.4, png: pngs[2].clone() },
        ];
        let layer = Layer { kind: LayerKind::Frame, png: Some(pngs[0].clone()), states, start: 0.5, duration: 2.0, speed: 1.0, opacity: 1.0, scale: 1.0, contrast: 1.0, saturation: 1.0, ..Layer::default() };
        let out = dir.join("states.mp4");
        let req = ExportRequest {
            output: out.to_string_lossy().into(), width: 160, height: 90, fps: 30.0, duration: 3.0, background: "#00ff00".into(),
            codec: Codec::H264, quality: Quality::High, hardware: false, audio_bitrate: 128, layers: vec![layer], audio: vec![],
        };
        let enc = pick_encoder(&ff, &req, &HardwareSupport::default()).unwrap();
        let (args, graph) = build(&req, &ff, &enc, &dir).unwrap();
        if let Err(e) = run_with_progress(&ff, &args, None, |_, _| {}).await {
            panic!("text states failed: {e}\n{graph}");
        }
        assert!(near(pixel(&ff, &out, 0.2).await, [0, 255, 0]), "nothing before the layer");
        assert!(near(pixel(&ff, &out, 0.9).await, [255, 0, 0]), "first picture");
        assert!(near(pixel(&ff, &out, 1.5).await, [0, 0, 255]), "second picture");
        assert!(near(pixel(&ff, &out, 2.2).await, [255, 255, 255]), "third picture");
        assert!(near(pixel(&ff, &out, 2.7).await, [0, 255, 0]), "gone after the layer ends");
    }
}
