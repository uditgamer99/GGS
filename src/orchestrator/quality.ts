import type { Task, QualityVerdict } from "./types.ts";
import { latestEvidence } from "../core/evidence.ts";

const CODE_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".py",
  ".gd",
  ".cs",
  ".c",
  ".h",
  ".cpp",
  ".hpp",
  ".rs",
  ".go",
  ".java",
  ".kt",
  ".swift",
  ".lua",
  ".sh",
]);

function extension(path: string): string {
  const index = path.lastIndexOf(".");
  return index === -1 ? "" : path.slice(index).toLowerCase();
}

function normalize(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim();
}

function criterionCovered(criterion: string, task: Task): boolean {
  if (!task.result) return false;
  const target = normalize(criterion);
  return task.result.criteria.some((entry) => {
    const candidate = normalize(entry.criterion);
    if (candidate === target || candidate.includes(target) || target.includes(candidate)) return true;
    const targetWords = new Set(target.split(" ").filter((word) => word.length > 3));
    const candidateWords = new Set(candidate.split(" ").filter((word) => word.length > 3));
    if (targetWords.size === 0) return false;
    let overlap = 0;
    for (const word of targetWords) if (candidateWords.has(word)) overlap += 1;
    return overlap / targetWords.size >= 0.6;
  });
}

/**
 * A tool call succeeding is not task completion. This gate runs before a task
 * may enter COMPLETED and rejects unsupported claims, missing files and
 * untested code.
 */
export function evaluateTaskQuality(task: Task): QualityVerdict {
  const reasons: string[] = [];
  const warnings: string[] = [];
  const result = task.result;
  if (!result) {
    return { ok: false, reasons: ["Task has no result"], warnings };
  }
  if (!task.assignedAgent) reasons.push("Task has no assigned agent");
  if (result.runStatus !== "COMPLETED") reasons.push(`Agent run status is ${result.runStatus}`);
  if (result.summary.trim().length < 10) reasons.push("Implementation summary is missing or too short");
  if (task.acceptanceCriteria.length === 0) reasons.push("Task has no acceptance criteria");
  if (result.criteria.length === 0) reasons.push("Agent reported no acceptance-criteria results");
  for (const criterion of task.acceptanceCriteria) {
    if (!criterionCovered(criterion, task)) reasons.push(`Acceptance criterion not addressed: ${criterion}`);
  }
  for (const criterion of result.criteria) {
    if (criterion.met === false) reasons.push(`Criterion failed: ${criterion.criterion}`);
    if (criterion.met === "unknown" && criterion.evidence.trim().length === 0) {
      reasons.push(`Criterion has unknown status without evidence: ${criterion.criterion}`);
    }
  }
  if (result.reviewStatus === "changes_requested") reasons.push("Code review requested changes");
  if (!Array.isArray(result.limitations)) reasons.push("Known limitations were not reported");

  const claimed = task.files.map((file) => file.replaceAll("\\", "/"));
  for (const file of claimed) {
    if (!result.filesChanged.map((entry) => entry.replaceAll("\\", "/")).includes(file)) {
      reasons.push(`Claimed file was not changed: ${file}`);
    }
  }

  const changedCode = result.filesChanged.filter((file) => CODE_EXTENSIONS.has(extension(file)));
  const currentEvidence = latestEvidence(result.evidence);
  const failedEvidence = currentEvidence.filter((item) => item.status === "FAIL");
  if (failedEvidence.length > 0) {
    reasons.push(`Failed evidence exists: ${failedEvidence.map((item) => item.check).join(", ")}`);
  }
  if (changedCode.length > 0) {
    const passingTests = currentEvidence.filter(
      (item) => item.status === "PASS" && item.label === "AUTO" && /^test/.test(item.check),
    );
    if (passingTests.length === 0) {
      reasons.push("Code changed without any passing automated test evidence");
    }
  } else {
    if (result.evidence.length === 0) reasons.push("No verification evidence recorded");
    if (currentEvidence.every((item) => item.status === "NOT_TESTED")) {
      warnings.push("Documentation-only task: no automated evidence, marked NOT TESTED.");
    }
  }
  if (result.reviewStatus === "pending") warnings.push("Review is still pending");

  return { ok: reasons.length === 0, reasons, warnings };
}
