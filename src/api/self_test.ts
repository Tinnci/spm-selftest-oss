import { listen } from "@tauri-apps/api/event";
import { call, desktop } from "./transport";
import type { Language } from "../i18n";

export const SELF_TEST_PLUGIN_NAME = "spm-selftest";

export const CURRENT_CHECK_RULES_VERSION = 2;

export const SELF_TEST_COMMANDS = [
  "self_test_env",
  "self_test_run",
  "self_test_preflight",
  "self_test_prescan_release",
  "self_test_pick_release",
  "self_test_release_directory",
  "self_test_validate_release_source",
  "self_test_set_release_directory",
  "self_test_cancel_preflight",
  "self_test_list",
  "self_test_launcher_layout",
  "self_test_overlay_lookup",
  "self_test_get",
  "self_test_update_meta",
  "self_test_set_baseline_lock",
  "self_test_set_compliance_baseline",
  "self_test_set_mada_lock_scope",
  "self_test_rename",
  "self_test_recheck",
  "self_test_preview_recheck",
  "self_test_preview_recheck_outdated",
  "self_test_recheck_outdated",
  "self_test_delete",
  "self_test_review_plan",
  "self_test_review_save",
  "self_test_review_status",
  "self_test_diff",
  "self_test_export_file",
  "self_test_storage",
  "self_test_adb_restart",
  "self_test_backup_export",
  "self_test_backup_import",
  "self_test_import_cts_device_info",
  "self_test_wait_device",
] as const;

export type SelfTestCommand = (typeof SELF_TEST_COMMANDS)[number];

export interface DeviceTopologyEvent {
  comPorts: number[];
  adbDevices: string[];
  fastbootSerials: string[];
  timestampMs: number;
}

export interface SelfTestTransportHooks {
  onStart?: (command: string) => void;
  onEnd?: (command: string) => void;
}

export interface SelfTestTransport {
  invoke<T>(command: string, args?: Record<string, unknown>): Promise<T>;
  isDesktop: () => boolean;
  listenDeviceTopology?: (
    cb: (event: DeviceTopologyEvent) => void,
  ) => Promise<() => void>;
}

export function createTauriPluginTransport(
  pluginName = SELF_TEST_PLUGIN_NAME,
  hooks?: SelfTestTransportHooks,
  options?: {
    invokeFn?: <T>(
      command: string,
      args?: Record<string, unknown>,
    ) => Promise<T>;
    isDesktop?: () => boolean;
    listenDeviceTopology?: SelfTestTransport["listenDeviceTopology"];
  },
): SelfTestTransport {
  const invokeFn = options?.invokeFn ?? call;
  const isDesktopFn = options?.isDesktop ?? desktop;
  const listenTopology =
    options?.listenDeviceTopology ??
    (async (cb: (event: DeviceTopologyEvent) => void) => {
      return listen<DeviceTopologyEvent>("device-topology-changed", (event) => {
        cb(event.payload);
      });
    });

  return {
    invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
      const fullCommand = `plugin:${pluginName}|${command}`;
      hooks?.onStart?.(command);
      return invokeFn<T>(fullCommand, args).then(
        (result) => {
          hooks?.onEnd?.(command);
          return result;
        },
        (error) => {
          hooks?.onEnd?.(command);
          throw error;
        },
      );
    },
    isDesktop: () => isDesktopFn(),
    listenDeviceTopology: listenTopology,
  };
}

export type AdbDevice = {
  serial: string;
  state: string;
  model: string;
  product: string;
  device: string;
};

export type SelfTestEnv = {
  adb_found: boolean;
  adb_on_path?: boolean;
  adb_path: string;
  adb_version: string;
  devices: AdbDevice[];
  error: string | null;
};

export type DrmSection = {
  name: string;
  lines: string[];
};

export type LauncherItem = {
  id: string;
  container: string;
  folder_id?: string | null;
  screen: number;
  cell_x: number;
  cell_y: number;
  span_x: number;
  span_y: number;
  rank?: number;
  item_type: string;
  title: string;
  package: string;
  component: string;
};

export type LauncherLayout = {
  collected_at: string;
  default_launcher: string;
  launcher_package: string;
  display_size: string;
  display_density: string;
  grid_columns: number;
  grid_rows: number;
  hotseat_count: number;
  source: string;
  items: LauncherItem[];
  notes: string[];
  overlay_resources?: Record<string, string>;
};

export type PrescanCandidate = {
  file_name: string;
  size_bytes: number;
};

export type PrescanDeliverable = {
  role: string;
  requirement: "required" | "by_platform" | "optional";
  candidates: PrescanCandidate[];
};

export type ReleasePrescan = {
  source_path: string;
  source_kind: "directory" | "target_files_zip";
  platform_hint: string;
  deliverables: PrescanDeliverable[];
  has_vendor_boot: boolean;
};

export type PreflightProgressEvent = {
  role: string;
  status: "checking" | "ok" | "corrupt" | "missing" | "optional_missing";
  fileName: string;
  detail: string;
  completed: number;
  total: number;
  percent: number;
  runId?: string | null;
};

export type MadaLockScope = "" | "unknown" | "applicable" | "not_applicable";
export type SelfTestVerdict = "pending" | "pass" | "fail";
export type CheckLevel = "pass" | "warn" | "error";
export type CheckStatus = "pass" | "warn" | "error" | "unknown";
export type TestType = "" | "IR" | "MR" | "SMR" | "LR";
export type ExportEncoding = "bom" | "utf8" | "gbk";

export type SelfTestCheck = {
  level: CheckLevel;
  code: string;
  params: Record<string, string>;
};

export type ReviewDecision = {
  state: string;
  note: string;
  at: string;
  by: string;
};

export type ReviewLedger = {
  version: number;
  reviewer: string;
  updated_at: string;
  fingerprint: string;
  baseline_id: string;
  decisions: Record<string, ReviewDecision>;
};

export type ArtifactRef = {
  path: string;
  sha256: string;
  note: string;
  checked: boolean;
};

export type Artifacts = {
  vendor_boot_debug: ArtifactRef;
};

export type ReviewItem = {
  id: string;
  group: string;
  level: string;
  code: string;
  params: Record<string, string>;
  values: Record<string, string>;
  required: boolean;
  can_waive: boolean;
  state: "pending" | "confirmed" | "waived" | "stale" | string;
  note: string;
};

export type ReviewCounts = {
  total: number;
  required: number;
  confirmed: number;
  waived: number;
  pending: number;
  stale: number;
};

export type ReviewPlan = {
  record_id: string;
  baseline_id: string;
  fingerprint: string;
  rule_version: string;
  stale: boolean;
  ready: boolean;
  reviewer: string;
  updated_at: string;
  vendor_boot_required: boolean;
  vendor_boot_backup_recommended: boolean;
  artifacts: Artifacts;
  items: ReviewItem[];
  counts: ReviewCounts;
};

export type ReviewStatusSummary = {
  record_id: string;
  ready: boolean;
  state: "ready" | "pending" | "stale" | "blocked" | string;
  pending: number;
  stale: boolean;
  counts: ReviewCounts;
};

export type HardwareSnapshot = {
  capture_ms?: Record<string, number>;
  active: Record<string, { source: string; status: string; values: string[] }>;
  inventory: Record<string, string[]>;
  inventory_sources: Record<string, Record<string, string>>;
  mmi: Record<string, string>;
  mmi_status: string;
  issues: string[];
};

export type PreflightInput = Omit<
  SelfTestRunInput,
  "serial" | "adbPath" | "tags"
> & {
  path: string;
  targetFile?: string;
  baselineId?: string;
  verifyIntegrity?: boolean;
};
export type PreflightEvidence = {
  source_path: string;
  source_kind: "directory" | "target_files_zip";
  platform_hint: string;
  metadata_ready: boolean;
  checks: SelfTestCheck[];
  deliverables: {
    role: string;
    status: "ok" | "missing" | "corrupt";
    file_name: string;
    size_bytes: number;
    zip_entries?: number;
    detail: string;
  }[];
};
export type SelfTestCollectStep =
  | "scan"
  | "metadata"
  | "verify"
  | "properties"
  | "packages"
  | "drm"
  | "launcher_cdd"
  | "hardware"
  | "evaluate_save"
  | "done";

export type SelfTestCollectProgress = {
  step: SelfTestCollectStep;
  stepIndex: number;
  stepTotal: number;
  percent: number;
  elapsedMs: number;
  detail?: string | null;
  runId?: string | null;
};

export type SelfTestRecord = {
  preflight?: PreflightEvidence;
  id: string;
  collected_at: string;
  name: string;
  serial: string;
  adb_path: string;
  adb_version: string;
  note: string;
  test_type: TestType;
  tags: string[];
  model_code: string;
  ota_version: string;
  verdict: SelfTestVerdict;
  baseline_id: string;
  evaluation_mode?: string;
  mada_lock_scope?: MadaLockScope;
  build_date_utc?: number | null;
  locked_baseline?: boolean;
  patch_reference: string;
  patch_valid_days: number;
  rules_version?: number;
  checks: SelfTestCheck[];
  fields: Record<string, string>;
  cdd_props?: Record<string, string>;
  drm_facts: string[];
  drm_sections: DrmSection[];
  packages: string[];
  features: string[];
  launcher_layout?: LauncherLayout | null;
  hardware?: HardwareSnapshot | null;
  review?: ReviewLedger;
  artifacts?: Artifacts;
};

export type SelfTestSummary = {
  rules_frozen?: boolean;
  is_preflight?: boolean;
  id: string;
  collected_at: string;
  name: string;
  serial: string;
  note: string;
  test_type: TestType;
  tags: string[];
  model_code: string;
  ota_version: string;
  verdict: SelfTestVerdict;
  check_status: CheckStatus;
  check_errors: number;
  check_warnings: number;
  rules_version?: number;
  baseline_id: string;
  evaluation_mode?: string;
  locked_baseline?: boolean;
  patch_reference: string;
  patch_valid_days: number;
  model: string;
  build: string;
  android: string;
  gms: string;
  patch: string;
  package_count: number;
  feature_count: number;
  review_status?: string;
  review_pending?: number;
  reviewer?: string;
  reviewed_at?: string;
  vendor_boot_debug?: string;
  soc_vendor?: string;
  soc_model?: string;
  fingerprint?: string;
  base_os?: string;
  device?: string;
  build_type?: string;
};

export type OutdatedRecordPreview = {
  id: string;
  name: string;
  model: string;
  build: string;
  old_rules_version: number;
  old_status: CheckStatus;
  old_errors: number;
  old_warnings: number;
  new_status: CheckStatus;
  new_errors: number;
  new_warnings: number;
  changed: boolean;
};

export type PreviewOutdatedResult = {
  items: OutdatedRecordPreview[];
  skipped_frozen: number;
  current_rules_version: number;
};

export type RecheckOutdatedResult = {
  updated_ids: string[];
  failed_ids?: string[];
  skipped_frozen: number;
  current_rules_version: number;
};

export type SelfTestDiff = {
  mixed_sources?: boolean;
  left_id: string;
  right_id: string;
  field_changes: { key: string; left: string; right: string }[];
  newly_tracked_fields?: { key: string; left: string; right: string }[];
  key_fields: { key: string; left: string; right: string }[];
  launcher_overlay_diffs?: { key: string; left: string; right: string }[];
  newly_tracked_overlays?: { key: string; left: string; right: string }[];
  cdd_prop_diffs?: { key: string; left: string; right: string }[];
  cdd_readonly_props?: { key: string; left: string; right: string }[];
  cdd_props_left_present?: boolean;
  cdd_props_right_present?: boolean;
  drm_facts_added: string[];
  drm_facts_removed: string[];
  packages_added: string[];
  packages_removed: string[];
  packages_unchanged: number;
  packages_same: string[];
  features_added: string[];
  features_removed: string[];
  features_unchanged: number;
  features_same: string[];
};

export type SelfTestExportFormat =
  "markdown" | "json" | "csv" | "txt4" | "xlsx";
export type DrmColumn = "section" | "content";
export type XlsxOptions = {
  filename: string;
  sheetNames: [string, string, string, string];
  fields: string[];
  drmColumns: DrmColumn[];
};

export type SelfTestRunInput = {
  adbPath?: string;
  serial: string;
  note?: string;
  name?: string;
  testType?: TestType;
  tags?: string[];
  modelCode?: string;
  otaVersion?: string;
  patchReference?: string;
  patchValidDays?: number;
};

export type RecordMetaPatch = {
  id: string;
  note: string;
  name: string;
  testType: TestType;
  tags: string[];
  modelCode: string;
  otaVersion: string;
  verdict: SelfTestVerdict;
  patchReference: string;
  patchValidDays: number;
  baselineId?: string | null;
  evaluationMode?: string | null;
};

export type SelfTestReviewSaveInput = {
  id: string;
  baselineId?: string | null;
  fingerprint: string;
  decisions: Record<string, ReviewDecision>;
  artifacts: Artifacts;
};

export interface BackupArchiveSummary {
  path: string;
  records: number;
  blobs: number;
  reviews: number;
  imported: number;
  skipped: number;
  overwritten: number;
}

export function createSelfTestClient(transport: SelfTestTransport) {
  function invoke<T>(command: SelfTestCommand, args?: Record<string, unknown>) {
    return transport.invoke<T>(command, args);
  }

  return {
    transport,
    env(adbPath?: string): Promise<SelfTestEnv> {
      return invoke<SelfTestEnv>("self_test_env", {
        adbPath: adbPath?.trim() || null,
      });
    },
    preflight(input: PreflightInput, runId?: string) {
      return invoke<SelfTestRecord>(
        "self_test_preflight",
        runId ? { input, runId } : { input },
      );
    },
    prescanRelease(path: string) {
      return invoke<ReleasePrescan>("self_test_prescan_release", { path });
    },
    pickRelease(directory: boolean) {
      return invoke<string | null>("self_test_pick_release", { directory });
    },
    releaseDirectory() {
      return invoke<string | null>("self_test_release_directory", {});
    },
    validateReleaseSource(path: string) {
      return invoke<void>("self_test_validate_release_source", { path });
    },
    setReleaseDirectory(path: string | null) {
      return invoke<string | null>("self_test_set_release_directory", { path });
    },
    cancelPreflight() {
      return invoke<void>("self_test_cancel_preflight", {});
    },
    run(input: SelfTestRunInput): Promise<SelfTestRecord> {
      return invoke<SelfTestRecord>("self_test_run", {
        adbPath: input.adbPath?.trim() || null,
        serial: input.serial,
        note: input.note?.trim() || null,
        name: input.name?.trim() || null,
        testType: input.testType || null,
        tags: input.tags ?? [],
        modelCode: input.modelCode?.trim() || null,
        otaVersion: input.otaVersion?.trim() || null,
        patchReference: input.patchReference || null,
        patchValidDays: input.patchValidDays ?? null,
      });
    },
    list(): Promise<SelfTestSummary[]> {
      return invoke<SelfTestSummary[]>("self_test_list", {});
    },
    launcherLayout(serial: string, adbPath?: string): Promise<LauncherLayout> {
      return invoke<LauncherLayout>("self_test_launcher_layout", {
        adbPath: adbPath?.trim() || null,
        serial,
      });
    },
    overlayLookup(
      serial: string,
      packageName: string,
      resource: string,
    ): Promise<string> {
      return invoke<string>("self_test_overlay_lookup", {
        serial,
        package: packageName,
        resource,
      });
    },
    get(id: string): Promise<SelfTestRecord> {
      return invoke<SelfTestRecord>("self_test_get", { id });
    },
    updateMeta(input: RecordMetaPatch): Promise<SelfTestRecord> {
      return invoke<SelfTestRecord>("self_test_update_meta", {
        id: input.id,
        note: input.note,
        name: input.name,
        testType: input.testType,
        tags: input.tags,
        modelCode: input.modelCode,
        otaVersion: input.otaVersion,
        verdict: input.verdict,
        patchReference: input.patchReference,
        patchValidDays: input.patchValidDays,
        baselineId: input.baselineId ?? null,
        ...(input.evaluationMode !== undefined
          ? { evaluationMode: input.evaluationMode }
          : {}),
      });
    },
    setBaselineLock(id: string, locked: boolean): Promise<SelfTestRecord> {
      return invoke<SelfTestRecord>("self_test_set_baseline_lock", {
        id,
        locked,
      });
    },
    setComplianceBaseline(
      id: string,
      baselineId: string | null,
    ): Promise<SelfTestRecord> {
      return invoke<SelfTestRecord>("self_test_set_compliance_baseline", {
        id,
        baselineId,
      });
    },
    setMadaLockScope(
      id: string,
      scope: MadaLockScope,
      applyToModel = true,
    ): Promise<SelfTestRecord> {
      return invoke<SelfTestRecord>("self_test_set_mada_lock_scope", {
        id,
        scope,
        applyToModel,
      });
    },
    rename(id: string, name: string): Promise<SelfTestRecord> {
      return invoke<SelfTestRecord>("self_test_rename", { id, name });
    },
    recheck(id: string, baselineId?: string | null): Promise<SelfTestRecord> {
      return invoke<SelfTestRecord>("self_test_recheck", {
        id,
        baselineId: baselineId ?? null,
      });
    },
    previewRecheck(
      id: string,
      baselineId?: string | null,
    ): Promise<SelfTestCheck[]> {
      return invoke<SelfTestCheck[]>("self_test_preview_recheck", {
        id,
        baselineId: baselineId ?? null,
      });
    },
    previewRecheckOutdated(): Promise<PreviewOutdatedResult> {
      return invoke<PreviewOutdatedResult>(
        "self_test_preview_recheck_outdated",
      );
    },
    recheckOutdated(): Promise<RecheckOutdatedResult> {
      return invoke<RecheckOutdatedResult>("self_test_recheck_outdated");
    },
    delete(id: string): Promise<void> {
      return invoke<void>("self_test_delete", { id });
    },
    reviewPlan(id: string, baselineId?: string | null): Promise<ReviewPlan> {
      return invoke<ReviewPlan>("self_test_review_plan", {
        id,
        baselineId: baselineId?.trim() || null,
      });
    },
    reviewSave(input: SelfTestReviewSaveInput): Promise<SelfTestRecord> {
      return invoke<SelfTestRecord>("self_test_review_save", {
        id: input.id,
        baselineId: input.baselineId?.trim() || null,
        fingerprint: input.fingerprint,
        decisions: input.decisions,
        artifacts: input.artifacts,
      });
    },
    reviewStatus(ids: string[]): Promise<ReviewStatusSummary[]> {
      return invoke<ReviewStatusSummary[]>("self_test_review_status", { ids });
    },
    diff(leftId: string, rightId: string): Promise<SelfTestDiff> {
      return invoke<SelfTestDiff>("self_test_diff", {
        leftId,
        rightId,
      });
    },
    exportFile(
      id: string,
      format: SelfTestExportFormat,
      language: Language,
      encoding: ExportEncoding = "bom",
      xlsxOptions?: XlsxOptions,
      ids?: string[],
    ): Promise<string | null> {
      return invoke<string | null>("self_test_export_file", {
        id,
        format,
        locale: language,
        encoding,
        ...(xlsxOptions ? { xlsxOptions } : {}),
        ...(ids?.length ? { ids } : {}),
      });
    },
    storage(): Promise<string> {
      return invoke<string>("self_test_storage", {});
    },
    adbRestart(adbPath?: string): Promise<SelfTestEnv> {
      return invoke<SelfTestEnv>("self_test_adb_restart", {
        adbPath: adbPath?.trim() || null,
      });
    },
    backupExport(language: Language): Promise<BackupArchiveSummary | null> {
      return invoke<BackupArchiveSummary | null>("self_test_backup_export", {
        locale: language,
      });
    },
    backupImport(
      language: Language,
      overwrite = false,
      path?: string,
    ): Promise<BackupArchiveSummary | null> {
      return invoke<BackupArchiveSummary | null>("self_test_backup_import", {
        locale: language,
        overwrite,
        ...(path ? { path } : {}),
      });
    },
    importCtsDeviceInfo(
      language: Language,
      options?: {
        path?: string;
        name?: string;
        modelCode?: string;
        testType?: TestType;
      },
    ): Promise<SelfTestRecord | null> {
      return invoke<SelfTestRecord | null>("self_test_import_cts_device_info", {
        locale: language,
        ...(options?.path ? { path: options.path } : {}),
        ...(options?.name ? { name: options.name } : {}),
        ...(options?.modelCode ? { modelCode: options.modelCode } : {}),
        ...(options?.testType ? { testType: options.testType } : {}),
      });
    },
    waitDevice(
      adbPath: string | undefined,
      serial: string,
      timeoutSecs = 30,
    ): Promise<SelfTestEnv> {
      return invoke<SelfTestEnv>("self_test_wait_device", {
        adbPath: adbPath?.trim() || null,
        serial,
        timeoutSecs,
      });
    },
  };
}

export type SelfTestClient = ReturnType<typeof createSelfTestClient>;

const defaultClient = createSelfTestClient(createTauriPluginTransport());

export function selfTestEnv(adbPath?: string): Promise<SelfTestEnv> {
  return defaultClient.env(adbPath);
}

export function selfTestPreflight(input: PreflightInput, runId?: string) {
  return defaultClient.preflight(input, runId);
}
export function selfTestPrescanRelease(path: string) {
  return defaultClient.prescanRelease(path);
}
export function selfTestPickRelease(directory: boolean) {
  return defaultClient.pickRelease(directory);
}
export function selfTestReleaseDirectory() {
  return defaultClient.releaseDirectory();
}
export function selfTestValidateReleaseSource(path: string) {
  return defaultClient.validateReleaseSource(path);
}
export function selfTestSetReleaseDirectory(path: string | null) {
  return defaultClient.setReleaseDirectory(path);
}
export function selfTestCancelPreflight() {
  return defaultClient.cancelPreflight();
}

export function selfTestRun(input: SelfTestRunInput): Promise<SelfTestRecord> {
  return defaultClient.run(input);
}

export function selfTestList(): Promise<SelfTestSummary[]> {
  return defaultClient.list();
}

export function selfTestLauncherLayout(
  serial: string,
  adbPath?: string,
): Promise<LauncherLayout> {
  return defaultClient.launcherLayout(serial, adbPath);
}

export function selfTestOverlayLookup(
  serial: string,
  packageName: string,
  resource: string,
): Promise<string> {
  return defaultClient.overlayLookup(serial, packageName, resource);
}

export function selfTestGet(id: string): Promise<SelfTestRecord> {
  return defaultClient.get(id);
}

export function selfTestUpdateMeta(
  input: RecordMetaPatch,
): Promise<SelfTestRecord> {
  return defaultClient.updateMeta(input);
}

export function selfTestSetBaselineLock(
  id: string,
  locked: boolean,
): Promise<SelfTestRecord> {
  return defaultClient.setBaselineLock(id, locked);
}

export function selfTestSetComplianceBaseline(
  id: string,
  baselineId: string | null,
): Promise<SelfTestRecord> {
  return defaultClient.setComplianceBaseline(id, baselineId);
}

export function selfTestSetMadaLockScope(
  id: string,
  scope: MadaLockScope,
  applyToModel = true,
): Promise<SelfTestRecord> {
  return defaultClient.setMadaLockScope(id, scope, applyToModel);
}

export function selfTestRename(
  id: string,
  name: string,
): Promise<SelfTestRecord> {
  return defaultClient.rename(id, name);
}

export function selfTestRecheck(
  id: string,
  baselineId?: string | null,
): Promise<SelfTestRecord> {
  return defaultClient.recheck(id, baselineId);
}

export function selfTestPreviewRecheck(
  id: string,
  baselineId?: string | null,
): Promise<SelfTestCheck[]> {
  return defaultClient.previewRecheck(id, baselineId);
}

export function selfTestPreviewRecheckOutdated(): Promise<PreviewOutdatedResult> {
  return defaultClient.previewRecheckOutdated();
}

export function selfTestRecheckOutdated(): Promise<RecheckOutdatedResult> {
  return defaultClient.recheckOutdated();
}

export function selfTestDelete(id: string): Promise<void> {
  return defaultClient.delete(id);
}

export function selfTestReviewPlan(
  id: string,
  baselineId?: string | null,
): Promise<ReviewPlan> {
  return defaultClient.reviewPlan(id, baselineId);
}

export function selfTestReviewSave(
  input: SelfTestReviewSaveInput,
): Promise<SelfTestRecord> {
  return defaultClient.reviewSave(input);
}

export function selfTestReviewStatus(
  ids: string[],
): Promise<ReviewStatusSummary[]> {
  return defaultClient.reviewStatus(ids);
}

export function selfTestDiff(
  leftId: string,
  rightId: string,
): Promise<SelfTestDiff> {
  return defaultClient.diff(leftId, rightId);
}

export function selfTestExportFile(
  id: string,
  format: SelfTestExportFormat,
  language: Language,
  encoding: ExportEncoding = "bom",
  xlsxOptions?: XlsxOptions,
  ids?: string[],
): Promise<string | null> {
  return defaultClient.exportFile(
    id,
    format,
    language,
    encoding,
    xlsxOptions,
    ids,
  );
}

export function selfTestStorage(): Promise<string> {
  return defaultClient.storage();
}

export function selfTestAdbRestart(adbPath?: string): Promise<SelfTestEnv> {
  return defaultClient.adbRestart(adbPath);
}

export function exportSelfTestBackup(
  language: Language,
): Promise<BackupArchiveSummary | null> {
  return defaultClient.backupExport(language);
}

export function importSelfTestBackup(
  language: Language,
  overwrite = false,
  path?: string,
): Promise<BackupArchiveSummary | null> {
  return defaultClient.backupImport(language, overwrite, path);
}

export function importCtsDeviceInfo(
  language: Language,
  options?: {
    path?: string;
    name?: string;
    modelCode?: string;
    testType?: TestType;
  },
): Promise<SelfTestRecord | null> {
  return defaultClient.importCtsDeviceInfo(language, options);
}

export function selfTestWaitDevice(
  adbPath: string | undefined,
  serial: string,
  timeoutSecs = 30,
): Promise<SelfTestEnv> {
  return defaultClient.waitDevice(adbPath, serial, timeoutSecs);
}
