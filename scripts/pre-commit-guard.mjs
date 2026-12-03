import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const VERSION_FILES = new Set([
  "package.json",
  "package-lock.json",
  "src-tauri/tauri.conf.json",
  "src-tauri/Cargo.toml",
  "src-tauri/Cargo.lock",
]);

const LOCALE_EN = "src/locales/en.json";
const LOCALE_ZH = "src/locales/zh-CN.json";
const isWin = process.platform === "win32";

function git(args) {
  return execFileSync("git", args, { encoding: "utf8" });
}

function gitShow(spec) {
  try {
    return execFileSync("git", ["show", spec], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return null;
  }
}

function readStagedOrHead(file) {
  return gitShow(`:${file}`) ?? gitShow(`HEAD:${file}`);
}

function extractVersion(file, content) {
  if (!content) return null;
  if (file === "package.json" || file === "src-tauri/tauri.conf.json") {
    return JSON.parse(content).version ?? null;
  }
  if (file === "package-lock.json") {
    const lock = JSON.parse(content);
    return `${lock.version ?? ""}|${lock.packages?.[""]?.version ?? ""}`;
  }
  if (file === "src-tauri/Cargo.toml") {
    return (
      content.match(/^\[package\][\s\S]*?^version\s*=\s*"([^"]+)"/m)?.[1] ??
      null
    );
  }
  if (file === "src-tauri/Cargo.lock") {
    return (
      content.match(
        /^\[\[package\]\]\nname = "spm-selftest"\nversion = "([^"]+)"/m,
      )?.[1] ?? null
    );
  }
  return null;
}

function runNodeScript(relativePath) {
  const scriptPath = fileURLToPath(new URL(relativePath, import.meta.url));
  execFileSync(process.execPath, [scriptPath], { stdio: "inherit" });
}

function runBin(cmd, args) {
  if (isWin && (cmd === "npm" || cmd === "npx")) {
    execFileSync("cmd.exe", ["/d", "/s", "/c", `${cmd}.cmd`, ...args], {
      stdio: "inherit",
    });
    return;
  }
  execFileSync(cmd, args, { stdio: "inherit" });
}

const staged = git(["diff", "--cached", "--name-only", "--diff-filter=ACMR"])
  .split(/\r?\n/)
  .map((line) => line.trim())
  .filter(Boolean);

const stagedVersionFiles = staged.filter((file) => VERSION_FILES.has(file));

const isCi =
  Boolean(process.env.CI) ||
  Boolean(process.env.GITHUB_ACTIONS) ||
  process.env.ALLOW_MANUAL_VERSION_BUMP === "1";

if (!isCi && stagedVersionFiles.length > 0) {
  const bumped = [];
  for (const file of stagedVersionFiles) {
    const headVersion = extractVersion(file, gitShow(`HEAD:${file}`));
    const indexVersion = extractVersion(file, gitShow(`:${file}`));
    if (
      headVersion !== null &&
      indexVersion !== null &&
      headVersion !== indexVersion
    ) {
      bumped.push(`${file} (${headVersion} -> ${indexVersion})`);
    }
  }
  if (bumped.length > 0) {
    console.error("Blocked manual local version bump in staged commit:");
    for (const item of bumped) {
      console.error(`  - ${item}`);
    }
    console.error(
      "Releases are cut automatically by GitHub Actions: gh workflow run cut-release.yml -f bump=dev (on dev) or promote-stable.yml (dev -> main)",
    );
    console.error(
      "If you genuinely need an emergency local bump, re-run with ALLOW_MANUAL_VERSION_BUMP=1.",
    );
    process.exit(1);
  }
}

if (stagedVersionFiles.length > 0) {
  runNodeScript("./check-versions.mjs");
}

if (staged.includes(LOCALE_EN) || staged.includes(LOCALE_ZH)) {
  const enRaw = readStagedOrHead(LOCALE_EN);
  const zhRaw = readStagedOrHead(LOCALE_ZH);
  if (enRaw && zhRaw) {
    const enKeys = new Set(Object.keys(JSON.parse(enRaw)));
    const zhKeys = new Set(Object.keys(JSON.parse(zhRaw)));
    const missingInZh = [...enKeys].filter((k) => !zhKeys.has(k)).sort();
    const missingInEn = [...zhKeys].filter((k) => !enKeys.has(k)).sort();
    if (missingInZh.length > 0 || missingInEn.length > 0) {
      console.error("Locale key mismatch between en.json and zh-CN.json:");
      if (missingInZh.length > 0) {
        console.error(`  Missing in zh-CN.json: ${missingInZh.join(", ")}`);
      }
      if (missingInEn.length > 0) {
        console.error(`  Missing in en.json: ${missingInEn.join(", ")}`);
      }
      process.exit(1);
    }
  }
}

if (staged.some((file) => /^(src|tests)\/.*\.(ts|tsx)$/.test(file))) {
  runNodeScript("./comment-ratchet.mjs");
}

const prettierFiles = staged.filter(
  (file) =>
    file !== "package-lock.json" &&
    (/^(src|tests|scripts)\/.*\.(ts|tsx|js|mjs|json)$/.test(file) ||
      /^[^/]+\.(js|ts|json|html)$/.test(file)),
);
if (prettierFiles.length > 0 && existsSync("node_modules/prettier")) {
  runBin("npx", [
    "prettier",
    "--check",
    "--cache",
    "--cache-location",
    "node_modules/.cache/prettier",
    ...prettierFiles,
  ]);
}

const eslintFiles = staged.filter((file) =>
  /^(src|tests|scripts)\/.*\.(ts|tsx|js|mjs)$/.test(file),
);
if (eslintFiles.length > 0 && existsSync("node_modules/eslint")) {
  runBin("npx", [
    "eslint",
    "--cache",
    "--cache-location",
    "node_modules/.cache/eslint",
    "--max-warnings=0",
    ...eslintFiles,
  ]);
}

if (
  existsSync("src-tauri/Cargo.toml") &&
  staged.some((file) => /^src-tauri\/.*\.rs$/.test(file))
) {
  runBin("cargo", [
    "fmt",
    "--manifest-path",
    "src-tauri/Cargo.toml",
    "--check",
  ]);
}
