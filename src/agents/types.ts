import type { AgentId, Permission } from "../core/types.ts";

export type AgentModelPreference = {
  provider?: string;
  model?: string;
};

export type AgentDefinition = {
  id: AgentId;
  name: string;
  role: string;
  responsibility: string;
  inputs: string;
  outputs: string;
  permissions: Permission[];
  tools: string[];
  restrictions: string[];
  handoffTo: AgentId[];
  failureBehavior: string;
  reviewRequired: boolean;
  skillHints: string[];
  systemPreamble: string;
  model?: AgentModelPreference;
  /** Optional human-authored role card loaded from studio/agents/. */
  roleCard?: string;
  roleCardPath?: string;
};

export const TOOL_NAMES = [
  "read_file",
  "list_dir",
  "search_files",
  "grep",
  "write_file",
  "create_file",
  "delete_file",
  "git_status",
  "git_diff",
  "run_tests",
  "run_build",
  "static_analysis",
  "inspect_asset",
  "write_report",
] as const;

export type ToolName = (typeof TOOL_NAMES)[number];
