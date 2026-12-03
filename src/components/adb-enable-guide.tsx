import { AlertTriangle, ChevronRight, Info, Smartphone } from "lucide-react";
import { useTranslation } from "react-i18next";
import { cn } from "cn";

export function AdbEnableGuide({
  mode,
  watching = false,
  collapsible = false,
  defaultOpen = false,
  className,
}: {
  mode: "unauthorized" | "enable" | "postWipe";
  watching?: boolean;
  collapsible?: boolean;
  defaultOpen?: boolean;
  className?: string;
}) {
  const { t } = useTranslation();

  if (mode === "unauthorized") {
    const steps = [
      t("adbGuide.unauthorized.step1", {
        defaultValue: "Unlock the phone screen.",
      }),
      t("adbGuide.unauthorized.step2", {
        defaultValue: 'Check "Always allow from this computer" and tap Allow.',
      }),
      t("adbGuide.unauthorized.step3", {
        defaultValue:
          "If no prompt appears, replug the USB cable or switch USB mode to File Transfer (MTP).",
      }),
    ];

    return (
      <div
        role="alert"
        data-slot="adb-enable-guide"
        data-mode="unauthorized"
        className={cn(
          "grid gap-2 rounded-lg border border-[var(--warning-border)] bg-[var(--warning-surface)] p-3 text-xs text-[var(--warning-strong)]",
          className,
        )}
      >
        <div className="flex flex-wrap items-center gap-2">
          <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
          <strong className="font-semibold">
            {t("adbGuide.unauthorized.title", {
              defaultValue: "Approve USB debugging on the phone",
            })}
          </strong>
          {watching ? (
            <span className="ml-auto inline-flex items-center gap-1.5 rounded-full border border-[var(--warning-border)] bg-background/60 px-2 py-0.5 text-[11px] font-medium">
              <span
                className="size-1.5 rounded-full bg-[var(--warning-strong)] motion-safe:animate-pulse"
                aria-hidden="true"
              />
              {t("adbGuide.unauthorized.listening", {
                defaultValue: "Listening for approval…",
              })}
            </span>
          ) : null}
        </div>
        <ol className="m-0 grid list-none gap-1.5 p-0">
          {steps.map((step, index) => (
            <li key={index} className="flex items-start gap-2 leading-relaxed">
              <span
                className="mt-0.5 inline-grid size-4 shrink-0 place-items-center rounded-full border border-[var(--warning-border)] bg-background/50 text-[10px] font-semibold"
                aria-hidden="true"
              >
                {index + 1}
              </span>
              <span>{step}</span>
            </li>
          ))}
        </ol>
      </div>
    );
  }

  const enableSteps = [
    t("adbGuide.enable.step1", {
      defaultValue: "Open Settings → About phone.",
    }),
    t("adbGuide.enable.step2", {
      defaultValue:
        'Tap Build number 7 times until "You are now a developer!" appears.',
    }),
    t("adbGuide.enable.step3", {
      defaultValue:
        "Go to Settings → System → Developer options and turn on USB debugging.",
    }),
    t("adbGuide.enable.step4", {
      defaultValue: "Reconnect USB and tap Allow on the authorization prompt.",
    }),
  ];

  const enableToggleLabel = t("adbGuide.enable.toggle", {
    defaultValue: "How to enable USB Debugging",
  });

  const enableStepList = (
    <ol className="m-0 grid list-none gap-1.5 p-0 text-muted-foreground">
      {enableSteps.map((step, index) => (
        <li key={index} className="flex items-start gap-2 leading-relaxed">
          <span
            className="mt-0.5 inline-grid size-4 shrink-0 place-items-center rounded-full border border-border bg-background text-[10px] font-semibold text-foreground"
            aria-hidden="true"
          >
            {index + 1}
          </span>
          <span>{step}</span>
        </li>
      ))}
    </ol>
  );

  if (mode === "postWipe") {
    return (
      <div
        data-slot="adb-enable-guide"
        data-mode="postWipe"
        className={cn(
          "grid gap-2 rounded-lg border border-border bg-muted/35 p-3 text-xs text-muted-foreground",
          className,
        )}
      >
        <div className="flex items-start gap-2 text-foreground">
          <Info
            className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
            aria-hidden="true"
          />
          <p className="m-0 leading-relaxed">
            {t("adbGuide.postWipe.note", {
              defaultValue:
                "If userdata was wiped, complete initial setup and re-enable USB Debugging before running Self-Test.",
            })}
          </p>
        </div>
        <details open={defaultOpen || undefined} className="group">
          <summary className="flex cursor-pointer list-none items-center gap-1.5 py-0.5 font-medium text-foreground select-none [&::-webkit-details-marker]:hidden">
            <ChevronRight
              className="size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 group-open:rotate-90"
              aria-hidden="true"
            />
            <span>{enableToggleLabel}</span>
          </summary>
          <div className="pt-2">{enableStepList}</div>
        </details>
      </div>
    );
  }

  if (collapsible) {
    return (
      <details
        open={defaultOpen || undefined}
        data-slot="adb-enable-guide"
        data-mode="enable"
        className={cn(
          "group rounded-lg border border-border bg-muted/35 text-xs",
          className,
        )}
      >
        <summary className="flex cursor-pointer list-none items-center gap-1.5 px-3 py-2 font-medium text-foreground select-none [&::-webkit-details-marker]:hidden">
          <ChevronRight
            className="size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 group-open:rotate-90"
            aria-hidden="true"
          />
          <span>{enableToggleLabel}</span>
        </summary>
        <div className="px-3 pb-3">{enableStepList}</div>
      </details>
    );
  }

  return (
    <div
      data-slot="adb-enable-guide"
      data-mode="enable"
      className={cn(
        "grid gap-2 rounded-lg border border-border bg-muted/35 p-3 text-xs",
        className,
      )}
    >
      <div className="flex items-center gap-1.5 font-medium text-foreground">
        <Smartphone
          className="size-3.5 shrink-0 text-muted-foreground"
          aria-hidden="true"
        />
        <span>{enableToggleLabel}</span>
      </div>
      {enableStepList}
    </div>
  );
}
