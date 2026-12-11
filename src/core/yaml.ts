export type FrontMatter = {
  attributes: Record<string, string>;
  body: string;
  raw: string;
};

function stripQuotes(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

/**
 * Parse the small YAML subset used by SKILL.md files: top-level `key: value`,
 * folded `key: >` and literal `key: |` blocks. Unknown nesting is preserved as
 * part of the value rather than silently dropped.
 */
export function parseFrontMatter(raw: string): FrontMatter {
  const normalized = raw.replaceAll("\r\n", "\n");
  if (!normalized.startsWith("---\n")) {
    return { attributes: {}, body: normalized, raw };
  }
  const end = normalized.indexOf("\n---", 4);
  if (end === -1) return { attributes: {}, body: normalized, raw };

  const header = normalized.slice(4, end);
  const body = normalized.slice(end + 4).replace(/^\n/, "");
  const attributes: Record<string, string> = {};
  const lines = header.split("\n");

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (line.trim().length === 0 || line.startsWith(" ") || line.startsWith("\t")) continue;
    const match = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (!match) continue;
    const key = match[1] ?? "";
    const rest = (match[2] ?? "").trim();

    if (rest === ">" || rest === "|") {
      const collected: string[] = [];
      while (index + 1 < lines.length) {
        const next = lines[index + 1] ?? "";
        if (next.trim().length === 0) {
          collected.push("");
          index += 1;
          continue;
        }
        if (!next.startsWith(" ") && !next.startsWith("\t")) break;
        collected.push(next.trim());
        index += 1;
      }
      attributes[key] = rest === ">" ? collected.join(" ").replace(/\s+/g, " ").trim() : collected.join("\n").trim();
    } else {
      attributes[key] = stripQuotes(rest);
    }
  }

  return { attributes, body, raw };
}
