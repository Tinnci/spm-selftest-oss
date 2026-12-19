import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRef } from "react";
import type { SelfTestRecord, SelfTestSummary } from "@/api/self_test";
import { DiffPanel } from "@/components/self-test/diff-panel";
import { ToastProvider } from "@/components/ui/toast";
import { useRecordMetaEditor } from "@/hooks/useRecordMetaEditor";
import { useSelfTestShortcuts } from "@/hooks/useSelfTestShortcuts";
import { setLanguage } from "@/i18n";
import { formatLocaleDateTime, formatLocaleNumber } from "@/lib/format";
import { SelfTestProvider } from "@/selftest/host-context";

vi.mock("@/api/shell", () => ({
  copyText: vi.fn().mockResolvedValue(undefined),
  appendAppLog: vi.fn().mockResolvedValue(undefined),
  revealPath: vi.fn(),
}));

afterEach(() => {
  cleanup();
});

function makeSummary(id: string, index: number): SelfTestSummary {
  return {
    id,
    collected_at: `2026-12-${String((index % 28) + 1).padStart(2, "0")}T10:00:00Z`,
    name: `Build-${String(index).padStart(4, "0")}`,
    serial: `SER${index}`,
    note: "",
    test_type: "SMR",
    tags: [],
    model_code: `M${index % 5}`,
    ota_version: "1.0",
    verdict: "pass",
    check_status: "pass",
    check_errors: 0,
    check_warnings: 0,
    baseline_id: "",
    patch_reference: "2026-12-01",
    patch_valid_days: 90,
    model: `Model-${index % 5}`,
    build: `BP2A.${String(index).padStart(4, "0")}`,
    android: "16",
    gms: "202611",
    patch: "2026-12-01",
    package_count: 10,
    feature_count: 5,
  };
}

function makeRecord(id: string): SelfTestRecord {
  return {
    id,
    collected_at: "2026-12-20T10:00:00Z",
    name: "Target",
    serial: "SER0",
    adb_path: "adb",
    adb_version: "35",
    note: "initial",
    test_type: "SMR",
    tags: ["a"],
    model_code: "M0",
    ota_version: "1.0",
    verdict: "pending",
    baseline_id: "cand-1999",
    patch_reference: "2026-12-01",
    patch_valid_days: 90,
    checks: [],
    fields: { model: "Model-0", device: "dev_0", build: "BP2A.0000" },
    drm_facts: [],
    drm_sections: [],
    packages: [],
    features: [],
  };
}

describe("Modules 2-4 polish", () => {
  it("bounds DiffPanel baseline options at 200 while pinning active baseline and supporting search", async () => {
    const candidates = Array.from({ length: 2000 }, (_, i) =>
      makeSummary(`cand-${i}`, i),
    );
    const detail = makeRecord("target");
    render(
      <ToastProvider>
        <DiffPanel
          detail={detail}
          baselineRecord={candidates[1999]}
          compareId="cand-1999"
          setCompareId={vi.fn()}
          compareCandidates={candidates}
          diff={null}
          diffLoading={false}
          diffTotal={0}
          diffCounts={{ fields: 0, packages: 0, features: 0, drm: 0 }}
          diffScope="all"
          setDiffScope={vi.fn()}
          diffFilter=""
          setDiffFilter={vi.fn()}
          shownFieldChanges={[]}
          shownDrmAdded={[]}
          shownDrmRemoved={[]}
          shownPkgsAdded={[]}
          shownPkgsRemoved={[]}
          shownFeatsAdded={[]}
          shownFeatsRemoved={[]}
          shownPkgsSame={[]}
          shownFeatsSame={[]}
          handleSwapDiff={vi.fn()}
          handleCopyDiffMarkdown={vi.fn()}
        />
      </ToastProvider>,
    );

    const select = screen.getByLabelText("对比基准") as HTMLSelectElement;
    expect(select.options.length).toBe(201);
    expect(
      Array.from(select.options).some((opt) => opt.value === "cand-1999"),
    ).toBe(true);

    const filterInput = screen.getByLabelText("筛选基准记录…");
    await userEvent.type(filterInput, "Build-1777");
    expect(
      Array.from(select.options).some((opt) => opt.value === "cand-1777"),
    ).toBe(true);
  });

  it("supports scoped Undo/Redo in useRecordMetaEditor and resets on record switch", () => {
    const rec = makeRecord("rec-1");
    const hook = renderHook(
      () =>
        useRecordMetaEditor({
          detail: rec,
          selectedId: rec.id,
          onApplyDetail: vi.fn(),
          onRefreshList: vi.fn().mockResolvedValue([]),
          onOpenRecord: vi.fn().mockResolvedValue(undefined),
          onError: vi.fn(),
          onSavedToast: vi.fn(),
        }),
      {
        wrapper: ({ children }) => (
          <SelfTestProvider>{children}</SelfTestProvider>
        ),
      },
    );

    act(() => {
      hook.result.current.resetMetaFields(rec);
    });
    expect(hook.result.current.canUndo).toBe(false);
    expect(hook.result.current.canRedo).toBe(false);

    act(() => {
      hook.result.current.setEditNote("draft 1");
      hook.result.current.setEditNote("draft 2");
    });
    expect(hook.result.current.editNote).toBe("draft 2");
    expect(hook.result.current.canUndo).toBe(true);

    act(() => {
      hook.result.current.undoMeta();
    });
    expect(hook.result.current.editNote).toBe("draft 1");
    expect(hook.result.current.canRedo).toBe(true);

    act(() => {
      hook.result.current.redoMeta();
    });
    expect(hook.result.current.editNote).toBe("draft 2");

    act(() => {
      hook.result.current.resetMetaFields(makeRecord("rec-2"));
    });
    expect(hook.result.current.canUndo).toBe(false);
    expect(hook.result.current.canRedo).toBe(false);
  });

  it("blocks shortcuts while dialogs or contentEditable targets are active and triggers Alt+Arrow history", () => {
    const onSaveMeta = vi.fn();
    const onHistoryBack = vi.fn();
    const onHistoryForward = vi.fn();
    const searchRef = createRef<HTMLInputElement>();

    renderHook(() =>
      useSelfTestShortcuts({
        active: true,
        filteredRecords: [makeSummary("r1", 1)],
        selectedId: "r1",
        searchRef,
        metaDirty: true,
        savingMeta: false,
        detail: makeRecord("r1"),
        visibleTabs: [],
        onRun: vi.fn(),
        onSelect: vi.fn(),
        onClear: vi.fn(),
        onRecheck: vi.fn(),
        onOpenCollection: vi.fn(),
        onSelectTab: vi.fn(),
        onToggleShortcuts: vi.fn(),
        onSaveMeta,
        onExportExcel: vi.fn(),
        onHistoryBack,
        onHistoryForward,
      }),
    );

    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    document.body.append(dialog);
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "s", ctrlKey: true }),
    );
    expect(onSaveMeta).not.toHaveBeenCalled();
    dialog.remove();

    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "s", ctrlKey: true }),
    );
    expect(onSaveMeta).toHaveBeenCalledTimes(1);

    const editable = document.createElement("div");
    editable.setAttribute("contenteditable", "true");
    document.body.append(editable);
    Object.defineProperty(editable, "isContentEditable", {
      value: true,
      configurable: true,
    });
    editable.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "ArrowLeft",
        altKey: true,
        bubbles: true,
      }),
    );
    expect(onHistoryBack).not.toHaveBeenCalled();
    editable.remove();

    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowLeft", altKey: true }),
    );
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowRight", altKey: true }),
    );
    expect(onHistoryBack).toHaveBeenCalledTimes(1);
    expect(onHistoryForward).toHaveBeenCalledTimes(1);
  });

  it("syncs document lang/dir on language switch and formats numbers/dates via Intl", async () => {
    await setLanguage("en");
    expect(document.documentElement.lang).toBe("en");
    expect(document.documentElement.dir).toBe("ltr");
    expect(formatLocaleNumber(1234, "en")).toBe("1,234");
    expect(formatLocaleDateTime("invalid-date", "en")).toBe("invalid-date");

    await setLanguage("zh-CN");
    expect(document.documentElement.lang).toBe("zh-CN");
    expect(document.documentElement.dir).toBe("ltr");
  });
});
