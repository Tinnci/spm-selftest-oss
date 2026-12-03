export type Theme = "light" | "dark";

const storageKey = "spm.selftest.theme.v1";

function hasStoredTheme(): boolean {
  try {
    const value = window.localStorage.getItem(storageKey);
    return value === "dark" || value === "light";
  } catch {
    return false;
  }
}

function systemTheme(): Theme {
  if (typeof window === "undefined") return "light";
  return window.matchMedia?.("(prefers-color-scheme: dark)")?.matches
    ? "dark"
    : "light";
}

function stored(): Theme {
  try {
    const value = window.localStorage.getItem(storageKey);
    if (value === "dark" || value === "light") return value;
  } catch {}
  return systemTheme();
}

let theme = stored();
const apply = () =>
  document.documentElement.classList.toggle("dark", theme === "dark");

export const themePreference = () => theme;

export function setTheme(value: Theme) {
  theme = value;
  apply();
  try {
    window.localStorage.setItem(storageKey, value);
  } catch {}
}

apply();

if (typeof window !== "undefined") {
  const mql = window.matchMedia?.("(prefers-color-scheme: dark)");
  const onSystemThemeChange = (event: MediaQueryListEvent) => {
    if (hasStoredTheme()) return;
    theme = event.matches ? "dark" : "light";
    apply();
  };
  mql?.addEventListener?.("change", onSystemThemeChange);
  import.meta.hot?.dispose(() => {
    mql?.removeEventListener?.("change", onSystemThemeChange);
  });
}
