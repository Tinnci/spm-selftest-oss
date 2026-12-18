import { useRef, useState } from "react";
import type {
  SelfTestRecord,
  SelfTestSummary,
  SelfTestVerdict,
  TestType,
} from "@/api/self_test";
import { localDate } from "@/selftest/date";
import { errorText } from "@/selftest/errors";
import { useSelfTestClient } from "@/selftest/host-context";

function splitTags(value: string): string[] {
  return value
    .split(/[,，;；]/)
    .map((x) => x.trim())
    .filter(Boolean);
}

export function useRecordMetaEditor({
  detail,
  selectedId,
  onApplyDetail,
  onRefreshList,
  onOpenRecord,
  onError,
  onSavedToast,
}: {
  detail: SelfTestRecord | null;
  selectedId: string | null;
  onApplyDetail: (rec: SelfTestRecord | null) => void;
  onRefreshList: (selectId?: string) => Promise<SelfTestSummary[]>;
  onOpenRecord: (id: string) => Promise<void>;
  onError: (msg: string) => void;
  onSavedToast: () => void;
}) {
  const client = useSelfTestClient();
  const [pendingSwitch, setPendingSwitch] = useState<string | null>(null);
  const [switching, setSwitching] = useState(false);
  const [editName, setEditName] = useState("");
  const [editTestType, setEditTestType] = useState<TestType>("");
  const [editTags, setEditTags] = useState("");
  const [editNote, setEditNote] = useState("");
  const [editModelCode, setEditModelCode] = useState("");
  const [editOtaVersion, setEditOtaVersion] = useState("");
  const [editVerdict, setEditVerdict] = useState<SelfTestVerdict>("pending");
  const [editPatchReference, setEditPatchReference] = useState(localDate);
  const [savingMeta, setSavingMeta] = useState(false);
  const [metaOpen, setMetaOpen] = useState(false);
  const initialPatchRef = useRef("");
  const detailIdRef = useRef<string | null>(null);
  detailIdRef.current = detail?.id ?? null;

  const resetMetaFields = (rec: SelfTestRecord | null, closePanel = false) => {
    setEditName(rec?.name ?? "");
    setEditTestType(rec?.test_type ?? "");
    setEditTags((rec?.tags ?? []).join(", "));
    setEditNote(rec?.note ?? "");
    setEditModelCode(rec?.model_code ?? "");
    setEditOtaVersion(rec?.ota_version ?? "");
    setEditVerdict(rec?.verdict ?? "pending");
    const nextPatch = rec?.patch_reference || localDate();
    initialPatchRef.current = nextPatch;
    setEditPatchReference(nextPatch);
    if (closePanel) {
      setMetaOpen(false);
    }
  };

  const metaDirty = Boolean(
    detail &&
    (editName !== detail.name ||
      editTestType !== detail.test_type ||
      editTags !== (detail.tags ?? []).join(", ") ||
      editNote !== detail.note ||
      editModelCode !== detail.model_code ||
      editOtaVersion !== detail.ota_version ||
      editVerdict !== detail.verdict ||
      editPatchReference !==
        (detail.patch_reference || initialPatchRef.current)),
  );

  const saveMetaDraft = async (): Promise<boolean> => {
    if (!detail || savingMeta || !metaDirty) return false;
    setSavingMeta(true);
    onError("");
    try {
      const updated = await client.updateMeta({
        id: detail.id,
        note: editNote,
        name: editName,
        testType: editTestType,
        tags: splitTags(editTags),
        modelCode: editModelCode,
        otaVersion: editOtaVersion,
        verdict: editVerdict,
        patchReference: editPatchReference,
        patchValidDays: detail.patch_valid_days,
      });
      onApplyDetail(updated);
      await onRefreshList(updated.id);
      onSavedToast();
      return true;
    } catch (e) {
      onError(errorText(e));
      return false;
    } finally {
      setSavingMeta(false);
    }
  };

  const handleSaveMeta = () => void saveMetaDraft();

  const handleSaveAndSwitch = async () => {
    const next = pendingSwitch;
    if (!next) return;
    setSwitching(true);
    const saved = await saveMetaDraft();
    setSwitching(false);
    if (!saved) return;
    setPendingSwitch(null);
    await onOpenRecord(next);
  };

  const handleDiscardAndSwitch = async () => {
    const next = pendingSwitch;
    if (!next) return;
    setPendingSwitch(null);
    await onOpenRecord(next);
  };

  const handleQuickVerdict = async (verdict: SelfTestVerdict) => {
    if (!detail || savingMeta || detail.verdict === verdict) return;
    const targetId = detail.id;
    setSavingMeta(true);
    onError("");
    try {
      const updated = await client.updateMeta({
        id: targetId,
        note: detail.note,
        name: detail.name,
        testType: detail.test_type,
        tags: detail.tags,
        modelCode: detail.model_code,
        otaVersion: detail.ota_version,
        verdict,
        patchReference: detail.patch_reference,
        patchValidDays: detail.patch_valid_days,
      });
      if (detailIdRef.current === targetId) {
        onApplyDetail(updated);
      }
      await onRefreshList(
        detailIdRef.current === targetId ? updated.id : undefined,
      );
      onSavedToast();
    } catch (e) {
      onError(errorText(e));
    } finally {
      setSavingMeta(false);
    }
  };

  const handleResetMeta = () => {
    if (!detail) return;
    resetMetaFields(detail);
  };

  const quickSetVerdict = async (
    rec: SelfTestSummary,
    verdict: SelfTestVerdict,
  ) => {
    onError("");
    try {
      const updated = await client.updateMeta({
        id: rec.id,
        note: rec.note,
        name: rec.name,
        testType: rec.test_type,
        tags: rec.tags,
        modelCode: rec.model_code,
        otaVersion: rec.ota_version,
        verdict,
        patchReference: rec.patch_reference,
        patchValidDays: rec.patch_valid_days,
      });
      if (detail?.id === updated.id) onApplyDetail(updated);
      await onRefreshList(selectedId ?? undefined);
    } catch (e) {
      onError(errorText(e));
    }
  };

  return {
    pendingSwitch,
    setPendingSwitch,
    switching,
    editName,
    setEditName,
    editTestType,
    setEditTestType,
    editTags,
    setEditTags,
    editNote,
    setEditNote,
    editModelCode,
    setEditModelCode,
    editOtaVersion,
    setEditOtaVersion,
    editVerdict,
    setEditVerdict,
    editPatchReference,
    setEditPatchReference,
    savingMeta,
    metaOpen,
    setMetaOpen,
    metaDirty,
    resetMetaFields,
    saveMetaDraft,
    handleSaveMeta,
    handleSaveAndSwitch,
    handleDiscardAndSwitch,
    handleQuickVerdict,
    handleResetMeta,
    quickSetVerdict,
  };
}
