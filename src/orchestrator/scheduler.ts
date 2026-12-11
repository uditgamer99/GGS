import type { Task } from "./types.ts";

export type DependencyIssue = {
  taskId: string;
  kind: "unknown_dependency" | "self_dependency" | "cycle" | "failed_dependency";
  detail: string;
};

export function analyzeDependencies(tasks: readonly Task[]): DependencyIssue[] {
  const issues: DependencyIssue[] = [];
  const byId = new Map(tasks.map((task) => [task.id, task]));
  for (const task of tasks) {
    for (const dependency of task.dependsOn) {
      if (dependency === task.id) {
        issues.push({ taskId: task.id, kind: "self_dependency", detail: task.id });
        continue;
      }
      if (!byId.has(dependency)) {
        issues.push({ taskId: task.id, kind: "unknown_dependency", detail: dependency });
      }
    }
  }

  // Cycle detection with DFS colouring.
  const color = new Map<string, 0 | 1 | 2>();
  const visit = (id: string, stack: string[]): void => {
    const state = color.get(id) ?? 0;
    if (state === 1) {
      issues.push({ taskId: id, kind: "cycle", detail: stack.concat(id).join(" -> ") });
      return;
    }
    if (state === 2) return;
    color.set(id, 1);
    const task = byId.get(id);
    for (const dependency of task?.dependsOn ?? []) {
      if (byId.has(dependency)) visit(dependency, stack.concat(id));
    }
    color.set(id, 2);
  };
  for (const task of tasks) visit(task.id, []);
  return issues;
}

/** Stable topological order; higher priority first among ready tasks. */
export function topologicalOrder(tasks: readonly Task[]): Task[] {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const pending = new Set(tasks.map((task) => task.id));
  const ordered: Task[] = [];
  const priorityWeight: Record<string, number> = { critical: 4, high: 3, normal: 2, low: 1 };

  while (pending.size > 0) {
    const ready = [...pending]
      .map((id) => byId.get(id))
      .filter((task): task is Task => task !== undefined)
      .filter((task) => task.dependsOn.every((dependency) => !pending.has(dependency)))
      .sort(
        (left, right) =>
          (priorityWeight[right.priority] ?? 0) - (priorityWeight[left.priority] ?? 0) ||
          left.createdAt.localeCompare(right.createdAt) ||
          left.id.localeCompare(right.id),
      );
    const next = ready[0];
    if (!next) {
      // Cycle or missing dependency: return what we can; caller reports issues.
      break;
    }
    pending.delete(next.id);
    ordered.push(next);
  }
  return ordered;
}

const SATISFIED_STATUSES = new Set(["REVIEW", "TESTING", "COMPLETED"]);

/**
 * A dependent task may start as soon as its dependency's work exists and has
 * reached review; it does not have to wait for the later TEST/REPORT stages.
 * This keeps BUILD parallel-friendly while dependency ordering still prevents
 * conflicting edits.
 */
export function dependenciesSatisfied(task: Task, tasks: readonly Task[]): boolean {
  const byId = new Map(tasks.map((entry) => [entry.id, entry]));
  return task.dependsOn.every((id) => {
    const dependency = byId.get(id);
    return dependency !== undefined && SATISFIED_STATUSES.has(dependency.status);
  });
}

export function dependencyBlocked(task: Task, tasks: readonly Task[]): string | undefined {
  const byId = new Map(tasks.map((entry) => [entry.id, entry]));
  for (const id of task.dependsOn) {
    const dependency = byId.get(id);
    if (!dependency) return `Unknown dependency ${id}`;
    if (["FAILED", "BLOCKED", "CANCELLED"].includes(dependency.status)) {
      return `Dependency ${dependency.title} is ${dependency.status}`;
    }
  }
  return undefined;
}

function pathsOverlap(left: string, right: string): boolean {
  const a = left.replaceAll("\\", "/");
  const b = right.replaceAll("\\", "/");
  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

function dependsTransitively(taskId: string, targetId: string, byId: Map<string, Task>, seen = new Set<string>()): boolean {
  if (seen.has(taskId)) return false;
  seen.add(taskId);
  const task = byId.get(taskId);
  if (!task) return false;
  for (const dependency of task.dependsOn) {
    if (dependency === targetId || dependsTransitively(dependency, targetId, byId, seen)) return true;
  }
  return false;
}

/**
 * Two tasks may not claim the same file unless their execution is ordered by a
 * dependency. This prevents silent last-write-wins integration conflicts.
 */
export function findPlanFileConflicts(tasks: readonly Task[]): string[] {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const conflicts: string[] = [];
  for (let left = 0; left < tasks.length; left += 1) {
    for (let right = left + 1; right < tasks.length; right += 1) {
      const a = tasks[left];
      const b = tasks[right];
      if (!a || !b) continue;
      const overlap = a.files.find((fileA) => b.files.some((fileB) => pathsOverlap(fileA, fileB)));
      if (!overlap) continue;
      if (dependsTransitively(a.id, b.id, byId) || dependsTransitively(b.id, a.id, byId)) continue;
      conflicts.push(`Tasks "${a.title}" and "${b.title}" both claim ${overlap} without a dependency ordering`);
    }
  }
  return conflicts;
}
