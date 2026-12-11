import { useStore } from "../store";
import type { Clip, Media, Project } from "../types";
import { clipEnd, clipHandles, cutBefore, cutProgress, fadeAt, projectDuration, type Cut } from "../lib/timeline";
import { audible } from "../lib/edit";
import { drawMedia, drawText } from "./draw";
import { animated } from "../lib/keyframes";
import { popAlpha, popScale, stateAt } from "../lib/textAnim";

/** Re-seek a playing element only when it drifts further than this from the timeline clock. */
const DRIFT = 0.18;
/** Prepare elements for clips that start within this many seconds. */
const PRELOAD = 1.2;

interface Slot {
  el: HTMLMediaElement;
  url: string;
  gain?: GainNode;
  seeking: boolean;
}

/**
 * Plays the timeline by keeping one media element per clip in sync with a wall
 * clock and compositing visual clips onto a canvas every animation frame.
 */
export class PreviewEngine {
  private ctx: CanvasRenderingContext2D;
  private slots = new Map<string, Slot>();
  private images = new Map<string, HTMLImageElement>();
  private host: HTMLDivElement;
  private raf = 0;
  private dirty = true;
  private clockStart = 0;
  private clockWall = 0;
  private audio: AudioContext | null = null;
  private unsub: () => void;
  private lastPublish = 0;
  private rate = 1;

  constructor(private canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext("2d", { alpha: false })!;
    // Media elements must live in the document for WebKit to keep decoding frames.
    this.host = document.createElement("div");
    this.host.setAttribute("aria-hidden", "true");
    this.host.style.cssText = "position:fixed;left:0;top:0;width:1px;height:1px;overflow:hidden;opacity:0;pointer-events:none;";
    document.body.appendChild(this.host);

    this.unsub = useStore.subscribe((s, prev) => {
      if (s.playing !== prev.playing) {
        this.rate = s.rate;
        if (s.playing) this.startClock(s.time);
        else this.pauseAll();
      } else if (s.playing && s.rate !== prev.rate) {
        // J/K/L changed speed mid-play: carry on from where the playhead is now.
        const t = this.now();
        this.rate = s.rate;
        this.clockStart = t;
        this.clockWall = performance.now();
      }
      if (s.project !== prev.project || s.media !== prev.media || (!s.playing && s.time !== prev.time)) this.dirty = true;
    });
    this.loop = this.loop.bind(this);
    this.raf = requestAnimationFrame(this.loop);
  }

  destroy() {
    cancelAnimationFrame(this.raf);
    this.unsub();
    for (const s of this.slots.values()) {
      s.el.pause();
      s.el.removeAttribute("src");
      s.el.load();
    }
    this.slots.clear();
    this.host.remove();
    void this.audio?.close();
  }

  invalidate() {
    this.dirty = true;
  }

  private startClock(t: number) {
    const s = useStore.getState();
    const total = projectDuration(s.project);
    const range = s.loop ? s.project.range : null;
    if (range && (t < range.start || t >= range.end - 0.01)) t = range.start;
    else if (this.rate > 0 && t >= total - 0.01) t = 0;
    this.clockStart = t;
    this.clockWall = performance.now();
    void this.audio?.resume();
    useStore.setState({ time: t });
  }

  private now(): number {
    return this.clockStart + ((performance.now() - this.clockWall) / 1000) * this.rate;
  }

  private pauseAll() {
    for (const s of this.slots.values()) if (!s.el.paused) s.el.pause();
    this.dirty = true;
  }

  private loop() {
    this.raf = requestAnimationFrame(this.loop);
    const s = useStore.getState();
    let t = s.time;
    if (s.playing) {
      t = this.now();
      const total = projectDuration(s.project);
      const range = s.loop ? s.project.range : null;
      if (range && this.rate > 0 && t >= range.end) {
        // Loop the in–out range.
        t = range.start;
        this.clockStart = t;
        this.clockWall = performance.now();
        useStore.setState({ time: t });
      } else if (t >= total) {
        t = total;
        useStore.setState({ playing: false, time: total, rate: 1 });
      } else if (t <= 0 && this.rate < 0) {
        t = 0;
        useStore.setState({ playing: false, time: 0, rate: 1 });
      } else if (performance.now() - this.lastPublish > 30) {
        // ~30 updates/s is plenty for the playhead and keeps React work low.
        this.lastPublish = performance.now();
        useStore.setState({ time: t });
      }
      this.dirty = true;
    }
    // Parked at the very end, show the last frame instead of an empty canvas.
    const total = projectDuration(s.project);
    const shown = !s.playing && total > 0 && t >= total ? Math.max(0, total - 0.5 / s.project.fps) : t;
    // Backwards play has no decoder support, so it shows frames the way scrubbing does.
    this.sync(s.project, s.media, shown, s.playing && this.rate > 0);
    if (this.dirty) {
      this.dirty = false;
      this.draw(s.project, s.media, shown);
    }
  }

  private slotFor(clip: Clip, m: Media): Slot | null {
    if (!m.previewUrl) return null;
    let slot = this.slots.get(clip.id);
    if (slot && slot.url !== m.previewUrl) {
      slot.el.pause();
      slot.el.remove();
      slot = undefined;
    }
    if (!slot) {
      const el = document.createElement(m.kind === "audio" ? "audio" : "video") as HTMLMediaElement;
      el.crossOrigin = "anonymous";
      el.preload = "auto";
      if (el instanceof HTMLVideoElement) {
        el.playsInline = true;
        el.muted = !m.hasAudio;
        el.width = 2;
        el.height = 2;
      }
      el.src = m.previewUrl;
      const s: Slot = { el, url: m.previewUrl, seeking: false };
      el.addEventListener("seeked", () => {
        s.seeking = false;
        this.dirty = true;
      });
      el.addEventListener("loadeddata", () => (this.dirty = true));
      this.host.appendChild(el);
      this.slots.set(clip.id, s);
      slot = s;
    }
    return slot;
  }

  /** Volumes above 100% need Web Audio; route an element through a gain node the first time it is boosted. */
  private setVolume(slot: Slot, v: number) {
    if (v > 1 && !slot.gain) {
      try {
        this.audio ??= new AudioContext();
        const src = this.audio.createMediaElementSource(slot.el);
        slot.gain = this.audio.createGain();
        src.connect(slot.gain).connect(this.audio.destination);
      } catch {
        /* falls back to element volume, capped at 100% */
      }
    }
    if (slot.gain) {
      slot.el.volume = 1;
      slot.gain.gain.value = v;
    } else slot.el.volume = Math.min(1, Math.max(0, v));
  }

  private sync(p: Project, media: Record<string, Media>, t: number, playing: boolean) {
    const live = new Set<string>();
    for (const track of p.tracks) {
      track.clips.forEach((clip, i) => {
        if (clip.kind !== "video" && clip.kind !== "audio") return;
        const m = clip.mediaId ? media[clip.mediaId] : undefined;
        if (!m) return;
        // Transitions show a clip a little before its start and after its end.
        const { lead, tail } = clipHandles(track, i);
        const active = t >= clip.start - lead && t < clipEnd(clip) + tail;
        const upcoming = !active && clip.start - lead > t && clip.start - lead - t < PRELOAD;
        if (!active && !upcoming) return;
        const slot = this.slotFor(clip, m);
        if (!slot) return;
        live.add(clip.id);
        this.syncSlot(slot, clip, t, active, playing, m.duration, !audible(p, track));
      });
    }
    for (const [id, slot] of this.slots) {
      if (live.has(id)) continue;
      if (!slot.el.paused) slot.el.pause();
      // Free decoders for clips far from the playhead.
      if (this.slots.size > 12) {
        slot.el.removeAttribute("src");
        slot.el.load();
        slot.el.remove();
        this.slots.delete(id);
      }
    }
  }

  private syncSlot(slot: Slot, clip: Clip, t: number, active: boolean, playing: boolean, mediaDuration: number, silent: boolean) {
    const el = slot.el;
    const raw = active ? clip.inPoint + (t - clip.start) * clip.speed : clip.inPoint;
    // Inside a transition handle there may be no footage left: hold the first or last frame, like the export.
    const last = Math.max(0, mediaDuration - 0.04);
    const target = Math.max(0, Math.min(last, raw));
    const holding = target !== raw;
    // The handles are picture only; the sound still cuts where the clip does.
    const inside = t >= clip.start && t < clipEnd(clip);
    const muted = silent || !inside;
    if (el.readyState === 0) return;

    if (playing && active && !holding) {
      const rate = Math.min(16, Math.max(0.0625, clip.speed * this.rate));
      if (Math.abs(el.playbackRate - rate) > 1e-3) el.playbackRate = rate;
      this.setVolume(slot, muted ? 0 : clip.volume * fadeAt(clip, t));
      if (el.paused) {
        el.currentTime = target;
        void el.play().catch(() => {});
      } else if (Math.abs(el.currentTime - target) > DRIFT * Math.max(1, clip.speed * this.rate)) {
        el.currentTime = target;
      }
    } else {
      if (!el.paused) el.pause();
      if (!slot.seeking && Math.abs(el.currentTime - target) > 0.5 / 60) {
        slot.seeking = true;
        el.currentTime = target;
      }
    }
  }

  private image(m: Media): HTMLImageElement | null {
    if (!m.previewUrl) return null;
    let img = this.images.get(m.id);
    if (!img || img.dataset.url !== m.previewUrl) {
      img = new Image();
      img.crossOrigin = "anonymous";
      img.decoding = "async";
      img.dataset.url = m.previewUrl;
      img.onload = () => (this.dirty = true);
      img.src = m.previewUrl;
      this.images.set(m.id, img);
    }
    return img.complete && img.naturalWidth > 0 ? img : null;
  }

  private draw(p: Project, media: Record<string, Media>, t: number) {
    const ctx = this.ctx;
    const W = this.canvas.width;
    const H = this.canvas.height;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.fillStyle = p.background;
    ctx.fillRect(0, 0, W, H);
    ctx.imageSmoothingQuality = "high";

    // Bottom-most visual track draws first.
    for (let i = p.tracks.length - 1; i >= 0; i--) {
      const track = p.tracks[i];
      if (track.kind === "audio" || track.hidden) continue;
      track.clips.forEach((clip, i) => {
        const { lead, tail } = clipHandles(track, i);
        if (t < clip.start - lead || t >= clipEnd(clip) + tail) return;
        const into = cutBefore(track, i);
        const out = cutBefore(track, i + 1);
        // Keyframed properties at this moment (held at their first and last values over transition handles).
        let shown = animated(clip, Math.max(clip.start, Math.min(t, clipEnd(clip))));
        // Text that pops in grows and fades up over its first moment.
        if (clip.kind === "text" && clip.text?.anim?.pop) {
          const local = Math.max(0, t - clip.start);
          shown = { ...shown, scale: shown.scale * popScale(local), opacity: shown.opacity * popAlpha(local) };
        }
        let alpha = shown.opacity * fadeAt(clip, Math.max(clip.start, Math.min(t, clipEnd(clip) - 1e-6)));
        let clipRect: [number, number, number, number] | null = null;
        if (into) {
          const k = cutProgress(into, t);
          if (into.kind === "dissolve") alpha *= k;
          else if (into.kind === "pushLeft") shown = { ...shown, x: shown.x + (1 - k) };
          else if (into.kind === "pushRight") shown = { ...shown, x: shown.x - (1 - k) };
          else if (into.kind === "wipeLeft") clipRect = [W * (1 - k), 0, W * k, H];
          else if (into.kind === "wipeRight") clipRect = [0, 0, W * k, H];
          else if (into.kind === "wipeUp") clipRect = [0, H * (1 - k), W, H * k];
          else if (into.kind === "wipeDown") clipRect = [0, 0, W, H * k];
        }
        if (out) {
          const k = cutProgress(out, t);
          if (out.kind === "pushLeft") shown = { ...shown, x: shown.x - k };
          else if (out.kind === "pushRight") shown = { ...shown, x: shown.x + k };
        }
        ctx.globalAlpha = alpha;
        if (alpha <= 0) return;
        ctx.save();
        if (clipRect) {
          ctx.beginPath();
          ctx.rect(...clipRect);
          ctx.clip();
        }
        this.drawClip(shown, media, W, H, t - clip.start);
        ctx.restore();
      });
      // Fade-to-colour transitions sit on top of the main track, under everything above it.
      if (track.main) {
        track.clips.forEach((_, i) => {
          const cut = cutBefore(track, i);
          if (!cut || (cut.kind !== "dipBlack" && cut.kind !== "dipWhite")) return;
          const a = dipAlpha(cut, t);
          if (a <= 0) return;
          ctx.globalAlpha = a;
          ctx.fillStyle = cut.kind === "dipBlack" ? "#000000" : "#ffffff";
          ctx.fillRect(0, 0, W, H);
        });
      }
    }
    ctx.globalAlpha = 1;
  }

  private drawClip(clip: Clip, media: Record<string, Media>, W: number, H: number, local: number) {
    const ctx = this.ctx;
    if (clip.kind === "text") {
      drawText(ctx, clip, W, H, stateAt(clip, Math.max(0, Math.min(local, clip.duration))));
      return;
    }
    const m = clip.mediaId ? media[clip.mediaId] : undefined;
    if (!m) return;
    if (clip.kind === "image") {
      const img = this.image(m);
      if (img) drawMedia(ctx, clip, img, img.naturalWidth, img.naturalHeight, W, H);
    } else {
      const el = this.slots.get(clip.id)?.el as HTMLVideoElement | undefined;
      if (el && el.readyState >= 2 && el.videoWidth) drawMedia(ctx, clip, el, el.videoWidth, el.videoHeight, W, H);
    }
  }
}

/** Strength of a fade-to-colour transition: up to full colour at the cut, then back down. */
export function dipAlpha(cut: Cut, t: number): number {
  const p = cutProgress(cut, t);
  return p <= 0 || p >= 1 ? 0 : 1 - Math.abs(p * 2 - 1);
}
