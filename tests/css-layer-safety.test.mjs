import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

const distAssetsDir = path.resolve("dist/assets");
const stylesDir = path.resolve("src/styles");

function listCssFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((name) => name.endsWith(".css"))
    .map((name) => path.join(dir, name));
}

test("built CSS keeps @layer base before @layer utilities when both are present", () => {
  const files = listCssFiles(distAssetsDir);
  assert.ok(files.length > 0, "Expected built CSS assets in dist/assets/");

  for (const file of files) {
    const css = fs.readFileSync(file, "utf8");
    const layerDeclMatch = css.match(/@layer\s+([^;{]+);/);
    if (!layerDeclMatch) continue;
    const order = layerDeclMatch[1].split(",").map((part) => part.trim());
    const baseIndex = order.indexOf("base");
    const utilitiesIndex = order.indexOf("utilities");
    if (baseIndex !== -1 && utilitiesIndex !== -1) {
      assert.ok(
        baseIndex < utilitiesIndex,
        `${path.basename(file)}: expected @layer base before @layer utilities, got: ${layerDeclMatch[1]}`,
      );
    }
  }
});

test("source stylesheets do not declare bare outline: none on :focus-visible or without replacement", () => {
  const files = listCssFiles(stylesDir);
  assert.ok(files.length > 0, "Expected CSS files in src/styles/");

  const violations = [];
  for (const file of files) {
    const css = fs.readFileSync(file, "utf8");
    const re = /([^{}]+)\{([^{}]*)\}/g;
    let match;
    while ((match = re.exec(css))) {
      const selector = match[1].trim().replace(/\s+/g, " ");
      const body = match[2];
      if (!/outline\s*:\s*none\b/.test(body)) continue;
      const hasReplacement = /box-shadow\s*:|border-color\s*:|outline-color\s*:/.test(
        body,
      );
      if (/:focus-visible\b/.test(selector) && !hasReplacement) {
        violations.push(`${path.basename(file)}: ${selector}`);
      }
    }
  }
  assert.deepEqual(
    violations,
    [],
    `Found :focus-visible rules disabling outline without replacement:\n${violations.join("\n")}`,
  );
});
