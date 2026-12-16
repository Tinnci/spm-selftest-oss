import * as React from "react";
import { useTranslation } from "react-i18next";
import { Toast as ToastPrimitive } from "@base-ui/react/toast";
import { t } from "@/i18n";

export type ToastType = "info" | "success" | "warning" | "error";

export type ToastAction = {
  label: string;
  onClick: () => void;
};

export type ToastOptions = {
  type?: ToastType;
  description?: string;
  action?: ToastAction;
  timeout?: number;
  priority?: "low" | "high";
};

export type ToastApi = {
  show: (title: string, options?: ToastOptions | ToastType) => void;
  success: (title: string, options?: Omit<ToastOptions, "type">) => void;
  warning: (title: string, options?: Omit<ToastOptions, "type">) => void;
  error: (title: string, options?: Omit<ToastOptions, "type">) => void;
  info: (title: string, options?: Omit<ToastOptions, "type">) => void;
};

export const ToastApiContext = React.createContext<ToastApi>({
  show: () => {},
  success: () => {},
  warning: () => {},
  error: () => {},
  info: () => {},
});

const ToastMountedContext = React.createContext(false);

export function useHasToastProvider() {
  return React.useContext(ToastMountedContext);
}

export function ToastApiOverrideProvider({
  api,
  children,
}: {
  api: ToastApi;
  children: React.ReactNode;
}) {
  return (
    <ToastMountedContext.Provider value={true}>
      <ToastApiContext.Provider value={api}>
        {children}
      </ToastApiContext.Provider>
    </ToastMountedContext.Provider>
  );
}

export function useToast() {
  return React.useContext(ToastApiContext);
}

function ToastList() {
  useTranslation();
  const { toasts } = ToastPrimitive.useToastManager();
  return (
    <>
      {toasts.map((toast) => (
        <ToastPrimitive.Root
          key={toast.id}
          toast={toast}
          className="ui-toast"
          data-tone={toast.type ?? "info"}
        >
          <ToastPrimitive.Content className="ui-toast-content">
            <div className="ui-toast-copy">
              <ToastPrimitive.Title className="ui-toast-title" />
              <ToastPrimitive.Description className="ui-toast-description" />
            </div>
            <ToastPrimitive.Action className="ui-toast-action" />
            <ToastPrimitive.Close
              className="ui-toast-close"
              aria-label={t("controls.dismiss")}
            >
              ×
            </ToastPrimitive.Close>
          </ToastPrimitive.Content>
        </ToastPrimitive.Root>
      ))}
    </>
  );
}

function ToastBridge({ children }: { children: React.ReactNode }) {
  const manager = ToastPrimitive.useToastManager();
  const api = React.useMemo<ToastApi>(() => {
    const add = (title: string, options?: ToastOptions | ToastType) => {
      const opts: ToastOptions =
        typeof options === "string" ? { type: options } : (options ?? {});
      const id = manager.add({
        title,
        description: opts.description,
        type: opts.type ?? "info",
        timeout: opts.timeout ?? 2200,
        priority: opts.priority,
        actionProps: opts.action
          ? {
              children: opts.action.label,
              onClick: () => {
                manager.close(id);
                opts.action?.onClick();
              },
            }
          : undefined,
      });
    };
    return {
      show: add,
      success: (title, options) => add(title, { ...options, type: "success" }),
      warning: (title, options) =>
        add(title, { timeout: 4500, ...options, type: "warning" }),
      error: (title, options) =>
        add(title, {
          timeout: 6000,
          priority: "high",
          ...options,
          type: "error",
        }),
      info: (title, options) => add(title, { ...options, type: "info" }),
    };
  }, [manager]);
  return (
    <ToastMountedContext.Provider value={true}>
      <ToastApiContext.Provider value={api}>
        {children}
      </ToastApiContext.Provider>
    </ToastMountedContext.Provider>
  );
}

export function ToastProvider({ children }: { children: React.ReactNode }) {
  return (
    <ToastPrimitive.Provider timeout={2200} limit={4}>
      <ToastBridge>{children}</ToastBridge>
      <ToastPrimitive.Portal>
        <ToastPrimitive.Viewport className="ui-toast-viewport">
          <ToastList />
        </ToastPrimitive.Viewport>
      </ToastPrimitive.Portal>
    </ToastPrimitive.Provider>
  );
}
