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
import {
  complianceCandidates,
  pickSmartBaseline,
} from "../src/selftest/report";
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
  expect(result.current.availableModels.map((m) => m.value)).toEqual(
    expect.arrayContaining([
      "model:demo phone",
      "project:project-a",
      "project:project-b",
    ]),
  );
  act(() => result.current.setModelFilter("project:project-a"));
  expect(result.current.filteredRecords).toEqual([a]);
  act(() => {
    result.current.setModelFilter("model:demo phone");
    result.current.setRecordQuery("demo_a");
  });
  expect(result.current.filteredRecords).toHaveLength(2);
});

it("reuses remembered mapping when ADB identity omits soc_model, unless multiple chips exist (#1)", () => {
  localStorage.setItem(storage, "PROJECT-A");
  const select = vi.fn();
  const adbIdentity = { model: "Demo_Phone", device: "demo_a" };
  const first = render(
    <ProjectAssociation
      identity={adbIdentity}
      records={[a]}
      value=""
      onSelect={select}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "采用 PROJECT-A" }));
  expect(select).toHaveBeenCalledWith("PROJECT-A");
  first.unmount();

  const otherChip = { ...a, id: "c", soc_model: "chip-b" };
  render(
    <ProjectAssociation
      identity={adbIdentity}
      records={[a, otherChip]}
      value=""
      onSelect={select}
    />,
  );
  expect(screen.queryByRole("button", { name: "采用 PROJECT-A" })).toBeNull();
});

it("refuses auto-baseline on multi-project ambiguity (#2), ranks complete matches above partial (#6), and ignores (not set) device (#7)", () => {
  const unlabelled = {
    ...a,
    id: "cur",
    model_code: "",
    collected_at: "2026-03-01",
  };
  const lockedB = { ...b, locked_baseline: true };
  expect(pickSmartBaseline(unlabelled, [a, lockedB])).toBe("");

  const olderComplete = {
    ...a,
    id: "complete",
    collected_at: "2026-01-10",
  };
  const newerMissingChip = {
    ...a,
    id: "partial",
    soc_model: "",
    collected_at: "2026-02-10",
  };
  const current = { ...a, id: "now", collected_at: "2026-03-01" };
  expect(pickSmartBaseline(current, [olderComplete, newerMissingChip])).toBe(
    "complete",
  );

  const withNotSetDevice = {
    id: "cdd-rec",
    serial: "ser-2",
    model: "Demo Phone",
    model_code: "PROJECT-A",
    soc_model: "chip-a",
    collected_at: "2026-03-01",
    fields: { model: "Demo Phone", device: "(not set)", soc_model: "chip-a" },
    cdd_props: { "ro.product.device": "demo_b" },
  };
  expect(pickSmartBaseline(withNotSetDevice, [a])).toBe("");
});

it("checks hardware conflicts on missing model (#5), matches deep paths (#8), ignores UNC server/share (#9), and normalizes filter (#10)", () => {
  expect(
    suggestProject(
      { device: "demo_b" },
      [a],
      "D:/PROJECT-A/OTA/V12/release.zip",
      null,
    ),
  ).toBeNull();
  expect(
    suggestProject({}, [a], "D:/PROJECT-A/OTA/V12/release.zip", null)?.code,
  ).toBe("PROJECT-A");
  expect(suggestProject({}, [a], "D:/releases/PROJECT-A.zip", null)?.code).toBe(
    "PROJECT-A",
  );
  expect(
    suggestProject(
      { model: "Demo Phone", device: "demo_a", soc_model: "chip-a" },
      [a],
      "",
      "NEW-CODE",
    ),
  ).toEqual({ code: "NEW-CODE", source: "local" });
  expect(
    suggestProject({}, [a], "\\\\PROJECT-A\\share\\other\\release.zip", null),
  ).toBeNull();

  const variant = { ...a, id: "v", model: "demo_phone", model_code: "" };
  const sameNameUnlabelled = { ...a, id: "k1", model: "K10", model_code: "" };
  const sameNameProject = { ...a, id: "k2", model: "K10", model_code: "K10" };
  const sameNameOther = { ...a, id: "k3", model: "K10", model_code: "OTHER" };
  const { result } = renderHook(() =>
    useRecordBrowser([
      a,
      variant,
      sameNameUnlabelled,
      sameNameProject,
      sameNameOther,
    ]),
  );
  expect(
    result.current.availableModels.filter((m) => /demo/i.test(m.value)),
  ).toHaveLength(1);
  act(() => result.current.setModelFilter("model:demo phone"));
  expect(result.current.filteredRecords).toHaveLength(2);
  act(() => result.current.setModelFilter("project:project-a"));
  expect(result.current.filteredRecords).toEqual([a]);
  act(() => result.current.setModelFilter("project:k10"));
  expect(result.current.filteredRecords).toEqual([sameNameProject]);
  act(() => result.current.setModelFilter("model:k10"));
  expect(result.current.filteredRecords.map((r) => r.id).sort()).toEqual([
    "k1",
    "k2",
    "k3",
  ]);
});

it("prefers complete evidence over a partial lock and breaks ties consistently", () => {
  const target = { ...a, id: "target", collected_at: "2026-05-01" };
  const weakLock = {
    ...a,
    id: "partial",
    locked_baseline: true,
    soc_model: "",
    collected_at: "2026-04-01",
  };
  const exact = { ...a, id: "z" };
  for (const rows of [
    [a, exact, weakLock],
    [weakLock, exact, a],
  ])
    expect(pickSmartBaseline(target, rows)).toBe("z");
  expect(
    pickSmartBaseline(target, [a, { ...weakLock, soc_model: a.soc_model }]),
  ).toBe("partial");
});

it("prevents ambiguous saved baselines and accepts CDD fallback", () => {
  const target = { ...a, id: "target", baseline_id: a.id };
  expect(complianceCandidates({ ...target, model_code: "" }, [a, b])).toEqual(
    [],
  );
  expect(
    complianceCandidates({ ...target, device: "" }, [
      a,
      { ...a, id: "alt", device: "demo_b" },
    ]),
  ).toEqual([]);
  expect(
    complianceCandidates(
      {
        ...target,
        model: "",
        device: "(not set)",
        cdd_props: {
          "ro.product.model": a.model,
          "ro.product.device": "demo_a",
        },
      },
      [a],
    ),
  ).toEqual([a]);
});

it("blocks stale device mappings and excludes removed path components", () => {
  expect(
    suggestProject({ ...identity, device: "demo_b" }, [a], "", a.model_code),
  ).toBeNull();
  expect(
    suggestProject({}, [a], "root/PROJECT-A.zip/../other.zip", null),
  ).toBeNull();
  expect(
    suggestProject({}, [a], "root/PROJECT-A.zip/other.zip", null),
  ).toBeNull();
});

it("does not fall back to history or path when only local mappings reveal multiple chips", () => {
  const alt = mappingKey("spm.selftest", { ...identity, soc_model: "chip-b" });
  localStorage.setItem(storage, "PROJECT-A");
  localStorage.setItem(alt, "PROJECT-B");
  try {
    render(
      <ProjectAssociation
        identity={{ ...identity, soc_model: "", model_code: "" }}
        records={[a]}
        path="root/PROJECT-A/file.zip"
        value=""
        onSelect={vi.fn()}
      />,
    );
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText(/请手动确认项目机型/)).toBeTruthy();
  } finally {
    localStorage.removeItem(alt);
  }
});

it("rejects a conflicting chip even with an incomplete path match", () => {
  const history = [
    { ...a, soc_model: "chip-b" },
    { ...a, id: "legacy", soc_model: "" },
  ];
  expect(
    suggestProject(
      identity,
      history,
      "root/PROJECT-A/release.zip",
      a.model_code,
    ),
  ).toBeNull();
});
