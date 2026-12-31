import assert from "node:assert/strict";
import { test } from "node:test";
import { hexToHsv, hsvToHex, parseHex, toHex } from "./color";

test("hex to HSV and back keeps every color", () => {
  for (const c of ["#000000", "#ffffff", "#ff6b3d", "#1f5e52", "#8c7cf0", "#00ff00", "#0000ff", "#ff00ff", "#7f7f7f", "#010203"]) {
    assert.equal(hsvToHex(hexToHsv(c)), c);
  }
});

test("hue 360 is the same red as hue 0", () => {
  assert.equal(hsvToHex({ h: 360, s: 1, v: 1 }), "#ff0000");
});

test("typed colors", () => {
  assert.equal(parseHex(" FF6B3D "), "#ff6b3d");
  assert.equal(parseHex("#abc"), "#aabbcc");
  assert.equal(parseHex("orange"), null);
  assert.equal(parseHex("#12345"), null);
});

test("stored colors", () => {
  assert.equal(toHex("rgba(0,0,0,0.6)"), "#000000");
  assert.equal(toHex("rgb(255, 107, 61)"), "#ff6b3d");
});
