/**
 * Core vocabulary shared by every GGS subsystem.
 *
 * Kept dependency-free so it can be imported from security, orchestration,
 * tools, providers and the server without circular imports.
 */

export const AGENT_IDS = [
  "project-manager",
  "creative-director",
  "game-designer",
  "lead-programmer",
  "3d-asset-specialist",
  "animator",
  "level-designer",
  "ui-ux-designer",
  "qa-engineer",
  "code-reviewer",
  "build-and-release-engineer",
] as const;

export type AgentId = (typeof AGENT_IDS)[number];

export function isAgentId(value: unknown): value is AgentId {
  return typeof value === "string" && (AGENT_IDS as readonly string[]).includes(value);
}

/** Task lifecycle. Transitions are enforced in orchestrator/lifecycle.ts. */
export const TASK_STATUSES = [
  "PENDING",
  "ASSIGNED",
  "IN_PROGRESS",
  "REVIEW",
  "TESTING",
  "COMPLETED",
  "BLOCKED",
  "FAILED",
  "CANCELLED",
  "AWAITING_APPROVAL",
] as const;

export type TaskStatus = (typeof TASK_STATUSES)[number];

/** The nine workflow stages. Every run records every stage. None are skippable. */
export const WORKFLOW_STAGES = [
  "UNDERSTAND",
  "PLAN",
  "BUILD",
  "INTEGRATE",
  "TEST",
  "REPORT",
  "FIX",
  "RETEST",
  "APPROVAL",
] as const;

export type WorkflowStage = (typeof WORKFLOW_STAGES)[number];

export const STAGE_STATUSES = [
  "PENDING",
  "RUNNING",
  "PASSED",
  "FAILED",
  "BLOCKED",
] as const;

export type StageStatus = (typeof STAGE_STATUSES)[number];

export const WORKFLOW_STATUSES = [
  "RUNNING",
  "AWAITING_APPROVAL",
  "APPROVED",
  "REJECTED",
  "FAILED",
  "BLOCKED",
] as const;

export type WorkflowStatus = (typeof WORKFLOW_STATUSES)[number];

/**
 * Capabilities. The global policy is a ceiling: an agent can never receive a
 * permission the global policy does not allow, and no agent receives a
 * permission it does not explicitly list.
 */
export const PERMISSIONS = [
  "fs.read",
  "fs.list",
  "fs.search",
  "fs.write",
  "fs.create",
  "fs.delete",
  "git.read",
  "git.write",
  "shell.exec",
  "test.run",
  "build.run",
  "analysis.static",
  "asset.inspect",
  "docs.write",
  "external.access",
  "task.delegate",
  "model.call",
] as const;

export type Permission = (typeof PERMISSIONS)[number];

export function isPermission(value: unknown): value is Permission {
  return typeof value === "string" && (PERMISSIONS as readonly string[]).includes(value);
}

export const TEST_LABELS = ["AUTO", "ENGINE", "DEVICE", "AI-REVIEW"] as const;
export type TestLabel = (typeof TEST_LABELS)[number];

export const EVIDENCE_STATUSES = [
  "PASS",
  "FAIL",
  "BLOCKED",
  "INCONCLUSIVE",
  "NOT_TESTED",
] as const;
export type EvidenceStatus = (typeof EVIDENCE_STATUSES)[number];

export const PRIORITIES = ["low", "normal", "high", "critical"] as const;
export type Priority = (typeof PRIORITIES)[number];

export type TestEvidence = {
  /** AUTO is the only label GGS itself can produce. ENGINE/DEVICE are Director-supplied. */
  label: TestLabel;
  status: EvidenceStatus;
  check: string;
  evidence: string;
  date: string;
  command?: string;
  exitCode?: number;
  durationMs?: number;
};

export function evidence(
  label: TestLabel,
  status: EvidenceStatus,
  check: string,
  detail: string,
  extra: Partial<Pick<TestEvidence, "command" | "exitCode" | "durationMs" | "date">> = {},
): TestEvidence {
  return {
    label,
    status,
    check,
    evidence: detail,
    date: extra.date ?? new Date().toISOString(),
    ...(extra.command !== undefined ? { command: extra.command } : {}),
    ...(extra.exitCode !== undefined ? { exitCode: extra.exitCode } : {}),
    ...(extra.durationMs !== undefined ? { durationMs: extra.durationMs } : {}),
  };
}

export type CriterionResult = {
  criterion: string;
  met: boolean | "unknown";
  evidence: string;
};

export type ToolExecutionRecord = {
  tool: string;
  ok: boolean;
  inputSummary: string;
  outputSummary: string;
  changedFiles: string[];
  evidence: TestEvidence[];
  durationMs: number;
};

export type AgentRunStatus = "COMPLETED" | "INCOMPLETE" | "BLOCKED" | "FAILED";

export type AgentRunResult = {
  agent: AgentId;
  taskId: string;
  status: AgentRunStatus;
  summary: string;
  criteria: CriterionResult[];
  filesChanged: string[];
  evidence: TestEvidence[];
  limitations: string[];
  handoffNotes: string;
  reviewStatus: "pending" | "not_required" | "reviewed" | "changes_requested";
  toolExecutions: ToolExecutionRecord[];
  provider: string;
  model: string;
  /** Raw final model text (JSON expected). */
  rawOutput: string;
  finalJson?: Record<string, unknown>;
  fallbackChain?: string[];
  error?: string;
  usage?: { inputTokens?: number; outputTokens?: number };
};

export type ApprovalAction =
  | "git.commit"
  | "git.push"
  | "git.merge"
  | "release.tag"
  | "fs.delete"
  | "config.modify"
  | "security.policy.change"
  | "dependency.install"
  | "workflow.complete"
  | "custom";

export type ApprovalRequest = {
  id: string;
  action: ApprovalAction;
  description: string;
  requestedBy: AgentId | "director" | "system";
  reason: string;
  resources: string[];
  status: "pending" | "approved" | "rejected";
  createdAt: string;
  decidedAt?: string;
  decidedBy?: string;
  decisionReason?: string;
  workflowId?: string;
};

export type AuditEvent = {
  id: string;
  timestamp: string;
  type: string;
  actor: string;
  action: string;
  resource?: string;
  outcome: "allowed" | "denied" | "recorded";
  detail?: string;
};
