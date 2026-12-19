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
const COALESCE_WINDOW_MS = 500;
const COALESCED_TEXT_FIELDS = new Set<keyof MetaDraftSnapshot>([
  "name",
  "tags",
  "note",
  "modelCode",
  "otaVersion",
]);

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

type MetaHistoryState = {
  past: MetaDraftSnapshot[];
  present: MetaDraftSnapshot;
  future: MetaDraftSnapshot[];
  lastField: keyof MetaDraftSnapshot | null;
  lastAt: number;
};

function emptySnapshot(): MetaDraftSnapshot {
  return {
    name: "",
    testType: "",
    tags: "",
    note: "",
    modelCode: "",
    otaVersion: "",
    verdict: "pending",
    patchReference: localDate(),
  };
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
  const [history, setHistory] = useState<MetaHistoryState>(() => ({
    past: [],
    present: emptySnapshot(),
    future: [],
    lastField: null,
    lastAt: 0,
  }));
  const [savingMeta, setSavingMeta] = useState(false);
  const [metaOpen, setMetaOpen] = useState(false);
  const initialPatchRef = useRef("");
  const detailIdRef = useRef<string | null>(null);
  detailIdRef.current = detail?.id ?? null;
  const selectedIdRef = useRef<string | null>(null);
  selectedIdRef.current = selectedId;

  const {
    name: editName,
    testType: editTestType,
    tags: editTags,
    note: editNote,
    modelCode: editModelCode,
    otaVersion: editOtaVersion,
    verdict: editVerdict,
    patchReference: editPatchReference,
  } = history.present;

  const updateField = useCallback(
    <K extends keyof MetaDraftSnapshot>(
      field: K,
      value: MetaDraftSnapshot[K],
    ) => {
      const now = Date.now();
      setHistory((current) => {
        if (current.present[field] === value) return current;
        const nextPresent = { ...current.present, [field]: value };
        const coalesce =
          COALESCED_TEXT_FIELDS.has(field) &&
          current.lastField === field &&
          now - current.lastAt <= COALESCE_WINDOW_MS &&
          current.past.length > 0;
        return {
          past: coalesce
            ? current.past
            : [...current.past.slice(-(MAX_META_HISTORY - 1)), current.present],
          present: nextPresent,
          future: [],
          lastField: field,
          lastAt: now,
        };
      });
    },
    [],
  );

  const setName = useCallback(
    (name: string) => updateField("name", name),
    [updateField],
  );
  const setTestType = useCallback(
    (testType: TestType) => updateField("testType", testType),
    [updateField],
  );
  const setTags = useCallback(
    (tags: string) => updateField("tags", tags),
    [updateField],
  );
  const setNote = useCallback(
    (note: string) => updateField("note", note),
    [updateField],
  );
  const setModelCode = useCallback(
    (modelCode: string) => updateField("modelCode", modelCode),
    [updateField],
  );
  const setOtaVersion = useCallback(
    (otaVersion: string) => updateField("otaVersion", otaVersion),
    [updateField],
  );
  const setVerdict = useCallback(
    (verdict: SelfTestVerdict) => updateField("verdict", verdict),
    [updateField],
  );
  const setPatchReference = useCallback(
    (patchReference: string) => updateField("patchReference", patchReference),
    [updateField],
  );

  const undoMeta = useCallback(() => {
    setHistory((current) => {
      if (!current.past.length) return current;
      const previous = current.past[current.past.length - 1];
      return {
        past: current.past.slice(0, -1),
        present: previous,
        future: [current.present, ...current.future].slice(0, MAX_META_HISTORY),
        lastField: null,
        lastAt: 0,
      };
    });
  }, []);

  const redoMeta = useCallback(() => {
    setHistory((current) => {
      if (!current.future.length) return current;
      const next = current.future[0];
      return {
        past: [...current.past.slice(-(MAX_META_HISTORY - 1)), current.present],
        present: next,
        future: current.future.slice(1),
        lastField: null,
        lastAt: 0,
      };
    });
  }, []);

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
    setHistory({
      past: [],
      present: nextSnapshot,
      future: [],
      lastField: null,
      lastAt: 0,
    });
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
    const targetId = detail.id;
    setSavingMeta(true);
    onError("");
    try {
      const updated = await client.updateMeta({
        id: targetId,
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
      if (detailIdRef.current === targetId) {
        onApplyDetail(updated);
      }
      await onRefreshList(
        detailIdRef.current === targetId ? updated.id : undefined,
      );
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
      if (detailIdRef.current === updated.id) onApplyDetail(updated);
      await onRefreshList(selectedIdRef.current ?? undefined);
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
