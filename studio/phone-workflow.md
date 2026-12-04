# Phone-first workflow

The Director currently works **only on an Android phone**, using Godot 4 for Android and GitHub through the browser or app.

## Principles
- Small stages. Each stage fits in a few files that can be reviewed on a phone screen.
- Prefer text-based files (`.gd`, `.tscn`, `.md`, `.json`) that can be pasted or uploaded easily.
- GitHub Actions does the heavy lifting (headless checks, tests, builds). The phone does viewing, approving and device testing.
- Every AI message ends with: what changed, what still needs your testing, and the approval question.

## How files get into the repo from a phone
1. Single files: GitHub web, Add file, Create new file. Typing `folder/sub/file.md` in the name box creates folders.
2. Many files: upload one `.zip` to `incoming/`, then run the **Unpack workflow** (see `docs/decisions/0002-phone-first.md`). It extracts and commits the files.
3. Assets: upload files to `assets/incoming/<type>/` via Add file, Upload files. GitHub's mobile upload takes files, not folders.

## Needs verification (Stage 0)
Capabilities of the Godot 4 Android editor (3D support, export to APK, plugin/test support) differ by version. Do not assume. Stage 0 checks them on the actual device, and the result is recorded in `docs/decisions/`.

## Approval flow
The Director approves by replying "Approved: <stage name>". The Project Manager records it in the stage file and `studio/workflow/approval-log.md`.
