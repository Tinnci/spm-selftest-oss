import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { chromium } from "playwright-core";
import { build as viteBuild, createServer } from "vite";

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ico": "image/x-icon",
};

function parseArgs(argv) {
  const args = {
    out: null,
    records: 2000,
    mode: null,
    dist: "dist",
  };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--out" && argv[i + 1]) {
      args.out = argv[++i];
    } else if (token === "--records" && argv[i + 1]) {
      const value = Number(argv[++i]);
      if (Number.isFinite(value) && value > 0) args.records = Math.floor(value);
    } else if (token === "--mode" && argv[i + 1]) {
      args.mode = argv[++i];
    } else if (token === "--dist" && argv[i + 1]) {
      args.dist = argv[++i];
      if (!args.mode) args.mode = "dist";
    }
  }
  if (!args.mode) args.mode = "profiling";
  return args;
}

function round(value, places = 3) {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}

function percentile(values, p) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1),
  );
  return round(sorted[idx]);
}

function serveStatic(rootDir) {
  const resolvedRoot = path.resolve(rootDir);
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const urlPath = (req.url ?? "/").split("?")[0];
      const safePath = path
        .normalize(decodeURIComponent(urlPath))
        .replace(/^(\.\.(\/|\\|$))+/, "");
      let filePath = path.join(resolvedRoot, safePath);
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        filePath = path.join(resolvedRoot, "index.html");
      }
      if (!fs.existsSync(filePath)) {
        res.statusCode = 404;
        res.end("Not found");
        return;
      }
      const ext = path.extname(filePath).toLowerCase();
      res.setHeader(
        "Content-Type",
        MIME_TYPES[ext] ?? "application/octet-stream",
      );
      fs.createReadStream(filePath).pipe(res);
    });
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve({
        url: `http://127.0.0.1:${address.port}/`,
        close: () =>
          new Promise((done) => {
            server.close(() => done());
          }),
      });
    });
  });
}

async function prepareServer(args) {
  if (args.mode === "dev") {
    const server = await createServer({
      server: { host: "127.0.0.1", port: 0, strictPort: false, hmr: false },
      logLevel: "error",
    });
    await server.listen();
    return {
      url: server.resolvedUrls.local[0],
      close: () => server.close(),
    };
  }

  if (args.mode === "dist") {
    if (!fs.existsSync(path.join(args.dist, "index.html"))) {
      throw new Error(
        `Built app not found at ${path.resolve(args.dist, "index.html")}`,
      );
    }
    return serveStatic(args.dist);
  }

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "spm-perf-ui-"));
  await viteBuild({
    configFile: path.resolve("vite.config.ts"),
    mode: "production",
    logLevel: "error",
    resolve: {
      alias: {
        "@": path.resolve("src"),
        "react-dom/client": "react-dom/profiling",
      },
    },
    build: {
      outDir: tempDir,
      emptyOutDir: true,
    },
  });
  const staticServer = await serveStatic(tempDir);
  return {
    url: staticServer.url,
    close: async () => {
      await staticServer.close();
      fs.rmSync(tempDir, { recursive: true, force: true });
    },
  };
}

function readAnnouncementId() {
  try {
    const manifest = JSON.parse(
      fs.readFileSync(path.resolve("src/generated/whats-new.json"), "utf8"),
    );
    return typeof manifest.id === "string" ? manifest.id : "";
  } catch {
    return "";
  }
}

function metricsMap(result) {
  const map = {};
  for (const item of result.metrics ?? []) {
    map[item.name] = item.value;
  }
  return map;
}

function summarizeProfiler(components) {
  const summary = {};
  for (const [id, stats] of Object.entries(components ?? {})) {
    summary[id] = {
      renderCount: stats.renderCount,
      mountCount: stats.mountCount,
      updateCount: stats.updateCount,
      actualDuration: round(stats.actualDuration),
      baseDuration: round(stats.baseDuration),
      maxActualDuration: round(stats.maxActualDuration),
      lastActualDuration: round(stats.lastActualDuration),
      p95CommitMs: percentile(stats.commits ?? [], 95),
    };
  }
  return summary;
}

function summarizeIpc(entries) {
  const commands = {};
  let overheadWarningCount = 0;
  for (const entry of entries ?? []) {
    if (entry.overheadWarning) overheadWarningCount += 1;
    const item = commands[entry.command] ?? {
      count: 0,
      totalMs: 0,
      maxMs: 0,
      overheadWarnings: 0,
    };
    item.count += 1;
    item.totalMs = round(item.totalMs + entry.durationMs);
    if (entry.durationMs > item.maxMs) item.maxMs = round(entry.durationMs);
    if (entry.overheadWarning) item.overheadWarnings += 1;
    commands[entry.command] = item;
  }
  return {
    count: (entries ?? []).length,
    overheadWarningCount,
    commands,
  };
}

function buildInitScript() {
  return ({ count, seenId }) => {
    globalThis.__SPM_PERF__ = true;
    globalThis.isTauri = true;
    localStorage.setItem(
      "spm.selftest.preferences.v1",
      JSON.stringify({
        guideDismissed: true,
        lastSeenAnnouncement: seenId,
      }),
    );

    const callbacks = new Map();
    const listeners = new Map();
    let nextCbId = 1;
    let nextListenerId = 1;

    const testTypes = ["IR", "MR", "SMR", "LR"];
    const statuses = ["pass", "warn", "error", "unknown"];
    const verdicts = ["pass", "pending", "fail"];
    const reviewStates = ["ready", "pending", "stale", "blocked"];

    const records = Array.from({ length: count }, (_, index) => {
      const modelGroup = (index % 8) + 1;
      const day = String((index % 28) + 1).padStart(2, "0");
      const month = String((index % 12) + 1).padStart(2, "0");
      const id = `rec-${String(index).padStart(4, "0")}`;
      const testType = testTypes[index % testTypes.length];
      const model = `Model-${modelGroup}`;
      const code = index === 8 ? "M100" : `M${modelGroup}0${index % 3}`;
      const collectedAt =
        index === 0
          ? "2026-12-28T23:59:00Z"
          : `2026-${month}-${day}T10:${String(index % 60).padStart(2, "0")}:00Z`;
      return {
        id,
        collected_at: collectedAt,
        name: `Alpha-${String(index).padStart(4, "0")} ${testType} ${model}`,
        serial: `SER${String(index).padStart(5, "0")}`,
        note: index % 5 === 0 ? "regression check" : "",
        test_type: testType,
        tags: index % 4 === 0 ? ["baseline"] : [],
        model_code: code,
        ota_version: `V${(index % 4) + 1}.${index % 10}.0`,
        verdict: verdicts[index % verdicts.length],
        check_status: statuses[index % statuses.length],
        check_errors: index % 4 === 2 ? 1 : 0,
        check_warnings: index % 4 === 1 ? 2 : 0,
        rules_version: 2,
        baseline_id:
          index === 0 && count > 8 ? "rec-0008" : index === 8 ? "" : "rec-0008",
        evaluation_mode: "auto",
        locked_baseline: index === 8,
        patch_reference: "2026-12-01",
        patch_valid_days: 90,
        model,
        build: `BP2A.250605.${String(index % 999).padStart(3, "0")}`,
        android: "16",
        gms: "202611",
        patch: "2026-12-01",
        package_count: 200,
        feature_count: 80,
        review_status: reviewStates[index % reviewStates.length],
        review_pending: index % 4 === 0 ? 0 : 2,
        soc_vendor: index % 2 === 0 ? "MTK" : "UNISOC",
        soc_model: index % 2 === 0 ? "MT6789" : "T606",
        device: `dev_${modelGroup}`,
        build_type: "user",
      };
    });

    const recordsById = new Map(records.map((item) => [item.id, item]));

    function buildDetail(id) {
      const summary = recordsById.get(id) ?? records[0];
      const packages = Array.from(
        { length: 200 },
        (_, i) => `com.example.pkg${String(i).padStart(3, "0")}`,
      );
      const features = Array.from(
        { length: 80 },
        (_, i) => `android.hardware.feature_${String(i).padStart(2, "0")}`,
      );
      const cddProps = {};
      for (let i = 0; i < 120; i += 1) {
        cddProps[`ro.vendor.cdd.prop_${String(i).padStart(3, "0")}`] =
          i % 7 === 0 ? `val-${summary.model}-${i}` : `const-${i}`;
      }
      return {
        id: summary.id,
        collected_at: summary.collected_at,
        name: summary.name,
        serial: summary.serial,
        adb_path: "adb",
        adb_version: "35.0.0",
        note: summary.note,
        test_type: summary.test_type,
        tags: summary.tags,
        model_code: summary.model_code,
        ota_version: summary.ota_version,
        verdict: summary.verdict,
        baseline_id: summary.baseline_id,
        evaluation_mode: summary.evaluation_mode,
        mada_lock_scope: "applicable",
        locked_baseline: summary.locked_baseline,
        patch_reference: summary.patch_reference,
        patch_valid_days: summary.patch_valid_days,
        rules_version: 2,
        checks: [
          {
            level: "warn",
            code: "preview_sdk_nonzero",
            params: { value: "1" },
          },
          {
            level: "pass",
            code: "crypto_encrypted",
            params: { value: "encrypted" },
          },
        ],
        fields: {
          model: summary.model,
          device: summary.device,
          build: summary.build,
          android: summary.android,
          gms: summary.gms,
          patch: summary.patch,
          fingerprint: `brand/${summary.device}/${summary.device}:16/${summary.build}/eng:user/release-keys`,
        },
        cdd_props: cddProps,
        drm_facts: ["Widevine: L1", "HDCP: 2.3"],
        drm_sections: [{ name: "Widevine", lines: ["securityLevel=L1"] }],
        packages,
        features,
      };
    }

    function buildDiff(leftId, rightId) {
      const cddDiffs = Array.from({ length: 40 }, (_, i) => ({
        key: `ro.vendor.cdd.prop_${String(i * 3).padStart(3, "0")}`,
        left: `old-${i}`,
        right: `new-${i}`,
      }));
      const samePkgs = Array.from(
        { length: 140 },
        (_, i) => `com.example.pkg${String(i).padStart(3, "0")}`,
      );
      const addedPkgs = Array.from(
        { length: 60 },
        (_, i) => `com.example.added_${String(i).padStart(2, "0")}`,
      );
      const removedPkgs = Array.from(
        { length: 60 },
        (_, i) => `com.example.removed_${String(i).padStart(2, "0")}`,
      );
      const sameFeats = Array.from(
        { length: 50 },
        (_, i) => `android.hardware.feature_${String(i).padStart(2, "0")}`,
      );
      const addedFeats = Array.from(
        { length: 30 },
        (_, i) => `android.hardware.added_${String(i).padStart(2, "0")}`,
      );
      const removedFeats = Array.from(
        { length: 30 },
        (_, i) => `android.hardware.removed_${String(i).padStart(2, "0")}`,
      );
      return {
        left_id: leftId,
        right_id: rightId,
        field_changes: [
          { key: "build", left: "BP2A.250605.000", right: "BP2A.250605.001" },
          { key: "patch", left: "2026-11-01", right: "2026-12-01" },
        ],
        key_fields: [],
        cdd_prop_diffs: cddDiffs,
        cdd_readonly_props: [],
        cdd_props_left_present: true,
        cdd_props_right_present: true,
        drm_facts_added: ["HDCP: 2.3"],
        drm_facts_removed: ["HDCP: 2.2"],
        packages_added: addedPkgs,
        packages_removed: removedPkgs,
        packages_unchanged: samePkgs.length,
        packages_same: samePkgs,
        features_added: addedFeats,
        features_removed: removedFeats,
        features_unchanged: sameFeats.length,
        features_same: sameFeats,
      };
    }

    function emitPerfEvent(op, durationMs) {
      const eventListeners = listeners.get("self-test:perf") ?? [];
      for (const cbId of eventListeners) {
        const fn = callbacks.get(cbId);
        if (typeof fn === "function") {
          fn({
            event: "self-test:perf",
            id: cbId,
            payload: { op, durationMs, errorCode: null, meta: {} },
          });
        }
      }
    }

    window.__TAURI_INTERNALS__ = {
      metadata: {
        currentWindow: { label: "main" },
        currentWebview: { label: "main", windowLabel: "main" },
      },
      convertFileSrc: (filePath) => filePath,
      transformCallback: (callback) => {
        const id = nextCbId++;
        callbacks.set(id, callback);
        return id;
      },
      unregisterCallback: (id) => {
        callbacks.delete(id);
      },
      invoke: async (cmd, args = {}) => {
        const started = performance.now();
        if (cmd === "plugin:event|listen") {
          const id = nextListenerId++;
          const list = listeners.get(args.event) ?? [];
          list.push(args.handler);
          listeners.set(args.event, list);
          return id;
        }
        if (cmd === "plugin:event|unlisten") {
          return undefined;
        }
        if (cmd === "plugin:app|version") {
          return "0.0.0-perf";
        }
        if (cmd === "host_perf_profile") {
          return {
            tier: "normal",
            staticScore: 65,
            logicalCores: 8,
            totalRamMb: 16384,
            availRamMb: 8192,
            memoryLoadPct: 50,
            diskHasSeekPenalty: false,
            reasons: [],
          };
        }
        if (cmd === "app_log_append") return undefined;
        if (cmd === "plugin:spm-selftest|self_test_env") {
          return {
            adb_found: false,
            adb_on_path: false,
            adb_path: "",
            adb_version: "",
            devices: [],
            error: null,
          };
        }
        if (cmd === "plugin:spm-selftest|self_test_list") {
          emitPerfEvent("self_test_list", performance.now() - started);
          return records;
        }
        if (cmd === "plugin:spm-selftest|self_test_get") {
          const detail = buildDetail(args.id ?? records[0]?.id);
          emitPerfEvent("self_test_get", performance.now() - started);
          return detail;
        }
        if (cmd === "plugin:spm-selftest|self_test_diff") {
          const diff = buildDiff(
            args.leftId ?? args.left_id ?? records[0]?.id,
            args.rightId ?? args.right_id ?? records[1]?.id,
          );
          emitPerfEvent("self_test_diff", performance.now() - started);
          return diff;
        }
        if (cmd === "plugin:spm-selftest|self_test_review_plan") {
          return {
            record_id: args.id ?? records[0]?.id ?? "",
            baseline_id: args.baselineId ?? "",
            fingerprint: "fp-perf",
            rule_version: "2",
            stale: false,
            ready: true,
            reviewer: "",
            updated_at: "",
            vendor_boot_required: false,
            vendor_boot_backup_recommended: false,
            artifacts: {
              vendor_boot_debug: {
                path: "",
                sha256: "",
                note: "",
                checked: false,
              },
            },
            items: [],
            counts: {
              total: 0,
              required: 0,
              confirmed: 0,
              waived: 0,
              pending: 0,
              stale: 0,
            },
          };
        }
        if (cmd === "plugin:spm-selftest|self_test_review_status") {
          return [];
        }
        return null;
      },
    };

    const longTasks = [];
    let fpsState = { active: false, rafId: 0, frames: 0, start: 0, end: 0 };

    let longTaskObserverError = null;
    if (typeof PerformanceObserver === "function") {
      try {
        const observer = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            if (entry.duration >= 50) {
              longTasks.push({
                startTime: Math.round(entry.startTime * 1000) / 1000,
                duration: Math.round(entry.duration * 1000) / 1000,
                name: entry.name,
              });
            }
          }
        });
        observer.observe({ type: "longtask", buffered: true });
      } catch (error) {
        longTaskObserverError = String(error);
      }
    }

    const tick = (ts) => {
      if (!fpsState.active) return;
      if (fpsState.start === 0) fpsState.start = ts;
      fpsState.end = ts;
      fpsState.frames += 1;
      fpsState.rafId = requestAnimationFrame(tick);
    };

    globalThis.__SPM_PERF_HARNESS__ = {
      startScenario: () => {
        longTasks.length = 0;
        globalThis.__SPM_PERF_API__?.reset();
        fpsState = { active: true, rafId: 0, frames: 0, start: 0, end: 0 };
        fpsState.rafId = requestAnimationFrame(tick);
      },
      stopScenario: () => {
        fpsState.active = false;
        if (fpsState.rafId) cancelAnimationFrame(fpsState.rafId);
        const spanMs = Math.max(0, fpsState.end - fpsState.start);
        const estimatedFps =
          fpsState.frames > 1 && spanMs > 0
            ? Math.round((((fpsState.frames - 1) * 1000) / spanMs) * 100) / 100
            : 0;
        const snapshot = globalThis.__SPM_PERF_API__?.getSnapshot() ?? {
          ipc: [],
          components: {},
        };
        return {
          estimatedFps,
          frameCount: fpsState.frames,
          longTasks: [...longTasks],
          longTaskObserverError,
          snapshot,
        };
      },
    };
  };
}

async function runScenario(page, cdp, name, fn) {
  const before = metricsMap(await cdp.send("Performance.getMetrics"));
  await page.evaluate(() => globalThis.__SPM_PERF_HARNESS__.startScenario());
  const started = performance.now();
  await fn();
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  const wallTimeMs = round(performance.now() - started);
  const data = await page.evaluate(() =>
    globalThis.__SPM_PERF_HARNESS__.stopScenario(),
  );
  const after = metricsMap(await cdp.send("Performance.getMetrics"));
  const longEntries = data.longTasks ?? [];
  const totalLongMs = round(
    longEntries.reduce((sum, entry) => sum + entry.duration, 0),
  );
  const maxLongMs = round(
    longEntries.reduce((max, entry) => Math.max(max, entry.duration), 0),
  );
  const scriptDurationMs = round(
    ((after.ScriptDuration ?? 0) - (before.ScriptDuration ?? 0)) * 1000,
  );
  const layoutDurationMs = round(
    ((after.LayoutDuration ?? 0) - (before.LayoutDuration ?? 0)) * 1000,
  );
  const jsHeapUsedBytes = Math.round(after.JSHeapUsedSize ?? 0);

  return {
    name,
    metrics: {
      wallTimeMs,
      estimatedFps: data.estimatedFps,
      frameCount: data.frameCount,
      longTasks: {
        count: longEntries.length,
        totalDurationMs: totalLongMs,
        maxDurationMs: maxLongMs,
        entries: longEntries,
      },
      cdp: {
        scriptDurationMs: Math.max(0, scriptDurationMs),
        layoutDurationMs: Math.max(0, layoutDurationMs),
        jsHeapUsedBytes,
        jsHeapUsedMb: round(jsHeapUsedBytes / (1024 * 1024)),
      },
      profiler: summarizeProfiler(data.snapshot?.components),
      ipc: summarizeIpc(data.snapshot?.ipc),
    },
  };
}

async function waitFrames(page, count = 3) {
  await page.evaluate(
    (n) =>
      new Promise((resolve) => {
        let left = n;
        const step = () => {
          left -= 1;
          if (left <= 0) resolve();
          else requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }),
    count,
  );
}

const args = parseArgs(process.argv.slice(2));
const announcementId = readAnnouncementId();
let server;
let browser;

try {
  server = await prepareServer(args);
  browser = await chromium.launch({
    headless: true,
    args: ["--disable-gpu-sandbox", "--no-sandbox"],
  });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: "zh-CN",
  });
  const page = await context.newPage();
  const actionTimeoutMs = Math.min(60_000, Math.max(30_000, args.records * 30));
  page.setDefaultTimeout(actionTimeoutMs);
  const consoleErrors = [];
  const pageErrors = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });
  page.on("pageerror", (error) => {
    pageErrors.push(String(error));
  });

  await page.addInitScript(buildInitScript(), {
    count: args.records,
    seenId: announcementId,
  });

  const cdp = await context.newCDPSession(page);
  await cdp.send("Performance.enable");

  await page.goto(server.url, { waitUntil: "domcontentloaded" });
  const initTimeoutMs = Math.min(60_000, Math.max(30_000, args.records * 30));
  try {
    await page.locator(".selftest-sidebar").waitFor({ timeout: initTimeoutMs });
    await page
      .locator(".selftest-record-btn")
      .first()
      .waitFor({ timeout: initTimeoutMs });
  } catch (error) {
    const bodyText = await page.evaluate(() =>
      document.body ? document.body.innerText.slice(0, 400) : "",
    );
    throw new Error(
      `${error.message}\nconsoleErrors=${JSON.stringify(consoleErrors)}\npageErrors=${JSON.stringify(pageErrors)}\nbody=${JSON.stringify(bodyText)}`,
      { cause: error },
    );
  }
  await waitFrames(page, 4);

  const scenarios = {};

  const carousel = await runScenario(
    page,
    cdp,
    "whats_new_carousel",
    async () => {
      await page.locator(".whats-new-trigger").click();
      const dialog = page.locator(".whats-new-dialog");
      await dialog.waitFor();
      const track = dialog.locator(".whats-new-track");
      await track.waitFor();
      const slideCount = await track.locator("[role='group']").count();
      const buttons = dialog.locator(".whats-new-nav-btn");
      for (let i = 0; i < Math.max(0, slideCount - 1); i += 1) {
        await buttons.nth(1).click();
        await waitFrames(page, 4);
      }
      await track.evaluate(async (el) => {
        const maxLeft = Math.max(0, el.scrollWidth - el.clientWidth);
        for (const ratio of [0.75, 0.5, 0.25, 0, 0.5, 1, 0]) {
          el.scrollLeft = maxLeft * ratio;
          el.dispatchEvent(new Event("scroll"));
          await new Promise((resolve) => requestAnimationFrame(resolve));
        }
      });
      await waitFrames(page, 4);
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
    },
  );
  scenarios[carousel.name] = carousel.metrics;

  const sidebarFilter = await runScenario(
    page,
    cdp,
    "record_sidebar_filter",
    async () => {
      const input = page.locator(".selftest-sidebar input").first();
      await input.waitFor();
      for (const query of [
        "Model-1",
        "SMR",
        "Alpha-0042",
        "",
        "Model-3",
        "MT6789",
        "",
      ]) {
        await input.fill(query);
        await waitFrames(page, 4);
      }
    },
  );
  scenarios[sidebarFilter.name] = sidebarFilter.metrics;

  const diffRender = await runScenario(
    page,
    cdp,
    "diff_panel_render",
    async () => {
      await page.locator("#selftest-tab-diff").click();
      const panel = page.locator("#selftest-panel-diff");
      await panel.waitFor();
      const select = panel.locator("select").first();
      if (await select.count()) {
        const currentValue = await select.inputValue();
        if (!currentValue) {
          const fallback = await select.evaluate((el) => {
            const opt = Array.from(el.options).find((item) => item.value);
            return opt ? opt.value : "";
          });
          if (fallback) await select.selectOption(fallback);
        }
      }
      await panel.locator(".selftest-diff-sections").waitFor();
      await waitFrames(page, 4);
      const scopeButtons = panel.locator(".selftest-diff-scopes button");
      const scopeCount = await scopeButtons.count();
      for (let i = 0; i < scopeCount; i += 1) {
        await scopeButtons.nth(i).click();
        await waitFrames(page, 2);
      }
      if (scopeCount > 0) {
        await scopeButtons.first().click();
        await waitFrames(page, 2);
      }
      const filterInput = panel.locator("input").first();
      if (await filterInput.count()) {
        await filterInput.fill("com.example.added");
        await waitFrames(page, 3);
        await filterInput.fill("");
        await waitFrames(page, 2);
      }
    },
  );
  scenarios[diffRender.name] = diffRender.metrics;

  const scenarioValues = Object.values(scenarios);
  const profilerActive = scenarioValues.some(
    (item) => Object.keys(item.profiler).length > 0,
  );
  const report = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    mode: args.mode,
    recordCount: args.records,
    chromiumVersion: browser.version(),
    profilerActive,
    environment: {
      platform: `${process.platform}-${process.arch}`,
      nodeVersion: process.version,
      viewport: { width: 1440, height: 900 },
    },
    scenarios,
    totals: {
      longTaskCount: scenarioValues.reduce(
        (sum, item) => sum + item.longTasks.count,
        0,
      ),
      maxLongTaskMs: round(
        scenarioValues.reduce(
          (max, item) => Math.max(max, item.longTasks.maxDurationMs),
          0,
        ),
      ),
      scriptDurationMs: round(
        scenarioValues.reduce(
          (sum, item) => sum + item.cdp.scriptDurationMs,
          0,
        ),
      ),
      layoutDurationMs: round(
        scenarioValues.reduce(
          (sum, item) => sum + item.cdp.layoutDurationMs,
          0,
        ),
      ),
      peakJsHeapUsedMb: round(
        scenarioValues.reduce(
          (max, item) => Math.max(max, item.cdp.jsHeapUsedMb),
          0,
        ),
      ),
      ipcCount: scenarioValues.reduce((sum, item) => sum + item.ipc.count, 0),
      ipcOverheadWarningCount: scenarioValues.reduce(
        (sum, item) => sum + item.ipc.overheadWarningCount,
        0,
      ),
    },
    consoleErrors,
    pageErrors,
  };

  const json = JSON.stringify(report, null, 2) + "\n";
  if (args.out) {
    fs.mkdirSync(path.dirname(path.resolve(args.out)), { recursive: true });
    fs.writeFileSync(args.out, json);
    console.log(
      `perf-ui: wrote ${args.out} (mode=${args.mode}, records=${args.records}, profilerActive=${profilerActive}, longTasks=${report.totals.longTaskCount}, peakHeap=${report.totals.peakJsHeapUsedMb}MB)`,
    );
  } else {
    process.stdout.write(json);
  }
} finally {
  await browser?.close();
  if (server) await server.close();
}
