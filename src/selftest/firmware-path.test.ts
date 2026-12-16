import { afterEach, expect, it } from "vitest";
import { firmwareOrigin, rememberOrigins, filename } from "./firmware-path";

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
