<div align="center">
  <img src="src-tauri/icons/128x128.png" alt="SPM Self-Test" width="88" height="88" />
  <h1>SPM Self-Test / SPM 自测</h1>
  <p>
    Cross-platform Android GMS device self-test, compliance verification, direct firmware flashing, and submission reporting suite.<br />
    Built with <strong>Tauri 2</strong>, <strong>React 19</strong>, and <strong>Rust</strong> for Windows and Linux.
  </p>

  [![CI](https://github.com/Tinnci/spm-selftest-oss/actions/workflows/ci.yml/badge.svg)](https://github.com/Tinnci/spm-selftest-oss/actions/workflows/ci.yml)
  [![Desktop Release](https://github.com/Tinnci/spm-selftest-oss/actions/workflows/release.yml/badge.svg)](https://github.com/Tinnci/spm-selftest-oss/actions/workflows/release.yml)
  [![Latest Release](https://img.shields.io/github/v/release/Tinnci/spm-selftest-oss)](https://github.com/Tinnci/spm-selftest-oss/releases/latest)
  [![License](https://img.shields.io/badge/License-Apache--2.0-blue.svg)](LICENSE)
</div>

---

## Overview

**SPM Self-Test** streamlines Android GMS pre-submission engineering workflows from flashing a build to generating the final submission report:

- **Direct Version-Path Flashing**: Drop or paste any local path, Windows Explorer quoted path, UNC share, `smb://`, `file://`, or `.zip` archive to auto-detect the engine (**UNISOC**, **MTK V5**, **MTK V6**, **Fastboot**), score connected devices, enter download mode automatically, flash, and chain into Self-Test capture.
- **Device Self-Test & Compliance**: Collects build properties, GMS/patch metadata, SoC vendor/model, packages, features, launcher layout (Gemini Screen 1/2 check), hardware inventory, and DRM libraries; validates **IR / MR / SMR / LR** rules including BaseOS, FirstAPI, security patch windows, and unchanged `ro.build.fingerprint` across different `user` builds.
- **Diff, SPM Review & Submission Export**: Compares against smart or manual baselines, enforces blocking SPM review checklists with fingerprint invalidation, and exports **Markdown**, **JSON**, **CSV**, **4-sheet XLSX**, **txt4** (`UTF-8 BOM` / `UTF-8` / `GBK`), and ready-to-send GMS submission emails.
- **Shared Core CLI**: Scriptable `spm-selftest-cli` sharing the exact same Rust core (`src-tauri/src/lib.rs`) as the desktop GUI.

```mermaid
flowchart LR
    A["Firmware Path / Drop<br/>(Local, UNC, smb://, .zip)"] --> B["Direct Flash<br/>Auto-Engine & Target Pick"]
    B --> C["Auto Download Mode<br/>& Verified Flash"]
    C --> D["ADB Self-Test Capture<br/>& Compliance Checks"]
    D --> E["Baseline Diff<br/>& SPM Review"]
    E --> F["Export<br/>XLSX / MD / txt4 / Email"]
```

---

## Device identity and project codes

Device model and device code come from Android properties. Project code is optional. In record details, save a project code and choose **Remember** to associate it locally with that model, device code and chip. You can replace or remove this mapping without editing other records. The mapping stays in this app profile. Codes saved on individual records travel with reports and backups.

When capturing a device or editing a record, review the suggested project and select **Use** to apply it. Suggestions use a remembered association or an unambiguous device history. A known project code matching a complete folder name near the selected path can also be suggested. A similar filename or a shared serial number alone cannot establish identity.

Automatic baselines require a matching device model and compatible source. Conflicting device codes, chips or project codes exclude a candidate. Spaces and underscores in model names are treated alike. Selecting a different release clears the inherited project code, OTA version and baseline.

## Offline release preflight

Open **New collection → Offline preflight** and choose a release directory or a single target files ZIP. You can also paste a quoted Windows or UNC path. Directory checks cover the user package, target files and symbols. Unisoc directories additionally require an OTA package, vmlinux and a debug vendor boot image. ZIP readability checks use the central directory. They do not decompress every payload.

```sh
spm-selftest-cli preflight "/path/to/release" --type smr --json
spm-selftest-cli preflight "/path/to/release" --target-file "demo-target_files-123.zip" --save --json
```

The desktop saves each completed scan. The CLI previews by default. Recheck uses saved evidence. Start a new scan after replacing files. Automatic baselines stay within the same capture source. For manual comparisons between offline and device records, the app skips incompatible APK, feature and DRM inventories. Verify runtime properties on the device.

## Documentation

| Document | Description |
| --- | --- |
| [docs/DIRECT-FLASH.md](docs/DIRECT-FLASH.md) | Direct version-path flashing, multi-device recommendation, batch queue, download modes, and SMB staging |
| [docs/CLI.md](docs/CLI.md) | Complete `spm-selftest-cli` command reference, flags, and exit codes |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | System architecture, module map, Tauri ACL permissions, and ADRs |
| [docs/review-workflow.md](docs/review-workflow.md) | SPM review checklist, fingerprint invalidation, and UNISOC `vendor_boot_debug` rules |
| [docs/WINDOWS.md](docs/WINDOWS.md) | Windows end-user installation, WebView2 runtime, and portable ZIP notes |
| [docs/requirements-gap.md](docs/requirements-gap.md) | Requirement coverage status and roadmap notes |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Development setup, coding standards, zero-comment policy, and PR checklist |
| [SECURITY.md](SECURITY.md) | Security model, Tauri capability boundaries, and vulnerability reporting |

---

## Quick Start

### End Users (Pre-built Binaries)

Download the latest signed installer or portable bundle from [GitHub Releases](https://github.com/Tinnci/spm-selftest-oss/releases/latest):

- **Windows x64 / ARM64**: `*-setup.exe` (NSIS installer) or `SPM-SelfTest-*-windows-*.zip` (portable GUI + `spm-selftest-cli.exe`).
- **Linux x86_64**: `*.AppImage`.

#### Set up ADB and Fastboot

The app checks `PATH`, `ANDROID_SDK_ROOT`, `ANDROID_HOME` and saved tool locations. If ADB is missing, open **New collection** and choose **Google download** or **Mirror · Google CDN**. Extract the ZIP to a permanent folder, click **Select extracted folder**, and select the `platform-tools` directory containing both executables. This saves both paths for the app. The same options appear in **Settings → Flashing tools & path discovery** when either tool is missing.

To use a detected tool from a terminal, choose **Add to user PATH** and confirm the directory. One entry covers all tools in that folder. Reopen your terminal on Windows or sign out and back in on Linux. Enable USB debugging on the device and authorize the computer.

### Developers

Prerequisites: **Node.js 22.12+** (`.nvmrc`) and **Rust 1.99** (`rust-toolchain.toml`).

```bash
npm ci                 # Install frontend dependencies
npm run tauri dev      # Run desktop app in development mode
npm run dev            # Frontend-only browser preview on port 1430
npm run check          # Run full local CI gate (lint, comments, format, build, Vitest, Clippy, Cargo tests)
npm run desktop:build  # Build debug desktop + CLI binaries
npm run desktop:package # Package NSIS / AppImage
```

---

## Data Storage

Records and flash history are stored independently from Maon:

| Platform | Default Directory |
| --- | --- |
| **Windows** | `%LOCALAPPDATA%\SPM-SelfTest` |
| **Linux** | `$XDG_DATA_HOME/SPM-SelfTest` or `~/.local/share/SPM-SelfTest` |

- Override the storage directory for isolated runs or CI with `SPM_SELFTEST_HOME`.
- In **Check release**, choose a folder and select **Remember folder**. The app stores the absolute path in `release-directory.txt` under this data directory and reads it at runtime. Windows accepts UNC paths such as `\\server.example.invalid\share\Demo`. On Linux, select the mounted folder.
- A new check opens with the saved folder. Picking a different folder or ZIP affects the current check. Select **Use saved folder now** to switch back or **Save current folder instead** to save the new folder. **Stop autofill** keeps the current input and clears the preference for future checks.
- **Run again** starts with the original record’s path and target selection.
- Backup archives exclude the preference file. Saved preflight records, exported reports and copied issue lists may contain source paths. Review them before sharing.
- Layout: `index.json`, `records/<id>.json`, content-addressed `blobs/`, `reviews/`, and `flash-history.json`.
- On first launch when the directory is empty, existing records from Maon (`Tinnci/self-tests`) are imported once automatically.

---

## CI/CD & Releases

- **[CI](.github/workflows/ci.yml)**: Runs `changes` detection, then executes `frontend` (version check, ACL manifest check, ESLint, comment ratchet, Prettier, Vite build, Vitest) and `native` (Ubuntu & Windows Clippy, Cargo tests, debug builds) **in parallel**.
- **[Cut Release](.github/workflows/cut-release.yml)**: Bumps versions via `scripts/bump-release.mjs`, commits `chore(release): vX.Y.Z`, tags, and triggers **[Desktop Release](.github/workflows/release.yml)**.
- **[Desktop Release](.github/workflows/release.yml)**: Builds signed NSIS/AppImage installers, Windows portable EXEs + ZIPs + SHA-256 checksums, and publishes `latest.json` for in-app auto-updates.

---

## License

Derived from Maon and distributed under the **Apache License 2.0**. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
