import { test } from "node:test";
import assert from "node:assert/strict";
import type { Clip, Media, Project, Track } from "../types";
import { baseClip, clipEnd, newProject, newTrack } from "./timeline";
import {
  addMarker,
  addTrack,
  audible,
  cleanRange,
  clipsAfter,
  clipsAt,
  clipsInBox,
  closeAllGaps,
  closeGap,
  cropProject,
  deleteTrack,
  gapAt,
  insertOnMain,
  linkClips,
  markerNear,
  moveClips,
  moveTrack,
  overwriteRange,
  rippleDelete,
  rollEdit,
  setClipSpeed,
  slideClip,
  slipClip,
  snapPoints,
  spanOf,
  splitClipsAt,
  trimClip,
  unlinkClips,
  withLinked,
} from "./edit";

const near = (a: number, b: number, msg?: string) => assert.ok(Math.abs(a - b) < 1e-6, `${msg ?? ""} expected ${b}, got ${a}`);

function media(id: string, duration: number): Media {
  return { id, path: `/${id}.mp4`, name: id, kind: "video", duration, width: 1920, height: 1080, fps: 30, hasAudio: true, size: 1, proxy: "none" };
}

function clip(id: string, start: number, duration: number, inPoint = 0, mediaId = "m"): Clip {
  return { ...baseClip("video", start, duration), id, inPoint, mediaId };
}

const MEDIA = { m: media("m", 100) };

/** A project with an empty main track and one free overlay track holding the given clips. */
function withOverlay(...clips: Clip[]): { p: Project; t: Track } {
  const p = newProject();
  const t = newTrack("visual");
  t.clips = clips;
  p.tracks.unshift(t);
  return { p, t };
}

const starts = (t: Track) => t.clips.map((c) => +c.start.toFixed(6));
const ids = (t: Track) => t.clips.map((c) => c.id);

test("ripple delete closes the space on a free track", () => {
  const { p, t } = withOverlay(clip("a", 0, 2), clip("b", 2, 3), clip("c", 6, 1), clip("d", 8, 1));
  rippleDelete(p, ["b", "d"]);
  assert.deepEqual(ids(t), ["a", "c"]);
  assert.deepEqual(starts(t), [0, 3]);
});

test("gaps: found, closed one at a time, or all at once", () => {
  const { t } = withOverlay(clip("a", 1, 2), clip("b", 5, 1), clip("c", 7, 1));
  assert.deepEqual(gapAt(t, 4), { start: 3, end: 5 });
  assert.equal(gapAt(t, 1.5), null);
  assert.equal(gapAt(t, 20), null);
  assert.ok(closeGap(t, 4));
  assert.deepEqual(starts(t), [1, 3, 5]);
  closeAllGaps(t);
  assert.deepEqual(starts(t), [0, 2, 3]);
});

test("plain trims stop at the neighbours, ripple trims move what comes after", () => {
  const { p, t } = withOverlay(clip("a", 0, 2, 5), clip("b", 3, 2, 5), clip("c", 6, 1));
  // End of a can grow only up to b.
  near(trimClip(p, "a", "end", 5, MEDIA), 1);
  near(clipEnd(t.clips[0]), 3);
  // Start of b can't go back past a.
  near(trimClip(p, "b", "start", -2, MEDIA), 0);
  // Ripple: b's end grows by 1 and c moves 1 later.
  near(trimClip(p, "b", "end", 1, MEDIA, true), 1);
  assert.deepEqual(starts(t), [0, 3, 7]);
  // Ripple start: b keeps its place, loses its first second, c moves back.
  near(trimClip(p, "b", "start", 1, MEDIA, true), 1);
  const b = t.clips[1];
  near(b.start, 3);
  near(b.duration, 2);
  near(b.inPoint, 6);
  near(t.clips[2].start, 6);
});

test("trims respect the source: a clip can't run past the start or end of its footage", () => {
  const { p, t } = withOverlay(clip("a", 10, 2, 1));
  near(trimClip(p, "a", "start", -5, MEDIA), -1);
  near(t.clips[0].inPoint, 0);
  near(trimClip(p, "a", "end", 500, MEDIA), 97);
  near(t.clips[0].duration, 100);
});

test("roll moves the cut between two touching clips and nothing else", () => {
  const { p, t } = withOverlay(clip("a", 0, 2, 0), clip("b", 2, 2, 5), clip("c", 4, 1));
  near(rollEdit(p, "a", 0.5, MEDIA), 0.5);
  near(t.clips[0].duration, 2.5);
  near(t.clips[1].start, 2.5);
  near(t.clips[1].duration, 1.5);
  near(t.clips[1].inPoint, 5.5);
  near(t.clips[2].start, 4);
  // b has only 5.5 s of footage before it, and a can't go below the minimum length.
  near(rollEdit(p, "a", -10, MEDIA), -2.4);
});

test("slip changes the footage, not the place", () => {
  const { p, t } = withOverlay(clip("a", 3, 2, 10));
  near(slipClip(p, "a", 1, MEDIA), 1);
  near(t.clips[0].inPoint, 9);
  near(t.clips[0].start, 3);
  slipClip(p, "a", 50, MEDIA);
  near(t.clips[0].inPoint, 0);
  slipClip(p, "a", -500, MEDIA);
  near(t.clips[0].inPoint, 98);
});

test("slide moves a clip between neighbours that give and take", () => {
  const { p, t } = withOverlay(clip("a", 0, 2, 0), clip("b", 2, 2, 20), clip("c", 4, 2, 5));
  near(slideClip(p, "b", 0.5, MEDIA), 0.5);
  near(t.clips[0].duration, 2.5);
  near(t.clips[1].start, 2.5);
  near(t.clips[1].inPoint, 20);
  near(t.clips[2].start, 4.5);
  near(t.clips[2].duration, 1.5);
  near(t.clips[2].inPoint, 5.5);
  // Total length of the track stays the same.
  near(clipEnd(t.clips[2]), 6);
});

test("moving a group keeps the spacing and pushes what it lands on", () => {
  const { p, t } = withOverlay(clip("a", 0, 1), clip("b", 2, 1), clip("c", 6, 2));
  const r = moveClips(p, ["a", "b"], 4.5, {});
  near(r.dt, 4.5);
  // b lands on c, so c moves to just after b.
  assert.deepEqual(ids(t), ["a", "b", "c"]);
  assert.deepEqual(starts(t), [4.5, 6.5, 7.5]);
  // Nothing overlaps.
  const sorted = [...t.clips].sort((x, y) => x.start - y.start);
  for (let i = 1; i < sorted.length; i++) assert.ok(sorted[i].start >= clipEnd(sorted[i - 1]) - 1e-6);
});

test("moving can't go before zero and can overwrite instead of pushing", () => {
  const { p, t } = withOverlay(clip("a", 1, 1), clip("b", 3, 4, 0));
  near(moveClips(p, ["a"], -5).dt, -1);
  near(t.clips[0].start, 0);
  moveClips(p, ["a"], 4, { overwrite: true }); // a at 4..5 cuts b into 3..4 and 5..7
  const b = t.clips.filter((c) => c.id !== "a").sort((x, y) => x.start - y.start);
  assert.equal(b.length, 2);
  near(b[0].start, 3);
  near(b[0].duration, 1);
  near(b[1].start, 5);
  near(b[1].duration, 2);
  near(b[1].inPoint, 2);
});

test("moving to another row, and copying leaves the original", () => {
  const { p, t } = withOverlay(clip("a", 1, 1));
  const t2 = newTrack("visual");
  p.tracks.unshift(t2);
  moveClips(p, ["a"], 0, { trackDelta: -1 });
  assert.deepEqual(ids(t2), ["a"]);
  assert.equal(t.clips.length, 0);
  const r = moveClips(p, ["a"], 3, { copy: true });
  assert.equal(t2.clips.length, 2);
  assert.deepEqual(r.ids, ["a"]);
  assert.deepEqual(starts(t2), [1, 4]);
});

test("main-track clips stay put in a group move; insertOnMain puts one where it's dropped", () => {
  const p = newProject();
  const main = p.tracks.find((t) => t.main)!;
  main.clips = [clip("a", 0, 2), clip("b", 2, 2), clip("c", 4, 2)];
  assert.equal(moveClips(p, ["a"], 3).ids.length, 0);
  const c = main.clips.find((x) => x.id === "c")!;
  insertOnMain(main, c, 0.5);
  assert.deepEqual(ids(main), ["c", "a", "b"]);
  assert.deepEqual(starts(main), [0, 2, 4]);
});

test("overwriteRange splits a clip that covers the whole range", () => {
  const t = newTrack("visual");
  t.clips = [clip("x", 0, 10, 0)];
  overwriteRange(t, 3, 5, new Set());
  assert.equal(t.clips.length, 2);
  near(t.clips[0].duration, 3);
  near(t.clips[1].start, 5);
  near(t.clips[1].inPoint, 5);
});

test("linked clips are found together, split together and unlinked", () => {
  const { p, t } = withOverlay(clip("v", 0, 4));
  const a = newTrack("audio");
  a.clips = [{ ...clip("s", 0, 4), kind: "audio" }];
  p.tracks.push(a);
  assert.ok(linkClips(p, ["v", "s"]));
  assert.deepEqual(withLinked(p, ["v"]).sort(), ["s", "v"]);
  const right = splitClipsAt(p, ["v", "s"], 1);
  assert.equal(right.length, 2);
  const rv = t.clips[1];
  const rs = a.clips[1];
  assert.equal(rv.linkId, rs.linkId);
  assert.notEqual(rv.linkId, t.clips[0].linkId);
  assert.ok(unlinkClips(p, ["v"]));
  assert.deepEqual(withLinked(p, ["v"]), ["v"]);
});

test("locked tracks are left alone", () => {
  const { p, t } = withOverlay(clip("a", 0, 2));
  t.locked = true;
  assert.equal(trimClip(p, "a", "end", 1, MEDIA), 0);
  assert.deepEqual(clipsAt(p, 1), []);
  assert.deepEqual(splitClipsAt(p, ["a"], 1), []);
});

test("speed keeps the footage and stretches keyframes", () => {
  const { p, t } = withOverlay(clip("a", 0, 4, 0));
  t.clips[0].keyframes = { x: [{ t: 0, v: 0 }, { t: 4, v: 1 }] };
  setClipSpeed(p, "a", 2, MEDIA);
  near(t.clips[0].duration, 2);
  near(t.clips[0].keyframes!.x![1].t, 2);
});

test("markers: added in order, no doubles, found forwards and back", () => {
  const p = newProject();
  addMarker(p, 5);
  addMarker(p, 2);
  addMarker(p, 5);
  assert.deepEqual(p.markers!.map((m) => m.t), [2, 5]);
  assert.equal(markerNear(p, 2, 1)!.t, 5);
  assert.equal(markerNear(p, 5, -1)!.t, 2);
  assert.equal(markerNear(p, 5, 1), undefined);
});

test("crop keeps just the range, starting at 0", () => {
  const p = newProject();
  const main = p.tracks.find((t) => t.main)!;
  main.clips = [clip("a", 0, 4, 0), clip("b", 4, 4, 10)];
  main.clips[1].transition = { kind: "dissolve", duration: 0.5 };
  addMarker(p, 3);
  addMarker(p, 9);
  const out = cropProject(p, 2, 6);
  const m = out.tracks.find((t) => t.main)!;
  assert.equal(m.clips.length, 2);
  near(m.clips[0].start, 0);
  near(m.clips[0].duration, 2);
  near(m.clips[0].inPoint, 2);
  near(m.clips[1].start, 2);
  near(m.clips[1].duration, 2);
  near(m.clips[1].inPoint, 10);
  assert.ok(m.clips[1].transition);
  assert.deepEqual(out.markers!.map((x) => x.t), [1]);
  // The original is untouched.
  assert.equal(p.tracks.find((t) => t.main)!.clips.length, 2);
  near(p.tracks.find((t) => t.main)!.clips[0].duration, 4);
});

test("range is put in order and must be long enough", () => {
  assert.deepEqual(cleanRange({ start: 5, end: 2 }), { start: 2, end: 5 });
  assert.equal(cleanRange({ start: 1, end: 1.01 }), null);
});

test("tracks: add keeps an empty one, delete spares main, audio stays below pictures, solo", () => {
  const p = newProject();
  const v = addTrack(p, "visual");
  assert.ok(v.keep);
  const a = p.tracks.find((t) => t.kind === "audio")!;
  // Asking to put audio at the very top lands it at the first audio row instead.
  moveTrack(p, a.id, 0);
  assert.ok(p.tracks.findIndex((t) => t.id === a.id) > p.tracks.findIndex((t) => t.main));
  assert.equal(deleteTrack(p, p.tracks.find((t) => t.main)!.id), false);
  assert.ok(deleteTrack(p, v.id));
  const a2 = addTrack(p, "audio");
  assert.ok(audible(p, a));
  a2.solo = true;
  assert.equal(audible(p, a), false);
  assert.ok(audible(p, a2));
});

test("selection helpers", () => {
  const { p, t } = withOverlay(clip("a", 0, 2), clip("b", 3, 2), clip("c", 6, 2));
  assert.deepEqual(clipsInBox(p, 1, 3.5, new Set([t.id])), ["a", "b"]);
  assert.deepEqual(clipsAfter(p, 4, t.id), ["b", "c"]);
  assert.deepEqual(spanOf(p, ["a", "c"]), { start: 0, end: 8 });
  const pts = snapPoints(p, new Set(["a"]), 1.5);
  assert.ok(pts.includes(1.5) && pts.includes(3) && !pts.includes(2));
});

test("photos stretch to any length from either edge; video stays inside its footage", () => {
  const img: Media = { id: "img", path: "/img.png", name: "img", kind: "image", duration: 0, width: 800, height: 600, fps: 0, hasAudio: false, size: 1, proxy: "none" };
  const media = { ...MEDIA, img };
  const photo: Clip = { ...baseClip("image", 10, 5), id: "p", mediaId: "img" };
  const { p, t } = withOverlay(photo);
  // Far past a minute, on a free track.
  near(trimClip(p, "p", "end", 600, media), 600);
  near(t.clips[0].duration, 605);
  // The start edge goes back to the start of the timeline, never past it.
  near(trimClip(p, "p", "start", -50, media), -10);
  near(t.clips[0].start, 0);
  near(t.clips[0].duration, 615);
  near(t.clips[0].inPoint, 0, "a photo has no footage to move through");

  // On the magnetic main track too.
  const q = newProject();
  const main = q.tracks.find((x) => x.main)!;
  main.clips = [{ ...baseClip("image", 0, 5), id: "p2", mediaId: "img" }, clip("v", 5, 4)];
  near(trimClip(q, "p2", "end", 3600, media), 3600);
  near(main.clips[0].duration, 3605);
  // A 100 s video clip with 4 s showing only grows by what is left of its footage.
  near(trimClip(q, "v", "end", 500, media), 96);
});
