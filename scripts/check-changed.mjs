import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import process from "node:process";

const isWin = process.platform === "win32";
const parsedTimeout = Number(process.env.CHECK_TIMEOUT_MS);
const TASK_TIMEOUT_MS =
  Number.isFinite(parsedTimeout) && parsedTimeout > 0
    ? parsedTimeout
    : 5 * 60 * 1000;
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
  console.error(`check:changed: interrupted by ${sig}`);
  process.exit(code);
}

process.on("SIGINT", () => handleSignal("SIGINT", 130));
process.on("SIGTERM", () => handleSignal("SIGTERM", 143));

function gitLines(args) {
  return execFileSync("git", args, { encoding: "utf8" })
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && fs.existsSync(s));
}

const changed = Array.from(
  new Set([
    ...gitLines(["diff", "--name-only", "HEAD"]),
    ...gitLines(["ls-files", "--others", "--exclude-standard"]),
  ]),
);

if (changed.length === 0) {
  console.log("check:changed: clean working tree");
  process.exit(0);
}

const prettierFiles = changed.filter(
  (f) =>
    f !== "package-lock.json" &&
    (/^src\/.*\.(ts|tsx)$/.test(f) ||
      /^packages\/selftest-ui\/(src|scripts)\/.*\.(ts|tsx|mjs)$/.test(f) ||
      /^packages\/selftest-ui\/[^/]+\.(ts|json)$/.test(f) ||
      /^tests\/.*\.(ts|tsx)$/.test(f) ||
      /^scripts\/.*\.mjs$/.test(f) ||
      /^[^/]+\.(js|ts|json|html)$/.test(f)),
);
const eslintFiles = changed.filter((f) => /\.(ts|tsx|js|mjs)$/i.test(f));
const vitestFiles = changed.filter((f) =>
  /^(src|tests)\/.*\.(ts|tsx)$/i.test(f),
);

function run(label, cmd, args) {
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
      resolve({
        label,
        ok: code === 0,
        ms: Math.round(performance.now() - start),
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

const jobs = [run("comments", "npm", ["run", "lint:comments"])];
if (prettierFiles.length > 0) {
  jobs.push(
    run("prettier", "npx", [
      "prettier",
      "--check",
      "--cache",
      "--cache-location",
      "node_modules/.cache/prettier.json",
      ...prettierFiles,
    ]),
  );
}
if (eslintFiles.length > 0) {
  jobs.push(
    run("eslint", "npx", [
      "eslint",
      "--cache",
      "--cache-location",
      "node_modules/.cache/eslint",
      "--max-warnings=0",
      ...eslintFiles,
    ]),
  );
}
if (vitestFiles.length > 0) {
  jobs.push(
    run("vitest:related", "npx", [
      "vitest",
      "related",
      "--run",
      ...vitestFiles,
    ]),
  );
}

const results = await Promise.all(jobs);
for (const item of results) {
  console.log(
    `${item.ok ? "PASS" : "FAIL"}  ${item.label.padEnd(16)} ${item.ms}ms`,
  );
}
const failed = results.filter((r) => !r.ok);
if (failed.length > 0) {
  for (const item of failed) {
    console.error(`\n--- ${item.label} ---\n${item.output}`);
  }
  process.exit(1);
}
