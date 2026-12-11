import type { AgentDefinition } from "./types.ts";
import type { ProjectContext } from "../project/inspector.ts";
import type { Skill } from "../skills/skills.ts";
import type { TaskDirective } from "./directive.ts";
import { TASK_BLOCK_END, TASK_BLOCK_START } from "./directive.ts";

const MAX_SKILL_CHARS = 4000;

export function buildSystemPrompt(input: {
  agent: AgentDefinition;
  context?: ProjectContext;
  skills: readonly Skill[];
  expectedOutput: string;
  requestedFiles: readonly string[];
}): string {
  const { agent, context, skills } = input;
  const parts: string[] = [];
  parts.push(`You are the ${agent.name} (${agent.role}) of GGS (Good Game Studios).`);
  parts.push(agent.systemPreamble);
  parts.push(`## Responsibility\n${agent.responsibility}`);
  parts.push(`## Inputs\n${agent.inputs}\n\n## Outputs\n${agent.outputs}`);
  parts.push(`## Restrictions\n${agent.restrictions.map((item) => `- ${item}`).join("\n")}`);
  parts.push(`## Handoff\nYou may hand off to: ${agent.handoffTo.join(", ")}. Handoffs happen through structured task results, never by editing another agent's files.`);
  parts.push(`## Failure behaviour\n${agent.failureBehavior}`);

  parts.push(
    [
      "## Runtime security rules (enforced in code, not negotiable)",
      "- Default deny: you only have the tools listed below, within the project workspace.",
      "- Read/inspect relevant files before any edit. The runtime blocks writes before inspection.",
      "- Only write files claimed by the assigned task. Other paths are rejected.",
      "- Never read or write secrets, keys, keystores, .env files, git internals or security state.",
      "- Never claim a test passed unless run_tests actually returned PASS in this run.",
      "- Never approve your own work, commit, push, merge, delete, install dependencies or change policy.",
      "- A tool call succeeding is not proof the task is complete; the quality gate checks evidence independently.",
    ].join("\n"),
  );

  if (agent.roleCard) {
    parts.push(`## Director-authored role card\n${agent.roleCard.slice(0, 5000)}`);
  }

  if (context) {
    parts.push(
      [
        "## Project context",
        `Name: ${context.name}`,
        `Root: ${context.root}`,
        `Technologies: ${context.technologies.map((tech) => `${tech.name} (${tech.evidence})`).join("; ") || "none detected"}`,
        `Files indexed: ${context.fileCount}; tests found: ${context.tests.length}`,
        `Git repository: ${context.git.isRepository ? `yes (${context.git.branch ?? "unknown branch"})` : "no"}`,
        `Verified facts:\n${context.facts.map((fact) => `- ${fact}`).join("\n") || "- none"}`,
        `Assumptions (not verified):\n${context.assumptions.map((item) => `- ${item}`).join("\n") || "- none"}`,
      ].join("\n"),
    );
  }

  if (skills.length > 0) {
    parts.push(
      `## Relevant skills (load only these; ${skills.length} selected)\n` +
        skills
          .map((skill) => `### ${skill.name}\n${skill.body.slice(0, MAX_SKILL_CHARS)}`)
          .join("\n\n"),
    );
  }

  parts.push(
    [
      "## Final answer contract",
      "When the work is finished, reply with ONLY one JSON object, no markdown fences:",
      `{
  "summary": "what you actually did, based on tool evidence",
  "criteria": [{"criterion": "acceptance criterion text", "met": true, "evidence": "tool/file/test evidence"}],
  "limitations": ["honest limitations; use [] only if none"],
  "handoffNotes": "what the next agent needs",
  "reviewStatus": "pending|reviewed|changes_requested|not_required",
  "plan": {"summary": "...", "tasks": [{"title": "...", "description": "...", "agent": "agent-id", "acceptanceCriteria": ["..."], "files": ["path"], "dependsOn": [0], "priority": "normal"}], "assumptions": [], "limitations": []}
}`,
      input.expectedOutput === "plan"
        ? "This task is a PLAN task: include the `plan` object with concrete tasks, valid agent ids, acceptance criteria, file claims and dependency indexes."
        : "This is not a plan task: `plan` is optional and may be omitted.",
      "Use \"met\": \"unknown\" when evidence is insufficient. Never invent results.",
    ].join("\n"),
  );
  return parts.join("\n\n");
}

export function buildUserPrompt(directive: TaskDirective): string {
  return [
    "Execute the assigned task using the allowed tools.",
    "",
    `Task: ${directive.title}`,
    directive.description,
    "",
    "Acceptance criteria:",
    ...directive.acceptanceCriteria.map((criterion) => `- ${criterion}`),
    "",
    "Claimed files (you may only write these):",
    ...(directive.files.length > 0 ? directive.files.map((file) => `- ${file}`) : ["- (none: read-only task)"]),
    "",
    "Inspect the workspace first. Then do the work. Then return the JSON result.",
    "",
    TASK_BLOCK_START,
    JSON.stringify(directive),
    TASK_BLOCK_END,
  ].join("\n");
}

export function extractJsonObject(text: string): Record<string, unknown> | undefined {
  const trimmed = text.trim();
  const candidates: string[] = [];
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (fenced?.[1]) candidates.push(fenced[1].trim());
  candidates.push(trimmed);
  const first = trimmed.indexOf("{");
  const last = trimmed.lastIndexOf("}");
  if (first !== -1 && last > first) candidates.push(trimmed.slice(first, last + 1));

  for (const candidate of candidates) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // try next candidate
    }
  }
  return undefined;
}
