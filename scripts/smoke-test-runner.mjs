#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

function parseArgs(argv) {
  const opts = {
    bin: "",
    cli: "",
    appimage: false,
    timeoutMs: 60000,
    logOut: "",
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--bin") opts.bin = argv[++i] ?? "";
    else if (arg === "--cli") opts.cli = argv[++i] ?? "";
    else if (arg === "--appimage") opts.appimage = true;
    else if (arg === "--timeout-ms")
      opts.timeoutMs = Number(argv[++i] ?? 35000);
    else if (arg === "--log-out") opts.logOut = argv[++i] ?? "";
  }
  return opts;
}

function findAppLog(root) {
  if (!existsSync(root)) return null;
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const full = join(root, entry.name);
    if (entry.isDirectory()) {
      const found = findAppLog(full);
      if (found) return found;
    } else if (entry.name === "app.log") {
      return full;
    }
  }
  return null;
}

function formatExitCode(status, signal) {
  if (signal) return `signal ${signal}`;
  if (typeof status !== "number") return "unknown";
  if (process.platform === "win32" && status > 255) {
    return `${status} (0x${(status >>> 0).toString(16).toUpperCase()})`;
  }
  return String(status);
}

const opts = parseArgs(process.argv.slice(2));
if (!opts.bin) {
  console.error(
    "Usage: node scripts/smoke-test-runner.mjs --bin <desktop-bin> [--cli <cli-bin>] [--appimage] [--timeout-ms 35000] [--log-out <path>]",
  );
  process.exit(1);
}

const binPath = resolve(opts.bin);
if (!existsSync(binPath)) {
  console.error(`Desktop binary not found: ${binPath}`);
  process.exit(1);
}

const expectedVersion = JSON.parse(
  readFileSync("package.json", "utf8"),
).version;

if (opts.cli) {
  const cliPath = resolve(opts.cli);
  if (!existsSync(cliPath)) {
    console.error(`CLI binary not found: ${cliPath}`);
    process.exit(1);
  }
  const cliRes = spawnSync(cliPath, ["--version"], { encoding: "utf8" });
  if (cliRes.status !== 0) {
    console.error(
      `CLI --version failed (${formatExitCode(cliRes.status, cliRes.signal)}): ${cliRes.stderr}`,
    );
    process.exit(1);
  }
  const cliOut = `${cliRes.stdout ?? ""} ${cliRes.stderr ?? ""}`.trim();
  if (!cliOut.includes(expectedVersion)) {
    console.error(
      `CLI --version output "${cliOut}" does not contain ${expectedVersion}`,
    );
    process.exit(1);
  }
  console.log(`CLI smoke OK: ${cliOut}`);
}

const sandbox = mkdtempSync(join(tmpdir(), "spm-smoke-"));
try {
  const env = {
    ...process.env,
    SPM_SELFTEST_SMOKE_TEST: "1",
    WEBKIT_DISABLE_COMPOSITING_MODE: "1",
    WEBKIT_DISABLE_DMABUF_RENDERER: "1",
    LIBGL_ALWAYS_SOFTWARE: "1",
    NO_AT_BRIDGE: "1",
    LOCALAPPDATA: sandbox,
    APPDATA: sandbox,
    XDG_DATA_HOME: sandbox,
    XDG_CONFIG_HOME: sandbox,
  };

  let cmd = binPath;
  const args = [];
  if (opts.appimage && process.platform === "linux") {
    args.push("--appimage-extract-and-run");
  }
  if (process.platform === "linux" && !process.env.DISPLAY) {
    args.unshift(cmd);
    cmd = "xvfb-run";
    args.unshift("-a");
  }

  console.log(`Running desktop smoke test: ${cmd} ${args.join(" ")}`);
  const res = spawnSync(cmd, args, {
    env,
    encoding: "utf8",
    timeout: opts.timeoutMs,
  });

  const logPath = findAppLog(sandbox);
  const logText = logPath ? readFileSync(logPath, "utf8") : "";
  if (opts.logOut && logPath) {
    mkdirSync(dirname(resolve(opts.logOut)), { recursive: true });
    copyFileSync(logPath, resolve(opts.logOut));
  }

  const failures = [];
  if (res.error) failures.push(`spawn error: ${res.error.message}`);
  if (res.status !== 0) {
    failures.push(`non-zero exit: ${formatExitCode(res.status, res.signal)}`);
  }
  if (!logPath) {
    failures.push("app.log was not created");
  } else {
    if (!logText.includes(`startup version=${expectedVersion}`)) {
      failures.push(`app.log missing startup version=${expectedVersion}`);
    }
    if (!logText.includes("ui_ready")) {
      failures.push("app.log missing ui_ready milestone");
    }
    for (const forbidden of [
      "ERROR [panic]",
      "ERROR [unhandledrejection]",
      "ERROR [smoke]",
    ]) {
      if (logText.includes(forbidden)) {
        failures.push(`app.log contains ${forbidden}`);
      }
    }
  }

  if (failures.length > 0) {
    console.error("Desktop smoke test FAILED:");
    for (const item of failures) console.error(`  - ${item}`);
    if (res.stdout) console.error("--- stdout ---\n" + res.stdout);
    if (res.stderr) console.error("--- stderr ---\n" + res.stderr);
    if (logText) console.error("--- app.log ---\n" + logText);
    process.exitCode = 1;
  } else {
    console.log(
      `Desktop smoke test PASSED (v${expectedVersion}, ui_ready reached).`,
    );
  }
} finally {
  rmSync(sandbox, { recursive: true, force: true });
}
