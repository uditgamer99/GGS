import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { toPosixRelative } from "../core/glob.ts";
import { ValidationError } from "../core/errors.ts";
import { asRecord, requiredString } from "./validation.ts";
import type { ToolDefinition, ToolInput } from "./types.ts";

const MAX_REPORT_BYTES = 512_000;

function isAllowedReportPath(relative: string): boolean {
  return (
    /^reports\/[^\0]+\.md$/.test(relative) ||
    /^docs\/[^\0]+\.md$/.test(relative) ||
    /^projects\/[^/]+\/docs\/[^\0]+\.md$/.test(relative) ||
    /^projects\/[^/]+\/reports\/[^\0]+\.md$/.test(relative)
  );
}

export const writeReportTool: ToolDefinition = {
  name: "write_report",
  description:
    "Write a Markdown document under reports/ or docs/ (design docs, review notes, QA reports, build reports).",
  permission: "docs.write",
  inputSchema: {
    type: "object",
    properties: {
      path: { type: "string", description: "reports/...md or docs/...md" },
      content: { type: "string" },
    },
    required: ["path", "content"],
    additionalProperties: false,
  },
  validate(raw: unknown): ToolInput {
    const input = asRecord(raw);
    const path = requiredString(input, "path", 1024);
    if (!path.endsWith(".md")) throw new ValidationError("Report path must end in .md");
    return {
      path,
      content: requiredString(input, "content", MAX_REPORT_BYTES),
    };
  },
  summarize(input) {
    return `write_report ${String(input.path)} (${String(input.content).length} chars)`;
  },
  async execute(ctx, input) {
    const relativeInput = String(input.path).replaceAll("\\", "/").replace(/^\.\//, "");
    if (!isAllowedReportPath(relativeInput)) {
      throw new ValidationError(
        "Reports may only be written under reports/, docs/, or projects/<name>/docs|reports/",
      );
    }
    const absolute = ctx.access.path(ctx.agent.id, "docs.write", relativeInput, "write");
    const content = String(input.content);
    if (Buffer.byteLength(content, "utf8") > MAX_REPORT_BYTES) {
      throw new ValidationError("Report exceeds the 512KB limit");
    }
    await mkdir(dirname(absolute), { recursive: true });
    await writeFile(absolute, content.endsWith("\n") ? content : `${content}\n`, "utf8");
    const relative = toPosixRelative(ctx.root, absolute);
    return {
      output: `Wrote report ${relative} (${Buffer.byteLength(content, "utf8")} bytes).`,
      data: { changedFiles: [relative], path: relative },
    };
  },
};
