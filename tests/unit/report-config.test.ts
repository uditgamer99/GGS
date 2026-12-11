import { test } from "node:test";
import assert from "node:assert/strict";
import { buildWorkflowReport, renderWorkflowReport } from "../../src/reports/report.ts";
import { extractJsonObject } from "../../src/agents/prompt.ts";
import { evidence } from "../../src/core/types.ts";
import type { Task, WorkflowRun } from "../../src/orchestrator/types.ts";

function workflow(overrides: Partial<WorkflowRun> = {}): WorkflowRun {
  return {
    id: "wf_report",
    request: "Build a tested feature",
    status: "AWAITING_APPROVAL",
    currentStage: "APPROVAL",
    stages: [
      { stage: "UNDERSTAND", status: "PASSED", evidence: ["inspected"] },
      { stage: "PLAN", status: "PASSED", evidence: ["planned"] },
      { stage: "BUILD", status: "PASSED", evidence: [] },
      { stage: "INTEGRATE", status: "PASSED", evidence: [] },
      { stage: "TEST", status: "PASSED", evidence: [] },
      { stage: "REPORT", status: "PASSED", evidence: [] },
      { stage: "FIX", status: "PASSED", evidence: [] },
      { stage: "RETEST", status: "PASSED", evidence: [] },
      { stage: "APPROVAL", status: "PASSED", evidence: [] },
    ],
    provider: "mock",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    contextEvidence: [],
    plan: { summary: "A plan", tasks: [], assumptions: [], limitations: [] },
    ...overrides,
  };
}

function task(overrides: Partial<Task> = {}): Task {
  return {
    id: "task_1",
    workflowId: "wf_report",
    title: "Implement feature",
    description: "",
    acceptanceCriteria: ["Tests pass"],
    assignedAgent: "lead-programmer",
    status: "COMPLETED",
    priority: "normal",
    dependsOn: [],
    files: ["src/feature.ts"],
    attempts: 1,
    maxAttempts: 2,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    history: [],
    result: {
      agent: "lead-programmer",
      runStatus: "COMPLETED",
      summary: "Implemented feature.",
      criteria: [{ criterion: "Tests pass", met: true, evidence: "run_tests PASS" }],
      filesChanged: ["src/feature.ts"],
      evidence: [evidence("AUTO", "PASS", "test:all", "node --test exit 0", { command: "node --test", exitCode: 0 })],
      limitations: [],
      handoffNotes: "",
      reviewStatus: "reviewed",
      provider: "mock",
      model: "mock",
      completedAt: new Date().toISOString(),
    },
    ...overrides,
  };
}

test("report marks a fully completed, tested workflow as PASS", () => {
  const report = buildWorkflowReport({
    workflow: workflow(),
    tasks: [task()],
    reportId: "rep_1",
    provider: "mock",
    approval: { id: "apr_1", status: "pending" },
  });
  assert.equal(report.overallStatus, "PASS");
  assert.equal(report.counts.completed, 1);
  assert.ok(report.sections.some((section) => section.title === "Automated tests" && section.status === "PASS"));
  const markdown = renderWorkflowReport(report);
  assert.match(markdown, /\[AUTO\] \[PASS\] test:all/);
  assert.match(markdown, /AI review is an opinion/);
  assert.match(markdown, /does not claim anything that was not executed/);
});

test("report never converts missing tests into a pass", () => {
  const untested = task({
    result: {
      ...task().result!,
      evidence: [evidence("AUTO", "NOT_TESTED", "test:all", "no configured suite")],
    },
  });
  const report = buildWorkflowReport({
    workflow: workflow({ stages: workflow().stages.map((stage) => (stage.stage === "TEST" ? { ...stage, status: "PASSED" } : stage)) }),
    tasks: [untested],
    reportId: "rep_2",
    provider: "mock",
  });
  assert.notEqual(report.overallStatus, "PASS");
  assert.ok(report.sections.some((section) => section.title === "Automated tests" && section.status === "NOT_TESTED"));
  assert.ok(report.limitations.some((limitation) => /not tested/i.test(limitation)));
});

test("failed evidence blocks the report and is visible in markdown", () => {
  const failing = task({
    status: "FAILED",
    result: {
      ...task().result!,
      evidence: [evidence("AUTO", "FAIL", "test:all", "exit 1")],
    },
  });
  const report = buildWorkflowReport({
    workflow: workflow({ status: "FAILED" }),
    tasks: [failing],
    reportId: "rep_3",
    provider: "mock",
  });
  assert.equal(report.overallStatus, "FAIL");
  const markdown = renderWorkflowReport(report);
  assert.match(markdown, /\[AUTO\] \[FAIL\] test:all/);
  assert.match(markdown, /Known limitations/);
});

test("mock provider limitations are always disclosed in reports", () => {
  const report = buildWorkflowReport({
    workflow: workflow(),
    tasks: [task()],
    reportId: "rep_4",
    provider: "mock",
  });
  assert.ok(report.limitations.some((limitation) => /deterministic mock/i.test(limitation)));
});

test("final verdicts use the latest evidence while keeping failures visible", async () => {
  const { evaluateTaskQuality } = await import("../../src/orchestrator/quality.ts");
  const retried = task({
    result: {
      ...task().result!,
      evidence: [
        evidence("AUTO", "FAIL", "test:all", "first run exit 1"),
        evidence("AUTO", "PASS", "test:all", "retest exit 0"),
      ],
    },
  });
  const verdict = evaluateTaskQuality(retried);
  assert.equal(verdict.ok, true);
  const report = buildWorkflowReport({
    workflow: workflow(),
    tasks: [retried],
    reportId: "rep_retry",
    provider: "mock",
  });
  assert.equal(report.overallStatus, "PASS");
  const markdown = renderWorkflowReport(report);
  assert.match(markdown, /\[AUTO\] \[FAIL\] test:all/);
  assert.match(markdown, /\[AUTO\] \[PASS\] test:all/);
});

test("final-answer JSON extraction tolerates fences and surrounding prose", () => {
  assert.deepEqual(extractJsonObject('```json\n{"summary":"ok"}\n```'), { summary: "ok" });
  assert.deepEqual(extractJsonObject('Here is the result:\n{"summary":"ok","criteria":[]}\nThanks'), {
    summary: "ok",
    criteria: [],
  });
  assert.equal(extractJsonObject("no json here"), undefined);
  assert.equal(extractJsonObject("[1,2,3]"), undefined);
});
