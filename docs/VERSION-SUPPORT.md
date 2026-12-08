# Version support

This file records only version facts that are verifiable in this repository. It is the
catalog-wide baseline referenced by `router/SKILL.md` §1 and
`router/references/engine-detection.md`. It does not claim that any version was built, imported
or tested here.

## Installed GGS support

| Stack | Baseline | Evidence |
|-------|----------|----------|
| Godot | **4.7** | All 11 installed Godot skills state "Godot 4.7" in their own text (`skills/godot/*/SKILL.md`). |

Where an installed Godot skill states a patch level, it cites **4.7.2-stable** (released
2026-08-18) as the current stable release at the skill's 2026-11-30 verification. Five of the
eleven Godot skills also note that 4.8 was at release candidate at that time. That note is not a
GGS support claim; the installed baseline remains Godot 4.7.

GGS has no installed Unity, Unreal, Ebitengine, Bevy, Phaser, PixiJS, three.js, Defold, LÖVE,
pygame or Roblox skill. The version targets shown for those engines in
`router/references/routing-table.md` belong to the upstream catalog and are **not installed GGS
support**. Do not present them as tested or available here.

## Existing projects: project metadata wins

For an existing project, the version pinned by the project is authoritative over this baseline.

1. Read the version source before using version-sensitive APIs:
   - Godot: feature tags in `project.godot`, then the project's documented toolchain or
     `godot --version` when available.
   - Other stacks: the lockfile, project version file or build metadata named in
     `router/references/engine-detection.md`.
2. Keep the detected version unless the user explicitly requests migration.
3. Do not use APIs added after the pinned version. If the pinned version is newer than the
   baseline, read that engine's official release notes or migration guide and check named APIs
   against the newer documentation before relying on them.

## New projects and absent metadata

For a new project with no pinned version, use the baseline of the installed engine skill. In GGS
that means **Godot 4.7**. A new project has no `project.godot` yet; its absence does not prevent
choosing Godot.

## Check status

- Godot skill text and baseline: verified by reading the 11 installed `SKILL.md` files
  (2026-12-05).
- Godot engine behaviour with this baseline: **NOT TESTED** in this repository. No Godot project
  exists, and no engine or device test was run.
- Non-Godot engine versions: upstream catalog reference only, **not installed GGS support**.
