#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  ftruncateSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import os from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";

const WORKLOADS = {
  small: {
    label: "Smoke",
    recordCount: 5,
    packagesPerRecord: 120,
    featuresPerRecord: 40,
    archiveBytesDefault: 64 * 1024,
    archiveBytesFull: 64 * 1024,
    pacBytesDefault: 64 * 1024,
    pacBytesFull: 64 * 1024,
    zipEntryCount: 12,
    uiRecords: 5,
    exportFormats: ["md"],
  },
  medium: {
    label: "Typical",
    recordCount: 250,
    packagesPerRecord: 500,
    featuresPerRecord: 150,
    archiveBytesDefault: 4 * 1024 * 1024,
    archiveBytesFull: 64 * 1024 * 1024,
    pacBytesDefault: 4 * 1024 * 1024,
    pacBytesFull: 64 * 1024 * 1024,
    zipEntryCount: 120,
    uiRecords: 250,
    exportFormats: ["md", "xlsx"],
  },
  large: {
    label: "Stress",
    recordCount: 2000,
    packagesPerRecord: 1200,
    featuresPerRecord: 350,
    archiveBytesDefault: 16 * 1024 * 1024,
    archiveBytesFull: 16 * 1024 * 1024,
    pacBytesDefault: 16 * 1024 * 1024,
    pacBytesFull: 6 * 1024 * 1024 * 1024,
    zipEntryCount: 600,
    uiRecords: 2000,
    exportFormats: ["md", "xlsx"],
  },
};

const DEFAULT_OUT = join(
  "node_modules",
  ".cache",
  "perf-eval",
  "perf-report.json",
);
const DEFAULT_BASELINE = "perf-baseline.json";
const DEFAULT_TARGET_ZIP = "demo-target_files_20261218.zip";
const DEFAULT_SYMBOLS_ZIP = "demo-symbols_20261218.zip";
const DEFAULT_USER_PAC = "demo-user_20261218.pac";

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let j = 0; j < 8; j += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

const PYTHON_RUNNER = [
  "import json, os, subprocess, sys, time",
  "cmd = json.loads(sys.argv[1])",
  "t0 = time.perf_counter_ns()",
  "proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)",
  "out_bytes = 0",
  "stderr_chunks = []",
  "stdout_capture = sys.argv[2] == '1'",
  "out_chunks = []",
  "if proc.stdout:",
  "    while True:",
  "        chunk = proc.stdout.read(65536)",
  "        if not chunk:",
  "            break",
  "        out_bytes += len(chunk)",
  "        if stdout_capture and out_bytes <= 8388608:",
  "            out_chunks.append(chunk)",
  "stderr_data = proc.stderr.read() if proc.stderr else b''",
  "_, status, rusage = os.wait4(proc.pid, 0)",
  "wall_ms = (time.perf_counter_ns() - t0) / 1e6",
  "exit_code = os.waitstatus_to_exitcode(status)",
  "rss_kb = float(rusage.ru_maxrss) / 1024.0 if sys.platform == 'darwin' else float(rusage.ru_maxrss)",
  "payload = {",
  "    'exitCode': exit_code,",
  "    'wallMs': wall_ms,",
  "    'peakRssKb': rss_kb,",
  "    'stdoutBytes': out_bytes,",
  "    'stderr': stderr_data.decode('utf-8', 'replace'),",
  "    'stdout': b''.join(out_chunks).decode('utf-8', 'replace') if stdout_capture else '',",
  "}",
  "print(json.dumps(payload))",
].join("\n");

function parseArgs(argv) {
  const opts = {
    tiers: ["small"],
    warmup: 1,
    runs: 9,
    cli: "",
    baseline: DEFAULT_BASELINE,
    out: DEFAULT_OUT,
    writeBaseline: false,
    skipUi: false,
    uiMode: "profiling",
    uiDist: "",
    uiRecords: 0,
    fullSize: false,
    warnOnly: false,
    thresholdPct: 15,
    keepTemp: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--tier") {
      const val = (argv[++i] ?? "").toLowerCase();
      if (val === "all") {
        opts.tiers = ["small", "medium", "large"];
      } else if (Object.hasOwn(WORKLOADS, val)) {
        opts.tiers = [val];
      } else {
        throw new Error(`Invalid --tier value: ${val}`);
      }
    } else if (arg === "--runs") {
      opts.runs = Math.max(1, Number(argv[++i] ?? 9));
    } else if (arg === "--warmup") {
      opts.warmup = Math.max(0, Number(argv[++i] ?? 1));
    } else if (arg === "--cli") {
      opts.cli = argv[++i] ?? "";
    } else if (arg === "--baseline") {
      opts.baseline = argv[++i] ?? DEFAULT_BASELINE;
    } else if (arg === "--out") {
      opts.out = argv[++i] ?? DEFAULT_OUT;
    } else if (arg === "--write-baseline") {
      opts.writeBaseline = true;
    } else if (arg === "--skip-ui") {
      opts.skipUi = true;
    } else if (arg === "--ui-mode") {
      opts.uiMode = argv[++i] ?? "profiling";
    } else if (arg === "--ui-dist") {
      opts.uiDist = argv[++i] ?? "";
    } else if (arg === "--ui-records") {
      opts.uiRecords = Math.max(1, Number(argv[++i] ?? 0));
    } else if (arg === "--full-size") {
      opts.fullSize = true;
    } else if (arg === "--warn-only") {
      opts.warnOnly = true;
    } else if (arg === "--threshold") {
      opts.thresholdPct = Number(argv[++i] ?? 15);
    } else if (arg === "--keep-temp") {
      opts.keepTemp = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if (!Number.isFinite(opts.runs) || !Number.isFinite(opts.warmup)) {
    throw new Error("--runs and --warmup must be valid numbers");
  }
  if (!Number.isFinite(opts.thresholdPct) || opts.thresholdPct < 0) {
    throw new Error("--threshold must be a non-negative number");
  }
  return opts;
}

function resolveCliBinary(explicit) {
  if (explicit) {
    const resolved = resolve(explicit);
    if (!existsSync(resolved)) {
      throw new Error(`CLI binary not found: ${resolved}`);
    }
    return resolved;
  }
  const exe =
    process.platform === "win32" ? "spm-selftest-cli.exe" : "spm-selftest-cli";
  const candidates = [
    resolve("src-tauri", "target", "debug", exe),
    resolve("src-tauri", "target", "release", exe),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  throw new Error(
    "spm-selftest-cli binary not found; run npm run cli:build or pass --cli <path>",
  );
}

function detectRssMethod() {
  if (existsSync("/usr/bin/time")) {
    return "usr_bin_time";
  }
  const py = spawnSync("python3", ["--version"], { encoding: "utf8" });
  if (py.status === 0) {
    return "python3_wait4";
  }
  return "proc_self_status_fallback";
}

function readSelfVmHwmKb() {
  try {
    const text = readFileSync("/proc/self/status", "utf8");
    const match = text.match(/^VmHWM:\s+(\d+)\s+kB$/m);
    return match ? Number(match[1]) : 0;
  } catch {
    return 0;
  }
}

function runMeasuredProcess(cmd, args, env, rssMethod, captureStdout) {
  if (rssMethod === "usr_bin_time") {
    const start = performance.now();
    const res = spawnSync("/usr/bin/time", ["-v", cmd, ...args], {
      env,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
    const wallMs = performance.now() - start;
    const stderr = res.stderr ?? "";
    const match = stderr.match(/Maximum resident set size \(kbytes\):\s+(\d+)/);
    const stdout = res.stdout ?? "";
    return {
      exitCode: res.status ?? 1,
      wallMs,
      peakRssKb: match ? Number(match[1]) : 0,
      stdoutBytes: Buffer.byteLength(stdout, "utf8"),
      stderr,
      stdout: captureStdout ? stdout : "",
    };
  }
  if (rssMethod === "python3_wait4") {
    const res = spawnSync(
      "python3",
      [
        "-c",
        PYTHON_RUNNER,
        JSON.stringify([cmd, ...args]),
        captureStdout ? "1" : "0",
      ],
      {
        env,
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
      },
    );
    if (res.status !== 0) {
      throw new Error(`python3 measurement runner failed: ${res.stderr}`);
    }
    return JSON.parse(res.stdout);
  }
  const start = performance.now();
  const res = spawnSync(cmd, args, {
    env,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  const wallMs = performance.now() - start;
  const stdout = res.stdout ?? "";
  return {
    exitCode: res.status ?? 1,
    wallMs,
    peakRssKb: readSelfVmHwmKb(),
    stdoutBytes: Buffer.byteLength(stdout, "utf8"),
    stderr: res.stderr ?? "",
    stdout: captureStdout ? stdout : "",
  };
}

function fnv1aBlobHash(items) {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (const item of items) {
    const bytes = Buffer.from(item, "utf8");
    for (const b of bytes) {
      hash ^= BigInt(b);
      hash = (hash * prime) & mask;
    }
    hash ^= 0x0an;
    hash = (hash * prime) & mask;
  }
  return `${hash.toString(16).padStart(16, "0")}-${items.length}`;
}

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function writeStoredZip(filePath, entries) {
  const fd = openSync(filePath, "w");
  try {
    let offset = 0;
    const central = [];
    for (const entry of entries) {
      const nameBuf = Buffer.from(entry.name, "utf8");
      const dataBuf = entry.data;
      const checksum = crc32(dataBuf);
      const localHeader = Buffer.alloc(30);
      localHeader.writeUInt32LE(0x04034b50, 0);
      localHeader.writeUInt16LE(20, 4);
      localHeader.writeUInt16LE(0, 6);
      localHeader.writeUInt16LE(0, 8);
      localHeader.writeUInt16LE(0, 10);
      localHeader.writeUInt16LE(0, 12);
      localHeader.writeUInt32LE(checksum, 14);
      localHeader.writeUInt32LE(dataBuf.length, 18);
      localHeader.writeUInt32LE(dataBuf.length, 22);
      localHeader.writeUInt16LE(nameBuf.length, 26);
      localHeader.writeUInt16LE(0, 28);
      writeSync(fd, localHeader);
      writeSync(fd, nameBuf);
      writeSync(fd, dataBuf);

      const cdHeader = Buffer.alloc(46);
      cdHeader.writeUInt32LE(0x02014b50, 0);
      cdHeader.writeUInt16LE(20, 4);
      cdHeader.writeUInt16LE(20, 6);
      cdHeader.writeUInt16LE(0, 8);
      cdHeader.writeUInt16LE(0, 10);
      cdHeader.writeUInt16LE(0, 12);
      cdHeader.writeUInt16LE(0, 14);
      cdHeader.writeUInt32LE(checksum, 16);
      cdHeader.writeUInt32LE(dataBuf.length, 20);
      cdHeader.writeUInt32LE(dataBuf.length, 24);
      cdHeader.writeUInt16LE(nameBuf.length, 28);
      cdHeader.writeUInt16LE(0, 30);
      cdHeader.writeUInt16LE(0, 32);
      cdHeader.writeUInt16LE(0, 34);
      cdHeader.writeUInt16LE(0, 36);
      cdHeader.writeUInt32LE(0, 38);
      cdHeader.writeUInt32LE(offset, 42);
      central.push(cdHeader, nameBuf);

      offset += localHeader.length + nameBuf.length + dataBuf.length;
    }
    const cdBuf = Buffer.concat(central);
    writeSync(fd, cdBuf);

    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(entries.length, 8);
    eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(cdBuf.length, 12);
    eocd.writeUInt32LE(offset, 16);
    eocd.writeUInt16LE(0, 20);
    writeSync(fd, eocd);
  } finally {
    closeSync(fd);
  }
}

function writeSparseFile(filePath, sizeBytes) {
  const fd = openSync(filePath, "w");
  try {
    ftruncateSync(fd, sizeBytes);
  } finally {
    closeSync(fd);
  }
}

function buildIsoTimestamp(index, total) {
  const baseMs = Date.UTC(2026, 11, 1, 8, 0, 0);
  const stepMs = (total - index) * 60 * 1000;
  return new Date(baseMs - stepMs).toISOString();
}

function seedTierFixture(sandboxRoot, tier, fullSize) {
  const start = performance.now();
  const cfg = WORKLOADS[tier];
  const homeDir = join(sandboxRoot, `${tier}-home`);
  const recordsDir = join(homeDir, "records");
  const blobsDir = join(homeDir, "blobs");
  const releaseDir = join(sandboxRoot, `${tier}-release`);
  const exportsDir = join(sandboxRoot, `${tier}-exports`);
  mkdirSync(recordsDir, { recursive: true });
  mkdirSync(blobsDir, { recursive: true });
  mkdirSync(releaseDir, { recursive: true });
  mkdirSync(exportsDir, { recursive: true });

  const poolSize = Math.min(8, cfg.recordCount);
  const packagePool = [];
  const featurePool = [];
  for (let p = 0; p < poolSize; p += 1) {
    const packages = [];
    for (let i = 0; i < cfg.packagesPerRecord; i += 1) {
      const variant = i < 12 ? `.v${p}` : "";
      packages.push(`com.demo.perf.pkg${String(i).padStart(4, "0")}${variant}`);
    }
    const pkgHash = fnv1aBlobHash(packages);
    writeFileSync(join(blobsDir, `${pkgHash}.json`), JSON.stringify(packages));
    packagePool.push({ hash: pkgHash, count: packages.length });

    const features = [];
    for (let i = 0; i < cfg.featuresPerRecord; i += 1) {
      const variant = i < 5 ? `.r${p}` : "";
      features.push(
        `android.hardware.perf.feat_${String(i).padStart(3, "0")}${variant}`,
      );
    }
    const featHash = fnv1aBlobHash(features);
    writeFileSync(join(blobsDir, `${featHash}.json`), JSON.stringify(features));
    featurePool.push({ hash: featHash, count: features.length });
  }

  const summaries = [];
  const leftId = `perf-${tier}-0001`;
  const rightId = `perf-${tier}-0000`;
  for (let i = 0; i < cfg.recordCount; i += 1) {
    const id = `perf-${tier}-${String(i).padStart(4, "0")}`;
    const collectedAt = buildIsoTimestamp(i, cfg.recordCount);
    const poolIdx = i % poolSize;
    const model = `DemoModel-${i % 4}`;
    const device = `demo_dev_${i % 4}`;
    const build = `BP1A.261201.${String(100 + i).padStart(3, "0")}`;
    const fingerprint = `demo/${device}/${device}:16/${build}/100:user/release-keys`;
    const isBaseline = i === 1;
    const pkgInfo = packagePool[poolIdx];
    const featInfo = featurePool[poolIdx];

    const record = {
      id,
      collected_at: collectedAt,
      name: `${model}_SMR_${String(i).padStart(4, "0")}`,
      serial: `PERF${String(i).padStart(4, "0")}`,
      adb_path: "/usr/bin/adb",
      adb_version: "1.0.41",
      note: `Synthetic ${tier} workload record ${i}`,
      test_type: i % 5 === 0 ? "IR" : "SMR",
      tags: ["perf", tier],
      model_code: "DEMO-A1",
      ota_version: `16.0.${i % 10}`,
      verdict: "pending",
      baseline_id: i === 0 && cfg.recordCount > 1 ? leftId : "",
      locked_baseline: isBaseline,
      evaluation_mode: "current_date",
      patch_reference: "2026-12-18",
      patch_valid_days: 90,
      rules_version: 2,
      checks: [],
      fields: {
        model,
        device,
        build,
        android: "16",
        gms: "16_r1",
        patch: "2026-11-05",
        fingerprint,
        firstapi: "36",
        buildtype: "user",
        soc_vendor: "MediaTek",
        soc_model: "MT6765",
        vendor_boot_debug: "false",
      },
      drm_facts: ["widevine=L1", "hdcp=2.2"],
      drm_sections: [],
      packages_hash: pkgInfo.hash,
      features_hash: featInfo.hash,
      packages: [],
      features: [],
      review: { decisions: {}, reviewer: "", updated_at: "" },
      artifacts: {},
    };
    writeFileSync(join(recordsDir, `${id}.json`), JSON.stringify(record));

    summaries.push({
      is_preflight: false,
      id,
      collected_at: collectedAt,
      name: record.name,
      serial: record.serial,
      note: record.note,
      test_type: record.test_type,
      tags: record.tags,
      model_code: record.model_code,
      ota_version: record.ota_version,
      verdict: record.verdict,
      check_status: "pass",
      check_errors: 0,
      check_warnings: 0,
      rules_frozen: isBaseline,
      rules_version: 2,
      baseline_id: record.baseline_id,
      locked_baseline: isBaseline,
      evaluation_mode: record.evaluation_mode,
      patch_reference: record.patch_reference,
      patch_valid_days: record.patch_valid_days,
      model,
      build,
      android: "16",
      gms: "16_r1",
      patch: "2026-11-05",
      package_count: pkgInfo.count,
      feature_count: featInfo.count,
      review_status: "pending",
      review_pending: 0,
      reviewer: "",
      reviewed_at: "",
      vendor_boot_debug: "false",
      soc_vendor: "MediaTek",
      soc_model: "MT6765",
      fingerprint,
      base_os: "",
      device,
      build_type: "user",
    });
  }
  writeFileSync(join(homeDir, "index.json"), JSON.stringify(summaries));

  const targetZipBytes = fullSize
    ? cfg.archiveBytesFull
    : cfg.archiveBytesDefault;
  const pacBytes = fullSize ? cfg.pacBytesFull : cfg.pacBytesDefault;
  const buildProp = Buffer.from(
    [
      "ro.board.platform=mt6765",
      "ro.build.display.id=BP1A.261201.100",
      "ro.build.type=user",
      "ro.build.version.release=16",
      "ro.build.version.security_patch=2026-11-05",
      "ro.product.model=DemoModel-0",
      "ro.product.device=demo_dev_0",
      "ro.build.fingerprint=demo/demo_dev_0/demo_dev_0:16/BP1A.261201.100/100:user/release-keys",
      "",
    ].join("\n"),
    "utf8",
  );
  const fillerEntries = Math.max(1, cfg.zipEntryCount - 1);
  const remainingBytes = Math.max(0, targetZipBytes - buildProp.length - 4096);
  const perEntryBytes = Math.max(
    16,
    Math.floor(remainingBytes / fillerEntries),
  );
  const entryPayload = Buffer.alloc(perEntryBytes, 0x41);
  const targetEntries = [{ name: "SYSTEM/build.prop", data: buildProp }];
  for (let i = 0; i < fillerEntries; i += 1) {
    targetEntries.push({
      name: `SYSTEM/app/Demo${String(i).padStart(4, "0")}/Demo${String(i).padStart(4, "0")}.apk`,
      data: entryPayload,
    });
  }
  writeStoredZip(join(releaseDir, DEFAULT_TARGET_ZIP), targetEntries);
  writeStoredZip(join(releaseDir, DEFAULT_SYMBOLS_ZIP), [
    { name: "vmlinux.sym", data: Buffer.from("synthetic-symbols\n", "utf8") },
  ]);
  writeSparseFile(join(releaseDir, DEFAULT_USER_PAC), pacBytes);

  return {
    homeDir,
    releaseDir,
    exportsDir,
    leftId,
    rightId,
    seedMs: Math.round(performance.now() - start),
    workload: {
      label: cfg.label,
      recordCount: cfg.recordCount,
      packagesPerRecord: cfg.packagesPerRecord,
      featuresPerRecord: cfg.featuresPerRecord,
      targetZipBytes,
      pacBytes,
      zipEntryCount: cfg.zipEntryCount,
      fullSize,
    },
  };
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.ceil((p / 100) * sorted.length) - 1;
  return sorted[Math.max(0, Math.min(sorted.length - 1, idx))];
}

function summarizeSeries(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const round = (v) => Math.round(v * 100) / 100;
  return {
    min: round(sorted[0] ?? 0),
    mean: round(sorted.length ? sum / sorted.length : 0),
    p50: round(percentile(sorted, 50)),
    p95: round(percentile(sorted, 95)),
    p99: round(percentile(sorted, 99)),
    max: round(sorted[sorted.length - 1] ?? 0),
  };
}

function parsePerfEvents(stderr) {
  let count = 0;
  for (const line of stderr.split("\n")) {
    if (line.startsWith("[SPM_PERF] ")) {
      count += 1;
    }
  }
  return count;
}

function buildCommands(fixture, cfg) {
  const cmds = [
    {
      name: "list",
      args: ["list", "--json"],
      expectedExitCodes: [0],
    },
    {
      name: "diff",
      args: ["diff", fixture.leftId, fixture.rightId, "--json"],
      expectedExitCodes: [0],
    },
    {
      name: "preflight",
      args: [
        "preflight",
        fixture.releaseDir,
        "--target-file",
        DEFAULT_TARGET_ZIP,
        "--type",
        "smr",
        "--model-code",
        "DEMO-A1",
        "--json",
      ],
      expectedExitCodes: [0, 4],
    },
    {
      name: "review",
      args: ["review", fixture.rightId, "--baseline", fixture.leftId, "--json"],
      expectedExitCodes: [0, 4],
    },
  ];
  for (const fmt of cfg.exportFormats) {
    cmds.push({
      name: `export_${fmt}`,
      args: [
        "export",
        fixture.rightId,
        "--format",
        fmt,
        "--out",
        join(fixture.exportsDir, `report.${fmt}`),
        "--force",
        "--json",
      ],
      expectedExitCodes: [0],
    });
  }
  return cmds;
}

function benchmarkCliTier(cliPath, tier, opts, rssMethod, sandboxRoot) {
  const cfg = WORKLOADS[tier];
  const fixture = seedTierFixture(sandboxRoot, tier, opts.fullSize);
  const env = {
    ...process.env,
    SPM_SELFTEST_HOME: fixture.homeDir,
    SPM_SELFTEST_PERF: "1",
  };
  const commandResults = {};
  for (const spec of buildCommands(fixture, cfg)) {
    let warmupExitCode = null;
    for (let w = 0; w < opts.warmup; w += 1) {
      const res = runMeasuredProcess(
        cliPath,
        spec.args,
        env,
        rssMethod,
        w === 0,
      );
      warmupExitCode = res.exitCode;
      if (!spec.expectedExitCodes.includes(res.exitCode)) {
        throw new Error(
          `CLI ${tier}/${spec.name} warmup failed (exit ${res.exitCode}): ${res.stderr.trim()}`,
        );
      }
      if (w === 0) {
        JSON.parse(res.stdout);
      }
    }

    const wallSamples = [];
    const rssSamples = [];
    let stdoutBytes = 0;
    let backendPerfEvents = 0;
    for (let r = 0; r < opts.runs; r += 1) {
      const res = runMeasuredProcess(cliPath, spec.args, env, rssMethod, false);
      if (!spec.expectedExitCodes.includes(res.exitCode)) {
        throw new Error(
          `CLI ${tier}/${spec.name} run ${r + 1} failed (exit ${res.exitCode}): ${res.stderr.trim()}`,
        );
      }
      wallSamples.push(res.wallMs);
      rssSamples.push(res.peakRssKb);
      stdoutBytes = res.stdoutBytes;
      backendPerfEvents += parsePerfEvents(res.stderr);
    }

    const wallStats = summarizeSeries(wallSamples);
    const rssStats = summarizeSeries(rssSamples);
    commandResults[spec.name] = {
      args: spec.args,
      expectedExitCodes: spec.expectedExitCodes,
      warmupRuns: opts.warmup,
      measuredRuns: opts.runs,
      callCount: opts.warmup + opts.runs,
      warmupExitCode,
      wallMs: wallStats,
      peakRssKb: rssStats,
      peakRssMb: {
        p50: Math.round((rssStats.p50 / 1024) * 100) / 100,
        p95: Math.round((rssStats.p95 / 1024) * 100) / 100,
        max: Math.round((rssStats.max / 1024) * 100) / 100,
      },
      stdoutBytes,
      backendPerfEvents,
    };
  }
  return {
    workload: fixture.workload,
    seedMs: fixture.seedMs,
    commands: commandResults,
  };
}

function runUiBench(tier, opts, sandboxRoot) {
  const perfUiPath = resolve("tests", "perf-ui.mjs");
  if (!existsSync(perfUiPath)) {
    throw new Error(`UI perf harness not found: ${perfUiPath}`);
  }
  const records =
    opts.uiRecords > 0 ? opts.uiRecords : WORKLOADS[tier].uiRecords;
  const uiOut = join(sandboxRoot, `perf-ui-${tier}.json`);
  const args = [
    perfUiPath,
    "--out",
    uiOut,
    "--records",
    String(records),
    "--mode",
    opts.uiMode,
  ];
  if (opts.uiDist) {
    args.push("--dist", opts.uiDist);
  }
  const res = spawnSync(process.execPath, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (res.status !== 0) {
    throw new Error(
      `perf-ui.mjs failed for ${tier} (exit ${res.status}): ${(res.stderr || res.stdout).trim()}`,
    );
  }
  return JSON.parse(readFileSync(uiOut, "utf8"));
}

function readGitSha() {
  const res = spawnSync("git", ["rev-parse", "--short", "HEAD"], {
    encoding: "utf8",
  });
  return res.status === 0 ? res.stdout.trim() : "unknown";
}

function detectCliProfile(cliPath) {
  if (cliPath.includes(`${join("target", "release")}`)) return "release";
  if (cliPath.includes(`${join("target", "debug")}`)) return "debug";
  return "custom";
}

function compareWithBaseline(report, baselinePath, thresholdPct) {
  const resolved = resolve(baselinePath);
  if (!existsSync(resolved)) {
    return {
      baselinePath: resolved,
      thresholdPct,
      status: "no_baseline",
      regressions: [],
      metrics: [],
    };
  }
  const baseline = JSON.parse(readFileSync(resolved, "utf8"));
  const metrics = [];
  const regressions = [];

  const check = (key, current, base) => {
    if (typeof base !== "number" || !Number.isFinite(base) || base <= 0) {
      metrics.push({
        key,
        current,
        baseline: null,
        deltaPct: null,
        status: "baseline_missing",
      });
      return;
    }
    const deltaPct = Math.round(((current - base) / base) * 10000) / 100;
    const regressed = deltaPct > thresholdPct;
    const entry = {
      key,
      current,
      baseline: base,
      deltaPct,
      status: regressed ? "regressed" : "ok",
    };
    metrics.push(entry);
    if (regressed) {
      regressions.push(entry);
    }
  };

  for (const [tier, cliData] of Object.entries(report.cli)) {
    for (const [cmd, stats] of Object.entries(cliData.commands)) {
      const baseCmd = baseline.cli?.[tier]?.commands?.[cmd];
      check(
        `cli.${tier}.${cmd}.wallMs.p95`,
        stats.wallMs.p95,
        baseCmd?.wallMs?.p95,
      );
      check(
        `cli.${tier}.${cmd}.peakRssKb.p95`,
        stats.peakRssKb.p95,
        baseCmd?.peakRssKb?.p95,
      );
    }
  }

  for (const [tier, uiData] of Object.entries(report.ui)) {
    for (const [scenario, stats] of Object.entries(uiData.scenarios ?? {})) {
      const baseScenario = baseline.ui?.[tier]?.scenarios?.[scenario];
      check(
        `ui.${tier}.${scenario}.wallTimeMs`,
        stats.wallTimeMs,
        baseScenario?.wallTimeMs,
      );
      check(
        `ui.${tier}.${scenario}.cdp.jsHeapUsedMb`,
        stats.cdp?.jsHeapUsedMb ?? 0,
        baseScenario?.cdp?.jsHeapUsedMb,
      );
    }
  }

  return {
    baselinePath: resolved,
    thresholdPct,
    status: regressions.length > 0 ? "fail" : "pass",
    regressions,
    metrics,
  };
}

function buildBaselinePayload(report) {
  const cli = {};
  for (const [tier, cliData] of Object.entries(report.cli)) {
    const commands = {};
    for (const [cmd, stats] of Object.entries(cliData.commands)) {
      commands[cmd] = {
        wallMs: {
          p50: stats.wallMs.p50,
          p95: stats.wallMs.p95,
          p99: stats.wallMs.p99,
        },
        peakRssKb: {
          p50: stats.peakRssKb.p50,
          p95: stats.peakRssKb.p95,
          max: stats.peakRssKb.max,
        },
        peakRssMb: stats.peakRssMb,
      };
    }
    cli[tier] = { workload: cliData.workload, commands };
  }
  const ui = {};
  for (const [tier, uiData] of Object.entries(report.ui)) {
    const scenarios = {};
    for (const [name, stats] of Object.entries(uiData.scenarios ?? {})) {
      scenarios[name] = {
        wallTimeMs: stats.wallTimeMs,
        estimatedFps: stats.estimatedFps,
        longTasks: {
          count: stats.longTasks?.count ?? 0,
          maxDurationMs: stats.longTasks?.maxDurationMs ?? 0,
        },
        cdp: {
          jsHeapUsedMb: stats.cdp?.jsHeapUsedMb ?? 0,
          scriptDurationMs: stats.cdp?.scriptDurationMs ?? 0,
          layoutDurationMs: stats.cdp?.layoutDurationMs ?? 0,
        },
      };
    }
    ui[tier] = {
      recordCount: uiData.recordCount,
      mode: uiData.mode,
      profilerActive: uiData.profilerActive,
      scenarios,
    };
  }
  return {
    schemaVersion: 1,
    recordedAt: report.generatedAt,
    gitSha: report.gitSha,
    environment: report.environment,
    config: {
      warmup: report.config.warmup,
      runs: report.config.runs,
      thresholdPct: report.config.thresholdPct,
      cliProfile: report.config.cliProfile,
    },
    cli,
    ui,
  };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const cliPath = resolveCliBinary(opts.cli);
  const rssMethod = detectRssMethod();
  const cpus = os.cpus();
  const sandboxRoot = mkdtempSync(join(os.tmpdir(), "spm-perf-"));

  try {
    const cli = {};
    const ui = {};
    for (const tier of opts.tiers) {
      cli[tier] = benchmarkCliTier(cliPath, tier, opts, rssMethod, sandboxRoot);
      if (!opts.skipUi) {
        ui[tier] = runUiBench(tier, opts, sandboxRoot);
      }
    }

    const report = {
      schemaVersion: 1,
      generatedAt: new Date().toISOString(),
      gitSha: readGitSha(),
      environment: {
        platform: process.platform,
        release: os.release(),
        arch: process.arch,
        cpuModel: cpus[0]?.model ?? "unknown",
        cpuCount: cpus.length,
        totalMemMb: Math.round(os.totalmem() / (1024 * 1024)),
        nodeVersion: process.version,
        rssMethod,
      },
      config: {
        tiers: opts.tiers,
        warmup: opts.warmup,
        runs: opts.runs,
        thresholdPct: opts.thresholdPct,
        fullSize: opts.fullSize,
        skipUi: opts.skipUi,
        uiMode: opts.uiMode,
        cliPath,
        cliProfile: detectCliProfile(cliPath),
      },
      cli,
      ui,
      comparison: null,
    };

    if (opts.writeBaseline) {
      const targetBaseline = resolve(opts.baseline);
      const existing = existsSync(targetBaseline)
        ? JSON.parse(readFileSync(targetBaseline, "utf8"))
        : {};
      const next = buildBaselinePayload(report);
      const merged = {
        ...next,
        cli: { ...(existing.cli ?? {}), ...next.cli },
        ui: { ...(existing.ui ?? {}), ...next.ui },
      };
      mkdirSync(dirname(targetBaseline), { recursive: true });
      writeFileSync(targetBaseline, `${JSON.stringify(merged, null, 2)}\n`);
    }

    report.comparison = compareWithBaseline(
      report,
      opts.baseline,
      opts.thresholdPct,
    );
    if (opts.warnOnly && report.comparison.status === "fail") {
      report.comparison.status = "warn";
    }

    const outPath = resolve(opts.out);
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`);

    for (const [tier, cliData] of Object.entries(report.cli)) {
      console.log(`CLI [${tier}] (seed ${cliData.seedMs}ms, rss=${rssMethod})`);
      for (const [cmd, stats] of Object.entries(cliData.commands)) {
        console.log(
          `  ${cmd.padEnd(12)} p50=${stats.wallMs.p50}ms p95=${stats.wallMs.p95}ms p99=${stats.wallMs.p99}ms rssP95=${stats.peakRssMb.p95}MB`,
        );
      }
    }
    for (const [tier, uiData] of Object.entries(report.ui)) {
      console.log(
        `UI  [${tier}] (records=${uiData.recordCount}, mode=${uiData.mode}, profiler=${uiData.profilerActive})`,
      );
      for (const [name, stats] of Object.entries(uiData.scenarios ?? {})) {
        console.log(
          `  ${name.padEnd(22)} wall=${stats.wallTimeMs}ms fps=${stats.estimatedFps} longTasks=${stats.longTasks?.count ?? 0} heap=${stats.cdp?.jsHeapUsedMb ?? 0}MB`,
        );
      }
    }
    console.log(`Report: ${outPath}`);
    console.log(`Baseline status: ${report.comparison.status}`);
    for (const reg of report.comparison.regressions) {
      console.error(
        `REGRESSION ${reg.key}: ${reg.current} vs ${reg.baseline} (+${reg.deltaPct}% > ${opts.thresholdPct}%)`,
      );
    }

    if (report.comparison.status === "fail") {
      process.exitCode = 1;
    }
  } finally {
    if (!opts.keepTemp) {
      rmSync(sandboxRoot, { recursive: true, force: true });
    }
  }
}

try {
  main();
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}
