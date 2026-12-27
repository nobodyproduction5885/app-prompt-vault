const SENSITIVE_KEY =
  /(?:token|secret|password|passwd|api[_-]?key|authorization|cookie|session|private[_-]?key|hostname|username|userhome|\bsid\b|environment|envdump|prompt|body|content|changelog)/i;

const STRING_PATTERNS: readonly RegExp[] = [
  /\b[A-Za-z]:\\[^\r\n"'<>|]*/g,
  /\/(?:Users|home)\/[^/\s]+\/[^\s"'<>]*/g,
  /\bS-1-5-21-(?:\d+-){3}\d+\b/g,
  /\b(?:ghp|github_pat)_[A-Za-z0-9_]{20,}\b/g,
  /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{12,}\b/g,
  /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}\b/gi,
];

export function redactSensitiveText(value: string): string {
  let redacted = value;
  for (const pattern of STRING_PATTERNS) {
    redacted = redacted.replace(pattern, "[REDACTED]");
  }
  return redacted;
}

export function redactSensitiveValue(
  value: unknown,
  depth = 0,
  seen = new WeakSet<object>(),
): unknown {
  if (depth > 6) return "[REDACTED_DEPTH]";
  if (typeof value === "string") return redactSensitiveText(value);
  if (
    value === null ||
    value === undefined ||
    typeof value === "number" ||
    typeof value === "boolean" ||
    typeof value === "bigint"
  ) {
    return value;
  }
  if (value instanceof Error) {
    return { name: value.name || "Error" };
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactSensitiveValue(item, depth + 1, seen));
  }
  if (typeof value === "object") {
    if (seen.has(value)) return "[REDACTED_CYCLE]";
    seen.add(value);
    const output: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) {
      output[key] = SENSITIVE_KEY.test(key)
        ? "[REDACTED]"
        : redactSensitiveValue(child, depth + 1, seen);
    }
    return output;
  }
  return String(value);
}
