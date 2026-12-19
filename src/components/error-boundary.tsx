import { Component, type ErrorInfo, type ReactNode } from "react";
import { appendAppLog } from "@/api/shell";
import { formatErrorMessage, formatErrorWithStack } from "@/api/transport";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<
  { children: ReactNode },
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { hasError: false, message: "" };

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return {
      hasError: true,
      message: formatErrorMessage(error),
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    const componentFrame = info.componentStack
      ? info.componentStack
          .split("\n")
          .map((line) => line.trim())
          .filter(Boolean)
          .slice(0, 2)
          .join(" <- ")
      : "";
    const detail = componentFrame
      ? `${formatErrorWithStack(error, 3)} | component=${componentFrame}`
      : formatErrorWithStack(error, 3);
    void appendAppLog("ERROR", "react", detail);
  }

  render(): ReactNode {
    if (!this.state.hasError) return this.props.children;
    return (
      <main
        role="alert"
        className="flex min-h-screen flex-col items-center justify-center gap-4 p-6 text-center"
      >
        <div className="grid max-w-md gap-2">
          <h1 className="text-lg font-semibold">{t("app.crashTitle")}</h1>
          <p className="text-sm text-muted-foreground">{t("app.crashDesc")}</p>
          {this.state.message ? (
            <code className="break-all rounded-md border px-3 py-2 text-xs">
              {this.state.message}
            </code>
          ) : null}
        </div>
        <Button type="button" onClick={() => window.location.reload()}>
          {t("app.reload")}
        </Button>
      </main>
    );
  }
}
