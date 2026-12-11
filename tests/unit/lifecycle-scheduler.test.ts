import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { TaskStore } from "../../src/orchestrator/task-store.ts";
import { canTransition, assertTransition } from "../../src/orchestrator/lifecycle.ts";
import {
  analyzeDependencies,
  dependenciesSatisfied,
  dependencyBlocked,
  findPlanFileConflicts,
  topologicalOrder,
} from "../../src/orchestrator/scheduler.ts";
import { FileLockManager } from "../../src/orchestrator/locks.ts";
import { makeWorkspace, cleanup } from "../helpers.ts";
import type { Task } from "../../src/orchestrator/types.ts";

test("task lifecycle allows only declared transitions", () => {
  assert.equal(canTransition("PENDING", "ASSIGNED"), true);
  assert.equal(canTransition("ASSIGNED", "IN_PROGRESS"), true);
  assert.equal(canTransition("IN_PROGRESS", "REVIEW"), true);
  assert.equal(canTransition("REVIEW", "TESTING"), true);
  assert.equal(canTransition("PENDING", "COMPLETED"), false);
  assert.equal(canTransition("COMPLETED", "IN_PROGRESS"), false);
  assert.throws(() => assertTransition("COMPLETED", "IN_PROGRESS", "task_x"), /Invalid task transition/);
});

test("task store enforces lifecycle, retry budget and history", async () => {
  const root = await makeWorkspace("ggs-taskstore");
  try {
    const store = new TaskStore(join(root, "tasks.json"));
    const task = await store.create({
      workflowId: "wf_1",
      title: "Implement aspect",
      description: "Implement the requested aspect.",
      acceptanceCriteria: ["File exists"],
      assignedAgent: "lead-programmer",
      files: ["src/aspect.ts"],
      maxAttempts: 1,
    });
    assert.equal(task.status, "PENDING");
    await assert.rejects(store.transition(task.id, "IN_PROGRESS", "agent"), /Invalid task transition/);
    await store.transition(task.id, "ASSIGNED", "project-manager");
    await store.transition(task.id, "IN_PROGRESS", "agent");
    const inProgress = await store.get(task.id);
    assert.equal(inProgress.attempts, 1);
    await store.transition(task.id, "FAILED", "agent", "boom", { failureReason: "boom" });
    await assert.rejects(store.resetForRetry(task.id, "project-manager", "retry"), /retry budget/);
    const failed = await store.get(task.id);
    assert.equal(failed.failureReason, "boom");
    assert.ok(failed.history.length >= 4);
  } finally {
    await cleanup(root);
  }
});

function syntheticTask(overrides: Partial<Task> & { id: string }): Task {
  return {
    workflowId: "wf",
    title: overrides.id,
    description: "",
    acceptanceCriteria: ["x"],
    status: "PENDING",
    priority: "normal",
    dependsOn: [],
    files: [],
    attempts: 0,
    maxAttempts: 2,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    history: [],
    ...overrides,
  };
}

test("dependency analysis detects missing dependencies, self-dependencies and cycles", () => {
  const a = syntheticTask({ id: "a", dependsOn: ["b"] });
  const b = syntheticTask({ id: "b", dependsOn: ["a"] });
  const self = syntheticTask({ id: "c", dependsOn: ["c"] });
  const missing = syntheticTask({ id: "d", dependsOn: ["nope"] });
  const issues = analyzeDependencies([a, b, self, missing]);
  assert.ok(issues.some((issue) => issue.kind === "cycle"));
  assert.ok(issues.some((issue) => issue.kind === "self_dependency"));
  assert.ok(issues.some((issue) => issue.kind === "unknown_dependency"));
});

test("topological order respects dependency chains and priorities", () => {
  const design = syntheticTask({ id: "design", priority: "low" });
  const implementation = syntheticTask({ id: "implementation", dependsOn: ["design"], priority: "high" });
  const tests = syntheticTask({ id: "tests", dependsOn: ["implementation"], priority: "critical" });
  const independent = syntheticTask({ id: "independent", priority: "normal" });
  const order = topologicalOrder([tests, implementation, design, independent]).map((task) => task.id);
  assert.ok(order.indexOf("design") < order.indexOf("implementation"));
  assert.ok(order.indexOf("implementation") < order.indexOf("tests"));
  assert.equal(order[0], "independent");
});

test("dependent work may start once its dependency reaches review", () => {
  const dependency = syntheticTask({ id: "dep", status: "REVIEW" });
  const dependent = syntheticTask({ id: "child", dependsOn: ["dep"] });
  assert.equal(dependenciesSatisfied(dependent, [dependency, dependent]), true);
  dependency.status = "FAILED";
  assert.equal(dependenciesSatisfied(dependent, [dependency, dependent]), false);
  assert.match(dependencyBlocked(dependent, [dependency, dependent]) ?? "", /FAILED/);
});

test("plan conflicts are reported when file claims overlap without ordering", () => {
  const a = syntheticTask({ id: "a", files: ["src/shared.ts"] });
  const b = syntheticTask({ id: "b", files: ["src/shared.ts"] });
  assert.equal(findPlanFileConflicts([a, b]).length, 1);
  b.dependsOn = ["a"];
  assert.equal(findPlanFileConflicts([a, b]).length, 0);
});

test("file locks prevent two agents from writing the same resource concurrently", () => {
  const locks = new FileLockManager();
  const first = syntheticTask({ id: "first", files: ["src/shared/feature.ts"], assignedAgent: "lead-programmer" });
  const second = syntheticTask({ id: "second", files: ["src/shared"], assignedAgent: "qa-engineer" });
  assert.equal(locks.acquire(first).ok, true);
  const conflict = locks.acquire(second);
  assert.equal(conflict.ok, false);
  assert.ok(conflict.conflicts.length > 0);
  locks.release(first.id);
  assert.equal(locks.acquire(second).ok, true);
  assert.equal(locks.active().length, 1);
});
