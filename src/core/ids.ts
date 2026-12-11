import { randomUUID } from "node:crypto";

function prefixed(prefix: string): string {
  return `${prefix}_${randomUUID().replaceAll("-", "").slice(0, 20)}`;
}

export const newId = {
  task: (): string => prefixed("task"),
  workflow: (): string => prefixed("wf"),
  stage: (): string => prefixed("stage"),
  approval: (): string => prefixed("apr"),
  audit: (): string => prefixed("evt"),
  report: (): string => prefixed("rep"),
  run: (): string => prefixed("run"),
  decision: (): string => prefixed("dec"),
};

/** Deterministic, filesystem-safe slug used for generated demo artifacts. */
export function slugify(value: string, fallback = "task"): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return slug.length > 0 ? slug : fallback;
}

export function nowIso(): string {
  return new Date().toISOString();
}
