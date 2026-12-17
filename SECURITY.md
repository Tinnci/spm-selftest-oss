# Security Policy

## Supported Versions

| Version | Supported |
| --- | --- |
| `0.1.x` (Latest Release) | Yes |
| `< 0.1.10` | No — please upgrade via in-app updater or GitHub Releases |

## Security Design & Guardrails

- **Minimal Tauri Capabilities**: The main window uses explicit command ACLs (`src-tauri/build.rs` + `src-tauri/capabilities/main.json`) and restricts external URL opening to the project repository.
- **Explicit Flash & Reboot Confirmations**: Destructive device operations (`flash_execute_version`, `flash_execute_batch`, `flash_enter_download_mode`, `flash_image`, `flash_reboot`, `vendor_flash_run`) require user confirmation via native warning dialogs (or explicit `--yes` in CLI) and are serialized behind a global `FLASH` mutex.
- **Firmware Integrity & Archive Safety**:
  - Rejects empty (`0`-byte) and truncated `.pac` files.
  - Verifies PAC header + data CRC16 checksums before UNISOC flashing.
  - Enforces zip-slip path traversal checks, symlink rejection, entry count limits (`512`), and uncompressed size limits (`32 GiB`) during `.zip` extraction.
  - Verifies SMB/remote files do not change size or timestamp mid-staging.
  - Enforces `WriteEfuse=0` in ResearchDownload profiles, `firmware-upgrade` (with `download-only` fallback) in MTK V5, and native `-c firmware-upgrade` (for `flash.xml`) or a strict `WRITE-PARTITIONS` XML tag/DTD whitelist (for console XML / `download-only`) in MTK V6.
- **Signed Desktop Updates**: Release installers and portable binaries are signed with Tauri's Ed25519 updater key and verified against the embedded public key before installation.

## Reporting a Vulnerability

Please **do not** open public GitHub issues for security vulnerabilities. Report them privately to the repository maintainers via GitHub Security Advisories (`Security → Advisories → Report a vulnerability`) with reproduction steps and affected version details.
