import { FirmwareSourcePicker } from "@/components/flash/firmware-source-picker";
import { MonoList } from "@/components/self-test/filterable-mono-list";
import { createRoot } from "react-dom/client";
import { KeyValueList } from "@/components/self-test/key-value-list";
import { FilterableMonoList } from "@/components/self-test/filterable-mono-list";
import { PathDisplay } from "@/components/flash/path-display";
import { CopyPre } from "@/components/ui/copy-pre";
import { Badge } from "@/components/ui/badge";
import { ToastProvider } from "@/components/ui/toast";

export function mountCopyLayout() {
  const container = document.createElement("section");
  container.id = "copy-layout";
  container.className = "selftest-detail";
  container.style.setProperty("--selftest-panel-pad", "12px");
  document.body.append(container);
  const longValue = "com.example.system.".repeat(14) + "service";
  createRoot(container).render(
    <ToastProvider>
      <KeyValueList
        items={[
          { key: "model", label: "设备型号", value: "Y32" },
          {
            key: "patch",
            label: "安全补丁",
            value: "2026-12-01",
            badge: (
              <Badge variant="outline" className="selftest-patch-pill">
                剩余 75 天
              </Badge>
            ),
          },
          { key: "build", label: "版本号", value: "BP2A.250605.031" },
          { key: "fingerprint", label: "构建指纹", value: longValue },
        ]}
      />
      <FilterableMonoList
        items={[
          "android",
          "com.android.bluetooth",
          "com.android.calendar",
          longValue,
        ]}
        filter=""
        onFilterChange={() => {}}
        placeholder="过滤当前列表…"
        emptyText=""
        panelId="packages"
        tabId="tab-packages"
      />
      <PathDisplay path="/tmp/build.zip" label="文件" />
      <PathDisplay path={"/tmp/" + longValue + ".zip"} label="文件" />
      <section className="selftest-drm-section">
        <CopyPre text="ro.build.id=XYZ" />
        <CopyPre text={longValue} />
      </section>
    </ToastProvider>,
  );
}

export function measureCopyLayout(container: HTMLElement) {
  const pairs = [
    [".selftest-kv-value", ".selftest-copy-value"],
    [".selftest-mono-item-text", ".selftest-mono-item-icon"],
    ["button[aria-expanded]", '[data-slot="button"]:not([aria-expanded])'],
    ["pre", ".selftest-pre-copy"],
  ];
  const failures: string[] = [];
  for (const [selector, action] of pairs) {
    const elements = container.querySelectorAll(selector);
    if (!elements.length) failures.push("Missing " + selector);
    elements.forEach((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const text = range.getBoundingClientRect();
      const box = el.getBoundingClientRect();
      const icon = el
        .parentElement!.querySelector(action)!
        .getBoundingClientRect();
      const multiline = range.getClientRects().length > 1;
      const gap =
        icon.left - (multiline ? box.right : Math.min(text.right, box.right));
      if (
        gap < 2 ||
        gap > 18 ||
        icon.top >= box.bottom ||
        icon.bottom <= box.top ||
        icon.right > container.getBoundingClientRect().right
      ) {
        failures.push(
          selector +
            " " +
            el.textContent?.slice(0, 18) +
            " gap=" +
            gap.toFixed(1),
        );
      }
    });
  }
  if (container.scrollWidth > container.clientWidth)
    failures.push("Horizontal overflow");
  return failures;
}

export function mountLongNames() {
  const container = document.createElement("section");
  container.id = "long-names";
  container.className = "selftest-detail";
  document.body.append(container);
  const name = "ProductionRelease".repeat(6);
  const noop = () => {};
  const entries = Array.from({ length: 6 }, (_, index) => ({
    key: String(index),
    kind: "download",
    sourcePath: "/src/" + index,
    fileName: name + index + ".zip",
    payloadPath: "/cache/" + index,
    sourceSize: 10,
    sourceMtimeHigh: 0,
    sourceMtimeLow: 0,
    cachedBytes: 10,
    sha256: null,
    verified: true,
    pinned: false,
    createdAt: "2026-01-01",
    lastUsedAt: "2026-01-01",
    hits: 1,
  }));
  createRoot(container).render(
    <ToastProvider>
      <button className="selftest-record-btn">
        <div className="selftest-record-top">
          <strong>
            <span>{name}</span>
          </strong>
        </div>
        <div className="selftest-record-meta">
          <span className="selftest-record-build">{name}</span>
          <time>12:30</time>
        </div>
      </button>
      <button className="selftest-launcher-row">
        <span>位置</span>
        <strong>{name}</strong>
        <span className="selftest-launcher-item-comp">{name}</span>
      </button>
      <MonoList items={[name]} query="" tone="add" />
      <MonoList items={[name]} query="" tone="del" />
      <FirmwareSourcePicker
        path=""
        busy={false}
        inspectError=""
        remoteRoute={null}
        approvedRootBanner={false}
        approveRootError=""
        showDownload={false}
        downloadProgress={null}
        downloading={false}
        cancellingDownload={false}
        hasResolved={false}
        recentPaths={["/tmp/" + name + ".zip"]}
        cachedEntries={entries}
        onPathChange={noop}
        onInspect={noop}
        onPasteLink={noop}
        onBrowse={noop}
        onDownloadAndInspect={noop}
        onApproveSuggestedRoot={noop}
        onDismissRemoteRoute={noop}
        onCancelDownload={noop}
        onSelectRecent={noop}
        onUseCachedEntry={noop}
      />
    </ToastProvider>,
  );
}
