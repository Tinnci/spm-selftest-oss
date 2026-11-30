# Contributing to SPM Self-Test

Thank you for contributing! Please follow the project conventions and verification gates below so CI passes on the first try.

## Prerequisites

- **Node.js 22.12+** (see `.nvmrc`) and `npm`
- **Rust 1.99** (see `rust-toolchain.toml`, includes `rustfmt` and `clippy`)
- **Linux system dependencies** (Ubuntu/Debian):
  ```bash
  sudo apt-get install -y libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev patchelf
  ```

## Local Setup & Verification

```bash
npm ci
npm run tauri dev   # Launch desktop app
npm run check       # Full local CI gate
```

Individual checks:

```bash
npm run check:versions
node --test scripts/release-checks.mjs
npm run lint
npm run lint:comments
npm run format:check
npm run build
npm test
cargo fmt --manifest-path src-tauri/Cargo.toml --check
cargo clippy --locked --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --locked --manifest-path src-tauri/Cargo.toml
```

## Coding Standards

1. **Zero Source Comments**: `eslint-rules/no-comments.mjs` and `scripts/comment-ratchet.mjs` prohibit adding new comments (`//`, `/* */`, `///`) in JS/TS/TSX and Rust source files. Document non-obvious design decisions in `docs/adr/` instead.
2. **Locale Parity**: Every i18n key added to `src/locales/en.json` must also be added to `src/locales/zh-CN.json` (verified by `src/locales.test.ts`).
3. **Tauri Command ACLs**: Any new `#[tauri::command]` registered in `src-tauri/src/main.rs` must be added to `src-tauri/build.rs` and `src-tauri/capabilities/main.json` (verified by `scripts/release-checks.mjs`).
4. **Cross-Platform Builds**: Gate Windows-only APIs (`windows_sys`, `CommandExt::creation_flags`, `pnputil`) with `#[cfg(windows)]` so Linux CI builds cleanly with `-D warnings`.
5. **Formatting**: Run `npm run format` and `cargo fmt --manifest-path src-tauri/Cargo.toml` before committing.
