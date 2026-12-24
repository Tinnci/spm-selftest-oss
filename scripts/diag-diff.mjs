#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { extname, resolve } from "node:path";
import process from "node:process";

const EXIT_OK = 0;
const EXIT_REGRESSION = 1;
const EXIT_USAGE = 2;

const HEALTH_RANK = {
  healthy: 0,
  ok: 0,
  degraded: 1,
  warning: 1,
  warn: 1,
  broken: 2,
  error: 2,
  critical: 2,
};

const PY_EXTRACT_METADATA = [
  "import sys, zipfile",
  "path = sys.argv[1]",
  "with zipfile.ZipFile(path, 'r') as zf:",
  "    names = [n for n in zf.namelist() if n == 'metadata.json' or n.endswith('/metadata.json')]",
  "    if not names:",
  "        sys.exit(3)",
  "    names.sort(key=len)",
  "    sys.stdout.write(zf.read(names[0]).decode('utf-8'))",
].join("\n");

function usage() {
  return "Usage: node scripts/diag-diff.mjs <baseline> <current> [--json] [--fail-on-regression]";
}

function parseArgs(argv) {
  const opts = {
    json: false,
    failOnRegression: false,
    positionals: [],
  };
  for (const arg of argv) {
    if (arg === "--json") {
      opts.json = true;
    } else if (arg === "--fail-on-regression") {
      opts.failOnRegression = true;
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      opts.positionals.push(arg);
    }
  }
  if (opts.positionals.length !== 2) {
    throw new Error("Expected exactly two paths: <baseline> <current>");
  }
  return opts;
}

function readMetadataFromZip(zipPath) {
  try {
    return execFileSync("python3", ["-c", PY_EXTRACT_METADATA, zipPath], {
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (err) {
    if (err && err.code === "ENOENT") {
      try {
        return execFileSync("unzip", ["-p", zipPath, "metadata.json"], {
          encoding: "utf8",
          maxBuffer: 16 * 1024 * 1024,
          stdio: ["ignore", "pipe", "pipe"],
        });
      } catch (unzipErr) {
        const msg =
          unzipErr instanceof Error ? unzipErr.message : String(unzipErr);
        throw new Error(
          `Failed to extract metadata.json from ${zipPath}: ${msg}`,
          { cause: unzipErr },
        );
      }
    }
    if (err && err.status === 3) {
      throw new Error(`No metadata.json entry found in archive: ${zipPath}`, {
        cause: err,
      });
    }
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Failed to read archive ${zipPath}: ${msg}`, {
      cause: err,
    });
  }
}

function loadSnapshot(inputPath) {
  const resolved = resolve(inputPath);
  if (!existsSync(resolved)) {
    throw new Error(`Snapshot file not found: ${resolved}`);
  }
  const raw =
    extname(resolved).toLowerCase() === ".zip"
      ? readMetadataFromZip(resolved)
      : readFileSync(resolved, "utf8");
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid JSON in ${resolved}: ${msg}`, { cause: err });
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`Snapshot metadata must be a JSON object: ${resolved}`);
  }
  return { path: resolved, data: parsed };
}

function readField(obj, camelKey, snakeKey) {
  if (Object.hasOwn(obj, camelKey)) return obj[camelKey];
  if (snakeKey && Object.hasOwn(obj, snakeKey)) return obj[snakeKey];
  return undefined;
}

function toFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function toOptionalBool(value) {
  return typeof value === "boolean" ? value : null;
}

function toOptionalString(value) {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function normalizeLevelCounts(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ERROR: null, WARN: null };
  }
  return {
    ERROR: toFiniteNumber(raw.ERROR ?? raw.error ?? raw.Error),
    WARN: toFiniteNumber(raw.WARN ?? raw.warn ?? raw.Warn),
  };
}

function normalizeAnomalies(raw) {
  if (!Array.isArray(raw)) return null;
  const items = new Set();
  for (const entry of raw) {
    if (typeof entry === "string" && entry.trim().length > 0) {
      items.add(entry.trim());
    }
  }
  return items;
}

function normalizeSnapshot(data) {
  const schemaVersion = toFiniteNumber(
    readField(data, "schemaVersion", "schema_version"),
  );
  const health = toOptionalString(readField(data, "health"));
  const hasCrashMarker = toOptionalBool(
    readField(data, "hasCrashMarker", "has_crash_marker"),
  );
  const logErrorCount = toFiniteNumber(
    readField(data, "logErrorCount", "log_error_count"),
  );
  const rotationErrorCount = toFiniteNumber(
    readField(data, "rotationErrorCount", "rotation_error_count"),
  );
  const levelCounts = normalizeLevelCounts(
    readField(data, "levelCounts", "level_counts"),
  );
  const anomalies = normalizeAnomalies(readField(data, "anomalies"));
  return {
    schemaVersion,
    health,
    hasCrashMarker,
    logErrorCount,
    rotationErrorCount,
    levelCounts,
    anomalies,
  };
}

function healthRank(value) {
  if (!value) return null;
  const key = value.toLowerCase();
  return Object.hasOwn(HEALTH_RANK, key) ? HEALTH_RANK[key] : null;
}

function formatValue(value) {
  if (value === null || value === undefined) return "n/a";
  return String(value);
}

function numericDelta(base, current) {
  if (base === null || current === null) return "n/a";
  const diff = current - base;
  if (diff === 0) return "0";
  return diff > 0 ? `+${diff}` : String(diff);
}

function validateSnapshot(snap, path) {
  if (snap.health === null) {
    throw new Error(`Missing or invalid required field "health" in ${path}`);
  }
  if (healthRank(snap.health) === null) {
    throw new Error(
      `Unknown "health" value "${snap.health}" in ${path} (expected one of: ${Object.keys(HEALTH_RANK).join(", ")})`,
    );
  }
  if (snap.hasCrashMarker === null) {
    throw new Error(
      `Missing or invalid required field "hasCrashMarker" in ${path}`,
    );
  }
  if (snap.logErrorCount === null) {
    throw new Error(
      `Missing or invalid required field "logErrorCount" in ${path}`,
    );
  }
}

function compareSnapshots(baselineSnap, currentSnap) {
  const base = normalizeSnapshot(baselineSnap.data);
  const curr = normalizeSnapshot(currentSnap.data);
  validateSnapshot(base, baselineSnap.path);
  validateSnapshot(curr, currentSnap.path);
  if (base.schemaVersion !== curr.schemaVersion) {
    throw new Error(
      `Snapshot schemaVersion mismatch: baseline=${formatValue(base.schemaVersion)} vs current=${formatValue(curr.schemaVersion)}`,
    );
  }
  const regressions = [];

  const crashRegressed =
    curr.hasCrashMarker === true && base.hasCrashMarker !== true;
  if (crashRegressed) {
    regressions.push({
      field: "hasCrashMarker",
      baseline: base.hasCrashMarker,
      current: curr.hasCrashMarker,
      reason: "new crash marker detected",
    });
  }

  const baseHealthRank = healthRank(base.health);
  const currHealthRank = healthRank(curr.health);
  const healthDowngraded =
    baseHealthRank !== null &&
    currHealthRank !== null &&
    currHealthRank > baseHealthRank;
  if (healthDowngraded) {
    regressions.push({
      field: "health",
      baseline: base.health,
      current: curr.health,
      reason: `health downgraded (${base.health} -> ${curr.health})`,
    });
  }

  const logErrorIncreased =
    base.logErrorCount !== null &&
    curr.logErrorCount !== null &&
    curr.logErrorCount > base.logErrorCount;
  if (logErrorIncreased) {
    regressions.push({
      field: "logErrorCount",
      baseline: base.logErrorCount,
      current: curr.logErrorCount,
      reason: `logErrorCount increased (${base.logErrorCount} -> ${curr.logErrorCount})`,
    });
  }

  const rotationErrorIncreased =
    base.rotationErrorCount !== null &&
    curr.rotationErrorCount !== null &&
    curr.rotationErrorCount > base.rotationErrorCount;
  if (rotationErrorIncreased) {
    regressions.push({
      field: "rotationErrorCount",
      baseline: base.rotationErrorCount,
      current: curr.rotationErrorCount,
      reason: `rotationErrorCount increased (${base.rotationErrorCount} -> ${curr.rotationErrorCount})`,
    });
  }

  const errorLevelIncreased =
    base.levelCounts.ERROR !== null &&
    curr.levelCounts.ERROR !== null &&
    curr.levelCounts.ERROR > base.levelCounts.ERROR;
  if (errorLevelIncreased) {
    regressions.push({
      field: "levelCounts.ERROR",
      baseline: base.levelCounts.ERROR,
      current: curr.levelCounts.ERROR,
      reason: `ERROR level count increased (${base.levelCounts.ERROR} -> ${curr.levelCounts.ERROR})`,
    });
  }

  const baseAnomalies = base.anomalies ?? new Set();
  const currAnomalies = curr.anomalies ?? new Set();
  const addedAnomalies = [...currAnomalies]
    .filter((item) => !baseAnomalies.has(item))
    .sort();
  const resolvedAnomalies = [...baseAnomalies]
    .filter((item) => !currAnomalies.has(item))
    .sort();
  if (addedAnomalies.length > 0) {
    regressions.push({
      field: "anomalies",
      baseline: baseAnomalies.size,
      current: currAnomalies.size,
      reason: `${addedAnomalies.length} new anomal${addedAnomalies.length === 1 ? "y" : "ies"} added: ${addedAnomalies.join(", ")}`,
    });
  }

  const rows = [
    {
      field: "schemaVersion",
      baseline: base.schemaVersion,
      current: curr.schemaVersion,
      delta: numericDelta(base.schemaVersion, curr.schemaVersion),
      status:
        base.schemaVersion !== null &&
        curr.schemaVersion !== null &&
        base.schemaVersion !== curr.schemaVersion
          ? "changed"
          : "ok",
    },
    {
      field: "health",
      baseline: base.health,
      current: curr.health,
      delta:
        base.health === curr.health
          ? "same"
          : `${formatValue(base.health)} -> ${formatValue(curr.health)}`,
      status: healthDowngraded
        ? "regressed"
        : baseHealthRank !== null &&
            currHealthRank !== null &&
            currHealthRank < baseHealthRank
          ? "improved"
          : "ok",
    },
    {
      field: "hasCrashMarker",
      baseline: base.hasCrashMarker,
      current: curr.hasCrashMarker,
      delta:
        base.hasCrashMarker === curr.hasCrashMarker
          ? "same"
          : `${formatValue(base.hasCrashMarker)} -> ${formatValue(curr.hasCrashMarker)}`,
      status: crashRegressed
        ? "regressed"
        : base.hasCrashMarker === true && curr.hasCrashMarker === false
          ? "improved"
          : "ok",
    },
    {
      field: "logErrorCount",
      baseline: base.logErrorCount,
      current: curr.logErrorCount,
      delta: numericDelta(base.logErrorCount, curr.logErrorCount),
      status: logErrorIncreased
        ? "regressed"
        : base.logErrorCount !== null &&
            curr.logErrorCount !== null &&
            curr.logErrorCount < base.logErrorCount
          ? "improved"
          : "ok",
    },
    {
      field: "rotationErrorCount",
      baseline: base.rotationErrorCount,
      current: curr.rotationErrorCount,
      delta: numericDelta(base.rotationErrorCount, curr.rotationErrorCount),
      status: rotationErrorIncreased
        ? "regressed"
        : base.rotationErrorCount !== null &&
            curr.rotationErrorCount !== null &&
            curr.rotationErrorCount < base.rotationErrorCount
          ? "improved"
          : "ok",
    },
    {
      field: "levelCounts.ERROR",
      baseline: base.levelCounts.ERROR,
      current: curr.levelCounts.ERROR,
      delta: numericDelta(base.levelCounts.ERROR, curr.levelCounts.ERROR),
      status: errorLevelIncreased
        ? "regressed"
        : base.levelCounts.ERROR !== null &&
            curr.levelCounts.ERROR !== null &&
            curr.levelCounts.ERROR < base.levelCounts.ERROR
          ? "improved"
          : "ok",
    },
    {
      field: "levelCounts.WARN",
      baseline: base.levelCounts.WARN,
      current: curr.levelCounts.WARN,
      delta: numericDelta(base.levelCounts.WARN, curr.levelCounts.WARN),
      status:
        base.levelCounts.WARN !== null &&
        curr.levelCounts.WARN !== null &&
        curr.levelCounts.WARN < base.levelCounts.WARN
          ? "improved"
          : base.levelCounts.WARN !== null &&
              curr.levelCounts.WARN !== null &&
              curr.levelCounts.WARN > base.levelCounts.WARN
            ? "increased"
            : "ok",
    },
  ];

  return {
    baseline: baselineSnap.path,
    current: currentSnap.path,
    status: regressions.length > 0 ? "regressed" : "ok",
    rows,
    anomalies: {
      added: addedAnomalies,
      resolved: resolvedAnomalies,
    },
    regressions,
  };
}

function printHumanTable(result) {
  console.log(`Baseline: ${result.baseline}`);
  console.log(`Current:  ${result.current}`);
  console.log("");

  const header = [
    "Field".padEnd(20),
    "Baseline".padEnd(10),
    "Current".padEnd(10),
    "Delta".padEnd(22),
    "Status",
  ].join(" ");
  console.log(header);
  console.log("-".repeat(header.length));
  for (const row of result.rows) {
    console.log(
      [
        row.field.padEnd(20),
        formatValue(row.baseline).padEnd(10),
        formatValue(row.current).padEnd(10),
        String(row.delta).padEnd(22),
        row.status,
      ].join(" "),
    );
  }

  if (
    result.anomalies.added.length > 0 ||
    result.anomalies.resolved.length > 0
  ) {
    console.log("");
    if (result.anomalies.added.length > 0) {
      console.log(`Anomalies added (${result.anomalies.added.length}):`);
      for (const item of result.anomalies.added) {
        console.log(`  + ${item}`);
      }
    }
    if (result.anomalies.resolved.length > 0) {
      console.log(`Anomalies resolved (${result.anomalies.resolved.length}):`);
      for (const item of result.anomalies.resolved) {
        console.log(`  - ${item}`);
      }
    }
  }

  console.log("");
  console.log(
    `Summary: ${result.status} (${result.regressions.length} regression(s))`,
  );
  for (const reg of result.regressions) {
    console.error(`REGRESSION ${reg.field}: ${reg.reason}`);
  }
}

function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    console.error(usage());
    return EXIT_USAGE;
  }

  let baselineSnap;
  let currentSnap;
  let result;
  try {
    baselineSnap = loadSnapshot(opts.positionals[0]);
    currentSnap = loadSnapshot(opts.positionals[1]);
    result = compareSnapshots(baselineSnap, currentSnap);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    return EXIT_USAGE;
  }

  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    printHumanTable(result);
  }

  if (opts.failOnRegression && result.regressions.length > 0) {
    return EXIT_REGRESSION;
  }
  return EXIT_OK;
}

process.exit(main());
