import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), "spm-selftest-release-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function run(dir, script, ...args) {
  return spawnSync(
    process.execPath,
    [fileURLToPath(new URL(script, import.meta.url)), ...args],
    { cwd: dir, encoding: "utf8" },
  );
}

test("registered desktop commands have permission in the main window", () => {
  const read = (file) =>
    readFileSync(new URL(`../src-tauri/${file}`, import.meta.url), "utf8");
  const handlers = read("src/main.rs").match(
    /tauri::generate_handler!\[([^\]]+)\]/,
  );
  const manifest = read("build.rs").match(/\.commands\(&\[([^\]]+)\]/);
  assert.ok(handlers && manifest);
  const declared = new Set(
    Array.from(manifest[1].matchAll(/"(\w+)"/g), ([, name]) => name),
  );
  const { permissions } = JSON.parse(read("capabilities/main.json"));
  for (const handler of handlers[1]
    .trim()
    .split(/\s*,\s*/)
    .filter(Boolean)) {
    const name = handler.split("::").at(-1);
    const permission = `allow-${name.replaceAll("_", "-")}`;
    assert.ok(declared.has(name), `Missing app manifest command ${name}`);
    assert.ok(
      permissions.includes(permission),
      `Missing main window permission ${permission}`,
    );
  }
  if (read("src/main.rs").includes("tauri_plugin_spm_selftest")) {
    assert.ok(
      permissions.includes("spm-selftest:default"),
      "Missing main window permission spm-selftest:default",
    );
  }
});

test("plugin commands match build manifest and default permissions", () => {
  const read = (file) =>
    readFileSync(
      new URL(
        `../src-tauri/crates/tauri-plugin-spm-selftest/${file}`,
        import.meta.url,
      ),
      "utf8",
    );
  const handlers = read("src/lib.rs").match(
    /tauri::generate_handler!\[([^\]]+)\]/,
  );
  const manifest = read("build.rs").match(
    /const\s+COMMANDS:\s*&\[&str\]\s*=\s*&\[([^\]]+)\]/,
  );
  const defaultToml = read("permissions/default.toml");
  assert.ok(handlers && manifest);
  const handlerNames = Array.from(
    handlers[1].matchAll(/commands::(\w+)/g),
    ([, name]) => name,
  );
  const declared = new Set(
    Array.from(manifest[1].matchAll(/"(\w+)"/g), ([, name]) => name),
  );
  const granted = new Set(
    Array.from(defaultToml.matchAll(/"(allow-[^"]+)"/g), ([, perm]) => perm),
  );
  assert.equal(handlerNames.length, declared.size);
  for (const name of handlerNames) {
    assert.ok(declared.has(name), `Missing plugin manifest command ${name}`);
    const permission = `allow-${name.replaceAll("_", "-")}`;
    assert.ok(
      granted.has(permission),
      `Missing plugin default permission ${permission}`,
    );
  }
  for (const name of declared) {
    assert.ok(
      handlerNames.includes(name),
      `Plugin manifest command ${name} is not registered in generate_handler!`,
    );
  }
});

test("frontend Tauri core and plugin API calls have permissions in the main window", () => {
  const { permissions } = JSON.parse(
    readFileSync(
      new URL("../src-tauri/capabilities/main.json", import.meta.url),
      "utf8",
    ),
  );
  const granted = new Set(
    permissions.map((entry) =>
      typeof entry === "string" ? entry : entry.identifier,
    ),
  );

  const srcRoot = fileURLToPath(new URL("../src", import.meta.url));
  const files = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (
        /\.(ts|tsx)$/.test(entry.name) &&
        !/\.test\.(ts|tsx)$/.test(entry.name)
      ) {
        files.push(full);
      }
    }
  };
  walk(srcRoot);

  const windowMethods = new Map([
    ["onCloseRequested", "core:window:allow-destroy"],
    ["destroy", "core:window:allow-destroy"],
    ["close", "core:window:allow-close"],
    ["minimize", "core:window:allow-minimize"],
    ["toggleMaximize", "core:window:allow-toggle-maximize"],
    ["startDragging", "core:window:allow-start-dragging"],
    ["isMaximized", "core:window:allow-is-maximized"],
    ["maximize", "core:window:allow-maximize"],
    ["unmaximize", "core:window:allow-unmaximize"],
    ["setFocus", "core:window:allow-set-focus"],
    ["hide", "core:window:allow-hide"],
    ["show", "core:window:allow-show"],
  ]);

  const modulePermissions = new Map([
    [
      "@tauri-apps/api/app",
      new Map([["getVersion", "core:app:allow-version"]]),
    ],
    ["@tauri-apps/api/event", new Map([["listen", "core:event:allow-listen"]])],
    [
      "@tauri-apps/plugin-clipboard-manager",
      new Map([
        ["readText", "clipboard-manager:allow-read-text"],
        ["writeText", "clipboard-manager:allow-write-text"],
      ]),
    ],
    [
      "@tauri-apps/plugin-opener",
      new Map([
        ["revealItemInDir", "opener:allow-reveal-item-in-dir"],
        ["openUrl", "opener:allow-open-url"],
      ]),
    ],
    [
      "@tauri-apps/plugin-process",
      new Map([
        ["relaunch", "process:allow-restart"],
        ["exit", "process:allow-exit"],
      ]),
    ],
  ]);

  for (const file of files) {
    const source = readFileSync(file, "utf8");
    if (source.includes("@tauri-apps/api/window")) {
      for (const [method, permission] of windowMethods) {
        if (new RegExp(`\\.${method}\\s*\\(`).test(source)) {
          assert.ok(
            granted.has(permission),
            `${file} calls window.${method}() without ${permission} in capabilities/main.json`,
          );
        }
      }
    }
    for (const [pkg, exportsMap] of modulePermissions) {
      const importRegex = new RegExp(
        `import\\s*\\{([^}]+)\\}\\s*from\\s*["']${pkg.replace("/", "\\/")}["']`,
        "g",
      );
      for (const match of source.matchAll(importRegex)) {
        for (const rawName of match[1].split(",")) {
          const name = rawName
            .trim()
            .split(/\s+as\s+/)[0]
            ?.trim();
          const permission = exportsMap.get(name);
          if (permission) {
            assert.ok(
              granted.has(permission),
              `${file} imports ${name} from ${pkg} without ${permission} in capabilities/main.json`,
            );
          }
        }
      }
    }
  }
});

test("release bump updates manifests and both lockfiles", (t) => {
  const dir = tempDir(t);
  mkdirSync(join(dir, "packages/selftest-ui"), { recursive: true });
  mkdirSync(join(dir, "src-tauri/crates/spm-selftest-core"), {
    recursive: true,
  });
  mkdirSync(join(dir, "src-tauri/crates/tauri-plugin-spm-selftest"), {
    recursive: true,
  });
  const files = [
    "package.json",
    "packages/selftest-ui/package.json",
    "package-lock.json",
    "src-tauri/tauri.conf.json",
    "src-tauri/Cargo.toml",
    "src-tauri/crates/spm-selftest-core/Cargo.toml",
    "src-tauri/crates/tauri-plugin-spm-selftest/Cargo.toml",
    "src-tauri/Cargo.lock",
  ];
  for (const file of files) {
    copyFileSync(new URL(`../${file}`, import.meta.url), join(dir, file));
  }

  const { version } = JSON.parse(
    readFileSync(join(dir, "package.json"), "utf8"),
  );
  const [major, minor, patch] = version.split(/[.-]/);
  const prerelease = `${major}.${minor}.${Number(patch) + 1}-rc.2`;
  for (const invalid of [version, "01.2.3", "v1.0.0-rc.01", "$(git push)"]) {
    assert.equal(run(dir, "bump-release.mjs", "custom", invalid).status, 1);
  }
  assert.equal(
    JSON.parse(readFileSync(join(dir, "package.json"))).version,
    version,
  );

  const candidate = run(dir, "bump-release.mjs", "custom", `v${prerelease}`);
  assert.equal(candidate.status, 0, candidate.stderr);
  assert.equal(candidate.stdout.trim(), prerelease);
  const stable = run(dir, "bump-release.mjs", "patch");
  assert.equal(stable.status, 0, stable.stderr);
  assert.equal(stable.stdout.trim(), prerelease.split("-")[0]);
  for (const file of files) {
    assert.ok(
      readFileSync(join(dir, file), "utf8").includes(
        `"${stable.stdout.trim()}"`,
      ),
      file,
    );
  }
  const lock = JSON.parse(readFileSync(join(dir, "package-lock.json"), "utf8"));
  assert.equal(lock.packages[""].version, stable.stdout.trim());
  assert.equal(
    lock.packages["packages/selftest-ui"].version,
    stable.stdout.trim(),
  );
});

test("bump-release supports dev channel prerelease sequence and stable promotion", (t) => {
  const dir = tempDir(t);
  mkdirSync(join(dir, "packages/selftest-ui"), { recursive: true });
  mkdirSync(join(dir, "src-tauri/crates/spm-selftest-core"), {
    recursive: true,
  });
  mkdirSync(join(dir, "src-tauri/crates/tauri-plugin-spm-selftest"), {
    recursive: true,
  });
  const files = [
    "package.json",
    "packages/selftest-ui/package.json",
    "package-lock.json",
    "src-tauri/tauri.conf.json",
    "src-tauri/Cargo.toml",
    "src-tauri/crates/spm-selftest-core/Cargo.toml",
    "src-tauri/crates/tauri-plugin-spm-selftest/Cargo.toml",
    "src-tauri/Cargo.lock",
  ];
  for (const file of files) {
    copyFileSync(new URL(`../${file}`, import.meta.url), join(dir, file));
  }

  const base = JSON.parse(
    readFileSync(join(dir, "package.json"), "utf8"),
  ).version;
  const match = base.match(/^(\d+)\.(\d+)\.(\d+)(?:-dev\.(\d+))?$/);
  assert.ok(match, `Unexpected version format: ${base}`);
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  const devNum = match[4] ? Number(match[4]) : null;
  const targetPatch = devNum === null ? patch + 1 : patch;
  const startDev = devNum === null ? 1 : devNum + 1;
  const expectedDev1 = `${major}.${minor}.${targetPatch}-dev.${startDev}`;
  const expectedDev2 = `${major}.${minor}.${targetPatch}-dev.${startDev + 1}`;
  const expectedStable = `${major}.${minor}.${targetPatch}`;
  const expectedNextDev = `${major}.${minor}.${targetPatch + 1}-dev.1`;

  const dev1 = run(dir, "bump-release.mjs", "dev");
  assert.equal(dev1.status, 0, dev1.stderr);
  assert.equal(dev1.stdout.trim(), expectedDev1);

  const dev2 = run(dir, "bump-release.mjs", "dev");
  assert.equal(dev2.status, 0, dev2.stderr);
  assert.equal(dev2.stdout.trim(), expectedDev2);

  const promoted = run(dir, "bump-release.mjs", "patch");
  assert.equal(promoted.status, 0, promoted.stderr);
  assert.equal(promoted.stdout.trim(), expectedStable);

  const nextDev = run(dir, "bump-release.mjs", "dev");
  assert.equal(nextDev.status, 0, nextDev.stderr);
  assert.equal(nextDev.stdout.trim(), expectedNextDev);
});

test("manifest keeps updater keys and requires signed binaries for all architectures", (t) => {
  const dir = tempDir(t);
  const assetNames = [
    "SPM.Self-Test_0.1.5_amd64.AppImage",
    "SPM.Self-Test_0.1.5_x64-setup.exe",
    "SPM.Self-Test_0.1.5_arm64-setup.exe",
  ];
  const assets = assetNames.flatMap((name) => {
    const signature = `${name}.sig`;
    writeFileSync(join(dir, signature), `signature for ${name}\n`);
    return [name, signature];
  });
  for (const platform of ["windows-x86_64", "windows-aarch64"]) {
    for (const extension of ["exe", "exe.sig", "zip", "sha256"]) {
      const portableName = `SPM-SelfTest-0.1.5-${platform}.${extension}`;
      if (extension === "exe.sig") {
        writeFileSync(
          join(dir, portableName),
          `signature for ${platform} portable\n`,
        );
      }
      assets.push(portableName);
    }
  }
  const manifestPath = join(dir, "latest.json");
  const assetsPath = join(dir, "assets.json");
  const generate = (names) => {
    writeFileSync(
      assetsPath,
      JSON.stringify(
        names.map((name) => ({ name, state: "uploaded", size: 100 })),
      ),
    );
    return run(
      dir,
      "prepare-update-manifest.mjs",
      manifestPath,
      assetsPath,
      "owner/repo",
      "v0.1.5",
    );
  };

  const result = generate(assets);
  assert.equal(result.status, 0, result.stderr);
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  assert.equal(manifest.version, "0.1.5");
  assert.deepEqual(Object.keys(manifest.platforms), [
    "linux-x86_64",
    "linux-x86_64-appimage",
    "windows-x86_64-portable",
    "windows-x86_64",
    "windows-x86_64-nsis",
    "windows-aarch64-portable",
    "windows-aarch64",
    "windows-aarch64-nsis",
  ]);
  const winPortable = manifest.platforms["windows-x86_64-portable"];
  assert.equal(winPortable.signature, "signature for windows-x86_64 portable");
  assert.equal(
    winPortable.url,
    "https://github.com/owner/repo/releases/download/v0.1.5/SPM-SelfTest-0.1.5-windows-x86_64.exe",
  );
  const arm = manifest.platforms["windows-aarch64"];
  assert.deepEqual(arm, manifest.platforms["windows-aarch64-nsis"]);
  assert.equal(arm.signature, `signature for ${assetNames[2]}`);
  assert.equal(
    arm.url,
    `https://github.com/owner/repo/releases/download/v0.1.5/${assetNames[2]}`,
  );

  const unsigned = generate(
    assets.filter((name) => name !== `${assetNames[2]}.sig`),
  );
  assert.equal(unsigned.status, 1);
  assert.match(
    unsigned.stderr,
    /Missing signed release asset for windows-aarch64/,
  );
  const missingPortable = generate(
    assets.filter((name) => !name.endsWith("windows-aarch64.zip")),
  );
  assert.equal(missingPortable.status, 1);
  assert.match(missingPortable.stderr, /Missing portable asset/);
});

test("pre-commit guard blocks manual local version bumps but allows non-version edits", (t) => {
  const dir = tempDir(t);
  const env = {
    ...process.env,
    CI: "",
    GITHUB_ACTIONS: "",
    ALLOW_MANUAL_VERSION_BUMP: "",
  };
  const git = (...args) =>
    spawnSync("git", args, { cwd: dir, encoding: "utf8", env });

  assert.equal(git("init").status, 0);
  assert.equal(git("config", "user.name", "Test").status, 0);
  assert.equal(git("config", "user.email", "test@example.com").status, 0);

  const pkgPath = join(dir, "package.json");
  writeFileSync(
    pkgPath,
    JSON.stringify({ name: "spm-selftest", version: "0.1.22" }, null, 2),
  );
  assert.equal(git("add", "package.json").status, 0);
  assert.equal(git("commit", "-m", "init").status, 0);

  writeFileSync(
    pkgPath,
    JSON.stringify(
      { name: "spm-selftest", version: "0.1.22", scripts: { test: "vitest" } },
      null,
      2,
    ),
  );
  assert.equal(git("add", "package.json").status, 0);
  const nonVersionEdit = spawnSync(
    process.execPath,
    [fileURLToPath(new URL("./pre-commit-guard.mjs", import.meta.url))],
    { cwd: dir, encoding: "utf8", env },
  );
  assert.equal(nonVersionEdit.status, 0, nonVersionEdit.stderr);

  writeFileSync(
    pkgPath,
    JSON.stringify({ name: "spm-selftest", version: "0.1.23" }, null, 2),
  );
  assert.equal(git("add", "package.json").status, 0);
  const bumped = spawnSync(
    process.execPath,
    [fileURLToPath(new URL("./pre-commit-guard.mjs", import.meta.url))],
    { cwd: dir, encoding: "utf8", env },
  );
  assert.equal(bumped.status, 1);
  assert.match(bumped.stderr, /cut-release\.yml/);
});

test("pre-push guard blocks manual v* release tag pushes and allows branch pushes", () => {
  const env = {
    ...process.env,
    CI: "",
    GITHUB_ACTIONS: "",
    ALLOW_MANUAL_RELEASE_TAG: "",
  };
  const runPushGuard = (input) =>
    spawnSync(
      process.execPath,
      [fileURLToPath(new URL("./pre-push-guard.mjs", import.meta.url))],
      { input, encoding: "utf8", env },
    );

  const blocked = runPushGuard(
    "refs/tags/v0.1.23 1111111111111111111111111111111111111111 refs/tags/v0.1.23 0000000000000000000000000000000000000000\n",
  );
  assert.equal(blocked.status, 1);
  assert.match(blocked.stderr, /cut-release\.yml/);

  const allowed = runPushGuard(
    "refs/heads/main 1111111111111111111111111111111111111111 refs/heads/main 2222222222222222222222222222222222222222\n",
  );
  assert.equal(allowed.status, 0, allowed.stderr);
});

test("pre-commit guard blocks locale key mismatch between en.json and zh-CN.json", (t) => {
  const dir = tempDir(t);
  const env = {
    ...process.env,
    CI: "",
    GITHUB_ACTIONS: "",
  };
  const git = (...args) =>
    spawnSync("git", args, { cwd: dir, encoding: "utf8", env });

  assert.equal(git("init").status, 0);
  assert.equal(git("config", "user.name", "Test").status, 0);
  assert.equal(git("config", "user.email", "test@example.com").status, 0);

  mkdirSync(join(dir, "src", "locales"), { recursive: true });
  const enPath = join(dir, "src", "locales", "en.json");
  const zhPath = join(dir, "src", "locales", "zh-CN.json");
  writeFileSync(enPath, JSON.stringify({ "a.key": "A" }, null, 2));
  writeFileSync(zhPath, JSON.stringify({ "a.key": "甲" }, null, 2));
  assert.equal(
    git("add", "src/locales/en.json", "src/locales/zh-CN.json").status,
    0,
  );
  assert.equal(git("commit", "-m", "init").status, 0);

  writeFileSync(
    enPath,
    JSON.stringify({ "a.key": "A", "b.onlyInEn": "B" }, null, 2),
  );
  assert.equal(git("add", "src/locales/en.json").status, 0);
  const mismatch = spawnSync(
    process.execPath,
    [fileURLToPath(new URL("./pre-commit-guard.mjs", import.meta.url))],
    { cwd: dir, encoding: "utf8", env },
  );
  assert.equal(mismatch.status, 1);
  assert.match(mismatch.stderr, /b\.onlyInEn/);
});

test("release workflow embeds pinned CPython 3.13.17 on Windows", () => {
  const workflow = readFileSync(
    new URL("../.github/workflows/release.yml", import.meta.url),
    "utf8",
  );
  assert.match(workflow, /scripts\/fetch-embed-python\.mjs/);
  assert.match(workflow, /SPM_EMBEDDED_PYTHON_ZIP=/);
  assert.match(workflow, /\.agents\/skills\/spm-selftest-cli/);

  const script = readFileSync(
    new URL("./fetch-embed-python.mjs", import.meta.url),
    "utf8",
  );
  const hashes = Array.from(
    script.matchAll(/sha256:\s*"([0-9a-f]{64})"/g),
    ([, hash]) => hash,
  );
  assert.equal(hashes.length, 2);

  const badArch = spawnSync(
    process.execPath,
    [
      fileURLToPath(new URL("./fetch-embed-python.mjs", import.meta.url)),
      "invalid",
      "out.zip",
    ],
    { encoding: "utf8" },
  );
  assert.equal(badArch.status, 1);
  assert.match(badArch.stderr, /Usage:/);

  const cutRelease = readFileSync(
    new URL("../.github/workflows/cut-release.yml", import.meta.url),
    "utf8",
  );
  assert.match(cutRelease, /skip_ci_check/);
  assert.match(cutRelease, /--workflow ci\.yml/);
});

test("release installer bundles spm-selftest-cli and opt-in agent skill hook", () => {
  const releaseConf = JSON.parse(
    readFileSync(
      new URL("../src-tauri/tauri.release.conf.json", import.meta.url),
      "utf8",
    ),
  );
  assert.equal(
    releaseConf.bundle.resources["../.agents/skills/spm-selftest-cli/SKILL.md"],
    "skills/spm-selftest-cli/SKILL.md",
  );
  assert.equal(releaseConf.bundle.resources["staged-cli/*"], "bin/");
  assert.equal(
    releaseConf.bundle.windows.nsis.installerHooks,
    "./windows/hooks.nsh",
  );
  assert.equal(
    releaseConf.bundle.windows.nsis.template,
    "./windows/installer.nsi",
  );
  assert.deepEqual(releaseConf.bundle.windows.nsis.languages, [
    "SimpChinese",
    "English",
  ]);
  assert.equal(releaseConf.bundle.windows.nsis.displayLanguageSelector, true);

  const nsisTemplate = readFileSync(
    new URL("../src-tauri/windows/installer.nsi", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(nsisTemplate, /DeleteAppDataCheckbox/);
  assert.doesNotMatch(nsisTemplate, /deleteAppData/);
  assert.doesNotMatch(nsisTemplate, /\/DELETEAPPDATA/);
  assert.doesNotMatch(nsisTemplate, /RmDir \/r "\$APPDATA\\\$\{BUNDLEID\}"/);
  assert.doesNotMatch(
    nsisTemplate,
    /RmDir \/r "\$LOCALAPPDATA\\\$\{BUNDLEID\}"/,
  );
  assert.match(nsisTemplate, /\$\{If\} \$PassiveMode = 1/);
  assert.match(nsisTemplate, /\/NORUN/);
  assert.match(nsisTemplate, /nsis_tauri_utils::RunAsUser/);

  const desktopUpdate = readFileSync(
    new URL("../src-tauri/src/desktop_update.rs", import.meta.url),
    "utf8",
  );
  assert.match(desktopUpdate, /command\.args\(\["\/P", "\/UPDATE", "\/R"\]\)/);

  const hooksBytes = readFileSync(
    new URL("../src-tauri/windows/hooks.nsh", import.meta.url),
  );
  assert.equal(hooksBytes[0], 0xef);
  assert.equal(hooksBytes[1], 0xbb);
  assert.equal(hooksBytes[2], 0xbf);
  const hooks = hooksBytes.toString("utf8");
  assert.match(hooks, /StrCmp \$LANGUAGE 2052/);
  assert.match(hooks, /!macro NSIS_HOOK_POSTINSTALL/);
  assert.match(hooks, /!macro NSIS_HOOK_POSTUNINSTALL/);
  assert.match(hooks, /IfSilent/);
  assert.match(hooks, /MB_YESNO/);
  assert.match(hooks, /spm-selftest-cli/);
  assert.match(hooks, /GetEnvironmentVariable\('Path','User'\)/);

  const workflow = readFileSync(
    new URL("../.github/workflows/release.yml", import.meta.url),
    "utf8",
  );
  const stageIdx = workflow.indexOf("src-tauri/staged-cli");
  const tauriActionIdx = workflow.indexOf("tauri-apps/tauri-action");
  assert.ok(stageIdx > 0);
  assert.ok(tauriActionIdx > stageIdx);
});

test("dual-channel workflows keep dev, promote-stable, and dev-latest pointer wired", () => {
  const readWorkflow = (name) =>
    readFileSync(
      new URL(`../.github/workflows/${name}`, import.meta.url),
      "utf8",
    );

  const ci = readWorkflow("ci.yml");
  assert.match(ci, /branches:\s*\[main,\s*dev\]/);
  assert.match(ci, /scripts\/smoke-test-runner\\\.mjs\$/);
  assert.match(ci, /rust-toolchain\\\.toml\$/);
  assert.match(ci, /package\\\.json\$/);
  assert.match(ci, /package-lock\\\.json\$/);

  const cut = readWorkflow("cut-release.yml");
  assert.match(cut, /-\s*dev/);
  assert.match(cut, /refs\/heads\/dev/);
  assert.match(cut, /ENABLE_NIGHTLY_DEV_RELEASE/);

  const promote = readWorkflow("promote-stable.yml");
  assert.match(promote, /source_ref:/);
  assert.match(promote, /chore\(release\):/);
  assert.match(promote, /release\.yml --ref main/);
  const backSync = promote.slice(promote.indexOf("Sync main back to dev"));
  assert.match(backSync, /MAIN_VER=/);
  assert.match(backSync, /DEV_VER=/);
  assert.match(backSync, /USE_SIDE="--ours"/);
  assert.match(backSync, /USE_SIDE="--theirs"/);

  const release = readWorkflow("release.yml");
  assert.match(release, /previous_tag_name/);
  assert.match(release, /gh release upload dev-latest/);
  assert.match(release, /generate-release-notes\.mjs/);
  assert.match(release, /--promoted-from/);
  assert.match(release, /smoke-test-runner\.mjs/);
  assert.match(release, /jq -sr --arg tag "\$RELEASE_TAG" '\[add\[\]/);
  assert.match(
    release,
    /Start-Process -FilePath \$setup -ArgumentList "\/S" -Wait -PassThru/,
  );
  assert.match(release, /\$installProc\.ExitCode -ne 0/);
  assert.match(ci, /ci-frontend-dist/);
  assert.match(ci, /smoke-test-runner\.mjs/);

  const rollback = readWorkflow("rollback-stable.yml");
  assert.match(rollback, /bad_tag:/);
  assert.match(rollback, /restore_tag:/);
});

test("release notes generator filters release noise and prepare-update-manifest embeds metadata", async (t) => {
  const { buildReleaseNotes } = await import("./generate-release-notes.mjs");
  const built = buildReleaseNotes({
    targetTag: "v0.1.54",
    previousTag: "v0.1.53",
    githubNotes:
      "## Features\n- Added channels (#42)\n\n## New Contributors\n* @bot\n\n**Full Changelog**: https://example.com/compare",
    commits: [
      { subject: "chore(release): v0.1.54-dev.1", hash: "1111111" },
      { subject: "chore(sync): merge main into dev", hash: "2222222" },
      { subject: "feat: dual channel (#42)", hash: "3333333" },
      { subject: "fix: guard pac verify", hash: "4444444" },
      { subject: "perf: stream xlsx", hash: "5555555" },
    ],
  });
  assert.doesNotMatch(built, /chore\(release\)/);
  assert.doesNotMatch(built, /chore\(sync\)/);
  assert.doesNotMatch(built, /New Contributors/);
  assert.doesNotMatch(built, /Full Changelog/);
  assert.equal((built.match(/#42/g) ?? []).length, 1);
  assert.match(built, /### Fixes\n- guard pac verify \(4444444\)/);
  assert.match(built, /### Performance\n- stream xlsx \(5555555\)/);

  const dir = tempDir(t);
  const assetNames = [
    "SPM.Self-Test_0.1.5_amd64.AppImage",
    "SPM.Self-Test_0.1.5_x64-setup.exe",
    "SPM.Self-Test_0.1.5_arm64-setup.exe",
  ];
  const assets = assetNames.flatMap((name) => {
    const signature = `${name}.sig`;
    writeFileSync(join(dir, signature), `signature for ${name}\n`);
    return [name, signature];
  });
  for (const platform of ["windows-x86_64", "windows-aarch64"]) {
    for (const extension of ["exe", "exe.sig", "zip", "sha256"]) {
      const portableName = `SPM-SelfTest-0.1.5-${platform}.${extension}`;
      if (extension === "exe.sig") {
        writeFileSync(join(dir, portableName), `signature for ${platform}\n`);
      }
      assets.push(portableName);
    }
  }
  const manifestPath = join(dir, "latest.json");
  const assetsPath = join(dir, "assets.json");
  const notesPath = join(dir, "notes.md");
  writeFileSync(
    assetsPath,
    JSON.stringify(
      assets.map((name) => ({ name, state: "uploaded", size: 100 })),
    ),
  );
  writeFileSync(
    notesPath,
    `### Features\n- ${"x".repeat(12500)}\n\n**Full Changelog**: https://example.com`,
  );

  const res = run(
    dir,
    "prepare-update-manifest.mjs",
    manifestPath,
    assetsPath,
    "owner/repo",
    "v0.1.5",
    "--notes-file",
    notesPath,
    "--git-sha",
    "def5678",
    "--git-rev",
    "312",
    "--promoted-from",
    "0.1.5-dev.5",
    "--promoted-from-sha",
    "abc1234",
  );
  assert.equal(res.status, 0, res.stderr);
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  assert.equal(
    manifest.release_url,
    "https://github.com/owner/repo/releases/tag/v0.1.5",
  );
  assert.equal(manifest.git_sha, "def5678");
  assert.equal(manifest.git_rev, "312");
  assert.equal(manifest.promoted_from, "0.1.5-dev.5");
  assert.equal(manifest.promoted_from_sha, "abc1234");
  assert.ok(manifest.notes.length <= 12000);
  assert.doesNotMatch(manifest.notes, /Full Changelog/);
});

test("all details summaries hide native disclosure marker and render a Chevron vector icon", () => {
  const srcRoot = fileURLToPath(new URL("../src", import.meta.url));
  const styledSummaryClasses = [
    "selftest-diff-disclosure",
    "selftest-gms-cdd-summary",
    "selftest-cdd-group-summary",
    "selftest-newly-tracked-summary",
  ];
  const violations = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.name.endsWith(".tsx")) {
        const text = readFileSync(full, "utf8");
        const matches = text.matchAll(
          /<summary\b([^>]*)>([\s\S]*?)<\/summary>/g,
        );
        for (const match of matches) {
          const attrs = match[1];
          const body = match[2];
          const isSettingsGroup = full.endsWith("settings-group.tsx");
          const isUpdateWhatsNew = full.endsWith("update-settings.tsx");
          const hasHiddenMarker =
            isSettingsGroup ||
            isUpdateWhatsNew ||
            attrs.includes("list-none") ||
            styledSummaryClasses.some((cls) => attrs.includes(cls));
          const hasChevron = /<Chevron(Down|Right|Up)\b/.test(body);
          if (!hasHiddenMarker || !hasChevron) {
            violations.push(
              `${full}: markerHidden=${hasHiddenMarker}, hasChevron=${hasChevron}`,
            );
          }
        }
      }
    }
  };
  walk(srcRoot);
  assert.deepEqual(violations, []);
});

function findJsxOpeningTags(source, tagName) {
  const tags = [];
  const startRegex = new RegExp(`<${tagName}\\b`, "g");
  for (const match of source.matchAll(startRegex)) {
    let i = match.index + match[0].length;
    let braceDepth = 0;
    let quote = null;
    while (i < source.length) {
      const ch = source[i];
      if (quote) {
        if (ch === "\\") {
          i += 2;
          continue;
        }
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'" || ch === "`") {
        quote = ch;
      } else if (ch === "{") {
        braceDepth += 1;
      } else if (ch === "}") {
        if (braceDepth > 0) braceDepth -= 1;
      } else if (ch === ">" && braceDepth === 0) {
        tags.push(source.slice(match.index, i + 1));
        break;
      }
      i += 1;
    }
  }
  return tags;
}

test("UI controls outside ui/ use standardized Button, NativeSelect, Checkbox, and RadioGroup primitives", () => {
  const srcRoot = fileURLToPath(new URL("../src", import.meta.url));
  const violations = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.name.endsWith(".tsx")) {
        if (full.includes(`${join("components", "ui")}`)) continue;
        const text = readFileSync(full, "utf8");
        for (const [pattern, label] of [
          [/<select\b/g, "raw <select> (use NativeSelect)"],
          [/<button\b/g, "raw <button> (use Button)"],
        ]) {
          const count = Array.from(text.matchAll(pattern)).length;
          for (let i = 0; i < count; i += 1) {
            violations.push(`${full}: ${label}`);
          }
        }
        for (const tag of findJsxOpeningTags(text, "input")) {
          if (
            /\btype\s*=\s*(?:["']checkbox["']|\{\s*["']checkbox["']\s*\})/.test(
              tag,
            )
          ) {
            violations.push(
              `${full}: raw <input type="checkbox"> (use Checkbox)`,
            );
          }
          if (
            /\btype\s*=\s*(?:["']radio["']|\{\s*["']radio["']\s*\})/.test(tag)
          ) {
            violations.push(
              `${full}: raw <input type="radio"> (use RadioGroupItem)`,
            );
          }
        }
      }
    }
  };
  walk(srcRoot);
  const selftestCss = readFileSync(
    fileURLToPath(new URL("../src/styles/selftest.css", import.meta.url)),
    "utf8",
  );
  if (/content-visibility\s*:\s*auto/.test(selftestCss)) {
    violations.push(
      "src/styles/selftest.css: avoid content-visibility: auto (triggers Windows WebView2 scanline tears)",
    );
  }
  assert.deepEqual(violations, []);
});

test("whats-new generator parses hidden HTML comments, structured Markdown fallback, and sanitizes image URLs", async (t) => {
  const { generateWhatsNew, parseWhatsNewMarkdown, sanitizeImageUrl } =
    await import("./generate-whats-new.mjs");
  assert.equal(
    sanitizeImageUrl("https://example.com/a.gif"),
    "https://example.com/a.gif",
  );
  assert.equal(sanitizeImageUrl("/assets/demo.png"), "/assets/demo.png");
  assert.equal(sanitizeImageUrl("//evil.example/a.png"), null);
  assert.equal(sanitizeImageUrl("javascript:alert(1)"), null);
  assert.equal(sanitizeImageUrl("data:image/svg+xml,<svg/>"), null);
  assert.equal(sanitizeImageUrl("http://insecure.example/a.png"), null);

  const manifest = parseWhatsNewMarkdown(
    `
## v0.2.0 (2026-12-20)
<!-- whats-new:start -->
<!-- slide:
id: media-slide
badge: Feature
badge_zh: 新特性
title: Slide title
title_zh: 幻灯片标题
description: Short description.
description_zh: 简短描述。
visual: mada
-->
![Demo GIF](https://example.com/demo.gif)
- First point
- Second point
<!-- zh -->
- 第一点
- 第二点
<!-- /slide -->
<!-- whats-new:end -->
`,
    { tag: "v0.2.0" },
  );
  assert.equal(manifest.id, "v0.2.0");
  assert.equal(manifest.publishedAt, "2026-12-20");
  assert.equal(manifest.slides.length, 1);
  assert.deepEqual(manifest.slides[0], {
    id: "media-slide",
    badge: "Feature",
    badgeZh: "新特性",
    title: "Slide title",
    titleZh: "幻灯片标题",
    description: "Short description.",
    descriptionZh: "简短描述。",
    image: "https://example.com/demo.gif",
    alt: "Demo GIF",
    altZh: "Demo GIF",
    visual: "mada",
    points: ["First point", "Second point"],
    pointsZh: ["第一点", "第二点"],
  });

  const dir = mkdtempSync(join(tmpdir(), "spm-whats-new-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const releaseFile = join(dir, "release.md");
  const changelogPath = join(dir, "CHANGELOG.md");
  const outPath = join(dir, "whats-new.json");
  writeFileSync(releaseFile, "### Fixes\n- Minor bug fix\n", "utf8");
  writeFileSync(
    changelogPath,
    `## v0.3.0 (2026-12-25)
### What's New
#### Structured Card
![Preview](https://example.com/preview.png)
Short structured summary.
- Highlight one
### Fixes
- Should not become a slide
`,
    "utf8",
  );
  const generated = generateWhatsNew({
    releaseFile,
    changelogPath,
    tag: "v0.3.0",
    outPath,
  });
  assert.equal(generated.id, "v0.3.0");
  assert.equal(generated.slides.length, 1);
  assert.equal(generated.slides[0].title, "Structured Card");
  assert.equal(generated.slides[0].image, "https://example.com/preview.png");
  assert.deepEqual(generated.slides[0].points, ["Highlight one"]);
  assert.equal(JSON.parse(readFileSync(outPath, "utf8")).id, "v0.3.0");

  const releaseWorkflow = readFileSync(
    fileURLToPath(new URL("../.github/workflows/release.yml", import.meta.url)),
    "utf8",
  );
  assert.match(releaseWorkflow, /generate-whats-new\.mjs/);
  const frontendJob = releaseWorkflow.slice(
    releaseWorkflow.indexOf("  frontend:"),
    releaseWorkflow.indexOf("  draft:"),
  );
  assert.match(frontendJob, /needs:\s*\[draft\]/);
  assert.match(frontendJob, /repos\/\$GH_REPO\/releases\/\$RELEASE_ID/);
  assert.doesNotMatch(frontendJob, /run:\s*npm run build\b/);
  assert.match(frontendJob, /npx --no-install vite build/);
});

test("smoke-test-runner matches app.log error format across all scopes and validates timeout", (t) => {
  const runnerSrc = readFileSync(
    fileURLToPath(new URL("./smoke-test-runner.mjs", import.meta.url)),
    "utf8",
  );
  for (const scope of [
    "panic",
    "unhandledrejection",
    "smoke",
    "react",
    "window-error",
    "preload-error",
  ]) {
    assert.ok(
      runnerSrc.includes(`"[ERROR] [${scope}]"`),
      `smoke-test-runner.mjs missing [ERROR] [${scope}]`,
    );
  }
  const dir = tempDir(t);
  for (const bad of ["abc", "0", "-5"]) {
    const res = run(
      dir,
      "smoke-test-runner.mjs",
      "--bin",
      "fake",
      "--timeout-ms",
      bad,
    );
    assert.equal(res.status, 1);
    assert.match(res.stderr, /Invalid --timeout-ms/);
  }
});

test("diag-diff validates required fields, detects regressions, and flags added anomalies", (t) => {
  const dir = tempDir(t);
  const writeSnap = (name, data) => {
    const file = join(dir, name);
    writeFileSync(file, JSON.stringify(data));
    return file;
  };
  const base = writeSnap("base.json", {
    schemaVersion: 1,
    health: "ok",
    hasCrashMarker: false,
    logErrorCount: 0,
    anomalies: ["existing"],
  });
  const okCurr = writeSnap("ok.json", {
    schemaVersion: 1,
    health: "ok",
    hasCrashMarker: false,
    logErrorCount: 0,
    anomalies: ["existing"],
  });
  const regCurr = writeSnap("reg.json", {
    schemaVersion: 1,
    health: "degraded",
    hasCrashMarker: false,
    logErrorCount: 2,
    anomalies: ["existing"],
  });
  const anomalyCurr = writeSnap("anomaly.json", {
    schemaVersion: 1,
    health: "ok",
    hasCrashMarker: false,
    logErrorCount: 0,
    anomalies: ["existing", "new-leak"],
  });
  const emptyCurr = writeSnap("empty.json", {});

  const okRes = run(dir, "diag-diff.mjs", base, okCurr, "--fail-on-regression");
  assert.equal(okRes.status, 0, okRes.stderr);

  const regRes = run(
    dir,
    "diag-diff.mjs",
    base,
    regCurr,
    "--fail-on-regression",
  );
  assert.equal(regRes.status, 1);
  assert.match(regRes.stderr, /REGRESSION/);

  const anomalyRes = run(
    dir,
    "diag-diff.mjs",
    base,
    anomalyCurr,
    "--fail-on-regression",
  );
  assert.equal(anomalyRes.status, 1);
  assert.match(anomalyRes.stderr, /REGRESSION anomalies:/);

  const emptyRes = run(dir, "diag-diff.mjs", base, emptyCurr);
  assert.equal(emptyRes.status, 2);
  assert.match(emptyRes.stderr, /Missing or invalid required field/);
});
