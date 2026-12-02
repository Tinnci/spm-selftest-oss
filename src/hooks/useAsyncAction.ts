import { useCallback, useState } from "react";

function defaultFormatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function useAsyncAction(
  formatError: (error: unknown) => string = defaultFormatError,
) {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");

  const run = useCallback(
    async <T>(fn: () => Promise<T>): Promise<T | null> => {
      setBusy(true);
      setStatus("");
      try {
        return await fn();
      } catch (error) {
        setStatus(formatError(error));
        return null;
      } finally {
        setBusy(false);
      }
    },
    [formatError],
  );

  return { busy, status, setStatus, run };
}
