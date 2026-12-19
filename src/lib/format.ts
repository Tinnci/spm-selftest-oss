import { locale } from "@/i18n";

export function formatLocaleNumber(value: number, lang?: string): string {
  try {
    return new Intl.NumberFormat(lang || locale()).format(value);
  } catch {
    return String(value);
  }
}

export function formatLocaleDateTime(
  value: string | number | Date,
  lang?: string,
  options: Intl.DateTimeFormatOptions = {
    dateStyle: "medium",
    timeStyle: "short",
  },
): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    return typeof value === "string" ? value : "";
  }
  try {
    return new Intl.DateTimeFormat(lang || locale(), options).format(date);
  } catch {
    return date.toISOString();
  }
}
