# Phone-first workflow

The Director works from an Android phone, using the Godot 4 Android editor and GitHub's mobile app or website.

Principles

- Work in small stages that are easy to review on a phone.
- Prefer text-based project files (".gd", ".tscn", ".md", ".json") where practical.
- Use GitHub Actions for automated checks only after the required workflows have been added and verified. The phone remains the place for real device testing.
- Every stage must state what changed, what still needs testing, the evidence required, and whether Director approval is needed.

Adding files from a phone

1. For a single text file, use GitHub: open the repository, choose Add file, then Create new file. Include folder names in the file path.
2. For assets, use Add file → Upload files and place each file in the appropriate "assets/incoming/<type>/" folder.
3. Do not use a ZIP-unpack workflow. No such workflow is currently installed in this repository.
4. Keep original assets in "assets/incoming/". Do not overwrite or delete originals during scanning or processing.

Godot capability checks

Capabilities of the Godot Android editor can vary by version and device. Mark a capability NOT TESTED until it has been checked on the Director's actual phone and the result is recorded. Do not assume APK export, plugins, automated tests, or every desktop feature is available.

Approval flow

The Director approves a stage by replying "Approved: <stage name>". Record the approval and its evidence in the stage file and "studio/workflow/approval-log.md".
