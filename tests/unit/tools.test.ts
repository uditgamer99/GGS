import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { ToolRegistry } from "../../src/tools/registry.ts";
import { createDefaultTools } from "../../src/tools/index.ts";
import { AuditLog } from "../../src/security/audit.ts";
import { ApprovalManager } from "../../src/security/approvals.ts";
import { PathGuard } from "../../src/security/path-guard.ts";
import { Policy } from "../../src/security/policy.ts";
import { AccessControl } from "../../src/security/access.ts";
import { BUILTIN_AGENTS } from "../../src/agents/definitions.ts";
import { silentLogger } from "../../src/core/logger.ts";
import { testConfig, write, read, fileExists } from "../helpers.ts";
import type { AgentDefinition } from "../../src/agents/types.ts";
import type { Permission } from "../../src/core/types.ts";

async function harness(options: {
  agentPermissions?: Partial<Record<string, Permission[]>>;
  interactive?: boolean;
} = {}) {
  const root = await mkdtemp(join(tmpdir(), "ggs-tools-"));
  const agents: AgentDefinition[] = BUILTIN_AGENTS.map((agent) => ({
    ...agent,
    permissions: options.agentPermissions?.[agent.id] ?? agent.permissions,
  }));
  const policy = new Policy(agents);
  const paths = new PathGuard(root);
  const access = new AccessControl(policy, paths);
  const audit = new AuditLog(join(root, ".ggs/security/audit.jsonl"));
  const approvals = new ApprovalManager(join(root, ".ggs/security/approvals.json"), audit, {
    interactive: options.interactive ?? false,
  });
  const config = testConfig();
  config.commands.test = { all: { argv: ["node", "--test", "tests"], timeoutMs: 30_000 } };
  const tools = new ToolRegistry(
    createDefaultTools(),
    access,
    approvals,
    audit,
    config,
    root,
    silentLogger,
    options.interactive ?? false,
  );
  return { root, tools, audit, approvals, close: () => rm(root, { recursive: true, force: true }) };
}

test("read/write tools are permission checked and report changed files", async () => {
  const env = await harness();
  try {
    await write(env.root, "README.md", "# Project\n");
    const readResult = await env.tools.execute("lead-programmer", "read_file", { path: "README.md" });
    assert.equal(readResult.ok, true);
    assert.match(readResult.output, /# Project/);

    const writeResult = await env.tools.execute("lead-programmer", "write_file", {
      path: "src/feature.ts",
      content: "export const feature = true;\n",
    });
    assert.equal(writeResult.ok, true);
    assert.deepEqual(writeResult.record.changedFiles, ["src/feature.ts"]);
    assert.equal(await read(env.root, "src/feature.ts"), "export const feature = true;\n");
  } finally {
    await env.close();
  }
});

test("agents without write permissions cannot use write tools", async () => {
  const env = await harness();
  try {
    const result = await env.tools.execute("game-designer", "write_file", {
      path: "src/feature.ts",
      content: "nope",
    });
    assert.equal(result.ok, false);
    assert.equal(result.error?.code, "security.tool_denied");
    assert.equal(await fileExists(env.root, "src/feature.ts"), false);
  } finally {
    await env.close();
  }
});

test("protected secrets cannot be read and protected policy files cannot be written", async () => {
  const env = await harness();
  try {
    await write(env.root, ".env", "API_KEY=secret\n");
    const readSecret = await env.tools.execute("lead-programmer", "read_file", { path: ".env" });
    assert.equal(readSecret.ok, false);
    assert.match(readSecret.error?.message ?? "", /Protected resource/);

    const writePolicy = await env.tools.execute("lead-programmer", "write_file", {
      path: "src/security/policy.ts",
      content: "// weakened",
    });
    assert.equal(writePolicy.ok, false);
    assert.match(writePolicy.error?.message ?? "", /Protected resource/);
  } finally {
    await env.close();
  }
});

test("test execution returns real AUTO evidence and exit codes", async () => {
  const env = await harness();
  try {
    await write(
      env.root,
      "tests/smoke.test.mjs",
      'import { test } from "node:test";\nimport assert from "node:assert/strict";\ntest("ok", () => assert.equal(1, 1));\n',
    );
    const result = await env.tools.execute("qa-engineer", "run_tests", { suite: "all" });
    assert.equal(result.ok, true);
    const evidence = result.data?.evidence ?? [];
    assert.ok(evidence.some((item) => item.label === "AUTO" && item.status === "PASS"));
    assert.match(result.output, /test "all": PASS/);

    await write(
      env.root,
      "tests/fail.test.mjs",
      'import { test } from "node:test";\nimport assert from "node:assert/strict";\ntest("bad", () => assert.equal(1, 2));\n',
    );
    const failing = await env.tools.execute("qa-engineer", "run_tests", { suite: "all" });
    assert.ok((failing.data?.evidence ?? []).some((item) => item.status === "FAIL"));
  } finally {
    await env.close();
  }
});

test("unconfigured suites are reported NOT TESTED, never as a pass", async () => {
  const env = await harness();
  try {
    const config = testConfig();
    config.commands.test = {};
    const tools = new ToolRegistry(
      createDefaultTools(),
      // reuse the same objects via a fresh harness is not possible; construct directly
      new AccessControl(new Policy(BUILTIN_AGENTS), new PathGuard(env.root)),
      new ApprovalManager(join(env.root, ".ggs/security/approvals2.json"), new AuditLog(join(env.root, ".ggs/security/audit2.jsonl")), { interactive: false }),
      new AuditLog(join(env.root, ".ggs/security/audit3.jsonl")),
      config,
      env.root,
      silentLogger,
      false,
    );
    const result = await tools.execute("qa-engineer", "run_tests", { suite: "all" });
    assert.equal(result.ok, true);
    assert.match(result.output, /NOT TESTED/);
    assert.ok((result.data?.evidence ?? []).every((item) => item.status === "NOT_TESTED"));
  } finally {
    await env.close();
  }
});

test("deletion is blocked by default and non-interactive approval rejects it safely", async () => {
  const env = await harness({
    agentPermissions: { "lead-programmer": [...BUILTIN_AGENTS.find((agent) => agent.id === "lead-programmer")!.permissions, "fs.delete"] },
  });
  try {
    await write(env.root, "src/temp.ts", "temp\n");
    // Default global ceiling does not include fs.delete; the tool is denied.
    const denied = await env.tools.execute("lead-programmer", "delete_file", {
      path: "src/temp.ts",
      reason: "cleanup",
    });
    assert.equal(denied.ok, false);
    assert.equal(await fileExists(env.root, "src/temp.ts"), true);
  } finally {
    await env.close();
  }
});

test("unknown tools such as an arbitrary shell are impossible", async () => {
  const env = await harness();
  try {
    for (const tool of ["shell", "exec", "bash", "run_command"]) {
      const result = await env.tools.execute("lead-programmer", tool, { command: "rm -rf /" });
      assert.equal(result.ok, false);
      assert.equal(result.error?.code, "security.tool_denied");
    }
  } finally {
    await env.close();
  }
});
