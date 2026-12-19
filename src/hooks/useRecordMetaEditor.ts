import { useCallback, useRef, useState } from "react";
import type {
  SelfTestRecord,
  SelfTestSummary,
  SelfTestVerdict,
  TestType,
} from "@/api/self_test";
import { localDate } from "@/selftest/date";
import { errorText } from "@/selftest/errors";
import { useSelfTestClient } from "@/selftest/host-context";

const MAX_META_HISTORY = 50;

type MetaDraftSnapshot = {
  name: string;
  testType: TestType;
  tags: string;
  note: string;
  modelCode: string;
  otaVersion: string;
  verdict: SelfTestVerdict;
  patchReference: string;
};

function snapshotsEqual(a: MetaDraftSnapshot, b: MetaDraftSnapshot): boolean {
  return (
    a.name === b.name &&
    a.testType === b.testType &&
    a.tags === b.tags &&
    a.note === b.note &&
    a.modelCode === b.modelCode &&
    a.otaVersion === b.otaVersion &&
    a.verdict === b.verdict &&
    a.patchReference === b.patchReference
  );
}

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
  const [editPatchReference, setEditPatchReferenceState] = useState(localDate);
  const [history, setHistory] = useState<{
    past: MetaDraftSnapshot[];
    future: MetaDraftSnapshot[];
  }>({ past: [], future: [] });
  const [savingMeta, setSavingMeta] = useState(false);
  const [metaOpen, setMetaOpen] = useState(false);
  const initialPatchRef = useRef("");
  const detailIdRef = useRef<string | null>(null);
  detailIdRef.current = detail?.id ?? null;

  const currentSnapshot: MetaDraftSnapshot = {
    name: editName,
    testType: editTestType,
    tags: editTags,
    note: editNote,
    modelCode: editModelCode,
    otaVersion: editOtaVersion,
    verdict: editVerdict,
    patchReference: editPatchReference,
  };
  const currentSnapshotRef = useRef(currentSnapshot);
  currentSnapshotRef.current = currentSnapshot;

  const applySnapshot = useCallback((next: MetaDraftSnapshot) => {
    setEditName(next.name);
    setEditTestType(next.testType);
    setEditTags(next.tags);
    setEditNote(next.note);
    setEditModelCode(next.modelCode);
    setEditOtaVersion(next.otaVersion);
    setEditVerdict(next.verdict);
    setEditPatchReferenceState(next.patchReference);
  }, []);

  const updateDraft = useCallback(
    (patch: Partial<MetaDraftSnapshot>) => {
      const prev = currentSnapshotRef.current;
      const next = { ...prev, ...patch };
      if (snapshotsEqual(prev, next)) return;
      currentSnapshotRef.current = next;
      setHistory((current) => ({
        past: [...current.past.slice(-(MAX_META_HISTORY - 1)), prev],
        future: [],
      }));
      applySnapshot(next);
    },
    [applySnapshot],
  );

  const setName = useCallback(
    (name: string) => updateDraft({ name }),
    [updateDraft],
  );
  const setTestType = useCallback(
    (testType: TestType) => updateDraft({ testType }),
    [updateDraft],
  );
  const setTags = useCallback(
    (tags: string) => updateDraft({ tags }),
    [updateDraft],
  );
  const setNote = useCallback(
    (note: string) => updateDraft({ note }),
    [updateDraft],
  );
  const setModelCode = useCallback(
    (modelCode: string) => updateDraft({ modelCode }),
    [updateDraft],
  );
  const setOtaVersion = useCallback(
    (otaVersion: string) => updateDraft({ otaVersion }),
    [updateDraft],
  );
  const setVerdict = useCallback(
    (verdict: SelfTestVerdict) => updateDraft({ verdict }),
    [updateDraft],
  );
  const setPatchReference = useCallback(
    (patchReference: string) => updateDraft({ patchReference }),
    [updateDraft],
  );

  const undoMeta = useCallback(() => {
    setHistory((current) => {
      if (!current.past.length) return current;
      const previous = current.past[current.past.length - 1];
      const active = currentSnapshotRef.current;
      currentSnapshotRef.current = previous;
      applySnapshot(previous);
      return {
        past: current.past.slice(0, -1),
        future: [active, ...current.future].slice(0, MAX_META_HISTORY),
      };
    });
  }, [applySnapshot]);

  const redoMeta = useCallback(() => {
    setHistory((current) => {
      if (!current.future.length) return current;
      const next = current.future[0];
      const active = currentSnapshotRef.current;
      currentSnapshotRef.current = next;
      applySnapshot(next);
      return {
        past: [...current.past.slice(-(MAX_META_HISTORY - 1)), active],
        future: current.future.slice(1),
      };
    });
  }, [applySnapshot]);

  const resetMetaFields = (rec: SelfTestRecord | null, closePanel = false) => {
    const nextPatch = rec?.patch_reference || localDate();
    initialPatchRef.current = nextPatch;
    const nextSnapshot: MetaDraftSnapshot = {
      name: rec?.name ?? "",
      testType: rec?.test_type ?? "",
      tags: (rec?.tags ?? []).join(", "),
      note: rec?.note ?? "",
      modelCode: rec?.model_code ?? "",
      otaVersion: rec?.ota_version ?? "",
      verdict: rec?.verdict ?? "pending",
      patchReference: nextPatch,
    };
    currentSnapshotRef.current = nextSnapshot;
    applySnapshot(nextSnapshot);
    setHistory({ past: [], future: [] });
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
    setEditName: setName,
    editTestType,
    setEditTestType: setTestType,
    editTags,
    setEditTags: setTags,
    editNote,
    setEditNote: setNote,
    editModelCode,
    setEditModelCode: setModelCode,
    editOtaVersion,
    setEditOtaVersion: setOtaVersion,
    editVerdict,
    setEditVerdict: setVerdict,
    editPatchReference,
    setEditPatchReference: setPatchReference,
    canUndo: history.past.length > 0,
    canRedo: history.future.length > 0,
    undoMeta,
    redoMeta,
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
