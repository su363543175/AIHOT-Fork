// Masks secret-like values in source configs before they reach the admin page or audit log, and
// restores untouched placeholders from the stored config on save.
export const SECRET_MASK = "••••••";

const SENSITIVE_KEY = /^(?:authorization|cookie|set-cookie|proxy-authorization|api[-_]?key|apikey|token|secret|password|passwd|credential)s?$/i;

function sensitiveObjectKey(key: string): boolean {
  return key.toLowerCase() === "headers" || SENSITIVE_KEY.test(key) || /(?:token|secret|password|api[-_]?key)$/i.test(key);
}

function maskNode(value: unknown, inHeaders: boolean): unknown {
  if (typeof value === "string") return inHeaders && value !== "" ? SECRET_MASK : value;
  if (Array.isArray(value)) return value.map((v) => maskNode(v, inHeaders));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (typeof child === "string" && child !== "" && sensitiveObjectKey(key)) out[key] = SECRET_MASK;
      else out[key] = maskNode(child, inHeaders || key.toLowerCase() === "headers");
    }
    return out;
  }
  return value;
}

/** A copy of a source config with secret-like values replaced by SECRET_MASK. */
export function maskConfigSecrets(config: unknown): Record<string, unknown> {
  if (!config || typeof config !== "object" || Array.isArray(config)) return {};
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(config as Record<string, unknown>)) {
    if (typeof value === "string" && value !== "" && sensitiveObjectKey(key)) out[key] = SECRET_MASK;
    else out[key] = maskNode(value, key.toLowerCase() === "headers");
  }
  return out;
}

function restoreNode(next: unknown, before: unknown, inHeaders: boolean): unknown {
  if (typeof next === "string") {
    if (next === SECRET_MASK && typeof before === "string") return before;
    return next;
  }
  if (Array.isArray(next)) {
    const prev = Array.isArray(before) ? before : [];
    return next.map((v, i) => restoreNode(v, prev[i], inHeaders));
  }
  if (next && typeof next === "object") {
    const prev = before && typeof before === "object" && !Array.isArray(before) ? before as Record<string, unknown> : {};
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(next as Record<string, unknown>)) {
      const prior = prev[key];
      if (typeof child === "string" && child === SECRET_MASK && typeof prior === "string") out[key] = prior;
      else out[key] = restoreNode(child, prior, inHeaders || key.toLowerCase() === "headers");
    }
    return out;
  }
  return next;
}

/** Puts the stored values back for every masked placeholder the editor did not change. */
export function restoreMaskedSecrets(next: unknown, before: unknown): Record<string, unknown> {
  const restored = restoreNode(next, before, false);
  return restored && typeof restored === "object" && !Array.isArray(restored) ? restored as Record<string, unknown> : {};
}

/** Masks any `config` object nested inside an arbitrary audit payload. */
export function maskAuditValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(maskAuditValue);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      out[key] = key.toLowerCase() === "config" && child && typeof child === "object" && !Array.isArray(child)
        ? maskConfigSecrets(child)
        : maskAuditValue(child);
    }
    return out;
  }
  return value;
}
