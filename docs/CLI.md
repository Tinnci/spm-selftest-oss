# CLI Reference (`spm-selftest-cli`)

`spm-selftest-cli` shares the exact same Rust core (`src-tauri/src/lib.rs`) as the desktop application for headless automation, CI stations, and batch operations.

## Build & Location

```bash
npm run cli:build
```

Binary output:
- Windows: `src-tauri/target/debug/spm-selftest-cli.exe` (or inside the portable release ZIP)
- Linux: `src-tauri/target/debug/spm-selftest-cli`

---

## Commands

### Environment & Self-Test

```bash
# Check adb availability and connected devices
spm-selftest-cli doctor [--adb <PATH>] [--json]

# Capture a device self-test record (ir | mr | smr | lr)
spm-selftest-cli capture --serial <SN> --type ir \
  [--name "DEMO-A1_IR_V14_20261130"] [--note "..."] \
  [--model-code ...] [--ota-version ...] \
  [--patch-reference YYYY-MM-DD] \
  [--adb <PATH>] [--json] [--no-pause]

# List, rename, and diff records
spm-selftest-cli list [--type ir|mr|smr|lr] [--result pass|warn|error] [--model <NAME>] [--json]
spm-selftest-cli rename <ID> <NEW_NAME> [--json]
spm-selftest-cli diff <BASELINE_ID> <TARGET_ID> [--json]

# Inspect launcher layout (Gemini Screen 1/2 check)
spm-selftest-cli launcher --serial <SN> [--adb <PATH>] [--json]
```

### SPM Review & Export

```bash
# Inspect SPM review plan and gate status
spm-selftest-cli review <ID> [--baseline <BASELINE_ID>] [--json]

# Export record (blocked by default until SPM review is complete; pass --force to bypass)
spm-selftest-cli export <ID> --format md|json|csv|xlsx|txt4 \
  [--out <PATH>] [--encoding bom|utf8|gbk] [--locale en|zh-CN] [--force] [--json]

# Backup and restore all self-test records
spm-selftest-cli backup --out <FILE.zip> [--json]
spm-selftest-cli import <FILE.zip> [--overwrite] [--json]
spm-selftest-cli import-cts <DIR_OR_ZIP_OR_JSON> [--name <NAME>] [--model-code <CODE>] [--type ir|mr|smr|lr] [--json]
```

### Direct Version Flashing

```bash
# 1. Dry-run: resolve firmware, detect connected targets, and show download-mode plan
spm-selftest-cli flash "\\nas\Publish\ModelX\build.zip" --dry-run --json

# 2. Flash a specific device (requires --yes; aborts if multiple compatible devices exist without --serial/--port)
spm-selftest-cli flash "D:\Firmware\V1.2.pac" --serial <ADB_SERIAL> --wait-adb --yes
spm-selftest-cli flash "D:\Firmware\MT6768\" --serial <ADB_SERIAL> --mtk-reboot-mode preloader --mtk-mode download-only --yes

# 3. Inspect flash audit history
spm-selftest-cli flash-history [--limit 20] [--json]
```

Common `flash` flags:
- `--candidate <NAME>` — select a specific package when a folder/archive contains multiple candidates
- `--serial <ADB_SERIAL>` / `--fastboot-serial <FB_SERIAL>` / `--port <COM_NUMBER>` — target device
- `--mtk-reboot-mode <preloader|download|manual>` — MediaTek ADB download-mode strategy (default: `preloader`)
- `--da <PATH>` / `--auth <PATH>` — override MTK V5 Download Agent or OEM auth file
- `--product <NAME>` / `--partition <NAME>` — Fastboot expected product or single-image partition override
- `--no-reset` — skip post-flash device reboot
- `--wait-adb` — wait up to 90s for ADB to come back online after reboot

---

## Exit Codes

| Code | Meaning |
| --- | --- |
| `0` | Success |
| `2` | Environment failure (`adb` missing or unreachable) |
| `3` | Device capture or flash execution failure |
| `4` | Capture succeeded with compliance `ERROR`, or export blocked by incomplete SPM review |
| `5` | Invalid arguments, missing record, multiple ambiguous targets, or missing `--yes` confirmation |

Patch expiry and lock dates follow MADA calendar rules. MTK full-package flashing requires an explicit mode when the default would repartition the device. Use `--mtk-mode download-only` to avoid a firmware upgrade. Selecting `--mtk-mode firmware-upgrade` may erase user data.
