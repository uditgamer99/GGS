import type { Task } from "./types.ts";

export type LockConflict = {
  path: string;
  taskId: string;
  agent?: string;
};

function normalize(path: string): string {
  return path.replaceAll("\\", "/").replace(/^\.\//, "");
}

function overlaps(left: string, right: string): boolean {
  const a = normalize(left);
  const b = normalize(right);
  if (a === b) return true;
  if (b.startsWith(`${a}/`)) return true;
  if (a.startsWith(`${b}/`)) return true;
  return false;
}

/** Ensures two agents never write the same resource simultaneously. */
export class FileLockManager {
  readonly #locks = new Map<string, { taskId: string; agent?: string }>();

  acquire(task: Task): { ok: boolean; conflicts: LockConflict[] } {
    const conflicts: LockConflict[] = [];
    for (const [path, lock] of this.#locks) {
      if (lock.taskId === task.id) continue;
      for (const claimed of task.files) {
        if (overlaps(claimed, path)) {
          conflicts.push({ path, taskId: lock.taskId, ...(lock.agent ? { agent: lock.agent } : {}) });
        }
      }
    }
    if (conflicts.length > 0) return { ok: false, conflicts };
    for (const file of task.files) {
      this.#locks.set(normalize(file), { taskId: task.id, ...(task.assignedAgent ? { agent: task.assignedAgent } : {}) });
    }
    return { ok: true, conflicts: [] };
  }

  release(taskId: string): void {
    for (const [path, lock] of [...this.#locks.entries()]) {
      if (lock.taskId === taskId) this.#locks.delete(path);
    }
  }

  active(): Array<{ path: string; taskId: string; agent?: string }> {
    return [...this.#locks.entries()].map(([path, lock]) => ({ path, ...lock }));
  }

  clear(): void {
    this.#locks.clear();
  }
}
