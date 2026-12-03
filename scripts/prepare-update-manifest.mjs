#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import {
  stripReleaseFooter,
  truncateNotes,
} from "./generate-release-notes.mjs";

const [manifestPath, assetsPath, repository, tag, ...rest] =
  process.argv.slice(2);

function parseFlags(args) {
  const flags = {};
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (!flag.startsWith("--")) continue;
    const value = args[i + 1] ?? "";
    flags[flag.slice(2)] = value;
    i++;
  }
  return flags;
}

const flags = parseFlags(rest);
const assets = JSON.parse(readFileSync(assetsPath, "utf8"));
const version = tag.slice(1);
const baseUrl = `https://github.com/${repository}/releases/download/${tag}/`;
const available = new Set(
  assets
    .filter(({ state, size }) => state === "uploaded" && size > 0)
    .map(({ name }) => name),
);
const targets = [
  ["linux-x86_64", "appimage", ["amd64.AppImage"]],
  ["windows-x86_64", "nsis", ["x64-setup.exe"]],
  ["windows-aarch64", "nsis", ["arm64-setup.exe", "aarch64-setup.exe"]],
];

const platforms = {};
for (const [platform, bundle, suffixes] of targets) {
  const matches = [...available].filter((name) =>
    suffixes.some((suffix) => name.endsWith(`_${version}_${suffix}`)),
  );
  if (matches.length !== 1) {
    throw new Error(
      `Expected one ${bundle} asset for ${platform}, found ${matches.length}`,
    );
  }
  const [name] = matches;
  const signatureName = `${name}.sig`;
  if (!available.has(signatureName) || basename(name) !== name) {
    throw new Error(`Missing signed release asset for ${platform}`);
  }
  const signature = readFileSync(
    join(dirname(manifestPath), signatureName),
    "utf8",
  ).trim();
  if (!signature) throw new Error(`Empty signature for ${platform}`);

  if (bundle === "nsis") {
    for (const extension of ["exe", "exe.sig", "zip", "sha256"]) {
      const portable = `SPM-SelfTest-${version}-${platform}.${extension}`;
      if (!available.has(portable))
        throw new Error(`Missing portable asset ${portable}`);
    }
    const portableExe = `SPM-SelfTest-${version}-${platform}.exe`;
    const portableSig = readFileSync(
      join(dirname(manifestPath), `${portableExe}.sig`),
      "utf8",
    ).trim();
    if (!portableSig)
      throw new Error(`Empty portable signature for ${platform}`);
    platforms[`${platform}-portable`] = {
      url: `${baseUrl}${encodeURIComponent(portableExe)}`,
      signature: portableSig,
    };
  }

  const entry = { url: `${baseUrl}${encodeURIComponent(name)}`, signature };
  platforms[platform] = entry;
  platforms[`${platform}-${bundle}`] = entry;
}

const rawNotes = flags["notes-file"]
  ? stripReleaseFooter(readFileSync(flags["notes-file"], "utf8"))
  : "";
const notes = rawNotes ? truncateNotes(rawNotes) : `SPM Self-Test ${tag}`;

const manifest = {
  version,
  notes,
  pub_date: new Date().toISOString(),
  release_url: `https://github.com/${repository}/releases/tag/${tag}`,
  ...(flags["git-sha"] ? { git_sha: flags["git-sha"] } : {}),
  ...(flags["git-rev"] ? { git_rev: flags["git-rev"] } : {}),
  ...(flags["promoted-from"] ? { promoted_from: flags["promoted-from"] } : {}),
  ...(flags["promoted-from-sha"]
    ? { promoted_from_sha: flags["promoted-from-sha"] }
    : {}),
  platforms,
};
writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
