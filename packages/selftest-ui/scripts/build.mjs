import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const pkgDir = fileURLToPath(new URL("../", import.meta.url));
const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const distDir = join(pkgDir, "dist");
const typesRoot = join(distDir, "types");
const typesSrcRoot = join(typesRoot, "src");

function runBin(binName, args) {
  const binPath = join(
    repoRoot,
    "node_modules",
    ".bin",
    process.platform === "win32" ? `${binName}.cmd` : binName,
  );
  execFileSync(binPath, args, {
    cwd: pkgDir,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
}

runBin("vite", ["build", "--config", "vite.config.ts"]);
runBin("tsc", ["-p", "tsconfig.build.json"]);

function rewriteAliases(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      rewriteAliases(full);
      continue;
    }
    if (!entry.name.endsWith(".d.ts")) continue;
    const content = readFileSync(full, "utf8");
    if (!content.includes("@/")) continue;
    const rewritten = content.replace(
      /(from\s+|import\s*\(\s*)(["'])@\/([^"']+)\2/g,
      (_match, prefix, quote, target) => {
        let rel = relative(dirname(full), join(typesSrcRoot, target))
          .split("\\")
          .join("/");
        if (!rel.startsWith(".")) rel = `./${rel}`;
        return `${prefix}${quote}${rel}${quote}`;
      },
    );
    writeFileSync(full, rewritten);
  }
}

rewriteAliases(typesRoot);

const selftestCss = readFileSync(
  join(repoRoot, "src", "styles", "selftest.css"),
  "utf8",
);
const reviewCss = readFileSync(
  join(repoRoot, "src", "styles", "review.css"),
  "utf8",
);
writeFileSync(
  join(distDir, "styles.css"),
  `${selftestCss.trimEnd()}\n\n${reviewCss.trimEnd()}\n`,
);
