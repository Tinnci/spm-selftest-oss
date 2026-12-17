import { afterEach, expect, it } from "vitest";
import {
  cacheVersionGroups,
  firmwareOrigin,
  rememberOrigins,
  filename,
} from "./firmware-path";

afterEach(() => localStorage.removeItem("spm-firmware-origins-v1"));
it("recovers the remote source through archive and extraction even after eviction", () => {
  rememberOrigins([
    ["C:/cache/p/build.zip", "//server/release/build.zip"],
    ["D:/cache/extracted", "c:/CACHE/p/build.zip"],
  ]);
  expect(firmwareOrigin("D:/cache/extracted")).toBe(
    "//server/release/build.zip",
  );
  expect(firmwareOrigin("/tmp/build.zip")).toBe("/tmp/build.zip");
  expect(filename("D:\\版本\\build.zip")).toBe("build.zip");
});

it("keeps each extracted folder with its own ZIP across the five-version cutoff", () => {
  const downloads = Array.from({ length: 6 }, (_, i) => ({
    kind: "download",
    payloadPath: "D:/cache/" + i + "/rom.zip",
    sourcePath: "/source/" + i + "/rom.zip",
  }));
  const extracted = {
    kind: "extracted",
    sourcePath: "d:\\CACHE\\0\\rom.zip",
    payloadPath: "D:/cache/x",
  };
  const groups = cacheVersionGroups([...downloads, extracted]);
  expect(groups).toHaveLength(6);
  expect(groups[0]).toEqual([extracted, downloads[0]]);
  expect(groups[1]).toEqual([downloads[1]]);
  expect(cacheVersionGroups([extracted])).toEqual([[extracted]]);
});
