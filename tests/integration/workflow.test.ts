import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import {
  makeWorkspace,
  cleanup,
  seedDemoWorkspace,
  makeEngine,
  MOCK_REQUEST,
  fileExists,
} from "../helpers.ts";

test("mock provider workflow runs all nine stages and produces real evidence", async () => {
  const root = await makeWorkspace("ggs-e2e");
  try {
    await seedDemoWorkspace(root);
    const engine = await makeEngine(root);
    const workflow = await engine.createWorkflow(MOCK_REQUEST);
    const finished = await engine.runWorkflow(workflow.id);

    assert.equal(finished.stages.length, 9);
    // In a non-interactive run the Director approval stays pending.
    assert.equal(finished.status, "AWAITING_APPROVAL");
    for (const stage of finished.stages) {
      assert.equal(stage.status, "PASSED", `stage ${stage.stage}: ${stage.summary}`);
    }
    assert.ok(finished.plan);
    assert.ok(finished.approvalId);

    const tasks = await engine.taskStore.forWorkflow(workflow.id);
    assert.ok(tasks.length >= 2);
    const implementation = tasks.find((task) => task.assignedAgent === "lead-programmer");
    assert.ok(implementation, "expected a lead-programmer task");
    assert.equal(implementation.status, "COMPLETED");
    assert.ok(implementation.result);
    assert.ok(implementation.result.filesChanged.length > 0);
    assert.ok(implementation.result.evidence.some((item) => item.label === "AUTO" && item.status === "PASS"));

    for (const file of implementation.result.filesChanged) {
      assert.ok(await fileExists(root, file), `changed file exists: ${file}`);
    }
    const source = implementation.result.filesChanged.find((file) => file.startsWith("demo/"));
    assert.ok(source);
    const contents = await readFile(join(root, source), "utf8");
    assert.match(contents, /export function/);

    const approvals = await engine.listApprovals();
    const approval = approvals.find((entry) => entry.id === finished.approvalId);
    assert.equal(approval?.status, "pending");
    assert.equal(approval?.action, "workflow.complete");

    const reports = await engine.reports();
    assert.ok(reports.some((entry) => entry.workflowId === workflow.id));

    // The report must record real PASS evidence, not fabricated claims.
    const reportEntry = reports.find((entry) => entry.workflowId === workflow.id);
    assert.ok(reportEntry);
    const markdown = await readFile(join(process.cwd(), reportEntry.markdownPath), "utf8");
    assert.match(markdown, /\[AUTO\] \[PASS\] test:/);
    assert.match(markdown, /AI review is an opinion/);

    // Director approval updates the workflow and writes a new report.
    const decided = await engine.decideApproval(finished.approvalId, "approved", "director", "Looks good");
    assert.equal(decided.approval.status, "approved");
    assert.equal(decided.workflow?.status, "APPROVED");
  } finally {
    await cleanup(root);
  }
});

test("workflow is stable when re-read and cannot double-run concurrently", async () => {
  const root = await makeWorkspace("ggs-e2e-race");
  try {
    await seedDemoWorkspace(root);
    const engine = await makeEngine(root);
    const workflow = await engine.createWorkflow("Build a tiny tested feature.");
    const [first, second] = await Promise.allSettled([
      engine.runWorkflow(workflow.id),
      engine.runWorkflow(workflow.id),
    ]);
    assert.ok(first.status === "fulfilled" || second.status === "fulfilled");
    const failed = [first, second].filter((entry) => entry.status === "rejected");
    assert.ok(failed.length <= 1);
    const state = await engine.getWorkflow(workflow.id);
    assert.equal(state.stages.length, 9);
  } finally {
    await cleanup(root);
  }
});

test("a workspace without configured tests finishes honestly as NOT TESTED", async () => {
  const root = await makeWorkspace("ggs-e2e-notests");
  try {
    // No test command is configured for this workspace.
    const { testConfig } = await import("../helpers.ts");
    const config = testConfig();
    config.commands.test = {};
    const engine = await makeEngine(root, { config });
    const workflow = await engine.createWorkflow("Add a small code feature with tests.");
    const finished = await engine.runWorkflow(workflow.id);
    const tasks = await engine.taskStore.forWorkflow(workflow.id);
    const implementation = tasks.find((task) => task.assignedAgent === "lead-programmer");
    assert.ok(implementation);
    assert.equal(implementation.status, "FAILED");
    const reasons = implementation.failureReason ?? "";
    assert.match(reasons, /test|evidence|completed/i);
    const report = await engine.buildReport(workflow.id);
    assert.ok(report.report.limitations.length > 0);
    assert.equal(finished.status === "AWAITING_APPROVAL" || finished.status === "BLOCKED", true);
  } finally {
    await cleanup(root);
  }
});

test("changed code without passing AUTO evidence is rejected by the quality gate", async () => {
  const { evaluateTaskQuality } = await import("../../src/orchestrator/quality.ts");
  const { evidence } = await import("../../src/core/types.ts");
  const task = {
    id: "t1",
    workflowId: "w1",
    title: "Implement feature",
    description: "",
    acceptanceCriteria: ["Feature exists", "Tests pass"],
    assignedAgent: "lead-programmer" as const,
    status: "TESTING" as const,
    priority: "normal" as const,
    dependsOn: [],
    files: ["src/feature.ts"],
    attempts: 1,
    maxAttempts: 2,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    history: [],
    result: {
      agent: "lead-programmer" as const,
      runStatus: "COMPLETED" as const,
      summary: "Implemented the feature.",
      criteria: [
        { criterion: "Feature exists", met: true, evidence: "write_file" },
        { criterion: "Tests pass", met: true, evidence: "claimed" },
      ],
      filesChanged: ["src/feature.ts"],
      evidence: [evidence("AUTO", "NOT_TESTED", "test:all", "no suite")],
      limitations: [],
      handoffNotes: "",
      reviewStatus: "reviewed" as const,
      provider: "mock",
      model: "mock",
      completedAt: new Date().toISOString(),
    },
  };
  const verdict = evaluateTaskQuality(task);
  assert.equal(verdict.ok, false);
  assert.ok(verdict.reasons.some((reason) => /automated test evidence/.test(reason)));
});

test("workflow state is persisted to disk and survives a new engine instance", async () => {
  const root = await makeWorkspace("ggs-e2e-persist");
  try {
    await seedDemoWorkspace(root);
    const engine = await makeEngine(root);
    const workflow = await engine.createWorkflow("Add a small tested feature.");
    await engine.runWorkflow(workflow.id);
    const reloaded = await makeEngine(root);
    const state = await reloaded.getWorkflow(workflow.id);
    assert.equal(state.request, "Add a small tested feature.");
    assert.ok(state.stages.some((stage) => stage.status === "PASSED"));
    const tasks = await reloaded.taskStore.forWorkflow(workflow.id);
    assert.ok(tasks.length > 0);
    await stat(join(root, ".ggs", "workflows.json"));
  } finally {
    await cleanup(root);
  }
});
