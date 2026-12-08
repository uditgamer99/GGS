# GGS - Good Game Studios

## Project Identity

GGS is an AI-assisted, modular game-development studio.

The human user is the Studio Director. The AI coding agent assists with planning, implementation, integration, testing and reporting.

The first target engine is Godot 4.x with GDScript and 3D development.

The first game project is Shadow Hunter, located at `projects/shadow-hunter/`.

## Studio Agents

Eleven OpenCode agents implement the studio roles. Each has a human-readable role card in
`studio/agents/` and a harness definition in `.opencode/agents/`. The role card is the source of
truth for responsibilities; the harness file adds permissions and operating rules.

| Agent ID | Mode | Brief responsibility | Role card | Harness definition |
|---|---|---|---|---|
| `creative-director` | `all` | Protects vision, tone, art direction and naming; checks originality. | `studio/agents/creative-director.md` | `.opencode/agents/creative-director.md` |
| `game-designer` | `all` | Defines mechanics, systems, progression and balance with measurable criteria. | `studio/agents/game-designer.md` | `.opencode/agents/game-designer.md` |
| `project-manager` | `primary` | Breaks work into stages, tracks status and evidence, owns stage documents and the approval log, routes work. | `studio/agents/project-manager.md` | `.opencode/agents/project-manager.md` |
| `lead-programmer` | `primary` | Designs architecture; writes modular GDScript and scenes for the approved stage only. | `studio/agents/lead-programmer.md` | `.opencode/agents/lead-programmer.md` |
| `level-designer` | `all` | Designs dungeon and boss-arena layouts, encounters, pacing and navigation. | `studio/agents/level-designer.md` | `.opencode/agents/level-designer.md` |
| `ui-ux-designer` | `all` | Designs mobile-first UI, HUD, menus, touch controls and accessibility minimums. | `studio/agents/ui-ux-designer.md` | `.opencode/agents/ui-ux-designer.md` |
| `3d-asset-specialist` | `subagent` | Inspects incoming assets read-only, writes catalogue/report entries, proposes conversions. | `studio/agents/3d-asset-specialist.md` | `.opencode/agents/3d-asset-specialist.md` |
| `animator` | `subagent` | Reviews rigs and clips, maps animations to gameplay states, plans AnimationTree setup. | `studio/agents/animator.md` | `.opencode/agents/animator.md` |
| `qa-engineer` | `subagent` | Writes test plans, runs available checks, records findings and results in `reports/`, files bugs, retests. | `studio/agents/qa-engineer.md` | `.opencode/agents/qa-engineer.md` |
| `code-reviewer` | `subagent` | Read-only code review reported as `AI-REVIEW`; never a test. | `studio/agents/code-reviewer.md` | `.opencode/agents/code-reviewer.md` |
| `build-and-release-engineer` | `subagent` | Maintains CI, headless checks, Android export pipeline and build reports; proposes release tags. | `studio/agents/build-and-release-engineer.md` | `.opencode/agents/build-and-release-engineer.md` |

### Invocation guidance

- `primary` agents can run as the main session agent: `project-manager` and `lead-programmer`.
- `all` agents can run as a primary session or a subagent: `creative-director`, `game-designer`,
  `level-designer`, `ui-ux-designer`.
- `subagent` agents run only through a parent agent that is allowed to launch them:
  `3d-asset-specialist`, `animator`, `qa-engineer`, `code-reviewer`,
  `build-and-release-engineer`.
- Current delegation boundaries:
  - `project-manager` may launch only `code-reviewer`.
  - `lead-programmer` may launch `code-reviewer`, `qa-engineer`, `3d-asset-specialist`,
    `animator`, and `build-and-release-engineer`.
  - No other agent may launch a subagent.
- Agents act only when invoked in a session. They are not background services and never run on a
  schedule by themselves.
- Use the `ggs-router` skill (`router/SKILL.md`, mirrored at
  `.opencode/skills/ggs-router/SKILL.md`) to select the minimum relevant skills for a task. Load
  only the skills the current task needs.

### Permission boundaries

- Every harness definition starts with a broad deny, then allows narrow actions. The last matching
  rule wins, so specific allow, ask and deny rules follow broader ones.
- Editable paths by role:
  - `project-manager`: `GGS_STATE.md`, `projects/*`, `studio/workflow/*`, `docs/decisions/*`,
    `reports/*`. Editing `studio/workflow/approval-log.md` asks for approval.
  - `lead-programmer`: `projects/*`, `reports/*`.
  - `creative-director`, `game-designer`: `projects/*/docs/*`, `reports/*`.
  - `level-designer`: `projects/*/docs/*`, `projects/*/levels/*`,
    `projects/*/scenes/levels/*`, `reports/*`.
  - `ui-ux-designer`: `projects/*/docs/*`, `projects/*/ui/*`, `projects/*/scenes/ui/*`,
    `reports/*`.
  - `3d-asset-specialist`: `assets/catalog/*`, `reports/*`.
  - `animator`: `projects/*`, `reports/*`.
  - `qa-engineer`: `tests/*`, `reports/*`, `studio/workflow/*`.
  - `code-reviewer`: no edits.
  - `build-and-release-engineer`: `.github/workflows/*`, `projects/*`, `docs/roadmap.md`,
    `docs/VERSION-SUPPORT.md`, `reports/*`.
- QA writes test findings and results to `reports/*`; the Project Manager updates stage documents
  under `projects/*/docs/stages/`. QA has no `projects/*` edit permission.
- Shell access is a narrow allowlist per agent. No agent has unrestricted shell access, and the
  design agents have no shell access.
- Diffs must go through `python3 tools/safe_git_diff.py`, never direct `git diff`. The wrapper
  rejects `--no-index`, `--output`, `--ext-diff`, `--textconv`, `-O` and similar options, and
  forces `--no-ext-diff` and `--no-textconv`.
- `.env`, `.env.*`, `secrets*`, `local.properties`, keys and keystores are denied or ask-gated
  depending on the agent; `.env.example` is the safe template where explicitly allowed. Never
  expose credentials or secrets.
- `build-and-release-engineer` cannot create tags. The Director creates release tags outside the
  agent after release approval.
- The Project Manager must not record a Director decision that did not happen. Approval gates stay
  pending until the Director explicitly approves.

### Commit and push boundary

Agents cannot commit or push. The global hard-deny policy in `opencode.json` blocks `git commit *`
and `git push *`, and no agent shell allowlist includes them. The Studio Director performs any
commit or push outside the agent after reviewing the work.

## Mandatory Instructions

1. Before starting a game-development task, read `GGS_STATE.md` to understand the current project status.
2. Read `router/SKILL.md` and follow its routing process to select relevant skills.
3. Load only the skills needed for the current task. Do not read all skill files unnecessarily.
4. Read supporting references and scripts when the selected skill requires them.
5. Never invent files, tools, engine capabilities, test results or project progress.
6. Inspect existing files before modifying them.
7. Prefer small, focused changes over unnecessary rewrites.
8. Preserve the existing repository architecture unless the Studio Director approves a change.
9. Explain important changes and report the exact files modified.
10. Agents cannot commit or push Git changes. The Studio Director performs commits and pushes
    outside the agent.

## Development Workflow

Follow this workflow:

PLAN → BUILD → INTEGRATE → TEST → REPORT BUGS → FIX → RETEST → APPROVAL

Do not skip testing or claim a task is complete without evidence.

## Testing Rules

Use the testing policy in `studio/testing-policy.md`.

Distinguish clearly between:

- AUTO: Automated tests actually executed.
- ENGINE: Tests actually executed inside the game engine.
- DEVICE: Tests actually performed on a real device.
- AI-REVIEW: Code or design reviewed by an AI.

AI-REVIEW is not a substitute for AUTO, ENGINE or DEVICE testing.

Never claim to have launched Godot, built an APK, or tested gameplay on a device unless that actually happened.

## Project Boundaries

- Keep game-specific files inside the appropriate `projects/` directory.
- Keep reusable game-development knowledge inside `skills/`.
- Keep studio-wide policies and workflows inside `studio/`.
- Keep routing instructions inside `router/`.
- Keep incoming assets, approved assets and generated catalogs in their designated `assets/` directories.
- Update `GGS_STATE.md` when meaningful project progress or architectural decisions occur.

## Communication

Work in small, understandable steps.

Before making a major architectural change, explain the reason and request approval.

At the end of a task, report:

- What changed.
- Which files changed.
- What tests were actually run.
- What remains incomplete.
- The next recommended step.
