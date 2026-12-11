# GGS State

**Project:** GGS (Good Game Studios)
**Last updated:** 2026-12-10
**Branch:** `main`
**Purpose of this file:** persistent project memory for future OpenCode sessions.

## 0. Runtime update 2026-12-10 (authoritative)

Sections 1–13 below describe the repository before the studio runtime existed. Where they conflict with this section, **this section wins**.

### What was built and executed

- A zero-runtime-dependency TypeScript/Node 24 runtime under `src/`, using native type-stripping and `node:test`.
- 11 authoritative agent definitions (`src/agents/definitions.ts`) with permissions, tool allowlists, handoffs, failure behaviour and Director role cards attached as read-only context.
- Security enforced in code, not prose:
  - default-deny global ceiling ∩ per-agent allowlist; `fs.delete`, `shell.exec`, `git.write`, `external.access` excluded by default;
  - workspace boundary, traversal/symlink-escape rejection;
  - protected reads (secrets, keys, `.env*`, `.git/**`, `.ggs/security/**`) and protected writes (policy, agent cards, skills, router, assets, config, CI);
  - shell-free allowlisted argv runner with timeout, credential-stripped env and exit-code evidence;
  - write-before-inspection block, claimed-files-only writes;
  - approval manager with non-interactive rejection, no agent/runtime approval, no self-approval, Director-only decisions;
  - append-only redacted audit log.
- Provider abstraction for OpenAI-compatible, Anthropic, Google and mock, with fallback chains, retry and usage tracking. Default is the deterministic `mock` provider, clearly disclosed in reports.
- Full nine-stage engine: UNDERSTAND → PLAN → BUILD → INTEGRATE → TEST → REPORT → FIX → RETEST → APPROVAL, with plan validation, dependency ordering, per-file locks, quality gate, bounded fix/retest and evidence reports.
- CLI, local HTTP API and dependency-free dashboard (bearer token required for every `/api/*` request).
- Project inspection/memory under `.ggs/project/`, skill discovery and relevance selection over `skills/**/SKILL.md`, report generation under `reports/`.

### Verification evidence (actually executed)

- `npm run typecheck` (strict, `erasableSyntaxOnly`): PASS, no errors.
- `npm test` (`node --test "tests/**/*.test.ts"`): **52 tests, 52 pass, 0 fail** across unit, security, integration, CLI and dashboard suites.
- `npm run test:python` (`python3 -m unittest discover -s tests -p "test_*.py"`): **15 tests, OK**.
- `node src/cli.ts demo`: nine stages passed with the mock provider; real file writes and real `node --test` executions; final status `AWAITING_APPROVAL` with a pending Director approval; the approval flow was then exercised with `ggs approve` and the workflow moved to `APPROVED`.
- The E2E suite independently asserts real changed files, real `AUTO PASS` test evidence, report contents, persistence across engine instances, and honest `NOT TESTED`/failure behaviour when no suite is configured or evidence is missing.
- No commit or push was performed. The working tree contains the new runtime plus docs/config updates only.

### What remains unverified

- No hosted-model workflow has been run (no real provider key used here). Provider integration is implemented but model quality/cost is unverified.
- No Godot, Android, signing or device validation was performed by the runtime. Unit/workflow evidence cannot prove engine or device behaviour.
- The existing Python asset scanner and its suite are preserved and pass, but no real asset catalogue artifacts are committed because no real assets exist.
- Generated reports and `.ggs/` runtime state are local evidence, not release artifacts; `.ggs/` is git-ignored.

### Next safe steps

1. Optionally run one workflow with a hosted provider and a Director-supplied key (environment variable only).
2. Validate generated game code in Godot/Android and record `ENGINE`/`DEVICE` evidence.
3. Review the diff and explicitly authorize commit/push. Until then, nothing is committed.

---

## Verification and confidence

- **Verified by direct inspection:** repository tree, README, roadmap, decisions, studio rules and testing policy, router skill and references, all 23 installed skill directories, all 11 studio agent cards, asset scanner source, test source, CI workflow, reports, and git status.
- **Verified by execution (2026-12-05):** Python 3.14.10 was installed in Termux with `pkg install -y python`. `python3 -m py_compile tools/asset_scanner.py` succeeded; `python3 -m unittest discover -s tests -v` ran all 15 tests and reported `OK`. A CLI smoke run generated the JSON catalog and Markdown report; those generated artifacts were deleted afterwards because no real assets exist.
- **Prior audit, not fully re-verified:** `reports/ggs-initial-audit.txt` is an uncommitted report from an earlier session. Its approximate router-catalog count is attributed below; it was not independently recounted in full.
- **Status words:** `NOT TESTED` means no evidence exists. A file existing does not mean its feature works.

---

## 1. Project overview and purpose

GGS is an AI-assisted, modular game-development studio. The Studio Director is human and supplies ideas, direction, assets, approval, and real device testing. AI "departments" are role instructions invoked on demand in chat sessions; they are not background services.

- **First engine:** Godot 4.x, GDScript, 3D, Android.
- **First game:** Shadow Hunter (`projects/shadow-hunter/`).
- **Work model:** stage-gated: PLAN -> BUILD -> INTEGRATE -> TEST -> REPORT BUGS -> FIX -> RETEST -> APPROVAL.
- **Testing model:** evidence-based labels `AUTO`, `ENGINE`, `DEVICE`, and `AI-REVIEW`. `AI-REVIEW` is never a test. Default status is `NOT TESTED`.
- **Repository goal:** a reusable studio layer (rules, agents, skills, router, asset library, scanner, reports) that supports building games one approved stage at a time.

Honest limits from the README and studio rules: agents only act when invoked; AI cannot run Godot, build APKs, or play the game in chat; those happen in CI or on the Director's phone.

---

## 2. Current repository architecture

```text
GGS/
├── README.md                     Project overview and honest limits
├── GGS_STATE.md                  This persistent state file
├── .gitignore                    Godot, Android signing, secrets ignores
├── opencode-install.sh           OpenCode runtime installer (untracked)
├── docs/
│   ├── roadmap.md                Roadmap; statuses partially stale
│   └── decisions/
│       ├── 0001-architecture.md  Approved 2026-12-04
│       └── 0002-phone-first.md   Approved 2026-12-04
├── studio/
│   ├── rules.md                  12 studio rules
│   ├── testing-policy.md         Test labels, statuses, evidence rules
│   ├── phone-workflow.md         Android/phone-first workflow
│   ├── agents/                   11 plain-Markdown role cards
│   └── workflow/
│       ├── stage-template.md
│       ├── bug-report-template.md
│       └── approval-log.md
├── router/
│   ├── SKILL.md                  Master game-development skill router
│   ├── references/               engine-detection, routing-table, custom-engines
│   └── agents/openai.yaml        Display metadata only
├── skills/                       23 skills, each with SKILL.md
│   ├── godot/                    11 Godot skills
│   ├── shared/                   10 cross-engine discipline skills
│   ├── genres/                   1 genre skill (rpg)
│   └── workflows/                1 workflow skill (prototype-fast)
├── projects/
│   └── shadow-hunter/
│       ├── README.md             Game concept and target demo
│       └── docs/stages/          Empty except .gitkeep
├── assets/
│   ├── README.md                 Library rules and supported formats
│   ├── incoming/                 Raw originals; empty except .gitkeep
│   ├── library/                  Approved copies; empty except .gitkeep
│   └── catalog/                  Catalog output; empty except .gitkeep
├── tools/
│   └── asset_scanner.py          Scanner v0.1.0; repaired 2026-12-05
├── tests/
│   └── test_asset_scanner.py     15 unit tests
├── .github/workflows/
│   └── tests.yml                 Runs Python unittest on push/PR/manual
└── reports/
    ├── ggs-initial-audit.txt     Prior read-only repository audit (untracked)
    └── opencode-limit-test.txt   OpenCode capability test note (untracked)
```

**Important absences (verified):**

- No `project.godot` anywhere, so the Shadow Hunter Godot project does not exist yet.
- No `AGENTS.md`, `opencode.json`/`opencode.jsonc`, or `.opencode/` directory, so the router and skills are not registered with the harness inside the repository.
- No `LICENSE` or attribution file for the adapted skill library.
- No `docs/VERSION-SUPPORT.md`, although the router and `engine-detection.md` mention it.
- No generated `assets/catalog/asset-catalog.json` or `reports/asset-scan-report.md`.
- No scanned or approved assets yet.

Git snapshot on 2026-12-05: branch `main`; latest commit `14a05cc Add RPG genre and prototype workflow skills`; `tools/asset_scanner.py` is modified but uncommitted; untracked files are `GGS_STATE.md`, `opencode-install.sh`, `reports/ggs-initial-audit.txt`, and `reports/opencode-limit-test.txt`.

---

## 3. Available skills and directory locations

There are **23 skill directories**, each containing a `SKILL.md`. Many also contain `references/`, `scripts/`, or `assets/` support material. The router itself is separate at `router/SKILL.md`.

### Godot skills: `skills/godot/` (11)

| Skill | Purpose |
|---|---|
| `godot-gdscript` | GDScript language, typing, annotations, compile checks |
| `godot-nodes-scenes` | Scene tree, nodes, instancing, project checks |
| `godot-signals-groups` | Signals, groups, decoupled communication |
| `godot-3d-essentials` | 3D scenes, cameras, lighting, environment |
| `godot-physics` | Bodies, collision, queries, physics tuning |
| `godot-ui-control` | Control nodes, layout, theming |
| `godot-animation` | AnimationPlayer, AnimationTree, tweens |
| `godot-shaders` | Godot shading language and materials |
| `godot-resources` | Custom resources and data-driven patterns |
| `godot-audio` | Audio buses, effects, playback |
| `godot-export` | Export presets, CLI export, CI export |

`skills/godot/README.md` says these are "Selected Godot development skills adapted from awesome-gamedev-agent-skills."

### Shared discipline skills: `skills/shared/` (10)

`audio-design`, `camera-systems`, `create-game-assets`, `game-ai`, `game-feel`, `game-ui-ux`, `input-systems`, `level-design`, `performance-optimization`, `save-systems`.

`create-game-assets` also has `agents/openai.yaml`, `assets/` templates, and Python scripts (`asset_report.py`, `build_preview_sheet.py`, `requirements.txt`).

### Genre and workflow skills (2)

- `skills/genres/rpg/` with `references/stats-combat-quests.md`.
- `skills/workflows/prototype-fast/` for fast prototyping.

### Supporting check scripts

Verified to exist:

- `skills/godot/godot-nodes-scenes/scripts/check_godot_project.py`
- `skills/godot/godot-gdscript/assets/check_scripts_compile.gd`
- `skills/godot/godot-animation/assets/test_animation_states.gd`
- `skills/godot/godot-audio/assets/check_audio_buses.gd`
- `skills/godot/godot-3d-essentials/assets/check_3d_scene.gd`
- `skills/shared/create-game-assets/scripts/asset_report.py`
- `skills/shared/create-game-assets/scripts/build_preview_sheet.py`

There is no top-level `skills/README.md` index. `router/SKILL.md` is the only routing entry point.

---

## 4. Available studio agents and responsibilities

All 11 agents are plain Markdown role cards in `studio/agents/`. They have `Responsibility`, `Inputs`, `Outputs`, `Completion criteria`, and `Limits`. They are **not callable OpenCode agents**: no YAML frontmatter, model/tool configuration, or harness registration exists in the repository.

| Agent file | Responsibility |
|---|---|
| `creative-director.md` | Protect vision, tone, art direction, naming; check originality |
| `game-designer.md` | Define mechanics, systems, balance, progression (XP, ranks E-S) with measurable criteria |
| `project-manager.md` | Break work into stages, track status, maintain docs/approval log, route work |
| `lead-programmer.md` | Design architecture and write modular GDScript for the current stage only |
| `level-designer.md` | Lay out dungeon and boss arena; flow, encounters, pacing, navigation |
| `ui-ux-designer.md` | Design mobile-first UI: joystick, buttons, HUD, menus, touch targets |
| `3d-asset-specialist.md` | Catalogue incoming assets, check compatibility, propose conversions |
| `animator.md` | Review rigs/clips, map animations to gameplay states, plan AnimationTree setup |
| `qa-engineer.md` | Write test plans, run automated checks where possible, file bugs, retest |
| `code-reviewer.md` | Review code; output is `AI-REVIEW` only, never a test |
| `build-and-release-engineer.md` | Maintain CI, headless checks, Android export, versioning, tags, build reports |

Every card has the same limit: acts only when invoked, cannot run Godot or test on a device, follows `studio/testing-policy.md`, and asks the Director before major decisions.

`router/agents/openai.yaml` and `skills/shared/create-game-assets/agents/openai.yaml` are OpenAI plugin-style metadata, not OpenCode agent definitions.

---

## 5. Router status and known integration issues

### What works

`router/SKILL.md` is present and substantive. It defines a 7-step algorithm:

1. Detect engine and pinned version from project fingerprints.
2. Classify the task into disciplines, genres, and workflows.
3. Resolve the minimal skill set, with ownership rules for overlapping requests.
4. Defer to official vendor tools if already present.
5. Read only the selected skill bodies, then references on demand.
6. Compose in order: engine fundamentals -> discipline -> genre -> workflow.
7. Fall back safely for unknown/custom engines; default to Godot only for a new project with no preference.

The three referenced files exist: `router/references/engine-detection.md`, `routing-table.md`, and `custom-engines.md`. The router's intended engine match for this project is Godot, based on `project.godot`; that file is currently absent.

### Known integration issues

1. **Router catalog is much larger than the installed skills.** The prior audit in `reports/ggs-initial-audit.txt` counted roughly 79 named skills versus 23 present. That exact count was not independently re-run here. Verified examples of skills named by the router but absent from this repository include `godot-2d-movement`, `godot-tilemap`, `godot-gdscript-headless-testing`, `godot-multiplayer`, `godot-csharp`, `platformer`, `roguelike`, `procedural-gen`, `physics-tuning`, `dialogue-systems`, `ai-behavior-trees-utility-ai`, and all Unity/Unreal/web-engine skill sets.
2. **Installed skills reference missing skills.** For example, `godot-gdscript-headless-testing` is referenced in 11 files under `skills/` but does not exist. This is a direct gap for the testing policy's `AUTO` evidence path.
3. **No harness registration.** There is no `AGENTS.md`, OpenCode config, or `.opencode/` directory telling a session to load the router or skills. `opencode-install.sh` installs the OpenCode runtime binary; it does not install or register GGS skills.
4. **Studio agents are documents, not callable agents.** There is no mapping from `studio/agents/*.md` to OpenCode agents/subagents and no dispatch convention.
5. **Missing referenced version document.** `router/SKILL.md` and `router/references/engine-detection.md` mention `docs/VERSION-SUPPORT.md`, which does not exist.
6. **No licence/attribution record.** The skills are described as adapted from `awesome-gamedev-agent-skills`, but there is no `LICENSE` or attribution file.
7. **Documentation is stale.** `README.md` describes "Commit 1 ... docs and templates only", and `docs/roadmap.md` marks the asset scanner and CI as `NOT STARTED`, although scanner, tests, and CI files exist. The scanner was repaired on 2026-12-05 and its tests pass locally (see section 6).
8. **CI does not validate the router or skill library.** The only workflow runs Python unit tests. It does not check skill existence, frontmatter, reference paths, or router-to-skill consistency.
9. **Flagship coverage gap.** Shadow Hunter is a third-person 3D action game, but the installed Godot set has no dedicated 3D character-controller/movement skill and no action-combat skill. The closest options are `godot-3d-essentials`, `godot-physics`, `game-ai`, `game-feel`, and `rpg`.

---

## 6. Asset scanner and automated testing status

### Scanner

`tools/asset_scanner.py` is intended to be a standard-library-only Python scanner that:

- scans `assets/incoming/` recursively without following symlinks;
- calculates SHA-256 hashes;
- identifies supported formats (GLB, GLTF, FBX, OBJ, BLEND, VRM, PNG, JPG, JPEG, WebP, WAV, OGG, MP3, FLAC, ANIM);
- checks recognizable file signatures;
- marks empty, unsupported, invalid-signature, and read-error files;
- marks duplicate files by hash;
- writes `assets/catalog/asset-catalog.json` and `reports/asset-scan-report.md`;
- refuses to scan outside `assets/incoming/`.

**Repair status (2026-12-05):** the file was malformed at 598 lines and contained an entire duplicated second copy of the implementation after `main()`. Exact defects found:

1. An orphaned `except OSError:` at line 350, outside any `try` block (invalid syntax).
2. A duplicated second implementation of every function (lines 353-598).
3. Mis-indented `scan_assets` statements: `status = "EMPTY"` at line 407 and the `elif` chain at lines 408-415 were at column 0 inside an indented function (invalid indentation).
4. A leading blank line before the `#!/usr/bin/env python3` shebang, so direct execution as `./tools/asset_scanner.py` would not select the intended interpreter.

The duplicated tail was deleted (251 lines removed), keeping the first complete implementation, which includes signature statuses and invalid-signature report counts. The shebang was moved to line 1. No scanner logic was rewritten. `python3 -m py_compile` succeeds.

### Tests

`tests/test_asset_scanner.py` contains **15 unit tests**. They cover SHA-256 calculation, asset-type identification, recursive discovery, metadata scanning, unsupported extensions, duplicate detection, report summary, original-file preservation, incoming-path validation (allow/reject), empty files, empty-file report counts, valid/invalid PNG signatures, and unsupported signature checks.

**Status:** `AUTO-PASS` (local run, not CI) — on 2026-12-05, `python3 -m unittest discover -s tests -v` ran 15 tests in 0.043s and reported `OK`. Python was 3.14.10 (Termux). No CI log exists yet. A CLI smoke run also completed and produced `assets/catalog/asset-catalog.json` and `reports/asset-scan-report.md`; the artifacts were then deleted because the incoming folders hold only `.gitkeep` placeholders.

### CI

`.github/workflows/tests.yml` exists and runs on push/PR to `main` and manual dispatch. It checks out the repo, installs Python 3.11, and runs:

```text
python -m unittest discover -s tests -v
```

**Status:** CI configuration exists, but no green CI log is stored in the repository. The import blocker is fixed and the tests pass locally; the workflow still needs an observed green run.

### Reports and assets

- `reports/` contains only the prior audit and the OpenCode limit-test note; no asset-scan report or CI log.
- `assets/incoming/`, `assets/library/`, and `assets/catalog/` contain only `.gitkeep` files. Nothing has been scanned or catalogued.

---

## 7. Shadow Hunter project status

`projects/shadow-hunter/README.md` describes an original 3D mobile action-adventure RPG with dungeon progression and E-to-S hunter ranks, built in Godot 4.x/GDScript for Android.

**Target first playable demo (per the README):** third-person player; camera and mobile joystick; jump and dodge; dagger combat; health and damage; enemy AI and health; XP and levelling; E-to-S ranks; one dungeon; one boss; Android test build.

**Actual status:** workspace only. There is no `project.godot`, no scenes, no scripts, no stages, no assets, and no build. `projects/shadow-hunter/docs/stages/` is empty except `.gitkeep`. The project README itself says "workspace created. No Godot project yet."

---

## 8. Completed work

Verified as present:

- Foundation documentation: `README.md`, `docs/roadmap.md`, and approved decisions `0001-architecture.md` and `0002-phone-first.md`.
- Studio rules, testing policy, phone-first workflow, stage template, bug-report template, and approval log.
- 11 studio agent role cards.
- 23 installed skills with supporting references/scripts, including 11 Godot skills, 10 shared disciplines, 1 genre, and 1 workflow.
- Router skill plus its three reference files.
- Asset scanner v0.1.0 source, repaired 2026-12-05; `py_compile` passes and all 15 unit tests pass locally.
- 15-test unit suite (passes locally: 15/15) and a GitHub Actions workflow (written, but not verified green in CI).
- Asset library folder structure and `.gitkeep` placeholders.
- Prior repository audit and OpenCode capability note in `reports/` (untracked).
- `.gitignore` covering Godot artifacts, Android signing files, secrets, and OS files.

Do **not** interpret "completed" here as "tested". The scanner and CI are written but not passing; the game does not exist.

---

## 9. Remaining work

Priority order:

1. ~~**Fix the asset scanner** by removing the duplicated malformed block after `main()` and restoring a single valid implementation.~~ **Done 2026-12-05:** duplicate tail removed, `py_compile` passes, and 15/15 tests pass locally. Still outstanding: an observed green CI run.
2. **Generate and inspect a real asset scan** once assets exist; verify the catalog and report output.
3. **Reconcile documentation with reality:** update `README.md`, `docs/roadmap.md`, and `assets/README.md` statuses after evidence exists.
4. **Register the router and skills with the harness:** add an `AGENTS.md` and/or OpenCode configuration that instructs sessions to read `router/SKILL.md`, discover `skills/**`, and load only relevant skills.
5. **Reconcile the router catalog with installed skills:** either prune unsupported engines/skills or add the missing skills. At minimum, add `godot-gdscript-headless-testing` (referenced 11 times) and a Godot 3D character-controller/action-combat path for Shadow Hunter.
6. **Add `docs/VERSION-SUPPORT.md`** or remove the dangling references to it.
7. **Add a licence/attribution record** for the adapted skill library.
8. **Add CI validation** for skill frontmatter, referenced paths, router-to-skill existence, and dangling cross-references.
9. **Create the actual Godot project** at `projects/shadow-hunter/project.godot`, then add a headless import/script check to CI.
10. **Build Shadow Hunter in stages**, one feature per stage, following the stage template and approval gate.
11. **Wire studio agents into the harness** or document an explicit "load this role card" convention.
12. **Add the Android build pipeline** via GitHub Actions, keeping signing secrets in GitHub Secrets.
13. **Complete roadmap step 0:** record the Godot 4 Android editor capabilities on the Director's actual phone. Currently `NOT STARTED`/`NOT TESTED`.

---

## 10. Known bugs and limitations

- **Scanner syntax bug (fixed 2026-12-05):** `tools/asset_scanner.py` had a duplicated, malformed second implementation after `main()`, including an orphaned `except OSError:`, mis-indented `scan_assets` logic, and a leading blank line before the shebang. Repaired by deleting the duplicate tail; `py_compile` passes and 15/15 tests pass locally.
- **Local Python now available:** Python 3.14.10 was installed via Termux `pkg install -y python` on 2026-12-05, so the suite was executed locally. CI has still not been observed.
- **No green CI evidence:** the workflow exists but no successful run/log is stored.
- **No Godot project:** `project.godot` is absent, so engine detection, pinned-version checks, and headless Godot checks cannot run on the flagship project.
- **No game code:** no scenes, scripts, stages, dungeon, boss, UI, or Android build exist.
- **No assets:** asset folders are empty except `.gitkeep`; no catalog or scan report exists.
- **Router/catalog mismatch:** many skills named by the router are absent; existing skills point to missing skills.
- **No harness registration:** the router, skills, and studio agents are not automatically discoverable by OpenCode from this repo alone.
- **Agents are prose only:** they cannot be invoked as OpenCode agents/subagents and cannot run Godot or device tests.
- **Stale status docs:** README/roadmap/asset README do not match the scanner, tests, and CI files that exist.
- **Missing version-support doc and licence/attribution.**
- **CI scope is narrow:** only Python unit tests; no router/skill validation and no Godot checks.
- **Platform limits:** AI cannot run Godot, export APKs, or play the game; real `ENGINE`/`DEVICE` testing requires the Director.
- **Untracked files:** `GGS_STATE.md`, `opencode-install.sh`, and both reports are untracked; the scanner repair is also uncommitted. They are not part of the committed baseline.

---

## 11. Development rules and testing requirements

From `studio/rules.md` and `studio/testing-policy.md`:

### Rules

1. Never overwrite the Director's assets. Originals stay untouched in `assets/incoming/`.
2. Never expose API keys, keystores, or credentials. Use GitHub Secrets.
3. No unlicensed third-party assets; record a licence for every non-original asset.
4. Keep every feature modular.
5. Document important decisions in `docs/decisions/`.
6. Use Git checkpoints: one branch per stage, tag on approval.
7. Never pass a major approval gate without the Director's explicit approval.
8. Working and testable beats impressive documentation.
9. Never claim agents run in the background. They run only when invoked.
10. State technical limitations honestly.
11. Never develop a whole game in one operation. Every stage follows PLAN, BUILD, INTEGRATE, TEST, REPORT BUGS, FIX, RETEST, APPROVAL.
12. AI-written code is not "done". A feature is done only when real tests meet its acceptance criteria and the Director approves.

### Testing labels

| Label | Meaning | Counts as tested? |
|---|---|---|
| `AUTO` | Automated script/CI/linter/asset scan with attached log | Yes, only for what it covers |
| `ENGINE` | Human ran it in the Godot editor or on the phone | Yes, only for what was observed |
| `DEVICE` | Human ran an installed Android build on a physical phone | Yes, only for what was observed |
| `AI-REVIEW` | AI read code/design and gave an opinion | **No** |

### Statuses and evidence

- Default: `NOT TESTED`.
- Pass values require evidence: a CI log or the Director's own report.
- `AUTO-PASS`/`AUTO-FAIL` require a CI log link or pasted output.
- `ENGINE-PASS`/`ENGINE-FAIL` require the Director's confirmation and what was checked.
- `DEVICE-PASS`/`DEVICE-FAIL` require the Director's confirmation, device model, and build id.
- `REVIEWED (AI)` is opinion only.
- If something could not be run, write `NOT TESTED` with the reason.
- Never assume "builds successfully" without a CI log or Director report.
- Fixes require a retest, and affected earlier tests must be rerun for regression.

Report line format:

```text
[LABEL] [STATUS] what was checked | evidence | date
```

---

## 12. Recommended next development task

**Get CI green, then run a real asset scan.**

The scanner repair is done locally (2026-12-05): the duplicate malformed block is removed, `py_compile` passes, and 15/15 tests pass. Remaining acceptance criteria:

1. Observe a green CI run of `.github/workflows/tests.yml` and record the log link/output.
2. Only then update `docs/roadmap.md`, `README.md`, and `assets/README.md` statuses; mark the scanner `AUTO-PASS` with evidence, not before.
3. Add real assets and inspect the generated catalog/report for correctness.
4. Do not commit or push unless the Director explicitly asks.

After that, the next major step is creating `projects/shadow-hunter/project.godot` and a headless Godot check in CI.

---

## 13. Future-session instructions

Every new OpenCode session working in this repository should:

1. **Read `GGS_STATE.md` first.** Treat it as the starting point for project context.
2. **Read only the relevant skills and references for the assigned task.** Use `router/SKILL.md` to choose the minimal set; do not bulk-load all skills or every reference.
3. **Inspect additional files only when necessary.** Prefer targeted reads/greps over rescanning the whole repository.
4. **Update `GGS_STATE.md` after completing significant work.** Record what changed, what was verified, what failed, and what remains. Keep status labels honest.
5. **Prefer evidence over claims.** Do not mark anything tested or complete without a CI log or the Director's report. If a claim cannot be verified, say so.
6. **Respect the rules.** Do not modify the Director's original assets, do not expose secrets, do not bypass approval gates, and do not claim background execution.
7. **If this file conflicts with the actual repository, trust the files but update this document.** Stale documentation is itself a known issue.
8. **Do not commit or push unless explicitly instructed.**
