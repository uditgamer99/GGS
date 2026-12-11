import type { EvidenceStatus, TestEvidence } from "../core/types.ts";
import type { Task, WorkflowRun } from "../orchestrator/types.ts";
import { redact } from "../core/redact.ts";
import { latestEvidence } from "../core/evidence.ts";

export type TaskReport = {
  id: string;
  title: string;
  agent?: string;
  status: string;
  filesChanged: string[];
  summary: string;
  acceptance: Array<{ criterion: string; met: boolean | "unknown"; evidence: string }>;
  limitations: string[];
  reviewStatus?: string;
  evidence: TestEvidence[];
};

export type SystemReport = {
  id: string;
  workflowId: string;
  request: string;
  generatedAt: string;
  provider: string;
  overallStatus: EvidenceStatus;
  sections: Array<{ title: string; status: EvidenceStatus; items: string[] }>;
  stages: Array<{ stage: string; status: string; summary: string; evidence: string[] }>;
  tasks: TaskReport[];
  counts: { completed: number; failed: number; blocked: number; total: number };
  approval?: { id: string; status: string; decidedBy?: string };
  limitations: string[];
};

function evidenceLine(item: TestEvidence): string {
  return `[${item.label}] [${item.status}] ${item.check} | ${item.evidence} | ${item.date}`;
}

function overallStatus(tasks: readonly Task[], stages: readonly WorkflowRun["stages"][number][]): EvidenceStatus {
  if (stages.some((stage) => stage.status === "BLOCKED" || stage.status === "FAILED")) return "BLOCKED";
  const currentEvidence = tasks.flatMap((task) => latestEvidence(task.result?.evidence ?? []));
  if (currentEvidence.some((item) => item.status === "FAIL")) return "FAIL";
  if (tasks.some((task) => task.status === "FAILED" || task.status === "BLOCKED")) return "BLOCKED";
  if (tasks.length === 0) return "BLOCKED";
  if (tasks.every((task) => task.status === "COMPLETED")) {
    return currentEvidence.some((item) => item.status === "PASS") ? "PASS" : "INCONCLUSIVE";
  }
  return "INCONCLUSIVE";
}

export function buildWorkflowReport(input: {
  workflow: WorkflowRun;
  tasks: readonly Task[];
  reportId: string;
  provider: string;
  approval?: { id: string; status: string; decidedBy?: string };
  extraLimitations?: string[];
}): SystemReport {
  const { workflow, tasks } = input;
  const taskReports: TaskReport[] = tasks.map((task) => ({
    id: task.id,
    title: task.title,
    ...(task.assignedAgent ? { agent: task.assignedAgent } : {}),
    status: task.status,
    filesChanged: task.result?.filesChanged ?? [],
    summary: task.result?.summary ?? "",
    acceptance: task.result?.criteria ?? task.acceptanceCriteria.map((criterion) => ({ criterion, met: "unknown" as const, evidence: "No result recorded" })),
    limitations: task.result?.limitations ?? [],
    ...(task.result?.reviewStatus ? { reviewStatus: task.result.reviewStatus } : {}),
    evidence: task.result?.evidence ?? [],
  }));

  const allEvidence = tasks.flatMap((task) => task.result?.evidence ?? []);
  const autoEvidence = allEvidence.filter((item) => item.label === "AUTO");
  const testEvidence = autoEvidence.filter((item) => /^test/.test(item.check));
  const currentTestEvidence = latestEvidence(testEvidence);
  const testStatus: EvidenceStatus =
    currentTestEvidence.some((item) => item.status === "FAIL")
      ? "FAIL"
      : currentTestEvidence.some((item) => item.status === "PASS")
        ? "PASS"
        : "NOT_TESTED";
  const reviewEvidence = allEvidence.filter((item) => item.label === "AI-REVIEW");
  const pendingApproval = input.approval?.status === "pending";

  const sections: SystemReport["sections"] = [
    {
      title: "Plan and scope",
      status: workflow.plan ? "PASS" : "BLOCKED",
      items: workflow.plan
        ? [
            workflow.plan.summary,
            ...workflow.plan.tasks.map((task) => `${task.agent}: ${task.title} (${task.acceptanceCriteria.length} criteria)`),
          ]
        : ["No plan was recorded."],
    },
    {
      title: "Automated tests",
      status: testStatus,
      items:
        testEvidence.length > 0
          ? testEvidence.map(evidenceLine)
          : ["NOT TESTED: no automated test evidence was recorded."],
    },
    {
      title: "AI code review",
      status: "INCONCLUSIVE",
      items: [
        ...(reviewEvidence.length > 0 ? reviewEvidence.map(evidenceLine) : ["No AI review evidence recorded."]),
        "AI review is an opinion and never counts as a test.",
      ],
    },
    {
      title: "Human approval",
      status: pendingApproval ? "NOT_TESTED" : input.approval?.status === "approved" ? "PASS" : input.approval ? "BLOCKED" : "NOT_TESTED",
      items: input.approval
        ? [`Approval ${input.approval.id}: ${input.approval.status}${input.approval.decidedBy ? ` by ${input.approval.decidedBy}` : ""}`]
        : ["No approval request recorded."],
    },
  ];

  const counts = {
    completed: tasks.filter((task) => task.status === "COMPLETED").length,
    failed: tasks.filter((task) => task.status === "FAILED").length,
    blocked: tasks.filter((task) => task.status === "BLOCKED").length,
    total: tasks.length,
  };

  const limitations = [
    ...(input.extraLimitations ?? []),
    ...tasks.flatMap((task) => task.result?.limitations ?? []),
    ...(input.provider === "mock"
      ? ["Provider: deterministic mock. Model decisions are simulated; file edits and command results are real."]
      : []),
    ...(testStatus === "NOT_TESTED" ? ["No passing automated test evidence: the result is NOT TESTED."] : []),
  ];

  return {
    id: input.reportId,
    workflowId: workflow.id,
    request: workflow.request,
    generatedAt: new Date().toISOString(),
    provider: input.provider,
    overallStatus: overallStatus(tasks, workflow.stages),
    sections,
    stages: workflow.stages.map((stage) => ({
      stage: stage.stage,
      status: stage.status,
      summary: stage.summary ?? "",
      evidence: stage.evidence,
    })),
    tasks: taskReports,
    counts,
    ...(input.approval ? { approval: input.approval } : {}),
    limitations: [...new Set(limitations)],
  };
}

export function renderWorkflowReport(report: SystemReport): string {
  const lines: string[] = [];
  lines.push(`# GGS Workflow Report: ${report.workflowId}`);
  lines.push("");
  lines.push(`**Overall status:** ${report.overallStatus}`);
  lines.push(`**Request:** ${report.request}`);
  lines.push(`**Provider:** ${report.provider}`);
  lines.push(`**Generated:** ${report.generatedAt}`);
  lines.push("");
  lines.push("## Summary");
  lines.push("");
  lines.push(`- Tasks: ${report.counts.completed} completed, ${report.counts.failed} failed, ${report.counts.blocked} blocked, ${report.counts.total} total`);
  if (report.approval) lines.push(`- Approval: ${report.approval.status} (${report.approval.id})`);
  lines.push("");
  lines.push("## Stages");
  lines.push("");
  lines.push("| Stage | Status | Summary |");
  lines.push("|---|---|---|");
  for (const stage of report.stages) {
    lines.push(`| ${stage.stage} | ${stage.status} | ${stage.summary.replaceAll("|", "\\|").slice(0, 200)} |`);
  }
  lines.push("");
  for (const section of report.sections) {
    lines.push(`## ${section.title} (${section.status})`);
    lines.push("");
    for (const item of section.items) lines.push(`- ${item}`);
    lines.push("");
  }
  lines.push("## Tasks");
  lines.push("");
  for (const task of report.tasks) {
    lines.push(`### ${task.title}`);
    lines.push("");
    lines.push(`- **Status:** ${task.status}`);
    lines.push(`- **Agent:** ${task.agent ?? "unassigned"}`);
    lines.push(`- **Changed files:** ${task.filesChanged.length > 0 ? task.filesChanged.join(", ") : "none"}`);
    if (task.reviewStatus) lines.push(`- **Review:** ${task.reviewStatus}`);
    lines.push(`- **Summary:** ${task.summary || "(none)"}`);
    lines.push("");
    lines.push("**Acceptance criteria**");
    lines.push("");
    for (const criterion of task.acceptance) {
      lines.push(`- [${criterion.met === true ? "x" : criterion.met === false ? " " : "?"}] ${criterion.criterion} — ${criterion.evidence}`);
    }
    lines.push("");
    if (task.evidence.length > 0) {
      lines.push("**Evidence**");
      lines.push("");
      for (const item of task.evidence) lines.push(`- ${evidenceLine(item)}`);
      lines.push("");
    }
    if (task.limitations.length > 0) {
      lines.push("**Known limitations**");
      lines.push("");
      for (const item of task.limitations) lines.push(`- ${item}`);
      lines.push("");
    }
  }
  if (report.limitations.length > 0) {
    lines.push("## Known limitations");
    lines.push("");
    for (const item of report.limitations) lines.push(`- ${item}`);
    lines.push("");
  }
  lines.push("---");
  lines.push("");
  lines.push("This report is generated from recorded tool executions and workflow state. It does not claim anything that was not executed.");
  lines.push("");
  return redact(lines.join("\n"));
}
