import { readFile } from "node:fs/promises";
import { basename, dirname, posix } from "node:path";
import { parseFrontMatter } from "../core/yaml.ts";
import { walkFiles } from "../tools/walk.ts";

export type Skill = {
  id: string;
  name: string;
  description: string;
  path: string;
  dir: string;
  body: string;
  keywords: string[];
};

export type SkillIssue = {
  skill: string;
  severity: "error" | "warning";
  message: string;
};

const STOPWORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "use",
  "this",
  "that",
  "not",
  "when",
  "from",
  "into",
  "your",
  "you",
  "are",
  "its",
  "a",
  "an",
  "of",
  "or",
  "to",
  "in",
  "on",
  "is",
  "it",
  "as",
  "by",
  "be",
  "skill",
  "these",
  "will",
  "can",
  "they",
  "them",
  "their",
]);

export function keywordsFor(text: string): string[] {
  return [...new Set(
    text
      .toLowerCase()
      .split(/[^a-z0-9-]+/)
      .map((word) => word.replace(/^-+|-+$/g, ""))
      .filter((word) => word.length >= 3 && !STOPWORDS.has(word)),
  )];
}

/** Discover SKILL.md files under skills/ and the router. */
export async function discoverSkills(root: string): Promise<{ skills: Skill[]; issues: SkillIssue[] }> {
  const files = await walkFiles(root, { maxFiles: 3000 });
  const skillFiles = files.filter(
    (file) =>
      file.relative === "router/SKILL.md" ||
      (file.relative.startsWith("skills/") && basename(file.relative) === "SKILL.md"),
  );
  const skills: Skill[] = [];
  const issues: SkillIssue[] = [];
  const names = new Map<string, string>();

  for (const file of skillFiles) {
    const raw = await readFile(file.absolute, "utf8");
    const parsed = parseFrontMatter(raw);
    const name = (parsed.attributes.name ?? "").trim();
    const description = (parsed.attributes.description ?? "").trim();
    const dir = dirname(file.relative).split("\\").join("/");
    const folder = posix.basename(dir);
    if (name.length === 0) issues.push({ skill: file.relative, severity: "error", message: "Missing name in frontmatter" });
    if (description.length === 0) {
      issues.push({ skill: file.relative, severity: "error", message: "Missing description in frontmatter" });
    }
    if (name.length > 0 && name !== folder) {
      issues.push({
        skill: file.relative,
        severity: "warning",
        message: `Frontmatter name "${name}" differs from folder "${folder}"`,
      });
    }
    if (names.has(name)) {
      issues.push({
        skill: file.relative,
        severity: "error",
        message: `Duplicate skill name "${name}" (also ${names.get(name)})`,
      });
    }
    names.set(name, file.relative);

    // Validate explicitly referenced local files such as `references/foo.md`.
    const referencePattern = /`(references\/[A-Za-z0-9._/-]+\.md)`/g;
    for (const match of parsed.body.matchAll(referencePattern)) {
      const referenced = `${dir}/${match[1]}`;
      try {
        await readFile(`${root}/${referenced}`, "utf8");
      } catch {
        issues.push({
          skill: file.relative,
          severity: "warning",
          message: `Referenced file does not exist: ${referenced}`,
        });
      }
    }

    skills.push({
      id: dir,
      name: name || folder,
      description,
      path: file.relative,
      dir,
      body: parsed.body,
      keywords: keywordsFor(`${name} ${description}`),
    });
  }

  skills.sort((left, right) => left.id.localeCompare(right.id));
  return { skills, issues };
}

export type SkillSelection = {
  skill: Skill;
  score: number;
  reasons: string[];
};

/** Select only the skills relevant to a task; never bulk-load the library. */
export function selectSkills(
  skills: readonly Skill[],
  options: { text: string; agentHints?: readonly string[]; max?: number },
): SkillSelection[] {
  const max = options.max ?? 4;
  const taskTokens = new Set(keywordsFor(options.text));
  const hints = options.agentHints ?? [];
  const scored: SkillSelection[] = [];

  for (const skill of skills) {
    let score = 0;
    const reasons: string[] = [];
    const nameTokens = keywordsFor(skill.name);
    for (const token of nameTokens) {
      if (taskTokens.has(token)) {
        score += 3;
        reasons.push(`name:${token}`);
      }
    }
    let descriptionHits = 0;
    for (const token of skill.keywords) {
      if (taskTokens.has(token)) descriptionHits += 1;
    }
    if (descriptionHits > 0) {
      score += Math.min(descriptionHits, 4);
      reasons.push(`description:${descriptionHits} matching term(s)`);
    }
    if (options.text.toLowerCase().includes(skill.name.toLowerCase())) {
      score += 5;
      reasons.push("full skill name in task");
    }
    // Agent hints only reinforce a skill that the task text already touches.
    if (
      score > 0 &&
      hints.some((hint) => skill.id.includes(hint) || skill.name.includes(hint))
    ) {
      score += 2;
      reasons.push("agent skill hint");
    }
    if (score > 0) scored.push({ skill, score, reasons });
  }

  return scored
    .sort((left, right) => right.score - left.score || left.skill.id.localeCompare(right.skill.id))
    .slice(0, max);
}
