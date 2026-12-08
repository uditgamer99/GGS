#!/usr/bin/env python3
"""Run a repository-local ``git diff`` without unsafe options.

This wrapper exists for GGS agents whose shell permission allows only this
script, not arbitrary ``git diff`` arguments. It rejects options that can read
files outside the repository (``--no-index``, ``-O``), write files
(``--output``), or execute external diff helpers (``--ext-diff``,
``--textconv``, ``--submodule=diff``). It always forces ``--no-ext-diff``,
``--no-textconv``, and short submodule diffs.

Only the standard library is used so the wrapper works with the same Python
that runs the GGS unit tests.
"""

from __future__ import annotations

import os
import subprocess
import sys
from collections.abc import Sequence

PROGRAM = "safe_git_diff.py"

# Long options that git diff must never receive from an agent.
DENIED_LONG_OPTIONS = frozenset(
    {
        "--no-index",  # reads arbitrary files outside the repository
        "--output",  # writes the diff to an arbitrary file
        "--ext-diff",  # runs an external diff program
        "--textconv",  # runs text-conversion filters
        "--order-file",  # reads an arbitrary reorder file
    }
)

# Options whose value can enable external helpers or arbitrary output.
DENIED_LONG_OPTION_VALUES = frozenset(
    {
        "--submodule=diff",  # may run diffs inside submodules
    }
)

# Short options whose argument is not an option, so a following ``O`` belongs
# to their value. This prevents false positives such as ``-pSO`` (pickaxe for
# the letter "O") while still catching ``-pOorder.txt`` (-O order file).
SHORT_OPTIONS_WITH_ARGUMENT = frozenset({"S", "G", "I", "L", "X"})


def _short_option_is_unsafe(argument: str) -> bool:
    """Return True when a single-dash token uses the -O order-file option."""

    for character in argument[1:]:
        if character in SHORT_OPTIONS_WITH_ARGUMENT:
            return False
        if character == "O":
            return True
    return False


def find_forbidden_argument(arguments: Sequence[str]) -> str | None:
    """Return the first unsafe argument, or None when all arguments are safe.

    Options after ``--`` are pathspecs, not options, so parsing stops there.
    """

    for argument in arguments:
        if argument == "--":
            break
        if argument in DENIED_LONG_OPTION_VALUES:
            return argument
        if argument.startswith("--"):
            option = argument.split("=", 1)[0]
            if option in DENIED_LONG_OPTIONS:
                return argument
            continue
        if argument.startswith("-") and _short_option_is_unsafe(argument):
            return argument
    return None


def build_command(arguments: Sequence[str]) -> list[str]:
    """Build the fixed ``git diff`` command with safety flags forced on."""

    return [
        "git",
        "--no-pager",
        "-c",
        f"diff.orderFile={os.devnull}",
        "-c",
        "diff.submodule=short",
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        *arguments,
    ]


def build_env() -> dict[str, str]:
    """Copy the environment without variables that can change diff behaviour."""

    env = os.environ.copy()
    env["GIT_PAGER"] = "cat"
    env["PAGER"] = "cat"

    for key in list(env):
        if key in {"GIT_CONFIG", "GIT_CONFIG_COUNT", "GIT_CONFIG_PARAMETERS"}:
            env.pop(key, None)
        elif key.startswith("GIT_CONFIG_KEY_") or key.startswith(
            "GIT_CONFIG_VALUE_"
        ):
            env.pop(key, None)
        elif key == "GIT_EXTERNAL_DIFF":
            env.pop(key, None)

    return env


def main(argv: Sequence[str] | None = None) -> int:
    """Run git diff, returning git's exit code or 2 for a rejected argument."""

    arguments = list(sys.argv[1:] if argv is None else argv)
    forbidden = find_forbidden_argument(arguments)
    if forbidden is not None:
        print(
            f"{PROGRAM}: refusing unsafe git diff argument: {forbidden}",
            file=sys.stderr,
        )
        return 2

    try:
        result = subprocess.run(
            build_command(arguments),
            env=build_env(),
            check=False,
        )
    except FileNotFoundError:
        print(f"{PROGRAM}: git executable not found", file=sys.stderr)
        return 127
    except OSError as error:
        print(f"{PROGRAM}: could not run git: {error}", file=sys.stderr)
        return 126

    return result.returncode


if __name__ == "__main__":
    raise SystemExit(main())
