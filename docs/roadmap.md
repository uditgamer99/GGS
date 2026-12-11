# Roadmap (each step ends at an approval gate)

Status words mean what they say: nothing is built or tested unless marked with evidence.

## Game delivery

0. **Phone environment check.** Godot 4 Android capabilities recorded. NOT STARTED.
1. **Foundation skeleton.** Docs, templates, asset folders. COMPLETE (historical).
2. **Asset scanner** (Python script plus GitHub Action), catalogue output. COMPLETE for the scanner and its 15-test suite; generated catalogue artifacts are not committed because no real assets exist yet.
3. **Godot project in `projects/shadow-hunter/` and headless check in CI.** NOT STARTED.
4. **Shadow Hunter stages, one feature each:** player and camera, mobile joystick, jump and dodge, dagger combat, health and damage, enemy AI and health, XP and levelling, E-to-S ranks, dungeon, boss. NOT STARTED.
5. **Android build pipeline via GitHub Actions;** signing secrets stay in GitHub Secrets. NOT STARTED.

## Studio runtime delivery (2026-12-10)

6. **Secure multi-agent runtime.** COMPLETE and executed:
   - 11 runtime agent definitions with permissions, tools, handoffs and failure behaviour.
   - Default-deny policy (global ceiling ∩ agent allowlist), path guard, protected resources, shell-free command runner.
   - Approval manager with non-interactive rejection, no self-approval and Director-only decisions.
   - Provider abstraction: OpenAI-compatible, Anthropic, Google, mock, fallback chain.
   - Nine-stage workflow engine with plan validation, dependency ordering, file locks, quality gate, bounded fix/retest, evidence reports.
   - CLI (`init`, `inspect`, `agents`, `skills`, `run`, `resume`, `status`, `tasks`, `approvals`, `approve`, `reject`, `report`, `serve`, `demo`).
   - Local dashboard/API with bearer-token authentication.
   - 48 Node tests passing, strict TypeScript clean, 15 preserved Python tests passing.
   - The existing scanner, skills, router, studio rules and role cards are untouched.

7. **Real hosted-model validation.** NOT STARTED. The runtime supports hosted providers, but no hosted-model workflow has been executed with real keys in this repository, so model quality and cost remain unverified.

8. **Engine/device validation of agent output.** NOT STARTED. Unit tests and workflow evidence do not prove Godot or Android behaviour. This requires the Director's engine and device runs.

9. **Commit, push and release.** REQUIRES DIRECTOR APPROVAL. No commit or push was performed as part of the runtime build.

## Approval gates

- Agents never approve their own work; the Studio Director is the only approver.
- A workflow ends at `AWAITING_APPROVAL` in non-interactive runs.
- Reports separate `AUTO` evidence, `AI-REVIEW` opinion and untested areas.
