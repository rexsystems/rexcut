// Writes dist/latest.json, the file installed copies of RexCut read to find a new version:
//   node scripts/latest-json.mjs 0.3.0 dist
// Only files with a signature next to them are listed. Without any, nothing is written.
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

const [version, dir] = process.argv.slice(2);
const files = readdirSync(dir, { recursive: true }).map((f) => join(dir, String(f)));

// The first pattern of each system is also what a copy of unknown origin gets.
const KINDS = [
  ["linux-x86_64", "appimage", /\.AppImage$/],
  ["linux-x86_64", "deb", /\.deb$/],
  ["linux-x86_64", "rpm", /\.rpm$/],
  ["windows-x86_64", "nsis", /-setup\.exe$/],
  ["windows-x86_64", "msi", /\.msi$/],
  ["darwin-aarch64", "app", /\.app\.tar\.gz$/],
];

const platforms = {};
for (const [system, kind, pattern] of KINDS) {
  const file = files.find((f) => pattern.test(f) && existsSync(`${f}.sig`));
  if (!file) continue;
  const entry = {
    signature: readFileSync(`${file}.sig`, "utf8").trim(),
    url: `https://github.com/rexsystems/rexcut/releases/download/v${version}/${encodeURIComponent(basename(file))}`,
  };
  platforms[`${system}-${kind}`] = entry;
  platforms[system] ??= entry;
}

if (!Object.keys(platforms).length) {
  console.log("No signed files, so no latest.json.");
  process.exit(0);
}
const section = readFileSync("CHANGELOG.md", "utf8").split(/^## /m).find((s) => s.startsWith(`${version}\n`));
const notes = section?.slice(version.length).trim() ?? "";
writeFileSync(join(dir, "latest.json"), JSON.stringify({ version, notes, pub_date: new Date().toISOString(), platforms }, null, 2));
console.log(`latest.json lists ${Object.keys(platforms).join(", ")}`);
