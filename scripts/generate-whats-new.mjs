#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const ALLOWED_VISUALS = new Set(["preflight", "mada", "safety"]);
const MAX_POINTS = 4;

export function sanitizeImageUrl(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:") return parsed.toString();
    return null;
  } catch {
    return null;
  }
}

function normalizeTag(raw) {
  const value = String(raw ?? "").trim();
  if (!value) return "";
  return value.startsWith("v") ? value : `v${value}`;
}

function slugify(value, fallback) {
  const slug = String(value ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || fallback;
}

function parseMetaLines(block) {
  const meta = {};
  for (const rawLine of block.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = line.match(/^([a-z_]+)\s*:\s*(.+)$/i);
    if (!match) continue;
    meta[match[1].toLowerCase()] = match[2].trim();
  }
  return meta;
}

function parseSlideBody(rawBody) {
  const [enPart = "", zhPart = ""] = rawBody.split(/<!--\s*zh\s*-->/i, 2);
  let image = null;
  let alt = null;
  const descriptionLines = [];
  const points = [];
  const pointsZh = [];

  for (const rawLine of enPart.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const imgMatch = line.match(/^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)$/);
    if (imgMatch && !image) {
      image = sanitizeImageUrl(imgMatch[2]);
      alt = imgMatch[1].trim() || null;
      continue;
    }
    const bulletMatch = line.match(/^[-*]\s+(.+)$/);
    if (bulletMatch) {
      if (points.length < MAX_POINTS) points.push(bulletMatch[1].trim());
      continue;
    }
    if (!line.startsWith("<!--") && descriptionLines.length === 0) {
      descriptionLines.push(line);
    }
  }

  for (const rawLine of zhPart.split(/\r?\n/)) {
    const line = rawLine.trim();
    const bulletMatch = line.match(/^[-*]\s+(.+)$/);
    if (bulletMatch && pointsZh.length < MAX_POINTS) {
      pointsZh.push(bulletMatch[1].trim());
    }
  }

  return {
    image,
    alt,
    description: descriptionLines.join(" ").trim(),
    points,
    pointsZh,
  };
}

function parseCommentSlides(sectionText) {
  const scoped = sectionText.match(
    /<!--\s*whats-new:start\s*-->([\s\S]*?)<!--\s*whats-new:end\s*-->/i,
  );
  const region = scoped ? scoped[1] : sectionText;
  const headerMeta = {};
  for (const match of region.matchAll(
    /<!--\s*(title|title_zh|subtitle|subtitle_zh|version|id|published_at)\s*:\s*([^>]+?)\s*-->/gi,
  )) {
    headerMeta[match[1].toLowerCase()] = match[2].trim();
  }

  const slides = [];
  const slideRegex =
    /<!--\s*slide:\s*([\s\S]*?)-->([\s\S]*?)<!--\s*\/slide\s*-->/gi;
  let index = 0;
  for (const match of region.matchAll(slideRegex)) {
    const meta = parseMetaLines(match[1]);
    const body = parseSlideBody(match[2]);
    const title = meta.title || "";
    const description = meta.description || body.description;
    if (!title || !description) continue;
    const visual = ALLOWED_VISUALS.has(meta.visual) ? meta.visual : null;
    const image = sanitizeImageUrl(meta.image) ?? body.image;
    const alt = meta.alt || body.alt || null;
    const altZh = meta.alt_zh || alt;
    const id = slugify(meta.id || title, `slide-${index + 1}`);
    slides.push({
      id,
      badge: meta.badge || null,
      badgeZh: meta.badge_zh || meta.badge || null,
      title,
      titleZh: meta.title_zh || title,
      description,
      descriptionZh: meta.description_zh || description,
      image,
      alt,
      altZh,
      visual,
      points: body.points,
      pointsZh: body.pointsZh.length > 0 ? body.pointsZh : body.points,
    });
    index += 1;
  }

  return { headerMeta, slides };
}

function parseMarkdownFallbackSlides(sectionText) {
  const header = /^(#{2,3})\s+What'?s\s+New\b[^\n]*\n/im.exec(sectionText);
  if (!header) return { headerMeta: {}, slides: [] };
  const level = header[1].length;
  const rest = sectionText.slice(header.index + header[0].length);
  const stopRegex = new RegExp(`^#{1,${level}}\\s+`, "m");
  const stopMatch = stopRegex.exec(rest);
  const content = stopMatch ? rest.slice(0, stopMatch.index) : rest;

  const slides = [];
  const slideHeading = new RegExp(
    `^#{${level + 1}}\\s+([^\\n]+)\\n([\\s\\S]*?)(?=^#{${level + 1}}\\s+|(?![\\s\\S]))`,
    "gm",
  );
  let index = 0;
  for (const match of content.matchAll(slideHeading)) {
    const title = match[1].trim();
    const body = parseSlideBody(match[2]);
    if (!title || !body.description) continue;
    slides.push({
      id: slugify(title, `slide-${index + 1}`),
      badge: null,
      badgeZh: null,
      title,
      titleZh: title,
      description: body.description,
      descriptionZh: body.description,
      image: body.image,
      alt: body.alt,
      altZh: body.alt,
      visual: null,
      points: body.points,
      pointsZh: body.points,
    });
    index += 1;
  }

  return { headerMeta: {}, slides };
}

function splitChangelogSections(markdown) {
  const normalized = markdown.replace(/\r\n/g, "\n");
  const matches = Array.from(
    normalized.matchAll(
      /^##\s+\[?(v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\]?(?:\s*\(([^)]+)\))?[^\n]*$/gm,
    ),
  );
  return matches.map((match, idx) => {
    const start = match.index + match[0].length;
    const end =
      idx + 1 < matches.length ? matches[idx + 1].index : normalized.length;
    return {
      version: normalizeTag(match[1]),
      publishedAt: (match[2] ?? "").trim() || null,
      body: normalized.slice(start, end),
    };
  });
}

export function parseWhatsNewMarkdown(markdown, options = {}) {
  const normalized = String(markdown ?? "").replace(/\r\n/g, "\n");
  const requestedTag = normalizeTag(options.tag);
  const sections = splitChangelogSections(normalized);

  let selectedSection = null;
  if (sections.length > 0) {
    if (requestedTag) {
      selectedSection =
        sections.find((section) => section.version === requestedTag) ?? null;
      if (!selectedSection) {
        if (options.strictTag) {
          throw new Error(
            `Requested tag ${requestedTag} not found in changelog sections.`,
          );
        }
        process.stderr.write(
          `Warning: requested tag ${requestedTag} not found in changelog sections; falling back to ${sections[0].version}.\n`,
        );
      }
    }
    if (!selectedSection && !options.strictTag) {
      selectedSection = sections[0];
    }
  }

  const candidateText = selectedSection ? selectedSection.body : normalized;
  let parsed = parseCommentSlides(candidateText);
  if (parsed.slides.length === 0) {
    parsed = parseMarkdownFallbackSlides(candidateText);
  }
  if (parsed.slides.length === 0) {
    return null;
  }

  const version = normalizeTag(
    parsed.headerMeta.version ||
      selectedSection?.version ||
      requestedTag ||
      options.defaultVersion ||
      "v0.0.0",
  );
  const id = parsed.headerMeta.id || version;
  const publishedAt =
    parsed.headerMeta.published_at || selectedSection?.publishedAt || null;

  return {
    id,
    version,
    publishedAt,
    title: parsed.headerMeta.title || "What's new",
    titleZh:
      parsed.headerMeta.title_zh || parsed.headerMeta.title || "新功能速览",
    subtitle:
      parsed.headerMeta.subtitle ||
      "Highlights from the latest desktop release.",
    subtitleZh:
      parsed.headerMeta.subtitle_zh ||
      parsed.headerMeta.subtitle ||
      "当前版本的主要功能与改进亮点。",
    slides: parsed.slides,
  };
}

function readPackageVersion() {
  try {
    const pkg = JSON.parse(
      readFileSync(resolve(process.cwd(), "package.json"), "utf8"),
    );
    return normalizeTag(pkg.version);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(
      `Warning: failed to read package.json version (${message}); defaulting to v0.0.0.\n`,
    );
    return "v0.0.0";
  }
}

export function generateWhatsNew({
  changelogPath = resolve(process.cwd(), "CHANGELOG.md"),
  releaseFile = "",
  tag = "",
  outPath = resolve(process.cwd(), "src/generated/whats-new.json"),
} = {}) {
  const defaultVersion = readPackageVersion();
  let manifest = null;

  if (releaseFile) {
    if (!existsSync(releaseFile)) {
      process.stderr.write(
        `Warning: release file not found: ${releaseFile}; falling back to ${changelogPath}.\n`,
      );
    } else {
      const releaseText = readFileSync(releaseFile, "utf8");
      manifest = parseWhatsNewMarkdown(releaseText, {
        tag: tag || defaultVersion,
        defaultVersion,
      });
      if (!manifest) {
        process.stderr.write(
          `Warning: could not parse What's New slides from release file ${releaseFile}; falling back to ${changelogPath}.\n`,
        );
      }
    }
  }

  if (!manifest && changelogPath && existsSync(changelogPath)) {
    const changelogText = readFileSync(changelogPath, "utf8");
    manifest = parseWhatsNewMarkdown(changelogText, {
      tag,
      defaultVersion,
      strictTag: false,
    });
  }

  if (!manifest) {
    throw new Error(
      `No What's New slides found in ${releaseFile || changelogPath}`,
    );
  }

  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  return manifest;
}

function parseCliArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--changelog" && argv[i + 1]) {
      args.changelogPath = resolve(argv[++i]);
    } else if (token === "--release-file" && argv[i + 1]) {
      args.releaseFile = resolve(argv[++i]);
    } else if (token === "--tag" && argv[i + 1]) {
      args.tag = argv[++i];
    } else if (token === "--out" && argv[i + 1]) {
      args.outPath = resolve(argv[++i]);
    }
  }
  return args;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const options = parseCliArgs(process.argv.slice(2));
  const manifest = generateWhatsNew(options);
  process.stdout.write(
    `Generated whats-new manifest ${manifest.id} (${manifest.slides.length} slides).\n`,
  );
}
