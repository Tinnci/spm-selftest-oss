#!/usr/bin/env node
import { readFileSync } from "node:fs";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
const readCargoVersion = (path) =>
  read(path).match(/^\[package\][\s\S]*?^version\s*=\s*"([^"]+)"/m)?.[1];
const readCargoLockVersion = (lockText, name) =>
  lockText.match(
    new RegExp(
      `^\\[\\[package\\]\\]\\nname = "${name}"\\nversion = "([^"]+)"`,
      "m",
    ),
  )?.[1];

const pkg = JSON.parse(read("package.json")).version;
const uiPkg = JSON.parse(read("packages/selftest-ui/package.json")).version;
const lock = JSON.parse(read("package-lock.json"));
const tauri = JSON.parse(read("src-tauri/tauri.conf.json")).version;
const cargo = readCargoVersion("src-tauri/Cargo.toml");
const coreCargo = readCargoVersion(
  "src-tauri/crates/spm-selftest-core/Cargo.toml",
);
const pluginCargo = readCargoVersion(
  "src-tauri/crates/tauri-plugin-spm-selftest/Cargo.toml",
);
const cargoLockText = read("src-tauri/Cargo.lock");

const sources = {
  "package.json": pkg,
  "packages/selftest-ui/package.json": uiPkg,
  "package-lock.json": lock.version,
  "package-lock.json (root package)": lock.packages?.[""]?.version,
  "package-lock.json (packages/selftest-ui)":
    lock.packages?.["packages/selftest-ui"]?.version,
  "src-tauri/tauri.conf.json": tauri,
  "src-tauri/Cargo.toml": cargo,
  "src-tauri/crates/spm-selftest-core/Cargo.toml": coreCargo,
  "src-tauri/crates/tauri-plugin-spm-selftest/Cargo.toml": pluginCargo,
  "src-tauri/Cargo.lock (spm-selftest)": readCargoLockVersion(
    cargoLockText,
    "spm-selftest",
  ),
  "src-tauri/Cargo.lock (spm-selftest-core)": readCargoLockVersion(
    cargoLockText,
    "spm-selftest-core",
  ),
  "src-tauri/Cargo.lock (tauri-plugin-spm-selftest)": readCargoLockVersion(
    cargoLockText,
    "tauri-plugin-spm-selftest",
  ),
};
const versions = new Set(Object.values(sources));
if (!pkg || versions.size !== 1) {
  console.error("Version mismatch:");
  for (const [file, version] of Object.entries(sources)) {
    console.error(`  ${file}: ${version ?? "(missing)"}`);
  }
  process.exit(1);
}
console.log(`versions agree on ${pkg}`);
