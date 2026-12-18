import type { DragDropEvent } from "@tauri-apps/api/webview";

const eventName = "selftest:preflight-drop";

export function offerPreflightDrop(payload: DragDropEvent) {
  if (payload.type === "over") return false;
  return !window.dispatchEvent(
    new CustomEvent(eventName, { detail: payload, cancelable: true }),
  );
}

export function listenForPreflightDrop(
  receive: (payload: DragDropEvent) => void,
) {
  const handle = (event: Event) => {
    event.preventDefault();
    receive((event as CustomEvent<DragDropEvent>).detail);
  };
  window.addEventListener(eventName, handle);
  return () => window.removeEventListener(eventName, handle);
}
