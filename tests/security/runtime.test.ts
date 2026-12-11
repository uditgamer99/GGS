import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { AgentRuntime } from "../../src/agents/runtime.ts";
import { BUILTIN_AGENT_MAP } from "../../src/agents/definitions.ts";
import { ToolRegistry } from "../../src/tools/registry.ts";
import { createDefaultTools } from "../../src/tools/index.ts";
import { AuditLog } from "../../src/security/audit.ts";
import { ApprovalManager } from "../../src/security/approvals.ts";
import { PathGuard } from "../../src/security/path-guard.ts";
import { Policy } from "../../src/security/policy.ts";
import { AccessControl } from "../../src/security/access.ts";
import { silentLogger } from "../../src/core/logger.ts";
import type { ProviderChatResult, ProviderRegistry } from "../../src/providers/registry.ts";
import type { ChatRequest, ChatResponse, ProviderToolCall } from "../../src/providers/types.ts";
import { testConfig, write, fileExists } from "../helpers.ts";

function response(calls: ProviderToolCall[], content = ""): ChatResponse {
  return {
    content,
    toolCalls: calls,
    provider: "test",
    model: "test-model",
    finishReason: calls.length > 0 ? "tool_calls" : "stop",
    usage: { inputTokens: 1, outputTokens: 1 },
  };
}

function call(name: string, args: Record<string, unknown>): ProviderToolCall {
  return { id: `call_${name}_${Math.random().toString(16).slice(2, 8)}`, name, arguments: args };
}

test("runtime blocks writes before inspection and outside claimed files", async () => {
  const root = await mkdtemp(join(tmpdir(), "ggs-runtime-"));
  try {
    await write(root, "README.md", "# Project\n");
    const config = testConfig();
    const policy = new Policy([...BUILTIN_AGENT_MAP.values()]);
    const paths = new PathGuard(root, config.security.protectedRead, config.security.protectedWrite);
    const audit = new AuditLog(join(root, ".ggs/security/audit.jsonl"));
    const approvals = new ApprovalManager(join(root, ".ggs/security/approvals.json"), audit, { interactive: false });
    const tools = new ToolRegistry(
      createDefaultTools(),
      new AccessControl(policy, paths),
      approvals,
      audit,
      config,
      root,
      silentLogger,
      false,
    );

    let step = 0;
    const responses: ChatResponse[] = [
      response([call("write_file", { path: "src/early.ts", content: "early" })]),
      response([call("read_file", { path: "README.md" })]),
      response([call("write_file", { path: "src/outside.ts", content: "outside" })]),
      response([call("write_file", { path: "src/allowed.ts", content: "export const ok = true;\n" })]),
      response([], JSON.stringify({
        summary: "Implemented the allowed file. All tests passed.",
        criteria: [{ criterion: "File exists", met: true, evidence: "write_file" }],
        limitations: [],
        handoffNotes: "",
        reviewStatus: "pending",
      })),
    ];
    const fakeRegistry = {
      async chat(_agentId: string, _request: ChatRequest): Promise<ProviderChatResult> {
        const next = responses[Math.min(step, responses.length - 1)];
        step += 1;
        return { response: next!, provider: "test", fallbackChain: ["test"] };
      },
    } as unknown as ProviderRegistry;

    const runtime = new AgentRuntime(fakeRegistry, tools, audit, config, root, silentLogger);
    const result = await runtime.run({
      agent: BUILTIN_AGENT_MAP.get("lead-programmer")!,
      task: {
        id: "task_runtime",
        title: "Implement allowed file",
        description: "Write the allowed file.",
        acceptanceCriteria: ["File exists"],
        files: ["src/allowed.ts"],
        attempt: 1,
      },
      expectedOutput: "implementation",
      skills: [],
    });

    assert.deepEqual(result.filesChanged, ["src/allowed.ts"]);
    assert.equal(await fileExists(root, "src/early.ts"), false);
    assert.equal(await fileExists(root, "src/outside.ts"), false);
    assert.equal(await fileExists(root, "src/allowed.ts"), true);

    const denied = result.toolExecutions.filter((execution) => !execution.ok);
    assert.equal(denied.length, 2);
    assert.ok(denied.some((execution) => /Inspect the relevant files/.test(execution.outputSummary)));
    assert.ok(denied.some((execution) => /not claimed/.test(execution.outputSummary)));
    assert.ok(result.limitations.some((limitation) => /claimed a passing test/i.test(limitation)));

    const events = await audit.list(100);
    assert.ok(events.filter((event) => event.type === "tool.denied").length >= 2);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("runtime never accepts a final answer that is not structured JSON", async () => {
  const root = await mkdtemp(join(tmpdir(), "ggs-runtime-json-"));
  try {
    await write(root, "README.md", "# Project\n");
    const config = testConfig();
    const policy = new Policy([...BUILTIN_AGENT_MAP.values()]);
    const paths = new PathGuard(root, config.security.protectedRead, config.security.protectedWrite);
    const audit = new AuditLog(join(root, ".ggs/security/audit.jsonl"));
    const approvals = new ApprovalManager(join(root, ".ggs/security/approvals.json"), audit, { interactive: false });
    const tools = new ToolRegistry(
      createDefaultTools(),
      new AccessControl(policy, paths),
      approvals,
      audit,
      config,
      root,
      silentLogger,
      false,
    );
    const fakeRegistry = {
      async chat(): Promise<ProviderChatResult> {
        return {
          response: response([], "I did the work, trust me."),
          provider: "test",
          fallbackChain: ["test"],
        };
      },
    } as unknown as ProviderRegistry;
    const runtime = new AgentRuntime(fakeRegistry, tools, audit, config, root, silentLogger);
    const result = await runtime.run({
      agent: BUILTIN_AGENT_MAP.get("game-designer")!,
      task: {
        id: "task_json",
        title: "Write design",
        description: "Write a design document.",
        acceptanceCriteria: ["Design document exists"],
        files: ["docs/design/a.md"],
        attempt: 1,
      },
      expectedOutput: "docs",
      skills: [],
    });
    assert.equal(result.status, "INCOMPLETE");
    assert.match(result.error ?? "", /not valid JSON/);
    assert.deepEqual(result.filesChanged, []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
