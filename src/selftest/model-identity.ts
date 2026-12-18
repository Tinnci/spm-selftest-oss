import type { SelfTestRecord, SelfTestSummary } from "@/api/self_test";

export type ModelIdentity = {
  model?: string;
  device?: string;
  model_code?: string;
  soc_model?: string;
};

function clean(value?: string) {
  const text = value?.trim() ?? "";
  return text === "(not set)" ? "" : text;
}

export function modelKey(value?: string) {
  return clean(value).toLowerCase().split(/[ _]+/).filter(Boolean).join(" ");
}

function key(value?: string) {
  return clean(value).replace(/[A-Z]/g, (letter) => letter.toLowerCase());
}

export function modelLabel(record: ModelIdentity) {
  return clean(record.model_code) || clean(record.model);
}

export function deviceIdentity(record: SelfTestRecord): ModelIdentity {
  return {
    model: record.fields.model,
    device: record.fields.device ?? record.cdd_props?.["ro.product.device"],
    soc_model: record.fields.soc_model,
    model_code: record.model_code,
  };
}

export function sameModel(
  left?: ModelIdentity | null,
  right?: ModelIdentity | null,
) {
  if (!left || !right) return false;
  const model = modelKey(left.model);
  if (!model || model !== modelKey(right.model)) return false;
  return (["device", "model_code", "soc_model"] as const).every((field) => {
    const a = key(left[field]),
      b = key(right[field]);
    return !a || !b || a === b;
  });
}

export function mappingKey(prefix: string, identity: ModelIdentity) {
  const model = modelKey(identity.model),
    device = key(identity.device);
  return model && device
    ? prefix +
        ".project.v1." +
        JSON.stringify([model, device, key(identity.soc_model)])
    : "";
}

export function readMapping(storageKey: string) {
  try {
    return storageKey ? localStorage.getItem(storageKey) : null;
  } catch {
    return null;
  }
}

export type Suggestion = { code: string; source: "local" | "history" | "path" };
export function suggestProject(
  identity: ModelIdentity,
  records: SelfTestSummary[],
  path: string,
  remembered: string | null,
): Suggestion | null {
  const model = modelKey(identity.model),
    device = key(identity.device);
  if (model && device) {
    if (remembered !== null)
      return remembered ? { code: remembered, source: "local" } : null;
    const matches = records.filter(
      (r) => modelKey(r.model) === model && key(r.device) === device,
    );
    const chips = new Set(matches.map((r) => key(r.soc_model)).filter(Boolean));
    if (!key(identity.soc_model) && chips.size > 1) return null;
    const projects = new Map<string, string>();
    for (const r of matches) {
      if (!sameModel({ ...identity, model_code: "" }, r)) continue;
      const code = clean(r.model_code);
      if (code) projects.set(key(code), code);
    }
    if (projects.size > 1) return null;
    if (projects.size === 1)
      return { code: [...projects.values()][0], source: "history" };
    if (
      matches.length &&
      !matches.some((r) => sameModel({ ...identity, model_code: "" }, r))
    )
      return null;
  }
  const parts = path
    .trim()
    .replace(/^["']+|["']+$/g, "")
    .split(/[\\/]/)
    .filter(Boolean)
    .slice(-2)
    .map((v) => key(v.replace(/\.zip$/i, "")));
  const codes = new Map<string, string>();
  for (const r of records) {
    const code = clean(r.model_code);
    if (!code || !parts.includes(key(code))) continue;
    if (model && !sameModel({ ...identity, model_code: "" }, r)) continue;
    codes.set(key(code), code);
  }
  return codes.size === 1
    ? { code: [...codes.values()][0], source: "path" }
    : null;
}
