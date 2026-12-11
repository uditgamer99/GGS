import { readFile, stat } from "node:fs/promises";
import { matchesGlob, toPosixRelative } from "../core/glob.ts";
import { ValidationError } from "../core/errors.ts";
import { asRecord, optionalBoolean, optionalInteger, optionalString, requiredString } from "./validation.ts";
import { isBinary, walkFiles } from "./walk.ts";
import type { ToolDefinition, ToolInput } from "./types.ts";

export const searchFilesTool: ToolDefinition = {
  name: "search_files",
  description:
    "Find files by glob pattern (for example **/*.ts or src/**/*.ts). Excludes node_modules and .git.",
  permission: "fs.search",
  inputSchema: {
    type: "object",
    properties: {
      pattern: { type: "string", description: "Glob relative to the workspace" },
      maxResults: { type: "integer", minimum: 1, maximum: 500 },
    },
    required: ["pattern"],
    additionalProperties: false,
  },
  validate(raw: unknown): ToolInput {
    const input = asRecord(raw);
    const pattern = requiredString(input, "pattern", 512);
    if (pattern.includes("..") || pattern.startsWith("/")) {
      throw new ValidationError("Glob patterns must be relative and cannot contain '..'");
    }
    return {
      pattern,
      ...(optionalInteger(input, "maxResults", 1, 500) !== undefined
        ? { maxResults: optionalInteger(input, "maxResults", 1, 500) }
        : {}),
    };
  },
  summarize(input) {
    return `search_files ${String(input.pattern)}`;
  },
  async execute(ctx, input) {
    ctx.access.assertPermission(ctx.agent.id, "fs.search");
    const pattern = String(input.pattern);
    const maxResults = Number(input.maxResults ?? 200);
    const files = await walkFiles(ctx.root);
    const matches = files.filter((file) => matchesGlob(file.relative, pattern)).slice(0, maxResults);
    return {
      output:
        matches.length === 0
          ? `No files match ${pattern}`
          : `${matches.length} match(es) for ${pattern}:\n${matches.map((file) => file.relative).join("\n")}`,
      data: { count: matches.length, files: matches.map((file) => file.relative) },
    };
  },
};

export const grepTool: ToolDefinition = {
  name: "grep",
  description: "Search text file contents by literal or regular expression query.",
  permission: "fs.search",
  inputSchema: {
    type: "object",
    properties: {
      query: { type: "string" },
      include: { type: "string", description: "Optional glob filter such as **/*.ts" },
      caseSensitive: { type: "boolean" },
      literal: { type: "boolean" },
      maxResults: { type: "integer", minimum: 1, maximum: 500 },
    },
    required: ["query"],
    additionalProperties: false,
  },
  validate(raw: unknown): ToolInput {
    const input = asRecord(raw);
    return {
      query: requiredString(input, "query", 512),
      ...(input.include !== undefined ? { include: requiredString(input, "include", 512) } : {}),
      ...(optionalBoolean(input, "caseSensitive") !== undefined
        ? { caseSensitive: optionalBoolean(input, "caseSensitive") }
        : {}),
      ...(optionalBoolean(input, "literal") !== undefined ? { literal: optionalBoolean(input, "literal") } : {}),
      ...(optionalInteger(input, "maxResults", 1, 500) !== undefined
        ? { maxResults: optionalInteger(input, "maxResults", 1, 500) }
        : {}),
    };
  },
  summarize(input) {
    return `grep ${String(input.query)}${input.include ? ` in ${String(input.include)}` : ""}`;
  },
  async execute(ctx, input) {
    ctx.access.assertPermission(ctx.agent.id, "fs.search");
    const query = String(input.query);
    const caseSensitive = input.caseSensitive !== false;
    const literal = input.literal === true;
    const include = optionalString(input, "include", 512);
    const maxResults = Number(input.maxResults ?? 100);

    let matcher: RegExp;
    try {
      const source = literal ? query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") : query;
      matcher = new RegExp(source, caseSensitive ? "" : "i");
    } catch (error) {
      throw new ValidationError(`Invalid regular expression: ${(error as Error).message}`);
    }

    const files = await walkFiles(ctx.root, { maxFiles: 3000 });
    const matches: string[] = [];
    for (const file of files) {
      if (matches.length >= maxResults) break;
      if (include && !matchesGlob(file.relative, include)) continue;
      let info;
      try {
        info = await stat(file.absolute);
      } catch {
        continue;
      }
      if (info.size > 1_000_000) continue;
      let buffer: Buffer;
      try {
        buffer = await readFile(file.absolute);
      } catch {
        continue;
      }
      if (isBinary(buffer)) continue;
      const lines = buffer.toString("utf8").split("\n");
      for (let index = 0; index < lines.length && matches.length < maxResults; index += 1) {
        const line = lines[index] ?? "";
        if (matcher.test(line)) {
          matches.push(`${toPosixRelative(ctx.root, file.absolute)}:${index + 1}: ${line.slice(0, 400)}`);
        }
      }
    }
    return {
      output: matches.length === 0 ? `No matches for ${query}` : matches.join("\n"),
      data: { count: matches.length },
    };
  },
};
