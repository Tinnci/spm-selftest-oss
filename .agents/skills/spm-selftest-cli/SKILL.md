---
name: spm-selftest-cli
description: Operate spm-selftest-cli for Android device diagnostics, SPM compliance self-tests, build diffs, gated exports, and safe direct firmware flashing (Fastboot, MTK V5/V6, UNISOC) with structured JSON output and deterministic exit codes.
---

# spm-selftest-cli

Use this skill when automating Android device inspection, IR/MR/SMR/LR self-test captures, build comparisons, SPM compliance reviews/exports, direct firmware flashing (local or cached firmware files), or flash audit history via `spm-selftest-cli`.

> **SMB / UNC firmware note:** `spm-selftest-cli` inspects local and cached firmware paths directly. If Windows blocks direct UNC/SMB reads (Win32 error 5 / `remote_smb_unsupported`), download and verify the firmware via the **SPM Self-Test desktop app** first, then pass the resulting local cached path to `spm-selftest-cli`.

## Binary Discovery

Locate the CLI binary in this order:
1. `spm-selftest-cli` on `PATH` (or inside an extracted portable release folder, which also includes `skills/spm-selftest-cli/SKILL.md` for opt-in installation). On Windows, the NSIS setup installer also offers an opt-in prompt to add `$INSTDIR\bin\spm-selftest-cli.exe` to user `PATH` and install `SKILL.md` to `%USERPROFILE%\.agents\skills\spm-selftest-cli\SKILL.md` (silently refreshed on auto-updates if already installed, and cleaned up on uninstall).
2. `src-tauri/target/release/spm-selftest-cli.exe` (or `spm-selftest-cli` on Linux/macOS).
3. `src-tauri/target/debug/spm-selftest-cli.exe` (or `spm-selftest-cli` on Linux/macOS).
4. If missing in a source checkout, build it with:

```bash
npm run cli:build
```

## Agent Safety & Execution Rules

1. **Always pass `--json`** so output and argument errors are structured (`stderr` receives JSON errors and NDJSON flash progress events with optional `bytesPerSec` and `etaSeconds` during staging/extraction; `stdout` remains clean final JSON).
2. **For device operations, run `doctor --json` first** to confirm `adb` availability (`exit 0`, no `error`) and connected device serials.
3. **Always run `flash "<PATH>" --dry-run --json` before flashing** to inspect `engine_available`, `candidates`, `targets`, `mode_plan`, `storageSummary`, and `v6RebootAction`.
4. **Never pass `--yes` to `flash` without explicit user authorization for that specific firmware and target device.** Always pass an explicit `--serial`, `--fastboot-serial`, or `--port`.
5. **Never pass `--force` to `export`** unless the user explicitly asks to bypass the SPM review gate.
6. **Parse exit codes strictly:**
   - `0` — Success
   - `2` — Environment failure (`adb` missing or unreachable)
   - `3` — Device capture or flash execution failure
   - `4` — Capture succeeded with compliance `ERROR`, or export blocked by incomplete SPM review
   - `5` — Invalid arguments, missing record, multiple ambiguous targets, or missing `--yes` confirmation

## Core Workflows

### 1. Preflight

```bash
spm-selftest-cli doctor --json
spm-selftest-cli diagnostics --json
spm-selftest-cli capabilities --json
spm-selftest-cli common-checks --record "<ID>" --json
```

### Offline release preflight

```bash
spm-selftest-cli preflight "<directory-or-target_files.zip>" --type smr --json
spm-selftest-cli preflight "<directory>" --target-file "<exact-zip-name>" --baseline "<record-id>" --save --json
```

Preflight works without ADB. A directory checks release deliverables, while a single ZIP checks its own contents. The default type is SMR. Use `--save` to persist the record. Preview is the default. The JSON response contains `saved`, `record.checks` and `record.preflight`. Exit code 4 indicates blocking checks even when the report was saved. Exit code 5 with `multiple_target_files` requires an explicit archive name from the reported list. Supply `--baseline __none__` to disable automatic matching.

### 2. Safe Direct Flash

```bash
# Step 1: Resolve firmware, engine availability, and target mode plan
spm-selftest-cli flash "<PATH>" --dry-run --json

# Step 2: Execute only after explicit user confirmation
spm-selftest-cli flash "<PATH>" --serial <ADB_SERIAL> \
  [--candidate <NAME>] \
  [--fastboot-serial <FB_SERIAL>] \
  [--port <COM_NUMBER>] \
  [--mtk-mode download-only|firmware-upgrade] [--mtk-reboot-mode preloader|download|manual] \
  [--da <PATH>] [--auth <PATH>] \
  [--product <NAME>] [--partition <NAME>] \
  [--no-reset] [--wait-adb] \
  --yes --json

# Step 3: Inspect flash audit log
spm-selftest-cli flash-history --limit 20 --json

# Step 4: Inspect or configure flashing tools (Everything / drive scan / custom path)
spm-selftest-cli tools --json
spm-selftest-cli tools --scan --json
spm-selftest-cli tools --set "D:\Tools\SP_Flash_Tool_Selector" --json
spm-selftest-cli tools --reset --json
```

### 3. Self-Test Capture, List, Diff & Launcher

```bash
spm-selftest-cli capture --serial <SN> --type ir|mr|smr|lr \
  [--name "MODEL_IR_V1_20261130"] [--note "..."] \
  [--model-code <CODE>] [--ota-version <VER>] \
  [--patch-reference YYYY-MM-DD] \
  [--adb <PATH>] [--no-pause] --json

spm-selftest-cli list [--type ir|mr|smr|lr] [--result pass|warn|error] [--model <NAME>] --json
spm-selftest-cli diff <LEFT_ID> <RIGHT_ID> --json
spm-selftest-cli rename <ID> <NEW_NAME> --json
spm-selftest-cli launcher --serial <SN> [--adb <PATH>] --json
```

### 4. Review, Export & Backup

```bash
spm-selftest-cli review <ID> [--baseline <BASELINE_ID>] --json

spm-selftest-cli export <ID> --format md|json|csv|xlsx|txt4 \
  [--out <PATH>] [--encoding bom|utf8|gbk] [--locale en|zh-CN] --json

spm-selftest-cli backup --out <FILE.zip> --json
spm-selftest-cli import <FILE.zip> [--overwrite] --json
spm-selftest-cli import-cts <DIR_OR_ZIP_OR_JSON> [--name <NAME>] [--model-code <CODE>] [--type ir|mr|smr|lr] --json
```

## Flashing Tool Discovery & Troubleshooting

When `flash --dry-run --json` reports `engine_available: false`, run `spm-selftest-cli tools --scan --json` (uses `es.exe` Everything if installed, Windows `.lnk` shortcuts, and a bounded drive scan) or configure a path with `spm-selftest-cli tools --set "<PATH>" --json`:

- **Overrides & persistence**: `SPM_ADB_PATH`, `SPM_FASTBOOT_PATH`, `SPM_MTK_V5_PATH`, `SPM_MTK_V6_PATH`, `SPM_UNISOC_PATH` env vars, or `flash-tools.json` in `SPM_SELFTEST_HOME`.
- **`adb` / `fastboot`**: `<exe_dir>/tools/fastboot/`, `PATH`, `ANDROID_SDK_ROOT` / `ANDROID_HOME` (`platform-tools/`), or `%LOCALAPPDATA%\Android\Sdk\platform-tools\`.
- **MTK SP Flash Tool V5 / V6 (Windows)**: `Desktop`, `Downloads`, `Documents`, `C:\Tools`, `D:\Tools` (`SP_Flash_Tool_Selector_*`), or Desktop/Start Menu `.lnk` shortcuts.
- **UNISOC CmdDloader (Windows)**: `Desktop`, `Downloads`, `Documents`, `C:\Tools`, `D:\Tools` (`UNISOC download tools\Bin\CmdDloader.exe`), or Desktop/Start Menu `.lnk` shortcuts.

## Agent Reporting Format

Return a concise summary containing:
- Command executed and exit code
- Target device serial or COM port
- Record ID or flash result (`resolved_file`, `engine`, `verified`, `processExitCode`, `writeConfirmation`, `adbReconnect`, `adbBootCompleted`, `adbBuildId`, `port`)
- Any blocking compliance checks, warnings, or missing-engine hints
- Output artifact or flash log path

Patch expiry and lock dates follow MADA calendar rules. MTK full-package flashing requires an explicit mode when the default would repartition the device. Use `--mtk-mode download-only` to avoid a firmware upgrade. Selecting `--mtk-mode firmware-upgrade` may erase user data.
