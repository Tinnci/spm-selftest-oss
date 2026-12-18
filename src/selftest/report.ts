import {
  gradeRank,
  identityContext,
  matchGrade,
  sameModel,
  type ModelIdentity,
} from "./model-identity";
import { t } from "../i18n";
import type {
  BackupArchiveSummary,
  SelfTestDiff,
  SelfTestRecord,
  SelfTestSummary,
} from "../api/self_test";

export function formatBackupImportMessage(res: BackupArchiveSummary): string {
  return res.overwritten > 0
    ? t("settings.backupImportedWithOverwrite", {
        imported: res.imported,
        overwritten: res.overwritten,
        skipped: res.skipped,
      })
    : t("settings.backupImported", {
        imported: res.imported,
        skipped: res.skipped,
      });
}

export const FIELD_ORDER = [
  "build",
  "incremental",
  "buildtype",
  "tags",
  "debuggable",
  "adb_secure",
  "selinux",
  "verified_boot",
  "flash_locked",
  "vbmeta_state",
  "verity_mode",
  "crypto_state",
  "crypto_type",
  "oem_unlock_allowed",
  "android",
  "sdk",
  "sdk_full",
  "firstapi",
  "board_api_level",
  "vintf_fcm",
  "abi_list",
  "page_size",
  "ab_update",
  "slot_suffix",
  "baseband",
  "gms",
  "clientid",
  "widevine_level",
  "widevine_source",
  "widevine_inferred_level",
  "patch",
  "vpatch",
  "bpatch",
  "mainline",
  "fingerprint",
  "vfingerprint",
  "baseos",
  "vendor_baseos",
  "vendor",
  "model",
  "device",
  "manufacturer",
  "hw_revision",
  "soc_vendor",
  "soc_model",
  "builddate",
] as const;

export type FieldKey = (typeof FIELD_ORDER)[number];

export const CDD_PROP_FIELD_FALLBACK: Partial<Record<FieldKey, string>> = {
  incremental: "ro.build.version.incremental",
  sdk_full: "ro.build.version.sdk_full",
  verity_mode: "ro.boot.veritymode",
  crypto_state: "ro.crypto.state",
  crypto_type: "ro.crypto.type",
  vintf_fcm: "cdd.vintf.target_fcm_level",
  abi_list: "ro.product.cpu.abilist",
  page_size: "cdd.memory.page_size",
  ab_update: "ro.build.ab_update",
  slot_suffix: "ro.boot.slot_suffix",
  clientid: "ro.com.google.clientidbase",
  mainline: "cdd.mainline.version",
  vendor_baseos: "ro.vendor.build.version.base_os",
  hw_revision: "ro.boot.hardware.revision",
};

export const OPTIONAL_EMPTY_FIELDS = new Set<string>([
  "incremental",
  "sdk_full",
  "vintf_fcm",
  "page_size",
  "slot_suffix",
  "mainline",
  "vendor_baseos",
  "hw_revision",
]);

export function formatPageSizeValue(raw: string): string {
  const bytes = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(bytes) || bytes <= 0 || bytes % 1024 !== 0) {
    return raw;
  }
  return `${bytes / 1024} KB (${bytes} B)`;
}

export function fieldLabel(key: string): string {
  return t(`selftest.field.${key}`, { defaultValue: key });
}

function code(value: string): string {
  return `\`${value.replace(/\|/g, "\\|").replace(/`/g, "\\`")}\``;
}

type BaselineTarget = {
  is_preflight?: boolean;
  preflight?: { metadata_ready?: boolean };
  id: string;
  serial: string;
  collected_at?: string;
  model_code?: string;
  model?: string;
  device?: string;
  soc_model?: string;
  base_os?: string;
  fingerprint?: string;
  fields?: Record<string, string>;
  cdd_props?: Record<string, string>;
};

export type SmartBaselineSource = "base_os" | "locked" | "previous" | "none";

export type SmartBaselineMatch = {
  id: string;
  source: SmartBaselineSource;
};

function cleanValue(value?: string | null): string {
  const trimmed = (value ?? "").trim();
  return trimmed && trimmed !== "(not set)" ? trimmed : "";
}

function targetBaseOs(target: BaselineTarget): string {
  return (
    cleanValue(target.base_os) ||
    cleanValue(target.fields?.base_os) ||
    cleanValue(target.fields?.baseos) ||
    cleanValue(target.cdd_props?.["ro.build.version.base_os"])
  );
}

function targetDevice(target: BaselineTarget): string {
  return (
    cleanValue(target.device) ||
    cleanValue(target.fields?.device) ||
    cleanValue(target.cdd_props?.["ro.product.device"])
  );
}

function targetIdentity(target: BaselineTarget): ModelIdentity {
  return {
    model: target.fields?.model ?? target.model,
    device: targetDevice(target),
    soc_model: target.fields?.soc_model ?? target.soc_model,
    model_code: target.model_code,
  };
}

function eligibleBaselineCandidate(
  target: BaselineTarget,
  candidate: SelfTestSummary,
): boolean {
  return !(
    candidate.id === target.id ||
    target.preflight?.metadata_ready === false ||
    (candidate.is_preflight &&
      !cleanValue(candidate.build) &&
      !cleanValue(candidate.fingerprint)) ||
    Boolean(candidate.is_preflight) !==
      Boolean(target.is_preflight || target.preflight)
  );
}

export function isSameModelRecord(
  target: BaselineTarget,
  candidate: SelfTestSummary,
): boolean {
  if (!eligibleBaselineCandidate(target, candidate)) return false;
  return sameModel(targetIdentity(target), candidate);
}

function rankBaseOsSummary(a: SelfTestSummary, b: SelfTestSummary): number {
  const lockDiff =
    Number(Boolean(b.locked_baseline)) - Number(Boolean(a.locked_baseline));
  if (lockDiff !== 0) return lockDiff;
  const userDiff =
    Number(cleanValue(b.build_type).toLowerCase() === "user") -
    Number(cleanValue(a.build_type).toLowerCase() === "user");
  if (userDiff !== 0) return userDiff;
  return b.collected_at.localeCompare(a.collected_at);
}

function rankBaseOsCandidate(
  a: { record: SelfTestSummary; rank: number },
  b: { record: SelfTestSummary; rank: number },
): number {
  const gradeDiff = b.rank - a.rank;
  if (gradeDiff !== 0) return gradeDiff;
  return rankBaseOsSummary(a.record, b.record);
}

function rankCandidateByGradeAndTime(
  a: { record: SelfTestSummary; rank: number },
  b: { record: SelfTestSummary; rank: number },
): number {
  const gradeDiff = b.rank - a.rank;
  if (gradeDiff !== 0) return gradeDiff;
  return b.record.collected_at.localeCompare(a.record.collected_at);
}

export function pickSmartBaselineWithSource(
  target: BaselineTarget | null,
  all: SelfTestSummary[],
): SmartBaselineMatch {
  if (!target || !all.length) return { id: "", source: "none" };
  const identity = targetIdentity(target);
  const eligible = all.filter((record) =>
    eligibleBaselineCandidate(target, record),
  );
  if (!eligible.length) return { id: "", source: "none" };
  const context = identityContext(identity, eligible);
  const scored = eligible
    .map((record) => ({
      record,
      rank: gradeRank[matchGrade(identity, record, context)],
    }))
    .filter((entry) => entry.rank > 0);
  if (!scored.length) return { id: "", source: "none" };

  const baseOs = targetBaseOs(target);
  if (baseOs) {
    const baseOsMatches = scored
      .filter((entry) => cleanValue(entry.record.fingerprint) === baseOs)
      .sort(rankBaseOsCandidate);
    if (baseOsMatches.length > 0) {
      return { id: baseOsMatches[0].record.id, source: "base_os" };
    }
  }

  const targetCollectedAt = cleanValue(target.collected_at);
  const locked = scored
    .filter(
      (entry) =>
        entry.record.locked_baseline &&
        (!targetCollectedAt || entry.record.collected_at <= targetCollectedAt),
    )
    .sort(rankCandidateByGradeAndTime);
  if (locked.length > 0) {
    return { id: locked[0].record.id, source: "locked" };
  }

  const earlier = targetCollectedAt
    ? scored
        .filter((entry) => entry.record.collected_at < targetCollectedAt)
        .sort(rankCandidateByGradeAndTime)
    : [];
  if (earlier.length > 0) {
    return { id: earlier[0].record.id, source: "previous" };
  }

  if (targetCollectedAt) return { id: "", source: "none" };
  const latestSameModel = [...scored].sort(rankCandidateByGradeAndTime);
  return { id: latestSameModel[0].record.id, source: "previous" };
}

export function pickSmartBaseline(
  target: BaselineTarget | null,
  all: SelfTestSummary[],
): string {
  return pickSmartBaselineWithSource(target, all).id;
}

export function findBaseOsPromotionCandidate(
  target: BaselineTarget | null,
  all: SelfTestSummary[],
  dismissedIds?: ReadonlySet<string>,
): SelfTestSummary | null {
  if (!target || !all.length) return null;
  const baseOs = targetBaseOs(target);
  if (!baseOs) return null;
  const identity = targetIdentity(target);
  const eligible = all.filter((record) =>
    eligibleBaselineCandidate(target, record),
  );
  if (!eligible.length) return null;
  const context = identityContext(identity, eligible);
  const matches = eligible
    .map((record) => ({
      record,
      rank: gradeRank[matchGrade(identity, record, context)],
    }))
    .filter(
      (entry) =>
        entry.rank > 0 && cleanValue(entry.record.fingerprint) === baseOs,
    )
    .sort(rankBaseOsCandidate);
  if (!matches.length) return null;
  if (matches.some((entry) => entry.record.locked_baseline)) return null;
  const candidate = matches[0].record;
  if (dismissedIds?.has(candidate.id)) return null;
  return candidate;
}

export function collectBaseOsReferencedIds(
  all: SelfTestSummary[],
): Set<string> {
  const referenced = new Set<string>();
  for (const record of all) {
    const baseOs = cleanValue(record.base_os);
    if (!baseOs) continue;
    const identity = targetIdentity(record);
    const eligible = all.filter((candidate) =>
      eligibleBaselineCandidate(record, candidate),
    );
    if (!eligible.length) continue;
    const context = identityContext(identity, eligible);
    const matches = eligible
      .map((candidate) => ({
        record: candidate,
        rank: gradeRank[matchGrade(identity, candidate, context)],
      }))
      .filter(
        (entry) =>
          entry.rank > 0 && cleanValue(entry.record.fingerprint) === baseOs,
      )
      .sort(rankBaseOsCandidate);
    if (matches.length > 0) {
      referenced.add(matches[0].record.id);
    }
  }
  return referenced;
}

export function recordMarkdown(record: SelfTestRecord): string {
  const header = `# ${record.fields.model ?? ""} · ${record.fields.build ?? ""}`;
  const meta = [
    `- Serial: \`${record.serial}\``,
    `- Collected: ${record.collected_at}`,
    `- Project code/OTA: ${record.model_code || "-"} / ${record.ota_version || "-"}`,
    `- Verdict: ${t(`selftest.verdict.${record.verdict}`)}`,
    ...(record.note ? [`- Note: ${record.note}`] : []),
  ];
  const table = [
    "| Field | Value |",
    "| --- | --- |",
    ...FIELD_ORDER.map((key) => {
      const value = record.fields[key] ?? "(not set)";
      return `| ${fieldLabel(key)} | ${code(value)} |`;
    }),
  ];
  const sections = [header, "", ...meta, "", ...table];
  if (record.preflight) {
    const p = record.preflight;
    sections.push(
      "",
      `## ${t("selftest.pf.mode")} · ${p.platform_hint}`,
      code(p.source_path),
      ...p.deliverables.map(
        (d) =>
          `- ${t("selftest.pf.role." + d.role)} [${t("selftest.pf." + d.status)}] ${code(d.file_name || "—")} (${d.size_bytes} B)`,
      ),
      ...p.checks.map(
        (c) =>
          `- [${c.level}] ${t("selftest.check." + c.code, { ...c.params, ...(c.params.role ? { role: t("selftest.pf.role." + c.params.role) } : {}) })}`,
      ),
    );
  }
  if (record.launcher_layout) {
    const layout = record.launcher_layout;
    sections.push(
      "",
      "## Launcher Layout",
      `- Launcher: ${layout.default_launcher || layout.launcher_package || "-"}`,
      `- Grid: ${layout.grid_columns}x${layout.grid_rows} (hotseat ${layout.hotseat_count})`,
      `- Display: ${layout.display_size || "-"} @ ${layout.display_density || "-"}dpi`,
    );
    const byScreen = new Map<number, string[]>();
    for (const item of layout.items) {
      if (item.container !== "workspace") continue;
      const list = byScreen.get(item.screen) ?? [];
      const label =
        item.title || item.package || item.component || `#${item.id}`;
      list.push(
        `${label} (${item.cell_x},${item.cell_y} ${item.span_x}x${item.span_y})`,
      );
      byScreen.set(item.screen, list);
    }
    for (const [screen, items] of [...byScreen.entries()].sort(
      (a, b) => a[0] - b[0],
    )) {
      sections.push(`- Screen ${screen + 1}: ${items.join(", ")}`);
    }
  }
  return sections.join("\n");
}

export function diffMarkdown(
  target: SelfTestRecord,
  diff: SelfTestDiff,
  records: SelfTestSummary[],
): string {
  const base = records.find((record) => record.id === diff.left_id);
  const lines = [
    `# ${t("selftest.md.diffTitle", {
      left: base?.build ?? diff.left_id,
      right: target.fields.build ?? diff.right_id,
    })}`,
    `- ${t("selftest.md.base")}: ${base?.model_code || base?.model || ""} ${base?.ota_version || ""} (${diff.left_id})`,
    `- ${t("selftest.md.target")}: ${target.model_code || target.fields.model || ""} ${target.ota_version || ""} (${diff.right_id})`,
    "",
  ];

  if (diff.field_changes.length) {
    lines.push(
      `## ${t("selftest.md.fields")}`,
      `| ${t("selftest.md.field")} | ${t("selftest.md.baseColumn")} | ${t("selftest.md.targetColumn")} |`,
      "| --- | --- | --- |",
    );
    for (const change of diff.field_changes) {
      lines.push(
        `| ${fieldLabel(change.key)} | ${code(change.left)} | ${code(change.right)} |`,
      );
    }
    lines.push("");
  }

  if (diff.drm_facts_added.length || diff.drm_facts_removed.length) {
    lines.push(`## ${t("selftest.md.drm")}`);
    for (const item of diff.drm_facts_added) lines.push(`- + ${item}`);
    for (const item of diff.drm_facts_removed) lines.push(`- - ${item}`);
    lines.push("");
  }

  if (diff.packages_added.length || diff.packages_removed.length) {
    lines.push(
      `## ${t("selftest.md.packages", {
        added: diff.packages_added.length,
        removed: diff.packages_removed.length,
      })}`,
    );
    for (const item of diff.packages_added) lines.push(`- + ${item}`);
    for (const item of diff.packages_removed) lines.push(`- - ${item}`);
    lines.push("");
  }

  if (diff.features_added.length || diff.features_removed.length) {
    lines.push(
      `## ${t("selftest.md.features", {
        added: diff.features_added.length,
        removed: diff.features_removed.length,
      })}`,
    );
    for (const item of diff.features_added) lines.push(`- + ${item}`);
    for (const item of diff.features_removed) lines.push(`- - ${item}`);
  }

  return lines.join("\n");
}
