import assert from "node:assert/strict";
import { test } from "node:test";
import { useStore } from "./store";
import type { Media } from "./types";

const media = (id: string): Media => ({ id, path: `/${id}.mp4`, name: `${id}.mp4`, kind: "video", duration: 4, width: 1920, height: 1080, fps: 30, hasAudio: true, size: 1, proxy: "none" });
const thumbs = { url: "thumbs.jpg", count: 2, tileWidth: 128, tileHeight: 72 };
const waveform = { peaksPerSecond: 50, peaks: [1, 2, 3] };

test("thumbnails and waveform that arrive before the file are kept for it", () => {
  const s = useStore.getState();
  s.patchMedia({ id: "a", thumbs });
  s.patchMedia({ id: "a", waveform });
  assert.equal(useStore.getState().media.a, undefined);
  s.addMedia([media("a")]);
  assert.deepEqual(useStore.getState().media.a.thumbs, thumbs);
  assert.deepEqual(useStore.getState().media.a.waveform, waveform);
});

test("updates after the file is known apply straight away", () => {
  const s = useStore.getState();
  s.addMedia([media("b")]);
  assert.equal(useStore.getState().media.b.thumbs, undefined);
  s.patchMedia({ id: "b", thumbs });
  assert.deepEqual(useStore.getState().media.b.thumbs, thumbs);
});
