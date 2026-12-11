import { evidence } from "../core/types.ts";
import type { CommandSpec } from "../config.ts";
import { ValidationError } from "../core/errors.ts";
import { asRecord, optionalString } from "./validation.ts";
import { runCommand, tail } from "./command.ts";
import type { ToolDefinition, ToolInput, ToolOutput } from "./types.ts";
import type { ToolContext } from "./types.ts";

async function executeSuite(
  ctx: ToolContext,
  suite: string,
  spec: CommandSpec,
  kind: "test" | "build" | "typecheck",
): Promise<ToolOutput> {
  const result = await runCommand(spec, ctx.root, ctx.config.security.maxCommandTimeoutMs);
  const passed = result.code === 0 && !result.timedOut;
  const command = result.argv.join(" ");
  const detail = [
    `${command} | exit ${result.code}${result.timedOut ? " (TIMED OUT)" : ""} | ${result.durationMs}ms`,
    result.stdout.trim().length > 0 ? `stdout:\n${tail(result.stdout)}` : "",
    result.stderr.trim().length > 0 ? `stderr:\n${tail(result.stderr)}` : "",
  ]
    .filter((part) => part.length > 0)
    .join("\n");
  const item = evidence(
    "AUTO",
    passed ? "PASS" : "FAIL",
    `${kind}:${suite}`,
    detail,
    {
      command,
      ...(result.code !== null ? { exitCode: result.code } : {}),
      durationMs: result.durationMs,
    },
  );
  return {
    output: `${kind} "${suite}": ${item.status}\n${tail(detail, 30)}`,
    data: { evidence: [item], suite, exitCode: result.code, command, passed },
  };
}

export const runTestsTool: ToolDefinition = {
  name: "run_tests",
  description:
    "Run a configured automated test suite (AUTO evidence). Only configured commands can run; arbitrary shell is impossible.",
  permission: "test.run",
  inputSchema: {
    type: "object",
    properties: {
      suite: { type: "string", description: "Configured suite name, e.g. all, unit, integration, e2e" },
    },
    additionalProperties: false,
  },
  validate(raw: unknown): ToolInput {
    const input = asRecord(raw);
    return {
      ...(optionalString(input, "suite", 64) !== undefined ? { suite: optionalString(input, "suite", 64) } : {}),
    };
  },
  summarize(input) {
    return `run_tests ${String(input.suite ?? "all")}`;
  },
  async execute(ctx, input) {
    const suite = String(input.suite ?? "all");
    const configured = ctx.config.commands.test;
    let names: string[];
    if (configured[suite]) names = [suite];
    else if (suite === "all" && Object.keys(configured).length > 0) names = Object.keys(configured);
    else if (configured.all) names = ["all"];
    else {
      return {
        output:
          "NOT TESTED: no test command is configured for this workspace. " +
          "Add a commands.test entry to ggs.config.json (Director-owned).",
        data: {
          evidence: [
            evidence("AUTO", "NOT_TESTED", `test:${suite}`, "No configured test command", {}),
          ],
          configured: false,
        },
      };
    }

    const outputs: string[] = [];
    const allEvidence = [];
    let allPassed = true;
    for (const name of names) {
      const spec = configured[name];
      if (!spec) throw new ValidationError(`Test suite not configured: ${name}`);
      const result = await executeSuite(ctx, name, spec, "test");
      outputs.push(result.output);
      const items = result.data?.evidence ?? [];
      allEvidence.push(...items);
      if (items.some((item) => item.status !== "PASS")) allPassed = false;
    }
    return {
      output: outputs.join("\n\n"),
      data: { evidence: allEvidence, suites: names, passed: allPassed },
    };
  },
};

export const runBuildTool: ToolDefinition = {
  name: "run_build",
  description: "Run the configured build command and return AUTO evidence.",
  permission: "build.run",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  validate(raw: unknown): ToolInput {
    asRecord(raw);
    return {};
  },
  summarize() {
    return "run_build";
  },
  async execute(ctx) {
    const spec = ctx.config.commands.build;
    if (!spec) {
      return {
        output: "NOT TESTED: no build command is configured for this workspace.",
        data: {
          evidence: [evidence("AUTO", "NOT_TESTED", "build", "No configured build command")],
          configured: false,
        },
      };
    }
    return executeSuite(ctx, "build", spec, "build");
  },
};

export const staticAnalysisTool: ToolDefinition = {
  name: "static_analysis",
  description: "Run the configured static type check (AUTO evidence).",
  permission: "analysis.static",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  validate(raw: unknown): ToolInput {
    asRecord(raw);
    return {};
  },
  summarize() {
    return "static_analysis";
  },
  async execute(ctx) {
    const spec = ctx.config.commands.typecheck;
    if (!spec) {
      return {
        output: "NOT TESTED: no typecheck command is configured for this workspace.",
        data: {
          evidence: [
            evidence("AUTO", "NOT_TESTED", "static-analysis", "No configured typecheck command"),
          ],
          configured: false,
        },
      };
    }
    return executeSuite(ctx, "typecheck", spec, "typecheck");
  },
};
