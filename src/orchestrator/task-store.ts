import type { AgentId, Priority, TaskStatus } from "../core/types.ts";
import { NotFoundError, ValidationError } from "../core/errors.ts";
import { newId, nowIso } from "../core/ids.ts";
import { JsonStore } from "../storage/store.ts";
import { assertTransition } from "./lifecycle.ts";
import type { PlanTaskSpec, Task, TaskResult } from "./types.ts";

export type CreateTaskInput = {
  workflowId: string;
  title: string;
  description: string;
  acceptanceCriteria: string[];
  assignedAgent?: AgentId;
  priority?: Priority;
  dependsOn?: string[];
  files?: string[];
  maxAttempts?: number;
};

export type TransitionPatch = {
  result?: TaskResult;
  blockedReason?: string;
  failureReason?: string;
  assignedAgent?: AgentId;
};

export class TaskStore {
  readonly #store: JsonStore<Task[]>;

  constructor(file: string) {
    this.#store = new JsonStore<Task[]>(file, () => []);
  }

  async list(): Promise<Task[]> {
    return this.#store.read();
  }

  async get(id: string): Promise<Task> {
    const task = (await this.#store.read()).find((entry) => entry.id === id);
    if (!task) throw new NotFoundError("Task", id);
    return task;
  }

  async forWorkflow(workflowId: string): Promise<Task[]> {
    return (await this.#store.read()).filter((task) => task.workflowId === workflowId);
  }

  async create(input: CreateTaskInput): Promise<Task> {
    if (input.title.trim().length === 0) throw new ValidationError("Task title is required");
    if (input.acceptanceCriteria.length === 0) {
      throw new ValidationError("A task must have at least one acceptance criterion");
    }
    const now = nowIso();
    const task: Task = {
      id: newId.task(),
      workflowId: input.workflowId,
      title: input.title.trim(),
      description: input.description.trim(),
      acceptanceCriteria: [...input.acceptanceCriteria],
      status: "PENDING",
      priority: input.priority ?? "normal",
      dependsOn: [...(input.dependsOn ?? [])],
      files: [...(input.files ?? [])],
      attempts: 0,
      maxAttempts: input.maxAttempts ?? 2,
      createdAt: now,
      updatedAt: now,
      history: [{ at: now, from: null, to: "PENDING", actor: "system", note: "Task created" }],
      ...(input.assignedAgent !== undefined ? { assignedAgent: input.assignedAgent } : {}),
    };
    await this.#store.update((all) => {
      all.push(task);
    });
    return task;
  }

  async transition(
    id: string,
    to: TaskStatus,
    actor: string,
    note?: string,
    patch: TransitionPatch = {},
  ): Promise<Task> {
    let updated: Task | undefined;
    await this.#store.update((all) => {
      const task = all.find((entry) => entry.id === id);
      if (!task) throw new NotFoundError("Task", id);
      assertTransition(task.status, to, id);
      const now = nowIso();
      task.history.push({
        at: now,
        from: task.status,
        to,
        actor,
        ...(note !== undefined ? { note } : {}),
      });
      task.status = to;
      task.updatedAt = now;
      if (to === "IN_PROGRESS") task.attempts += 1;
      if (patch.result !== undefined) task.result = patch.result;
      if (patch.assignedAgent !== undefined) task.assignedAgent = patch.assignedAgent;
      if (patch.blockedReason !== undefined) task.blockedReason = patch.blockedReason;
      if (patch.failureReason !== undefined) task.failureReason = patch.failureReason;
      if (to !== "BLOCKED") delete task.blockedReason;
      if (to !== "FAILED") delete task.failureReason;
      updated = task;
    });
    if (!updated) throw new NotFoundError("Task", id);
    return updated;
  }

  async createFromPlan(workflowId: string, planTasks: readonly PlanTaskSpec[], maxAttempts: number): Promise<Task[]> {
    const created: Task[] = [];
    const ids: string[] = [];
    for (const spec of planTasks) {
      const dependencies = (spec.dependsOn ?? []).map((index) => {
        const id = ids[index];
        if (!id) throw new ValidationError(`Plan task depends on unknown index ${index}`);
        return id;
      });
      const task = await this.create({
        workflowId,
        title: spec.title,
        description: spec.description,
        acceptanceCriteria: spec.acceptanceCriteria,
        assignedAgent: spec.agent,
        priority: spec.priority,
        dependsOn: dependencies,
        files: spec.files,
        maxAttempts,
      });
      ids.push(task.id);
      created.push(task);
    }
    return created;
  }

  async appendResultEvidence(id: string, evidence: TaskResult["evidence"]): Promise<void> {
    await this.#store.update((all) => {
      const task = all.find((entry) => entry.id === id);
      if (!task) throw new NotFoundError("Task", id);
      if (!task.result) return;
      const seen = new Set(task.result.evidence.map((item) => `${item.check}|${item.status}|${item.evidence}`));
      for (const item of evidence) {
        const key = `${item.check}|${item.status}|${item.evidence}`;
        if (!seen.has(key)) {
          task.result.evidence.push(item);
          seen.add(key);
        }
      }
      task.updatedAt = nowIso();
    });
  }

  async setReviewStatus(id: string, reviewStatus: TaskResult["reviewStatus"], note?: string): Promise<void> {
    await this.#store.update((all) => {
      const task = all.find((entry) => entry.id === id);
      if (!task) throw new NotFoundError("Task", id);
      if (task.result) task.result.reviewStatus = reviewStatus;
      if (note) {
        task.history.push({
          at: nowIso(),
          from: task.status,
          to: task.status,
          actor: "code-reviewer",
          note,
        });
      }
      task.updatedAt = nowIso();
    });
  }

  async resetForRetry(id: string, actor: string, note: string): Promise<Task> {
    const task = await this.get(id);
    if (task.attempts >= task.maxAttempts) {
      throw new ValidationError(
        `Task ${id} exhausted its retry budget (${task.attempts}/${task.maxAttempts})`,
      );
    }
    if (task.status === "FAILED") {
      return this.transition(id, "ASSIGNED", actor, note);
    }
    if (task.status === "BLOCKED") {
      return this.transition(id, "ASSIGNED", actor, note);
    }
    throw new ValidationError(`Task ${id} is not retryable from ${task.status}`);
  }
}
