import { spawn } from "node:child_process";
import process from "node:process";

const skipRust = process.argv.includes("--skip-rust");
const isWin = process.platform === "win32";

function runTask(label, cmd, args) {
  return new Promise((resolve) => {
    const start = performance.now();
    const useCmd = isWin && (cmd === "npm" || cmd === "npx");
    const spawnCmd = useCmd ? "cmd.exe" : cmd;
    const spawnArgs = useCmd ? ["/d", "/s", "/c", `${cmd}.cmd`, ...args] : args;
    const child = spawn(spawnCmd, spawnArgs, {
      stdio: ["ignore", "pipe", "pipe"],
      env: process.env,
    });
    const out = [];
    let settled = false;
    const finish = (code) => {
      if (settled) return;
      settled = true;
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
