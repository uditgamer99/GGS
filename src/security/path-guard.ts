import { realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, resolve, sep } from "node:path";
import { matchesAnyGlob, toPosixRelative } from "../core/glob.ts";
import { SecurityError } from "../core/errors.ts";

/** These can never be removed by configuration. */
const MANDATORY_READ_PROTECTED = [
  ".env",
  ".env.*",
  "**/.env",
  "**/.env.*",
  "**/*.pem",
  "**/*.key",
  "**/*.p12",
  "**/*.pfx",
  "**/*.keystore",
  "**/*.jks",
  "**/id_rsa*",
  "**/id_ed25519*",
  "**/secrets*",
  "**/credentials*",
  ".git",
  ".git/**",
  "**/.git",
  "**/.git/**",
  ".ggs/**",
  ".ggs/security",
  ".ggs/security/**",
];

const MANDATORY_WRITE_PROTECTED = [
  ...MANDATORY_READ_PROTECTED,
  ".ggs/**",
  "assets/incoming/**",
  "assets/library/**",
  ".opencode/**",
  "router/**",
  "skills/**",
  "studio/rules.md",
  "studio/testing-policy.md",
  "studio/agents/**",
  "src/security/**",
  "src/agents/definitions.ts",
  "config/ggs.config.json",
  "ggs.config.json",
  ".github/workflows/**",
];

export type PathAccess = "read" | "write";

/**
 * Resolves agent-supplied paths and enforces the workspace boundary, symlink
 * escape prevention and protected-resource rules. This is runtime enforcement,
 * not prompt advice.
 */
export class PathGuard {
  readonly root: string;
  readonly realRoot: string;
  readonly protectedRead: string[];
  readonly protectedWrite: string[];

  constructor(root: string, protectedRead: string[] = [], protectedWrite: string[] = []) {
    this.root = resolve(root);
    this.realRoot = realpathSync(this.root);
    this.protectedRead = [...new Set([...MANDATORY_READ_PROTECTED, ...protectedRead])];
    this.protectedWrite = [...new Set([...MANDATORY_WRITE_PROTECTED, ...protectedWrite])];
  }

  resolve(input: string, access: PathAccess = "read"): string {
    if (typeof input !== "string" || input.trim().length === 0) {
      throw new SecurityError("security.outside_project", "A non-empty path is required");
    }
    if (input.includes("\0")) {
      throw new SecurityError("security.outside_project", "NUL bytes are not allowed in paths");
    }
    const target = isAbsolute(input) ? resolve(input) : resolve(this.root, input);
    const relative = toPosixRelative(this.root, target);
    if (relative === ".." || relative.startsWith("../") || isAbsolute(relative)) {
      throw new SecurityError(
        "security.outside_project",
        `Path is outside the project workspace: ${input}`,
        { input },
      );
    }

    const existingAncestor = this.nearestExistingAncestor(target);
    const realAncestor = realpathSync(existingAncestor);
    if (realAncestor !== this.realRoot && !realAncestor.startsWith(this.realRoot + sep)) {
      throw new SecurityError(
        "security.outside_project",
        `Path resolves outside the project through a symlink: ${input}`,
        { input },
      );
    }
    if (relative === "") {
      // The workspace root itself: never writable/deletable as a file.
      return target;
    }

    const patterns = access === "write" ? this.protectedWrite : this.protectedRead;
    if (matchesAnyGlob(relative, patterns)) {
      throw new SecurityError(
        "security.protected_resource",
        `Protected resource cannot be ${access === "write" ? "modified" : "read"}: ${relative}`,
        { path: relative, access },
      );
    }
    return target;
  }

  exists(input: string): boolean {
    try {
      statSync(this.resolve(input, "read"));
      return true;
    } catch {
      return false;
    }
  }

  private nearestExistingAncestor(target: string): string {
    let current = target;
    for (let depth = 0; depth < 64; depth += 1) {
      try {
        statSync(current);
        return current;
      } catch {
        const parent = dirname(current);
        if (parent === current) break;
        current = parent;
      }
    }
    return this.realRoot;
  }
}
