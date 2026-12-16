import { createRoot } from "react-dom/client";
import { createRef } from "react";
import {
  ChecksPanel,
  type ChecksPanelHandle,
} from "@/components/self-test/checks-panel";

export function mountChecksPanel() {
  const host = document.createElement("div");
  host.id = "checks-sample";
  host.className = "selftest-root";
  host.style.cssText = "position:fixed;inset:0;z-index:9999;display:block";
  host.dataset.jumps = "0";
  document.body.append(host);
  const root = createRoot(host);
  const ref = createRef<ChecksPanelHandle>();
  root.render(
    <>
      <button data-focus-issues onClick={() => ref.current?.focusIssues()}>
        定位问题
      </button>
      <ChecksPanel
        ref={ref}
        recordId="sample"
        groups={{
          error: [
            {
              level: "error",
              code: "crypto_not_encrypted",
              params: { value: "unencrypted" },
            },
          ],
          warn: [
            {
              level: "warn",
              code: "preview_sdk_nonzero",
              params: { value: "1" },
            },
          ],
          pass: [],
        }}
        loading={false}
        checking={false}
        recheckDisabled={false}
        onRecheck={() => {}}
        getAction={(check) =>
          check.level === "error"
            ? {
                label: "查看详情",
                run: () => {
                  host.dataset.jumps = String(Number(host.dataset.jumps) + 1);
                },
              }
            : undefined
        }
      />
    </>,
  );
  return () => {
    root.unmount();
    host.remove();
  };
}
