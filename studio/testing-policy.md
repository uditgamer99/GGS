# Testing Policy: what "tested" means

Three different things must never be confused. Every report line carries exactly one label.

| Label | What it is | Who/what does it | Counts as tested? |
|---|---|---|---|
| `AUTO` | Automated checks: headless Godot script/import check, unit tests, linters, file/asset scans, CI | GitHub Actions or a script. Log is attached | Yes, for what the check covers only |
| `ENGINE` | A human ran the project in the Godot editor or on the phone and observed behaviour | Studio Director | Yes, for what was observed |
| `DEVICE` | A human ran an installed Android build on a physical phone | Studio Director | Yes, for what was observed |
| `AI-REVIEW` | An AI read the code or design and gave an opinion | AI session | **No. It is never a test** |

## Status values
- `NOT TESTED` (default for everything)
- `AUTO-PASS` / `AUTO-FAIL` (needs CI log link or pasted output)
- `ENGINE-PASS` / `ENGINE-FAIL` (needs Director's confirmation and what was checked)
- `DEVICE-PASS` / `DEVICE-FAIL` (needs Director's confirmation, device model, build id)
- `REVIEWED (AI)` (opinion only)

## Rules
- A status may only be set to a PASS value with evidence: a CI log, or the Director's own report.
- If something could not be run, the status is `NOT TESTED`, with the reason written next to it.
- "Builds successfully" requires a CI log or the Director's report of a successful export. Never assume.
- A feature with only `AI-REVIEW` is not complete.
- Fixes must be followed by a retest, and affected earlier tests must be rerun (regression).

## Report line format
`[LABEL] [STATUS] what was checked | evidence | date`
Example: `[AUTO] [NOT TESTED] headless project load | CI not set up yet | 2026-12-04`
