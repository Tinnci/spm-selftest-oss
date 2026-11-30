import { createHash } from "node:crypto";
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
} from "node:fs";
import { dirname, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const TARGETS = {
  x64: {
    url: "https://www.python.org/ftp/python/3.13.17/python-3.13.17-embed-amd64.zip",
    sha256: "9e35319bffedab8b36ad44d8f377cb4f1733bcec257a0b6d04d94f01486ddb38",
  },
  arm64: {
    url: "https://www.python.org/ftp/python/3.13.17/python-3.13.17-embed-arm64.zip",
    sha256: "7b58787a047b400edbfcb539aa3cdb4e2ed77bf0f22cae42b7c01cedd7dd6614",
  },
};

const [arch, destArg] = process.argv.slice(2);
const spec = TARGETS[arch];
if (!spec || !destArg) {
  console.error(
    "Usage: node scripts/fetch-embed-python.mjs <x64|arm64> <dest>",
  );
  process.exit(1);
}

const dest = resolve(destArg);

function sha256File(filePath) {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

if (existsSync(dest) && sha256File(dest) === spec.sha256) {
  console.log(dest);
  process.exit(0);
}

mkdirSync(dirname(dest), { recursive: true });
const temp = `${dest}.tmp-${process.pid}`;
try {
  const response = await fetch(spec.url);
  if (!response.ok || !response.body) {
    throw new Error(`HTTP ${response.status} fetching ${spec.url}`);
  }
  await pipeline(Readable.fromWeb(response.body), createWriteStream(temp));
  const actual = sha256File(temp);
  if (actual !== spec.sha256) {
    throw new Error(
      `SHA-256 mismatch for ${spec.url}: expected ${spec.sha256}, got ${actual}`,
    );
  }
  renameSync(temp, dest);
  console.log(dest);
} catch (error) {
  rmSync(temp, { force: true });
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
