#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const bundle = { win32: "nsis", linux: "appimage" }[process.platform];
if (!bundle) {
  console.error("Package from Windows for NSIS or Linux for AppImage.");
  process.exit(1);
}

const args = process.argv.slice(2);
const signed = args.includes("--signed");
const rootDir = fileURLToPath(new URL("../", import.meta.url));

if (signed) {
  const cliBuild = spawnSync(
    "cargo",
    [
      "build",
      "--release",
      "--locked",
      "--manifest-path",
      "src-tauri/Cargo.toml",
      "--bin",
      "spm-selftest-cli",
    ],
    {
      cwd: rootDir,
      stdio: "inherit",
    },
  );
  if (cliBuild.error) {
    console.error(cliBuild.error.message);
    process.exit(1);
  }
  if ((cliBuild.status ?? 1) !== 0) {
    process.exit(cliBuild.status ?? 1);
  }
  const ext = process.platform === "win32" ? ".exe" : "";
  const stagedDir = fileURLToPath(
    new URL("../src-tauri/staged-cli", import.meta.url),
  );
  mkdirSync(stagedDir, { recursive: true });
  copyFileSync(
    fileURLToPath(
      new URL(
        `../src-tauri/target/release/spm-selftest-cli${ext}`,
        import.meta.url,
      ),
    ),
    fileURLToPath(
      new URL(
        `../src-tauri/staged-cli/spm-selftest-cli${ext}`,
        import.meta.url,
      ),
    ),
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
process.exit(build.status ?? 1);
