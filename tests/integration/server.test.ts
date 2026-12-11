import { test } from "node:test";
import assert from "node:assert/strict";
import { makeWorkspace, cleanup, seedDemoWorkspace, makeEngine } from "../helpers.ts";
import { startDashboardServer } from "../../src/server/server.ts";

async function waitFor<T>(check: () => Promise<T | undefined>, timeoutMs = 60_000): Promise<T> {
  const started = Date.now();
  for (;;) {
    const result = await check();
    if (result !== undefined) return result;
    if (Date.now() - started > timeoutMs) throw new Error("Timed out waiting for server state");
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
}

test("dashboard API requires a token and never exposes state without it", async () => {
  const root = await makeWorkspace("ggs-server-auth");
  try {
    await seedDemoWorkspace(root);
    const engine = await makeEngine(root);
    const server = await startDashboardServer(engine, { host: "127.0.0.1", port: 0, json: true, token: "test-token" });
    try {
      const index = await fetch(server.url);
      assert.equal(index.status, 200);
      assert.match(await index.text(), /GGS Studio/);

      const unauthorized = await fetch(`${server.url}api/snapshot`);
      assert.equal(unauthorized.status, 401);

      const bad = await fetch(`${server.url}api/snapshot`, { headers: { authorization: "Bearer wrong" } });
      assert.equal(bad.status, 401);

      const authorized = await fetch(`${server.url}api/snapshot`, {
        headers: { authorization: "Bearer test-token" },
      });
      assert.equal(authorized.status, 200);
      const snapshot = (await authorized.json()) as { agents: unknown[]; project: { name: string } };
      assert.equal(snapshot.agents.length, 11);
      assert.equal(snapshot.project.name.length > 0, true);
    } finally {
      await server.close();
    }
  } finally {
    await cleanup(root);
  }
});

test("dashboard can start a workflow and the Director can approve it", async () => {
  const root = await makeWorkspace("ggs-server-run");
  try {
    await seedDemoWorkspace(root);
    const engine = await makeEngine(root);
    const server = await startDashboardServer(engine, { host: "127.0.0.1", port: 0, json: true, token: "test-token" });
    const headers = { authorization: "Bearer test-token", "content-type": "application/json" };
    try {
      const started = await fetch(`${server.url}api/workflows`, {
        method: "POST",
        headers,
        body: JSON.stringify({ request: "Build a small tested feature for the dashboard demo." }),
      });
      assert.equal(started.status, 202);
      const payload = (await started.json()) as { workflow: { id: string } };
      const id = payload.workflow.id;

      const finished = await waitFor(async () => {
        const response = await fetch(`${server.url}api/workflows/${id}`, { headers });
        const body = (await response.json()) as { workflow: { status: string; approvalId?: string } };
        return body.workflow.status === "AWAITING_APPROVAL" ? body.workflow : undefined;
      });
      assert.ok(finished.approvalId);

      const forbidden = await fetch(`${server.url}api/approvals/${finished.approvalId}/decision`, {
        method: "POST",
        headers,
        body: JSON.stringify({ decision: "approved", decidedBy: "agent:qa-engineer" }),
      });
      assert.equal(forbidden.status, 403);

      const approved = await fetch(`${server.url}api/approvals/${finished.approvalId}/decision`, {
        method: "POST",
        headers,
        body: JSON.stringify({ decision: "approved", decidedBy: "director", reason: "Reviewed evidence" }),
      });
      assert.equal(approved.status, 200);
      const decision = (await approved.json()) as { approval: { status: string }; workflow?: { status: string } };
      assert.equal(decision.approval.status, "approved");
      assert.equal(decision.workflow?.status, "APPROVED");
    } finally {
      await server.close();
    }
  } finally {
    await cleanup(root);
  }
});

test("dashboard rejects malformed input without crashing", async () => {
  const root = await makeWorkspace("ggs-server-bad");
  try {
    await seedDemoWorkspace(root);
    const engine = await makeEngine(root);
    const server = await startDashboardServer(engine, { host: "127.0.0.1", port: 0, json: true, token: "tok" });
    const headers = { authorization: "Bearer tok", "content-type": "application/json" };
    try {
      const badRequest = await fetch(`${server.url}api/workflows`, {
        method: "POST",
        headers,
        body: JSON.stringify({ request: "" }),
      });
      assert.equal(badRequest.status, 400);
      const badJson = await fetch(`${server.url}api/workflows`, {
        method: "POST",
        headers,
        body: "{not json",
      });
      assert.equal(badJson.status, 400);
      const unknown = await fetch(`${server.url}api/does-not-exist`, { headers });
      assert.equal(unknown.status, 404);
      // server is still alive
      const alive = await fetch(`${server.url}api/snapshot`, { headers });
      assert.equal(alive.status, 200);
    } finally {
      await server.close();
    }
  } finally {
    await cleanup(root);
  }
});
