import { mkdir, readFile, readdir, stat, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { toPosixRelative } from "../core/glob.ts";
import { SecurityError, ValidationError } from "../core/errors.ts";
import { asRecord, optionalInteger, requiredString } from "./validation.ts";
import type { ToolDefinition, ToolInput } from "./types.ts";

const MAX_READ_CHARS = 80_000;
const MAX_WRITE_BYTES = 2_000_000;

function relative(ctx: { root: string }, absolute: string): string {
  return toPosixRelative(ctx.root, absolute);
}

export const readFileTool: ToolDefinition = {
  name: "read_file",
  description:
    "Read a text file inside the project. Returns line-numbered content. Use before editing.",
  permission: "fs.read",
  inputSchema: {
    type: "object",
    properties: {
      path: { type: "string", description: "Workspace-relative path" },
      startLine: { type: "integer", minimum: 1 },
      endLine: { type: "integer", minimum: 1 },
    },
    required: ["path"],
    additionalProperties: false,
  },
  validate(raw: unknown): ToolInput {
    const input = asRecord(raw);
    return {
      path: requiredString(input, "path", 1024),
      ...(optionalInteger(input, "startLine", 1, 1_000_000) !== undefined
        ? { startLine: optionalInteger(input, "startLine", 1, 1_000_000) }
        : {}),
      ...(optionalInteger(input, "endLine", 1, 1_000_000) !== undefined
        ? { endLine: optionalInteger(input, "endLine", 1, 1_000_000) }
        : {}),
    };
  },
  summarize(input) {
    return `read_file ${String(input.path)}`;
  },
  async execute(ctx, input) {
    const path = ctx.access.path(ctx.agent.id, "fs.read", String(input.path), "read");
    const buffer = await readFile(path);
    const text = buffer.toString("utf8");
    if (text.includes("\0")) {
      throw new ValidationError(`Refusing to read binary file: ${relative(ctx, path)}`);
    }
    const lines = text.split("\n");
    const start = Number(input.startLine ?? 1);
    const end = Number(input.endLine ?? lines.length);
    if (start > lines.length + 1) {
      throw new ValidationError(`startLine ${start} is beyond end of file (${lines.length} lines)`);
    }
    const selected = lines.slice(start - 1, end);
    let numbered = selected
      .map((line, index) => `${String(start + index).padStart(5, " ")}: ${line}`)
      .join("\n");
    if (numbered.length > MAX_READ_CHARS) {
      numbered = `${numbered.slice(0, MAX_READ_CHARS)}\n... [truncated; use startLine/endLine for more]`;
    }
    return {
      output: `${relative(ctx, path)} (${lines.length} lines)\n${numbered}`,
      data: { path: relative(ctx, path), totalLines: lines.length },
    };
  },
};

export const listDirTool: ToolDefinition = {
  name: "list_dir",
  description: "List directory entries. Symlinks are not followed.",
  permission: "fs.list",
  inputSchema: {
    type: "object",
    properties: {
      path: { type: "string", description: "Workspace-relative directory (default .)" },
      depth: { type: "integer", minimum: 1, maximum: 3 },
    },
    additionalProperties: false,
  },
  validate(raw: unknown): ToolInput {
    const input = asRecord(raw);
    return {
      ...(input.path !== undefined ? { path: requiredString(input, "path", 1024) } : {}),
      ...(optionalInteger(input, "depth", 1, 3) !== undefined
        ? { depth: optionalInteger(input, "depth", 1, 3) }
        : {}),
    };
  },
  summarize(input) {
    return `list_dir ${String(input.path ?? ".")}`;
  },
  async execute(ctx, input) {
    const absolute = ctx.access.path(ctx.agent.id, "fs.list", String(input.path ?? "."), "read");
    const depth = Number(input.depth ?? 1);
    const lines: string[] = [];
    let count = 0;

    async function visit(directory: string, currentDepth: number): Promise<void> {
      if (count >= 300) return;
      const entries = await readdir(directory, { withFileTypes: true });
      entries.sort((left, right) => {
        if (left.isDirectory() !== right.isDirectory()) return left.isDirectory() ? -1 : 1;
        return left.name.localeCompare(right.name);
      });
      for (const entry of entries) {
        if (count >= 300) return;
        if (entry.name === "node_modules" || entry.name === ".git" || entry.name === ".ggs") {
          lines.push(`d ${relative(ctx, `${directory}/${entry.name}`).replace(/^\.\//, "")}/ (skipped)`);
          count += 1;
          continue;
        }
        const child = `${directory}/${entry.name}`;
        if (entry.isSymbolicLink()) {
          lines.push(`l ${relative(ctx, child)} (symlink, not followed)`);
          count += 1;
        } else if (entry.isDirectory()) {
          lines.push(`d ${relative(ctx, child)}/`);
          count += 1;
          if (currentDepth < depth) await visit(child, currentDepth + 1);
        } else if (entry.isFile()) {
          let size = 0;
          try {
            size = (await stat(child)).size;
          } catch {
            size = 0;
          }
          lines.push(`f ${relative(ctx, child)} (${size} bytes)`);
          count += 1;
        }
      }
    }

    await visit(absolute, 1);
    return {
      output: lines.length > 0 ? lines.join("\n") : "(empty directory)",
      data: { path: relative(ctx, absolute), entries: count },
    };
  },
};

export const writeFileTool: ToolDefinition = {
  name: "write_file",
  description: "Overwrite or update a text file inside the project with complete content.",
  permission: "fs.write",
  inputSchema: {
    type: "object",
    properties: {
      path: { type: "string" },
      content: { type: "string" },
      reason: { type: "string", description: "Why this change is required" },
    },
    required: ["path", "content"],
    additionalProperties: false,
  },
  validate(raw: unknown): ToolInput {
    const input = asRecord(raw);
    return {
      path: requiredString(input, "path", 1024),
      content: requiredString(input, "content", MAX_WRITE_BYTES),
      ...(typeof input.reason === "string" ? { reason: input.reason } : {}),
    };
  },
  summarize(input) {
    return `write_file ${String(input.path)} (${String(input.content).length} chars)`;
  },
  async execute(ctx, input) {
    const absolute = ctx.access.path(ctx.agent.id, "fs.write", String(input.path), "write");
    const content = String(input.content);
    if (Buffer.byteLength(content, "utf8") > MAX_WRITE_BYTES) {
      throw new ValidationError("Content exceeds the 2MB write limit");
    }
    let existingMode: number | undefined;
    try {
      const info = await stat(absolute);
      if (info.isDirectory()) throw new ValidationError(`Path is a directory: ${relative(ctx, absolute)}`);
      existingMode = info.mode;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    await mkdir(dirname(absolute), { recursive: true });
    await writeFile(absolute, content, existingMode !== undefined ? { mode: existingMode } : undefined);
    const rel = relative(ctx, absolute);
    return {
      output: `Wrote ${rel} (${Buffer.byteLength(content, "utf8")} bytes).`,
      data: { changedFiles: [rel], path: rel },
    };
  },
};

export const createFileTool: ToolDefinition = {
  name: "create_file",
  description: "Create a new text file. Fails if the file already exists.",
  permission: "fs.create",
  inputSchema: {
    type: "object",
    properties: {
      path: { type: "string" },
      content: { type: "string" },
      reason: { type: "string" },
    },
    required: ["path", "content"],
    additionalProperties: false,
  },
  validate(raw: unknown): ToolInput {
    const input = asRecord(raw);
    return {
      path: requiredString(input, "path", 1024),
      content: requiredString(input, "content", MAX_WRITE_BYTES),
      ...(typeof input.reason === "string" ? { reason: input.reason } : {}),
    };
  },
  summarize(input) {
    return `create_file ${String(input.path)}`;
  },
  async execute(ctx, input) {
    const absolute = ctx.access.path(ctx.agent.id, "fs.create", String(input.path), "write");
    const content = String(input.content);
    await mkdir(dirname(absolute), { recursive: true });
    try {
      await writeFile(absolute, content, { flag: "wx", mode: 0o644 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") {
        throw new ValidationError(`File already exists (use write_file): ${relative(ctx, absolute)}`);
      }
      throw error;
    }
    const rel = relative(ctx, absolute);
    return {
      output: `Created ${rel} (${Buffer.byteLength(content, "utf8")} bytes).`,
      data: { changedFiles: [rel], path: rel },
    };
  },
};

export const deleteFileTool: ToolDefinition = {
  name: "delete_file",
  description: "Delete a file. Requires fs.delete permission AND explicit Director approval.",
  permission: "fs.delete",
  inputSchema: {
    type: "object",
    properties: {
      path: { type: "string" },
      reason: { type: "string" },
    },
    required: ["path", "reason"],
    additionalProperties: false,
  },
  validate(raw: unknown): ToolInput {
    const input = asRecord(raw);
    return {
      path: requiredString(input, "path", 1024),
      reason: requiredString(input, "reason", 1024),
    };
  },
  summarize(input) {
    return `delete_file ${String(input.path)}`;
  },
  async execute(ctx, input) {
    const absolute = ctx.access.path(ctx.agent.id, "fs.delete", String(input.path), "write");
    const rel = relative(ctx, absolute);
    const info = await stat(absolute).catch(() => undefined);
    if (!info) throw new ValidationError(`File does not exist: ${rel}`);
    if (!info.isFile()) throw new ValidationError(`Only files may be deleted: ${rel}`);

    const approval = await ctx.approvals.request({
      action: "fs.delete",
      description: `Delete ${rel}`,
      requestedBy: ctx.agent.id,
      reason: String(input.reason),
      resources: [rel],
    });
    if (approval.status !== "approved") {
      throw new SecurityError(
        "security.approval_required",
        `Deletion was not approved (${approval.status}). Nothing was deleted.`,
        { path: rel, approvalId: approval.id },
      );
    }
    await unlink(absolute);
    return {
      output: `Deleted ${rel} (approval ${approval.id}).`,
      data: { changedFiles: [rel], approvalId: approval.id },
    };
  },
};
