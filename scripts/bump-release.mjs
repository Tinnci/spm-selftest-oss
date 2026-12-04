import { existsSync, readFileSync, writeFileSync } from "node:fs";

const [bump, custom = ""] = process.argv.slice(2);
const core = "(0|[1-9]\\d*)";
const semver = new RegExp(
  `^${core}\\.${core}\\.${core}(?:-([0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*))?$`,
);
const numeric = /^\d+$/;

function parse(version) {
  const match = version.match(semver);
  const prerelease = match?.[4]?.split(".") ?? [];
  if (!match || prerelease.some((part) => /^0\d+$/.test(part))) {
    throw new Error(`Invalid release version: ${version}`);
  }
  return [...match.slice(1, 4), ...prerelease];
}

function isNewer(next, current) {
  for (let i = 0; i < Math.min(next.length, current.length); i++) {
    const a = next[i];
    const b = current[i];
    if (a === b) continue;
    if (numeric.test(a) && numeric.test(b)) return BigInt(a) > BigInt(b);
    if (numeric.test(a) !== numeric.test(b)) return !numeric.test(a);
    return a > b;
  }
  if (next.length === 3) return current.length > 3;
  if (current.length === 3) return false;
  return next.length > current.length;
}

const read = (path) => readFileSync(path, "utf8");
const json = (path) => JSON.parse(read(path));
const pkg = json("package.json");
const current = parse(pkg.version);
const [major, minor, patch] = current.slice(0, 3).map(BigInt);
const devNext =
  current.length === 5 && current[3] === "dev" && numeric.test(current[4])
    ? `${major}.${minor}.${patch}-dev.${BigInt(current[4]) + 1n}`
    : `${major}.${minor}.${patch + 1n}-dev.1`;
const bumps = {
  dev: devNext,
  major: `${major + 1n}.0.0`,
  minor: `${major}.${minor + 1n}.0`,
  patch:
    current.length > 3
      ? `${major}.${minor}.${patch}`
      : `${major}.${minor}.${patch + 1n}`,
};
if (bump !== "custom" && !Object.hasOwn(bumps, bump)) {
  throw new Error(`Invalid bump: ${bump}`);
}
const next = bump === "custom" ? custom.trim().replace(/^v/, "") : bumps[bump];
if (!isNewer(parse(next), current)) {
  throw new Error(`Release version must be newer than ${pkg.version}`);
}

const lock = json("package-lock.json");
const tauri = json("src-tauri/tauri.conf.json");
lock.version = next;
lock.packages[""].version = next;
if (lock.packages["packages/selftest-ui"]) {
  lock.packages["packages/selftest-ui"].version = next;
}
tauri.version = next;
pkg.version = next;

const jsonWrites = [
  ["package.json", pkg],
  ["package-lock.json", lock],
  ["src-tauri/tauri.conf.json", tauri],
];

if (existsSync("packages/selftest-ui/package.json")) {
  const uiPkg = json("packages/selftest-ui/package.json");
  uiPkg.version = next;
  jsonWrites.push(["packages/selftest-ui/package.json", uiPkg]);
}

const cargoPkgPattern =
  /^\[package\]\s*\n(?:[^\n[]*\n)*?version\s*=\s*"[^"]+"/m;

const cargoFiles = [
  "src-tauri/Cargo.toml",
  "src-tauri/crates/spm-selftest-core/Cargo.toml",
  "src-tauri/crates/tauri-plugin-spm-selftest/Cargo.toml",
].filter((path) => existsSync(path));

const textWrites = cargoFiles.map((path) => {
  const source = read(path);
  if (!cargoPkgPattern.test(source)) {
    throw new Error(`Missing package version in ${path}`);
  }
  return [
    path,
    source.replace(cargoPkgPattern, (section) =>
      section.replace(/(version\s*=\s*)"[^"]+"$/, `$1"${next}"`),
    ),
  ];
});

let cargoLockSource = read("src-tauri/Cargo.lock");
for (const crateName of [
  "spm-selftest",
  "spm-selftest-core",
  "tauri-plugin-spm-selftest",
]) {
  const pattern = new RegExp(
    `^\\[\\[package\\]\\]\\nname = "${crateName}"\\nversion = "[^"]+"`,
    "m",
  );
  if (pattern.test(cargoLockSource)) {
    cargoLockSource = cargoLockSource.replace(pattern, (section) =>
      section.replace(/(version\s*=\s*)"[^"]+"$/, `$1"${next}"`),
    );
  } else if (crateName === "spm-selftest") {
    throw new Error("Missing package version in src-tauri/Cargo.lock");
  }
}
textWrites.push(["src-tauri/Cargo.lock", cargoLockSource]);

for (const [path, content] of jsonWrites) {
  writeFileSync(path, `${JSON.stringify(content, null, 2)}\n`);
}
for (const [path, content] of textWrites) writeFileSync(path, content);
console.log(next);
