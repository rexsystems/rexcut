import assert from "node:assert/strict";
import { test } from "node:test";
import type { Clip, Media, Project } from "../types";
import { duckGain, duckSteps, DUCKED, mixPeak } from "./duck";
import { freezeFrame, trimClip } from "./edit";
import { grade, hasLook, keyAlpha, lookOf, LUT_SIZE, parseCube, sampleLut, toCube } from "./look";
import { partsOf, RAMPS, rampValues, setEnd, sourceAt } from "./retime";
import { parseSubtitles, toSrt } from "./srt";
import { baseClip, clipEnd, maxDuration, newProject, newTrack, splitClip } from "./timeline";

const close = (a: number, b: number, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol, `${a} is not close to ${b}`);
const media = (duration: number, peaks?: number[]): Media => ({ id: "m", path: "/m.mp4", name: "m", kind: "video", duration, width: 1920, height: 1080, fps: 30, hasAudio: true, size: 1, proxy: "none", ...(peaks ? { waveform: { peaksPerSecond: 50, peaks } } : {}) });
const video = (start: number, duration: number, extra: Partial<Clip> = {}): Clip => ({ ...baseClip("video", start, duration), mediaId: "m", ...extra });
const ramped = (id: string, extra: Partial<Clip> = {}) => video(0, 8, { inPoint: 3, speed: 1.5, ramp: rampValues(RAMPS.find((r) => r.id === id)!), ...extra });

test("a ramp uses the same footage as its average speed", () => {
  for (const r of RAMPS) {
    const c = ramped(r.id);
    close(sourceAt(c, 0), 3);
    close(sourceAt(c, 8), 3 + 8 * 1.5, 1e-3);
    const parts = partsOf(c);
    for (let i = 1; i < parts.length; i++) close(parts[i].inPoint, parts[i - 1].inPoint + parts[i - 1].duration * parts[i - 1].speed);
  }
  assert.ok(partsOf(ramped("up"))[0].speed < partsOf(ramped("up"))[15].speed);
});

test("cutting a ramped clip shows the same frames on both sides", () => {
  const c = ramped("bullet");
  const [a, b] = splitClip(c, 5)!;
  for (const t of [0, 2.5, 5]) close(sourceAt(a, t), sourceAt(c, t), 0.02);
  for (const t of [5, 6.2, 8]) close(sourceAt(b, t - 5), sourceAt(c, t), 0.02);
});

test("trimming the end of a ramped clip leaves the start alone", () => {
  const c = ramped("up");
  const before = sourceAt(c, 3);
  setEnd(c, 6);
  close(sourceAt(c, 3), before, 0.03);
});

test("a ramped clip can grow to the end of its footage and no further", () => {
  const c = ramped("up");
  const m = media(20);
  const p = newProject();
  p.tracks[0].clips = [c];
  trimClip(p, c.id, "end", 100, { m });
  close(sourceAt(c, c.duration), 20, 0.02);
});

test("freeze frame holds the right moment and pushes the rest", () => {
  const p = newProject();
  const c = video(0, 10, { inPoint: 2, speed: 2 });
  p.tracks[0].clips = [c, video(10, 4)];
  const id = freezeFrame(p, c.id, 4, 30, { m: media(60) })!;
  const [a, still, b, next] = p.tracks[0].clips;
  assert.equal(still.id, id);
  assert.deepEqual([a.start, still.start, b.start, next.start], [0, 4, 6, 12]);
  close(still.inPoint, 10);
  close(b.inPoint, 10);
  close(sourceAt(still, 1.7), 10);
  assert.ok(maxDuration(still, media(60)) > 1000);
});

test("freeze frame on a free track moves later clips", () => {
  const p = newProject();
  const t = newTrack("visual");
  p.tracks.unshift(t);
  t.clips = [video(1, 4), video(5, 2)];
  freezeFrame(p, t.clips[0].id, 3, 30, { m: media(60) });
  assert.deepEqual(t.clips.map((c) => [c.start, clipEnd(c)]), [[1, 3], [3, 5], [5, 7], [7, 9]]);
});

test("a plain clip has no look and a plain grade changes nothing", () => {
  const c = video(0, 1);
  assert.equal(hasLook(c), false);
  assert.equal(lookOf(c, {}), null);
  for (const v of [[0, 0, 0], [1, 1, 1], [0.2, 0.5, 0.8]] as [number, number, number][]) grade(c, undefined, ...v).forEach((x, i) => close(x, v[i]));
});

test("tone and white balance go the way their names say", () => {
  const g = (extra: Partial<Clip>, v = 0.3) => grade(video(0, 1, extra), undefined, v, v, v);
  assert.ok(g({ shadows: 1 })[0] > 0.4 && g({ shadows: -1 })[0] < 0.2);
  assert.ok(g({ highlights: 1 }, 0.7)[0] > 0.8);
  close(g({ shadows: 1, highlights: 1 }, 0)[0], 0);
  close(g({ shadows: 1, highlights: 1 }, 1)[0], 1);
  const [r, , b] = g({ temperature: 1 });
  assert.ok(r > b);
  // Brightness never runs backwards, whatever the sliders say.
  for (const s of [-1, 1]) for (const h of [-1, 1]) for (let i = 0, last = -1; i <= 100; i++) {
    const y = g({ shadows: s, highlights: h }, i / 100)[0];
    assert.ok(y >= last - 1e-9);
    last = y;
  }
});

test("green screen drops the screen and keeps skin", () => {
  const k = { color: "#00b140", range: 0.3, soft: 0.2, spill: 0.5 };
  close(keyAlpha(k, 0, 0.69, 0.25), 0);
  close(keyAlpha(k, 0.85, 0.65, 0.55), 1);
  close(keyAlpha(k, 0.02, 0.02, 0.02), 1, 0.25);
});

test(".cube files survive a round trip", () => {
  const look = lookOf(video(0, 1, { contrast: 1.3, saturation: 0.5 }), {})!;
  const back = parseCube(`TITLE "x"\n# note\n${toCube(look, "color")}`);
  assert.equal(back.size, LUT_SIZE);
  const [r, g, b] = sampleLut(back, 0.25, 0.5, 0.75);
  const want = grade(video(0, 1, { contrast: 1.3, saturation: 0.5 }), undefined, 0.25, 0.5, 0.75);
  [r, g, b].forEach((v, i) => close(v, want[i], 2e-3));
  assert.throws(() => parseCube("LUT_3D_SIZE 3\n0 0 0\n"), /incomplete/);
  assert.throws(() => parseCube("hello"), /not a 3D LUT/);
});

function duckProject(): { p: Project; media: Record<string, Media> } {
  const p = newProject();
  // Loud from 2 s to 4 s.
  const voice = { ...media(8, Array.from({ length: 400 }, (_, i) => (i >= 100 && i < 200 ? 200 : 0))), id: "v" };
  const music = { ...media(8, Array(400).fill(180)), id: "s", kind: "audio" as const };
  p.tracks[0].clips = [video(0, 8, { mediaId: "v" })];
  p.tracks[1].clips = [{ ...baseClip("audio", 0, 8), mediaId: "s" }];
  p.tracks[1].duck = true;
  return { p, media: { v: voice, s: music } };
}

test("music goes down for the voice and comes back", () => {
  const { p, media: m } = duckProject();
  const at = (t: number) => duckGain(p, m, p.tracks[1], t);
  close(at(1), 1, 0.01);
  close(at(3), DUCKED, 0.01);
  close(at(1.99), DUCKED, 0.05);
  close(at(7), 1, 0.01);
  close(duckGain(p, m, p.tracks[0], 3), 1);
  const steps = duckSteps(p, m, p.tracks[1], p.tracks[1].clips[0]);
  assert.equal(steps[0][1], 1);
  close(Math.min(...steps.map((s) => s[1])), DUCKED, 0.01);
  assert.ok(mixPeak(p, m, 3) > 0.6 && mixPeak(p, m, 7) < 0.6);
});

test("subtitles are written and read back", () => {
  const cues = [
    { start: 0.5, end: 2, text: "Hello" },
    { start: 3661.25, end: 3663, text: "Two\nlines" },
  ];
  const srt = toSrt(cues);
  assert.ok(srt.includes("01:01:01,250 --> 01:01:03,000"));
  assert.deepEqual(parseSubtitles(srt), cues);
  const vtt = "WEBVTT\r\n\r\nintro\r\n00:01.000 --> 00:02.500 align:start\r\n<i>Șase</i> &amp; țară\r\n";
  assert.deepEqual(parseSubtitles(vtt), [{ start: 1, end: 2.5, text: "Șase & țară" }]);
});
