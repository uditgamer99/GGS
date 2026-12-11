import type { Permission } from "../core/types.ts";
import type { Policy } from "./policy.ts";
import type { PathAccess, PathGuard } from "./path-guard.ts";

/**
 * Combines capability checks with path resolution. Every tool goes through this
 * object; there is no alternative filesystem path for agents.
 */
export class AccessControl {
  readonly policy: Policy;
  readonly paths: PathGuard;

  constructor(policy: Policy, paths: PathGuard) {
    this.policy = policy;
    this.paths = paths;
  }

  assertPermission(agentId: string, permission: Permission, resource?: string): void {
    this.policy.assert(agentId, permission, resource);
  }

  can(agentId: string, permission: Permission): boolean {
    return this.policy.can(agentId, permission);
  }

  /**
   * Resolve a workspace path under an explicit permission. Read-ish tools pass
   * fs.read/fs.list/fs.search; mutating tools pass fs.write/fs.create/fs.delete.
   */
  path(agentId: string, permission: Permission, input: string, access: PathAccess): string {
    this.policy.assert(agentId, permission, input);
    return this.paths.resolve(input, access);
  }
}
