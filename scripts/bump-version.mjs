// Sets the app version everywhere it is written: pnpm bump 0.3.0
// Pushing that to main publishes the release (see .github/workflows/release.yml).
import { readFileSync, writeFileSync } from "node:fs";

const version = process.argv[2];
if (!/^\d+\.\d+\.\d+$/.test(version ?? "")) {
  console.error("Usage: pnpm bump <major.minor.patch>");
  process.exit(1);
}

function edit(path, from, to) {
  const text = readFileSync(path, "utf8");
  const next = text.replace(from, to);
  if (next === text && !text.includes(to)) throw new Error(`No version found in ${path}`);
  writeFileSync(path, next);
}

edit("package.json", /"version": "[^"]+"/, `"version": "${version}"`);
edit("src-tauri/tauri.conf.json", /"version": "[^"]+"/, `"version": "${version}"`);
edit("src-tauri/Cargo.toml", /^version = "[^"]+"/m, `version = "${version}"`);
edit("src-tauri/Cargo.lock", /(name = "rexcut"\nversion = )"[^"]+"/, `$1"${version}"`);

const log = readFileSync("CHANGELOG.md", "utf8");
if (!log.includes(`\n## ${version}\n`)) {
  console.log(`Add a "## ${version}" section to CHANGELOG.md for the release notes.`);
}
console.log(`Version is now ${version}. Push to main to release it.`);
