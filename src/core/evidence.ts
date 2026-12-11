import type { TestEvidence } from "./types.ts";

/**
 * Evidence is append-only: retries keep old failures visible for audit. Final
 * verdicts, however, must use the most recent result per check so a fixed
 * failure does not permanently poison the workflow.
 */
export function latestEvidence(items: readonly TestEvidence[]): TestEvidence[] {
  const map = new Map<string, TestEvidence>();
  for (const item of items) map.set(`${item.label}|${item.check}`, item);
  return [...map.values()];
}

export function latestEvidenceFor(
  items: readonly TestEvidence[],
  label: TestEvidence["label"],
  checkPrefix?: string,
): TestEvidence[] {
  return latestEvidence(items).filter(
    (item) => item.label === label && (checkPrefix === undefined || item.check.startsWith(checkPrefix)),
  );
}
