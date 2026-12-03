import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";

export function onCaptionMax(
  onState: (state: "hover" | "pressed" | "") => void,
) {
  return listen<string>("caption-max", ({ payload }) =>
    onState(
      payload === "down" ? "pressed" : payload === "leave" ? "" : "hover",
    ),
  );
}

export function watchWindow(
  onMaximized: (value: boolean) => void,
  onInactive: (value: boolean) => void,
) {
  const win = getCurrentWindow();
  let stop = false;
  let resized: (() => void) | undefined;
  let focused: (() => void) | undefined;
  const safeUnlisten = (fn: (() => void) | undefined) => {
    if (!fn) return;
    try {
      fn();
    } catch {}
  };
  const sync = () =>
    void win
      .isMaximized()
      .then((value) => {
        if (!stop) onMaximized(value);
      })
      .catch(() => {});
  sync();
  void win
    .onResized(sync)
    .then((fn) => {
      if (stop) safeUnlisten(fn);
      else resized = fn;
    })
    .catch(() => undefined);
  void win
    .onFocusChanged(({ payload }) => {
      if (!stop) onInactive(!payload);
    })
    .then((fn) => {
      if (stop) safeUnlisten(fn);
      else focused = fn;
    })
    .catch(() => undefined);
  return () => {
    stop = true;
    safeUnlisten(resized);
    safeUnlisten(focused);
  };
}

export function minimizeWindow() {
  return getCurrentWindow().minimize();
}

export function toggleMaximizeWindow() {
  return getCurrentWindow().toggleMaximize();
}

export function closeWindow() {
  return getCurrentWindow().close();
}
