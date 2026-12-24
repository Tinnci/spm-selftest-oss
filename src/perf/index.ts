export const IPC_OVERHEAD_THRESHOLD_MS = 15;
const MAX_IPC_ENTRIES = 500;
const MAX_PROFILER_COMMITS = 500;
const MAX_PENDING_PER_KEY = 64;
const MAX_PENDING_BY_REQ_ID = 256;
const PERF_STORAGE_KEY = "spm.perf";

let nextReqId = 1;

export function nextIpcReqId(): number {
  return nextReqId++;
}

export interface IpcTimingEntry {
  command: string;
  reqId?: number;
  durationMs: number;
  backendDurationMs?: number;
  overheadMs?: number;
  overheadWarning: boolean;
  ok: boolean;
  timestamp: number;
}

export interface BackendTimingPayload {
  op: string;
  reqId?: number;
  durationMs: number;
  errorCode?: string | null;
  meta?: Record<string, unknown>;
}

export interface ComponentPerfStats {
  renderCount: number;
  mountCount: number;
  updateCount: number;
  actualDuration: number;
  baseDuration: number;
  maxActualDuration: number;
  lastActualDuration: number;
  commits: number[];
}

export interface PerfStore {
  ipc: IpcTimingEntry[];
  components: Record<string, ComponentPerfStats>;
  pendingBackend: Record<string, number[]>;
  pendingIpc: Record<string, IpcTimingEntry[]>;
  pendingBackendByReqId: Record<number, number>;
  pendingIpcByReqId: Record<number, IpcTimingEntry>;
}

export interface PerfSnapshot {
  enabled: boolean;
  ipcThresholdMs: number;
  ipc: IpcTimingEntry[];
  ipcOverheadWarnings: IpcTimingEntry[];
  components: Record<string, ComponentPerfStats>;
}

type PerfGlobal = typeof globalThis & {
  __SPM_PERF__?: boolean | { enabled?: boolean };
  __SPM_PERF_STORE__?: PerfStore;
  __SPM_PERF_API__?: {
    isEnabled: () => boolean;
    getSnapshot: () => PerfSnapshot;
    reset: () => void;
    recordBackendTiming: (payload: BackendTimingPayload) => void;
  };
};

function createEmptyStore(): PerfStore {
  return {
    ipc: [],
    components: {},
    pendingBackend: {},
    pendingIpc: {},
    pendingBackendByReqId: {},
    pendingIpcByReqId: {},
  };
}

function getGlobal(): PerfGlobal {
  return globalThis as PerfGlobal;
}

export function normalizeCommandName(command: string): string {
  const pipeIndex = command.indexOf("|");
  return pipeIndex >= 0 ? command.slice(pipeIndex + 1) : command;
}

export function isPerfEnabled(): boolean {
  const g = getGlobal();
  if (typeof g.__SPM_PERF__ === "boolean") {
    return g.__SPM_PERF__;
  }
  if (g.__SPM_PERF__ && typeof g.__SPM_PERF__ === "object") {
    return g.__SPM_PERF__.enabled !== false;
  }
  try {
    if (
      typeof import.meta !== "undefined" &&
      import.meta.env &&
      (import.meta.env.VITE_SPM_PERF === "1" ||
        import.meta.env.VITE_SPM_PERF === "true")
    ) {
      return true;
    }
  } catch {}
  try {
    if (typeof localStorage !== "undefined") {
      const value = localStorage.getItem(PERF_STORAGE_KEY);
      return value === "1" || value === "true";
    }
  } catch {}
  return false;
}

function ensureStore(): PerfStore {
  const g = getGlobal();
  if (!g.__SPM_PERF_STORE__) {
    g.__SPM_PERF_STORE__ = createEmptyStore();
  }
  if (!g.__SPM_PERF_API__) {
    g.__SPM_PERF_API__ = {
      isEnabled: isPerfEnabled,
      getSnapshot: getPerfSnapshot,
      reset: resetPerfMetrics,
      recordBackendTiming,
    };
  }
  return g.__SPM_PERF_STORE__;
}

function roundMs(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function applyBackendTiming(
  entry: IpcTimingEntry,
  backendDurationMs: number,
  thresholdMs = IPC_OVERHEAD_THRESHOLD_MS,
): void {
  const backend = roundMs(backendDurationMs);
  const overhead = roundMs(entry.durationMs - backend);
  entry.backendDurationMs = backend;
  entry.overheadMs = overhead;
  entry.overheadWarning = overhead > thresholdMs;
}

export function createIpcTimingEntry(input: {
  command: string;
  reqId?: number;
  durationMs: number;
  backendDurationMs?: number;
  ok?: boolean;
  timestamp?: number;
  thresholdMs?: number;
}): IpcTimingEntry {
  const entry: IpcTimingEntry = {
    command: normalizeCommandName(input.command),
    durationMs: roundMs(input.durationMs),
    overheadWarning: false,
    ok: input.ok ?? true,
    timestamp: input.timestamp ?? Date.now(),
  };
  if (typeof input.reqId === "number") {
    entry.reqId = input.reqId;
  }
  if (
    typeof input.backendDurationMs === "number" &&
    Number.isFinite(input.backendDurationMs)
  ) {
    applyBackendTiming(entry, input.backendDurationMs, input.thresholdMs);
  }
  return entry;
}

function removePendingIpcEntry(
  store: PerfStore,
  key: string,
  target: IpcTimingEntry,
): void {
  const waiting = store.pendingIpc[key];
  if (!waiting) return;
  const idx = waiting.indexOf(target);
  if (idx >= 0) {
    waiting.splice(idx, 1);
    if (waiting.length === 0) delete store.pendingIpc[key];
  }
}

export function recordIpcTiming(input: {
  command: string;
  reqId?: number;
  durationMs: number;
  backendDurationMs?: number;
  ok?: boolean;
  timestamp?: number;
}): IpcTimingEntry | null {
  if (!isPerfEnabled()) return null;
  const store = ensureStore();
  const key = normalizeCommandName(input.command);
  let backendDurationMs = input.backendDurationMs;
  if (
    backendDurationMs === undefined &&
    typeof input.reqId === "number" &&
    input.reqId in store.pendingBackendByReqId
  ) {
    backendDurationMs = store.pendingBackendByReqId[input.reqId];
    delete store.pendingBackendByReqId[input.reqId];
  }
  if (backendDurationMs === undefined) {
    const queued = store.pendingBackend[key];
    if (queued && queued.length > 0) {
      backendDurationMs = queued.shift();
      if (queued.length === 0) delete store.pendingBackend[key];
    }
  }
  const entry = createIpcTimingEntry({
    command: key,
    reqId: input.reqId,
    durationMs: input.durationMs,
    backendDurationMs,
    ok: input.ok,
    timestamp: input.timestamp,
  });
  store.ipc.push(entry);
  if (store.ipc.length > MAX_IPC_ENTRIES) {
    store.ipc.splice(0, store.ipc.length - MAX_IPC_ENTRIES);
  }
  if (entry.backendDurationMs === undefined) {
    const pending = store.pendingIpc[key] ?? [];
    pending.push(entry);
    if (pending.length > MAX_PENDING_PER_KEY) {
      const dropped = pending.shift();
      if (dropped?.reqId !== undefined) {
        delete store.pendingIpcByReqId[dropped.reqId];
      }
    }
    store.pendingIpc[key] = pending;
    if (entry.reqId !== undefined) {
      store.pendingIpcByReqId[entry.reqId] = entry;
      const keys = Object.keys(store.pendingIpcByReqId);
      if (keys.length > MAX_PENDING_BY_REQ_ID) {
        const oldest = Number(keys[0]);
        const evicted = store.pendingIpcByReqId[oldest];
        delete store.pendingIpcByReqId[oldest];
        if (evicted) removePendingIpcEntry(store, evicted.command, evicted);
      }
    }
  } else if (entry.overheadWarning) {
    console.warn(
      `[perf] IPC overhead ${entry.overheadMs}ms on ${entry.command} (total=${entry.durationMs}ms, backend=${entry.backendDurationMs}ms)`,
    );
  }
  return entry;
}

export function recordBackendTiming(payload: BackendTimingPayload): void {
  if (!isPerfEnabled()) return;
  if (
    !payload ||
    typeof payload.op !== "string" ||
    typeof payload.durationMs !== "number" ||
    !Number.isFinite(payload.durationMs)
  ) {
    return;
  }
  const store = ensureStore();
  const key = normalizeCommandName(payload.op);
  if (typeof payload.reqId === "number") {
    const entry = store.pendingIpcByReqId[payload.reqId];
    if (entry) {
      delete store.pendingIpcByReqId[payload.reqId];
      removePendingIpcEntry(store, key, entry);
      applyBackendTiming(entry, payload.durationMs);
      if (entry.overheadWarning) {
        console.warn(
          `[perf] IPC overhead ${entry.overheadMs}ms on ${entry.command} (total=${entry.durationMs}ms, backend=${entry.backendDurationMs}ms)`,
        );
      }
      return;
    }
    store.pendingBackendByReqId[payload.reqId] = payload.durationMs;
    const keys = Object.keys(store.pendingBackendByReqId);
    if (keys.length > MAX_PENDING_BY_REQ_ID) {
      delete store.pendingBackendByReqId[Number(keys[0])];
    }
    return;
  }
  const waiting = store.pendingIpc[key];
  if (waiting && waiting.length > 0) {
    const entry = waiting.shift()!;
    if (waiting.length === 0) delete store.pendingIpc[key];
    if (entry.reqId !== undefined) {
      delete store.pendingIpcByReqId[entry.reqId];
    }
    applyBackendTiming(entry, payload.durationMs);
    if (entry.overheadWarning) {
      console.warn(
        `[perf] IPC overhead ${entry.overheadMs}ms on ${entry.command} (total=${entry.durationMs}ms, backend=${entry.backendDurationMs}ms)`,
      );
    }
    return;
  }
  const queue = store.pendingBackend[key] ?? [];
  queue.push(payload.durationMs);
  if (queue.length > MAX_PENDING_PER_KEY) queue.shift();
  store.pendingBackend[key] = queue;
}

export function onProfilerRender(
  id: string,
  phase: "mount" | "update" | "nested-update",
  actualDuration: number,
  baseDuration: number,
): void {
  if (!isPerfEnabled()) return;
  const store = ensureStore();
  let stats = store.components[id];
  if (!stats) {
    stats = {
      renderCount: 0,
      mountCount: 0,
      updateCount: 0,
      actualDuration: 0,
      baseDuration: 0,
      maxActualDuration: 0,
      lastActualDuration: 0,
      commits: [],
    };
    store.components[id] = stats;
  }
  const actual = roundMs(actualDuration);
  const base = roundMs(baseDuration);
  stats.renderCount += 1;
  if (phase === "mount") stats.mountCount += 1;
  else stats.updateCount += 1;
  stats.actualDuration = roundMs(stats.actualDuration + actual);
  stats.baseDuration = roundMs(stats.baseDuration + base);
  stats.lastActualDuration = actual;
  if (actual > stats.maxActualDuration) stats.maxActualDuration = actual;
  if (stats.commits.length < MAX_PROFILER_COMMITS) {
    stats.commits.push(actual);
  } else {
    stats.commits.shift();
    stats.commits.push(actual);
  }
}

export function getPerfSnapshot(): PerfSnapshot {
  const g = getGlobal();
  const store = g.__SPM_PERF_STORE__ ?? createEmptyStore();
  const ipc = store.ipc.map((entry) => ({ ...entry }));
  const components: Record<string, ComponentPerfStats> = {};
  for (const [id, stats] of Object.entries(store.components)) {
    components[id] = {
      ...stats,
      commits: [...stats.commits],
    };
  }
  return {
    enabled: isPerfEnabled(),
    ipcThresholdMs: IPC_OVERHEAD_THRESHOLD_MS,
    ipc,
    ipcOverheadWarnings: ipc.filter((entry) => entry.overheadWarning),
    components,
  };
}

export function resetPerfMetrics(): void {
  const g = getGlobal();
  if (g.__SPM_PERF_STORE__) {
    g.__SPM_PERF_STORE__ = createEmptyStore();
  }
}
