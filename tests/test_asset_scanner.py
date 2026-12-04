import hashlib
import importlib.util
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch


SCANNER_PATH = (
    Path(__file__).resolve().parents[1]
    / "tools"
    / "asset_scanner.py"
)

SPEC = importlib.util.spec_from_file_location(
    "asset_scanner", SCANNER_PATH
)
scanner = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(scanner)


class TestAssetScanner(unittest.TestCase):

    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.root = Path(self.temp_dir.name)

        self.project_root_patch = patch.object(
            scanner, "PROJECT_ROOT", self.root
        )
        self.project_root_patch.start()
        self.addCleanup(self.project_root_patch.stop)

    def tearDown(self):
        self.temp_dir.cleanup()

    def create_file(self, name, content=b"test asset"):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content)
        return path

    def test_sha256_calculation(self):
        path = self.create_file("sample.png", b"hello")
        expected = hashlib.sha256(b"hello").hexdigest()

        self.assertEqual(scanner.sha256_file(path), expected)

    def test_asset_type_identification(self):
        self.assertEqual(
            scanner.ASSET_TYPES[".glb"], "3D model"
        )
        self.assertEqual(
            scanner.ASSET_TYPES[".png"], "Texture / image"
        )
        self.assertEqual(
            scanner.ASSET_TYPES[".wav"], "Audio"
        )

    def test_discovers_nested_files(self):
        self.create_file("models/hero.glb")
        self.create_file("textures/hero.png")

        found = list(scanner.discover_files(self.root))
        names = {path.name for path in found}

        self.assertEqual(names, {"hero.glb", "hero.png"})

    def test_scans_file_metadata(self):
        self.create_file(
            "models/hero.glb",
            b"glTF" + b"\x00" * 8
        )

        assets = scanner.scan_assets(self.root)

        self.assertEqual(len(assets), 1)
        self.assertEqual(assets[0]["filename"], "hero.glb")
        self.assertEqual(assets[0]["type"], "3D model")
        self.assertEqual(assets[0]["size_bytes"], 12)
        self.assertEqual(assets[0]["status"], "IDENTIFIED")
        self.assertEqual(
            assets[0]["signature_status"], "VALID"
        )

    def test_unknown_extension_is_unsupported(self):
        self.create_file("notes.xyz")

        assets = scanner.scan_assets(self.root)

        self.assertEqual(assets[0]["type"], "Unknown")
        self.assertEqual(assets[0]["status"], "UNSUPPORTED")

    def test_detects_duplicate_files(self):
        self.create_file("models/hero.glb", b"same content")
        self.create_file("backup/hero-copy.glb", b"same content")
        self.create_file("models/enemy.glb", b"different content")

        assets = scanner.scan_assets(self.root)
        duplicate_count = scanner.mark_duplicates(assets)

        self.assertEqual(duplicate_count, 2)

        duplicates = [
            asset for asset in assets if asset["duplicate"]
        ]

        self.assertEqual(len(duplicates), 2)
        self.assertEqual(
            duplicates[0]["duplicate_group"],
            duplicates[1]["duplicate_group"],
        )

    def test_report_contains_summary(self):
        self.create_file(
            "models/hero.glb",
            b"glTF" + b"\x00" * 8
        )

        assets = scanner.scan_assets(self.root)
        duplicate_count = scanner.mark_duplicates(assets)

        report = scanner.build_report(
            assets,
            "2026-12-04T00:00:00+00:00",
            duplicate_count
        )

        self.assertIn("# GGS Asset Scan Report", report)
        self.assertIn("hero.glb", report)
        self.assertIn("Files found: 1", report)

    def test_original_files_are_not_modified(self):
        path = self.create_file(
            "models/hero.glb", b"original data"
        )
        original_hash = hashlib.sha256(
            path.read_bytes()
        ).hexdigest()

        scanner.scan_assets(self.root)

        new_hash = hashlib.sha256(
            path.read_bytes()
        ).hexdigest()

        self.assertEqual(original_hash, new_hash)

    def test_allows_incoming_folder(self):
        allowed_root = self.root / "assets" / "incoming"
        allowed_root.mkdir(parents=True)

        with patch.object(scanner, "INCOMING_DIR", allowed_root):
            result = scanner.validate_incoming_path(allowed_root)

        self.assertEqual(result, allowed_root.resolve())

    def test_rejects_folder_outside_incoming(self):
        allowed_root = self.root / "assets" / "incoming"
        forbidden_root = self.root / "tools"

        allowed_root.mkdir(parents=True)
        forbidden_root.mkdir(parents=True)

        with patch.object(scanner, "INCOMING_DIR", allowed_root):
            with self.assertRaises(ValueError):
                scanner.validate_incoming_path(forbidden_root)

    def test_empty_file_is_flagged(self):
        self.create_file("models/empty.glb", b"")

        assets = scanner.scan_assets(self.root)

        self.assertEqual(assets[0]["status"], "EMPTY")
        self.assertEqual(assets[0]["size_bytes"], 0)

    def test_report_counts_empty_files(self):
        self.create_file("models/empty.glb", b"")

        assets = scanner.scan_assets(self.root)
        duplicate_count = scanner.mark_duplicates(assets)

        report = scanner.build_report(
            assets,
            "2026-12-04T00:00:00+00:00",
            duplicate_count
        )

        self.assertIn("- Empty files: 1", report)

    def test_valid_png_signature(self):
        self.create_file(
            "textures/test.png",
            b"\x89PNG\r\n\x1a\n" + b"\x00" * 8
        )

        assets = scanner.scan_assets(self.root)

        self.assertEqual(
            assets[0]["signature_status"], "VALID"
        )
        self.assertEqual(assets[0]["status"], "IDENTIFIED")

    def test_invalid_png_signature(self):
        self.create_file(
            "textures/fake.png",
            b"This is not a PNG file"
        )

        assets = scanner.scan_assets(self.root)

        self.assertEqual(
            assets[0]["signature_status"],
            "SIGNATURE_MISMATCH"
        )
        self.assertEqual(
            assets[0]["status"], "INVALID_SIGNATURE"
        )

    def test_unsupported_signature_check(self):
        self.create_file(
            "models/hero.obj",
            b"v 0.0 0.0 0.0"
        )

        assets = scanner.scan_assets(self.root)

        self.assertEqual(
            assets[0]["signature_status"], "NOT_CHECKED"
        )


if __name__ == "__main__":
    unittest.main()
