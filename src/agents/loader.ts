import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { AGENT_IDS, isAgentId, isPermission } from "../core/types.ts";
import { GgsError } from "../core/errors.ts";
import { BUILTIN_AGENTS } from "./definitions.ts";
import { TOOL_NAMES } from "./types.ts";
import type { AgentDefinition } from "./types.ts";

const TOOL_NAME_SET = new Set<string>(TOOL_NAMES);

/**
 * Validate a full roster. Rejects duplicates, unknown agents, unknown
 * permissions, unknown tools and dangling handoff targets.
 */
export function validateAgents(agents: readonly AgentDefinition[]): void {
  const seen = new Set<string>();
  for (const agent of agents) {
    if (!isAgentId(agent.id)) {
      throw new GgsError("config.invalid", `Unknown agent id: ${agent.id}`);
    }
    if (seen.has(agent.id)) {
      throw new GgsError("config.invalid", `Duplicate agent id: ${agent.id}`);
    }
    seen.add(agent.id);
    for (const permission of agent.permissions) {
      if (!isPermission(permission)) {
        throw new GgsError("config.invalid", `Agent ${agent.id} has unknown permission: ${String(permission)}`);
      }
    }
    for (const tool of agent.tools) {
      if (!TOOL_NAME_SET.has(tool)) {
        throw new GgsError("config.invalid", `Agent ${agent.id} references unknown tool: ${tool}`);
      }
    }
    for (const target of agent.handoffTo) {
      if (!isAgentId(target)) {
        throw new GgsError("config.invalid", `Agent ${agent.id} hands off to unknown agent: ${target}`);
      }
    }
    if (agent.responsibility.trim().length === 0) {
      throw new GgsError("config.invalid", `Agent ${agent.id} has no responsibility`);
    }
  }
  for (const id of AGENT_IDS) {
    if (!seen.has(id)) {
      throw new GgsError("config.invalid", `Required agent is missing from the roster: ${id}`);
    }
  }
}

/**
 * Load the 11 agents, attaching the Director-authored role card text when it
 * exists. Role cards cannot widen permissions; they are descriptive context.
 */
export async function loadAgents(
  root: string,
): Promise<{ agents: AgentDefinition[]; warnings: string[] }> {
  const warnings: string[] = [];
  const agents: AgentDefinition[] = [];
  for (const base of BUILTIN_AGENTS) {
    const relative = `studio/agents/${base.id}.md`;
    let card: string | undefined;
    try {
      card = await readFile(join(root, relative), "utf8");
    } catch {
      warnings.push(`Role card not found (built-in definition used): ${relative}`);
    }
    agents.push({
      ...base,
      ...(card !== undefined ? { roleCard: card, roleCardPath: relative } : {}),
    });
  }
  validateAgents(agents);
  return { agents, warnings };
}
