import type { Permission } from "../core/types.ts";
import { SecurityError } from "../core/errors.ts";
import type { AgentDefinition } from "../agents/types.ts";

/**
 * Global capability ceiling. Even if an agent definition lists a permission,
 * it is not granted unless it is inside this set.
 *
 * Deliberately excluded by default:
 * - fs.delete (requires explicit Director-level policy plus approval)
 * - shell.exec (commands only through narrow test/build tools)
 * - git.write (Director approval only)
 * - external.access (no agent reads outside the workspace)
 */
export const DEFAULT_GLOBAL_CEILING: ReadonlySet<Permission> = new Set<Permission>([
  "fs.read",
  "fs.list",
  "fs.search",
  "fs.write",
  "fs.create",
  "git.read",
  "test.run",
  "build.run",
  "analysis.static",
  "asset.inspect",
  "docs.write",
  "task.delegate",
  "model.call",
]);

export class Policy {
  readonly agents: ReadonlyMap<string, AgentDefinition>;
  readonly ceiling: ReadonlySet<Permission>;

  constructor(agents: Iterable<AgentDefinition>, ceiling: ReadonlySet<Permission> = DEFAULT_GLOBAL_CEILING) {
    const map = new Map<string, AgentDefinition>();
    for (const agent of agents) map.set(agent.id, agent);
    this.agents = map;
    this.ceiling = ceiling;
  }

  getAgent(agentId: string): AgentDefinition {
    const agent = this.agents.get(agentId);
    if (!agent) {
      throw new SecurityError("security.permission_denied", `Unknown agent: ${agentId}`, { agentId });
    }
    return agent;
  }

  /** Default-deny: both the global ceiling and the agent allowlist must contain it. */
  can(agentId: string, permission: Permission): boolean {
    const agent = this.agents.get(agentId);
    if (!agent) return false;
    if (!this.ceiling.has(permission)) return false;
    return agent.permissions.includes(permission);
  }

  assert(agentId: string, permission: Permission, resource?: string): void {
    if (!this.can(agentId, permission)) {
      throw new SecurityError(
        "security.permission_denied",
        `Agent ${agentId} is not permitted to "${permission}"${resource ? ` on ${resource}` : ""}`,
        { agentId, permission, resource },
      );
    }
  }

  canUseTool(agentId: string, toolName: string): boolean {
    const agent = this.agents.get(agentId);
    return agent !== undefined && agent.tools.includes(toolName);
  }

  assertTool(agentId: string, toolName: string): void {
    if (!this.canUseTool(agentId, toolName)) {
      throw new SecurityError(
        "security.tool_denied",
        `Agent ${agentId} is not allowed to use tool "${toolName}"`,
        { agentId, toolName },
      );
    }
  }

  canDelegate(agentId: string): boolean {
    return this.can(agentId, "task.delegate");
  }

  assertDelegation(agentId: string): void {
    if (!this.canDelegate(agentId)) {
      throw new SecurityError(
        "security.agent_cannot_delegate",
        `Agent ${agentId} cannot assign or delegate tasks`,
        { agentId },
      );
    }
  }

  effectivePermissions(agentId: string): Permission[] {
    const agent = this.getAgent(agentId);
    return agent.permissions.filter((permission) => this.ceiling.has(permission));
  }
}
