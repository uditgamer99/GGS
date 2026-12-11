import type { TaskStatus } from "../core/types.ts";
import { GgsError } from "../core/errors.ts";

/**
 * Task lifecycle:
 * PENDING -> ASSIGNED -> IN_PROGRESS -> REVIEW -> TESTING -> COMPLETED
 * plus BLOCKED, FAILED, CANCELLED and AWAITING_APPROVAL recovery paths.
 */
export const TASK_TRANSITIONS: Readonly<Record<TaskStatus, readonly TaskStatus[]>> = {
  PENDING: ["ASSIGNED", "BLOCKED", "CANCELLED"],
  ASSIGNED: ["IN_PROGRESS", "PENDING", "BLOCKED", "CANCELLED"],
  IN_PROGRESS: ["REVIEW", "TESTING", "FAILED", "BLOCKED", "AWAITING_APPROVAL", "CANCELLED"],
  REVIEW: ["TESTING", "IN_PROGRESS", "COMPLETED", "FAILED", "BLOCKED", "CANCELLED"],
  TESTING: ["COMPLETED", "FAILED", "IN_PROGRESS", "BLOCKED", "CANCELLED", "AWAITING_APPROVAL"],
  FAILED: ["ASSIGNED", "PENDING", "BLOCKED", "CANCELLED"],
  BLOCKED: ["PENDING", "ASSIGNED", "FAILED", "CANCELLED"],
  AWAITING_APPROVAL: ["COMPLETED", "IN_PROGRESS", "FAILED", "CANCELLED"],
  COMPLETED: [],
  CANCELLED: [],
};

export function canTransition(from: TaskStatus, to: TaskStatus): boolean {
  return TASK_TRANSITIONS[from].includes(to);
}

export function assertTransition(from: TaskStatus, to: TaskStatus, taskId = "task"): void {
  if (!canTransition(from, to)) {
    throw new GgsError(
      "validation.invalid_state_transition",
      `Invalid task transition for ${taskId}: ${from} -> ${to}`,
      { taskId, from, to },
    );
  }
}

export function isTerminal(status: TaskStatus): boolean {
  return status === "COMPLETED" || status === "CANCELLED";
}
