import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const VERSION_FILES = new Set([
  "package.json",
  "packages/selftest-ui/package.json",
  "package-lock.json",
  "src-tauri/tauri.conf.json",
  "src-tauri/Cargo.toml",
  "src-tauri/crates/spm-selftest-core/Cargo.toml",
  "src-tauri/crates/tauri-plugin-spm-selftest/Cargo.toml",
  "src-tauri/Cargo.lock",
]);

const CARGO_TOML_FILES = new Set([
  "src-tauri/Cargo.toml",
  "src-tauri/crates/spm-selftest-core/Cargo.toml",
  "src-tauri/crates/tauri-plugin-spm-selftest/Cargo.toml",
]);

const CARGO_LOCK_CRATES = [
  "spm-selftest",
  "spm-selftest-core",
  "tauri-plugin-spm-selftest",
];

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
  if (
    file === "package.json" ||
    file === "packages/selftest-ui/package.json" ||
    file === "src-tauri/tauri.conf.json"
  ) {
    return JSON.parse(content).version ?? null;
  }
  if (file === "package-lock.json") {
    const lock = JSON.parse(content);
    return [
      lock.version ?? "",
      lock.packages?.[""]?.version ?? "",
      lock.packages?.["packages/selftest-ui"]?.version ?? "",
    ].join("|");
  }
  if (CARGO_TOML_FILES.has(file)) {
    return (
      content.match(/^\[package\][\s\S]*?^version\s*=\s*"([^"]+)"/m)?.[1] ??
      null
    );
  }
  if (file === "src-tauri/Cargo.lock") {
    return CARGO_LOCK_CRATES.map(
      (crateName) =>
        content.match(
          new RegExp(
            `^\\[\\[package\\]\\]\\nname = "${crateName}"\\nversion = "([^"]+)"`,
            "m",
          ),
        )?.[1] ?? "",
    ).join("|");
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

const shouldCheckI18n =
  staged.includes(LOCALE_EN) ||
  staged.includes(LOCALE_ZH) ||
  staged.some((file) => /^src\/.*\.(ts|tsx)$/.test(file)) ||
  staged.includes("src-tauri/crates/spm-selftest-core/src/checks.rs") ||
  staged.includes(
    "src-tauri/crates/spm-selftest-core/src/self_test/preflight.rs",
  );
if (shouldCheckI18n && existsSync(LOCALE_EN) && existsSync(LOCALE_ZH)) {
  runNodeScript("./check-i18n.mjs");
}

if (
  staged.some((file) =>
    /^(src|src-tauri\/src|src-tauri\/tests|scripts|\.github)\/.*\.(rs|ts|tsx|css|mjs|js|yml|yaml)$/.test(
      file,
    ),
  )
) {
  runNodeScript("./comment-ratchet.mjs");
}

const prettierFiles = staged.filter(
  (file) =>
    file !== "package-lock.json" &&
    (/^src\/.*\.(ts|tsx)$/.test(file) ||
      /^packages\/selftest-ui\/(src|scripts)\/.*\.(ts|tsx|mjs)$/.test(file) ||
      /^packages\/selftest-ui\/[^/]+\.(ts|json)$/.test(file) ||
      /^tests\/.*\.(ts|tsx)$/.test(file) ||
      /^scripts\/.*\.mjs$/.test(file) ||
      /^[^/]+\.(js|ts|json|html)$/.test(file)),
);
if (prettierFiles.length > 0 && existsSync("node_modules/prettier")) {
  runBin("npx", [
    "prettier",
    "--check",
    "--cache",
    "--cache-location",
    "node_modules/.cache/prettier.json",
    ...prettierFiles,
  ]);
}

const eslintFiles = staged.filter((file) =>
  /^(src|tests|scripts|packages\/selftest-ui)\/.*\.(ts|tsx|js|mjs)$/.test(file),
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
    "--all",
    "--manifest-path",
    "src-tauri/Cargo.toml",
    "--check",
  ]);
}
