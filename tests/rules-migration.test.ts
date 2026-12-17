import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { CURRENT_CHECK_RULES_VERSION } from "../src/api/self_test";
import { readPreferences } from "../src/preferences";

it("uses the same active rules version in the list and core", () => {
  const rust = readFileSync(
    "src-tauri/crates/spm-selftest-core/src/checks.rs",
    "utf8",
  );
  expect(rust).toContain(
    `pub const CHECK_RULES_VERSION: u32 = ${CURRENT_CHECK_RULES_VERSION};`,
  );
});

it("migrates the disabled Excel duration field in place to both dates", () => {
  const key = "spm.selftest.preferences.v1";
  window.localStorage.setItem(
    key,
    JSON.stringify({
      xlsx: {
        fields: [
          { key: "@note", enabled: true },
          { key: "@patch_valid_days", enabled: false },
          { key: "@tags", enabled: true },
        ],
      },
    }),
  );
  try {
    expect(readPreferences().xlsx.fields.slice(0, 4)).toEqual([
      { key: "@note", enabled: true },
      { key: "@patch_expiry", enabled: false },
      { key: "@patch_lock_date", enabled: false },
      { key: "@tags", enabled: true },
    ]);
  } finally {
    window.localStorage.removeItem(key);
  }
});
