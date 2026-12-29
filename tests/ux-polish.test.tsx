import { afterEach, describe, expect, it, vi } from "vitest";
import { createRef } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
  waitFor,
} from "@testing-library/react";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ToastProvider } from "@/components/ui/toast";
import { HighlightText } from "@/components/ui/highlight-text";
import { UpdateSettings } from "@/components/update-settings";
import {
  FilterableMonoList,
  MonoList,
} from "@/components/self-test/filterable-mono-list";
import { DiffPanel } from "@/components/self-test/diff-panel";
import { DrmPanel } from "@/components/self-test/drm-panel";
import { HardwarePanel } from "@/components/self-test/hardware-panel";
import { KeyValueList } from "@/components/self-test/key-value-list";
import { LauncherLayoutPanel } from "@/components/self-test/launcher-panel";
import { RecordDetailHeader } from "@/components/self-test/record-detail-header";
import { RecordSidebar } from "@/components/self-test/record-sidebar";
import { CopyPre } from "@/components/ui/copy-pre";
import { SearchInput } from "@/components/ui/search-input";
import { copyText } from "@/api/shell";
import { DEFAULT_RECORD_TAGS } from "@/preferences";
import { formatRelativeTime, patchCountdown } from "@/selftest/date";
import "@/i18n";

vi.mock("@/api/shell", () => ({
  copyText: vi.fn().mockResolvedValue(undefined),
  revealPath: vi.fn(),
  appVersion: vi.fn().mockResolvedValue("0.1.6"),
  openRepository: vi.fn(),
  appendAppLog: vi.fn(() => Promise.resolve()),
  markSmokeReady: vi.fn(() => Promise.resolve()),
  exportDiagnosticBundle: vi.fn(() => Promise.resolve(null)),
  getCrashMarker: vi.fn(() => Promise.resolve(null)),
  dismissCrashMarker: vi.fn(() => Promise.resolve()),
  runShellAction: vi.fn(
    (_scope: string, action: () => Promise<unknown>) => void action(),
  ),
  SOURCE_REPOSITORY: "https://github.com/Tinnci/spm-selftest-oss",
}));

describe("UX polish helpers and components", () => {
  afterEach(() => cleanup());
  it("computes patchCountdown for MADA month-end validity, grace period, and lock dates", () => {
    const valid = patchCountdown("2026-11-05", "2026-11-10");
    expect(valid).toEqual({
      remainingDays: 82,
      graceRemainingDays: 110,
      expired: false,
      inGrace: false,
      soon: false,
      expiry: "2027-01-31",
      lockDate: "2027-02-28",
    });

    const soon = patchCountdown("2026-09-05", "2026-11-10");
    expect(soon).toEqual({
      remainingDays: 20,
      graceRemainingDays: 48,
      expired: false,
      inGrace: false,
      soon: true,
      expiry: "2026-11-30",
      lockDate: "2026-12-28",
    });

    const grace = patchCountdown("2026-08-05", "2026-11-10");
    expect(grace).toEqual({
      remainingDays: -10,
      graceRemainingDays: 18,
      expired: false,
      inGrace: true,
      soon: false,
      expiry: "2026-10-31",
      lockDate: "2026-11-28",
    });

    const expired = patchCountdown("2026-07-05", "2026-11-10");
    expect(expired).toEqual({
      remainingDays: -41,
      graceRemainingDays: -13,
      expired: true,
      inGrace: false,
      soon: false,
      expiry: "2026-09-30",
      lockDate: "2026-10-28",
    });
  });

  it("formats recent timestamps relatively and falls back for old dates", () => {
    const recent = new Date(Date.now() - 5 * 60_000).toISOString();
    expect(formatRelativeTime(recent, "en")).not.toBe(recent.slice(0, 10));
    expect(formatRelativeTime("2020-01-01T00:00:00Z", "en")).toBe("2020-01-01");
  });

  it("highlights matching substrings without regex issues", () => {
    const { container } = render(
      <HighlightText text="com.google.android.gms" query="gms" />,
    );
    const mark = container.querySelector("mark.ui-highlight");
    expect(mark?.textContent).toBe("gms");
  });

  it("supports click-to-copy and search highlighting in FilterableMonoList", () => {
    const { container } = render(
      <ToastProvider>
        <FilterableMonoList
          items={["com.google.android.gms", "com.android.settings"]}
          filter="gms"
          onFilterChange={vi.fn()}
          placeholder="Filter"
          emptyText="Empty"
          panelId="p"
          tabId="t"
        />
      </ToastProvider>,
    );
    expect(container.querySelector("mark.ui-highlight")?.textContent).toBe(
      "gms",
    );
    const btn = screen.getByRole("button", { name: /gms/i });
    fireEvent.click(btn);
    expect(btn).toBeTruthy();
  });

  it("filters unchanged key fields in DiffPanel when changedOnly is active", () => {
    const detail = {
      id: "r2",
      collected_at: "2026-11-28T10:00:00Z",
      name: "Current",
      serial: "SER2",
      adb_path: "adb",
      adb_version: "1.0",
      note: "",
      test_type: "MR" as const,
      tags: [],
      model_code: "M1",
      ota_version: "V2",
      verdict: "pending" as const,
      baseline_id: "r1",
      patch_reference: "2026-11-28",
      patch_valid_days: 90,
      checks: [],
      fields: { build: "B2" },
      drm_facts: [],
      drm_sections: [],
      packages: [],
      features: [],
    };
    const diff = {
      left_id: "r1",
      right_id: "r2",
      key_fields: [
        { key: "build", left: "B1", right: "B2" },
        { key: "model", left: "Demo", right: "Demo" },
      ],
      field_changes: [{ key: "build", left: "B1", right: "B2" }],
      drm_facts_added: [],
      drm_facts_removed: [],
      packages_added: [],
      packages_removed: [],
      packages_unchanged: 1,
      packages_same: ["com.same"],
      features_added: [],
      features_removed: [],
      features_unchanged: 0,
      features_same: [],
    };
    const onToggle = vi.fn();
    const view = (
      changedOnly: boolean,
      diffFilter = "",
      diffScope: "all" | "packages" = "all",
      shownPkgsSame = diff.packages_same,
    ) => (
      <TooltipProvider>
        <ToastProvider>
          <DiffPanel
            detail={detail}
            compareId="r1"
            setCompareId={vi.fn()}
            compareCandidates={[]}
            diff={diff}
            diffLoading={false}
            diffTotal={1}
            diffCounts={{ fields: 1, packages: 0, features: 0, drm: 0 }}
            diffScope={diffScope}
            setDiffScope={vi.fn()}
            diffFilter={diffFilter}
            setDiffFilter={vi.fn()}
            changedOnly={changedOnly}
            onToggleChangedOnly={onToggle}
            shownFieldChanges={diffFilter ? [] : diff.field_changes}
            shownDrmAdded={[]}
            shownDrmRemoved={[]}
            shownPkgsAdded={[]}
            shownPkgsRemoved={[]}
            shownFeatsAdded={[]}
            shownFeatsRemoved={[]}
            shownPkgsSame={shownPkgsSame}
            shownFeatsSame={[]}
            handleSwapDiff={vi.fn()}
            handleCopyDiffMarkdown={vi.fn()}
          />
        </ToastProvider>
      </TooltipProvider>
    );
    const { rerender, container } = render(view(true));
    expect(screen.queryByText("Demo")).toBeNull();
    expect(screen.queryByText("com.same")).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: /Changed only|仅看变更/i }),
    );
    expect(onToggle).toHaveBeenCalledTimes(1);
    rerender(view(false, "", "packages"));
    const same = container.querySelector<HTMLDetailsElement>(
      "details.selftest-diff-same",
    )!;
    expect(same.open).toBe(false);
    rerender(view(false, "same", "packages"));
    expect(same.open).toBe(true);
    expect(same.querySelector("mark")?.textContent).toBe("same");
    fireEvent.click(same.querySelector("summary")!);
    expect(same.open).toBe(false);
    rerender(view(false, "", "packages"));
    rerender(view(false, "same", "packages"));
    expect(same.open).toBe(true);
    rerender(view(false, "missing", "all", []));
    expect(screen.queryByText("Demo")).toBeNull();
    expect(
      screen.getByText(/当前分类没有匹配项|No matching items in this category/),
    ).toBeTruthy();
  });

  it("limits long comparison lists and copies values without the diff prefix", async () => {
    const items = Array.from({ length: 250 }, (_, i) => "com.test." + i);
    const { container } = render(
      <ToastProvider>
        <MonoList items={items} tone="add" query="" />
      </ToastProvider>,
    );
    const rows = () =>
      container.querySelectorAll<HTMLButtonElement>(".selftest-mono-item");
    expect(rows()).toHaveLength(200);
    fireEvent.click(screen.getByText(/显示全部|Show all/i));
    expect(rows()).toHaveLength(250);
    fireEvent.click(rows()[249]);
    await waitFor(() => expect(copyText).toHaveBeenCalledWith("com.test.249"));
  });

  it("supports inline search clear, active filter pills, density toggle, and bulk actions in RecordSidebar", () => {
    const setRecordQuery = vi.fn();
    const setTypeFilter = vi.fn();
    const setModelFilter = vi.fn();
    const setRecordSort = vi.fn();
    const onToggleDensity = vi.fn();
    const onExportSelected = vi.fn();
    const onBulkDelete = vi.fn();
    const rec = {
      id: "r1",
      collected_at: "2026-11-28T10:00:00Z",
      name: "Demo Run",
      serial: "SER1",
      note: "Sidebar note",
      test_type: "IR" as const,
      tags: ["gms"],
      model_code: "M1",
      ota_version: "V1",
      verdict: "pending" as const,
      check_status: "pass" as const,
      check_errors: 0,
      check_warnings: 0,
      baseline_id: "",
      patch_reference: "2026-11-28",
      patch_valid_days: 90,
      model: "Demo",
      build: "B1",
      android: "16",
      gms: "15_r1",
      patch: "2026-11-01",
      package_count: 10,
      feature_count: 5,
    };

    render(
      <TooltipProvider>
        <ToastProvider>
          <RecordSidebar
            recordTags={DEFAULT_RECORD_TAGS}
            records={[rec]}
            filteredRecords={[rec]}
            recordGroups={[{ key: "today", label: "Today", items: [rec] }]}
            loadingRecords={false}
            selectedId="r1"
            compareId=""
            detail={null}
            selectedIds={["r1"]}
            recordQuery="Demo"
            typeFilter="IR"
            resultFilter="all"
            reviewFilter="all"
            modelFilter="model:demo"
            availableModels={[
              { label: "Demo", value: "model:demo" },
              { label: "Other", value: "model:other" },
            ]}
            recordSort="severity"
            searchRef={createRef<HTMLInputElement>()}
            setRecordQuery={setRecordQuery}
            setTypeFilter={setTypeFilter}
            setResultFilter={vi.fn()}
            setReviewFilter={vi.fn()}
            setModelFilter={setModelFilter}
            setRecordSort={setRecordSort}
            setSelectedIds={vi.fn()}
            setCompareId={vi.fn()}
            showDiff={vi.fn()}
            toggleSelectAll={vi.fn()}
            toggleSelected={vi.fn()}
            handleSelectRecord={vi.fn()}
            refreshList={vi.fn()}
            clearFilters={vi.fn()}
            compareSelected={vi.fn()}
            recordContextActions={() => []}
            handleExport={vi.fn()}
            sidebarDensity="compact"
            onToggleDensity={onToggleDensity}
            onExportSelected={onExportSelected}
            onBulkDelete={onBulkDelete}
          />
        </ToastProvider>
      </TooltipProvider>,
    );

    expect(screen.queryByText("Sidebar note")).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: /Clear search|清空搜索/i }),
    );
    expect(setRecordQuery).toHaveBeenCalledWith("");

    fireEvent.click(
      screen.getByRole("button", { name: /Remove filter: IR|移除筛选：IR/i }),
    );
    expect(setTypeFilter).toHaveBeenCalledWith("all");

    fireEvent.click(
      screen.getByRole("button", {
        name: /Remove filter: Demo|移除筛选：Demo/i,
      }),
    );
    expect(setModelFilter).toHaveBeenCalledWith("all");

    fireEvent.click(
      screen.getByRole("button", {
        name: /Remove filter: Issues first|移除筛选：异常优先/i,
      }),
    );
    expect(setRecordSort).toHaveBeenCalledWith("newest");

    fireEvent.click(
      screen.getByRole("button", { name: /Comfortable view|舒适视图/i }),
    );
    expect(onToggleDensity).toHaveBeenCalledTimes(1);

    fireEvent.click(
      screen.getByRole("button", { name: /Export CSV|导出 CSV/i }),
    );
    expect(onExportSelected).toHaveBeenCalledWith(["r1"]);

    fireEvent.click(screen.getByRole("button", { name: /Delete|删除/i }));
    expect(onBulkDelete).toHaveBeenCalledWith(["r1"]);
  });

  it("supports click-to-copy on KeyValueList values and DrmPanel facts/sections", () => {
    render(
      <ToastProvider>
        <KeyValueList
          items={[{ key: "build", label: "Build ID", value: "BUILD-XYZ" }]}
        />
        <DrmPanel
          facts={["securityLevel=L1"]}
          sections={[{ name: "widevine", lines: ["version=18.0", "level=L1"] }]}
        />
      </ToastProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: /Build ID/ }));
    expect(copyText).toHaveBeenCalledWith("BUILD-XYZ");

    fireEvent.click(screen.getByRole("button", { name: "securityLevel=L1" }));
    expect(copyText).toHaveBeenCalledWith("securityLevel=L1");

    const preCopyButtons = screen.getAllByRole("button", {
      name: /Copy value|复制值/i,
    });
    fireEvent.click(preCopyButtons[preCopyButtons.length - 1]);
    expect(copyText).toHaveBeenCalledWith("version=18.0\nlevel=L1");
  });

  it("renders SearchInput, CopyPre, KeyValueList unset state, and LauncherLayoutPanel consistently", () => {
    const onSearchChange = vi.fn();
    const { container } = render(
      <ToastProvider>
        <SearchInput
          value="abc"
          onChange={onSearchChange}
          placeholder="Search"
        />
        <CopyPre text="ro.build.id=XYZ" />
        <KeyValueList
          items={[{ key: "baseos", label: "BaseOS", value: "(not set)" }]}
        />
        <LauncherLayoutPanel
          layout={null}
          serial=""
          inspecting={false}
          onInspectLive={vi.fn()}
        />
      </ToastProvider>,
    );

    fireEvent.click(
      screen.getByRole("button", { name: /Clear search|清空搜索/i }),
    );
    expect(onSearchChange).toHaveBeenCalledWith("");

    expect(
      container.querySelector(".selftest-kv-value.is-unset")?.textContent,
    ).toBe("(not set)");

    expect(container.querySelector(".selftest-legacy-notice")).toBeTruthy();
  });

  it("keeps UpdateSettings version, trigger, and available-update action grouped in one card", () => {
    const checkForUpdate = vi.fn().mockResolvedValue(undefined);
    const install = vi.fn().mockResolvedValue(undefined);
    const baseUpdate = {
      enabled: true,
      status: "idle" as const,
      checkState: null,
      channel: "stable" as const,
      availableVersion: undefined as string | undefined,
      availableChannel: undefined,
      latestVersion: null as string | null,
      latestPubDate: null as string | null,
      notes: null as string | null,
      releaseUrl: null as string | null,
      promotedEquivalent: false,
      portable: false,
      portableReplace: false,
      progress: null,
      installerPath: null,
      restartError: "",
      checkForUpdate,
      install,
    };

    const { rerender } = render(
      <UpdateSettings
        update={baseUpdate}
        collecting={false}
        version="0.1.44"
      />,
    );

    const card = screen.getByRole("region", {
      name: /Software update|软件更新/i,
    });
    expect(card.getAttribute("data-available")).toBeNull();
    expect(within(card).getByText("v0.1.44")).toBeTruthy();
    fireEvent.click(
      within(card).getByRole("button", { name: /Check for updates|检查更新/i }),
    );
    expect(checkForUpdate).toHaveBeenCalledOnce();

    rerender(
      <UpdateSettings
        update={{ ...baseUpdate, availableVersion: "0.1.45" }}
        collecting={false}
        version="0.1.44"
      />,
    );

    const updatedCard = screen.getByRole("region", {
      name: /Software update|软件更新/i,
    });
    expect(updatedCard.getAttribute("data-available")).toBe("true");
    expect(within(updatedCard).getByText("v0.1.44")).toBeTruthy();
    expect(within(updatedCard).getByRole("status").textContent).toContain(
      "0.1.45",
    );
    fireEvent.click(
      within(updatedCard).getByRole("button", {
        name: /Install and restart|安装并重启/i,
      }),
    );
    expect(install).toHaveBeenCalledOnce();
  });

  it("allows selecting, auto-matching, and clearing compliance baseline from RecordDetailHeader", () => {
    const onSelectComplianceBaseline = vi.fn();
    const detail = {
      id: "r-curr",
      collected_at: "2026-12-03T10:00:00Z",
      name: "Current Run",
      serial: "SER1",
      adb_path: "adb",
      adb_version: "1.0.41",
      note: "",
      test_type: "IR" as const,
      tags: [],
      model_code: "M1",
      ota_version: "V1",
      verdict: "pending" as const,
      baseline_id: "",
      patch_reference: "2026-12-03",
      patch_valid_days: 90,
      checks: [],
      fields: { model: "Demo", build: "B2", android: "16", gms: "15_r1" },
      drm_facts: [],
      drm_sections: [],
      packages: [],
      features: [],
      raw_dumps: {},
    };
    const candidate = {
      id: "r-base",
      collected_at: "2026-12-01T10:00:00Z",
      name: "Golden Baseline",
      serial: "SER1",
      note: "",
      test_type: "IR" as const,
      tags: [],
      model_code: "M1",
      ota_version: "V0",
      verdict: "pass" as const,
      check_status: "pass" as const,
      check_errors: 0,
      check_warnings: 0,
      baseline_id: "",
      locked_baseline: true,
      patch_reference: "2026-12-01",
      patch_valid_days: 90,
      model: "Demo",
      build: "B1",
      android: "16",
      gms: "15_r1",
      patch: "2026-11-01",
      package_count: 10,
      feature_count: 5,
    };

    const { rerender } = render(
      <RecordDetailHeader
        detail={detail}
        detailPlan={null}
        baselineSummary={null}
        baselineCandidates={[candidate]}
        capturedId={null}
        hasErrors={false}
        exportedPath=""
        recordTitleRef={createRef<HTMLHeadingElement>()}
        onStartRename={vi.fn()}
        onCopy={vi.fn()}
        onQuickVerdict={vi.fn()}
        onOpenReview={vi.fn()}
        onFocusIssues={vi.fn()}
        onCopyMarkdown={vi.fn()}
        onExport={vi.fn()}
        onRequestDelete={vi.fn()}
        onSelectComplianceBaseline={onSelectComplianceBaseline}
      />,
    );

    const trigger = screen.getByRole("button", {
      name: /Change compliance baseline|调整对比基线/i,
    });
    expect(trigger.textContent).toMatch(/No baseline|无对比基线/);
    fireEvent.click(trigger);

    expect(screen.getByText("IR · V0 · Android 16")).toBeTruthy();
    expect(screen.getByTitle("安全补丁日期").textContent).toBe("2026-11-01");
    expect(screen.getByTitle("采集时间").textContent).toBe("2026-12-01");
    fireEvent.click(screen.getByText("Golden Baseline"));
    expect(onSelectComplianceBaseline).toHaveBeenCalledWith(
      "r-base",
      "Golden Baseline",
    );

    fireEvent.click(trigger);
    fireEvent.click(screen.getByText(/Auto-select baseline|自动匹配基线/i));
    expect(onSelectComplianceBaseline).toHaveBeenCalledWith(
      "__auto__",
      expect.stringMatching(/Auto-select baseline|自动匹配基线/i),
    );

    fireEvent.click(trigger);
    const noneItems = screen.getAllByText(/No baseline|无对比基线/i);
    fireEvent.click(noneItems[noneItems.length - 1]);
    expect(onSelectComplianceBaseline).toHaveBeenCalledWith(
      null,
      expect.stringMatching(/No baseline|无对比基线/i),
    );

    rerender(
      <RecordDetailHeader
        detail={detail}
        detailPlan={null}
        baselineSummary={{
          ...candidate,
          name: "Y32_EU_Android16_GMS_Release_20261205_user_release_keys_OTA_V3.2.8_20261205_1800",
        }}
        baselineCandidates={[candidate]}
        lockedBaseline={true}
        capturedId={null}
        hasErrors={false}
        exportedPath=""
        recordTitleRef={createRef<HTMLHeadingElement>()}
        onStartRename={vi.fn()}
        onCopy={vi.fn()}
        onQuickVerdict={vi.fn()}
        onOpenReview={vi.fn()}
        onFocusIssues={vi.fn()}
        onCopyMarkdown={vi.fn()}
        onExport={vi.fn()}
        onRequestDelete={vi.fn()}
        onSelectComplianceBaseline={onSelectComplianceBaseline}
      />,
    );
    const lockedTrigger = screen.getByRole("button", {
      name: /Change compliance baseline|调整对比基线/i,
    }) as HTMLButtonElement;
    expect(lockedTrigger.textContent).toContain(
      "Y32_EU_Android16_GMS_Release_20261205_user_release_keys_OTA_V3.2.8_20261205_1800",
    );
    expect(lockedTrigger.querySelector("time")?.textContent).toBe(
      "补丁 2026-11-01",
    );
    expect(lockedTrigger.disabled).toBe(true);
  });

  it("renders newly tracked fields calmly in a collapsed section without raw i18n keys", () => {
    const detail = {
      id: "r2",
      collected_at: "2026-12-03T10:00:00Z",
      name: "Newer Run",
      serial: "SER1",
      adb_path: "adb",
      adb_version: "1.0.41",
      note: "",
      test_type: "IR" as const,
      tags: [],
      model_code: "M1",
      ota_version: "V1",
      verdict: "pending" as const,
      baseline_id: "r1",
      patch_reference: "2026-12-03",
      patch_valid_days: 90,
      checks: [],
      fields: {
        model: "Demo",
        build: "B1",
        android: "16",
        gms: "15_r1",
        debuggable: "0",
        adb_secure: "1",
      },
      drm_facts: [],
      drm_sections: [],
      packages: [],
      features: [],
      raw_dumps: {},
    };
    const base = {
      id: "r1",
      collected_at: "2026-12-01T10:00:00Z",
      name: "Older Run",
      serial: "SER1",
      note: "",
      test_type: "IR" as const,
      tags: [],
      model_code: "M1",
      ota_version: "V1",
      verdict: "pass" as const,
      check_status: "pass" as const,
      check_errors: 0,
      check_warnings: 0,
      baseline_id: "",
      patch_reference: "2026-12-01",
      patch_valid_days: 90,
      model: "Demo",
      build: "B1",
      android: "16",
      gms: "15_r1",
      patch: "2026-11-01",
      package_count: 10,
      feature_count: 5,
    };

    const { container } = render(
      <TooltipProvider>
        <ToastProvider>
          <DiffPanel
            detail={detail}
            baselineRecord={base}
            compareId="r1"
            setCompareId={vi.fn()}
            compareCandidates={[base]}
            diff={{
              left_id: "r1",
              right_id: "r2",
              field_changes: [],
              newly_tracked_fields: [
                { key: "adb_secure", left: "", right: "1" },
                { key: "debuggable", left: "", right: "0" },
              ],
              newly_tracked_overlays: [
                {
                  key: "string/default_home_screen_style",
                  left: "",
                  right: "dual",
                },
              ],
              key_fields: [],
              drm_facts_added: [],
              drm_facts_removed: [],
              packages_added: [],
              packages_removed: [],
              packages_unchanged: 0,
              packages_same: [],
              features_added: [],
              features_removed: [],
              features_unchanged: 0,
              features_same: [],
            }}
            diffLoading={false}
            diffTotal={0}
            diffCounts={{ fields: 0, packages: 0, features: 0, drm: 0 }}
            diffScope="all"
            setDiffScope={vi.fn()}
            diffFilter=""
            setDiffFilter={vi.fn()}
            changedOnly={false}
            onToggleChangedOnly={vi.fn()}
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
        </ToastProvider>
      </TooltipProvider>,
    );

    const details = container.querySelector(
      "details.selftest-newly-tracked",
    ) as HTMLDetailsElement | null;
    expect(details).toBeTruthy();
    expect(details?.open).toBe(false);
    expect(screen.queryByText(/selftest\.field\./i)).toBeNull();
    expect(screen.getByText(/ADB Secure|ADB 安全认证/i)).toBeTruthy();
    expect(screen.getByText(/Debuggable|可调试标志/i)).toBeTruthy();
    expect(screen.getByText("string/default_home_screen_style")).toBeTruthy();
    expect(
      container.querySelectorAll(".selftest-legacy-chip.is-missing").length,
    ).toBe(3);
  });

  it("shows coverage strip and read-only CDD table with frozen filter when one side lacks CDD snapshot", () => {
    const onImportCtsBaseline = vi.fn();
    const detail = {
      id: "r2",
      collected_at: "2026-12-16T00:00:00Z",
      name: "New",
      serial: "SER2",
      adb_path: "adb",
      adb_version: "1",
      note: "",
      test_type: "SMR" as const,
      tags: [],
      model_code: "M1",
      ota_version: "V2",
      verdict: "pending" as const,
      baseline_id: "r1",
      patch_reference: "",
      patch_valid_days: 90,
      checks: [],
      fields: { build: "B2" },
      cdd_props: {
        "ro.board.api_level": "33",
        "ro.crypto.state": "encrypted",
      },
      drm_facts: [],
      drm_sections: [],
      packages: [],
      features: [],
    };
    const base = {
      id: "r1",
      collected_at: "2026-11-01T00:00:00Z",
      name: "Old",
      serial: "SER1",
      note: "",
      test_type: "IR" as const,
      tags: [],
      model_code: "M1",
      ota_version: "V1",
      verdict: "pass" as const,
      check_status: "pass" as const,
      check_errors: 0,
      check_warnings: 0,
      baseline_id: "",
      patch_reference: "",
      patch_valid_days: 90,
      model: "Demo",
      build: "B1",
      android: "16",
      gms: "15_r1",
      patch: "2026-11-01",
      package_count: 10,
      feature_count: 5,
    };

    const { container } = render(
      <TooltipProvider>
        <ToastProvider>
          <DiffPanel
            detail={detail}
            baselineRecord={base}
            compareId="r1"
            setCompareId={vi.fn()}
            compareCandidates={[base]}
            diff={{
              left_id: "r1",
              right_id: "r2",
              field_changes: [],
              key_fields: [],
              cdd_prop_diffs: [],
              cdd_readonly_props: [
                { key: "ro.board.api_level", left: "", right: "33" },
                { key: "ro.crypto.state", left: "", right: "encrypted" },
              ],
              cdd_props_left_present: false,
              cdd_props_right_present: true,
              drm_facts_added: [],
              drm_facts_removed: [],
              packages_added: [],
              packages_removed: [],
              packages_unchanged: 0,
              packages_same: [],
              features_added: [],
              features_removed: [],
              features_unchanged: 0,
              features_same: [],
            }}
            diffLoading={false}
            diffTotal={0}
            diffCounts={{ fields: 0, cdd: 0, packages: 0, features: 0, drm: 0 }}
            diffScope="cdd"
            setDiffScope={vi.fn()}
            diffFilter=""
            setDiffFilter={vi.fn()}
            changedOnly={false}
            onToggleChangedOnly={vi.fn()}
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
            onImportCtsBaseline={onImportCtsBaseline}
          />
        </ToastProvider>
      </TooltipProvider>,
    );

    const cddButton = screen.getByRole("button", {
      name: /CDD (Properties|属性)/i,
    });
    expect(cddButton.textContent).toMatch(/Uncompared|未比对/i);
    expect(
      container.querySelector(".selftest-cdd-coverage-strip"),
    ).toBeTruthy();
    expect(screen.getByText("ro.board.api_level")).toBeTruthy();
    expect(screen.getByText("ro.crypto.state")).toBeTruthy();
    expect(
      container.querySelectorAll(".selftest-cdd-missing-cell").length,
    ).toBe(2);

    fireEvent.click(
      screen.getByRole("button", { name: /Frozen only|仅看冻结项/i }),
    );
    expect(screen.getByText("ro.board.api_level")).toBeTruthy();
    expect(screen.queryByText("ro.crypto.state")).toBeNull();

    fireEvent.click(
      screen.getByRole("button", {
        name: /Import CTS baseline|导入 CTS 基线/i,
      }),
    );
    expect(onImportCtsBaseline).toHaveBeenCalledTimes(1);
  });

  it("renders LegacySectionNotice for missing Launcher layout and Hardware snapshot", () => {
    const { container } = render(
      <ToastProvider>
        <LauncherLayoutPanel
          layout={null}
          serial=""
          inspecting={false}
          onInspectLive={vi.fn()}
        />
        <HardwarePanel hardware={null} />
      </ToastProvider>,
    );

    expect(container.querySelectorAll(".selftest-legacy-notice").length).toBe(
      2,
    );
    expect(container.querySelectorAll(".selftest-legacy-badge").length).toBe(2);
  });

  it("appends near the scroll boundary and supports collapsing a fully expanded list", () => {
    let append = () => {};
    const disconnect = vi.fn();
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(
          callback: (entries: { isIntersecting: boolean }[]) => void,
        ) {
          append = () => callback([{ isIntersecting: true }]);
        }
        observe() {}
        disconnect = disconnect;
      },
    );
    try {
      const { container } = render(
        <ToastProvider>
          <FilterableMonoList
            items={Array.from({ length: 450 }, (_, index) => String(index))}
            filter=""
            onFilterChange={vi.fn()}
            placeholder="Filter"
            emptyText="Empty"
            panelId="panel-pkgs"
            tabId="tab-pkgs"
          />
        </ToastProvider>,
      );
      const count = () =>
        container.querySelectorAll(".selftest-mono-item").length;
      expect(count()).toBe(200);
      expect(screen.getByText("共 450 项")).toBeTruthy();
      expect(screen.queryByText(/加载更多/)).toBeNull();
      const staleAppend = append;
      act(() => append());
      expect(count()).toBe(400);
      expect(disconnect).toHaveBeenCalled();
      act(() => staleAppend());
      expect(count()).toBe(400);
      fireEvent.click(screen.getByText("显示全部"));
      expect(count()).toBe(450);
      fireEvent.click(screen.getByText("收起"));
      expect(count()).toBe(200);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("progressively slices FilterableMonoList by perfTier, expands on Show more/Show all, and filters smoothly", () => {
    const manyItems = Array.from(
      { length: 250 },
      (_, idx) => `com.example.pkg${String(idx).padStart(3, "0")}`,
    );

    const { unmount } = render(
      <ToastProvider>
        <FilterableMonoList
          items={manyItems}
          filter=""
          onFilterChange={vi.fn()}
          placeholder="Filter"
          emptyText="Empty"
          panelId="panel-pkgs"
          tabId="tab-pkgs"
        />
      </ToastProvider>,
    );
    expect(screen.getAllByRole("listitem")).toHaveLength(200);
    unmount();

    document.documentElement.dataset.perfTier = "low";
    try {
      const { rerender } = render(
        <ToastProvider>
          <FilterableMonoList
            items={manyItems}
            filter=""
            onFilterChange={vi.fn()}
            placeholder="Filter"
            emptyText="Empty"
            panelId="panel-pkgs"
            tabId="tab-pkgs"
          />
        </ToastProvider>,
      );

      expect(screen.getAllByRole("listitem")).toHaveLength(100);

      fireEvent.click(
        screen.getByRole("button", {
          name: /Show more|加载更多|selftest\.list\.showMore/i,
        }),
      );
      expect(screen.getAllByRole("listitem")).toHaveLength(200);

      fireEvent.click(
        screen.getByRole("button", {
          name: /Show all|显示全部|selftest\.list\.showAll/i,
        }),
      );
      expect(screen.getAllByRole("listitem")).toHaveLength(250);

      rerender(
        <ToastProvider>
          <FilterableMonoList
            items={manyItems}
            filter="pkg24"
            onFilterChange={vi.fn()}
            placeholder="Filter"
            emptyText="Empty"
            panelId="panel-pkgs"
            tabId="tab-pkgs"
          />
        </ToastProvider>,
      );
      expect(screen.getAllByRole("listitem")).toHaveLength(10);
    } finally {
      delete document.documentElement.dataset.perfTier;
    }
  });
});
