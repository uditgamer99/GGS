#!/usr/bin/env python3
"""
GGS Asset Scanner
Scans assets/incoming without modifying original files.
Uses only the Python standard library.
"""

import argparse
import hashlib
import json
import os
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path


PROJECT_ROOT = Path(__file__).resolve().parent.parent
INCOMING_DIR = PROJECT_ROOT / "assets" / "incoming"
CATALOG_DIR = PROJECT_ROOT / "assets" / "catalog"
REPORT_DIR = PROJECT_ROOT / "reports"

CATALOG_FILE = CATALOG_DIR / "asset-catalog.json"
REPORT_FILE = REPORT_DIR / "asset-scan-report.md"

ASSET_TYPES = {
    ".glb": "3D model",
    ".gltf": "3D model",
    ".fbx": "3D model",
    ".obj": "3D model",
    ".blend": "3D project",
    ".vrm": "3D character",
    ".png": "Texture / image",
    ".jpg": "Texture / image",
    ".jpeg": "Texture / image",
    ".webp": "Texture / image",
    ".wav": "Audio",
    ".ogg": "Audio",
    ".mp3": "Audio",
    ".flac": "Audio",
    ".anim": "Animation",
}

CHUNK_SIZE = 1024 * 1024


def sha256_file(path):
    """Calculate a file's SHA-256 hash without loading it all into memory."""
    digest = hashlib.sha256()

    with path.open("rb") as file:
        while True:
            chunk = file.read(CHUNK_SIZE)
            if not chunk:
                break
            digest.update(chunk)

    return digest.hexdigest()


def discover_files(root):
    """Find regular files without following symbolic links."""
    for current_root, directories, filenames in os.walk(
        root, followlinks=False
    ):
        current_path = Path(current_root)

        directories[:] = sorted(
            name for name in directories
            if not (current_path / name).is_symlink()
        )

        for filename in sorted(filenames):
            path = current_path / filename

            if path.is_symlink():
                continue

            if path.is_file():
                yield path


def scan_assets(root):
    """Collect metadata and hashes for incoming assets."""
    assets = []

    for path in discover_files(root):
        try:
            file_hash = sha256_file(path)
            file_size = path.stat().st_size

            extension = path.suffix.lower()
            asset_type = ASSET_TYPES.get(extension, "Unknown")

            if file_size == 0:
                status = "EMPTY"
            elif asset_type == "Unknown":
                status = "UNSUPPORTED"
            else:
                status = "IDENTIFIED"

            assets.append({
                "path": path.relative_to(PROJECT_ROOT).as_posix(),
                "filename": path.name,
                "extension": extension or "none",
                "type": asset_type,
                "size_bytes": file_size,
                "sha256": file_hash,
                "status": status,
            })

        except (OSError, ValueError) as error:
            assets.append({
                "path": path.relative_to(PROJECT_ROOT).as_posix(),
                "filename": path.name,
                "extension": path.suffix.lower() or "none",
                "type": "Unknown",
                "size_bytes": None,
                "sha256": None,
                "status": "READ_ERROR",
                "warning": str(error),
            })

    return assets


def mark_duplicates(assets):
    """Mark files that have identical SHA-256 hashes."""
    groups = defaultdict(list)

    for asset in assets:
        file_hash = asset.get("sha256")
        if file_hash:
            groups[file_hash].append(asset)

    duplicate_count = 0

    for file_hash, group in groups.items():
        if len(group) > 1:
            duplicate_count += len(group)

            for asset in group:
                asset["duplicate"] = True
                asset["duplicate_group"] = file_hash[:12]
        else:
            group[0]["duplicate"] = False
            group[0]["duplicate_group"] = None

    return duplicate_count


def build_report(assets, scanned_at, duplicate_count):
    """Create a readable Markdown scan report."""
    identified = sum(
        asset["status"] == "IDENTIFIED" for asset in assets
    )
    unsupported = sum(
        asset["status"] == "UNSUPPORTED" for asset in assets
    )
    empty = sum(
        asset["status"] == "EMPTY" for asset in assets
    )
    errors = sum(
        asset["status"] == "READ_ERROR" for asset in assets
    )

    lines = [
        "# GGS Asset Scan Report",
        "",
        f"- Scan time: {scanned_at}",
        f"- Files found: {len(assets)}",
        f"- Identified files: {identified}",
        f"- Unsupported files: {unsupported}",
        f"- Empty files: {empty}",
        f"- Read errors: {errors}",
        f"- Files in duplicate groups: {duplicate_count}",
        "",
        "## Scanned assets",
        "",
        "| File | Type | Size (bytes) | Status | Duplicate |",
        "|---|---|---:|---|---|",
    ]

    for asset in assets:
        filename = asset["path"].replace("|", "\\|")
        size = asset.get("size_bytes")
        size_text = str(size) if size is not None else "Unknown"
        duplicate = "Yes" if asset.get("duplicate") else "No"

        lines.append(
            f"| {filename} | {asset['type']} | "
            f"{size_text} | {asset['status']} | {duplicate} |"
        )

    if not assets:
        lines.append("| No files found | - | - | - | - |")

    lines.extend([
        "",
        "## Important limitations",
        "",
        "- This scan checks file metadata and hashes only.",
        "- It does not prove that a model imports correctly in Godot.",
        "- Rigging, materials, textures and animations need further testing.",
        "- Original files are never intentionally modified or deleted.",
        "",
    ])

    return "\n".join(lines)


def validate_incoming_path(path):
    """Allow scanning only inside assets/incoming."""
    allowed_root = INCOMING_DIR.resolve()
    root = path.resolve()

    if not root.is_relative_to(allowed_root):
        raise ValueError(
            "Scanning is restricted to assets/incoming."
        )

    if not root.is_dir():
        raise FileNotFoundError(
            f"Incoming folder not found: {root}"
        )

    return root


def main():
    parser = argparse.ArgumentParser(
        description="Scan GGS incoming assets safely."
    )
    parser.add_argument(
        "--incoming",
        type=Path,
        default=INCOMING_DIR,
        help="Incoming asset folder",
    )
    args = parser.parse_args()

    try:
        root = validate_incoming_path(args.incoming)
    except (ValueError, FileNotFoundError) as error:
        parser.error(str(error))

    project_root = PROJECT_ROOT.resolve()

    scanned_at = datetime.now(timezone.utc).isoformat()

    assets = scan_assets(root)
    duplicate_count = mark_duplicates(assets)

    catalog = {
        "scanner": "GGS Asset Scanner",
        "version": "0.1.0",
        "scanned_at": scanned_at,
        "source": root.relative_to(project_root).as_posix(),
        "total_files": len(assets),
        "duplicate_files": duplicate_count,
        "assets": assets,
    }

    CATALOG_DIR.mkdir(parents=True, exist_ok=True)
    REPORT_DIR.mkdir(parents=True, exist_ok=True)

    CATALOG_FILE.write_text(
        json.dumps(catalog, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )

    report = build_report(assets, scanned_at, duplicate_count)
    REPORT_FILE.write_text(report, encoding="utf-8")

    print("GGS Asset Scanner completed.")
    print(f"Files scanned: {len(assets)}")
    print(f"Duplicate files: {duplicate_count}")
    print(f"Catalogue: {CATALOG_FILE.relative_to(PROJECT_ROOT)}")
    print(f"Report: {REPORT_FILE.relative_to(PROJECT_ROOT)}")


if __name__ == "__main__":
    main()
