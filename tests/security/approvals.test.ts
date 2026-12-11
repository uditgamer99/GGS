import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { readFile } from "node:fs/promises";
import { ApprovalManager } from "../../src/security/approvals.ts";
import { AuditLog } from "../../src/security/audit.ts";
import { makeWorkspace, cleanup } from "../helpers.ts";
import { redact } from "../../src/core/redact.ts";

test("non-interactive approvals are rejected safely and recorded", async () => {
  const root = await makeWorkspace("ggs-approval");
  try {
    const audit = new AuditLog(join(root, ".ggs/security/audit.jsonl"));
    const approvals = new ApprovalManager(join(root, ".ggs/security/approvals.json"), audit, { interactive: false });
    const request = await approvals.request({
      action: "git.push",
      description: "Push main",
      requestedBy: "build-and-release-engineer",
      reason: "release",
      resources: ["origin/main"],
    });
    assert.equal(request.status, "rejected");
    assert.equal(request.decidedBy, "system:non-interactive");
    const events = await audit.list(20);
    assert.ok(events.some((event) => event.type === "approval.auto_rejected"));
    const persisted = JSON.parse(await readFile(join(root, ".ggs/security/approvals.json"), "utf8"));
    assert.equal(persisted.length, 1);
    assert.equal(persisted[0].status, "rejected");
  } finally {
    await cleanup(root);
  }
});

test("review gates may stay pending for the Director in a non-interactive run", async () => {
  const root = await makeWorkspace("ggs-approval-pending");
  try {
    const audit = new AuditLog(join(root, ".ggs/security/audit.jsonl"));
    const approvals = new ApprovalManager(join(root, ".ggs/security/approvals.json"), audit, { interactive: false });
    const request = await approvals.request({
      action: "workflow.complete",
      description: "Approve result",
      requestedBy: "project-manager",
      reason: "review",
      allowPendingWhenNonInteractive: true,
    });
    assert.equal(request.status, "pending");
  } finally {
    await cleanup(root);
  }
});

test("agents cannot approve and requesters cannot self-approve", async () => {
  const root = await makeWorkspace("ggs-selfapprove");
  try {
    const audit = new AuditLog(join(root, ".ggs/security/audit.jsonl"));
    const approvals = new ApprovalManager(join(root, ".ggs/security/approvals.json"), audit, { interactive: true });
    const request = await approvals.request({
      action: "git.commit",
      description: "Commit",
      requestedBy: "lead-programmer",
      reason: "checkpoint",
    });
    await assert.rejects(approvals.decide(request.id, "approved", "agent:qa-engineer"), /cannot approve|Director/);
    await assert.rejects(approvals.decide(request.id, "approved", "lead-programmer"), /requester cannot approve/);
    await assert.rejects(approvals.decide(request.id, "approved", "system"), /cannot approve/);
    const approved = await approvals.decide(request.id, "approved", "director", "Looks good");
    assert.equal(approved.status, "approved");
    assert.equal(approved.decidedBy, "director");
    await assert.rejects(approvals.decide(request.id, "rejected", "director"), /already approved/);
  } finally {
    await cleanup(root);
  }
});

test("secrets are redacted from logs and audit details", async () => {
  const root = await makeWorkspace("ggs-redact");
  try {
    const audit = new AuditLog(join(root, ".ggs/security/audit.jsonl"));
    await audit.record("test", "agent:qa", "log", "recorded", {
      detail: "token=supersecret123 api_key=abcdefgh Bearer abcdefghijklmnop sk-1234567890abcdef",
    });
    const events = await audit.list(10);
    const serialized = JSON.stringify(events);
    assert.ok(!serialized.includes("supersecret123"));
    assert.ok(!serialized.includes("abcdefghijklmnop"));
    assert.ok(!serialized.includes("sk-1234567890abcdef"));
    assert.match(redact("ghp_abcdefghijklmnop"), /REDACTED/);
    assert.match(redact("password: hunter2"), /REDACTED/);
  } finally {
    await cleanup(root);
  }
});
