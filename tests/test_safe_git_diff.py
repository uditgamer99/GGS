import importlib.util
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
WRAPPER_PATH = ROOT / "tools" / "safe_git_diff.py"

SPEC = importlib.util.spec_from_file_location(
    "safe_git_diff", WRAPPER_PATH
)
wrapper = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(wrapper)


class TestArgumentPolicy(unittest.TestCase):

    def test_allows_ordinary_diff_arguments(self):
        safe_argument_lists = [
            [],
            ["--stat"],
            ["--cached"],
            ["HEAD"],
            ["HEAD~1..HEAD"],
            ["--", "tools/safe_git_diff.py"],
            ["--no-ext-diff"],
            ["--no-textconv"],
            ["--text"],
            ["--output-indicator-new", ">"],
            ["--submodule"],
            ["--submodule=log"],
            ["--submodule=short"],
            ["-p"],
            ["-M10"],
            ["-SO"],  # -S with the value "O", not -O
            ["-pSO"],  # clustered -p -S O
        ]

        for arguments in safe_argument_lists:
            with self.subTest(arguments=arguments):
                self.assertIsNone(
                    wrapper.find_forbidden_argument(arguments)
                )

    def test_rejects_arbitrary_read_write_and_external_options(self):
        unsafe_argument_lists = [
            ["--no-index", "a", "b"],
            ["--no-index=/tmp/outside", "a"],
            ["--output", "out.diff"],
            ["--output=out.diff"],
            ["--ext-diff"],
            ["--ext-diff=yes"],
            ["--textconv"],
            ["--textconv=false"],
            ["--submodule=diff"],
            ["-O", "order.txt"],
            ["-Oorder.txt"],
            ["-pOorder.txt"],
            ["-M10Oorder.txt"],
        ]

        for arguments in unsafe_argument_lists:
            with self.subTest(arguments=arguments):
                self.assertIsNotNone(
                    wrapper.find_forbidden_argument(arguments)
                )

    def test_options_after_double_dash_are_pathspecs(self):
        self.assertIsNone(
            wrapper.find_forbidden_argument(
                ["--", "--output=/tmp/not-an-option"]
            )
        )

    def test_command_forces_safety_flags(self):
        command = wrapper.build_command(["--stat"])

        self.assertIn("--no-ext-diff", command)
        self.assertIn("--no-textconv", command)
        self.assertIn("diff.submodule=short", command)
        self.assertEqual(command[-1], "--stat")


class TestSafeGitDiffCli(unittest.TestCase):

    def setUp(self):
        if os.name == "nt":
            self.skipTest("shell-script fixtures are POSIX-only")

        self.temp_dir = tempfile.TemporaryDirectory()
        self.root = Path(self.temp_dir.name)

        self.env = os.environ.copy()
        self.env.update(
            {
                "GIT_CONFIG_GLOBAL": os.devnull,
                "GIT_CONFIG_NOSYSTEM": "1",
                "GIT_AUTHOR_NAME": "GGS Test",
                "GIT_AUTHOR_EMAIL": "test@example.com",
                "GIT_COMMITTER_NAME": "GGS Test",
                "GIT_COMMITTER_EMAIL": "test@example.com",
            }
        )

        self._run_git("init", "-q")
        self.tracked = self.root / "tracked.txt"
        self.tracked.write_text("one\n", encoding="utf-8")
        self._run_git("add", "tracked.txt")
        self.tracked.write_text("one\ntwo\n", encoding="utf-8")

    def tearDown(self):
        self.temp_dir.cleanup()

    def _run_git(self, *arguments):
        subprocess.run(
            ["git", *arguments],
            cwd=self.root,
            env=self.env,
            check=True,
            capture_output=True,
            text=True,
        )

    def _run_wrapper(self, *arguments, env=None):
        return subprocess.run(
            [sys.executable, str(WRAPPER_PATH), *arguments],
            cwd=self.root,
            env=env or self.env,
            capture_output=True,
            text=True,
        )

    def _write_executable(self, name, body):
        script = self.root / name
        script.write_text(body, encoding="utf-8")
        script.chmod(0o755)
        return script

    def test_normal_stat_diff_works(self):
        result = self._run_wrapper("--stat")

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("tracked.txt", result.stdout)

    def test_default_patch_diff_works(self):
        result = self._run_wrapper()

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("+two", result.stdout)

    def test_rejects_no_index_without_reading_files(self):
        outside = self.root / "outside.txt"
        outside.write_text("DO NOT READ\n", encoding="utf-8")

        result = self._run_wrapper(
            "--no-index", str(outside), str(outside)
        )

        self.assertEqual(result.returncode, 2)
        self.assertIn("refusing unsafe", result.stderr)
        self.assertNotIn("DO NOT READ", result.stdout)

    def test_rejects_output_and_does_not_write_the_file(self):
        target = self.root / "must-not-exist.diff"

        for arguments in (
            ("--output", str(target)),
            (f"--output={target}",),
        ):
            with self.subTest(arguments=arguments):
                result = self._run_wrapper(*arguments)

                self.assertEqual(result.returncode, 2)
                self.assertIn("refusing unsafe", result.stderr)
                self.assertFalse(target.exists())

    def test_rejects_order_file_option(self):
        order_file = self.root / "order.txt"
        order_file.write_text("tracked.txt\n", encoding="utf-8")

        result = self._run_wrapper(f"-O{order_file}")

        self.assertEqual(result.returncode, 2)
        self.assertIn("refusing unsafe", result.stderr)

    def test_rejects_submodule_diff_mode(self):
        result = self._run_wrapper("--submodule=diff")

        self.assertEqual(result.returncode, 2)
        self.assertIn("refusing unsafe", result.stderr)

    def test_forces_no_ext_diff(self):
        marker = self.root / "external-diff-ran"
        script = self._write_executable(
            "external-diff.sh",
            f"#!/bin/sh\ntouch '{marker}'\nexit 0\n",
        )
        self._run_git("config", "diff.external", str(script))

        result = self._run_wrapper()

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse(marker.exists())

    def test_removes_git_external_diff_environment(self):
        marker = self.root / "external-diff-env-ran"
        script = self._write_executable(
            "external-diff-env.sh",
            f"#!/bin/sh\ntouch '{marker}'\nexit 0\n",
        )
        env = self.env.copy()
        env["GIT_EXTERNAL_DIFF"] = str(script)

        result = self._run_wrapper(env=env)

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse(marker.exists())

    def test_forces_no_textconv(self):
        marker = self.root / "textconv-ran"
        script = self._write_executable(
            "textconv.sh",
            f"#!/bin/sh\ntouch '{marker}'\ncat \"$1\"\n",
        )
        self._run_git("config", "diff.marker.textconv", str(script))

        attributes = self.root / ".gitattributes"
        attributes.write_text("tracked.txt diff=marker\n", encoding="utf-8")
        self._run_git("add", ".gitattributes")

        result = self._run_wrapper()

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse(marker.exists())


if __name__ == "__main__":
    unittest.main()
