#!/usr/bin/env node
import { parseArgs } from "node:util";
import { mkdir, readFile, rm, writeFile, stat } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { StudioEngine } from "./orchestrator/engine.ts";
import { loadConfig, defaultConfig } from "./config.ts";
import type { GgsConfig } from "./config.ts";
import { Logger } from "./core/logger.ts";
import { errorMessage } from "./core/errors.ts";
import { renderWorkflowReport } from "./reports/report.ts";
import type { WorkflowRun } from "./orchestrator/types.ts";
import { startDashboardServer } from "./server/server.ts";

const HELP = `GGS — Good Game Studios multi-agent runtime

Usage: ggs <command> [options]

Commands:
  init                 Create ggs.config.json and runtime directories
  inspect              Inspect the workspace and print project context
  agents               List the 11 specialist agents and their permissions
  skills               List discovered skills and validation issues
  run <request>        Run a full 9-stage workflow for a request
  resume <workflowId>  Resume a blocked or failed workflow
  status [workflowId]  Show studio or workflow status
  tasks [workflowId]   List tasks (optionally for one workflow)
  approvals            List approval requests
  approve <id>         Approve a pending request (Director only)
  reject <id>          Reject a pending request (Director only)
  report <workflowId>  Regenerate and print the evidence report
  serve                Start the local dashboard/API
  demo                 Run a self-contained demo in .ggs/demo-workspace

Options:
  --root <dir>         Workspace root (default: current directory)
  --provider <name>    Provider override (mock, openai, anthropic, google, ollama)
  --interactive        Allow approval-required actions to prompt (CLI runs are non-interactive by default)
  --json               Print machine-readable JSON
  --reason <text>      Decision reason for approve/reject
  --host <host>        Dashboard host (default 127.0.0.1)
  --port <port>        Dashboard port (default 4173)
  --help               Show this help
`;

type Flags = {
  root: string;
  json: boolean;
  provider?: string;
  interactive: boolean;
  reason?: string;
  host?: string;
  port?: number;
};

function parse(argv: string[]): { command?: string; positionals: string[]; flags: Flags } {
  const parsed = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      root: { type: "string" },
      provider: { type: "string" },
      interactive: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      reason: { type: "string" },
      host: { type: "string" },
      port: { type: "string" },
      help: { type: "boolean", default: false },
      version: { type: "boolean", default: false },
    },
  });
  const positionals = [...parsed.positionals];
  const command = positionals.shift();
  const rawPort = parsed.values.port;
  const port = rawPort === undefined ? undefined : Number.parseInt(rawPort, 10);
  if (rawPort !== undefined && (port === undefined || Number.isNaN(port) || port < 1 || port > 65535)) {
    throw new Error(`Invalid --port: ${rawPort}`);
  }
  return {
    ...(command !== undefined ? { command } : {}),
    positionals,
    flags: {
      root: resolve(parsed.values.root ?? process.cwd()),
      json: parsed.values.json,
      ...(parsed.values.provider ? { provider: parsed.values.provider } : {}),
      interactive: parsed.values.interactive,
      ...(parsed.values.reason ? { reason: parsed.values.reason } : {}),
      ...(parsed.values.host ? { host: parsed.values.host } : {}),
      ...(port !== undefined ? { port } : {}),
    },
  };
}

function out(value: string): void {
  process.stdout.write(value.endsWith("\n") ? value : `${value}\n`);
}

function json(value: unknown): void {
  out(JSON.stringify(value, null, 2));
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function openEngine(flags: Flags): Promise<StudioEngine> {
  const config = await loadConfig(flags.root);
  if (flags.provider) {
    if (!config.providers.entries[flags.provider]) {
      throw new Error(
        `Unknown provider "${flags.provider}". Configured: ${Object.keys(config.providers.entries).join(", ")}`,
      );
    }
    config.providers.default = flags.provider;
  }
  const logger = new Logger(flags.json ? "error" : "info");
  return StudioEngine.create({
    root: flags.root,
    config,
    interactive: flags.interactive,
    logger,
    ...(flags.provider ? { provider: flags.provider } : {}),
  });
}

function statusLine(workflow: WorkflowRun): string {
  const passed = workflow.stages.filter((stage) => stage.status === "PASSED").length;
  return `${workflow.id} ${workflow.status.padEnd(17)} ${passed}/9 stages  ${workflow.request.slice(0, 70)}`;
}

async function runWorkflowCommand(flags: Flags, request: string): Promise<number> {
  const engine = await openEngine(flags);
  const workflow = await engine.createWorkflow(request);
  if (!flags.json) out(`Workflow ${workflow.id} created; running 9 stages with provider "${engine.config.providers.default}"...`);
  const finished = await engine.runWorkflow(workflow.id);
  if (flags.json) {
    json(finished);
    return finished.status === "BLOCKED" || finished.status === "FAILED" ? 1 : 0;
  }
  out("");
  for (const stage of finished.stages) {
    out(`  ${stage.stage.padEnd(10)} ${stage.status.padEnd(9)} ${stage.summary ?? ""}`);
  }
  out("");
  out(`Status: ${finished.status}`);
  if (finished.approvalId) out(`Approval requested: ${finished.approvalId} (awaiting the Studio Director)`);
  const tasks = await engine.taskStore.forWorkflow(workflow.id);
  out(`Tasks: ${tasks.filter((task) => task.status === "COMPLETED").length} completed, ${tasks.filter((task) => task.status === "FAILED").length} failed, ${tasks.filter((task) => task.status === "BLOCKED").length} blocked, ${tasks.length} total`);
  const reports = await engine.reports();
  const report = reports.find((entry) => entry.workflowId === workflow.id);
  if (report) out(`Report: ${report.markdownPath}`);
  if (finished.error) out(`Error: ${finished.error}`);
  return finished.status === "BLOCKED" || finished.status === "FAILED" ? 1 : 0;
}

async function cmdInit(flags: Flags): Promise<number> {
  const configFile = join(flags.root, "ggs.config.json");
  if (await exists(configFile)) {
    out(`ggs.config.json already exists at ${configFile}; leaving it unchanged.`);
  } else {
    const hasPackage = await exists(join(flags.root, "package.json"));
    const hasPython = (await exists(join(flags.root, "pyproject.toml"))) || (await exists(join(flags.root, "requirements.txt")));
    let packageScripts: Record<string, string> = {};
    if (hasPackage) {
      try {
        const parsed = JSON.parse(await readFile(join(flags.root, "package.json"), "utf8")) as {
          scripts?: Record<string, unknown>;
        };
        if (parsed.scripts && typeof parsed.scripts === "object") {
          packageScripts = Object.fromEntries(
            Object.entries(parsed.scripts).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
          );
        }
      } catch {
        packageScripts = {};
      }
    }
    const test: Record<string, unknown> = {};
    if (hasPackage) {
      if (packageScripts.test) {
        test.node = { argv: ["npm", "test"], timeoutMs: 120_000, description: "Node test script" };
      } else if (await exists(join(flags.root, "tests"))) {
        test.node = {
          argv: ["node", "--test", "tests"],
          timeoutMs: 120_000,
          description: "Node test runner over tests/",
        };
      }
    }
    if (hasPython) {
      test.python = {
        argv: ["python3", "-m", "unittest", "discover", "-s", "tests", "-p", "test_*.py"],
        timeoutMs: 120_000,
        description: "Python unittest suite",
      };
    }
    const template = {
      version: 1,
      projectName: basename(flags.root),
      stateDir: ".ggs",
      reportsDir: "reports",
      providers: {
        default: "mock",
        fallbacks: [],
      },
      commands: {
        test,
        ...(hasPackage && packageScripts.typecheck
          ? { typecheck: { argv: ["npm", "run", "typecheck", "--silent"], timeoutMs: 120_000 } }
          : {}),
        ...(hasPackage && packageScripts.build
          ? { build: { argv: ["npm", "run", "build", "--silent"], timeoutMs: 180_000 } }
          : {}),
      },
      security: { interactive: false },
    };
    await writeFile(configFile, `${JSON.stringify(template, null, 2)}\n`, "utf8");
    out(`Wrote ${configFile}`);
  }
  await mkdir(join(flags.root, ".ggs", "security"), { recursive: true });
  await mkdir(join(flags.root, ".ggs", "reports"), { recursive: true });
  await mkdir(join(flags.root, "reports"), { recursive: true });
  const gitignore = join(flags.root, ".gitignore");
  let content = "";
  try {
    content = await readFile(gitignore, "utf8");
  } catch {
    content = "";
  }
  if (!/^\.ggs\/?$/m.test(content)) {
    const prefix = content.length > 0 && !content.endsWith("\n") ? "\n" : "";
    await writeFile(gitignore, `${content}${prefix}.ggs/\n`, "utf8");
    out(`Added .ggs/ to ${gitignore}`);
  }
  out("Runtime directories ready.");
  return 0;
}

async function cmdInspect(flags: Flags): Promise<number> {
  const engine = await openEngine(flags);
  const context = await engine.refreshContext();
  if (flags.json) {
    json(context);
    return 0;
  }
  out(`Project: ${context.name}`);
  out(`Root: ${context.root}`);
  out(`Technologies: ${context.technologies.map((tech) => tech.name).join(", ") || "none detected"}`);
  out(`Files: ${context.fileCount}; tests: ${context.tests.length}; git: ${context.git.isRepository ? "yes" : "no"}`);
  out("");
  out("Facts:");
  for (const fact of context.facts) out(`  - ${fact}`);
  if (context.assumptions.length > 0) {
    out("Assumptions (unverified):");
    for (const item of context.assumptions) out(`  - ${item}`);
  }
  if (context.warnings.length > 0) {
    out("Warnings:");
    for (const item of context.warnings) out(`  - ${item}`);
  }
  return 0;
}

async function cmdAgents(flags: Flags): Promise<number> {
  const engine = await openEngine(flags);
  const roster = engine.agents.map((agent) => ({
    id: agent.id,
    name: agent.name,
    role: agent.role,
    permissions: [...engine.policy.effectivePermissions(agent.id)],
    tools: agent.tools,
    handoffTo: agent.handoffTo,
    roleCard: Boolean(agent.roleCard),
  }));
  if (flags.json) {
    json(roster);
    return 0;
  }
  for (const agent of roster) {
    out(`${agent.name} (${agent.id})${agent.roleCard ? " [role card]" : ""}`);
    out(`  tools: ${agent.tools.join(", ")}`);
    out(`  permissions: ${agent.permissions.join(", ")}`);
  }
  return 0;
}

async function cmdSkills(flags: Flags): Promise<number> {
  const engine = await openEngine(flags);
  const payload = {
    skills: engine.skills.map((skill) => ({ id: skill.id, name: skill.name, description: skill.description })),
    issues: engine.skillIssues,
  };
  if (flags.json) {
    json(payload);
    return payload.issues.some((issue) => issue.severity === "error") ? 1 : 0;
  }
  out(`${payload.skills.length} skill(s) discovered:`);
  for (const skill of payload.skills) out(`  - ${skill.id}: ${skill.description.slice(0, 100)}`);
  if (payload.issues.length > 0) {
    out("");
    out("Issues:");
    for (const issue of payload.issues) out(`  - [${issue.severity}] ${issue.skill}: ${issue.message}`);
  }
  return payload.issues.some((issue) => issue.severity === "error") ? 1 : 0;
}

async function cmdStatus(flags: Flags, workflowId?: string): Promise<number> {
  const engine = await openEngine(flags);
  if (workflowId) {
    const workflow = await engine.getWorkflow(workflowId);
    const tasks = await engine.taskStore.forWorkflow(workflowId);
    if (flags.json) {
      json({ workflow, tasks });
      return 0;
    }
    out(`Workflow ${workflow.id}: ${workflow.status}`);
    out(`Request: ${workflow.request}`);
    for (const stage of workflow.stages) {
      out(`  ${stage.stage.padEnd(10)} ${stage.status.padEnd(9)} ${stage.summary ?? ""}`);
    }
    out("");
    for (const task of tasks) out(`  [${task.status}] ${task.title} (${task.assignedAgent ?? "unassigned"})`);
    return 0;
  }
  const snapshot = await engine.snapshot();
  if (flags.json) {
    json(snapshot);
    return 0;
  }
  out(`Project: ${snapshot.project.name} (${snapshot.project.technologies.join(", ") || "unknown"})`);
  out(`Health: ${snapshot.health.status}`);
  for (const reason of snapshot.health.reasons) out(`  - ${reason}`);
  out("");
  out("Workflows:");
  if (snapshot.workflows.length === 0) out("  (none)");
  for (const workflow of snapshot.workflows.slice(-10)) out(`  ${statusLine(workflow)}`);
  out("");
  out("Tasks:");
  const counts = snapshot.counts;
  out(`  ${counts["task:PENDING"] ?? 0} pending, ${counts["task:IN_PROGRESS"] ?? 0} in progress, ${counts["task:COMPLETED"] ?? 0} completed, ${counts["task:FAILED"] ?? 0} failed`);
  out(`  Pending approvals: ${counts["approval:pending"] ?? 0}`);
  return 0;
}

async function cmdTasks(flags: Flags, workflowId?: string): Promise<number> {
  const engine = await openEngine(flags);
  const tasks = workflowId ? await engine.taskStore.forWorkflow(workflowId) : await engine.taskStore.list();
  if (flags.json) {
    json(tasks);
    return 0;
  }
  if (tasks.length === 0) {
    out("No tasks.");
    return 0;
  }
  for (const task of tasks) {
    out(`[${task.status}] ${task.id} ${task.title}`);
    out(`  agent=${task.assignedAgent ?? "unassigned"} deps=${task.dependsOn.length} files=${task.files.join(", ") || "none"}`);
    if (task.failureReason) out(`  failure: ${task.failureReason}`);
  }
  return 0;
}

async function cmdApprovals(flags: Flags): Promise<number> {
  const engine = await openEngine(flags);
  const approvals = await engine.listApprovals();
  if (flags.json) {
    json(approvals);
    return 0;
  }
  if (approvals.length === 0) {
    out("No approval requests.");
    return 0;
  }
  for (const approval of approvals) {
    out(`${approval.id} [${approval.status}] ${approval.action} — ${approval.description}`);
    out(`  requestedBy=${approval.requestedBy} workflow=${approval.workflowId ?? "none"}`);
    if (approval.decisionReason) out(`  decision: ${approval.decisionReason}`);
  }
  return 0;
}

async function decide(flags: Flags, id: string, decision: "approved" | "rejected"): Promise<number> {
  const engine = await openEngine(flags);
  const result = await engine.decideApproval(id, decision, "director", flags.reason ?? "");
  if (flags.json) {
    json(result);
    return 0;
  }
  out(`Approval ${result.approval.id}: ${result.approval.status}`);
  if (result.workflow) out(`Workflow ${result.workflow.id}: ${result.workflow.status}`);
  return 0;
}

async function cmdReport(flags: Flags, workflowId: string): Promise<number> {
  const engine = await openEngine(flags);
  const { report, markdownPath } = await engine.buildReport(workflowId);
  if (flags.json) {
    json(report);
    return 0;
  }
  out(renderWorkflowReport(report));
  out(`Saved: ${markdownPath}`);
  return 0;
}

async function cmdServe(flags: Flags): Promise<number> {
  const engine = await openEngine(flags);
  const server = await startDashboardServer(engine, {
    ...(flags.host ? { host: flags.host } : {}),
    ...(flags.port ? { port: flags.port } : {}),
    ...(flags.json ? { json: true } : {}),
  });
  const shutdown = async (): Promise<void> => {
    await server.close();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
  await new Promise<void>(() => {
    // keep the event loop alive until a signal arrives
  });
  return 0;
}

async function seedDemo(root: string): Promise<void> {
  await rm(root, { recursive: true, force: true });
  await mkdir(join(root, "tests"), { recursive: true });
  await writeFile(
    join(root, "package.json"),
    `${JSON.stringify({ name: "ggs-demo-app", private: true, type: "module" }, null, 2)}\n`,
    "utf8",
  );
  await writeFile(
    join(root, "README.md"),
    "# GGS Demo Workspace\n\nCreated by `ggs demo` to prove the workflow end to end.\n",
    "utf8",
  );
}

async function cmdDemo(flags: Flags): Promise<number> {
  const demoRoot = join(flags.root, ".ggs", "demo-workspace");
  await seedDemo(demoRoot);
  const config: GgsConfig = defaultConfig();
  config.projectName = "GGS Demo Workspace";
  config.providers.default = "mock";
  config.commands = {
    test: { all: { argv: ["node", "--test", "tests"], timeoutMs: 60_000 } },
  };
  config.reportsDir = "reports";
  const engine = await StudioEngine.create({
    root: demoRoot,
    config,
    interactive: false,
    logger: new Logger(flags.json ? "error" : "info"),
    provider: "mock",
  });
  const request =
    "Build a small feature with design, implementation and automated tests for the demo workspace. Include a UI specification.";
  const workflow = await engine.createWorkflow(request);
  const finished = await engine.runWorkflow(workflow.id);
  const tasks = await engine.taskStore.forWorkflow(workflow.id);
  const result = {
    demoRoot,
    workflowId: workflow.id,
    status: finished.status,
    stages: finished.stages.map((stage) => ({ stage: stage.stage, status: stage.status, summary: stage.summary })),
    tasks: tasks.map((task) => ({ id: task.id, title: task.title, agent: task.assignedAgent, status: task.status })),
    approvalId: finished.approvalId,
  };
  if (flags.json) {
    json(result);
  } else {
    out(`Demo workspace: ${demoRoot}`);
    out(`Workflow ${workflow.id}: ${finished.status}`);
    for (const stage of finished.stages) out(`  ${stage.stage.padEnd(10)} ${stage.status.padEnd(9)} ${stage.summary ?? ""}`);
    out("");
    out(`Report: ${join(demoRoot, "reports")}`);
    out(`Approval: ${finished.approvalId ?? "none"} (pending Director decision)`);
  }
  return finished.status === "AWAITING_APPROVAL" ? 0 : 1;
}

async function main(argv: string[]): Promise<number> {
  let parsed;
  try {
    parsed = parse(argv);
  } catch (error) {
    out(errorMessage(error));
    return 2;
  }
  const { command, positionals, flags } = parsed;
  if (argv.includes("--help") || argv.includes("-h") || command === "help") {
    out(HELP);
    return 0;
  }
  if (command === undefined) {
    out(HELP);
    return argv.length > 0 ? 2 : 0;
  }
  if (argv.includes("--version")) {
    out("ggs-studio 0.1.0");
    return 0;
  }
  switch (command) {
    case "init":
      return cmdInit(flags);
    case "inspect":
      return cmdInspect(flags);
    case "agents":
      return cmdAgents(flags);
    case "skills":
      return cmdSkills(flags);
    case "run": {
      const request = positionals.join(" ").trim();
      if (request.length === 0) {
        out("Usage: ggs run <request>");
        return 2;
      }
      return runWorkflowCommand(flags, request);
    }
    case "resume": {
      const id = positionals[0];
      if (!id) {
        out("Usage: ggs resume <workflowId>");
        return 2;
      }
      const engine = await openEngine(flags);
      const finished = await engine.runWorkflow(id, { resume: true });
      if (flags.json) json(finished);
      else out(`Workflow ${finished.id}: ${finished.status}`);
      return finished.status === "BLOCKED" || finished.status === "FAILED" ? 1 : 0;
    }
    case "status":
      return cmdStatus(flags, positionals[0]);
    case "tasks":
      return cmdTasks(flags, positionals[0]);
    case "approvals":
      return cmdApprovals(flags);
    case "approve": {
      const id = positionals[0];
      if (!id) {
        out("Usage: ggs approve <approvalId> [--reason text]");
        return 2;
      }
      return decide(flags, id, "approved");
    }
    case "reject": {
      const id = positionals[0];
      if (!id) {
        out("Usage: ggs reject <approvalId> [--reason text]");
        return 2;
      }
      return decide(flags, id, "rejected");
    }
    case "report": {
      const id = positionals[0];
      if (!id) {
        out("Usage: ggs report <workflowId>");
        return 2;
      }
      return cmdReport(flags, id);
    }
    case "serve":
      return cmdServe(flags);
    case "demo":
      return cmdDemo(flags);
    default:
      out(`Unknown command: ${command}\n\n${HELP}`);
      return 2;
  }
}

main(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    process.stderr.write(`ggs: ${errorMessage(error)}\n`);
    process.exitCode = 1;
  });
