import { readFileSync } from "node:fs";

const ZERO_SHA = "0000000000000000000000000000000000000000";

const isCi =
  Boolean(process.env.CI) ||
  Boolean(process.env.GITHUB_ACTIONS) ||
  process.env.ALLOW_MANUAL_RELEASE_TAG === "1";

if (!isCi) {
  const input = readFileSync(0, "utf8");
  const blockedTags = [];
  for (const line of input.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const [localRef, localSha, remoteRef] = trimmed.split(/\s+/);
    const ref = remoteRef || localRef || "";
    if (ref.startsWith("refs/tags/v") && localSha !== ZERO_SHA) {
      blockedTags.push(ref.replace(/^refs\/tags\//, ""));
    }
  }
  if (blockedTags.length > 0) {
    console.error(`Blocked manual release tag push: ${blockedTags.join(", ")}`);
    console.error(
      "Release tags are created and pushed by GitHub Actions: gh workflow run cut-release.yml -f bump=dev (on dev) or promote-stable.yml (dev -> main)",
    );
    console.error(
      "If you genuinely need an emergency manual tag push, re-run with ALLOW_MANUAL_RELEASE_TAG=1.",
    );
    process.exit(1);
  }
}
