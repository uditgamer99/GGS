import type {
  AgentId,
  CriterionResult,
  Priority,
  TaskStatus,
  TestEvidence,
  WorkflowStage,
  WorkflowStatus,
  StageStatus,
  ApprovalRequest,
  AuditEvent,
} from "../core/types.ts";

export type TaskEvent = {
  at: string;
  from: TaskStatus | null;
  to: TaskStatus;
  actor: string;
  note?: string;
};

export type TaskResult = {
  agent: AgentId;
  runStatus: "COMPLETED" | "INCOMPLETE" | "BLOCKED" | "FAILED";
  summary: string;
  criteria: CriterionResult[];
  filesChanged: string[];
  evidence: TestEvidence[];
  limitations: string[];
  handoffNotes: string;
  reviewStatus: "pending" | "not_required" | "reviewed" | "changes_requested";
  provider: string;
  model: string;
  completedAt: string;
};

export type Task = {
  id: string;
  workflowId: string;
  title: string;
  description: string;
  acceptanceCriteria: string[];
  assignedAgent?: AgentId;
  status: TaskStatus;
  priority: Priority;
  dependsOn: string[];
  /** Files this task is allowed to modify; used for conflict detection. */
  files: string[];
  attempts: number;
  maxAttempts: number;
  createdAt: string;
  updatedAt: string;
  result?: TaskResult;
  blockedReason?: string;
  failureReason?: string;
  history: TaskEvent[];
};

export type PlanTaskSpec = {
  /** Indexes into the plan's task array. */
  dependsOn?: number[];
  title: string;
  description: string;
  agent: AgentId;
  acceptanceCriteria: string[];
  files: string[];
  priority?: Priority;
};

export type Plan = {
  summary: string;
  tasks: PlanTaskSpec[];
  assumptions: string[];
  limitations: string[];
};

export type StageRecord = {
  stage: WorkflowStage;
  status: StageStatus;
  startedAt?: string;
  endedAt?: string;
  summary?: string;
  evidence: string[];
  agentId?: AgentId;
};

export type WorkflowRun = {
  id: string;
  request: string;
  status: WorkflowStatus;
  currentStage: WorkflowStage;
  stages: StageRecord[];
  provider: string;
  createdAt: string;
  updatedAt: string;
  plan?: Plan;
  approvalId?: string;
  summary?: string;
  error?: string;
  contextEvidence: string[];
};

export type QualityVerdict = {
  ok: boolean;
  reasons: string[];
  warnings: string[];
};

export type StudioSnapshot = {
  project: {
    name: string;
    root: string;
    technologies: string[];
    inspectedAt?: string;
  };
  tasks: Task[];
  workflows: WorkflowRun[];
  approvals: ApprovalRequest[];
  securityEvents: AuditEvent[];
  agents: Array<{
    id: AgentId;
    name: string;
    role: string;
    permissions: string[];
    tools: string[];
    currentTasks: string[];
  }>;
  counts: Record<string, number>;
  health: { status: "healthy" | "attention" | "blocked"; reasons: string[] };
  recentActivity: AuditEvent[];
};
