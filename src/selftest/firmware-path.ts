import type { CacheEntry, FirmwareCacheOverview } from "@/api/flash";

const storageKey = "spm-firmware-origins-v1";
export const filename = (path: string) =>
  path.split(/[\\/]/).filter(Boolean).pop() || path;
const pathKey = (path: string) =>
  /^[a-z]:[\\/]|^\\\\/i.test(path)
    ? path.replaceAll("/", "\\").toLowerCase()
    : path;

export function firmwareOrigin(path: string, entries: CacheEntry[] = []) {
  let sources: Map<string, string>;
  try {
    sources = new Map(JSON.parse(localStorage.getItem(storageKey) ?? "[]"));
  } catch {
    sources = new Map();
  }
  for (const entry of entries)
    sources.set(pathKey(entry.payloadPath), entry.sourcePath);
  let current = path;
  for (let depth = 0; depth < 3; depth++) {
    const next = sources.get(pathKey(current));
    if (typeof next !== "string" || !next || current === next) break;
    current = next;
  }
  return current;
}

export function rememberOrigins(pairs: [string, string][]) {
  if (!pairs.length) return;
  try {
    const sources = new Map<string, string>(
      JSON.parse(localStorage.getItem(storageKey) ?? "[]"),
    );
    for (const [path, source] of pairs) {
      if (!path || !source || path === source) continue;
      sources.delete(pathKey(path));
      sources.set(pathKey(path), source);
    }
    localStorage.setItem(storageKey, JSON.stringify([...sources].slice(-256)));
  } catch {}
}

export function indexOrigins(overview: FirmwareCacheOverview) {
  const pairs: [string, string][] = [...(overview.origins ?? [])];
  for (const entry of overview.entries)
    pairs.push([entry.payloadPath, entry.sourcePath]);
  rememberOrigins(pairs);
}

export function pathRisk(path: string, selected?: string | null) {
  return (
    navigator.platform.startsWith("Win") &&
    (path.length >= 220 ||
      (selected?.length ?? 0) >= 200 ||
      Array.from(path).some((c) => c.charCodeAt(0) > 127))
  );
}

export function distinctCacheLabel(entry: CacheEntry, entries: CacheEntry[]) {
  const similar = entries.filter(
    (item) => item.kind === entry.kind && item.fileName === entry.fileName,
  );
  if (similar.length < 2) return "";
  const parent = (item: CacheEntry) =>
    firmwareOrigin(item.sourcePath, entries).split(/[\\/]/).at(-2);
  const name = parent(entry);
  return name && similar.filter((item) => parent(item) === name).length === 1
    ? name
    : entry.key.slice(0, 8);
}

export function cacheVersionGroups<
  T extends Pick<CacheEntry, "kind" | "sourcePath" | "payloadPath">,
>(entries: T[]) {
  const groups = new Map<string, T[]>();
  for (const entry of entries) {
    const key = pathKey(
      entry.kind === "extracted" ? entry.sourcePath : entry.payloadPath,
    );
    const group = groups.get(key);
    if (group) group.push(entry);
    else groups.set(key, [entry]);
  }
  return [...groups.values()].map((group) =>
    group.sort(
      (a, b) => Number(b.kind === "extracted") - Number(a.kind === "extracted"),
    ),
  );
}

export function cacheDisplayName(entry: CacheEntry) {
  return entry.kind === "extracted"
    ? entry.fileName.replace(/\.zip$/i, "")
    : entry.fileName;
}
