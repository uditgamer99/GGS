import { mkdir, stat } from "node:fs/promises";
import { join } from "node:path";
import type {
  AgentId,
  ApprovalRequest,
  AuditEvent,
  EvidenceStatus,
  StageStatus,
  TestEvidence,
  WorkflowStage,
  WorkflowStatus,
} from "../core/types.ts";
import { WORKFLOW_STAGES } from "../core/types.ts";
import { errorMessage } from "../core/errors.ts";
import { nowIso, newId } from "../core/ids.ts";
import { Logger, silentLogger } from "../core/logger.ts";
import { toPosixRelative } from "../core/glob.ts";
import { loadConfig } from "../config.ts";
import type { GgsConfig } from "../config.ts";
import { loadAgents } from "../agents/loader.ts";
import type { AgentDefinition } from "../agents/types.ts";
import { AgentRuntime } from "../agents/runtime.ts";
import type { TaskExpectedOutput } from "../agents/directive.ts";
import { Policy } from "../security/policy.ts";
import { PathGuard } from "../security/path-guard.ts";
import { AccessControl } from "../security/access.ts";
import { AuditLog } from "../security/audit.ts";
import { ApprovalManager } from "../security/approvals.ts";
import { createDefaultTools } from "../tools/index.ts";
import { ToolRegistry } from "../tools/registry.ts";
import { ProviderRegistry } from "../providers/registry.ts";
import { discoverSkills, selectSkills } from "../skills/skills.ts";
import type { Skill, SkillIssue } from "../skills/skills.ts";
import { inspectProject, ProjectMemory } from "../project/inspector.ts";
import type { ProjectContext } from "../project/inspector.ts";
import { JsonStore } from "../storage/store.ts";
import { TaskStore } from "./task-store.ts";
import { FileLockManager } from "./locks.ts";
import { analyzeDependencies, dependencyBlocked, dependenciesSatisfied, findPlanFileConflicts, topologicalOrder } from "./scheduler.ts";
import { evaluateTaskQuality } from "./quality.ts";
import { extractPlanObject, validatePlan } from "./plan.ts";
import { ReportStore } from "../reports/store.ts";
import { buildWorkflowReport } from "../reports/report.ts";
import type { SystemReport } from "../reports/report.ts";
import type { Plan, StageRecord, StudioSnapshot, Task, TaskResult, WorkflowRun } from "./types.ts";

export type StudioEngineOptions = {
  root: string;
  config?: GgsConfig;
  interactive?: boolean;
  logger?: Logger;
  /** CLI-level provider override; agent-specific configuration is used otherwise. */
  provider?: string;
};

type StageOutcome = {
  status: Exclude<StageStatus, "PENDING" | "RUNNING">;
  summary: string;
  evidence: string[];
  agentId?: AgentId;
};

function truncate(value: string, max = 120): string {
  return value.length <= max ? value : `${value.slice(0, max - 3)}...`;
}

function isCodeFile(path: string): boolean {
  return /\.(ts|tsx|js|jsx|mjs|cjs|py|gd|cs|c|h|cpp|hpp|rs|go|java|kt|swift|lua|sh)$/i.test(path);
}

function evidenceLine(item: TestEvidence): string {
  return `[${item.label}] [${item.status}] ${item.check} | ${item.evidence.slice(0, 400)}`;
}

export class StudioEngine {
  readonly root: string;
  readonly config: GgsConfig;
  readonly interactive: boolean;
  readonly logger: Logger;
  readonly stateDir: string;
  readonly audit: AuditLog;
  readonly approvals: ApprovalManager;
  readonly memory: ProjectMemory;
  readonly taskStore: TaskStore;
  readonly reportStore: ReportStore;
  readonly paths: PathGuard;
  readonly providers: ProviderRegistry;
  readonly policy: Policy;
  readonly access: AccessControl;
  readonly tools: ToolRegistry;
  readonly runtime: AgentRuntime;
  readonly agents: AgentDefinition[];
  readonly skills: Skill[];
  readonly skillIssues: SkillIssue[];
  readonly warnings: string[];
  context?: ProjectContext;
  readonly #providerOverride?: string;
  readonly #workflows: JsonStore<WorkflowRun[]>;
  readonly #locks = new FileLockManager();
  readonly #executing = new Set<string>();

  private constructor(options: StudioEngineOptions, config: GgsConfig, agents: AgentDefinition[], skills: Skill[], skillIssues: SkillIssue[], warnings: string[]) {
    this.root = options.root;
    this.config = config;
    this.interactive = options.interactive ?? config.security.interactive;
    this.logger = options.logger ?? silentLogger;
    this.agents = agents;
    this.skills = skills;
    this.skillIssues = skillIssues;
    this.warnings = warnings;
    this.stateDir = join(this.root, config.stateDir);
    this.#providerOverride = options.provider;
    this.#workflows = new JsonStore<WorkflowRun[]>(join(this.stateDir, "workflows.json"), () => []);

    this.audit = new AuditLog(join(this.stateDir, "security", "audit.jsonl"));
    this.approvals = new ApprovalManager(join(this.stateDir, "security", "approvals.json"), this.audit, {
      interactive: this.interactive,
    });
    this.memory = new ProjectMemory(this.stateDir);
    this.taskStore = new TaskStore(join(this.stateDir, "tasks.json"));
    this.reportStore = new ReportStore(this.root, config.reportsDir, this.stateDir);
    this.paths = new PathGuard(this.root, config.security.protectedRead, config.security.protectedWrite);
    this.policy = new Policy(agents);
    this.access = new AccessControl(this.policy, this.paths);
    this.tools = new ToolRegistry(
      createDefaultTools(),
      this.access,
      this.approvals,
      this.audit,
      config,
      this.root,
      this.logger.child("tools"),
      this.interactive,
    );
    this.providers = new ProviderRegistry(config, this.logger.child("providers"));
    this.runtime = new AgentRuntime(
      this.providers,
      this.tools,
      this.audit,
      config,
      this.root,
      this.logger.child("runtime"),
    );
  }

  static async create(options: StudioEngineOptions): Promise<StudioEngine> {
    const config = options.config ?? (await loadConfig(options.root));
    const loaded = await loadAgents(options.root);
    const skills = await discoverSkills(options.root);
    const engine = new StudioEngine(
      options,
      config,
      loaded.agents,
      skills.skills,
      skills.issues,
      loaded.warnings,
    );
    await engine.init();
    return engine;
  }

  private async init(): Promise<void> {
    await mkdir(join(this.stateDir, "security"), { recursive: true });
    await mkdir(join(this.stateDir, "reports"), { recursive: true });
    await mkdir(join(this.root, this.config.reportsDir), { recursive: true });
    this.context = await inspectProject(this.root);
    await this.memory.saveContext(this.context);
    await this.audit.record("engine.init", "system", "engine.init", "recorded", {
      detail: `Agents: ${this.agents.length}; skills: ${this.skills.length}; provider: ${this.#providerOverride ?? this.config.providers.default}; interactive: ${this.interactive}`,
    });
    this.logger.info("Studio engine initialized", {
      root: this.root,
      agents: this.agents.length,
      skills: this.skills.length,
      provider: this.#providerOverride ?? this.config.providers.default,
    });
  }

  async refreshContext(): Promise<ProjectContext> {
    const context = await inspectProject(this.root);
    this.context = context;
    await this.memory.saveContext(context);
    return context;
  }

  async createWorkflow(request: string): Promise<WorkflowRun> {
    const trimmed = request.trim();
    if (trimmed.length < 3) throw new Error("A workflow request must be at least 3 characters");
    if (trimmed.length > 20_000) throw new Error("Workflow request is too long");
    const now = nowIso();
    const workflow: WorkflowRun = {
      id: newId.workflow(),
      request: trimmed,
      status: "RUNNING",
      currentStage: "UNDERSTAND",
      stages: WORKFLOW_STAGES.map((stage) => ({ stage, status: "PENDING", evidence: [] })),
      provider: this.#providerOverride ?? this.config.providers.default,
      createdAt: now,
      updatedAt: now,
      contextEvidence: [],
    };
    await this.#workflows.update((all) => {
      all.push(workflow);
    });
    await this.audit.record("workflow.created", "director", "workflow.create", "recorded", {
      resource: workflow.id,
      detail: trimmed.slice(0, 300),
    });
    return workflow;
  }

  async listWorkflows(): Promise<WorkflowRun[]> {
    return this.#workflows.read();
  }

  async getWorkflow(id: string): Promise<WorkflowRun> {
    const workflow = (await this.#workflows.read()).find((entry) => entry.id === id);
    if (!workflow) throw new Error(`Workflow not found: ${id}`);
    return workflow;
  }

  async listTasks(): Promise<Task[]> {
    return this.taskStore.list();
  }

  async getTask(id: string): Promise<Task> {
    return this.taskStore.get(id);
  }

  async createManualTask(input: {
    workflowId?: string;
    title: string;
    description: string;
    acceptanceCriteria: string[];
    agent?: AgentId;
    priority?: "low" | "normal" | "high" | "critical";
    files?: string[];
  }): Promise<Task> {
    const task = await this.taskStore.create({
      workflowId: input.workflowId ?? "manual",
      title: input.title,
      description: input.description,
      acceptanceCriteria: input.acceptanceCriteria,
      ...(input.agent ? { assignedAgent: input.agent } : {}),
      ...(input.priority ? { priority: input.priority } : {}),
      ...(input.files ? { files: input.files } : {}),
      maxAttempts: this.config.security.maxTaskAttempts,
    });
    await this.audit.record("task.created", "director", "task.create", "recorded", {
      resource: task.id,
      detail: task.title,
    });
    return task;
  }

  async assignTask(taskId: string, agent: AgentId): Promise<Task> {
    this.policy.getAgent(agent);
    let task = await this.getTask(taskId);
    if (task.status === "ASSIGNED" && task.assignedAgent !== agent) {
      task = await this.taskStore.transition(taskId, "PENDING", "director", "Reassign task");
    }
    if (task.status === "PENDING") {
      task = await this.taskStore.transition(taskId, "ASSIGNED", "director", `Assigned to ${agent}`, {
        assignedAgent: agent,
      });
    } else if (task.assignedAgent !== agent) {
      throw new Error(`Task ${taskId} is ${task.status}; it cannot be reassigned now`);
    }
    return task;
  }

  async listApprovals(): Promise<ApprovalRequest[]> {
    return this.approvals.list();
  }

  async securityEvents(limit = 100): Promise<AuditEvent[]> {
    return this.audit.list(limit);
  }

  async reports(): Promise<Awaited<ReturnType<ReportStore["index"]>>> {
    return this.reportStore.index();
  }

  async decideApproval(
    approvalId: string,
    decision: "approved" | "rejected",
    decidedBy: string,
    reason = "",
  ): Promise<{ approval: ApprovalRequest; workflow?: WorkflowRun }> {
    const approval = await this.approvals.decide(approvalId, decision, decidedBy, reason);
    if (!approval.workflowId) return { approval };
    const workflow = await this.#updateWorkflow(approval.workflowId, (current) => {
      current.status = decision === "approved" ? "APPROVED" : "REJECTED";
      current.summary =
        decision === "approved"
          ? `Approved by ${decidedBy}. ${current.summary ?? ""}`.trim()
          : `Rejected by ${decidedBy}${reason ? `: ${reason}` : ""}.`;
      current.approvalId = approval.id;
    });
    const tasks = await this.taskStore.forWorkflow(workflow.id);
    const report = buildWorkflowReport({
      workflow,
      tasks,
      reportId: newId.report(),
      provider: workflow.provider,
      approval: {
        id: approval.id,
        status: approval.status,
        ...(approval.decidedBy ? { decidedBy: approval.decidedBy } : {}),
      },
    });
    await this.reportStore.save(report);
    return { approval, workflow: await this.getWorkflow(approval.workflowId) };
  }

  async runWorkflow(workflowId: string, options: { resume?: boolean } = {}): Promise<WorkflowRun> {
    if (this.#executing.has(workflowId)) throw new Error(`Workflow ${workflowId} is already running`);
    let workflow = await this.getWorkflow(workflowId);
    if (workflow.status === "APPROVED" || workflow.status === "REJECTED") return workflow;
    if (workflow.status === "AWAITING_APPROVAL") return workflow;
    if ((workflow.status === "BLOCKED" || workflow.status === "FAILED") && options.resume !== true) {
      throw new Error(`Workflow ${workflowId} is ${workflow.status}; pass resume to retry it`);
    }
    if (options.resume === true) {
      workflow = await this.#updateWorkflow(workflowId, (current) => {
        for (const stage of current.stages) {
          if (stage.status !== "PASSED") {
            stage.status = "PENDING";
            stage.summary = undefined;
            stage.evidence = [];
          }
        }
        current.status = "RUNNING";
        current.error = undefined;
      });
    }

    this.#executing.add(workflowId);
    this.#locks.clear();
    try {
      let blockedBy: string | undefined;
      for (const stage of WORKFLOW_STAGES) {
        workflow = await this.getWorkflow(workflowId);
        const record = workflow.stages.find((entry) => entry.stage === stage);
        if (record?.status === "PASSED") continue;
        if (blockedBy) {
          await this.#setStage(workflowId, stage, {
            status: "BLOCKED",
            summary: `Not executed because ${blockedBy}.`,
            evidence: [],
          });
          continue;
        }
        const outcome = await this.#runStage(workflow, stage);
        if (outcome.status === "BLOCKED" || outcome.status === "FAILED") {
          blockedBy = `${stage} ${outcome.status}: ${outcome.summary}`;
          workflow = await this.#updateWorkflow(workflowId, (current) => {
            current.status = outcome.status === "BLOCKED" ? "BLOCKED" : "FAILED";
            current.error = outcome.summary;
            current.summary = current.summary ?? outcome.summary;
          });
        }
      }

      workflow = await this.getWorkflow(workflowId);
      if (workflow.status === "RUNNING") {
        workflow = await this.#updateWorkflow(workflowId, (current) => {
          current.status = "AWAITING_APPROVAL";
          current.summary = current.summary ?? "All stages executed; awaiting Director approval.";
        });
      }
      if (workflow.status === "BLOCKED" || workflow.status === "FAILED") {
        const tasks = await this.taskStore.forWorkflow(workflowId);
        const report = buildWorkflowReport({
          workflow,
          tasks,
          reportId: newId.report(),
          provider: workflow.provider,
          extraLimitations: [workflow.error ?? "Workflow stopped before approval."],
        });
        const saved = await this.reportStore.save(report);
        await this.#updateWorkflow(workflowId, (current) => {
          current.summary = `${current.summary ?? ""} Report: ${toPosixRelative(this.root, saved.markdownPath)}`.trim();
        });
      }
      return this.getWorkflow(workflowId);
    } finally {
      this.#locks.clear();
      this.#executing.delete(workflowId);
    }
  }

  async snapshot(): Promise<StudioSnapshot> {
    const [tasks, workflows, approvals, events] = await Promise.all([
      this.taskStore.list(),
      this.#workflows.read(),
      this.approvals.list(),
      this.audit.list(200),
    ]);
    const counts: Record<string, number> = {};
    for (const task of tasks) counts[`task:${task.status}`] = (counts[`task:${task.status}`] ?? 0) + 1;
    for (const workflow of workflows) {
      counts[`workflow:${workflow.status}`] = (counts[`workflow:${workflow.status}`] ?? 0) + 1;
    }
    counts["approval:pending"] = approvals.filter((approval) => approval.status === "pending").length;
    const recentDenials = events.filter((event) => event.outcome === "denied").slice(0, 20);
    const reasons: string[] = [];
    if (tasks.some((task) => task.status === "FAILED" || task.status === "BLOCKED")) reasons.push("Some tasks are failed or blocked");
    if (workflows.some((workflow) => workflow.status === "BLOCKED" || workflow.status === "FAILED")) reasons.push("Some workflows are blocked or failed");
    if (recentDenials.length > 0) reasons.push(`${recentDenials.length} recent denied security action(s)`);
    const pendingApprovals = approvals.filter((approval) => approval.status === "pending").length;
    if (pendingApprovals > 0) reasons.push(`${pendingApprovals} approval request(s) await the Director`);
    const health: StudioSnapshot["health"] = {
      status: reasons.some((reason) => reason.includes("blocked") || reason.includes("failed")) ? "blocked" : reasons.length > 0 ? "attention" : "healthy",
      reasons,
    };
    return {
      project: {
        name: this.context?.name ?? this.config.projectName,
        root: this.root,
        technologies: this.context?.technologies.map((tech) => tech.name) ?? [],
        ...(this.context?.inspectedAt ? { inspectedAt: this.context.inspectedAt } : {}),
      },
      tasks,
      workflows,
      approvals,
      securityEvents: events,
      agents: this.agents.map((agent) => ({
        id: agent.id,
        name: agent.name,
        role: agent.role,
        permissions: [...this.policy.effectivePermissions(agent.id)],
        tools: agent.tools,
        currentTasks: tasks
          .filter(
            (task) =>
              task.assignedAgent === agent.id &&
              ["ASSIGNED", "IN_PROGRESS", "REVIEW", "TESTING", "AWAITING_APPROVAL"].includes(task.status),
          )
          .map((task) => task.id),
      })),
      counts,
      health,
      recentActivity: events.slice(0, 20),
    };
  }

  async #updateWorkflow(id: string, mutator: (workflow: WorkflowRun) => void): Promise<WorkflowRun> {
    let updated: WorkflowRun | undefined;
    await this.#workflows.update((all) => {
      const workflow = all.find((entry) => entry.id === id);
      if (!workflow) throw new Error(`Workflow not found: ${id}`);
      mutator(workflow);
      workflow.updatedAt = nowIso();
      updated = workflow;
    });
    if (!updated) throw new Error(`Workflow not found: ${id}`);
    return updated;
  }

  async #setStage(
    workflowId: string,
    stage: WorkflowStage,
    patch: Partial<StageRecord> & { status: StageStatus },
  ): Promise<WorkflowRun> {
    return this.#updateWorkflow(workflowId, (workflow) => {
      let record = workflow.stages.find((entry) => entry.stage === stage);
      if (!record) {
        record = { stage, status: patch.status, evidence: [] };
        workflow.stages.push(record);
      }
      Object.assign(record, patch);
      record.evidence = patch.evidence ?? record.evidence ?? [];
      if (patch.status === "RUNNING") {
        record.startedAt = nowIso();
        record.endedAt = undefined;
      }
      if (patch.status === "PASSED" || patch.status === "FAILED" || patch.status === "BLOCKED") {
        record.endedAt = nowIso();
      }
      workflow.currentStage = stage;
    });
  }

  async #runStage(workflow: WorkflowRun, stage: WorkflowStage): Promise<StageOutcome> {
    await this.#setStage(workflow.id, stage, { status: "RUNNING", summary: "", evidence: [] });
    let outcome: StageOutcome;
    try {
      outcome = await this.#executeStage(workflow, stage);
    } catch (error) {
      outcome = {
        status: "FAILED",
        summary: `Stage threw: ${errorMessage(error)}`,
        evidence: [],
      };
    }
    await this.#setStage(workflow.id, stage, {
      status: outcome.status,
      summary: outcome.summary,
      evidence: outcome.evidence,
      ...(outcome.agentId ? { agentId: outcome.agentId } : {}),
    });
    await this.audit.record("workflow.stage", "system", stage, outcome.status === "PASSED" ? "allowed" : "denied", {
      resource: workflow.id,
      detail: outcome.summary.slice(0, 500),
    });
    return outcome;
  }

  async #executeStage(workflow: WorkflowRun, stage: WorkflowStage): Promise<StageOutcome> {
    switch (stage) {
      case "UNDERSTAND":
        return this.#stageUnderstand(workflow);
      case "PLAN":
        return this.#stagePlan(workflow);
      case "BUILD":
        return this.#stageBuild(workflow);
      case "INTEGRATE":
        return this.#stageIntegrate(workflow);
      case "TEST":
        return this.#stageTest(workflow);
      case "REPORT":
        return this.#stageReport(workflow);
      case "FIX":
        return this.#stageFix(workflow);
      case "RETEST":
        return this.#stageRetest(workflow);
      case "APPROVAL":
        return this.#stageApproval(workflow);
    }
  }

  async #stageUnderstand(workflow: WorkflowRun): Promise<StageOutcome> {
    const context = await this.refreshContext();
    const tests = context.tests.length;
    const evidence = [
      `Inspected ${context.fileCount} file(s) at ${context.root}.`,
      `Technologies: ${context.technologies.map((tech) => `${tech.name} [${tech.evidence}]`).join("; ") || "none detected"}.`,
      `Tests found: ${tests}. Git: ${context.git.isRepository ? `yes (${context.git.branch ?? "unknown"})` : "no"}.`,
      ...context.assumptions.map((item) => `Assumption (unverified): ${item}`),
    ];
    await this.#updateWorkflow(workflow.id, (current) => {
      current.contextEvidence = evidence;
    });
    return {
      status: "PASSED",
      summary: `Understood workspace: ${context.name}; ${context.technologies.length} technology marker(s), ${context.fileCount} files, ${tests} test file(s).`,
      evidence,
    };
  }

  async #stagePlan(workflow: WorkflowRun): Promise<StageOutcome> {
    const pm = this.policy.getAgent("project-manager");
    try {
      this.policy.assertDelegation(pm.id);
    } catch (error) {
      return { status: "BLOCKED", summary: errorMessage(error), evidence: [] };
    }
    const context = this.context ?? (await this.refreshContext());
    const skills = selectSkills(this.skills, {
      text: `${workflow.request} ${context.technologies.map((tech) => tech.name).join(" ")}`,
      agentHints: pm.skillHints,
      max: 3,
    }).map((selection) => selection.skill);
    const run = await this.runtime.run({
      agent: pm,
      task: {
        id: `${workflow.id}-plan`,
        title: `Create implementation plan: ${truncate(workflow.request, 90)}`,
        description:
          `The Studio Director requested:\n${workflow.request}\n\n` +
          "Break this into concrete tasks for the available specialists. Each task needs measurable acceptance criteria, file claims and dependencies. Do not plan tasks that cannot be verified.",
        acceptanceCriteria: [
          "Every task names a valid agent and at least one measurable acceptance criterion",
          "Dependencies and file ownership prevent conflicting edits",
          "Acceptance criteria cover the Director's request",
        ],
        files: [],
        attempt: 1,
      },
      expectedOutput: "plan",
      skills,
      context,
      ...(this.#providerOverride ? { provider: this.#providerOverride } : {}),
    });
    if (run.status !== "COMPLETED") {
      return {
        status: "BLOCKED",
        summary: `Planning failed: ${run.error ?? run.summary}`,
        evidence: [evidenceLine(run.evidence[0] ?? { label: "AUTO", status: "NOT_TESTED", check: "planning", evidence: "No plan", date: nowIso() })],
        agentId: pm.id,
      };
    }
    const rawPlan = extractPlanObject(run.rawOutput, run.finalJson);
    let plan: Plan;
    try {
      plan = validatePlan(rawPlan, {
        guard: this.paths,
        policy: this.policy,
        projectManager: pm.id,
        maxTasks: 12,
      });
    } catch (error) {
      return {
        status: "BLOCKED",
        summary: `Plan rejected by validation: ${errorMessage(error)}`,
        evidence: [`Raw plan output: ${run.rawOutput.slice(0, 800)}`],
        agentId: pm.id,
      };
    }
    const tasks = await this.taskStore.createFromPlan(workflow.id, plan.tasks, this.config.security.maxTaskAttempts);
    const conflicts = findPlanFileConflicts(tasks);
    if (conflicts.length > 0) {
      for (const task of tasks) {
        if (task.status === "PENDING") await this.taskStore.transition(task.id, "CANCELLED", "project-manager", "Plan conflict");
      }
      return { status: "BLOCKED", summary: conflicts.join("; "), evidence: conflicts, agentId: pm.id };
    }
    await this.#updateWorkflow(workflow.id, (current) => {
      current.plan = plan;
      current.summary = plan.summary;
    });
    await this.memory.addDecision({
      title: `Plan accepted for ${truncate(workflow.request, 80)}`,
      decision: `${tasks.length} task(s): ${plan.tasks.map((task) => `${task.agent}:${task.title}`).join("; ")}`,
      reason: plan.summary,
      madeBy: "project-manager",
      workflowId: workflow.id,
    });
    return {
      status: "PASSED",
      summary: `Plan accepted: ${tasks.length} task(s) across ${new Set(plan.tasks.map((task) => task.agent)).size} agent(s).`,
      evidence: [
        plan.summary,
        ...plan.tasks.map(
          (task, index) => `Task ${index + 1}: ${task.agent} — ${task.title} | files: ${task.files.join(", ") || "none"} | deps: ${(task.dependsOn ?? []).join(",") || "none"}`,
        ),
        ...plan.assumptions.map((assumption) => `Plan assumption: ${assumption}`),
      ],
      agentId: pm.id,
    };
  }

  private expectedOutputFor(agent: AgentDefinition): TaskExpectedOutput {
    switch (agent.id) {
      case "project-manager":
        return "report";
      case "qa-engineer":
        return "qa";
      case "code-reviewer":
        return "review";
      case "build-and-release-engineer":
        return "build";
      case "lead-programmer":
        return "implementation";
      default:
        return "docs";
    }
  }

  private selectedSkills(agent: AgentDefinition, text: string): Skill[] {
    const tech = this.context?.technologies.map((entry) => entry.name).join(" ") ?? "";
    return selectSkills(this.skills, {
      text: `${text} ${tech}`,
      agentHints: agent.skillHints,
      max: 3,
    }).map((selection) => selection.skill);
  }

  async #runTask(workflow: WorkflowRun, inputTask: Task, extraInstructions?: string): Promise<Task> {
    let task = inputTask;
    if (task.status === "PENDING") {
      task = await this.taskStore.transition(task.id, "ASSIGNED", "project-manager", `Assigned to ${task.assignedAgent ?? "agent"}`);
    }
    if (task.status !== "ASSIGNED" && task.status !== "IN_PROGRESS") return task;
    if (!task.assignedAgent) {
      return this.taskStore.transition(task.id, "BLOCKED", "project-manager", "No assigned agent");
    }
    const agent = this.policy.getAgent(task.assignedAgent);
    const lock = this.#locks.acquire(task);
    if (!lock.ok) {
      await this.taskStore.transition(task.id, "BLOCKED", "project-manager", `File conflict: ${lock.conflicts.map((entry) => entry.path).join(", ")}`, {
        blockedReason: `Locked by ${lock.conflicts.map((entry) => entry.taskId).join(", ")}`,
      });
      return this.getTask(task.id);
    }
    if (task.status === "ASSIGNED") {
      task = await this.taskStore.transition(task.id, "IN_PROGRESS", `agent:${agent.id}`, "Work started");
    }

    try {
      const result = await this.runtime.run({
        agent,
        task: {
          id: task.id,
          title: task.title,
          description: task.description,
          acceptanceCriteria: task.acceptanceCriteria,
          files: task.files,
          attempt: task.attempts,
        },
        expectedOutput: this.expectedOutputFor(agent),
        skills: this.selectedSkills(agent, `${task.title} ${task.description} ${task.acceptanceCriteria.join(" ")}`),
        ...(this.context ? { context: this.context } : {}),
        ...(this.#providerOverride ? { provider: this.#providerOverride } : {}),
        ...(extraInstructions ? { extraInstructions } : {}),
      });
      const reviewStatus =
        this.expectedOutputFor(agent) === "review"
          ? result.reviewStatus
          : result.filesChanged.some((file) => isCodeFile(file))
            ? "pending"
            : "not_required";
      const taskResult: TaskResult = {
        agent: agent.id,
        runStatus: result.status,
        summary: result.summary,
        criteria: result.criteria,
        filesChanged: result.filesChanged,
        evidence: result.evidence,
        limitations: result.limitations,
        handoffNotes: result.handoffNotes,
        reviewStatus,
        provider: result.provider,
        model: result.model,
        completedAt: nowIso(),
      };
      this.#locks.release(task.id);
      if (result.status === "COMPLETED") {
        return this.taskStore.transition(task.id, "REVIEW", `agent:${agent.id}`, "Work complete; awaiting verification", {
          result: taskResult,
        });
      }
      return this.taskStore.transition(task.id, "FAILED", `agent:${agent.id}`, result.error ?? result.summary, {
        result: taskResult,
        failureReason: result.error ?? `Agent run status: ${result.status}`,
      });
    } catch (error) {
      this.#locks.release(task.id);
      return this.taskStore.transition(task.id, "FAILED", `agent:${agent.id}`, errorMessage(error), {
        failureReason: errorMessage(error),
      });
    } finally {
      this.#locks.release(task.id);
    }
  }

  async #stageBuild(workflow: WorkflowRun): Promise<StageOutcome> {
    let tasks = await this.taskStore.forWorkflow(workflow.id);
    if (tasks.length === 0) return { status: "BLOCKED", summary: "No tasks were created by the plan.", evidence: [] };
    const issues = analyzeDependencies(tasks);
    if (issues.length > 0) {
      return { status: "BLOCKED", summary: issues.map((issue) => issue.detail).join("; "), evidence: issues.map((issue) => `${issue.kind}: ${issue.detail}`) };
    }
    for (const task of topologicalOrder(tasks)) {
      const current = await this.getTask(task.id);
      if (!["PENDING", "ASSIGNED", "IN_PROGRESS"].includes(current.status)) continue;
      const blocked = dependencyBlocked(current, tasks);
      if (blocked) {
        if (current.status === "PENDING") {
          await this.taskStore.transition(current.id, "BLOCKED", "project-manager", blocked, { blockedReason: blocked });
        }
        continue;
      }
      if (!dependenciesSatisfied(current, tasks)) continue;
      await this.#runTask(workflow, current);
      tasks = await this.taskStore.forWorkflow(workflow.id);
    }
    const updated = await this.taskStore.forWorkflow(workflow.id);
    const produced = updated.filter((task) => ["REVIEW", "TESTING", "COMPLETED"].includes(task.status));
    const failed = updated.filter((task) => task.status === "FAILED");
    const blocked = updated.filter((task) => task.status === "BLOCKED");
    const evidence = updated.map(
      (task) => `${task.title} [${task.status}] agent=${task.assignedAgent ?? "none"} files=${task.result?.filesChanged.join(", ") || "none"}`,
    );
    if (produced.length === 0) {
      return {
        status: "BLOCKED",
        summary: `No task reached review. ${failed.length} failed, ${blocked.length} blocked.`,
        evidence,
      };
    }
    return {
      status: "PASSED",
      summary: `Build executed: ${produced.length} task(s) reached review, ${failed.length} failed, ${blocked.length} blocked.`,
      evidence,
    };
  }

  async #stageIntegrate(workflow: WorkflowRun): Promise<StageOutcome> {
    const tasks = await this.taskStore.forWorkflow(workflow.id);
    if (tasks.length === 0) return { status: "BLOCKED", summary: "No tasks to integrate.", evidence: [] };
    const issues: string[] = [];
    for (const issue of analyzeDependencies(tasks)) issues.push(`${issue.kind}: ${issue.detail}`);
    issues.push(...findPlanFileConflicts(tasks));

    const byId = new Map(tasks.map((task) => [task.id, task]));
    const dependsTransitively = (from: string, target: string, seen = new Set<string>()): boolean => {
      if (seen.has(from)) return false;
      seen.add(from);
      for (const dep of byId.get(from)?.dependsOn ?? []) {
        if (dep === target || dependsTransitively(dep, target, seen)) return true;
      }
      return false;
    };
    const changed = tasks.filter((task) => (task.result?.filesChanged.length ?? 0) > 0);
    for (let left = 0; left < changed.length; left += 1) {
      for (let right = left + 1; right < changed.length; right += 1) {
        const a = changed[left];
        const b = changed[right];
        if (!a || !b) continue;
        const overlap = (a.result?.filesChanged ?? []).find((fileA) =>
          (b.result?.filesChanged ?? []).some((fileB) => fileA === fileB),
        );
        if (overlap && !dependsTransitively(a.id, b.id) && !dependsTransitively(b.id, a.id)) {
          issues.push(`Integration conflict: ${a.title} and ${b.title} both changed ${overlap} without dependency ordering`);
        }
      }
    }
    const missing: string[] = [];
    for (const task of changed) {
      for (const file of task.result?.filesChanged ?? []) {
        try {
          const info = await stat(join(this.root, file));
          if (!info.isFile()) missing.push(file);
        } catch {
          missing.push(file);
        }
      }
    }
    for (const file of missing) issues.push(`Changed file is missing after integration: ${file}`);
    const evidence = [
      `${tasks.filter((task) => task.status === "COMPLETED").length} completed, ${tasks.filter((task) => task.status === "REVIEW").length} awaiting verification, ${tasks.filter((task) => task.status === "FAILED").length} failed.`,
      ...tasks.flatMap((task) => (task.result?.filesChanged ?? []).map((file) => `Integrated: ${file}`)),
    ];
    if (issues.length > 0) {
      return { status: "BLOCKED", summary: issues[0] ?? "Integration conflict", evidence: [...issues, ...evidence] };
    }
    return { status: "PASSED", summary: `Integrated ${changed.length} task result set(s); all changed files present.`, evidence };
  }

  async #automatedChecks(): Promise<{ evidence: TestEvidence[]; outputs: string[] }> {
    const evidenceItems: TestEvidence[] = [];
    const outputs: string[] = [];
    const tests = await this.tools.execute("qa-engineer", "run_tests", { suite: "all" });
    outputs.push(tests.output);
    evidenceItems.push(...(tests.data?.evidence ?? []));
    const typecheck = await this.tools.execute("qa-engineer", "static_analysis", {});
    outputs.push(typecheck.output);
    evidenceItems.push(...(typecheck.data?.evidence ?? []));
    if (evidenceItems.length === 0) {
      const failed = [tests, typecheck].filter((entry) => !entry.ok);
      evidenceItems.push({
        label: "AUTO",
        status: "NOT_TESTED",
        check: "automated-checks",
        evidence:
          failed.length > 0
            ? failed.map((entry) => `${entry.tool}: ${entry.error?.message ?? entry.output}`).join("; ")
            : "No automated check produced evidence.",
        date: nowIso(),
      });
    }
    return { evidence: evidenceItems, outputs };
  }

  async #applyEvidenceToTasks(workflowId: string, evidenceItems: TestEvidence[]): Promise<void> {
    const tasks = await this.taskStore.forWorkflow(workflowId);
    for (const task of tasks) {
      if (task.result) await this.taskStore.appendResultEvidence(task.id, evidenceItems);
    }
  }

  async #stageTest(workflow: WorkflowRun): Promise<StageOutcome> {
    const tasks = await this.taskStore.forWorkflow(workflow.id);
    if (tasks.length === 0) return { status: "BLOCKED", summary: "No tasks to test.", evidence: [] };
    const checks = await this.#automatedChecks();
    await this.#applyEvidenceToTasks(workflow.id, checks.evidence);
    for (const task of await this.taskStore.forWorkflow(workflow.id)) {
      if (task.status === "REVIEW") {
        const moved = await this.taskStore.transition(task.id, "TESTING", "qa-engineer", "Automated verification started");
        await this.taskStore.appendResultEvidence(moved.id, checks.evidence);
      } else if (task.status === "TESTING") {
        await this.taskStore.appendResultEvidence(task.id, checks.evidence);
      }
    }
    const passing = checks.evidence.filter((item) => item.status === "PASS");
    const failing = checks.evidence.filter((item) => item.status === "FAIL");
    const notTested = checks.evidence.filter((item) => item.status === "NOT_TESTED");
    return {
      status: "PASSED",
      summary: `Automated checks executed: ${passing.length} pass, ${failing.length} fail, ${notTested.length} not tested.`,
      evidence: checks.evidence.map(evidenceLine),
      agentId: "qa-engineer",
    };
  }

  async #stageReport(workflow: WorkflowRun): Promise<StageOutcome> {
    let tasks = await this.taskStore.forWorkflow(workflow.id);
    if (tasks.length === 0) return { status: "BLOCKED", summary: "No tasks to report on.", evidence: [] };
    const changedFiles = [...new Set(tasks.flatMap((task) => task.result?.filesChanged ?? []))];
    const reviewer = this.policy.getAgent("code-reviewer");
    const reviewRun = await this.runtime.run({
      agent: reviewer,
      task: {
        id: `${workflow.id}-review`,
        title: `Review integration: ${truncate(workflow.request, 80)}`,
        description:
          "Review the actual changed files and diff for correctness, security risks and architectural problems. " +
          `Changed files: ${changedFiles.join(", ") || "none"}.`,
        acceptanceCriteria: [
          "Changed files were inspected",
          "Findings include file, severity and actionable fix",
          "Review is clearly labelled AI-REVIEW and never counted as a test",
        ],
        files: changedFiles,
        attempt: 1,
      },
      expectedOutput: "review",
      skills: this.selectedSkills(reviewer, `code review ${changedFiles.join(" ")} ${workflow.request}`),
      ...(this.context ? { context: this.context } : {}),
      ...(this.#providerOverride ? { provider: this.#providerOverride } : {}),
    });
    const reviewEvidence: TestEvidence = {
      label: "AI-REVIEW",
      status: reviewRun.status === "COMPLETED" ? "INCONCLUSIVE" : "NOT_TESTED",
      check: "code-review",
      evidence: reviewRun.summary.slice(0, 2000),
      date: nowIso(),
    };
    tasks = await this.taskStore.forWorkflow(workflow.id);
    for (const task of tasks) {
      if (!task.result) continue;
      await this.taskStore.appendResultEvidence(task.id, [reviewEvidence]);
      if (reviewRun.status === "COMPLETED") {
        const verdict = reviewRun.reviewStatus;
        await this.taskStore.setReviewStatus(
          task.id,
          verdict === "reviewed" ? "reviewed" : verdict === "changes_requested" ? "changes_requested" : "pending",
          `AI review: ${reviewRun.reviewStatus}`,
        );
        if (verdict === "changes_requested" && task.status === "TESTING") {
          await this.taskStore.transition(task.id, "FAILED", "code-reviewer", "Code review requested changes", {
            failureReason: reviewRun.summary,
          });
        }
      }
    }

    const testEvidence = tasks.flatMap((task) => task.result?.evidence ?? []).filter((item) => item.label === "AUTO");
    const qaReport = [
      `# QA Report: ${workflow.id}`,
      "",
      `- Request: ${workflow.request}`,
      `- Generated: ${nowIso()}`,
      `- Evidence type: AUTO only. AI review is not a test.`,
      "",
      "## Executed checks",
      "",
      ...(testEvidence.length > 0 ? testEvidence.map((item) => `- ${evidenceLine(item)}`) : ["- NOT TESTED: no automated evidence recorded."]),
      "",
      "## Task verification",
      "",
      ...tasks.map((task) => `- [${task.status}] ${task.title} — ${task.result?.summary ?? "no result"}`),
      "",
      "## Findings",
      "",
      ...(tasks.filter((task) => task.status === "FAILED").map((task) => `- FAIL: ${task.title} — ${task.failureReason ?? "failed quality gate"}`)),
      ...(tasks.some((task) => task.status === "FAILED") ? [] : ["- No failed task recorded at report time."]),
      "",
      "A passing unit suite does not prove the whole application works; engine and device checks remain the Director's responsibility.",
      "",
    ].join("\n");
    const qaPath = await this.reportStore.saveMarkdown(`${workflow.id}-qa`, qaReport);
    const reviewPath = await this.reportStore.saveMarkdown(
      `${workflow.id}-review`,
      [
        `# Code Review (AI-REVIEW): ${workflow.id}`,
        "",
        `- Request: ${workflow.request}`,
        `- Review status: ${reviewRun.status}`,
        `- Changed files: ${changedFiles.join(", ") || "none"}`,
        "",
        "## Findings",
        "",
        reviewRun.summary,
        "",
        "AI review is an opinion. It never counts as a test.",
        "",
      ].join("\n"),
    );

    const gateResults: string[] = [];
    for (const task of await this.taskStore.forWorkflow(workflow.id)) {
      if (task.status !== "TESTING") continue;
      const verdict = evaluateTaskQuality(task);
      if (verdict.ok) {
        await this.taskStore.transition(task.id, "COMPLETED", "quality-gate", "Quality gate passed");
        gateResults.push(`COMPLETED: ${task.title}`);
      } else {
        await this.taskStore.transition(task.id, "FAILED", "quality-gate", verdict.reasons.join("; "), {
          failureReason: verdict.reasons.join("; "),
        });
        gateResults.push(`FAILED: ${task.title} — ${verdict.reasons.join("; ")}`);
      }
    }
    const updated = await this.taskStore.forWorkflow(workflow.id);
    const completed = updated.filter((task) => task.status === "COMPLETED").length;
    const failed = updated.filter((task) => task.status === "FAILED").length;
    return {
      status: "PASSED",
      summary: `Report produced: ${completed} completed, ${failed} failed. Review: ${reviewRun.reviewStatus} (${reviewRun.status}).`,
      evidence: [
        `QA report: ${toPosixRelative(this.root, qaPath)}`,
        `Review report: ${toPosixRelative(this.root, reviewPath)}`,
        `AI review: ${reviewRun.summary.slice(0, 500)}`,
        ...gateResults,
      ],
      agentId: "code-reviewer",
    };
  }

  async #stageFix(workflow: WorkflowRun): Promise<StageOutcome> {
    if (this.config.security.maxFixCycles <= 0) {
      return {
        status: "PASSED",
        summary: "Fix stage disabled by configuration (security.maxFixCycles = 0).",
        evidence: ["No retry was attempted; failed tasks remain visible."],
        agentId: "project-manager",
      };
    }
    const failed = (await this.taskStore.forWorkflow(workflow.id)).filter((task) => task.status === "FAILED");
    if (failed.length === 0) {
      return { status: "PASSED", summary: "No failed tasks required a fix.", evidence: [] };
    }
    const evidence: string[] = [];
    for (const task of failed) {
      if (task.attempts >= task.maxAttempts) {
        evidence.push(`No retry budget left for ${task.title} (${task.attempts}/${task.maxAttempts}).`);
        continue;
      }
      try {
        const retried = await this.taskStore.resetForRetry(task.id, "project-manager", "Retry after failure");
        const instructions = [
          `Fix attempt ${retried.attempts + 1}.`,
          `Previous failure: ${task.failureReason ?? "unknown"}.`,
          ...(task.result?.evidence ?? []).filter((item) => item.status === "FAIL").map((item) => `Failed check: ${item.check} — ${item.evidence}`),
          "Keep the same files and scope. Do not weaken tests or security.",
        ].join("\n");
        const updated = await this.#runTask(workflow, retried, instructions);
        evidence.push(`${task.title}: fix result ${updated.status}`);
      } catch (error) {
        evidence.push(`${task.title}: fix could not start — ${errorMessage(error)}`);
      }
    }
    const updated = await this.taskStore.forWorkflow(workflow.id);
    const fixed = updated.filter((task) => task.status === "REVIEW").length;
    return {
      status: "PASSED",
      summary: `Fix stage executed: ${fixed} task(s) back in review; ${updated.filter((task) => task.status === "FAILED").length} still failed.`,
      evidence,
      agentId: "project-manager",
    };
  }

  async #stageRetest(workflow: WorkflowRun): Promise<StageOutcome> {
    const checks = await this.#automatedChecks();
    await this.#applyEvidenceToTasks(workflow.id, checks.evidence);
    for (const task of await this.taskStore.forWorkflow(workflow.id)) {
      if (task.status === "REVIEW") {
        await this.taskStore.transition(task.id, "TESTING", "qa-engineer", "Retest started");
        await this.taskStore.appendResultEvidence(task.id, checks.evidence);
      } else if (task.status === "TESTING") {
        await this.taskStore.appendResultEvidence(task.id, checks.evidence);
      }
    }
    const gates: string[] = [];
    for (const task of await this.taskStore.forWorkflow(workflow.id)) {
      if (task.status !== "TESTING") continue;
      const verdict = evaluateTaskQuality(task);
      if (verdict.ok) {
        await this.taskStore.transition(task.id, "COMPLETED", "quality-gate", "Retest passed");
        gates.push(`COMPLETED: ${task.title}`);
      } else {
        await this.taskStore.transition(task.id, "FAILED", "quality-gate", verdict.reasons.join("; "), {
          failureReason: verdict.reasons.join("; "),
        });
        gates.push(`FAILED: ${task.title} — ${verdict.reasons.join("; ")}`);
      }
    }
    const updated = await this.taskStore.forWorkflow(workflow.id);
    return {
      status: "PASSED",
      summary: `Retest executed; regression suite rerun. ${updated.filter((task) => task.status === "COMPLETED").length} completed, ${updated.filter((task) => task.status === "FAILED").length} failed.`,
      evidence: [...checks.evidence.map(evidenceLine), ...gates],
      agentId: "qa-engineer",
    };
  }

  async #stageApproval(workflow: WorkflowRun): Promise<StageOutcome> {
    let approval: ApprovalRequest;
    if (workflow.approvalId) {
      approval = await this.approvals.get(workflow.approvalId);
    } else {
      const tasks = await this.taskStore.forWorkflow(workflow.id);
      const completed = tasks.filter((task) => task.status === "COMPLETED").length;
      approval = await this.approvals.request({
        action: "workflow.complete",
        description: `Approve workflow result: ${truncate(workflow.request, 120)}`,
        requestedBy: "project-manager",
        reason: `${completed}/${tasks.length} task(s) completed. Review the evidence report before approving.`,
        resources: [workflow.id, `${this.config.reportsDir}/`],
        workflowId: workflow.id,
        allowPendingWhenNonInteractive: true,
      });
    }
    const tasks = await this.taskStore.forWorkflow(workflow.id);
    const report = buildWorkflowReport({
      workflow,
      tasks,
      reportId: newId.report(),
      provider: workflow.provider,
      approval: {
        id: approval.id,
        status: approval.status,
        ...(approval.decidedBy ? { decidedBy: approval.decidedBy } : {}),
      },
    });
    const saved = await this.reportStore.save(report);
    const summary = `${report.overallStatus}: ${report.counts.completed}/${report.counts.total} task(s) completed, ${report.counts.failed} failed. Approval ${approval.status}.`;
    await this.#updateWorkflow(workflow.id, (current) => {
      current.approvalId = approval.id;
      current.status = "AWAITING_APPROVAL";
      current.summary = summary;
    });
    return {
      status: "PASSED",
      summary: `Final report generated (${report.overallStatus}); approval request ${approval.status}.`,
      evidence: [
        `Report: ${toPosixRelative(this.root, saved.markdownPath)}`,
        `Approval: ${approval.id} (${approval.status})`,
        summary,
      ],
      agentId: "project-manager",
    };
  }

  /** Build a report without running a workflow (used by CLI status). */
  async buildReport(workflowId: string): Promise<{ report: SystemReport; markdownPath: string }> {
    const workflow = await this.getWorkflow(workflowId);
    const tasks = await this.taskStore.forWorkflow(workflowId);
    const approval = workflow.approvalId ? await this.approvals.get(workflow.approvalId) : undefined;
    const report = buildWorkflowReport({
      workflow,
      tasks,
      reportId: newId.report(),
      provider: workflow.provider,
      ...(approval
        ? {
            approval: {
              id: approval.id,
              status: approval.status,
              ...(approval.decidedBy ? { decidedBy: approval.decidedBy } : {}),
            },
          }
        : {}),
    });
    const saved = await this.reportStore.save(report);
    return { report, markdownPath: saved.markdownPath };
  }
}
