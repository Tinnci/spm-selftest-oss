import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StrictMode, createRef } from "react";
import type { SelfTestRecord, SelfTestSummary } from "@/api/self_test";
import { DiffPanel } from "@/components/self-test/diff-panel";
import { RecordMetaForm } from "@/components/self-test/record-meta-form";
import { RecordSidebar } from "@/components/self-test/record-sidebar";
import { ToastProvider } from "@/components/ui/toast";
import { useRecordMetaEditor } from "@/hooks/useRecordMetaEditor";
import { useSelfTestCollection } from "@/hooks/useSelfTestCollection";
import { useSelfTestShortcuts } from "@/hooks/useSelfTestShortcuts";
import { setLanguage } from "@/i18n";
import { formatLocaleDateTime, formatLocaleNumber } from "@/lib/format";
import { DEFAULT_RECORD_TAGS } from "@/preferences";
import { SelfTestProvider } from "@/selftest/host-context";

const listeners = new Map<string, (event: { payload: unknown }) => void>();

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((event: string, handler: (e: { payload: unknown }) => void) => {
    listeners.set(event, handler);
    return Promise.resolve(() => {
      if (listeners.get(event) === handler) listeners.delete(event);
    });
  }),
}));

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

    await userEvent.click(screen.getByRole("button", { name: "对比基准" }));
    expect(screen.getAllByRole("option").length).toBe(201);
    expect(
      screen
        .getAllByRole("option")
        .some((opt) => opt.textContent?.includes("Build-1999")),
    ).toBe(true);
    await userEvent.keyboard("{Escape}");

    const filterInput = screen.getByLabelText("筛选基准记录…");
    await userEvent.type(filterInput, "Build-1777");
    await userEvent.click(screen.getByRole("button", { name: "对比基准" }));
    expect(
      screen
        .getAllByRole("option")
        .some((opt) => opt.textContent?.includes("Build-1777")),
    ).toBe(true);
  });

  it("supports StrictMode-safe Undo/Redo with text coalescing and resets on record switch", () => {
    vi.useFakeTimers();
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
          <StrictMode>
            <SelfTestProvider>{children}</SelfTestProvider>
          </StrictMode>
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
      vi.advanceTimersByTime(100);
      hook.result.current.setEditNote("draft 1a");
    });
    expect(hook.result.current.editNote).toBe("draft 1a");

    act(() => {
      vi.advanceTimersByTime(600);
      hook.result.current.setEditNote("draft 2");
    });
    expect(hook.result.current.editNote).toBe("draft 2");

    act(() => {
      hook.result.current.undoMeta();
    });
    expect(hook.result.current.editNote).toBe("draft 1a");
    expect(hook.result.current.canRedo).toBe(true);

    act(() => {
      hook.result.current.undoMeta();
    });
    expect(hook.result.current.editNote).toBe("initial");

    act(() => {
      hook.result.current.redoMeta();
      hook.result.current.redoMeta();
    });
    expect(hook.result.current.editNote).toBe("draft 2");

    act(() => {
      hook.result.current.resetMetaFields(makeRecord("rec-2"));
    });
    expect(hook.result.current.canUndo).toBe(false);
    expect(hook.result.current.canRedo).toBe(false);
    vi.useRealTimers();
  });

  it("defers Ctrl+Z to native inputs and ignores shortcuts while savingMeta in RecordMetaForm", () => {
    const onUndoMeta = vi.fn();
    const onRedoMeta = vi.fn();
    const rec = makeRecord("rec-meta");
    const { rerender } = render(
      <RecordMetaForm
        detail={rec}
        nameInputRef={createRef<HTMLInputElement>()}
        metaOpen
        setMetaOpen={vi.fn()}
        metaDirty
        savingMeta={false}
        editName="Target"
        setEditName={vi.fn()}
        editTestType="SMR"
        setEditTestType={vi.fn()}
        editVerdict="pending"
        setEditVerdict={vi.fn()}
        editTags="a"
        setEditTags={vi.fn()}
        editPatchReference="2026-12-01"
        setEditPatchReference={vi.fn()}
        editModelCode="M0"
        setEditModelCode={vi.fn()}
        editOtaVersion="1.0"
        setEditOtaVersion={vi.fn()}
        editNote="note"
        setEditNote={vi.fn()}
        onResetMeta={vi.fn()}
        onSaveMeta={vi.fn()}
        canUndo
        canRedo
        onUndoMeta={onUndoMeta}
        onRedoMeta={onRedoMeta}
      />,
    );

    const nameInput = screen.getByLabelText("记录名称");
    nameInput.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "z",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(onUndoMeta).not.toHaveBeenCalled();

    const typeSelect = screen.getByLabelText("送测类型");
    typeSelect.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "z",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(onUndoMeta).toHaveBeenCalledTimes(1);

    rerender(
      <RecordMetaForm
        detail={rec}
        nameInputRef={createRef<HTMLInputElement>()}
        metaOpen
        setMetaOpen={vi.fn()}
        metaDirty
        savingMeta
        editName="Target"
        setEditName={vi.fn()}
        editTestType="SMR"
        setEditTestType={vi.fn()}
        editVerdict="pending"
        setEditVerdict={vi.fn()}
        editTags="a"
        setEditTags={vi.fn()}
        editPatchReference="2026-12-01"
        setEditPatchReference={vi.fn()}
        editModelCode="M0"
        setEditModelCode={vi.fn()}
        editOtaVersion="1.0"
        setEditOtaVersion={vi.fn()}
        editNote="note"
        setEditNote={vi.fn()}
        onResetMeta={vi.fn()}
        onSaveMeta={vi.fn()}
        canUndo
        canRedo
        onUndoMeta={onUndoMeta}
        onRedoMeta={onRedoMeta}
      />,
    );

    typeSelect.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "y",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(onRedoMeta).not.toHaveBeenCalled();
  });

  it("clears DiffPanel candidateQuery on record switch and when candidates drop below 200", async () => {
    const many = Array.from({ length: 205 }, (_, i) =>
      makeSummary(`cand-${i}`, i),
    );
    const few = many.slice(0, 5);
    const detailA = makeRecord("target-a");
    const detailB = makeRecord("target-b");
    const commonProps = {
      compareId: "",
      setCompareId: vi.fn(),
      diff: null,
      diffLoading: false,
      diffTotal: 0,
      diffCounts: { fields: 0, packages: 0, features: 0, drm: 0 },
      diffScope: "all" as const,
      setDiffScope: vi.fn(),
      diffFilter: "",
      setDiffFilter: vi.fn(),
      shownFieldChanges: [],
      shownDrmAdded: [],
      shownDrmRemoved: [],
      shownPkgsAdded: [],
      shownPkgsRemoved: [],
      shownFeatsAdded: [],
      shownFeatsRemoved: [],
      shownPkgsSame: [],
      shownFeatsSame: [],
      handleSwapDiff: vi.fn(),
      handleCopyDiffMarkdown: vi.fn(),
    };

    const { rerender } = render(
      <ToastProvider>
        <DiffPanel detail={detailA} compareCandidates={many} {...commonProps} />
      </ToastProvider>,
    );

    const filterInput = screen.getByLabelText("筛选基准记录…");
    await userEvent.type(filterInput, "Build-0202");
    await userEvent.click(screen.getByRole("button", { name: "对比基准" }));
    expect(screen.getAllByRole("option").length).toBe(2);
    await userEvent.keyboard("{Escape}");

    rerender(
      <ToastProvider>
        <DiffPanel detail={detailB} compareCandidates={many} {...commonProps} />
      </ToastProvider>,
    );
    expect(
      (screen.getByLabelText("筛选基准记录…") as HTMLInputElement).value,
    ).toBe("");
    await userEvent.click(screen.getByRole("button", { name: "对比基准" }));
    expect(screen.getAllByRole("option").length).toBe(201);
    await userEvent.keyboard("{Escape}");

    await userEvent.type(screen.getByLabelText("筛选基准记录…"), "Build-0202");
    rerender(
      <ToastProvider>
        <DiffPanel detail={detailB} compareCandidates={few} {...commonProps} />
      </ToastProvider>,
    );
    expect(screen.queryByLabelText("筛选基准记录…")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "对比基准" }));
    expect(screen.getAllByRole("option").length).toBe(6);
  });

  it("resets virtualized sidebar scrollTop after shrinking below threshold and does not snap scroll on non-selection updates", () => {
    const many = Array.from({ length: 60 }, (_, i) =>
      makeSummary(`rec-${i}`, i),
    );
    const few = many.slice(0, 10);
    const makeProps = (items: SelfTestSummary[], selectedId: string) => ({
      recordTags: DEFAULT_RECORD_TAGS,
      records: items,
      filteredRecords: items,
      recordGroups: [{ key: "all", label: "All", items }],
      loadingRecords: false,
      selectedId,
      compareId: "",
      selectedIds: [],
      recordQuery: "",
      typeFilter: "all",
      resultFilter: "all",
      reviewFilter: "all",
      recordSort: "newest" as const,
      searchRef: createRef<HTMLInputElement>(),
      setRecordQuery: vi.fn(),
      setTypeFilter: vi.fn(),
      setResultFilter: vi.fn(),
      setReviewFilter: vi.fn(),
      setRecordSort: vi.fn(),
      setSelectedIds: vi.fn(),
      setCompareId: vi.fn(),
      showDiff: vi.fn(),
      toggleSelectAll: vi.fn(),
      toggleSelected: vi.fn(),
      handleSelectRecord: vi.fn(),
      refreshList: vi.fn(),
      clearFilters: vi.fn(),
      compareSelected: vi.fn(),
      recordContextActions: () => [],
      handleExport: vi.fn(),
    });

    const { container, rerender } = render(
      <ToastProvider>
        <RecordSidebar {...makeProps(many, "rec-0")} />
      </ToastProvider>,
    );

    const list = container.querySelector(
      ".selftest-record-list",
    ) as HTMLUListElement;
    Object.defineProperty(list, "clientHeight", {
      value: 400,
      configurable: true,
    });
    let scrollPos = 0;
    Object.defineProperty(list, "scrollTop", {
      get: () => scrollPos,
      set: (value: number) => {
        scrollPos = value;
      },
      configurable: true,
    });
    rerender(
      <ToastProvider>
        <RecordSidebar {...makeProps(many, "rec-0")} />
      </ToastProvider>,
    );
    scrollPos = 1200;
    act(() => {
      list.dispatchEvent(new Event("scroll"));
    });

    rerender(
      <ToastProvider>
        <RecordSidebar {...makeProps(many.slice(0, 59), "rec-0")} />
      </ToastProvider>,
    );
    expect(scrollPos).toBe(1200);

    rerender(
      <ToastProvider>
        <RecordSidebar {...makeProps(many, "rec-50")} />
      </ToastProvider>,
    );
    expect(scrollPos).toBeGreaterThan(1200);

    scrollPos = 0;
    rerender(
      <ToastProvider>
        <RecordSidebar {...makeProps(few, "rec-0")} />
      </ToastProvider>,
    );
    rerender(
      <ToastProvider>
        <RecordSidebar {...makeProps(many, "rec-0")} />
      </ToastProvider>,
    );
    expect(list.firstElementChild?.getAttribute("aria-hidden")).not.toBe(
      "true",
    );
  });

  it("ignores stale preflight progress events carrying a mismatched runId", async () => {
    listeners.clear();
    let resolveRun!: (rec: SelfTestRecord) => void;
    let capturedRunId: unknown;
    const invoke = vi.fn((command: string, args?: Record<string, unknown>) => {
      if (command === "self_test_env") {
        return Promise.resolve({
          adb_found: true,
          adb_path: "adb",
          adb_version: "35",
          devices: [],
        });
      }
      if (command === "self_test_release_directory") {
        return Promise.resolve("/tmp");
      }
      if (command === "self_test_prescan_release") {
        return new Promise(() => {});
      }
      if (command === "self_test_preflight") {
        capturedRunId = args?.runId;
        return new Promise<SelfTestRecord>((resolve) => {
          resolveRun = resolve;
        });
      }
      return Promise.resolve(undefined);
    });
    const transport = {
      isDesktop: () => true,
      invoke,
    };
    const hook = renderHook(
      () =>
        useSelfTestCollection({
          records: [],
          loadingRecords: false,
          blocked: false,
          onCaptured: vi.fn().mockResolvedValue(undefined),
        }),
      {
        wrapper: ({ children }) => (
          <SelfTestProvider adapter={{ transport: transport as never }}>
            {children}
          </SelfTestProvider>
        ),
      },
    );

    act(() => {
      hook.result.current.switchMode(true);
      hook.result.current.changePath("/tmp/release");
      hook.result.current.onOpenChange(true);
    });

    await act(async () => {
      void hook.result.current.run();
      await Promise.resolve();
    });
    expect(typeof capturedRunId).toBe("string");

    act(() => {
      listeners.get("self-test:preflight-progress")?.({
        payload: {
          role: "target_files",
          status: "ok",
          fileName: "old.zip",
          detail: "",
          completed: 6,
          total: 6,
          percent: 100,
          runId: "pf-stale",
        },
      });
    });
    expect(
      hook.result.current.deliverableProgress.target_files,
    ).toBeUndefined();

    act(() => {
      listeners.get("self-test:preflight-progress")?.({
        payload: {
          role: "target_files",
          status: "checking",
          fileName: "live.zip",
          detail: "",
          completed: 2,
          total: 6,
          percent: 33,
          runId: capturedRunId,
        },
      });
    });
    expect(hook.result.current.deliverableProgress.target_files?.fileName).toBe(
      "live.zip",
    );

    await act(async () => {
      resolveRun(makeRecord("captured"));
      await Promise.resolve();
    });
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
