import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { makeWorkspace, cleanup } from "../helpers.ts";

const CLI = fileURLToPath(new URL("../../src/cli.ts", import.meta.url));

function cli(root: string, args: string[]): { code: number; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [CLI, ...args, "--root", root], {
    encoding: "utf8",
    timeout: 120_000,
    env: { ...process.env, GGS_DASHBOARD_TOKEN: "" },
  });
  return { code: result.status ?? 1, stdout: result.stdout, stderr: result.stderr };
}

test("CLI init, inspect, agents and skills work on a fresh workspace", async () => {
  const root = await makeWorkspace("ggs-cli-basic");
  try {
    const init = cli(root, ["init"]);
    assert.equal(init.code, 0, init.stderr);
    const inspect = cli(root, ["inspect", "--json"]);
    assert.equal(inspect.code, 0, inspect.stderr);
    const context = JSON.parse(inspect.stdout) as { root: string };
    assert.equal(context.root, root);

    const agents = cli(root, ["agents", "--json"]);
    assert.equal(agents.code, 0, agents.stderr);
    const roster = JSON.parse(agents.stdout) as Array<{ id: string }>;
    assert.equal(roster.length, 11);
    assert.ok(roster.some((agent) => agent.id === "project-manager"));
    assert.ok(roster.some((agent) => agent.id === "qa-engineer"));

    const skills = cli(root, ["skills", "--json"]);
    assert.equal(skills.code, 0, skills.stderr);
    const parsed = JSON.parse(skills.stdout) as { skills: unknown[] };
    assert.ok(Array.isArray(parsed.skills));
  } finally {
    await cleanup(root);
  }
});

test("CLI runs a full workflow, lists approvals and records Director decisions", async () => {
  const root = await makeWorkspace("ggs-cli-run");
  try {
    await mkdir(join(root, "tests"), { recursive: true });
    await writeFile(
      join(root, "package.json"),
      `${JSON.stringify(
        { name: "cli-demo", private: true, type: "module", scripts: { test: "node --test tests" } },
        null,
        2,
      )}\n`,
      "utf8",
    );
    await writeFile(
      join(root, "tests", "smoke.test.mjs"),
      [
        'import { test } from "node:test";',
        'import assert from "node:assert/strict";',
        'test("smoke", () => assert.equal(1, 1));',
        "",
      ].join("\n"),
      "utf8",
    );
    const init = cli(root, ["init"]);
    assert.equal(init.code, 0, init.stderr);

    const run = cli(root, ["run", "Build a small tested feature with a design document.", "--json"]);
    assert.equal(run.code, 0, run.stderr);
    const workflow = JSON.parse(run.stdout) as { id: string; status: string; approvalId?: string };
    assert.equal(workflow.status, "AWAITING_APPROVAL");
    assert.ok(workflow.approvalId);

    const approvals = cli(root, ["approvals", "--json"]);
    assert.equal(approvals.code, 0, approvals.stderr);
    const list = JSON.parse(approvals.stdout) as Array<{ id: string; status: string }>;
    assert.ok(list.some((approval) => approval.id === workflow.approvalId && approval.status === "pending"));

    const approve = cli(root, ["approve", workflow.approvalId!, "--reason", "CLI test approval", "--json"]);
    assert.equal(approve.code, 0, approve.stderr);
    const decision = JSON.parse(approve.stdout) as { approval: { status: string }; workflow: { status: string } };
    assert.equal(decision.approval.status, "approved");
    assert.equal(decision.workflow.status, "APPROVED");

    const status = cli(root, ["status", workflow.id, "--json"]);
    assert.equal(status.code, 0, status.stderr);
    const state = JSON.parse(status.stdout) as { workflow: { status: string }; tasks: Array<{ status: string }> };
    assert.equal(state.workflow.status, "APPROVED");
    assert.ok(state.tasks.some((task) => task.status === "COMPLETED"));

    const report = cli(root, ["report", workflow.id, "--json"]);
    assert.equal(report.code, 0, report.stderr);
    const parsedReport = JSON.parse(report.stdout) as { overallStatus: string; sections: unknown[] };
    assert.ok(parsedReport.sections.length > 0);
  } finally {
    await cleanup(root);
  }
});

test("CLI help exits cleanly and unknown commands fail", async () => {
  const root = await makeWorkspace("ggs-cli-help");
  try {
    const help = cli(root, ["--help"]);
    assert.equal(help.code, 0);
    assert.match(help.stdout, /9-stage workflow/);
    const unknown = cli(root, ["frobnicate"]);
    assert.equal(unknown.code, 2);
  } finally {
    await cleanup(root);
  }
});
