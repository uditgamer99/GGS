# GGS: Good Game Studios

An AI-assisted, modular game development studio. The Studio Director (human) supplies ideas, direction and assets. AI "departments" are role instructions run **on demand** in chat sessions. They are not background processes.

First engine: Godot 4.x (GDScript), 3D, Android. First game: **Shadow Hunter** (`projects/shadow-hunter/`).

## Honest limits
- Agents only act when invoked in a session. Nothing runs by itself.
- AI cannot run Godot, build APKs or play the game inside chat. Those happen in GitHub Actions or on the Director's phone.
- Every result carries a **test label** (see `studio/testing-policy.md`). Default status is `NOT TESTED`.

## Layout
- `studio/`: rules, testing policy, phone-first workflow, agents, stage templates
- `assets/`: asset library (incoming, library, catalog). Originals are never overwritten
- `projects/`: one folder per game (`shadow-hunter/` first)
- `docs/`: roadmap and decision log
- `reports/`: test, build and review reports (created from Commit 3)

## Status
Commit 1 of the roadmap: foundation skeleton (docs and templates only, no game code). See `docs/roadmap.md`.
