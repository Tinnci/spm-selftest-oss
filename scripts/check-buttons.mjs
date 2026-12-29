import assert from "node:assert/strict";
import zh from "../src/locales/zh-CN.json" with { type: "json" };
import { chromium } from "playwright-core";
import { createServer } from "vite";
import process from "node:process";

function auditButtons(scope) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const luminance = () => {
    const linear = Array.from(ctx.getImageData(0, 0, 1, 1).data, (value) => {
      const v = value / 255;
      return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
  };
  const paint = (color) => {
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 1, 1);
  };
  const contrast = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  const failures = [];
  let count = 0;
  const root = document.querySelector(scope);
  for (const el of root.querySelectorAll('button, [role="button"], summary')) {
    if (
      el.matches(':disabled,[aria-disabled="true"],[data-disabled]') ||
      !el.getClientRects().length ||
      getComputedStyle(el).visibility !== "visible"
    )
      continue;
    const parents = [];
    for (let p = el.parentElement; p; p = p.parentElement)
      parents.unshift(getComputedStyle(p));
    if (parents.some((s) => s.opacity === "0")) continue;
    count++;
    paint("white");
    for (const p of parents) paint(p.backgroundColor);
    const behind = luminance();
    const style = getComputedStyle(el);
    ctx.globalAlpha = Number(style.opacity);
    paint(style.backgroundColor);
    const face = luminance();
    paint(style.color);
    const ink = luminance();
    ctx.globalAlpha = 1;
    const fillRatio = contrast(behind, face);
    let textRatio = contrast(face, ink);
    for (const child of el.querySelectorAll("*")) {
      if (
        !child.getClientRects().length ||
        !Array.from(child.childNodes).some(
          (node) => node.nodeType === Node.TEXT_NODE && node.textContent.trim(),
        )
      )
        continue;
      const layers = [];
      for (let p = child; p !== el; p = p.parentElement)
        layers.unshift(getComputedStyle(p));
      if (layers.some((s) => s.opacity === "0" || s.visibility !== "visible"))
        continue;
      paint("white");
      for (const p of [...parents, style, ...layers]) paint(p.backgroundColor);
      const background = luminance();
      paint(layers.at(-1).color);
      textRatio = Math.min(textRatio, contrast(background, luminance()));
    }
    const label =
      el.dataset.sample ||
      el.getAttribute("aria-label") ||
      el.textContent.trim().slice(0, 40) ||
      el.className;
    if (
      !el.textContent.trim() &&
      !el.getAttribute("aria-label") &&
      !el.getAttribute("aria-labelledby") &&
      !el.getAttribute("title")
    ) {
      failures.push(`${label || el.tagName} (missing accessible name)`);
    }
    if (el.tagName === "SUMMARY") {
      if (style.listStyleType !== "none") {
        failures.push(
          `${label} (native summary disclosure marker: list-style-type=${style.listStyleType})`,
        );
      }
      if (!el.querySelector("svg")) {
        failures.push(`${label} (summary missing vector chevron icon)`);
      }
      const rects = Array.from(el.children)
        .filter((child) => {
          const cs = getComputedStyle(child);
          return cs.display !== "none" && cs.visibility === "visible";
        })
        .map((child) => child.getBoundingClientRect())
        .filter((r) => r.width > 0 && r.height > 0);
      for (let i = 0; i < rects.length; i++) {
        for (let j = i + 1; j < rects.length; j++) {
          const a = rects[i];
          const b = rects[j];
          const overlapX =
            Math.min(a.right, b.right) - Math.max(a.left, b.left);
          const overlapY =
            Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
          if (overlapX > 1 && overlapY > 1) {
            failures.push(`${label} (overlapping summary children)`);
          }
        }
      }
    }
    const minTextRatio = el.textContent.trim() ? 4.5 : 3;
    if (fillRatio < 1.1 || textRatio < minTextRatio) {
      const reasons = [];
      if (fillRatio < 1.1) reasons.push(`fill ${fillRatio.toFixed(2)} < 1.10`);
      if (textRatio < minTextRatio) {
        reasons.push(
          `foreground ${textRatio.toFixed(2)} < ${minTextRatio.toFixed(2)}`,
        );
      }
      failures.push(`${label} (${reasons.join(", ")})`);
    }
  }
  for (const row of root.querySelectorAll(".selftest-check-row")) {
    if (!row.getClientRects().length) continue;
    const kids = Array.from(row.children).filter((child) => {
      const cs = getComputedStyle(child);
      return cs.display !== "none" && cs.visibility === "visible";
    });
    if (kids.length > 3) {
      failures.push(
        `.selftest-check-row has ${kids.length} direct children (expected <= 3 for 3-col grid)`,
      );
    }
    const rects = kids
      .map((child) => child.getBoundingClientRect())
      .filter((r) => r.width > 0 && r.height > 0);
    for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) {
        const a = rects[i];
        const b = rects[j];
        const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (overlapX > 1 && overlapY > 1) {
          failures.push(
            `.selftest-check-row direct children overlap (${row.textContent.trim().slice(0, 40)})`,
          );
        }
      }
    }
  }
  return { count, failures };
}

async function addSamples() {
  const { buttonVariants } = await import("/src/components/ui/button.tsx");
  const samples = document.createElement("section");
  samples.id = "control-samples";
  document.body.append(samples);
  for (const surface of [
    "card",
    "background",
    "muted",
    "surface",
    "secondary",
  ]) {
    const panel = document.createElement("div");
    panel.style.background = `var(--${surface})`;
    samples.append(panel);
    for (const variant of [
      "default",
      "secondary",
      "outline",
      "ghost",
      "destructive",
      "link",
    ]) {
      const el = document.createElement("button");
      el.className = buttonVariants({ variant });
      el.textContent = `${variant} on ${surface}`;
      panel.append(el);
    }
  }
  for (const sample of [
    "selftest-tabs > tab",
    "selftest-diff-scopes > scope",
    "selftest-record-item > selftest-record-btn",
    "selftest-copy-value",
    "selftest-pin-btn",
    "selftest-pin-btn is-pinned",
    "selftest-quick-compare",
    "selftest-search-clear",
    "selftest-meta-chip",
    "selftest-kv-value",
    "selftest-launcher-pill",
    "selftest-launcher-row",
    "selftest-filter-pill",
    "selftest-baseline-trigger",
    "selftest-verdict-pill",
    "selftest-cdd-prop-btn",
    "selftest-mono-item",
    "selftest-launcher-child-chip",
    "selftest-pre-copy",
    "selftest-launcher-tile",
    "selftest-drm-fact-btn",
    "selftest-verdict-pill is-pass",
    "selftest-verdict-pill is-fail",
    "selftest-diff-scopes > is-active",
    "selftest-tabs > is-active",
    "review-section-trigger",
    "review-choice-button",
    "flash-mode-toggle > flash-mode-toggle-btn",
    "window-controls > close",
    "ui-toast-close",
    "settings-hub-nav-item",
  ]) {
    const [parent, cls] = sample.includes(" > ")
      ? sample.split(" > ")
      : ["", sample];
    const wrap = document.createElement("div");
    wrap.style.background = "var(--card)";
    const host = document.createElement("div");
    host.className = parent;
    const btn = document.createElement("button");
    btn.className = cls;
    btn.dataset.sample = sample;
    btn.textContent = sample;
    host.append(btn);
    wrap.append(host);
    samples.append(wrap);
  }
}

let browser;
const server = await createServer({
  server: { host: "127.0.0.1", port: 0, strictPort: false, hmr: false },
  logLevel: "error",
});
try {
  await server.listen();
  browser = await chromium.launch();
  const page = await browser.newPage({
    viewport: { width: 1600, height: 900 },
    reducedMotion: "reduce",
    locale: "zh-CN",
  });
  page.setDefaultTimeout(20000);
  const url = server.resolvedUrls.local[0];
  await page.goto(url);
  await page.locator(".appbar").waitFor();
  await page.addStyleTag({
    content: "* { animation: none !important; transition: none !important; }",
  });
  async function check(view, scope) {
    for (const mode of ["light", "dark"]) {
      await page.evaluate(
        (dark) => document.documentElement.classList.toggle("dark", dark),
        mode === "dark",
      );
      const { count, failures } = await page.evaluate(auditButtons, scope);
      console.log(
        `${view} ${mode}: ${count} controls, ${failures.length} issues`,
      );
      if (!count || failures.length) {
        process.exitCode = 1;
        for (const issue of new Set(failures)) {
          if (process.env.GITHUB_ACTIONS === "true") {
            console.error(
              `::error title=check-buttons (${view} ${mode})::${issue}`,
            );
          } else {
            console.error(issue);
          }
        }
      }
    }
  }
  await check("app", "#root");
  const cleanup = await page.evaluateHandle(async () => {
    const { mountChecksPanel } = await import("/tests/checks-panel.tsx");
    return mountChecksPanel();
  });
  const panel = page.locator("#checks-sample");
  const jump = panel.locator(".selftest-check-jump-btn");
  await jump.waitFor();
  await check("checks", "#checks-sample .selftest-checks");
  for (const reducedMotion of ["no-preference", "reduce"]) {
    await page.emulateMedia({ reducedMotion });
    const row = panel.locator(".selftest-check-row.is-error");
    const box = await row.boundingBox();
    const before = await panel.getAttribute("data-jumps");
    for (const x of [12, 52, box.width / 2]) {
      await page.mouse.move(box.x + x, box.y + box.height / 2);
      assert.equal(await jump.evaluate((el) => el.matches(":hover")), false);
      await page.mouse.down();
      const active = await jump.evaluate((el) => el.matches(":active"));
      await page.mouse.up();
      assert.equal(active, false);
      assert.equal(await panel.getAttribute("data-jumps"), before);
    }
    await jump.click();
    assert.equal(
      await panel.getAttribute("data-jumps"),
      String(Number(before) + 1),
    );
  }
  const filter = panel.locator(".selftest-check-filter.is-error");
  await filter.click();
  await panel.locator("h2").click();
  assert.equal(await filter.getAttribute("aria-pressed"), "true");
  await jump.press("Enter");
  assert.equal(await panel.getAttribute("data-jumps"), "3");
  await panel.locator(".selftest-checks-toggle").click();
  await panel.locator("h2").click();
  assert.equal(
    await panel
      .locator(".selftest-checks-toggle")
      .getAttribute("aria-expanded"),
    "false",
  );
  await panel.locator("[data-focus-issues]").click();
  assert.equal(await filter.getAttribute("aria-pressed"), "false");
  await panel.locator(".selftest-check-row.is-warn").waitFor();
  await cleanup.evaluate((dispose) => dispose());
  await cleanup.dispose();
  await page.evaluate(async () => {
    const { mountCopyLayout } = await import("/tests/copy-layout.tsx");
    mountCopyLayout();
  });
  const layout = page.locator("#copy-layout");
  await layout.locator(".selftest-copy-value").first().waitFor();
  for (const width of [1440, 360, 800]) {
    const failures = await layout.evaluate(async (container, width) => {
      const { measureCopyLayout } = await import("/tests/copy-layout.tsx");
      container.style.width = width + "px";
      await document.fonts.ready;
      await new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      );
      return measureCopyLayout(container);
    }, width);
    assert.deepEqual(
      failures,
      [],
      "Copy spacing at " + width + "px: " + failures.join(", "),
    );
    console.log("Copy spacing at " + width + "px passed");
  }
  await check("copy", "#copy-layout");
  await page
    .getByRole("button", { name: zh["selftest.newCollect"], exact: true })
    .click();
  const collection = page.locator(".selftest-collect-dialog");
  await collection.waitFor();
  await check("collection", ".selftest-collect-dialog");
  await collection
    .getByRole("button", { name: zh["selftest.pf.mode"] })
    .click();
  await collection.getByLabel(zh["selftest.pf.path"]).fill("D:/release");
  await check("offline preflight", ".selftest-collect-dialog");
  await page.keyboard.press("Escape");
  await collection.waitFor({ state: "hidden" });
  await page
    .locator(".appbar")
    .getByRole("button", { name: zh["nav.guide"], exact: true })
    .click();
  await page.locator(".guide-page").waitFor();
  await check("guide", ".guide-page");
  const guide = page.locator(".guide-page");
  for (const width of [340, 780, 1140]) {
    await guide.evaluate((el, width) => {
      el.style.width = width + "px";
    }, width);
    for (const name of ["SMR", zh["guide.all"]]) {
      await guide.getByRole("button", { name, exact: true }).click();
      const clipped = await guide.evaluate((el) =>
        [
          el,
          ...el.querySelectorAll("table, th, td, button, .guide-table-wrap"),
        ].some(
          (node) => node.clientWidth && node.scrollWidth > node.clientWidth + 1,
        ),
      );
      assert.equal(
        clipped,
        false,
        "Guide overflow at " + width + "px in " + name,
      );
    }
  }
  await guide.evaluate((el) => el.style.removeProperty("width"));
  await page
    .locator(".appbar")
    .getByRole("button", { name: zh["nav.settings"], exact: true })
    .click();
  const settings = page.locator(".app-settings-dialog");
  await settings.waitFor();
  await settings.locator("details").evaluateAll((groups) =>
    groups.forEach((group) => {
      group.open = true;
    }),
  );
  await check("settings", ".app-settings-dialog");
  await page.evaluate(async () => {
    const { mountLongNames } = await import("/tests/copy-layout.tsx");
    mountLongNames();
  });
  const names = page.locator("#long-names");
  const expand = names.locator("button[aria-expanded]");
  await expand.waitFor();
  const files = names.locator('button[title^="/src/"]');
  assert.equal(await files.count(), 5);
  await expand.evaluate((el) => el.click());
  await files.nth(5).waitFor();
  for (const width of [320, 800, 1440]) {
    const clipped = await names.evaluate((root, width) => {
      root.style.width = width + "px";
      return [root, ...root.querySelectorAll("button, strong, span, div")]
        .filter(
          (el) =>
            el.clientWidth &&
            (el.scrollWidth > el.clientWidth + 1 ||
              el.scrollHeight > el.clientHeight + 1),
        )
        .map(
          (el) =>
            el.tagName +
            "." +
            el.classList[0] +
            " " +
            el.scrollWidth +
            "×" +
            el.scrollHeight +
            " in " +
            el.clientWidth +
            "×" +
            el.clientHeight,
        );
    }, width);
    assert.deepEqual(
      clipped,
      [],
      "Clipped content at " + width + "px: " + clipped.join(", "),
    );
  }
  await check("long names", "#long-names");
  await page.evaluate(addSamples);
  await check("samples", "#control-samples");
  await page.evaluate(() => {
    const probes = document.createElement("div");
    probes.id = "negative-controls";
    probes.style.backgroundColor = "white";
    probes.innerHTML =
      '<button style="background:white;color:black">same fill</button><button style="background:black;color:black">same text</button><button style="background:black;color:white"><span style="color:black">nested</span></button>';
    document.body.append(probes);
  });
  const negative = await page.evaluate(auditButtons, "#negative-controls");
  assert.equal(
    negative.failures.length,
    3,
    "The audit missed a color collision",
  );
} finally {
  await browser?.close();
  await server.close();
}
