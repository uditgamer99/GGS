# Asset Library

Originals are **never modified or deleted**.

- `incoming/`: drop raw files here (by type subfolder). Untouched originals.
- `library/`: organised, approved, import-ready copies, by category.
- `catalog/`: catalogue entries (one `.json` or `.md` per asset): format, source, licence, issues, status.

Supported: GLB, GLTF, FBX, OBJ, BLEND, VRM (where feasible), PNG, JPG, WAV, OGG. Godot imports GLB/GLTF best. FBX, BLEND and VRM may need conversion or extra setup, so the Director approves any conversion first.

Catalog statuses: `NEW`, `INSPECTED`, `NEEDS-APPROVAL`, `READY`, `IMPORTED`, `REJECTED`.

Note: GitHub rejects files over 100 MB and large binary repos get slow. Large assets may need Git LFS (decision to be recorded later).

Scanning is automated from Commit 2 onward. Until then nothing is scanned.
