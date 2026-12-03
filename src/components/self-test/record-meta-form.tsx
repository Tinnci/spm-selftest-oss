import type { RefObject } from "react";
import { ChevronDown } from "lucide-react";
import { useTranslation } from "react-i18next";
import type {
  SelfTestRecord,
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
import { Spinner } from "@/components/ui/spinner";
import { TEST_TYPES } from "@/selftest/constants";
import { Field } from "./field";

export function RecordMetaForm({
  detail,
  nameInputRef,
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
  editPatchValidDays,
  setEditPatchValidDays,
  editModelCode,
  setEditModelCode,
  editOtaVersion,
  setEditOtaVersion,
  editNote,
  setEditNote,
  onResetMeta,
  onSaveMeta,
}: {
  detail: SelfTestRecord;
  nameInputRef: RefObject<HTMLInputElement | null>;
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
  editPatchValidDays: number;
  setEditPatchValidDays: (value: number) => void;
  editModelCode: string;
  setEditModelCode: (value: string) => void;
  editOtaVersion: string;
  setEditOtaVersion: (value: string) => void;
  editNote: string;
  setEditNote: (value: string) => void;
  onResetMeta: () => void;
  onSaveMeta: () => void;
}) {
  const { t } = useTranslation();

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
        {metaDirty && !metaOpen ? (
          <span className="selftest-unsaved">{t("selftest.unsaved")}</span>
        ) : null}
      </div>

      {metaOpen ? (
        <div className="selftest-meta-bar">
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
              <select
                className="cal-model-select"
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
              </select>
            </Field>
            <Field
              className="selftest-field-verdict"
              label={t("selftest.verdictLabel")}
            >
              <select
                className="cal-model-select"
                aria-label={t("selftest.verdictLabel")}
                value={editVerdict}
                onChange={(e) =>
                  setEditVerdict(e.target.value as SelfTestVerdict)
                }
              >
                <option value="pending">{t("selftest.verdict.pending")}</option>
                <option value="pass">{t("selftest.verdict.pass")}</option>
                <option value="fail">{t("selftest.verdict.fail")}</option>
              </select>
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
            <Field
              className="selftest-field-days"
              label={t("selftest.patchValidDays")}
            >
              <Input
                type="number"
                min={1}
                max={3650}
                aria-label={t("selftest.patchValidDays")}
                value={editPatchValidDays}
                onChange={(e) =>
                  setEditPatchValidDays(Number(e.target.value) || 0)
                }
              />
            </Field>
          </div>
          <div className="selftest-meta-row">
            <Field
              className="selftest-field-short"
              label={t("selftest.modelCode")}
            >
              <Input
                aria-label={t("selftest.modelCode")}
                value={editModelCode}
                placeholder={t("selftest.modelCode")}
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
                  disabled={savingMeta || !metaDirty}
                  onClick={onSaveMeta}
                >
                  {savingMeta ? <Spinner aria-hidden="true" /> : null}
                  {t("selftest.saveNote")}
                </Button>
              </div>
            </div>
          </div>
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
