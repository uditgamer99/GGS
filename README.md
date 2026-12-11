# GGS: Good Game Studios

A secure, autonomous multi-agent development studio. The Studio Director (human) supplies ideas, direction, assets and final approval. Eleven specialist agents plan, build, integrate, test and report inside a runtime that enforces permissions, path boundaries and approval gates.

First engine: Godot 4.x (GDScript), 3D, Android. First game: **Shadow Hunter** (`projects/shadow-hunter/`).

## What is real

- The runtime, agent definitions, permission policy, path guard, approval manager, tool registry, providers, orchestration engine, CLI, HTTP API and dashboard are implemented in TypeScript.
- Agents run through a real tool loop. File writes and test commands are executed, not simulated, and evidence is derived from those executions.
- The deterministic `mock` provider is the default so the whole studio can be exercised offline. Its prose and planning decisions are simulated; its tool calls, file changes and command results are real. Reports always disclose this.
- Automated checks run through an allowlisted argv (no shell). Every command has a timeout and a hard exit-code check.

## What is not claimed

- A passing unit suite does not prove a game works on a device or in Godot. Engine and device testing remain the Director's responsibility and are labelled `NOT TESTED` until executed.
- AI code review is labelled `AI-REVIEW` and never counts as a test.
- Nothing is committed, pushed, merged, tagged or deleted without explicit Director approval.
- The default provider is `mock`; real model quality depends on the provider and key the Director configures.

## Quick start

Requirements: Node.js 24+ (native TypeScript type-stripping) and, for the existing scanner, Python 3.

```bash
npm install
npm run typecheck
npm test                 # 52 Node tests: unit, security, integration, CLI, dashboard
npm run test:python      # existing 15-test asset scanner suite
node src/cli.ts --help
```

Run the full pipeline offline in a disposable workspace:

```bash
node src/cli.ts demo
```

Run against the current project:

```bash
node src/cli.ts inspect
node src/cli.ts agents
node src/cli.ts skills
node src/cli.ts run "Add a tested feature with a design document"
node src/cli.ts status
node src/cli.ts approvals
node src/cli.ts approve <approvalId> --reason "Reviewed evidence"
node src/cli.ts report <workflowId>
```

Start the local dashboard (read/write API, token required):

```bash
GGS_DASHBOARD_TOKEN=choose-a-long-token node src/cli.ts serve
# open http://127.0.0.1:4173/ and enter the token
```

If no token is set, `serve` generates a random one and prints it. Every `/api/*` request requires `Authorization: Bearer <token>`. The server binds to `127.0.0.1` by default.

Compile the runtime:

```bash
npm run build            # dist/
```

## The eleven agents

| Agent | Id | Writes code | Key responsibility |
|---|---|---|---|
| Project Manager | `project-manager` | no | Plans, dependencies, acceptance criteria, status |
| Creative Director | `creative-director` | no | Tone, art direction, originality, naming |
| Game Designer | `game-designer` | no | Mechanics and measurable design specs |
| Lead Programmer | `lead-programmer` | yes | Implementation, integration, executed checks |
| 3D Asset Specialist | `3d-asset-specialist` | no | Asset inspection and compatibility reports |
| Animator | `animator` | no | Rigs, clips, state-machine plans |
| Level Designer | `level-designer` | no | Flow, encounters, pacing, layout docs |
| UI/UX Designer | `ui-ux-designer` | no | Layout, states, touch targets, accessibility |
| QA Engineer | `qa-engineer` | no | Test execution and evidence-based verdicts |
| Code Reviewer | `code-reviewer` | no | AI-REVIEW findings on real diffs |
| Build & Release Engineer | `build-and-release-engineer` | no | Build checks and release readiness |

Authoritative runtime definitions live in `src/agents/definitions.ts`. Director-authored prose role cards in `studio/agents/` are attached as context only; they cannot widen permissions. Matching OpenCode agent files live in `.opencode/agents/`.

## The nine-stage workflow

`UNDERSTAND -> PLAN -> BUILD -> INTEGRATE -> TEST -> REPORT -> FIX -> RETEST -> APPROVAL`

- **UNDERSTAND** inspects the workspace without modifying it and records verified facts vs assumptions.
- **PLAN** asks the Project Manager for a structured plan and validates agents, file ownership, dependencies and protected paths before creating tasks.
- **BUILD** executes tasks in dependency order with per-file locks. Writes are rejected before inspection and outside claimed files.
- **INTEGRATE** checks for overlapping edits, dependency cycles and missing changed files.
- **TEST** runs configured test suites and the type check, recording real `AUTO` evidence.
- **REPORT** runs an AI review, writes QA/review reports and applies the quality gate.
- **FIX** retries failed tasks within the bounded attempt budget.
- **RETEST** reruns the automated checks and the gate.
- **APPROVAL** writes the final evidence report and creates a `workflow.complete` request. Only the Director can decide.

A code task cannot reach `COMPLETED` without passing automated test evidence for the code it changed. Missing or failed evidence stays visible.

## Security model

Default deny, enforced in code:

- **Global ceiling ∩ agent allowlist.** `fs.delete`, `shell.exec`, `git.write` and `external.access` are excluded by default.
- **Workspace boundary.** Paths that traverse outside the root, absolute paths outside it or symlink escapes are rejected.
- **Protected resources.** Secrets, keys, keystores, `.env*`, `.git/**`, `.ggs/security/**` are never readable. Policy, agent cards, skills, router files, assets, config and CI workflows are never writable by agents. Approvals cannot override these.
- **No shell.** Commands are spawned as an allowlisted argv with no shell, control characters rejected, dangerous patterns blocked, credential-stripped environment, timeout and exit-code evidence.
- **Inspection before writing.** The runtime blocks a write until the agent has successfully read/listed/searched the workspace.
- **Claimed files only.** A task may write only the files it declared in the plan.
- **Approval lifecycle.** Non-interactive sessions reject sensitive approval-required actions. Agents and the runtime cannot approve; requesters cannot self-approve. Review gates stay pending for the Director.
- **Audit log.** Security-relevant events append to `.ggs/security/audit.jsonl` with secrets redacted.

## Providers

Configured in `ggs.config.json` (see `src/config.ts` for the schema). Keys are referenced by environment variable name only; inline secrets are rejected at load time.

- `openai-compatible` (OpenAI, Ollama, vLLM, most gateways)
- `anthropic`
- `google`
- `mock` (default, offline, deterministic)

Fallback chains are supported, with retry and secret redaction. Per-agent provider/model overrides are available through `agentModels`.

## Project state

The runtime persists to `.ggs/` (git-ignored):

- `tasks.json`, `workflows.json`
- `security/audit.jsonl`, `security/approvals.json`
- `project/context.json`, `project/decisions.json`
- `reports/index.json` and JSON report snapshots

Human-readable evidence reports are written to `reports/`. Deleting `.ggs/` resets runtime state but leaves source untouched.

## Repository layout

```text
src/
  agents/          definitions, loader, prompt, runtime
  core/            types, errors, ids, logger, redaction, glob, YAML
  orchestrator/    engine, task store, lifecycle, scheduler, locks, plan, quality
  project/         workspace inspector and project memory
  providers/       OpenAI-compatible, Anthropic, Google, mock, registry
  reports/         report builder and store
  security/        path guard, policy, access, approvals, audit, shell guard
  skills/          skill discovery and relevance selection
  storage/         atomic JSON/JSONL storage
  tools/           filesystem, search, git, test/build, assets, reports, command runner
  server/          local HTTP API
  cli.ts           command-line interface
public/            dependency-free dashboard
tests/             Node unit, security, integration and CLI tests
tests/test_asset_scanner.py  preserved Python suite
studio/            Director-authored rules and role cards
skills/            skill library (loaded selectively, never in bulk)
router/            skill router
tools/             existing Python asset scanner
```

## Honest limits

- Agents only run when the Director or a workflow invokes them. The HTTP server can queue workflows, but nothing runs on a hidden timer.
- The mock provider is a fixture for tests and demos, not a substitute for a real model.
- Unit tests cannot prove Godot, Android, signing or device behaviour.
- Reports explicitly list what was not tested. `NOT TESTED` means no evidence exists.

See `GGS_STATE.md` for the current verified state and `docs/roadmap.md` for staged delivery.
