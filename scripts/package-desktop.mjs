#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, rmSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";

const bundle = { win32: "nsis", linux: "appimage" }[process.platform];
if (!bundle) {
  console.error("Package from Windows for NSIS or Linux for AppImage.");
  process.exit(1);
}

function extractTarget(argv) {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--target") {
      const value = argv[i + 1];
      if (!value || value.startsWith("-")) {
        console.error("Missing value for --target.");
        process.exit(1);
      }
      return value;
    }
    if (arg.startsWith("--target=")) {
      const value = arg.slice("--target=".length);
      if (!value) {
        console.error("Missing value for --target.");
        process.exit(1);
      }
      return value;
    }
  }
  return null;
}

const args = process.argv.slice(2);
const signed = args.includes("--signed");
const target = extractTarget(args);
const rootDir = fileURLToPath(new URL("../", import.meta.url));

if (signed) {
  const cargoArgs = [
    "build",
    "--release",
    "--locked",
    "--manifest-path",
    "src-tauri/Cargo.toml",
    "--bin",
    "spm-selftest-cli",
    ...(target ? ["--target", target] : []),
  ];
  const cliBuild = spawnSync("cargo", cargoArgs, {
    cwd: rootDir,
    stdio: "inherit",
  });
  if (cliBuild.error) {
    console.error(cliBuild.error.message);
    process.exit(1);
  }
  if ((cliBuild.status ?? 1) !== 0) {
    if (cliBuild.status === null && cliBuild.signal) {
      console.error(`cargo build terminated by signal ${cliBuild.signal}`);
    }
    process.exit(cliBuild.status ?? 1);
  }
  const isWindows = target
    ? target.includes("windows")
    : process.platform === "win32";
  const ext = isWindows ? ".exe" : "";
  const stagedDir = fileURLToPath(
    new URL("../src-tauri/staged-cli", import.meta.url),
  );
  rmSync(stagedDir, { recursive: true, force: true });
  mkdirSync(stagedDir, { recursive: true });
  const targetSubdir = target ? `${target}/release` : "release";
  const srcPath = fileURLToPath(
    new URL(
      `../src-tauri/target/${targetSubdir}/spm-selftest-cli${ext}`,
      import.meta.url,
    ),
  );
  const destPath = fileURLToPath(
    new URL(`../src-tauri/staged-cli/spm-selftest-cli${ext}`, import.meta.url),
  );
  copyFileSync(srcPath, destPath);
  const { size } = statSync(destPath);
  console.log(
    `Staged CLI (target=${target ?? "host"}): ${destPath} (${size} bytes)`,
  );
}

const config = signed
  ? "src-tauri/tauri.release.conf.json"
  : JSON.stringify({ bundle: { active: true } });
const tauri = fileURLToPath(
  new URL("../node_modules/@tauri-apps/cli/tauri.js", import.meta.url),
);
const build = spawnSync(
  process.execPath,
  [
    tauri,
    "build",
    "--config",
    config,
    "--bundles",
    bundle,
    ...args.filter((arg) => arg !== "--signed"),
  ],
  {
    cwd: rootDir,
    stdio: "inherit",
  },
);
if (build.error) console.error(build.error.message);
if (build.status === null && build.signal) {
  console.error(`tauri build terminated by signal ${build.signal}`);
}
process.exit(build.status ?? 1);
