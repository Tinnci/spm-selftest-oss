import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUTPUT_PATH = path.join(
  ROOT,
  "src-tauri",
  "crates",
  "spm-selftest-core",
  "data",
  "kernel-lifetimes.xml",
);

const BRANCH_CANDIDATES = [
  "android17-security-release",
  "android17-qpr2-release",
  "android17-release",
  "android16-security-release",
  "main",
];

function buildUrl(branch) {
  return `https://android.googlesource.com/kernel/configs/+/refs/heads/${branch}/kernel-lifetimes.xml?format=TEXT`;
}

async function fetchXml(branch) {
  const response = await fetch(buildUrl(branch), {
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} for ${branch}`);
  }
  const encoded = await response.text();
  const decoded = Buffer.from(encoded, "base64").toString("utf8");
  if (!decoded.includes("<kernels")) {
    throw new Error(`Invalid kernel-lifetimes.xml payload from ${branch}`);
  }
  return decoded;
}

async function main() {
  const explicitBranch = process.argv[2];
  const branches = explicitBranch ? [explicitBranch] : BRANCH_CANDIDATES;
  let lastError;
  for (const branch of branches) {
    try {
      const xml = await fetchXml(branch);
      await mkdir(path.dirname(OUTPUT_PATH), { recursive: true });
      await writeFile(OUTPUT_PATH, xml, "utf8");
      const releaseCount = (xml.match(/<release\b/g) ?? []).length;
      const branchCount = (xml.match(/<branch\b/g) ?? []).length;
      console.log(
        `Synced kernel-lifetimes.xml from ${branch} (${branchCount} branches, ${releaseCount} releases) -> ${OUTPUT_PATH}`,
      );
      return;
    } catch (error) {
      lastError = error;
    }
  }
  console.error(
    `Failed to sync kernel-lifetimes.xml: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
  );
  process.exitCode = 1;
}

await main();
