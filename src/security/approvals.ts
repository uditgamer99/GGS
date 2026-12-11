import type { AgentId, ApprovalAction, ApprovalRequest } from "../core/types.ts";
import { newId, nowIso } from "../core/ids.ts";
import { GgsError, NotFoundError, SecurityError } from "../core/errors.ts";
import { JsonStore } from "../storage/store.ts";
import type { AuditLog } from "./audit.ts";

export type ApprovalInput = {
  action: ApprovalAction;
  description: string;
  requestedBy: AgentId | "director" | "system";
  reason: string;
  resources?: string[];
  workflowId?: string;
  /**
   * Review gates (workflow completion) may remain pending in a non-interactive
   * run so the Director can decide later. Sensitive actions (git, delete,
   * config) are always rejected immediately when non-interactive.
   */
  allowPendingWhenNonInteractive?: boolean;
};

export type ApprovalDecision = "approved" | "rejected";

/**
 * Human approval gate. Rules enforced at runtime:
 * - a non-interactive session rejects approval-required actions safely;
 * - an agent can never approve a request (its own or anyone else's);
 * - the requester can never approve their own request;
 * - every request and decision is recorded.
 */
export class ApprovalManager {
  readonly #store: JsonStore<ApprovalRequest[]>;
  readonly #audit: AuditLog;
  readonly interactive: boolean;

  constructor(
    file: string,
    audit: AuditLog,
    options: { interactive?: boolean } = {},
  ) {
    this.#store = new JsonStore<ApprovalRequest[]>(file, () => []);
    this.#audit = audit;
    this.interactive = options.interactive ?? false;
  }

  async request(input: ApprovalInput): Promise<ApprovalRequest> {
    const record: ApprovalRequest = {
      id: newId.approval(),
      action: input.action,
      description: input.description,
      requestedBy: input.requestedBy,
      reason: input.reason,
      resources: [...(input.resources ?? [])],
      status: "pending",
      createdAt: nowIso(),
      ...(input.workflowId !== undefined ? { workflowId: input.workflowId } : {}),
    };

    if (!this.interactive && input.allowPendingWhenNonInteractive !== true) {
      record.status = "rejected";
      record.decidedAt = nowIso();
      record.decidedBy = "system:non-interactive";
      record.decisionReason = "Non-interactive session: approval-required action was rejected safely.";
    }

    await this.#store.update((all) => {
      all.push(record);
    });
    await this.#audit.record(
      "approval.requested",
      `agent:${input.requestedBy}`,
      input.action,
      record.status === "pending" ? "recorded" : "denied",
      {
        resource: (input.resources ?? []).join(", ") || undefined,
        detail: `${input.description} | ${input.reason}`,
      },
    );
    if (record.status === "rejected") {
      await this.#audit.record(
        "approval.auto_rejected",
        record.decidedBy ?? "system",
        input.action,
        "denied",
        { resource: record.id, detail: record.decisionReason },
      );
    }
    return record;
  }

  async decide(
    id: string,
    decision: ApprovalDecision,
    decidedBy: string,
    reason = "",
  ): Promise<ApprovalRequest> {
    const by = decidedBy.trim();
    if (by.length === 0) {
      throw new SecurityError("security.self_approval", "A named human approver is required");
    }
    if (/^agent[:/-]/i.test(by) || /^system$/i.test(by)) {
      throw new SecurityError(
        "security.self_approval",
        "Agents and the runtime cannot approve approval requests; the Studio Director must decide.",
        { decidedBy: by },
      );
    }

    let updated: ApprovalRequest | undefined;
    await this.#store.update((all) => {
      const record = all.find((entry) => entry.id === id);
      if (!record) throw new NotFoundError("Approval", id);
      if (record.status !== "pending") {
        throw new GgsError("validation.invalid_state_transition", `Approval ${id} is already ${record.status}`);
      }
      if (record.requestedBy.toLowerCase() === by.toLowerCase()) {
        throw new SecurityError(
          "security.self_approval",
          "The requester cannot approve their own request.",
          { approvalId: id },
        );
      }
      record.status = decision;
      record.decidedAt = nowIso();
      record.decidedBy = by;
      record.decisionReason = reason;
      updated = record;
    });
    if (!updated) throw new NotFoundError("Approval", id);
    await this.#audit.record(
      "approval.decided",
      by,
      updated.action,
      decision === "approved" ? "allowed" : "denied",
      { resource: id, detail: reason || undefined },
    );
    return updated;
  }

  async list(): Promise<ApprovalRequest[]> {
    return this.#store.read();
  }

  async get(id: string): Promise<ApprovalRequest> {
    const found = (await this.#store.read()).find((entry) => entry.id === id);
    if (!found) throw new NotFoundError("Approval", id);
    return found;
  }
}
