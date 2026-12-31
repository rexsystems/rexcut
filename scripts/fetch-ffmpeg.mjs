#!/usr/bin/env node
// Downloads a static FFmpeg + FFprobe for one target and puts them where the
// installer build expects its sidecars: src-tauri/binaries/rexcut-ffmpeg-<triple>.
//
//   node scripts/fetch-ffmpeg.mjs                 # for this machine
//   node scripts/fetch-ffmpeg.mjs --target aarch64-apple-darwin
//   FFMPEG_URL=… FFPROBE_URL=… node scripts/fetch-ffmpeg.mjs   # use your own build
//
// The sidecars are called rexcut-ffmpeg / rexcut-ffprobe so a Linux package never
// clashes with the distribution's own /usr/bin/ffmpeg.
//
// Sources (GPL builds, so H.264/H.265 encoders and the hardware encoders are included):
// - Windows and Linux: https://github.com/BtbN/FFmpeg-Builds (newest release branch), checked
//   against the release's checksums.sha256.
// - macOS: https://ffmpeg.martin-riedl.de (release builds for arm64 and x86_64).

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(root, "src-tauri", "binaries");

function arg(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function hostTriple() {
  const out = execFileSync("rustc", ["-vV"], { encoding: "utf8" });
  const line = out.split("\n").find((l) => l.startsWith("host:"));
  if (!line) throw new Error("could not read the host target from `rustc -vV`");
  return line.slice(5).trim();
}

const triple = arg("--target") ?? process.env.TAURI_ENV_TARGET_TRIPLE ?? hostTriple();
const windows = triple.includes("windows");
const ext = windows ? ".exe" : "";
const dest = (name) => join(outDir, `rexcut-${name}-${triple}${ext}`);

if (!process.argv.includes("--force") && existsSync(dest("ffmpeg")) && existsSync(dest("ffprobe"))) {
  console.log(`FFmpeg for ${triple} is already in ${outDir} (use --force to download again)`);
  process.exit(0);
}

const BTBN_PLATFORM = {
  "x86_64-pc-windows-msvc": "win64",
  "aarch64-pc-windows-msvc": "winarm64",
  "x86_64-unknown-linux-gnu": "linux64",
  "aarch64-unknown-linux-gnu": "linuxarm64",
};
const MAC_ARCH = { "aarch64-apple-darwin": "arm64", "x86_64-apple-darwin": "amd64" };

const headers = { "User-Agent": "rexcut-build" };
if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;

async function get(url, as = "buffer") {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { headers: url.includes("github.com") ? headers : { "User-Agent": "rexcut-build" }, redirect: "follow" });
      if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
      return as === "json" ? await res.json() : as === "text" ? await res.text() : Buffer.from(await res.arrayBuffer());
    } catch (e) {
      if (attempt >= 3) throw new Error(`download failed: ${url}: ${e.message}`);
      await new Promise((r) => setTimeout(r, 2000 * attempt));
    }
  }
}

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

function extract(archive, into) {
  mkdirSync(into, { recursive: true });
  if (archive.endsWith(".zip") && process.platform !== "win32") execFileSync("unzip", ["-q", "-o", archive, "-d", into]);
  else {
    // In Git Bash, plain "tar" is GNU tar, which takes "C:" for another computer and can't open zips. Windows has its own.
    const tar = process.platform === "win32" ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar";
    execFileSync(tar, ["-xf", archive, "-C", into]);
  }
}

/** Finds a file by name anywhere under `dir`. */
function findFile(dir, name) {
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    if (statSync(p).isDirectory()) {
      const hit = findFile(p, name);
      if (hit) return hit;
    } else if (entry === name) return p;
  }
  return null;
}

/** Newest release branch build (for example n8.0) for a platform, with its published checksum. */
async function btbnAsset(platform) {
  const rel = await get("https://api.github.com/repos/BtbN/FFmpeg-Builds/releases/latest", "json");
  const re = new RegExp(`^ffmpeg-n(\\d+)\\.(\\d+)-latest-${platform}-gpl-\\d+\\.\\d+\\.(zip|tar\\.xz)$`);
  const candidates = rel.assets
    .map((a) => ({ a, m: a.name.match(re) }))
    .filter((x) => x.m)
    .sort((x, y) => +y.m[1] - +x.m[1] || +y.m[2] - +x.m[2]);
  if (!candidates.length) throw new Error(`no FFmpeg build for ${platform} in the latest BtbN release`);
  const asset = candidates[0].a;
  const sums = rel.assets.find((a) => a.name === "checksums.sha256");
  let expected = null;
  if (sums) {
    const text = await get(sums.browser_download_url, "text");
    expected = text.split("\n").map((l) => l.trim().split(/\s+/)).find((p) => p[1]?.replace(/^\*/, "") === asset.name)?.[0] ?? null;
  }
  return { url: asset.browser_download_url, name: asset.name, expected };
}

async function download(url, name, expected) {
  console.log(`Downloading ${url}`);
  const buf = await get(url);
  if (expected) {
    const got = sha256(buf);
    if (got !== expected.toLowerCase()) throw new Error(`checksum mismatch for ${name}: expected ${expected}, got ${got}`);
    console.log(`  checksum ok (${got.slice(0, 16)}…)`);
  } else {
    console.log(`  no published checksum; sha256 ${sha256(buf)}`);
  }
  return buf;
}

async function main() {
  const work = join(tmpdir(), `rexcut-ffmpeg-${process.pid}`);
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });
  mkdirSync(outDir, { recursive: true });
  const archives = [];

  if (process.env.FFMPEG_URL) {
    for (const [key, url] of [["ffmpeg", process.env.FFMPEG_URL], ["ffprobe", process.env.FFPROBE_URL]]) {
      if (!url) continue;
      const name = url.split("/").pop().split("?")[0] || key;
      archives.push({ name, buf: await download(url, name, process.env[`${key.toUpperCase()}_SHA256`]) });
    }
  } else if (BTBN_PLATFORM[triple]) {
    const a = await btbnAsset(BTBN_PLATFORM[triple]);
    archives.push({ name: a.name, buf: await download(a.url, a.name, a.expected) });
  } else if (MAC_ARCH[triple]) {
    const base = `https://ffmpeg.martin-riedl.de/redirect/latest/macos/${MAC_ARCH[triple]}/release`;
    for (const tool of ["ffmpeg", "ffprobe"]) {
      let expected = null;
      try {
        expected = (await get(`${base}/${tool}.zip.sha256`, "text")).trim().split(/\s+/)[0];
      } catch {
        /* checksum file is optional */
      }
      archives.push({ name: `${tool}.zip`, buf: await download(`${base}/${tool}.zip`, `${tool}.zip`, expected) });
    }
  } else {
    throw new Error(`no FFmpeg download is set up for ${triple}; set FFMPEG_URL (and FFPROBE_URL if separate)`);
  }

  for (const [i, a] of archives.entries()) {
    const file = join(work, a.name);
    writeFileSync(file, a.buf);
    if (/\.(zip|tar\.xz|tar\.gz|tgz|7z)$/.test(a.name)) extract(file, join(work, `x${i}`));
    else {
      mkdirSync(join(work, `x${i}`), { recursive: true });
      copyFileSync(file, join(work, `x${i}`, a.name));
    }
  }

  for (const tool of ["ffmpeg", "ffprobe"]) {
    const found = findFile(work, tool + ext);
    if (!found) throw new Error(`${tool}${ext} was not in the download`);
    copyFileSync(found, dest(tool));
    if (!windows) chmodSync(dest(tool), 0o755);
    console.log(`  → ${dest(tool)}`);
  }
  const license = findFile(work, "LICENSE.txt") ?? findFile(work, "LICENSE");
  if (license) copyFileSync(license, join(outDir, "FFMPEG-LICENSE.txt"));
  else writeFileSync(join(outDir, "FFMPEG-LICENSE.txt"), "FFmpeg is licensed under the GNU GPL v3 for this build. Source: https://ffmpeg.org/download.html\n");
  rmSync(work, { recursive: true, force: true });

  // Quick sanity check when the binary runs on this machine.
  if (triple === hostTriple()) {
    const v = execFileSync(dest("ffmpeg"), ["-hide_banner", "-version"], { encoding: "utf8" }).split("\n")[0];
    console.log(`  ${v}`);
  }
}

main().catch((e) => {
  console.error(e.message ?? e);
  process.exit(1);
});
