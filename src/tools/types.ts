import type { Permission, TestEvidence, ToolExecutionRecord } from "../core/types.ts";
import type { AgentDefinition } from "../agents/types.ts";
import type { GgsConfig } from "../config.ts";
import type { AccessControl } from "../security/access.ts";
import type { ApprovalManager } from "../security/approvals.ts";
import type { AuditLog } from "../security/audit.ts";
import type { Logger } from "../core/logger.ts";

export type ToolInput = Record<string, unknown>;

export type ToolResultData = {
  changedFiles?: string[];
  evidence?: TestEvidence[];
  [key: string]: unknown;
};

export type ToolOutput = {
  output: string;
  data?: ToolResultData;
};

export type ToolContext = {
  agent: AgentDefinition;
  access: AccessControl;
  approvals: ApprovalManager;
  audit: AuditLog;
  config: GgsConfig;
  root: string;
  interactive: boolean;
  logger: Logger;
};

export type ToolDefinition = {
  name: string;
  description: string;
  permission: Permission;
  /** JSON Schema shown to the model. */
  inputSchema: Record<string, unknown>;
  validate(raw: unknown): ToolInput;
  summarize(input: ToolInput): string;
  execute(context: ToolContext, input: ToolInput): Promise<ToolOutput>;
};

export type ToolExecutionResult = {
  tool: string;
  ok: boolean;
  output: string;
  data?: ToolResultData;
  error?: { code: string; message: string };
  durationMs: number;
  record: ToolExecutionRecord;
};
