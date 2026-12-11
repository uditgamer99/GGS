import { isAgentId, PRIORITIES } from "../core/types.ts";
import type { AgentId, Priority } from "../core/types.ts";
import { ValidationError } from "../core/errors.ts";
import type { PathGuard } from "../security/path-guard.ts";
import type { Policy } from "../security/policy.ts";
import type { Plan, PlanTaskSpec } from "./types.ts";
import { extractJsonObject } from "../agents/prompt.ts";

function strings(value: unknown, field: string, required = false): string[] {
  if (value === undefined) {
    if (required) throw new ValidationError(`${field} is required`);
    return [];
  }
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string" || entry.trim().length === 0)) {
    throw new ValidationError(`${field} must be an array of non-empty strings`);
  }
  return value as string[];
}

function normalizeFile(file: string): string {
  return file.replaceAll("\\", "/").replace(/^\.\//, "").replace(/\/+/g, "/");
}

export function extractPlanObject(rawOutput: string, finalJson?: Record<string, unknown>): unknown {
  if (finalJson?.plan && typeof finalJson.plan === "object") return finalJson.plan;
  if (finalJson && Array.isArray(finalJson.tasks)) return finalJson;
  const parsed = extractJsonObject(rawOutput);
  if (parsed?.plan && typeof parsed.plan === "object") return parsed.plan;
  if (parsed && Array.isArray(parsed.tasks)) return parsed;
  return undefined;
}

/**
 * Strictly validate a model-authored plan before creating any tasks. Bad
 * dependencies, protected paths, unknown agents and unowned files are rejected.
 */
export function validatePlan(
  raw: unknown,
  options: { guard: PathGuard; policy: Policy; projectManager: AgentId; maxTasks?: number },
): Plan {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ValidationError("Plan must be an object");
  }
  const record = raw as Record<string, unknown>;
  const summary = typeof record.summary === "string" ? record.summary.trim() : "";
  if (summary.length === 0) throw new ValidationError("Plan summary is required");
  if (!Array.isArray(record.tasks)) throw new ValidationError("Plan tasks must be an array");
  const maxTasks = options.maxTasks ?? 12;
  if (record.tasks.length === 0) throw new ValidationError("Plan must contain at least one task");
  if (record.tasks.length > maxTasks) throw new ValidationError(`Plan exceeds ${maxTasks} tasks`);
  if (!options.policy.canDelegate(options.projectManager)) {
    throw new ValidationError(`${options.projectManager} is not allowed to create tasks`);
  }

  const tasks: PlanTaskSpec[] = [];
  for (let index = 0; index < record.tasks.length; index += 1) {
    const entry = record.tasks[index];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new ValidationError(`Plan task ${index} must be an object`);
    }
    const task = entry as Record<string, unknown>;
    const title = typeof task.title === "string" ? task.title.trim() : "";
    const description = typeof task.description === "string" ? task.description.trim() : "";
    const agent = task.agent;
    if (title.length === 0) throw new ValidationError(`Plan task ${index} needs a title`);
    if (description.length === 0) throw new ValidationError(`Plan task ${index} needs a description`);
    if (!isAgentId(agent)) throw new ValidationError(`Plan task ${index} has unknown agent: ${String(agent)}`);
    const acceptanceCriteria = strings(task.acceptanceCriteria, `Plan task ${index} acceptanceCriteria`, true);
    if (acceptanceCriteria.length === 0) {
      throw new ValidationError(`Plan task ${index} needs at least one acceptance criterion`);
    }
    const rawFiles = strings(task.files, `Plan task ${index} files`);
    const files = rawFiles.map(normalizeFile);
    for (const file of files) {
      if (file.length === 0 || file.startsWith("/") || file.split("/").includes("..")) {
        throw new ValidationError(`Plan task ${index} has invalid file path: ${file}`);
      }
      try {
        options.guard.resolve(file, "write");
      } catch (error) {
        throw new ValidationError(
          `Plan task ${index} claims a protected or invalid path: ${file} (${(error as Error).message})`,
        );
      }
      const isDoc = file.endsWith(".md") && (file.startsWith("docs/") || file.startsWith("reports/") || file.includes("/docs/"));
      const canWrite = isDoc
        ? options.policy.can(agent, "docs.write")
        : options.policy.can(agent, "fs.write") || options.policy.can(agent, "fs.create");
      if (!canWrite) {
        throw new ValidationError(`Agent ${agent} cannot write claimed file: ${file}`);
      }
    }
    if (files.length === 0 && (options.policy.can(agent, "fs.write") || options.policy.can(agent, "fs.create"))) {
      throw new ValidationError(`Implementation task ${index} (${agent}) must claim at least one file`);
    }
    const depsRaw = task.dependsOn;
    const dependsOn: number[] = [];
    if (depsRaw !== undefined) {
      if (!Array.isArray(depsRaw) || depsRaw.some((dep) => typeof dep !== "number" || !Number.isInteger(dep))) {
        throw new ValidationError(`Plan task ${index} dependsOn must be an array of indexes`);
      }
      for (const dep of depsRaw as number[]) {
        if (dep < 0 || dep >= record.tasks.length) {
          throw new ValidationError(`Plan task ${index} depends on out-of-range task ${dep}`);
        }
        if (dep === index) throw new ValidationError(`Plan task ${index} depends on itself`);
        if (!dependsOn.includes(dep)) dependsOn.push(dep);
      }
    }
    const priorityRaw = task.priority;
    const priority: Priority =
      typeof priorityRaw === "string" && (PRIORITIES as readonly string[]).includes(priorityRaw)
        ? (priorityRaw as Priority)
        : "normal";
    tasks.push({ title, description, agent, acceptanceCriteria, files, dependsOn, priority });
  }

  // Dependency cycle detection over indexes.
  const visiting = new Set<number>();
  const visited = new Set<number>();
  const visit = (index: number): void => {
    if (visiting.has(index)) throw new ValidationError(`Plan dependency cycle at task ${index}`);
    if (visited.has(index)) return;
    visiting.add(index);
    for (const dep of tasks[index]?.dependsOn ?? []) visit(dep);
    visiting.delete(index);
    visited.add(index);
  };
  for (let index = 0; index < tasks.length; index += 1) visit(index);

  // Overlapping file claims require a dependency ordering.
  const dependsTransitively = (from: number, target: number, seen = new Set<number>()): boolean => {
    if (seen.has(from)) return false;
    seen.add(from);
    for (const dep of tasks[from]?.dependsOn ?? []) {
      if (dep === target || dependsTransitively(dep, target, seen)) return true;
    }
    return false;
  };
  for (let left = 0; left < tasks.length; left += 1) {
    for (let right = left + 1; right < tasks.length; right += 1) {
      const a = tasks[left];
      const b = tasks[right];
      if (!a || !b) continue;
      const overlap = a.files.find((fileA) =>
        b.files.some((fileB) => fileA === fileB || fileA.startsWith(`${fileB}/`) || fileB.startsWith(`${fileA}/`)),
      );
      if (!overlap) continue;
      if (dependsTransitively(left, right) || dependsTransitively(right, left)) continue;
      throw new ValidationError(
        `Plan tasks "${a.title}" and "${b.title}" both claim ${overlap} without a dependency ordering`,
      );
    }
  }

  return {
    summary,
    tasks,
    assumptions: strings(record.assumptions, "Plan assumptions"),
    limitations: strings(record.limitations, "Plan limitations"),
  };
}
