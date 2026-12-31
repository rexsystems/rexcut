export type MediaKind = "video" | "audio" | "image";
export type ProxyState = "none" | "pending" | "ready" | "failed";

export interface Thumbs {
  url: string;
  count: number;
  tileWidth: number;
  tileHeight: number;
}

export interface Waveform {
  peaksPerSecond: number;
  peaks: number[];
}

export interface Media {
  id: string;
  path: string;
  name: string;
  kind: MediaKind;
  duration: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
  videoCodec?: string | null;
  audioCodec?: string | null;
  size: number;
  previewUrl?: string | null;
  proxy: ProxyState;
  proxyProgress?: number;
  thumbs?: Thumbs;
  waveform?: Waveform;
  /** Versions of the sound with the noise taken out, by strength. */
  clean?: Partial<Record<DenoiseLevel, { path: string; url: string }>>;
  error?: string;
  /** Set when a saved project references a file that could not be opened. */
  missing?: boolean;
}

export type MediaPatch = Partial<Media> & { id: string };

export type ClipKind = "video" | "image" | "audio" | "text" | "shape" | "blur";
export type TrackKind = "visual" | "audio" | "text";

/** One spoken word of a caption, in seconds from the start of its clip. */
export interface CaptionWord {
  text: string;
  start: number;
  end: number;
}

/** How the words of a text come in: typed letter by letter, highlighted as they are spoken, or shown one at a time. */
export type TextWordsAnim = "typewriter" | "highlight" | "reveal";

export interface TextAnim {
  /** Grows in with a small bounce over the first moment of the clip. */
  pop?: boolean;
  words?: TextWordsAnim;
  /** Colour of the highlighted word. */
  color?: string;
}

export interface TextStyle {
  content: string;
  /** Word timings from auto captions; kept while the words still match `content`. */
  words?: CaptionWord[];
  /** Font size in px relative to a 1080 px short side; scales with the output resolution. */
  size: number;
  color: string;
  font: string;
  bold: boolean;
  italic: boolean;
  align: "left" | "center" | "right";
  stroke: number;
  strokeColor: string;
  background: string | null;
  anim?: TextAnim;
}

export type TransitionKind = "dissolve" | "dipBlack" | "dipWhite" | "wipeLeft" | "wipeRight" | "wipeUp" | "wipeDown" | "pushLeft" | "pushRight";

/** A transition into a main-track clip from the clip before it, centred on the cut. */
export interface Transition {
  kind: TransitionKind;
  duration: number;
}

/** Parts cut off each side of a picture, as fractions of its width and height. */
export interface Crop {
  l: number;
  t: number;
  r: number;
  b: number;
}

/** Green screen: colors close to `color` become transparent. */
export interface ChromaKey {
  color: string;
  /** How far from the key color still counts, 0 to 1. */
  range: number;
  /** Width of the soft edge between gone and kept, 0 to 1. */
  soft: number;
  /** How much of the key color's tint is taken off what stays, 0 to 1. */
  spill: number;
}

export type BlendMode = "normal" | "screen" | "lighten" | "multiply" | "darken" | "overlay" | "difference";

export type DenoiseLevel = "light" | "strong";

export type ShapeType = "arrow" | "line" | "rect" | "ellipse" | "star" | "bubble" | "check" | "cross" | "emoji";

export interface ShapeStyle {
  type: ShapeType;
  /** Size in px relative to a 1080 px short side, like text. */
  w: number;
  h: number;
  fill: string | null;
  stroke: number;
  strokeColor: string;
  /** The character drawn by an emoji sticker. */
  glyph?: string;
}

/** An area that hides what is under it. */
export interface BlurRegion {
  mode: "blur" | "pixelate";
  /** Size as a fraction of the canvas width and height. */
  w: number;
  h: number;
  /** Strength, 0 to 1. */
  amount: number;
  round?: boolean;
}

/** Properties that can change over the length of a clip. */
export type KeyProp = "x" | "y" | "scale" | "rotation" | "opacity";

/** How a value travels from this keyframe to the next one. */
export type KeyEase = "linear" | "smooth" | "hold";

export interface Keyframe {
  /** Seconds from the start of the clip. */
  t: number;
  v: number;
  ease?: KeyEase;
}

export interface Clip {
  id: string;
  kind: ClipKind;
  mediaId?: string;
  /** Position on the timeline, seconds. */
  start: number;
  /** Length on the timeline, seconds (already accounts for speed). */
  duration: number;
  /** Offset into the source media, seconds. */
  inPoint: number;
  speed: number;
  volume: number;
  opacity: number;
  /** Centre offset from canvas centre as a fraction of canvas width / height. */
  x: number;
  y: number;
  scale: number;
  rotation: number;
  flipH: boolean;
  brightness: number;
  contrast: number;
  saturation: number;
  fadeIn: number;
  fadeOut: number;
  text?: TextStyle;
  /** Main track only: how this clip comes in from the previous one. */
  transition?: Transition;
  /** Animated properties. A property with keyframes ignores its plain value above. */
  keyframes?: Partial<Record<KeyProp, Keyframe[]>>;
  /** Clips that share a link id (a video and its detached sound) are selected, moved, trimmed and split together. */
  linkId?: string;
  /** Label colour shown on the timeline. */
  color?: string;
  crop?: Crop;
  /** The clip shows the single frame at `inPoint` for its whole length. */
  freeze?: boolean;
  /**
   * Speed changes inside the clip: how fast each of its equal parts plays compared to `speed`, which stays
   * the average. The footage used is therefore still `duration * speed`.
   */
  ramp?: number[];
  /** The footage a reversed clip was made from, so it can be turned back. */
  reversed?: { mediaId: string; inPoint: number };
  /** White balance, tint and tone, each from -1 to 1. */
  temperature?: number;
  tint?: number;
  shadows?: number;
  highlights?: number;
  /** A color lookup table from the user's own files. */
  lut?: { id: string; name: string; amount: number };
  key?: ChromaKey;
  blend?: BlendMode;
  denoise?: DenoiseLevel;
  shape?: ShapeStyle;
  region?: BlurRegion;
}

export interface Track {
  id: string;
  kind: TrackKind;
  /** The main track is magnetic: its clips always sit back to back from 0. */
  main?: boolean;
  /** Made by auto captions; replaced when captions are made again. */
  captions?: boolean;
  muted: boolean;
  hidden: boolean;
  /** A locked track can't be selected or changed on the timeline. */
  locked?: boolean;
  /** When any audio track is soloed, only soloed tracks are heard. */
  solo?: boolean;
  /** Gets quieter while other tracks can be heard, for music under a voice. */
  duck?: boolean;
  /** Name the user gave the track. */
  name?: string;
  /** Height of the row in the timeline, px. */
  height?: number;
  /** Made by the user with Add track: kept even while empty. */
  keep?: boolean;
  clips: Clip[];
}

export interface Marker {
  id: string;
  /** Timeline time, seconds. */
  t: number;
  label: string;
  color: string;
}

/** The in and out points of the timeline, used to play a part on a loop and to export just that part. */
export interface Range {
  start: number;
  end: number;
}

export interface Project {
  name: string;
  width: number;
  height: number;
  fps: number;
  background: string;
  /** Top to bottom as shown in the timeline; earlier visual tracks draw on top. */
  tracks: Track[];
  markers?: Marker[];
  range?: Range | null;
}

export interface SavedProject {
  format: "rexcut";
  version: 1;
  project: Project;
  media: { id: string; path: string }[];
}

export interface PlaybackCaps {
  mp4H264: boolean;
  mp4Hevc: boolean;
  mp4Av1: boolean;
  webmVp8: boolean;
  webmVp9: boolean;
  webmAv1: boolean;
  aac: boolean;
  mp3: boolean;
  opus: boolean;
  vorbis: boolean;
  flac: boolean;
  wav: boolean;
}
