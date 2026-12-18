import {
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  act,
} from "@testing-library/react";
import { it, expect, afterEach, beforeEach, vi } from "vitest";
import type { SelfTestSummary } from "../src/api/self_test";
import { ProjectAssociation } from "../src/components/self-test/project-association";
import {
  mappingKey,
  readMapping,
  sameModel,
  suggestProject,
} from "../src/selftest/model-identity";
import { pickSmartBaseline } from "../src/selftest/report";
import { useRecordBrowser } from "../src/hooks/useRecordBrowser";
import { setLanguage } from "../src/i18n";

const identity = {
  model: "Demo Phone",
  device: "demo_a",
  soc_model: "chip-a",
  model_code: "PROJECT-A",
};
const a: SelfTestSummary = {
  ...identity,
  id: "a",
  serial: "demo",
  tags: [],
  collected_at: "2026-01-01",
  name: "Demo",
  note: "",
  test_type: "SMR",
  ota_version: "",
  verdict: "pending",
  check_status: "pass",
  check_errors: 0,
  check_warnings: 0,
  baseline_id: "",
  patch_reference: "",
  patch_valid_days: 90,
  build: "Demo-Build",
  android: "16",
  gms: "",
  patch: "",
  package_count: 0,
  feature_count: 0,
};
const b = { ...a, id: "b", model_code: "PROJECT-B" };
const storage = mappingKey("spm.selftest", identity);
beforeEach(async () => {
  await setLanguage("zh-CN");
});
afterEach(() => {
  cleanup();
  localStorage.removeItem(storage);
});
it("compares hardware consistently even with a shared project code", () => {
  const current = {
    ...a,
    model: "demo_phone",
    id: "new",
    collected_at: "2026-02-01",
  };
  expect(sameModel(current, a)).toBe(true);
  expect(pickSmartBaseline(current, [a])).toBe("a");
  expect(pickSmartBaseline(a, [current])).toBe("");
  for (const mismatch of [
    { device: "demo_b" },
    { model: "Demo Plus" },
    { soc_model: "chip-b" },
    { model_code: "PROJECT-B" },
    { model: "(not set)" },
  ]) {
    const other = { ...a, ...mismatch };
    expect(sameModel(current, other)).toBe(false);
    expect(pickSmartBaseline(current, [other])).toBe("");
  }
  expect(pickSmartBaseline(current, [{ ...a, is_preflight: true }])).toBe("");
  expect(sameModel(current, { ...a, model_code: "" })).toBe(true);
});
it("suggests only unambiguous known codes and never matches a serial or a substring", () => {
  expect(suggestProject(identity, [a], "", null)?.source).toBe("history");
  expect(suggestProject(identity, [a, b], "", null)).toBeNull();
  expect(
    suggestProject(
      { ...identity, soc_model: "" },
      [a, { ...a, soc_model: "other" }],
      "",
      null,
    ),
  ).toBeNull();
  expect(suggestProject({}, [a], "D:/PROJECT-A/release", null)?.code).toBe(
    "PROJECT-A",
  );
  expect(suggestProject({}, [a], "D:/PROJECT-A2/release", null)).toBeNull();
  expect(suggestProject({}, [a], "D:/demo/release", null)).toBeNull();
  expect(suggestProject({}, [a, b], "D:/PROJECT-A/PROJECT-B", null)).toBeNull();
  expect(mappingKey("host", identity)).not.toBe(
    mappingKey("host", { ...identity, soc_model: "different" }),
  );
  expect(mappingKey("host", { model: "Demo" })).toBe("");
});
it("remembers, suggests, replaces and removes an explicit device mapping locally", () => {
  const select = vi.fn();
  function view(code: string) {
    return (
      <ProjectAssociation
        identity={{ ...identity, model_code: code }}
        records={[]}
        value={code}
        onSelect={select}
        manage
      />
    );
  }
  const first = render(view("PROJECT-A"));
  fireEvent.click(screen.getByRole("button", { name: "在本机记住 PROJECT-A" }));
  expect(readMapping(storage)).toBe("PROJECT-A");
  first.unmount();
  const next = render(view(""));
  expect(select).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "采用 PROJECT-A" }));
  expect(select).toHaveBeenCalledWith("PROJECT-A");
  next.rerender(view("PROJECT-B"));
  fireEvent.click(
    screen.getByRole("button", { name: "本机改为关联 PROJECT-B" }),
  );
  expect(readMapping(storage)).toBe("PROJECT-B");
  fireEvent.click(screen.getByRole("button", { name: "解除本机关联" }));
  expect(readMapping(storage)).toBeNull();
});
it("searches by device and filters by project or hardware name", () => {
  const { result } = renderHook(() => useRecordBrowser([a, b]));
  expect(result.current.availableModels).toEqual(
    expect.arrayContaining(["Demo Phone", "PROJECT-A", "PROJECT-B"]),
  );
  act(() => result.current.setModelFilter("PROJECT-A"));
  expect(result.current.filteredRecords).toEqual([a]);
  act(() => {
    result.current.setModelFilter("Demo Phone");
    result.current.setRecordQuery("demo_a");
  });
  expect(result.current.filteredRecords).toHaveLength(2);
});
