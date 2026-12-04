# 0001: Architecture

- Status: Approved by Director (2026-12-04)
- Studio layer (`studio/`, `assets/`, `docs/`) is engine-independent. Engine-specific work lives under `projects/<game>/`.
- First engine: Godot 4.x with GDScript. Engine and AI-provider specifics stay behind thin adapters so others can be added later.
- Agents are role instructions invoked on demand, not running services.
- Each stage: its own branch, labelled tests, approval before merge.
