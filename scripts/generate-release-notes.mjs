#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

const [tag, prevTag = "", githubNotesFile = ""] = process.argv.slice(2);
const MAX_NOTES_CHARS = 12000;

export function stripReleaseFooter(text) {
  return text
    .replace(/\r\n/g, "\n")
    .replace(/\n*## New Contributors[\s\S]*$/m, "")
    .replace(/\n*\*\*Full Changelog\*\*:[^\n]*\s*$/m, "")
    .trim();
}

export function truncateNotes(text, maxChars = MAX_NOTES_CHARS) {
  const clean = text.trim();
  if (clean.length <= maxChars) return clean;
  process.stderr.write(
    `Warning: release notes truncated from ${clean.length} to ${maxChars} characters.\n`,
  );
  return `${clean.slice(0, maxChars - 1).trimEnd()}…`;
}

export function isNoiseCommit(subject) {
  return (
    /^chore\((release|sync)\):/i.test(subject) ||
    /^Merge (pull request|branch|remote-tracking branch) /i.test(subject)
  );
}

function readGitCommits(targetTag, previousTag) {
  const range = previousTag ? `${previousTag}..${targetTag}` : targetTag;
  const args = [
    "log",
    "--no-merges",
    "--format=%s%x09%h",
    ...(previousTag ? [] : ["-n", "50"]),
    range,
  ];
  try {
    return execFileSync("git", args, { encoding: "utf8" })
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const [subject, hash = ""] = line.split("\t");
        return { subject: subject.trim(), hash: hash.trim() };
      });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(
      `Warning: failed to read git commits for ${range}: ${message}\n`,
    );
    return [];
  }
}

function classifyCommit(subject) {
  if (/^feat(\([^)]+\))?(!)?:/i.test(subject)) return "Features";
  if (/^fix(\([^)]+\))?(!)?:/i.test(subject)) return "Fixes";
  if (/^perf(\([^)]+\))?(!)?:/i.test(subject)) return "Performance";
  return "Other Changes";
}

function formatCommitBullet(subject, hash) {
  const clean = subject.replace(/^[a-z]+(\([^)]+\))?(!)?:\s*/i, "").trim();
  const text = clean || subject;
  return hash ? `- ${text} (${hash})` : `- ${text}`;
}

export function buildReleaseNotes({
  targetTag,
  previousTag = "",
  githubNotes = "",
  commits,
}) {
  const baseNotes = stripReleaseFooter(githubNotes || "");
  const prRefs = new Set(
    Array.from(baseNotes.matchAll(/\(#(\d+)\)/g), (match) => match[1]),
  );
  const rawCommits = commits ?? readGitCommits(targetTag, previousTag);
  const grouped = new Map([
    ["Features", []],
    ["Fixes", []],
    ["Performance", []],
    ["Other Changes", []],
  ]);

  for (const { subject, hash } of rawCommits) {
    if (!subject || isNoiseCommit(subject)) continue;
    const prMatch = subject.match(/\(#(\d+)\)/);
    if (prMatch && prRefs.has(prMatch[1])) continue;
    grouped
      .get(classifyCommit(subject))
      .push(formatCommitBullet(subject, hash));
  }

  const sections = [];
  if (baseNotes) {
    sections.push(baseNotes);
  }
  for (const [title, items] of grouped) {
    if (items.length === 0) continue;
    sections.push(`### ${title}\n${items.join("\n")}`);
  }
  const combined = sections.join("\n\n").trim();
  return truncateNotes(combined || `SPM Self-Test ${targetTag}`);
}

if (
  import.meta.url === `file://${process.argv[1]}` ||
  process.argv[1]?.endsWith("generate-release-notes.mjs")
) {
  if (!tag) {
    process.stderr.write(
      "Usage: generate-release-notes.mjs <tag> [prevTag] [githubNotesFile]\n",
    );
    process.exit(1);
  }
  let githubNotes = "";
  if (githubNotesFile) {
    if (existsSync(githubNotesFile)) {
      githubNotes = readFileSync(githubNotesFile, "utf8");
    } else {
      process.stderr.write(
        `Warning: GitHub notes file not found: ${githubNotesFile}\n`,
      );
    }
  }
  process.stdout.write(
    `${buildReleaseNotes({ targetTag: tag, previousTag: prevTag, githubNotes })}\n`,
  );
}
