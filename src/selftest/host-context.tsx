import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  type ReactNode,
  type ComponentType,
} from "react";
import { I18nextProvider } from "react-i18next";
import type { i18n as I18nInstance } from "i18next";
import {
  createSelfTestClient,
  exportSelfTestBackup,
  importCtsDeviceInfo,
  importSelfTestBackup,
  selfTestAdbRestart,
  selfTestDelete,
  selfTestDiff,
  selfTestEnv,
  selfTestExportFile,
  selfTestGet,
  selfTestLauncherLayout,
  selfTestList,
  selfTestOverlayLookup,
  selfTestPreviewRecheck,
  selfTestPreviewRecheckOutdated,
  selfTestRecheck,
  selfTestRecheckOutdated,
  selfTestRename,
  selfTestReviewPlan,
  selfTestReviewSave,
  selfTestReviewStatus,
  selfTestRun,
  selfTestPreflight,
  selfTestPrescanRelease,
  selfTestPickRelease,
  selfTestReleaseDirectory,
  selfTestValidateReleaseSource,
  selfTestSetReleaseDirectory,
  selfTestCancelPreflight,
  selfTestSetBaselineLock,
  selfTestSetComplianceBaseline,
  selfTestSetMadaLockScope,
  selfTestStorage,
  selfTestUpdateMeta,
  selfTestWaitDevice,
  type SelfTestClient,
  type SelfTestTransport,
} from "@/api/self_test";
import { revealPath as defaultRevealPath } from "@/api/shell";
import { desktop } from "@/api/transport";
import { copyText as defaultCopyText } from "@/clipboard";
import {
  ToastApiOverrideProvider,
  ToastProvider,
  useHasToastProvider,
  type ToastApi,
} from "@/components/ui/toast";
import { i18n as defaultI18n, type Language } from "@/i18n";

type AdbSetupComponent = ComponentType<{
  path?: string;
  disabled: boolean;
  onConfigured: () => void;
}>;

export interface SelfTestHostAdapter {
  adbSetup?: AdbSetupComponent;
  transport?: SelfTestTransport;
  i18n?: I18nInstance;
  language?: Language;
  toast?: ToastApi;
  copyText?: (text: string) => Promise<void>;
  revealPath?: (path: string) => Promise<void>;
  storageKeyPrefix?: string;
  sessionStorageKey?: string;
}

export interface ResolvedSelfTestHost {
  adbSetup?: AdbSetupComponent;
  client: SelfTestClient;
  transport: SelfTestTransport;
  copyText: (text: string) => Promise<void>;
  revealPath: (path: string) => Promise<void>;
  storageKeyPrefix: string;
  sessionStorageKey?: string;
}

const fallbackTransport: SelfTestTransport = {
  invoke: () => {
    throw new Error("SelfTestTransport.invoke requires a configured transport");
  },
  isDesktop: () => desktop(),
};

const moduleDefaultClient: SelfTestClient = {
  transport: fallbackTransport,
  env: (adbPath) => selfTestEnv(adbPath),
  preflight: (input) => selfTestPreflight(input),
  prescanRelease: (path) => selfTestPrescanRelease(path),
  pickRelease: (directory) => selfTestPickRelease(directory),
  releaseDirectory: () => selfTestReleaseDirectory(),
  validateReleaseSource: (path) => selfTestValidateReleaseSource(path),
  setReleaseDirectory: (path) => selfTestSetReleaseDirectory(path),
  cancelPreflight: () => selfTestCancelPreflight(),
  run: (input) => selfTestRun(input),
  list: () => selfTestList(),
  launcherLayout: (serial, adbPath) => selfTestLauncherLayout(serial, adbPath),
  overlayLookup: (serial, pkg, res) => selfTestOverlayLookup(serial, pkg, res),
  get: (id) => selfTestGet(id),
  updateMeta: (input) => selfTestUpdateMeta(input),
  setBaselineLock: (id, locked) => selfTestSetBaselineLock(id, locked),
  setComplianceBaseline: (id, baselineId) =>
    selfTestSetComplianceBaseline(id, baselineId),
  setMadaLockScope: (id, scope, applyToModel) =>
    selfTestSetMadaLockScope(id, scope, applyToModel),
  rename: (id, name) => selfTestRename(id, name),
  recheck: (id, baselineId) => selfTestRecheck(id, baselineId),
  previewRecheck: (id, baselineId) => selfTestPreviewRecheck(id, baselineId),
  previewRecheckOutdated: () => selfTestPreviewRecheckOutdated(),
  recheckOutdated: () => selfTestRecheckOutdated(),
  delete: (id) => selfTestDelete(id),
  reviewPlan: (id, baselineId) => selfTestReviewPlan(id, baselineId),
  reviewSave: (input) => selfTestReviewSave(input),
  reviewStatus: (ids) => selfTestReviewStatus(ids),
  diff: (leftId, rightId) => selfTestDiff(leftId, rightId),
  exportFile: (id, format, language, encoding, xlsxOptions, ids) =>
    ids?.length
      ? selfTestExportFile(id, format, language, encoding, xlsxOptions, ids)
      : selfTestExportFile(id, format, language, encoding, xlsxOptions),
  storage: () => selfTestStorage(),
  adbRestart: (adbPath) => selfTestAdbRestart(adbPath),
  backupExport: (language) => exportSelfTestBackup(language),
  backupImport: (language, overwrite, path) =>
    importSelfTestBackup(language, overwrite, path),
  importCtsDeviceInfo: (language, options) =>
    importCtsDeviceInfo(language, options),
  waitDevice: (adbPath, serial, timeoutSecs) =>
    selfTestWaitDevice(adbPath, serial, timeoutSecs),
};

const defaultHost: ResolvedSelfTestHost = {
  client: moduleDefaultClient,
  transport: fallbackTransport,
  copyText: defaultCopyText,
  revealPath: (path) => Promise.resolve(defaultRevealPath(path)),
  storageKeyPrefix: "spm.selftest",
};

const SelfTestHostContext = createContext<ResolvedSelfTestHost>(defaultHost);

export function useSelfTestHost(): ResolvedSelfTestHost {
  return useContext(SelfTestHostContext);
}

export function useSelfTestClient(): SelfTestClient {
  return useContext(SelfTestHostContext).client;
}

export function SelfTestProvider({
  adapter,
  children,
}: {
  adapter?: SelfTestHostAdapter;
  children: ReactNode;
}) {
  const hasToast = useHasToastProvider();
  const activeI18n = adapter?.i18n ?? defaultI18n;
  const language = adapter?.language;

  useEffect(() => {
    if (language && activeI18n.resolvedLanguage !== language) {
      void activeI18n.changeLanguage(language);
    }
  }, [activeI18n, language]);

  const value = useMemo<ResolvedSelfTestHost>(() => {
    const client = adapter?.transport
      ? createSelfTestClient(adapter.transport)
      : moduleDefaultClient;
    return {
      client,
      adbSetup: adapter?.adbSetup,
      transport: adapter?.transport ?? fallbackTransport,
      copyText: adapter?.copyText ?? defaultCopyText,
      revealPath:
        adapter?.revealPath ??
        ((path: string) => Promise.resolve(defaultRevealPath(path))),
      storageKeyPrefix: adapter?.storageKeyPrefix ?? "spm.selftest",
      sessionStorageKey: adapter?.sessionStorageKey,
    };
  }, [
    adapter?.adbSetup,
    adapter?.transport,
    adapter?.copyText,
    adapter?.revealPath,
    adapter?.storageKeyPrefix,
    adapter?.sessionStorageKey,
  ]);

  let content: ReactNode = (
    <SelfTestHostContext.Provider value={value}>
      {children}
    </SelfTestHostContext.Provider>
  );

  if (adapter?.toast) {
    content = (
      <ToastApiOverrideProvider api={adapter.toast}>
        {content}
      </ToastApiOverrideProvider>
    );
  } else if (!hasToast) {
    content = <ToastProvider>{content}</ToastProvider>;
  }

  if (adapter?.i18n) {
    content = <I18nextProvider i18n={adapter.i18n}>{content}</I18nextProvider>;
  }

  return content;
}
