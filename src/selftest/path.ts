function middleTruncate(raw: string, maxChars: number): string {
  if (maxChars <= 1) {
    return maxChars < 1 ? "" : "…";
  }
  const keepHead = Math.ceil((maxChars - 1) / 2);
  const keepTail = Math.floor((maxChars - 1) / 2);
  const chars = Array.from(raw);
  if (chars.length <= maxChars) return raw;
  return `${chars.slice(0, keepHead).join("")}…${chars.slice(chars.length - keepTail).join("")}`;
}

export function compactPath(raw: string, maxChars = 56): string {
  if (raw.length <= maxChars) {
    return raw;
  }

  const sep = raw.includes("\\") ? "\\" : "/";
  const parts = raw.split(/[\\/]+/).filter(Boolean);
  if (parts.length <= 1) {
    return middleTruncate(raw, maxChars);
  }

  let head: string;
  let rest: string[];

  if (/^file:\/\/\//i.test(raw)) {
    head = `file:///${parts[1]}`;
    rest = parts.slice(2);
  } else if (/^(smb|file):\/\//i.test(raw) && parts.length >= 3) {
    head = `${parts[0]}//${parts[1]}/${parts[2]}`;
    rest = parts.slice(3);
  } else if (
    (raw.startsWith("\\\\") || raw.startsWith("//")) &&
    parts.length >= 2
  ) {
    head = `${sep}${sep}${parts[0]}${sep}${parts[1]}`;
    rest = parts.slice(2);
  } else if (/^[A-Za-z]:[\\/]/.test(raw)) {
    head = `${parts[0]}${sep}`;
    rest = parts.slice(1);
  } else if (raw.startsWith("/")) {
    head = `/${parts[0]}`;
    rest = parts.slice(1);
  } else {
    head = parts[0];
    rest = parts.slice(1);
  }

  if (rest.length === 0) {
    return middleTruncate(raw, maxChars);
  }

  const headPrefix = head.endsWith(sep) ? head : `${head}${sep}`;
  const tailParts = [rest[rest.length - 1]];
  const minimal = `${headPrefix}…${sep}${tailParts[0]}`;
  if (minimal.length > maxChars) {
    const file = tailParts[0];
    if (file.length + 2 <= maxChars) return `…${sep}${file}`;
    return middleTruncate(file, maxChars);
  }

  for (let i = rest.length - 2; i >= 0; i -= 1) {
    const candidate = `${headPrefix}…${sep}${rest[i]}${sep}${tailParts.join(sep)}`;
    if (candidate.length > maxChars) {
      break;
    }
    tailParts.unshift(rest[i]);
  }

  return `${headPrefix}…${sep}${tailParts.join(sep)}`;
}
