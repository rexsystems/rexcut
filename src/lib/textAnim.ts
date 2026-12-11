import type { Clip, TextStyle, TextWordsAnim } from "../types";
import { wordsMatch } from "./timeline";

export const HIGHLIGHT_DEFAULT = "#ffd23f";

export const WORD_ANIMS: { id: TextWordsAnim | null; name: string; hint: string }[] = [
  { id: null, name: "None", hint: "All the words show at once." },
  { id: "highlight", name: "Highlight", hint: "Each word lights up as it is spoken." },
  { id: "reveal", name: "Word by word", hint: "Words appear one at a time as they are spoken." },
  { id: "typewriter", name: "Typewriter", hint: "Letters appear one at a time." },
];

/** Length of the pop-in, seconds. */
export const POP = 0.3;

/** Extra size during the pop-in: from half size, a little past full size, then settling. */
export function popScale(t: number): number {
  if (t >= POP) return 1;
  const p = Math.max(0, t / POP) - 1;
  const c1 = 1.70158;
  return 0.5 + 0.5 * (1 + (c1 + 1) * p * p * p + c1 * p * p);
}

/** Opacity during the pop-in. */
export function popAlpha(t: number): number {
  return Math.min(1, Math.max(0, (t / POP) * 2.5));
}

/** What a text shows at one moment: how many letters, which word is lit, how many words are in. */
export interface TextState {
  chars?: number;
  active?: number;
  shown?: number;
}

/** Words of a text in reading order. */
export function tokens(content: string): string[] {
  return content.split(/\s+/).filter(Boolean);
}

/** When each word is spoken (seconds from the clip start): caption timings when they still match, otherwise spread evenly over the clip. */
export function wordTimes(t: TextStyle, duration: number): { start: number; end: number }[] {
  if (wordsMatch(t)) return t.words.map((w) => ({ start: w.start, end: w.end }));
  const words = tokens(t.content);
  const step = duration / Math.max(1, words.length);
  return words.map((_, i) => ({ start: i * step, end: (i + 1) * step }));
}

/** Seconds the typewriter takes: quick for a short title, never longer than most of the clip. */
export function typeDuration(t: TextStyle, duration: number): number {
  const letters = t.content.replace(/\n/g, "").length;
  return Math.max(0.05, Math.min(duration * 0.8, letters * 0.05));
}

/** The state of a text `t` seconds into its clip, or null when it has no word animation. */
export function stateAt(c: Clip, t: number): TextState | null {
  const s = c.text;
  const kind = s?.anim?.words;
  if (!s || !kind) return null;
  if (kind === "typewriter") {
    const letters = s.content.replace(/\n/g, "").length;
    if (wordsMatch(s)) {
      // Follow the speech: each word types out while it is spoken.
      const words = s.words;
      let chars = 0;
      for (let i = 0; i < words.length; i++) {
        const len = words[i].text.length + (i ? 1 : 0);
        const w = words[i];
        if (t >= w.end) chars += len;
        else {
          if (t > w.start) chars += Math.floor((len * (t - w.start)) / Math.max(0.01, w.end - w.start));
          break;
        }
      }
      return { chars: Math.min(letters, chars) };
    }
    return { chars: Math.min(letters, Math.floor((letters * Math.max(0, t)) / typeDuration(s, c.duration))) };
  }
  const times = wordTimes(s, c.duration);
  let i = -1;
  while (i + 1 < times.length && times[i + 1].start <= t) i++;
  return kind === "highlight" ? { active: i } : { shown: i + 1 };
}

const same = (a: TextState | null, b: TextState | null) => a?.chars === b?.chars && a?.active === b?.active && a?.shown === b?.shown;

/** Every moment the text changes, with what it shows from then on; one entry at 0 at least. Used by export. */
export function stateChanges(c: Clip, fps: number): { at: number; state: TextState | null }[] {
  const out: { at: number; state: TextState | null }[] = [{ at: 0, state: stateAt(c, 0) }];
  if (!c.text?.anim?.words) return out;
  const frames = Math.ceil(c.duration * fps);
  for (let f = 1; f < frames; f++) {
    const at = f / fps;
    const st = stateAt(c, at);
    if (!same(st, out[out.length - 1].state)) out.push({ at, state: st });
  }
  return out;
}
