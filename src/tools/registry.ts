import type { Permission, ToolExecutionRecord } from "../core/types.ts";
import { GgsError, SecurityError, errorMessage } from "../core/errors.ts";
import type { AuditLog } from "../security/audit.ts";
import type { ApprovalManager } from "../security/approvals.ts";
import type { AccessControl } from "../security/access.ts";
import type { GgsConfig } from "../config.ts";
import type { Logger } from "../core/logger.ts";
import type { ToolContext, ToolDefinition, ToolExecutionResult } from "./types.ts";
import { toPosixRelative } from "../core/glob.ts";

export type ModelToolSpec = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
};

function errorCode(error: unknown): string {
  return error instanceof GgsError ? error.code : "tool.error";
}

export class ToolRegistry {
  readonly #tools = new Map<string, ToolDefinition>();
  readonly access: AccessControl;
  readonly approvals: ApprovalManager;
  readonly audit: AuditLog;
  readonly config: GgsConfig;
  readonly root: string;
  readonly logger: Logger;
  readonly interactive: boolean;

  constructor(
    tools: readonly ToolDefinition[],
    access: AccessControl,
    approvals: ApprovalManager,
    audit: AuditLog,
    config: GgsConfig,
    root: string,
    logger: Logger,
    interactive: boolean,
  ) {
    this.access = access;
    this.approvals = approvals;
    this.audit = audit;
    this.config = config;
    this.root = root;
    this.logger = logger;
    this.interactive = interactive;
    for (const tool of tools) {
      if (this.#tools.has(tool.name)) throw new Error(`Duplicate tool: ${tool.name}`);
      this.#tools.set(tool.name, tool);
    }
  }

  list(): ToolDefinition[] {
    return [...this.#tools.values()];
  }

  specsFor(agentId: string): ModelToolSpec[] {
    const agent = this.access.policy.getAgent(agentId);
    return agent.tools
      .map((name) => this.#tools.get(name))
      .filter((tool): tool is ToolDefinition => tool !== undefined)
      .map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema,
      }));
  }

  async execute(agentId: string, toolName: string, rawInput: unknown): Promise<ToolExecutionResult> {
    const started = Date.now();
    const record = (ok: boolean, output: string, data?: ToolExecutionResult["data"]): ToolExecutionRecord => ({
      tool: toolName,
      ok,
      inputSummary: this.summary(toolName, rawInput),
      outputSummary: output.slice(0, 500),
      changedFiles: data?.changedFiles ?? [],
      evidence: data?.evidence ?? [],
      durationMs: Date.now() - started,
    });

    try {
      const agent = this.access.policy.getAgent(agentId);
      const tool = this.#tools.get(toolName);
      if (!tool) throw new SecurityError("security.tool_denied", `Unknown tool: ${toolName}`, { toolName });
      this.access.policy.assertTool(agentId, toolName);
      this.access.assertPermission(agentId, tool.permission, toolName);
      const input = tool.validate(rawInput);
      const context: ToolContext = {
        agent,
        access: this.access,
        approvals: this.approvals,
        audit: this.audit,
        config: this.config,
        root: this.root,
        interactive: this.interactive,
        logger: this.logger,
      };
      const result = await tool.execute(context, input);
      const changedFiles = (result.data?.changedFiles ?? []).map((file) =>
        toPosixRelative(this.root, file),
      );
      const data = result.data ? { ...result.data, changedFiles } : undefined;
      if (changedFiles.length > 0) {
        await this.audit.record("tool.write", `agent:${agentId}`, toolName, "allowed", {
          resource: changedFiles.join(", "),
        });
      }
      return {
        tool: toolName,
        ok: true,
        output: result.output,
        ...(data ? { data } : {}),
        durationMs: Date.now() - started,
        record: record(true, result.output, data),
      };
    } catch (error) {
      const message = errorMessage(error);
      await this.audit.record("tool.denied", `agent:${agentId}`, toolName, "denied", {
        resource: this.summary(toolName, rawInput),
        detail: message,
      }).catch(() => undefined);
      this.logger.warn(`Tool denied or failed: ${toolName}`, { agentId, code: errorCode(error), message });
      return {
        tool: toolName,
        ok: false,
        output: `ERROR (${errorCode(error)}): ${message}`,
        error: { code: errorCode(error), message },
        durationMs: Date.now() - started,
        record: record(false, message),
      };
    }
  }

  private summary(toolName: string, rawInput: unknown): string {
    try {
      const tool = this.#tools.get(toolName);
      if (!tool) return toolName;
      return tool.summarize(tool.validate(rawInput)).slice(0, 300);
    } catch {
      return `${toolName}(invalid input)`;
    }
  }
}
