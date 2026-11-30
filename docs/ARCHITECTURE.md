# Architecture

**SPM Self-Test** shares a single Rust core library (`spm_selftest`) between the Tauri 2 desktop application and `spm-selftest-cli` to guarantee identical parsing, compliance validation, flashing, and export behavior.

## System Overview

```mermaid
flowchart TD
    subgraph UI["Frontend (React 19 + TypeScript + Base UI)"]
        App["App.tsx (Drag & Drop, Dialogs, Navigation)"]
        SelfTest["SelfTestPage.tsx + ReviewDialog"]
        DirectFlashUI["DirectFlashDialog + FirmwareSummaryCard + TargetSelector + FlashHistoryPanel"]
        Settings["SettingsDialog + FlashSettings + VendorFlashPanel"]
    end

    subgraph IPC["Tauri Desktop Shell (src-tauri/src/main.rs)"]
        DirectCmds["direct_flash.rs"]
        FlashCmds["flashing.rs / vendor_flash.rs / firmware_source.rs"]
        SelfTestCmds["self_test.rs"]
        ACL["build.rs + capabilities/main.json"]
    end

    subgraph Core["Shared Rust Core (src-tauri/src/lib.rs)"]
        FlashCore["flash_core/ (types, resolve, ports, targets, execute, history)"]
        SelfTestCore["self_test/ (adb, collector, storage, diff, exporter, hardware, launcher)"]
        Checks["checks.rs (IR/MR/SMR/LR + Fingerprint Check)"]
        Review["review.rs (SPM Gate)"]
        Soc["soc.rs (Unisoc / MediaTek / Qualcomm)"]
    end

    CLI["spm-selftest-cli.rs"]

    App --> DirectFlashUI
    App --> SelfTest
    App --> Settings
    DirectFlashUI --> DirectCmds
    Settings --> FlashCmds
    SelfTest --> SelfTestCmds
    DirectCmds --> FlashCore
    FlashCmds --> SelfTestCore
    SelfTestCmds --> SelfTestCore
    SelfTestCore --> Checks
    SelfTestCore --> Review
    SelfTestCore --> Soc
    CLI --> FlashCore
    CLI --> SelfTestCore
```

## Directory Map

| Path | Responsibility |
| --- | --- |
| `src/App.tsx` | App shell, theme/language state, Explorer drag-and-drop router, dialog coordination |
| `src/SelfTestPage.tsx` | Record browser, detail tabs, compliance checks, diff view, export & email preview |
| `src/components/direct-flash-dialog.tsx` | Direct version-path flashing modal |
| `src/components/flash/` | Decoupled `FirmwareSummaryCard`, `TargetSelector`, `FlashHistoryPanel` |
| `src/components/flash-settings.tsx` | Legacy/advanced tool detection, SMB directory listing, catalog, and manual Fastboot/Vendor panels |
| `src-tauri/src/flash_core/` | Tauri-independent flashing core (`types`, `resolve`, `ports`, `targets`, `execute`, `history`) |
| `src-tauri/src/direct_flash.rs` | Tauri IPC commands & native confirmation dialogs for direct/batch flashing |
| `src-tauri/src/checks.rs` | GMS compliance rules (`IR`, `MR`, `SMR`, `LR`, patch expiry, `user` fingerprint reuse) |
| `src-tauri/src/review.rs` | SPM review plan generation, fingerprint invalidation, and export gating |
| `src-tauri/src/bin/spm-selftest-cli.rs` | Headless CLI entrypoint |
| `scripts/release-checks.mjs` | Verifies every registered Tauri command has an explicit ACL entry and permission |

## Tauri Capability & ACL Model

Every Tauri command registered in `tauri::generate_handler![...]` in `src-tauri/src/main.rs` must be:
1. Declared in `tauri_build::AppManifest::new().commands(&[...])` inside [src-tauri/build.rs](file:///C:/Users/shiso/dev/spm-selftest-oss/src-tauri/build.rs).
2. Granted explicitly in [src-tauri/capabilities/main.json](file:///C:/Users/shiso/dev/spm-selftest-oss/src-tauri/capabilities/main.json) (e.g. `allow-flash-enter-download-mode`).

`node --test scripts/release-checks.mjs` enforces this invariant on every CI run.

## Architecture Decision Records

- [docs/adr/0001-self-test-core.md](adr/0001-self-test-core.md) — Shared Rust core for GUI and CLI
- [docs/adr/0002-comment-policy.md](adr/0002-comment-policy.md) — Zero-comment policy and ADR documentation
