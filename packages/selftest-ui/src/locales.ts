import type { i18n as I18nInstance } from "i18next";
import rawEn from "../../../src/locales/en.json";
import rawZhCN from "../../../src/locales/zh-CN.json";

const ALLOWED_PREFIXES = [
  "selftest.",
  "adbGuide.",
  "controls.",
  "context.",
  "settings.recordTags",
  "settings.xlsx",
];

const ALLOWED_EXACT = new Set(["settings.reveal"]);

function pickSelfTestKeys(
  source: Record<string, string>,
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(source)) {
    if (
      ALLOWED_EXACT.has(key) ||
      ALLOWED_PREFIXES.some((prefix) => key.startsWith(prefix))
    ) {
      result[key] = value;
    }
  }
  return result;
}

export const en: Record<string, string> = pickSelfTestKeys(rawEn);
export const zhCN: Record<string, string> = pickSelfTestKeys(rawZhCN);

export const selftestLocales = {
  en,
  "zh-CN": zhCN,
} as const;

export function registerSelfTestLocales(
  instance: I18nInstance,
  namespace = "translation",
): void {
  instance.addResourceBundle("en", namespace, en, true, false);
  instance.addResourceBundle("zh-CN", namespace, zhCN, true, false);
}
