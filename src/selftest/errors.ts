import { i18n, t } from "../i18n";

type BackendError = { code?: unknown; message?: unknown };

const DETAIL_ERROR_CODES = new Set([
  "source_access_denied",
  "source_unreachable",
  "source_io_failed",
  "read_dir_failed",
]);

function known(code: string): boolean {
  return i18n.exists(`selftest.error.${code}`);
}

export function errorText(error: unknown): string {
  if (typeof error === "string" && error.trim()) return error;
  if (error && typeof error === "object") {
    const value = error as BackendError;
    const message =
      typeof value.message === "string" && value.message.trim()
        ? value.message.trim()
        : "";
    if (typeof value.code === "string" && known(value.code)) {
      const text = t(`selftest.error.${value.code}`);
      if (message && DETAIL_ERROR_CODES.has(value.code)) {
        return `${text} (${message})`;
      }
      return text;
    }
    if (message) {
      return message;
    }
  }
  return t("selftest.error.unknown");
}
