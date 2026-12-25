#!/usr/bin/env node
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import {
  stripReleaseFooter,
  truncateNotes,
} from "./generate-release-notes.mjs";

const [manifestPath, assetsPath, repository, tag, ...rest] =
  process.argv.slice(2);

if (!manifestPath || !assetsPath || !repository || !tag) {
  console.error(
    "Usage: node scripts/prepare-update-manifest.mjs <manifest-path> <assets-json> <owner/repo> <v-tag> [--notes-file <path>] [--git-sha <sha>] [--git-rev <rev>] [--promoted-from <ver>] [--promoted-from-sha <sha>]",
  );
  process.exit(1);
}
if (!tag.startsWith("v") || tag.length < 2) {
  console.error(
    `Invalid release tag "${tag}": expected a leading "v" (e.g. v0.1.0).`,
  );
  process.exit(1);
}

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

function assetMetadata(asset) {
  const meta = {};
  if (typeof asset?.size === "number" && asset.size > 0) {
    meta.size = asset.size;
  }
  if (typeof asset?.digest === "string" && asset.digest.trim()) {
    const digest = asset.digest.trim();
    const match = digest.match(/^sha256:([0-9a-fA-F]{64})$/);
    meta.sha256 = match ? match[1].toLowerCase() : digest;
  }
  return meta;
}

function verifySha256File(dir, sha256Name, binaryName) {
  const sha256Path = join(dir, sha256Name);
  if (!existsSync(sha256Path)) return null;
  const raw = readFileSync(sha256Path, "utf8").trim();
  const match = raw.match(/^([0-9a-fA-F]{64})(?:\s+\*?(.+))?$/);
  if (!match) {
    throw new Error(`Malformed sha256 checksum file: ${sha256Name}`);
  }
  const expectedHash = match[1].toLowerCase();
  const listedName = match[2]?.trim();
  if (listedName && listedName !== binaryName) {
    throw new Error(
      `Checksum file ${sha256Name} references "${listedName}", expected "${binaryName}"`,
    );
  }
  const binaryPath = join(dir, binaryName);
  if (existsSync(binaryPath)) {
    const actualHash = createHash("sha256")
      .update(readFileSync(binaryPath))
      .digest("hex");
    if (actualHash !== expectedHash) {
      throw new Error(
        `SHA-256 mismatch for ${binaryName}: expected ${expectedHash}, got ${actualHash}`,
      );
    }
  }
  return expectedHash;
}

const flags = parseFlags(rest);
const assets = JSON.parse(readFileSync(assetsPath, "utf8"));
const version = tag.slice(1);
const manifestDir = dirname(manifestPath);
const baseUrl = `https://github.com/${repository}/releases/download/${tag}/`;
const assetByName = new Map(
  assets
    .filter(({ state, size }) => state === "uploaded" && size > 0)
    .map((asset) => [asset.name, asset]),
);
const available = new Set(assetByName.keys());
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
    join(manifestDir, signatureName),
    "utf8",
  ).trim();
  if (!signature) throw new Error(`Empty signature for ${platform}`);

  if (bundle === "nsis") {
    for (const extension of ["exe", "exe.sig", "zip", "sha256"]) {
      const portable = `SPM-SelfTest-${version}-${platform}.${extension}`;
      if (!available.has(portable))
        throw new Error(`Missing portable asset ${portable}`);
    }
    const portableBase = `SPM-SelfTest-${version}-${platform}`;
    const portableExe = `${portableBase}.exe`;
    const portableZip = `${portableBase}.zip`;
    const portableSha256 = `${portableBase}.sha256`;
    verifySha256File(manifestDir, portableSha256, portableZip);
    const portableSig = readFileSync(
      join(manifestDir, `${portableExe}.sig`),
      "utf8",
    ).trim();
    if (!portableSig)
      throw new Error(`Empty portable signature for ${platform}`);
    platforms[`${platform}-portable`] = {
      url: `${baseUrl}${encodeURIComponent(portableExe)}`,
      signature: portableSig,
      ...assetMetadata(assetByName.get(portableExe)),
    };
  }

  const entry = {
    url: `${baseUrl}${encodeURIComponent(name)}`,
    signature,
    ...assetMetadata(assetByName.get(name)),
  };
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
