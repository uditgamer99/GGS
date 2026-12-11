const SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/\b(sk-[A-Za-z0-9_-]{8,})\b/g, "sk-***REDACTED***"],
  [/\b(AIza[0-9A-Za-z_-]{10,})\b/g, "AIza***REDACTED***"],
  [/\b(ghp_[A-Za-z0-9]{10,})\b/g, "ghp_***REDACTED***"],
  [/\b(github_pat_[A-Za-z0-9_]{10,})\b/g, "github_pat_***REDACTED***"],
  [/\b(AKIA[0-9A-Z]{12,})\b/g, "AKIA***REDACTED***"],
  [/\b(eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,})\b/g, "***JWT REDACTED***"],
  [/(Bearer\s+)[A-Za-z0-9._~+/-]{8,}=*/gi, "$1***REDACTED***"],
  // Basic-auth style credentials embedded in a URL.
  [/(\/\/[^/\s:@]+:)[^@\s/]+(@)/g, "$1***REDACTED***$2"],
  // Secrets carried in URL query parameters, such as Google's ?key=.
  [
    /([?&](?:key|api[_-]?key|apikey|access[_-]?token|auth[_-]?token|session[_-]?token|refresh[_-]?token|token|secret|password)=)[^&\s"'#]+/gi,
    "$1***REDACTED***",
  ],
  [
    /(\b(?:api[_-]?key|access[_-]?token|auth[_-]?token|session[_-]?token|refresh[_-]?token|token|secret|password|passwd|client[_-]?secret)\b["']?\s*[:=]\s*)(["']?)([^\s"',;]{4,})/gi,
    "$1$2***REDACTED***",
  ],
];

/** Remove obvious credentials from text that may be logged, audited or reported. */
export function redact(value: string): string {
  let output = value;
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    output = output.replace(pattern, replacement);
  }
  return output;
}

/** Deep-redact strings in a plain data structure (arrays/objects). */
export function redactDeep<T>(value: T): T {
  if (typeof value === "string") return redact(value) as T;
  if (Array.isArray(value)) return value.map((entry) => redactDeep(entry)) as T;
  if (value && typeof value === "object") {
    const output: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (/key|token|secret|password/i.test(key) && typeof entry === "string" && entry.length > 0) {
        output[key] = "***REDACTED***";
      } else {
        output[key] = redactDeep(entry);
      }
    }
    return output as T;
  }
  return value;
}
