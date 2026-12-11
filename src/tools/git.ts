import { runCommand } from "./command.ts";
import { asRecord, optionalBoolean, optionalString } from "./validation.ts";
import type { ToolDefinition, ToolInput } from "./types.ts";

export const gitStatusTool: ToolDefinition = {
  name: "git_status",
  description: "Inspect git status (read-only). Never commits, checks out or pushes.",
  permission: "git.read",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  validate(raw: unknown): ToolInput {
    asRecord(raw);
    return {};
  },
  summarize() {
    return "git_status";
  },
  async execute(ctx) {
    ctx.access.assertPermission(ctx.agent.id, "git.read");
    const result = await runCommand(
      { argv: ["git", "status", "--porcelain=v1", "--branch"], timeoutMs: 15_000 },
      ctx.root,
      15_000,
    );
    if (result.code !== 0) {
      return {
        output: `Not a usable git repository (git exit ${result.code}). ${result.stderr.trim()}`,
        data: { gitRepo: false, exitCode: result.code },
      };
    }
    return {
      output: result.stdout.trim() || "(clean working tree)",
      data: { gitRepo: true, exitCode: 0 },
    };
  },
};

export const gitDiffTool: ToolDefinition = {
  name: "git_diff",
  description: "Inspect the current git diff (read-only), optionally for one file or staged changes.",
  permission: "git.read",
  inputSchema: {
    type: "object",
    properties: {
      path: { type: "string" },
      staged: { type: "boolean" },
    },
    additionalProperties: false,
  },
  validate(raw: unknown): ToolInput {
    const input = asRecord(raw);
    return {
      ...(optionalString(input, "path", 1024) !== undefined ? { path: optionalString(input, "path", 1024) } : {}),
      ...(optionalBoolean(input, "staged") !== undefined ? { staged: optionalBoolean(input, "staged") } : {}),
    };
  },
  summarize(input) {
    return `git_diff${input.path ? ` ${String(input.path)}` : ""}`;
  },
  async execute(ctx, input) {
    ctx.access.assertPermission(ctx.agent.id, "git.read");
    const argv = ["git", "diff", "--no-color"];
    if (input.staged === true) argv.push("--staged");
    if (input.path !== undefined) {
      const absolute = ctx.access.path(ctx.agent.id, "git.read", String(input.path), "read");
      const relative = absolute.slice(ctx.root.length).replace(/^[/\\]/, "");
      argv.push("--", relative);
    }
    const result = await runCommand({ argv, timeoutMs: 20_000 }, ctx.root, 20_000);
    if (result.code !== 0) {
      return {
        output: `Diff unavailable (git exit ${result.code}). ${result.stderr.trim()}`,
        data: { gitRepo: false, exitCode: result.code },
      };
    }
    const output = result.stdout.trim();
    return {
      output: output.length > 0 ? output.slice(0, 60_000) : "(no unstaged changes)",
      data: { gitRepo: true, exitCode: 0, changed: output.length > 0 },
    };
  },
};
