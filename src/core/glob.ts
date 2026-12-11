import { isAbsolute, relative, resolve, sep } from "node:path";

const CACHE = new Map<string, RegExp>();

/**
 * Minimal glob support for path policy: `**`, `*`, `?` and literal text.
 * Patterns always use forward slashes and are matched against POSIX-style
 * workspace-relative paths.
 */
export function globToRegExp(pattern: string): RegExp {
  const cached = CACHE.get(pattern);
  if (cached) return cached;

  const normalized = pattern.replaceAll("\\", "/").replace(/^\.\//, "");
  let source = "";
  for (let index = 0; index < normalized.length; index += 1) {
    const char = normalized[index] ?? "";
    if (char === "*") {
      if (normalized[index + 1] === "*") {
        const slashAfter = normalized[index + 2] === "/";
        if (slashAfter) {
          source += "(?:.*/)?";
          index += 2;
        } else {
          source += ".*";
          index += 1;
        }
      } else {
        source += "[^/]*";
      }
    } else if (char === "?") {
      source += "[^/]";
    } else {
      source += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  const regex = new RegExp(`^${source}$`);
  CACHE.set(pattern, regex);
  return regex;
}

export function matchesGlob(path: string, pattern: string): boolean {
  const normalized = path.replaceAll("\\", "/").replace(/^\.\//, "");
  if (globToRegExp(pattern).test(normalized)) return true;
  // A bare pattern such as `*.key` should also match nested files.
  if (!pattern.includes("/")) {
    const base = normalized.slice(normalized.lastIndexOf("/") + 1);
    return globToRegExp(pattern).test(base);
  }
  return false;
}

export function matchesAnyGlob(path: string, patterns: readonly string[]): boolean {
  return patterns.some((pattern) => matchesGlob(path, pattern));
}

export function toPosixRelative(root: string, absoluteOrRelative: string): string {
  const absolute = isAbsolute(absoluteOrRelative)
    ? absoluteOrRelative
    : resolve(root, absoluteOrRelative);
  return relative(root, absolute).split(sep).join("/");
}

export function isInside(root: string, target: string): boolean {
  const rel = relative(resolve(root), resolve(target));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}
