import type { SelfTestRecord, SelfTestSummary } from "@/api/self_test";

export type ModelIdentity = {
  model?: string;
  device?: string;
  model_code?: string;
  soc_model?: string;
};

export function cleanIdentity(value?: string) {
  const text = value?.trim() ?? "";
  return text === "(not set)" ? "" : text;
}

export function modelKey(value?: string) {
  return cleanIdentity(value)
    .toLowerCase()
    .split(/[ _]+/)
    .filter(Boolean)
    .join(" ");
}

export function codeKey(value?: string) {
  return cleanIdentity(value).replace(/[A-Z]/g, (c) => c.toLowerCase());
}

export function modelLabel(record: ModelIdentity) {
  return cleanIdentity(record.model_code) || cleanIdentity(record.model);
}

export function deviceIdentity(
  record: Pick<SelfTestRecord, "fields" | "model_code" | "cdd_props">,
): ModelIdentity {
  return {
    model: record.fields.model,
    device:
      cleanIdentity(record.fields.device) ||
      cleanIdentity(record.cdd_props?.["ro.product.device"]),
    soc_model: record.fields.soc_model,
    model_code: record.model_code,
  };
}

function conflict(a?: string, b?: string) {
  return Boolean(a && b && a !== b);
}

export function hardwareConflict(a: ModelIdentity, b: ModelIdentity) {
  return (
    conflict(modelKey(a.model), modelKey(b.model)) ||
    conflict(codeKey(a.device), codeKey(b.device)) ||
    conflict(codeKey(a.soc_model), codeKey(b.soc_model))
  );
}

export type MatchGrade =
  "conflict" | "ambiguous" | "weak" | "compatible" | "exact" | "confirmed";

export function identityContext(
  target: ModelIdentity,
  history: ModelIdentity[],
) {
  const model = modelKey(target.model),
    device = codeKey(target.device),
    chip = codeKey(target.soc_model);
  const chips = new Set<string>(),
    projects = new Map<string, string>();
  for (const row of history) {
    if (
      !model ||
      modelKey(row.model) !== model ||
      conflict(device, codeKey(row.device))
    )
      continue;
    const otherChip = codeKey(row.soc_model);
    if (otherChip) chips.add(otherChip);
    if (conflict(chip, otherChip)) continue;
    const project = cleanIdentity(row.model_code);
    if (project) projects.set(codeKey(project), project);
  }
  if (chip) chips.add(chip);
  const project = cleanIdentity(target.model_code);
  if (project) projects.set(codeKey(project), project);
  return { chips, projects };
}

export function matchGrade(
  a: ModelIdentity,
  b: ModelIdentity,
  context?: ReturnType<typeof identityContext>,
): MatchGrade {
  const left = codeKey(a.model_code),
    right = codeKey(b.model_code);
  if (hardwareConflict(a, b) || conflict(left, right)) return "conflict";
  if (!modelKey(a.model) || !modelKey(b.model)) return "weak";
  const knownChip = Boolean(codeKey(a.soc_model) && codeKey(b.soc_model));
  const confirmed = Boolean(left && right);
  if (
    context &&
    ((!knownChip && context.chips.size > 1) ||
      (!confirmed && context.projects.size > 1))
  )
    return "ambiguous";
  const devices = codeKey(a.device) && codeKey(b.device);
  if (!devices && !confirmed) return "weak";
  if (!devices || !knownChip) return "compatible";
  return confirmed ? "confirmed" : "exact";
}

export const gradeRank = {
  conflict: 0,
  ambiguous: 0,
  weak: 0,
  compatible: 1,
  exact: 2,
  confirmed: 3,
};
export function sameModel(a?: ModelIdentity | null, b?: ModelIdentity | null) {
  if (!a || !b || hardwareConflict(a, b)) return false;
  const left = codeKey(a.model_code),
    right = codeKey(b.model_code);
  if (conflict(left, right)) return false;
  return Boolean(modelKey(a.model) && modelKey(b.model));
}

export function mappingKey(prefix: string, identity: ModelIdentity) {
  const model = modelKey(identity.model),
    device = codeKey(identity.device);
  return model && device
    ? prefix +
        ".project.v1." +
        JSON.stringify([model, device, codeKey(identity.soc_model)])
    : "";
}

export function readMapping(storageKey: string) {
  try {
    return storageKey ? localStorage.getItem(storageKey) : null;
  } catch {
    return null;
  }
}

export function resolveMapping(
  prefix: string,
  identity: ModelIdentity,
  history: ModelIdentity[],
) {
  const exact = mappingKey(prefix, identity);
  if (!exact) return { key: "", writeKey: "", code: null };
  const fallback = { key: exact, writeKey: exact, code: readMapping(exact) };
  const chip = codeKey(identity.soc_model);
  const { chips } = identityContext(identity, history);
  const variants = new Map<string, string>();
  const start = prefix + ".project.v1.";
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k?.startsWith(start)) continue;
      let parts: unknown;
      try {
        parts = JSON.parse(k.slice(start.length));
      } catch {
        continue;
      }
      if (
        !Array.isArray(parts) ||
        parts.length !== 3 ||
        parts[0] !== modelKey(identity.model) ||
        parts[1] !== codeKey(identity.device) ||
        typeof parts[2] !== "string"
      )
        continue;
      if (parts[2]) chips.add(parts[2]);
      variants.set(parts[2], k);
    }
  } catch {
    return fallback;
  }
  if (chips.size > 1)
    return chip
      ? { ...fallback, writeKey: exact }
      : { key: "", writeKey: "", code: null, ambiguous: true };
  const variant =
    variants.get(chip) || variants.get([...chips][0]) || variants.get("");
  if (!variant) return { ...fallback, writeKey: exact };
  const code = readMapping(variant);
  if (
    !chip &&
    [...variants.values()].some(
      (k) => codeKey(readMapping(k) ?? "") !== codeKey(code ?? ""),
    )
  )
    return { key: "", writeKey: "", code: null, ambiguous: true };
  return { key: variant, writeKey: chip ? exact : variant, code };
}

function pathComponents(raw: string) {
  let path = raw
    .trim()
    .replace(/^["']+|["']+$/g, "")
    .replaceAll("\\", "/");
  path = path.replace(/^\/\/\?\/unc\//i, "//").replace(/^\/\/\?\//, "");
  const parts = path.split("/").filter(Boolean);
  if (path.startsWith("//")) parts.splice(0, 2);
  else if (/^[a-z]:$/i.test(parts[0] ?? "")) parts.shift();
  const names: string[] = [];
  for (const part of parts) {
    if (part === "..") names.pop();
    else if (part !== ".") {
      names.push(codeKey(part));
      if (/\.zip$/i.test(part)) {
        names.push(codeKey(part.replace(/\.zip$/i, "")));
      }
    }
  }
  return new Set(names);
}

export type Suggestion = { code: string; source: "local" | "history" | "path" };
export function suggestProject(
  identity: ModelIdentity,
  records: SelfTestSummary[],
  path: string,
  remembered: string | null,
): Suggestion | null {
  const model = modelKey(identity.model),
    device = codeKey(identity.device),
    chip = codeKey(identity.soc_model);
  if (model && device) {
    const matches = records.filter(
      (r) => modelKey(r.model) === model && codeKey(r.device) === device,
    );
    const context = identityContext({ ...identity, model_code: "" }, matches);
    if (!chip && context.chips.size > 1) return null;
    const compatible = matches.filter(
      (r) =>
        !hardwareConflict(identity, r) &&
        (!chip || context.chips.size <= 1 || codeKey(r.soc_model)),
    );
    const codes = new Map<string, string>();
    for (const r of compatible) {
      const code = cleanIdentity(r.model_code);
      if (code) codes.set(codeKey(code), code);
    }
    if (
      remembered &&
      !matches.some(
        (r) =>
          codeKey(r.model_code) === codeKey(remembered) &&
          hardwareConflict(identity, r) &&
          !codes.has(codeKey(remembered)),
      )
    )
      return { code: remembered, source: "local" };
    if (codes.size > 1) return null;
    if (codes.size === 1)
      return { code: [...codes.values()][0], source: "history" };
  }
  const parts = pathComponents(path);
  const codes = new Map<string, string>();
  for (const r of records) {
    const code = cleanIdentity(r.model_code);
    if (!code || !parts.has(codeKey(code)) || hardwareConflict(identity, r))
      continue;
    codes.set(codeKey(code), code);
  }
  return codes.size === 1
    ? { code: [...codes.values()][0], source: "path" }
    : null;
}
