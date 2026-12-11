import type {
  AgentId,
  AgentRunResult,
  AgentRunStatus,
  CriterionResult,
  TestEvidence,
  ToolExecutionRecord,
} from "../core/types.ts";
import { evidence } from "../core/types.ts";
import { errorMessage } from "../core/errors.ts";
import type { AgentDefinition } from "./types.ts";
import type { ProjectContext } from "../project/inspector.ts";
import type { Skill } from "../skills/skills.ts";
import type { TaskExpectedOutput, TaskDirective } from "./directive.ts";
import { buildSystemPrompt, buildUserPrompt, extractJsonObject } from "./prompt.ts";
import type { ChatMessage } from "../providers/types.ts";
import { ProviderRegistry } from "../providers/registry.ts";
import { isProviderError } from "../providers/errors.ts";
import { ToolRegistry } from "../tools/registry.ts";
import { AuditLog } from "../security/audit.ts";
import type { GgsConfig } from "../config.ts";
import type { Logger } from "../core/logger.ts";
import { toPosixRelative } from "../core/glob.ts";

const WRITE_TOOLS = new Set(["write_file", "create_file", "delete_file", "write_report"]);
const INSPECT_TOOLS = new Set(["read_file", "list_dir", "search_files", "grep"]);

export type AgentRuntimeInput = {
  agent: AgentDefinition;
  task: {
    id: string;
    title: string;
    description: string;
    acceptanceCriteria: string[];
    files: string[];
    attempt: number;
  };
  expectedOutput: TaskExpectedOutput;
  skills: readonly Skill[];
  context?: ProjectContext;
  provider?: string;
  extraInstructions?: string;
};

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === "string");
}

function parseCriteria(value: unknown): CriterionResult[] {
  if (!Array.isArray(value)) return [];
  const output: CriterionResult[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    if (typeof record.criterion !== "string") continue;
    const metRaw = record.met;
    const met = metRaw === true || metRaw === "true" ? true : metRaw === false || metRaw === "false" ? false : "unknown";
    output.push({
      criterion: record.criterion,
      met,
      evidence: typeof record.evidence === "string" ? record.evidence : "",
    });
  }
  return output;
}

function dedupeEvidence(items: TestEvidence[]): TestEvidence[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = `${item.label}|${item.status}|${item.check}|${item.evidence}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function normalizePath(path: string): string {
  return path.replaceAll("\\", "/").replace(/^\.\//, "");
}

/**
 * The agent execution loop: prompt -> model -> permission-checked tools -> model
 * -> structured result. File changes and test evidence are derived from actual
 * tool executions, not from the model's claims.
 */
export class AgentRuntime {
  readonly providers: ProviderRegistry;
  readonly tools: ToolRegistry;
  readonly audit: AuditLog;
  readonly config: GgsConfig;
  readonly root: string;
  readonly logger: Logger;

  constructor(
    providers: ProviderRegistry,
    tools: ToolRegistry,
    audit: AuditLog,
    config: GgsConfig,
    root: string,
    logger: Logger,
  ) {
    this.providers = providers;
    this.tools = tools;
    this.audit = audit;
    this.config = config;
    this.root = root;
    this.logger = logger;
  }

  async run(input: AgentRuntimeInput): Promise<AgentRunResult> {
    const { agent } = input;
    const directive: TaskDirective = {
      taskId: input.task.id,
      agent: agent.id,
      title: input.task.title,
      description: input.task.description + (input.extraInstructions ? `\n\nAdditional runtime instruction:\n${input.extraInstructions}` : ""),
      acceptanceCriteria: input.task.acceptanceCriteria,
      expectedOutput: input.expectedOutput,
      files: input.task.files.map(normalizePath),
      attempt: input.task.attempt,
      ...(input.context ? { projectSummary: `${input.context.name}: ${input.context.technologies.map((tech) => tech.name).join(", ")}` } : {}),
    };

    const system = buildSystemPrompt({
      agent,
      ...(input.context ? { context: input.context } : {}),
      skills: input.skills,
      expectedOutput: input.expectedOutput,
      requestedFiles: directive.files,
    });

    const messages: ChatMessage[] = [
      { role: "system", content: system },
      { role: "user", content: buildUserPrompt(directive) },
    ];

    const toolSpecs = this.tools.specsFor(agent.id);
    const changedFiles = new Set<string>();
    const collectedEvidence: TestEvidence[] = [];
    const executions: ToolExecutionRecord[] = [];
    let inspected = false;
    let finalText = "";
    let provider = "none";
    let model = "none";
    let fallbackChain: string[] | undefined;
    let usage = { inputTokens: 0, outputTokens: 0 };

    for (let iteration = 0; iteration < this.config.security.maxToolIterations; iteration += 1) {
      let response;
      try {
        const result = await this.providers.chat(
          agent.id,
          { messages, ...(toolSpecs.length > 0 ? { tools: toolSpecs } : {}) },
          {
            ...(input.provider ? { provider: input.provider } : {}),
            ...(agent.model?.provider ? { provider: input.provider ?? agent.model.provider } : {}),
            ...(agent.model?.model ? { model: agent.model.model } : {}),
          },
        );
        response = result.response;
        provider = result.provider;
        model = result.response.model;
        if (result.fallbackChain.length > 1) fallbackChain = result.fallbackChain;
        usage = {
          inputTokens: usage.inputTokens + (response.usage?.inputTokens ?? 0),
          outputTokens: usage.outputTokens + (response.usage?.outputTokens ?? 0),
        };
      } catch (error) {
        const message = isProviderError(error) ? error.message : errorMessage(error);
        await this.audit.record("agent.failed", `agent:${agent.id}`, "model.call", "denied", { detail: message });
        return {
          agent: agent.id,
          taskId: input.task.id,
          status: "FAILED",
          summary: `Model provider failed: ${message}`,
          criteria: [],
          filesChanged: [],
          evidence: [evidence("AUTO", "NOT_TESTED", "agent-execution", message)],
          limitations: [message],
          handoffNotes: "Provider unavailable; no work was performed.",
          reviewStatus: "pending",
          toolExecutions: [],
          provider,
          model,
          rawOutput: "",
          error: message,
        };
      }

      if (response.toolCalls.length === 0) {
        finalText = response.content;
        break;
      }

      messages.push({
        role: "assistant",
        content: response.content,
        toolCalls: response.toolCalls.slice(0, 5),
      });

      for (const call of response.toolCalls.slice(0, 5)) {
        const inputPath = typeof call.arguments.path === "string" ? normalizePath(call.arguments.path) : undefined;
        let execution;

        if (WRITE_TOOLS.has(call.name)) {
          const claimed = inputPath === undefined ? true : this.isClaimed(inputPath, input.task.files);
          if (!inspected) {
            execution = this.syntheticDenial(
              call.name,
              "Inspect the relevant files (read_file/list_dir/search_files/grep) before editing.",
            );
            await this.audit.record("tool.denied", `agent:${agent.id}`, call.name, "denied", {
              resource: inputPath,
              detail: "Write attempted before inspection",
            });
          } else if (!claimed) {
            execution = this.syntheticDenial(
              call.name,
              `Path ${inputPath ?? "(missing)"} is not claimed by this task. Allowed: ${input.task.files.join(", ") || "(none)"}`,
            );
            await this.audit.record("tool.denied", `agent:${agent.id}`, call.name, "denied", {
              resource: inputPath,
              detail: "Write outside task file claims",
            });
          } else {
            execution = await this.tools.execute(agent.id, call.name, call.arguments);
          }
        } else {
          execution = await this.tools.execute(agent.id, call.name, call.arguments);
        }

        if (execution.ok && INSPECT_TOOLS.has(call.name)) inspected = true;
        executions.push(execution.record);
        for (const file of execution.record.changedFiles) changedFiles.add(normalizePath(file));
        collectedEvidence.push(...execution.record.evidence);
        messages.push({
          role: "tool",
          name: call.name,
          toolCallId: call.id,
          content: execution.output,
        });
      }
    }

    const finalJson = finalText.trim().length > 0 ? extractJsonObject(finalText) : undefined;
    const summary =
      finalJson && typeof finalJson.summary === "string" && finalJson.summary.trim().length > 0
        ? finalJson.summary.trim()
        : finalText.trim().slice(0, 2000);
    const criteria = parseCriteria(finalJson?.criteria);
    const limitations = asStringArray(finalJson?.limitations);
    const handoffNotes = typeof finalJson?.handoffNotes === "string" ? finalJson.handoffNotes : "";
    const reviewRaw = finalJson?.reviewStatus;
    const reviewStatus =
      reviewRaw === "reviewed" || reviewRaw === "changes_requested" || reviewRaw === "not_required" || reviewRaw === "pending"
        ? reviewRaw
        : input.expectedOutput === "implementation"
          ? "pending"
          : "not_required";

    const evidenceList = dedupeEvidence(collectedEvidence);
    if (evidenceList.length === 0) {
      evidenceList.push(
        evidence("AUTO", "NOT_TESTED", "agent-execution", "No automated check was executed by this agent."),
      );
    }
    if (
      input.expectedOutput !== "plan" &&
      evidenceList.every((item) => item.status !== "PASS") &&
      /test(s|ing)? (passed|pass|succeeded|green)/i.test(`${summary} ${JSON.stringify(finalJson ?? {})}`)
    ) {
      limitations.push("The agent claimed a passing test but no passing run_tests evidence exists; the claim was rejected.");
    }
    if (fallbackChain) limitations.push(`Provider fallback used: ${fallbackChain.join(" -> ")}.`);

    let status: AgentRunStatus = "COMPLETED";
    let error: string | undefined;
    if (finalText.trim().length === 0) {
      status = "INCOMPLETE";
      error = "Agent did not produce a final answer within the tool-iteration limit.";
    } else if (!finalJson) {
      status = "INCOMPLETE";
      error = "Agent final answer was not valid JSON; structured claims were not accepted.";
    } else if (input.expectedOutput === "plan") {
      const plan = finalJson.plan;
      const directTasks = finalJson.tasks;
      const validPlan =
        (plan && typeof plan === "object" && Array.isArray((plan as Record<string, unknown>).tasks)) ||
        Array.isArray(directTasks);
      if (!validPlan) {
        status = "INCOMPLETE";
        error = "Plan task did not return a plan object with tasks.";
      }
    } else if ((input.expectedOutput === "implementation" || input.expectedOutput === "docs") && changedFiles.size === 0) {
      status = "INCOMPLETE";
      error = "Task required file changes but no write tool succeeded.";
    } else if (["qa", "review", "build"].includes(input.expectedOutput) && executions.every((entry) => !entry.ok)) {
      status = "INCOMPLETE";
      error = "Task required tool execution but every tool call failed or none was attempted.";
    }

    const result: AgentRunResult = {
      agent: agent.id,
      taskId: input.task.id,
      status,
      summary: summary.length > 0 ? summary : "(no summary)",
      criteria,
      filesChanged: [...changedFiles].sort(),
      evidence: evidenceList,
      limitations,
      handoffNotes,
      reviewStatus,
      toolExecutions: executions,
      provider,
      model,
      rawOutput: finalText,
      ...(finalJson ? { finalJson } : {}),
      ...(fallbackChain ? { fallbackChain } : {}),
      ...(error ? { error } : {}),
      usage,
    };
    await this.audit.record(
      "agent.completed",
      `agent:${agent.id}`,
      "agent.run",
      status === "COMPLETED" ? "allowed" : "denied",
      {
        resource: input.task.id,
        detail: `${status}: ${summary.slice(0, 300)} | files: ${result.filesChanged.join(", ") || "none"}`,
      },
    );
    this.logger.info("Agent run finished", {
      agent: agent.id,
      taskId: input.task.id,
      status,
      iterations: executions.length,
      changedFiles: result.filesChanged.length,
    });
    return result;
  }

  private isClaimed(path: string, claimed: readonly string[]): boolean {
    const candidate = normalizePath(path);
    return claimed.map(normalizePath).some((claim) => {
      if (claim.endsWith("/")) return candidate.startsWith(claim);
      return candidate === claim || candidate.startsWith(`${claim}/`);
    });
  }

  private syntheticDenial(tool: string, message: string): {
    ok: false;
    output: string;
    error: { code: string; message: string };
    durationMs: number;
    record: ToolExecutionRecord;
  } {
    return {
      ok: false,
      output: `ERROR (security.tool_denied): ${message}`,
      error: { code: "security.tool_denied", message },
      durationMs: 0,
      record: {
        tool,
        ok: false,
        inputSummary: "(blocked before execution)",
        outputSummary: message,
        changedFiles: [],
        evidence: [],
        durationMs: 0,
      },
    };
  }
}
