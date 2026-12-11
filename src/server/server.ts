import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { timingSafeEqual, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { StudioEngine } from "../orchestrator/engine.ts";
import { errorMessage, ValidationError } from "../core/errors.ts";

export type DashboardServerOptions = {
  host?: string;
  port?: number;
  json?: boolean;
  /** Override the auth token (tests only; the CLI never passes this). */
  token?: string;
};

export type DashboardServer = {
  server: Server;
  url: string;
  token: string;
  close: () => Promise<void>;
};

const PUBLIC_DIR = fileURLToPath(new URL("../../public/", import.meta.url));
const MAX_BODY_BYTES = 1_000_000;
const STATIC_FILES: Record<string, string> = {
  "/": "index.html",
  "/index.html": "index.html",
  "/app.js": "app.js",
  "/style.css": "style.css",
};

function contentType(path: string): string {
  switch (extname(path)) {
    case ".html":
      return "text/html; charset=utf-8";
    case ".js":
      return "text/javascript; charset=utf-8";
    case ".css":
      return "text/css; charset=utf-8";
    case ".json":
      return "application/json; charset=utf-8";
    case ".svg":
      return "image/svg+xml";
    default:
      return "text/plain; charset=utf-8";
  }
}

function sendJson(res: ServerResponse, status: number, value: unknown): void {
  const body = JSON.stringify(value, null, 2);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
  });
  res.end(body);
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > MAX_BODY_BYTES) {
      throw new ValidationError("Request body exceeds 1MB");
    }
    chunks.push(buffer);
  }
  if (size === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch {
    throw new ValidationError("Request body must be valid JSON");
  }
}

function equalTokens(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

function bearer(req: IncomingMessage): string | undefined {
  const header = req.headers.authorization;
  if (typeof header !== "string") return undefined;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match?.[1];
}

/**
 * Local-only dashboard/API. Every API request requires a bearer token so the
 * UI never exposes studio state to another local process by accident.
 */
export async function startDashboardServer(
  engine: StudioEngine,
  options: DashboardServerOptions = {},
): Promise<DashboardServer> {
  const host = options.host ?? engine.config.dashboard.host;
  const port = options.port ?? engine.config.dashboard.port;
  const envToken = process.env[engine.config.dashboard.tokenEnv];
  const token = options.token ?? (envToken && envToken.trim().length > 0 ? envToken : randomBytes(32).toString("hex"));
  const running = new Set<string>();

  const handler = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    const path = url.pathname;

    if (req.method === "GET" && STATIC_FILES[path]) {
      try {
        const file = join(PUBLIC_DIR, STATIC_FILES[path]);
        const body = await readFile(file);
        res.writeHead(200, {
          "content-type": contentType(file),
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
          "content-security-policy":
            "default-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; frame-ancestors 'none'",
        });
        res.end(body);
      } catch {
        res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
        res.end("Dashboard asset missing. Run from a complete GGS checkout.");
      }
      return;
    }

    if (!path.startsWith("/api/")) {
      sendJson(res, 404, { error: "not_found" });
      return;
    }

    const provided = bearer(req);
    if (!provided || !equalTokens(provided, token)) {
      sendJson(res, 401, { error: "unauthorized", hint: "Send Authorization: Bearer <GGS_DASHBOARD_TOKEN>" });
      return;
    }

    try {
      if (req.method === "GET" && path === "/api/snapshot") {
        sendJson(res, 200, await engine.snapshot());
        return;
      }
      if (req.method === "GET" && path === "/api/agents") {
        sendJson(res, 200, await engine.snapshot().then((snapshot) => snapshot.agents));
        return;
      }
      if (req.method === "GET" && path === "/api/skills") {
        sendJson(res, 200, {
          skills: engine.skills.map((skill) => ({ id: skill.id, name: skill.name, description: skill.description })),
          issues: engine.skillIssues,
        });
        return;
      }
      if (req.method === "GET" && path === "/api/approvals") {
        sendJson(res, 200, await engine.listApprovals());
        return;
      }
      if (req.method === "GET" && path === "/api/reports") {
        sendJson(res, 200, await engine.reports());
        return;
      }

      const workflowMatch = /^\/api\/workflows\/([A-Za-z0-9_-]+)$/.exec(path);
      if (req.method === "GET" && workflowMatch?.[1]) {
        const id = workflowMatch[1];
        sendJson(res, 200, {
          workflow: await engine.getWorkflow(id),
          tasks: await engine.taskStore.forWorkflow(id),
        });
        return;
      }

      if (req.method === "POST" && path === "/api/workflows") {
        const body = (await readBody(req)) as { request?: unknown };
        if (typeof body.request !== "string" || body.request.trim().length < 3) {
          sendJson(res, 400, { error: "invalid_request", hint: "Body must be { request: string }" });
          return;
        }
        const workflow = await engine.createWorkflow(body.request);
        running.add(workflow.id);
        void engine
          .runWorkflow(workflow.id)
          .catch(() => undefined)
          .finally(() => running.delete(workflow.id));
        sendJson(res, 202, { workflow, running: true });
        return;
      }

      const resumeMatch = /^\/api\/workflows\/([A-Za-z0-9_-]+)\/resume$/.exec(path);
      if (req.method === "POST" && resumeMatch?.[1]) {
        const id = resumeMatch[1];
        if (running.has(id)) {
          sendJson(res, 409, { error: "already_running" });
          return;
        }
        running.add(id);
        void engine
          .runWorkflow(id, { resume: true })
          .catch(() => undefined)
          .finally(() => running.delete(id));
        sendJson(res, 202, { workflowId: id, running: true });
        return;
      }

      const decisionMatch = /^\/api\/approvals\/([A-Za-z0-9_-]+)\/decision$/.exec(path);
      if (req.method === "POST" && decisionMatch?.[1]) {
        const body = (await readBody(req)) as { decision?: unknown; reason?: unknown; decidedBy?: unknown };
        if (body.decision !== "approved" && body.decision !== "rejected") {
          sendJson(res, 400, { error: "invalid_decision", hint: "decision must be approved or rejected" });
          return;
        }
        const decidedBy = typeof body.decidedBy === "string" && body.decidedBy.trim().length > 0 ? body.decidedBy : "director";
        if (/^agent[:/-]/i.test(decidedBy) || /^system$/i.test(decidedBy)) {
          sendJson(res, 403, { error: "self_approval_forbidden", hint: "Only the Studio Director can decide." });
          return;
        }
        const result = await engine.decideApproval(
          decisionMatch[1],
          body.decision,
          decidedBy,
          typeof body.reason === "string" ? body.reason : "",
        );
        sendJson(res, 200, result);
        return;
      }

      sendJson(res, 404, { error: "not_found" });
    } catch (error) {
      const status = error instanceof ValidationError ? 400 : 500;
      sendJson(res, status, { error: errorMessage(error) });
    }
  };

  const server = createServer((req, res) => {
    void handler(req, res).catch((error: unknown) => {
      if (!res.headersSent) sendJson(res, 500, { error: errorMessage(error) });
      else res.end();
    });
  });

  await new Promise<void>((resolvePromise, rejectPromise) => {
    server.once("error", rejectPromise);
    server.listen(port, host, () => {
      server.off("error", rejectPromise);
      resolvePromise();
    });
  });
  const address = server.address();
  const actualPort = typeof address === "object" && address ? address.port : port;
  const url = `http://${host}:${actualPort}/`;

  if (!options.json) {
    process.stderr.write(
      `GGS dashboard: ${url}\n` +
        `Auth token: ${token}\n` +
        `Set ${engine.config.dashboard.tokenEnv} to use a stable token. The token is required for all /api requests.\n`,
    );
  }

  return {
    server,
    url,
    token,
    close: () =>
      new Promise<void>((resolvePromise, rejectPromise) => {
        server.close((error) => (error ? rejectPromise(error) : resolvePromise()));
      }),
  };
}
