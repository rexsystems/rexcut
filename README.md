# <img src="assets/logo.svg" alt="RexCut" height="48">

A fast, simple video editor for Windows, macOS and Linux. Free and open source under the AGPL-3.0.

RexCut is built with Rust ([Tauri 2](https://tauri.app)) and drives [FFmpeg](https://ffmpeg.org) for decoding and encoding, so it opens practically any video, audio or image format FFmpeg understands.

## Features

- **Made to pick up in a minute**: a welcome card on first launch, a short guided tour of the editor the first time you open a project (both skippable, the tour can be replayed from the **?** button), and a shortcuts sheet on <kbd>?</kbd>.
- **Instant start**: drop videos, photos or music on the home screen and RexCut makes a project shaped like your first video, with everything lined up on the timeline.
- **Projects home**: pick a format (16:9, 9:16, 1:1, 4:5, 21:9) and start. Projects save themselves automatically to `Videos/RexCut`, with a preview frame on each card. Duplicate or delete them from there.
- **Any format in**: MP4, MOV, MKV, AVI, WebM, MXF, MTS, ProRes, HEVC, AV1, MP3, WAV, FLAC, Opus, PNG, JPEG, HEIC, TIFF and anything else your FFmpeg reads. Files the system webview cannot play get a lightweight 720p preview proxy in the background. Export always reads the original file.
- **Timeline**: a magnetic main track (clips stay back to back), free overlay, text and audio tracks, drag between tracks, trim from both edges, split, trim start or end to the playhead, copy and paste, duplicate, detach audio from a video, a right-click menu on every clip, snapping to edges and the playhead (with a guide line), click empty space to move the playhead, jump between cuts with ↑ / ↓, zoom with Ctrl + wheel, thumbnails and waveforms.
- **Preview**: real-time compositing on a canvas. Click anything in the picture to select it, drag to move it (it snaps to the centre lines), drag any corner to scale it, drag the knob to rotate it. Double-click text to edit the words. Switch the canvas ratio right under the picture.
- **Library**: Media, Audio, Text, Elements, Captions, Transitions and Filters side by side. Filters preview on the selected clip's own frame and use only brightness, contrast and saturation, so the export matches the preview.
- **Clip properties**, grouped in tabs: Fit or Fill the frame, scale, position, rotation, mirror, opacity, brightness, contrast, saturation, speed presets and custom speed (0.1× to 10×, with pitch-preserving audio), volume up to 400%, fade in and out.
- **Text**: presets, six font families, size, color, outline, background box, alignment. **Save your own styles** (font, size, colors, outline, box) from the Text tab and reuse them in any project: add them from the library or apply them to an existing text without touching its words. The exporter uses the same drawing code as the preview, so text comes out exactly as you see it.
- **Auto captions**: the Captions tab listens to your timeline and writes timed captions in about 100 languages (or translates them into English), as editable text clips on their own track. Pick the line length (one word at a time, short lines or sentences), a look and a place, then restyle or move all of them at once. Speech recognition runs on your computer with [whisper.cpp](https://github.com/ggml-org/whisper.cpp); the speech model (75 to 466 MB, your choice of speed or accuracy) is downloaded once from Hugging Face after you agree, and checked against its published checksum.
- **Transitions**: cross-dissolve, dip to black, dip to white, four wipes and two pushes between clips on the main track. Pick one from the library (it lands on the selected cut, or the one nearest the playhead), set its length up to 3 seconds in the Transition tab, or use it on every cut at once. A transition plays across the cut, half before and half after, and holds the first or last frame when a clip has no extra footage. Preview and export use the same timing and easing.
- **Keyframes**: animate position, scale, angle and opacity. Press the diamond next to a value to set a keyframe at the playhead; once a value has keyframes, changing it anywhere in the clip (with the sliders or by dragging in the picture) adds or updates one there. Pick Smooth, Linear or Hold for the motion out of each keyframe, step between keyframes, and see them as marks on the selected clip. Splitting or trimming a clip keeps the motion on the same footage. Export draws every frame from the same curves as the preview.
- **Crop, freeze and reverse**: crop on the picture itself or to a set shape, hold a frame (<kbd>F</kbd>), play a clip backwards, or ramp its speed up, down or slow through the middle.
- **Hide and point out**: blur or pixelate an area, with keyframes to follow what moves, and add arrows, frames, speech bubbles and stickers.
- **Color**: brightness, contrast, saturation, shadows, highlights, warmth and tint, your own `.cube` LUTs, a green screen with a color picker, and blend modes. The preview and the export read the same color table, so they match.
- **Sound tools**: take out steady background noise, set clips to the same loudness, lower music while someone speaks, record a voice-over, and watch the level meter.
- **Subtitle files**: import `.srt` and `.vtt`, and export captions as `.srt`.
- **Earlier versions**: RexCut keeps versions of a project while you edit, so a mistake can be undone even after closing the app.
- **Text animations**: make text pop in with a small bounce, type out letter by letter, highlight each word as it is spoken, or bring words in one at a time. Auto captions use the speech timing for every word (Highlight and Pop in are on by default, and you can change them for all captions at once); other text spreads its words over the clip. The animations work together with fades, keyframes and saved styles, and export frame for frame as the preview shows them.
- **Export**: H.264, H.265, AV1, VP9 or ProRes 422, from 480p to 4K, 24 to 60 fps. GPU encoding through NVENC, Quick Sync, AMF, VideoToolbox or VA-API when your machine supports it (each encoder is test-run before it is offered).
- **Undo / redo** for every edit, including whole drags.
- **Missing files**: if a file was moved, its card in the library offers **Find file…** to point the project at its new place.
- **Export**: when it is done, **Show in folder** takes you straight to the file.

### Keyboard

| Key | Action |
| --- | --- |
| Space | Play / pause |
| S or Ctrl+B | Split at the playhead |
| Q / W | Trim the clip start / end to the playhead |
| <kbd>F</kbd> | Freeze the frame under the playhead |
| Ctrl+C, Ctrl+X, Ctrl+V | Copy, cut, paste at the playhead |
| Delete | Delete the selection |
| Ctrl+D | Duplicate |
| Right-click, Shift+F10 | Clip menu |
| ← / → | One frame back / forward (Shift: one second) |
| ↑ / ↓ | Previous / next cut |
| Home / End | Jump to start / end |
| Ctrl+Z, Ctrl+Shift+Z | Undo, redo |
| Ctrl+I | Import media |
| Ctrl+E | Export |
| Ctrl+S | Save now (saving is automatic anyway) |
| Ctrl + mouse wheel, + / - | Zoom the timeline |
| ? | All shortcuts, and replay the tour |

## FFmpeg

The installers come with FFmpeg built in, so there is nothing else to install. The bundled copy is a GPL build ([BtbN](https://github.com/BtbN/FFmpeg-Builds) on Windows and Linux, [Martin Riedl's builds](https://ffmpeg.martin-riedl.de) on macOS) with the hardware encoders included; its license is installed next to it as `FFMPEG-LICENSE.txt`. It is installed as `rexcut-ffmpeg` and `rexcut-ffprobe` so it never clashes with a system FFmpeg.

To use a different FFmpeg, point `REXCUT_FFMPEG_DIR` at its folder. When you build from source without bundling, RexCut uses the FFmpeg on your system: 6 or newer is recommended (7+ best), and 4.4 (Ubuntu 22.04) works.

- **Windows**: `winget install ffmpeg`
- **macOS**: `brew install ffmpeg`
- **Linux**: your package manager, for example `sudo dnf install ffmpeg` or `sudo apt install ffmpeg`

RexCut looks for `ffmpeg` and `ffprobe` in this order: the folder in the `REXCUT_FFMPEG_DIR` environment variable, next to the RexCut executable (the bundled `rexcut-ffmpeg` first), then your `PATH`.

## Build from source

Requirements: Rust (stable), Node.js 20+, pnpm, CMake and a C/C++ compiler with Clang available (to build whisper.cpp for captions), and the [Tauri system dependencies](https://tauri.app/start/prerequisites/) for your OS (WebView2 on Windows, Xcode command line tools on macOS, `webkit2gtk-4.1` and the ALSA headers, `libasound2-dev` or `alsa-lib-devel`, on Linux).

```sh
pnpm install
pnpm tauri dev      # run in development
pnpm tauri build    # installers in src-tauri/target/release/bundle, using the system FFmpeg
pnpm dist           # the same, with FFmpeg downloaded and bundled (what the releases use)
```

`pnpm dev` alone opens the interface in a normal browser at http://localhost:1420. Projects are then kept in the browser's storage, so you can try the timeline, text, tour and layout without the desktop shell; importing media and exporting need the desktop app.

Run the backend tests (they render real files when FFmpeg is installed):

```sh
cd src-tauri && cargo test
```

Render an export request without the UI, useful for automation and bug reports:

```sh
rexcut render request.json
```

## Releasing

Releases are automatic. Raise the version and push to main:

```sh
pnpm bump 0.3.0     # sets the version in package.json, tauri.conf.json and Cargo
# add a "## 0.3.0" section to CHANGELOG.md for the release notes
git commit -am "chore(release): 0.3.0" && git push
```

When main has a version that has no release yet, the Release workflow runs the tests, builds the installers on Linux, Windows and macOS with FFmpeg bundled, and publishes them on GitHub Releases under a `v0.3.0` tag, with a `SHA256SUMS.txt` file and that version's changelog as the notes. If any build or test fails, nothing is published. Pushing a `v*` tag, or "Run workflow" on the Actions page, does the same.

## How it works

```
src/                 React + TypeScript UI
  engine/preview.ts  plays the timeline: one media element per clip, synced to a clock, composited on a canvas
  engine/draw.ts     drawing shared by preview and export (transforms, filters, text)
  engine/export.ts   flattens the timeline into an export request
  components/        Home, timeline, preview, inspector, export dialog, onboarding
src-tauri/src/
  media.rs           probing, preview proxies, thumbnail strips, waveforms
  export.rs          builds a single FFmpeg filter graph for the whole timeline
  projects.rs        projects folder, recent list, poster frames
  server.rs          loopback HTTP server (with Range support) that streams media to the webview
  ffmpeg.rs          finding and running FFmpeg
```

## Platform notes

- Windows, macOS 10.15 or later, and Linux are supported. The macOS release is built for Apple silicon.
- iOS and Android are not supported yet. Mobile systems do not allow starting FFmpeg as a separate program, so a mobile version needs FFmpeg linked in as a library first.

## Roadmap

- Translations

## License

RexCut is free software: you can redistribute it and/or modify it under the terms of the GNU Affero General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version. See [LICENSE](LICENSE).

FFmpeg is a separate program, licensed under the LGPL or GPL depending on how it was built. The copy bundled with the installers is a GPL build.
