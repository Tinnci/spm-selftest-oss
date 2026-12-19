import { spawn, spawnSync } from "node:child_process";
import process from "node:process";

const skipRust = process.argv.includes("--skip-rust");
const isWin = process.platform === "win32";
const parsedTimeout = Number(process.env.CHECK_TIMEOUT_MS);
const TASK_TIMEOUT_MS =
  Number.isFinite(parsedTimeout) && parsedTimeout > 0
    ? parsedTimeout
    : 10 * 60 * 1000;
const activeChildren = new Set();

function killChildTree(child, force = false) {
  if (!child || !child.pid) return;
  if (isWin) {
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

function handleSignal(sig, code) {
  for (const child of activeChildren) {
    killChildTree(child, true);
  }
  activeChildren.clear();
  console.error(`check: interrupted by ${sig}`);
  process.exit(code);
}

process.on("SIGINT", () => handleSignal("SIGINT", 130));
process.on("SIGTERM", () => handleSignal("SIGTERM", 143));

function runTask(label, cmd, args) {
  return new Promise((resolve) => {
    const start = performance.now();
    const useCmd = isWin && (cmd === "npm" || cmd === "npx");
    const spawnCmd = useCmd ? "cmd.exe" : cmd;
    const spawnArgs = useCmd ? ["/d", "/s", "/c", `${cmd}.cmd`, ...args] : args;
    const child = spawn(spawnCmd, spawnArgs, {
      stdio: ["ignore", "pipe", "pipe"],
      env: process.env,
      detached: !isWin,
    });
    activeChildren.add(child);
    const out = [];
    let settled = false;
    let killTimer = null;
    const timer = setTimeout(() => {
      out.push(Buffer.from(`Timed out after ${TASK_TIMEOUT_MS}ms\n`));
      killChildTree(child, false);
      killTimer = setTimeout(() => killChildTree(child, true), 1500);
      killTimer.unref();
    }, TASK_TIMEOUT_MS);
    timer.unref();
    const finish = (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      activeChildren.delete(child);
      const ms = Math.round(performance.now() - start);
      resolve({
        label,
        ok: code === 0,
        code: code ?? 1,
        ms,
        output: Buffer.concat(out).toString("utf8"),
      });
    };
    child.stdout.on("data", (d) => out.push(d));
    child.stderr.on("data", (d) => out.push(d));
    child.on("error", (err) => {
      out.push(
        Buffer.from(`${err instanceof Error ? err.message : String(err)}\n`),
      );
      finish(1);
    });
    child.on("close", (code) => finish(code));
  });
}

async function runRustLane() {
  const results = [];
  for (const [label, script] of [
    ["rust:fmt", "fmt:rust"],
    ["rust:clippy", "clippy"],
    ["rust:test", "test:rust"],
  ]) {
    results.push(await runTask(label, "npm", ["run", script]));
  }
  return results;
}

const totalStart = performance.now();
const staticPromises = [
  runTask("versions", "npm", ["run", "check:versions"]),
  runTask("i18n", "npm", ["run", "check:i18n"]),
  runTask("format", "npm", ["run", "format:check"]),
  runTask("lint", "npm", ["run", "lint"]),
  runTask("comments", "npm", ["run", "lint:comments"]),
  runTask("typecheck", "npm", ["run", "typecheck"]),
  runTask("buttons", "npm", ["run", "check:buttons"]),
  runTask("vitest", "npm", ["test"]),
  runTask("release-checks", process.execPath, [
    "--test",
    "scripts/release-checks.mjs",
  ]),
];
const rustPromise = skipRust ? Promise.resolve([]) : runRustLane();

const [staticResults, rustResults] = await Promise.all([
  Promise.all(staticPromises),
  rustPromise,
]);

const all = [...staticResults, ...rustResults];
const totalMs = Math.round(performance.now() - totalStart);

for (const item of all) {
  const mark = item.ok ? "PASS" : "FAIL";
  console.log(`${mark.padEnd(5)} ${item.label.padEnd(14)} ${item.ms}ms`);
}
console.log(`TOTAL wall=${totalMs}ms`);

const failed = all.filter((r) => !r.ok);
if (failed.length > 0) {
  for (const item of failed) {
    console.error(
      `\n--- ${item.label} (exit ${item.code}) ---\n${item.output}`,
    );
  }
  process.exit(1);
}
