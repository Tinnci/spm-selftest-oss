#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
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

const DEFAULT_TIMEOUT_MS = 60000;
const CLI_TIMEOUT_MS = 15000;
const KILL_GRACE_MS = 1500;
const FORBIDDEN_LOG_PATTERNS = [
  "[ERROR] [panic]",
  "[ERROR] [unhandledrejection]",
  "[ERROR] [smoke]",
  "[ERROR] [react]",
  "[ERROR] [window-error]",
  "[ERROR] [preload-error]",
];

function parseArgs(argv) {
  const opts = {
    bin: "",
    cli: "",
    appimage: false,
    timeoutMs: DEFAULT_TIMEOUT_MS,
    logOut: "",
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--bin") opts.bin = argv[++i] ?? "";
    else if (arg === "--cli") opts.cli = argv[++i] ?? "";
    else if (arg === "--appimage") opts.appimage = true;
    else if (arg === "--timeout-ms") {
      const raw = argv[++i];
      opts.timeoutMs = raw === undefined ? DEFAULT_TIMEOUT_MS : Number(raw);
    } else if (arg === "--log-out") opts.logOut = argv[++i] ?? "";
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

function parseLogTimestampMs(line) {
  const match = line.match(/^\[([^\]]+)\]/);
  if (!match) return null;
  const ms = Date.parse(match[1]);
  return Number.isFinite(ms) ? ms : null;
}

function measureStartupElapsedMs(logText, expectedVersion) {
  let startupMs = null;
  let uiReadyMs = null;
  for (const line of logText.split(/\r?\n/)) {
    if (
      startupMs === null &&
      line.includes(`startup version=${expectedVersion}`)
    ) {
      startupMs = parseLogTimestampMs(line);
    }
    if (uiReadyMs === null && line.includes("ui_ready")) {
      uiReadyMs = parseLogTimestampMs(line);
    }
    if (startupMs !== null && uiReadyMs !== null) {
      break;
    }
  }
  if (startupMs === null || uiReadyMs === null) return null;
  return Math.max(0, Math.round(uiReadyMs - startupMs));
}

function killProcessTree(child, force = false) {
  if (!child || !child.pid) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/T", "/F", "/PID", String(child.pid)], {
      stdio: "ignore",
    });
    return;
  }
  const sig = force ? "SIGKILL" : "SIGTERM";
  try {
    process.kill(-child.pid, sig);
  } catch (err) {
    if (err && err.code !== "ESRCH") {
      try {
        child.kill(sig);
      } catch (fallbackErr) {
        if (fallbackErr && fallbackErr.code !== "ESRCH") {
          console.error(fallbackErr);
        }
      }
    }
  }
}

function runDesktopSmoke(cmd, args, env, timeoutMs, onChild) {
  return new Promise((done) => {
    const child = spawn(cmd, args, {
      env,
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });
    onChild(child);
    const stdoutChunks = [];
    const stderrChunks = [];
    let settled = false;
    let timedOut = false;
    let killTimer = null;

    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child, false);
      killTimer = setTimeout(() => {
        killProcessTree(child, true);
      }, KILL_GRACE_MS);
      killTimer.unref();
    }, timeoutMs);
    timer.unref();

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      onChild(null);
      done({
        status: result.status ?? null,
        signal: result.signal ?? null,
        error: result.error ?? null,
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
      });
    };

    child.stdout.on("data", (chunk) => stdoutChunks.push(chunk));
    child.stderr.on("data", (chunk) => stderrChunks.push(chunk));
    child.on("error", (error) => finish({ error }));
    child.on("close", (status, signal) =>
      finish({
        status,
        signal,
        error: timedOut ? new Error(`timed out after ${timeoutMs}ms`) : null,
      }),
    );
  });
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts.bin) {
    console.error(
      `Usage: node scripts/smoke-test-runner.mjs --bin <desktop-bin> [--cli <cli-bin>] [--appimage] [--timeout-ms ${DEFAULT_TIMEOUT_MS}] [--log-out <path>]`,
    );
    process.exit(1);
  }
  if (!Number.isFinite(opts.timeoutMs) || opts.timeoutMs <= 0) {
    console.error(`Invalid --timeout-ms value: ${opts.timeoutMs}`);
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
    const cliRes = spawnSync(cliPath, ["--version"], {
      encoding: "utf8",
      timeout: CLI_TIMEOUT_MS,
    });
    if (cliRes.error) {
      console.error(`CLI --version error: ${cliRes.error.message}`);
      process.exit(1);
    }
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
  let activeChild = null;
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    rmSync(sandbox, {
      recursive: true,
      force: true,
      maxRetries: 3,
      retryDelay: 100,
    });
  };
  const onSignal = (sig, code) => {
    if (activeChild) {
      killProcessTree(activeChild, true);
      activeChild = null;
    }
    cleanup();
    console.error(`Smoke test interrupted by ${sig}`);
    process.exit(code);
  };
  const onSigint = () => onSignal("SIGINT", 130);
  const onSigterm = () => onSignal("SIGTERM", 143);
  process.on("SIGINT", onSigint);
  process.on("SIGTERM", onSigterm);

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
    const res = await runDesktopSmoke(
      cmd,
      args,
      env,
      opts.timeoutMs,
      (child) => {
        activeChild = child;
      },
    );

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
      for (const forbidden of FORBIDDEN_LOG_PATTERNS) {
        if (logText.includes(forbidden)) {
          failures.push(`app.log contains ${forbidden}`);
        }
      }
    }

    const startupElapsedMs = logPath
      ? measureStartupElapsedMs(logText, expectedVersion)
      : null;

    if (failures.length > 0) {
      console.error("Desktop smoke test FAILED:");
      for (const item of failures) console.error(`  - ${item}`);
      if (startupElapsedMs !== null) {
        console.error(`  startupElapsedMs=${startupElapsedMs}`);
      }
      if (res.stdout) console.error("--- stdout ---\n" + res.stdout);
      if (res.stderr) console.error("--- stderr ---\n" + res.stderr);
      if (logText) console.error("--- app.log ---\n" + logText);
      process.exitCode = 1;
    } else {
      const timingSuffix =
        startupElapsedMs !== null
          ? `, startupElapsedMs=${startupElapsedMs}`
          : "";
      console.log(
        `Desktop smoke test PASSED (v${expectedVersion}, ui_ready reached${timingSuffix}).`,
      );
    }
  } finally {
    process.off("SIGINT", onSigint);
    process.off("SIGTERM", onSigterm);
    cleanup();
  }
}

await main();
