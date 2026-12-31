//! Recording a voice-over from the system's default microphone into a WAV file.

use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::thread::JoinHandle;
use std::time::Duration;

use anyhow::{Context, Result, anyhow, bail};
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{FromSample, Sample, SampleFormat};

enum Event {
    /// Interleaved samples, one or two channels.
    Sound(Vec<i16>),
    Lost(String),
    Stop,
}

pub struct Recorder {
    events: mpsc::Sender<Event>,
    thread: JoinHandle<Result<()>>,
    path: PathBuf,
}

/// Opens the microphone and calls `send` with what it hears. The stream stops when it is dropped.
fn open(send: mpsc::Sender<Event>) -> Result<(cpal::Stream, u16, u32)> {
    let device = cpal::default_host().default_input_device().context("no microphone was found")?;
    let config = device.default_input_config().map_err(|e| anyhow!("the microphone could not be opened: {e}"))?;
    let (inputs, rate, format) = (config.channels() as usize, config.sample_rate(), config.sample_format());
    let channels = inputs.clamp(1, 2);

    fn listen<T>(device: &cpal::Device, config: cpal::StreamConfig, inputs: usize, channels: usize, send: mpsc::Sender<Event>) -> Result<cpal::Stream, cpal::Error>
    where
        T: cpal::SizedSample,
        i16: FromSample<T>,
    {
        let lost = send.clone();
        device.build_input_stream(
            config,
            move |data: &[T], _: &_| {
                // Interfaces with many inputs have the microphone on the first ones.
                let sound = data.chunks_exact(inputs).flat_map(|f| f[..channels].iter().map(|s| i16::from_sample(*s))).collect();
                let _ = send.send(Event::Sound(sound));
            },
            move |e: cpal::Error| {
                if !matches!(e.kind(), cpal::ErrorKind::Xrun | cpal::ErrorKind::RealtimeDenied | cpal::ErrorKind::DeviceChanged) {
                    let _ = lost.send(Event::Lost(e.to_string()));
                }
            },
            None,
        )
    }

    let cfg: cpal::StreamConfig = config.into();
    let stream = match format {
        SampleFormat::F32 => listen::<f32>(&device, cfg, inputs, channels, send),
        SampleFormat::I16 => listen::<i16>(&device, cfg, inputs, channels, send),
        SampleFormat::I32 => listen::<i32>(&device, cfg, inputs, channels, send),
        SampleFormat::U16 => listen::<u16>(&device, cfg, inputs, channels, send),
        SampleFormat::U8 => listen::<u8>(&device, cfg, inputs, channels, send),
        other => bail!("the microphone uses a sound format RexCut does not know ({other})"),
    }
    .map_err(|e| anyhow!("the microphone could not be opened: {e}"))?;
    stream.play().map_err(|e| anyhow!("the microphone did not start: {e}"))?;
    Ok((stream, channels as u16, rate))
}

/// Writes what arrives until it is told to stop, reporting the level about 15 times a second.
fn write(path: &Path, channels: u16, rate: u32, events: &mpsc::Receiver<Event>, on_level: impl Fn(f64)) -> Result<()> {
    let spec = hound::WavSpec { channels, sample_rate: rate, bits_per_sample: 16, sample_format: hound::SampleFormat::Int };
    let mut wav = hound::WavWriter::create(path, spec)?;
    let every = (rate as usize * channels as usize / 15).max(1);
    let (mut peak, mut count) = (0u16, 0usize);
    let mut lost = None;
    loop {
        match events.recv() {
            Ok(Event::Sound(s)) => {
                for v in s {
                    wav.write_sample(v)?;
                    peak = peak.max(v.unsigned_abs());
                    count += 1;
                    if count >= every {
                        on_level(peak as f64 / 32768.0);
                        (peak, count) = (0, 0);
                    }
                }
            }
            Ok(Event::Lost(e)) => {
                lost = Some(e);
                break;
            }
            Ok(Event::Stop) | Err(_) => break,
        }
    }
    let empty = wav.len() == 0;
    wav.finalize()?;
    if empty {
        let _ = std::fs::remove_file(path);
        bail!("nothing was recorded{}", lost.map(|e| format!(": {e}")).unwrap_or_default());
    }
    Ok(())
}

impl Recorder {
    /// Starts recording into a new file in `dir`. Returns once the microphone is running.
    pub fn start(dir: &Path, on_level: impl Fn(f64) + Send + 'static) -> Result<Self> {
        std::fs::create_dir_all(dir)?;
        let path = (1..).map(|n| dir.join(format!("Voice {n}.wav"))).find(|p| !p.exists()).unwrap();
        let (events, inbox) = mpsc::channel();
        let (ready, started) = mpsc::channel();
        let (send, file) = (events.clone(), path.clone());
        // Audio streams must stay on the thread that made them.
        let thread = std::thread::spawn(move || {
            let (_stream, channels, rate) = match open(send) {
                Ok(s) => s,
                Err(e) => {
                    let _ = ready.send(Err(e));
                    return Ok(());
                }
            };
            let _ = ready.send(Ok(()));
            write(&file, channels, rate, &inbox, on_level)
        });
        // Systems that ask for permission first can keep the microphone waiting for a while.
        started.recv_timeout(Duration::from_secs(60)).context("the microphone did not answer")??;
        Ok(Self { events, thread, path })
    }

    /// Stops and returns the finished file.
    pub fn stop(self) -> Result<PathBuf> {
        let _ = self.events.send(Event::Stop);
        self.thread.join().map_err(|_| anyhow!("the recording stopped unexpectedly"))??;
        Ok(self.path)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sound_ends_up_in_the_file() {
        let path = std::env::temp_dir().join(format!("rexcut-test-voice-{}.wav", std::process::id()));
        let (tx, rx) = mpsc::channel();
        for i in 0..10 {
            tx.send(Event::Sound(vec![if i == 5 { -16384 } else { 100 }; 960])).unwrap();
        }
        tx.send(Event::Stop).unwrap();
        let (level, levels) = mpsc::channel();
        write(&path, 2, 48000, &rx, move |l| level.send(l).unwrap()).unwrap();
        let wav = hound::WavReader::open(&path).unwrap();
        assert_eq!((wav.spec().channels, wav.duration()), (2, 4800));
        assert_eq!(levels.iter().fold(0.0, f64::max), 0.5);
        std::fs::remove_file(&path).unwrap();
    }

    #[test]
    fn an_empty_recording_leaves_no_file() {
        let path = std::env::temp_dir().join(format!("rexcut-test-silence-{}.wav", std::process::id()));
        let (tx, rx) = mpsc::channel();
        tx.send(Event::Lost("unplugged".into())).unwrap();
        let e = write(&path, 1, 44100, &rx, |_| {}).unwrap_err();
        assert!(e.to_string().contains("unplugged"));
        assert!(!path.exists());
    }
}
