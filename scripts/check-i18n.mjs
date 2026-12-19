import fs from "node:fs";
import path from "node:path";
import process from "node:process";

const ROOT = process.cwd();
const EN_PATH = path.join(ROOT, "src/locales/en.json");
const ZH_PATH = path.join(ROOT, "src/locales/zh-CN.json");
const SRC_DIR = path.join(ROOT, "src");
const RUST_CHECKS_PATH = path.join(
  ROOT,
  "src-tauri/crates/spm-selftest-core/src/checks.rs",
);
const RUST_PREFLIGHT_PATH = path.join(
  ROOT,
  "src-tauri/crates/spm-selftest-core/src/self_test/preflight.rs",
);

const en = JSON.parse(fs.readFileSync(EN_PATH, "utf8"));
const zh = JSON.parse(fs.readFileSync(ZH_PATH, "utf8"));

const errors = [];

const enKeys = new Set(Object.keys(en));
const zhKeys = new Set(Object.keys(zh));

for (const key of enKeys) {
  if (!zhKeys.has(key)) {
    errors.push(`Locale key missing in zh-CN.json: ${key}`);
  }
}
for (const key of zhKeys) {
  if (!enKeys.has(key)) {
    errors.push(`Locale key missing in en.json: ${key}`);
  }
}

function extractPlaceholders(value) {
  const names = new Set();
  for (const match of String(value).matchAll(
    /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g,
  )) {
    names.add(match[1]);
  }
  return [...names].sort();
}

for (const key of enKeys) {
  if (!zhKeys.has(key)) continue;
  const enVal = en[key];
  const zhVal = zh[key];
  if (typeof enVal !== "string" || enVal.trim().length === 0) {
    errors.push(`Empty or non-string value in en.json: ${key}`);
  }
  if (typeof zhVal !== "string" || zhVal.trim().length === 0) {
    errors.push(`Empty or non-string value in zh-CN.json: ${key}`);
  }
  const enVars = extractPlaceholders(enVal).join(",");
  const zhVars = extractPlaceholders(zhVal).join(",");
  if (enVars !== zhVars) {
    errors.push(
      `Placeholder mismatch for ${key}: en=[${enVars}] vs zh-CN=[${zhVars}]`,
    );
  }
}

function walkSourceFiles(dir) {
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...walkSourceFiles(full));
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      files.push(full);
    }
  }
  return files;
}

const staticCallPattern = /\bt\(\s*["']([a-zA-Z0-9_.-]+)["']\s*(?:,|\))/g;
for (const file of walkSourceFiles(SRC_DIR)) {
  const rel = path.relative(ROOT, file).replace(/\\/g, "/");
  const content = fs.readFileSync(file, "utf8");
  for (const match of content.matchAll(staticCallPattern)) {
    const key = match[1];
    if (key.endsWith(".")) continue;
    if (!enKeys.has(key) || !zhKeys.has(key)) {
      errors.push(`Missing static i18n key in ${rel}: "${key}"`);
    }
  }
}

function verifyRustCheckCodes(filePath, pattern, sourceLabel) {
  if (!fs.existsSync(filePath)) return;
  const rustSrc = fs.readFileSync(filePath, "utf8");
  const prodSrc = rustSrc.split("#[cfg(test)]")[0] ?? rustSrc;
  const rustCodes = new Set();
  for (const match of prodSrc.matchAll(pattern)) {
    rustCodes.add(match[1]);
  }
  for (const code of rustCodes) {
    const localeKey = `selftest.check.${code}`;
    if (!enKeys.has(localeKey) || !zhKeys.has(localeKey)) {
      errors.push(
        `Missing locale key for Rust ${sourceLabel} code "${code}": ${localeKey}`,
      );
    }
  }
}

verifyRustCheckCodes(
  RUST_CHECKS_PATH,
  /\b(?:check(?:_with)?|with)\(\s*(?:"(?:error|warn|pass|info)"|[a-zA-Z_][a-zA-Z0-9_]*)\s*,\s*"([a-z0-9_]+)"/g,
  "check",
);
verifyRustCheckCodes(
  RUST_PREFLIGHT_PATH,
  /\bpreflight_check\(\s*(?:"(?:error|warn|pass|info)"|[a-zA-Z_][a-zA-Z0-9_]*)\s*,\s*"([a-z0-9_]+)"/g,
  "preflight check",
);

if (errors.length > 0) {
  console.error(`i18n check failed with ${errors.length} issue(s):`);
  for (const err of errors) {
    console.error(`  - ${err}`);
  }
  process.exit(1);
}

console.log(
  `i18n check passed (${enKeys.size} keys verified across en.json, zh-CN.json, src/, checks.rs, and preflight.rs).`,
);
