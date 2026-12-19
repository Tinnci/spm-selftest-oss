import { patchCountdown } from "@/selftest/date";
import { useEffect, useRef, type RefObject } from "react";
import { ChevronDown, Lock, Redo2, Undo2, Unlock } from "lucide-react";
import { useTranslation } from "react-i18next";
import type {
  MadaLockScope,
  SelfTestRecord,
  SelfTestSummary,
  SelfTestVerdict,
  TestType,
} from "@/api/self_test";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { TEST_TYPES } from "@/selftest/constants";
import { ProjectAssociation } from "./project-association";
import { deviceIdentity } from "@/selftest/model-identity";
import { Field } from "./field";

export function RecordMetaForm({
  detail,
  records = [],
  nameInputRef,
  testTypeSelectRef,
  testTypeHighlighted = false,
  metaOpen,
  setMetaOpen,
  metaDirty,
  savingMeta,
  editName,
  setEditName,
  editTestType,
  setEditTestType,
  editVerdict,
  setEditVerdict,
  editTags,
  setEditTags,
  editPatchReference,
  setEditPatchReference,
  editModelCode,
  setEditModelCode,
  editOtaVersion,
  setEditOtaVersion,
  editNote,
  setEditNote,
  onResetMeta,
  onSaveMeta,
  canUndo = false,
  canRedo = false,
  onUndoMeta,
  onRedoMeta,
  lockedBaseline = false,
  onRequestUnlock,
  updatingMadaScope = false,
  onSetMadaLockScope,
}: {
  detail: SelfTestRecord;
  records?: SelfTestSummary[];
  nameInputRef: RefObject<HTMLInputElement | null>;
  testTypeSelectRef?: RefObject<HTMLSelectElement | null>;
  testTypeHighlighted?: boolean;
  metaOpen: boolean;
  setMetaOpen: (next: boolean | ((open: boolean) => boolean)) => void;
  metaDirty: boolean;
  savingMeta: boolean;
  editName: string;
  setEditName: (value: string) => void;
  editTestType: TestType;
  setEditTestType: (value: TestType) => void;
  editVerdict: SelfTestVerdict;
  setEditVerdict: (value: SelfTestVerdict) => void;
  editTags: string;
  setEditTags: (value: string) => void;
  editPatchReference: string;
  setEditPatchReference: (value: string) => void;
  editModelCode: string;
  setEditModelCode: (value: string) => void;
  editOtaVersion: string;
  setEditOtaVersion: (value: string) => void;
  editNote: string;
  setEditNote: (value: string) => void;
  onResetMeta: () => void;
  onSaveMeta: () => void;
  canUndo?: boolean;
  canRedo?: boolean;
  onUndoMeta?: () => void;
  onRedoMeta?: () => void;
  lockedBaseline?: boolean;
  onRequestUnlock?: () => void;
  updatingMadaScope?: boolean;
  onSetMadaLockScope?: (scope: MadaLockScope) => void;
}) {
  const { t } = useTranslation();
  const fieldsetRef = useRef<HTMLFieldSetElement>(null);

  useEffect(() => {
    if (
      !metaOpen ||
      lockedBaseline ||
      savingMeta ||
      (!onUndoMeta && !onRedoMeta)
    ) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      const meta = event.metaKey || event.ctrlKey;
      if (!meta || event.altKey) return;
      const target = event.target as Node | null;
      if (!target || !fieldsetRef.current?.contains(target)) return;
      const element = target instanceof Element ? target : null;
      const tag = element?.tagName ?? "";
      if (
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        (element instanceof HTMLElement && element.isContentEditable)
      ) {
        return;
      }
      const key = event.key.toLowerCase();
      if (key === "z" && !event.shiftKey && onUndoMeta && canUndo) {
        event.preventDefault();
        onUndoMeta();
      } else if (
        ((key === "z" && event.shiftKey) || (key === "y" && !event.shiftKey)) &&
        onRedoMeta &&
        canRedo
      ) {
        event.preventDefault();
        onRedoMeta();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    metaOpen,
    lockedBaseline,
    savingMeta,
    canUndo,
    canRedo,
    onUndoMeta,
    onRedoMeta,
  ]);

  const dates =
    (detail.rules_version ?? 0) >= 2
      ? patchCountdown(detail.fields.patch ?? "", editPatchReference)
      : null;
  const expiry =
    dates?.expiry ??
    detail.checks.find((check) =>
      ["patch_valid", "patch_expiring", "patch_expired"].includes(check.code),
    )?.params.expiry;

  return (
    <>
      <div className="selftest-meta-toggle">
        <Button
          variant="ghost"
          size="sm"
          aria-expanded={metaOpen}
          onClick={() => setMetaOpen((open) => !open)}
        >
          <ChevronDown
            className={metaOpen ? "is-open" : ""}
            aria-hidden="true"
          />
          {t("selftest.recordInfo")}
        </Button>
        <span className="quiet">
          {detail.test_type || "-"} · {t(`selftest.verdict.${detail.verdict}`)}
        </span>
        {lockedBaseline ? (
          <span className="selftest-locked-meta-chip">
            <Lock size={11} aria-hidden="true" />
            {t("selftest.baseline.lockedShort")}
          </span>
        ) : metaDirty && !metaOpen ? (
          <span className="selftest-unsaved">{t("selftest.unsaved")}</span>
        ) : null}
      </div>

      {metaOpen ? (
        <div className="selftest-meta-bar">
          {lockedBaseline ? (
            <div className="selftest-locked-banner" role="status">
              <span className="selftest-locked-banner-copy">
                <Lock size={13} aria-hidden="true" />
                {t("selftest.baseline.readOnlyHint")}
              </span>
              {onRequestUnlock ? (
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={onRequestUnlock}
                >
                  <Unlock aria-hidden="true" />
                  {t("selftest.baseline.unlock")}
                </Button>
              ) : null}
            </div>
          ) : null}
          <fieldset
            ref={fieldsetRef}
            className="selftest-meta-fieldset"
            disabled={lockedBaseline}
          >
            <div className="selftest-meta-row">
              <Field className="selftest-field-name" label={t("selftest.name")}>
                <Input
                  ref={nameInputRef}
                  aria-label={t("selftest.name")}
                  value={editName}
                  placeholder={t("selftest.namePlaceholder")}
                  onChange={(e) => setEditName(e.target.value)}
                />
              </Field>
              <Field
                className="selftest-field-type"
                label={t("selftest.testType")}
              >
                <NativeSelect
                  ref={testTypeSelectRef}
                  className={
                    testTypeHighlighted
                      ? "is-jump-highlight is-warn"
                      : undefined
                  }
                  aria-label={t("selftest.testType")}
                  value={editTestType}
                  onChange={(e) => setEditTestType(e.target.value as TestType)}
                >
                  <option value="">{t("selftest.type.NONE")}</option>
                  {TEST_TYPES.map((type) => (
                    <option key={type} value={type}>
                      {t(`selftest.type.${type}`)}
                    </option>
                  ))}
                </NativeSelect>
              </Field>
              <Field
                className="selftest-field-verdict"
                label={t("selftest.verdictLabel")}
              >
                <NativeSelect
                  aria-label={t("selftest.verdictLabel")}
                  value={editVerdict}
                  onChange={(e) =>
                    setEditVerdict(e.target.value as SelfTestVerdict)
                  }
                >
                  <option value="pending">
                    {t("selftest.verdict.pending")}
                  </option>
                  <option value="pass">{t("selftest.verdict.pass")}</option>
                  <option value="fail">{t("selftest.verdict.fail")}</option>
                </NativeSelect>
              </Field>
            </div>
            <div className="selftest-meta-row">
              <Field className="selftest-field-tags" label={t("selftest.tags")}>
                <Input
                  aria-label={t("selftest.tags")}
                  value={editTags}
                  placeholder={t("selftest.tagsPlaceholder")}
                  onChange={(e) => setEditTags(e.target.value)}
                />
              </Field>
              <Field
                className="selftest-field-date"
                label={t("selftest.patchReference")}
              >
                <Input
                  type="date"
                  aria-label={t("selftest.patchReference")}
                  value={editPatchReference}
                  onChange={(e) => setEditPatchReference(e.target.value)}
                />
              </Field>
              {expiry && (
                <Field
                  className="selftest-field-date"
                  label={t("settings.xlsx.field.patch_expiry")}
                >
                  <Input
                    readOnly
                    value={expiry}
                    aria-label={t("settings.xlsx.field.patch_expiry")}
                  />
                </Field>
              )}
              {dates && detail.mada_lock_scope !== "not_applicable" && (
                <Field
                  className="selftest-field-date"
                  label={t("settings.xlsx.field.patch_lock_date")}
                >
                  <Input
                    readOnly
                    value={dates.lockDate}
                    aria-label={t("settings.xlsx.field.patch_lock_date")}
                  />
                </Field>
              )}
            </div>
            <ProjectAssociation
              key={detail.id}
              records={records.filter((item) => item.id !== detail.id)}
              identity={deviceIdentity(detail)}
              path={detail.preflight?.source_path}
              value={editModelCode}
              onSelect={setEditModelCode}
              manage
            />
            <div className="selftest-meta-row">
              <Field
                className="selftest-field-short"
                label={t("selftest.modelCode")}
              >
                <Input
                  aria-label={t("selftest.modelCode")}
                  value={editModelCode}
                  placeholder={t("selftest.project.placeholder")}
                  onChange={(e) => setEditModelCode(e.target.value)}
                />
              </Field>
              <Field
                className="selftest-field-short"
                label={t("selftest.otaVersion")}
              >
                <Input
                  aria-label={t("selftest.otaVersion")}
                  value={editOtaVersion}
                  placeholder={t("selftest.otaVersion")}
                  onChange={(e) => setEditOtaVersion(e.target.value)}
                />
              </Field>
              {onSetMadaLockScope ? (
                <Field
                  className="selftest-field-short"
                  label={t("selftest.madaScope.label")}
                >
                  <NativeSelect
                    aria-label={t("selftest.madaScope.label")}
                    disabled={updatingMadaScope || lockedBaseline}
                    value={detail.mada_lock_scope || ""}
                    onChange={(e) =>
                      onSetMadaLockScope(e.target.value as MadaLockScope)
                    }
                  >
                    <option value="">{t("selftest.madaScope.unknown")}</option>
                    <option value="applicable">
                      {t("selftest.madaScope.applicable")}
                    </option>
                    <option value="not_applicable">
                      {t("selftest.madaScope.notApplicable")}
                    </option>
                  </NativeSelect>
                </Field>
              ) : null}
              <Field className="selftest-field-note" label={t("selftest.note")}>
                <Input
                  aria-label={t("selftest.note")}
                  value={editNote}
                  placeholder={t("selftest.notePlaceholder")}
                  onChange={(e) => setEditNote(e.target.value)}
                />
              </Field>
              <div className="selftest-field selftest-field-submit">
                <span
                  className="selftest-field-label selftest-unsaved"
                  aria-live="polite"
                >
                  {metaDirty ? t("selftest.unsaved") : "\u00a0"}
                </span>
                <div className="selftest-submit-actions">
                  {onUndoMeta ? (
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      aria-label={t("selftest.metaUndo")}
                      title={t("selftest.metaUndo")}
                      disabled={savingMeta || !canUndo}
                      onClick={onUndoMeta}
                    >
                      <Undo2 aria-hidden="true" />
                    </Button>
                  ) : null}
                  {onRedoMeta ? (
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      aria-label={t("selftest.metaRedo")}
                      title={t("selftest.metaRedo")}
                      disabled={savingMeta || !canRedo}
                      onClick={onRedoMeta}
                    >
                      <Redo2 aria-hidden="true" />
                    </Button>
                  ) : null}
                  {metaDirty ? (
                    <Button
                      variant="ghost"
                      disabled={savingMeta}
                      onClick={onResetMeta}
                    >
                      {t("selftest.discard")}
                    </Button>
                  ) : null}
                  <Button
                    variant={metaDirty ? "default" : "outline"}
                    disabled={savingMeta || !metaDirty || lockedBaseline}
                    onClick={onSaveMeta}
                  >
                    {savingMeta ? <Spinner aria-hidden="true" /> : null}
                    {t("selftest.saveNote")}
                  </Button>
                </div>
              </div>
            </div>
          </fieldset>
        </div>
      ) : null}
    </>
  );
}

export function UnsavedSwitchDialog({
  open,
  switching,
  onCancel,
  onDiscard,
  onSaveAndSwitch,
}: {
  open: boolean;
  switching: boolean;
  onCancel: () => void;
  onDiscard: () => void;
  onSaveAndSwitch: () => void;
}) {
  const { t } = useTranslation();

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !switching) onCancel();
      }}
    >
      <DialogContent className="settings-dialog selftest-confirm-dialog">
        <DialogHeader>
          <DialogTitle className="workspace-dialog-title">
            {t("selftest.unsavedTitle")}
          </DialogTitle>
          <DialogDescription>{t("selftest.unsavedBody")}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" disabled={switching} onClick={onCancel}>
            {t("selftest.cancel")}
          </Button>
          <Button variant="ghost" disabled={switching} onClick={onDiscard}>
            {t("selftest.discard")}
          </Button>
          <Button disabled={switching} onClick={onSaveAndSwitch}>
            {switching ? <Spinner aria-hidden="true" /> : null}
            {t("selftest.saveAndSwitch")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
