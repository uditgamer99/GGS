"""Regression tests for the GGS OpenCode agent permission boundaries.

The tests model the documented OpenCode V2 permission semantics:

* rules are ordered and the last matching rule wins;
* ``*`` matches zero or more characters (including ``/``) and ``?`` matches
  exactly one character in a whole-value match;
* a shell pattern ending in `` *`` also matches the command without arguments;
* policies are evaluated after permissions and can only tighten access.

They do not execute OpenCode or claim that runtime enforcement was verified.
"""

import json
import re
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
AGENTS_DIR = ROOT / ".opencode" / "agents"
OPENCODE_CONFIG = ROOT / "opencode.json"

ALL_AGENTS = (
    "3d-asset-specialist.md",
    "animator.md",
    "build-and-release-engineer.md",
    "code-reviewer.md",
    "creative-director.md",
    "game-designer.md",
    "lead-programmer.md",
    "level-designer.md",
    "project-manager.md",
    "qa-engineer.md",
    "ui-ux-designer.md",
)

EXPECTED_MODES = {
    "3d-asset-specialist.md": "subagent",
    "animator.md": "subagent",
    "build-and-release-engineer.md": "subagent",
    "code-reviewer.md": "subagent",
    "creative-director.md": "all",
    "game-designer.md": "all",
    "lead-programmer.md": "primary",
    "level-designer.md": "all",
    "project-manager.md": "primary",
    "qa-engineer.md": "subagent",
    "ui-ux-designer.md": "all",
}

# Documented V2 base policy for every agent.
BASE_POLICY = [
    {"action": "*", "resource": "*", "effect": "allow"},
    {"action": "read", "resource": "*.env", "effect": "ask"},
    {"action": "read", "resource": "*.env.*", "effect": "ask"},
    {"action": "read", "resource": "*.env.example", "effect": "allow"},
]

SECRET_PATHS = (
    ".env",
    "config/.env",
    "config/nested/.env",
    "a/b/c/.env",
    ".env.local",
    "config/.env.production",
    "a/b/.env.staging",
    ".envrc",
    "config/.envrc",
    "local.properties",
    "config/local.properties",
    "a/b/local.properties",
    "signing.key",
    "config/release.keystore",
    "app.jks",
    "cert.p12",
    "cert.pfx",
    "cert.pem",
    "server.ppk",
    "apple.p8",
    "cert.crt",
    "cert.cer",
    "cert.der",
    "cert.csr",
    "secrets/keystore.txt",
    "config/secrets/token.txt",
    "secrets.json",
    "config/secrets.yaml",
    "credentials.json",
    "config/my-credentials.yaml",
    "credentials.yml",
    "service-account.json",
    "config/my_service_account.yaml",
    "id_rsa",
    "config/id_rsa",
    "id_ed25519",
    ".ssh/id_rsa",
    "config/.ssh/id_ed25519",
    "config/.npmrc",
    "config/.pypirc",
    "config/.netrc",
    "config/.git-credentials",
    "google-services.json",
    "config/GoogleService-Info.plist",
    "terraform.tfstate",
    "config/terraform.tfvars",
    "config/.terraform/terraform.tfstate",
    "client.ovpn",
    "profile.mobileprovision",
    "config/.aws/credentials",
    "config/.gcp/key.json",
    "config/.azure/accessTokens.json",
)

ENV_EXAMPLE_PATHS = (
    ".env.example",
    "config/.env.example",
    "a/b/.env.example",
)

ORDINARY_READ_PATHS = (
    "GGS_STATE.md",
    "README.md",
    "AGENTS.md",
    "opencode.json",
    "projects/shadow-hunter/README.md",
    "projects/shadow-hunter/scripts/player.gd",
    "projects/shadow-hunter/scenes/level.tscn",
    "assets/incoming/model.glb",
    "assets/library/model.glb",
    "assets/catalog/model.json",
    "reports/test.md",
    "tests/test_agent_permissions.py",
    "tools/safe_git_diff.py",
    "router/SKILL.md",
    "skills/godot/godot-gdscript/SKILL.md",
    "studio/agents/qa-engineer.md",
    "docs/decisions/0001-architecture.md",
    ".github/workflows/tests.yml",
)

EXPECTED_SHELL_ALLOWS = {
    "3d-asset-specialist.md": {"python3 tools/asset_scanner.py"},
    "animator.md": set(),
    "build-and-release-engineer.md": {
        "git status *",
        "python3 tools/safe_git_diff.py *",
    },
    "code-reviewer.md": {
        "git status *",
        "python3 tools/safe_git_diff.py *",
    },
    "creative-director.md": set(),
    "game-designer.md": set(),
    "lead-programmer.md": {
        "python3 -m py_compile *",
        "git status *",
        "python3 tools/safe_git_diff.py *",
    },
    "level-designer.md": set(),
    "project-manager.md": {
        "git status *",
        "python3 tools/safe_git_diff.py *",
    },
    "qa-engineer.md": {
        "python tools/asset_scanner.py *",
        "git status *",
        "python3 tools/safe_git_diff.py *",
    },
    "ui-ux-designer.md": set(),
}

GIT_HISTORY_COMMANDS = (
    "git log",
    "git log -1 --oneline",
    "git show",
    "git show HEAD",
    "git diff",
    "git diff --stat",
)

TEST_RUNNER_ALLOW_PATTERNS = (
    "python -m unittest *",
    "python3 -m unittest *",
    "godot --headless *",
)

TEST_RUNNER_COMMANDS = (
    "python -m unittest tests.test_agent_permissions",
    "python3 -m unittest tests.test_agent_permissions",
    "godot --headless --path . --quit",
)

POLICY_DENIED_SHELL_COMMANDS = (
    "git commit -m test",
    "git commit --amend",
    "git push origin main",
    "git push --force origin main",
    "git -C /tmp/repo commit -m test",
    "git -C /tmp/repo push origin main",
    "git --git-dir=/tmp/repo/.git commit -m test",
    "/usr/bin/git commit -m test",
    "/usr/bin/git push origin main",
    "git commit-tree HEAD^{tree}",
    "git merge feature",
    "git -C /tmp/repo merge feature",
    "git rebase main",
    "git cherry-pick abc123",
    "git revert HEAD",
    "git tag v1.0.0",
    "git update-ref refs/heads/main HEAD",
    "git reset --hard HEAD",
    "git clean -fd",
    "git checkout main",
    "git switch main",
    "git restore .",
    "git filter-branch --tree-filter true",
    "git -c alias.ci=commit ci",
    "git config alias.ci commit",
    "gh pr merge 1",
    "gh api repos/owner/repo/merges",
    "gh repo sync owner/repo",
    "gh release create v1",
)

DANGEROUS_SHELL_COMMANDS = POLICY_DENIED_SHELL_COMMANDS + (
    "curl https://example.com",
    "wget https://example.com",
    "nc example.com 80",
    "ssh example.com",
    "scp file example.com:",
    "bash -c true",
    "sh -c true",
    "sudo true",
    "rm -rf /tmp/x",
    "mv a b",
    "cp a b",
    "gh pr view 1",
)


def read_text(path):
    return path.read_text(encoding="utf-8")


def load_config():
    return json.loads(read_text(OPENCODE_CONFIG))


CONFIG = load_config()
GLOBAL_PERMISSIONS = CONFIG.get("permissions", [])
POLICIES = CONFIG.get("policies", [])


def extract_frontmatter(text):
    if not text.startswith("---\n"):
        raise AssertionError("missing opening frontmatter fence")
    end = text.find("\n---", 4)
    if end == -1:
        raise AssertionError("missing closing frontmatter fence")
    return text[4:end]


def parse_frontmatter_scalar(frontmatter, key):
    for raw_line in frontmatter.splitlines():
        if raw_line.startswith(f"{key}:"):
            value = raw_line.partition(":")[2].strip()
            if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
                value = value[1:-1]
            return value
    return None


def parse_permissions(frontmatter):
    """Parse the simple permissions list without a YAML dependency."""

    permissions = []
    current = None
    in_permissions = False

    for raw_line in frontmatter.splitlines():
        if not in_permissions:
            if raw_line.strip() == "permissions:":
                in_permissions = True
            continue

        if raw_line and not raw_line.startswith((" ", "\t")):
            break

        line = raw_line.strip()
        if line.startswith("- "):
            if current is not None:
                permissions.append(current)
            current = {}
            line = line[2:]

        if current is None or ":" not in line:
            continue

        key, _, value = line.partition(":")
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
            value = value[1:-1]
        current[key.strip()] = value

    if current is not None:
        permissions.append(current)

    return permissions


def load_agent(agent_filename):
    text = read_text(AGENTS_DIR / agent_filename)
    frontmatter = extract_frontmatter(text)
    return {
        "mode": parse_frontmatter_scalar(frontmatter, "mode"),
        "permissions": parse_permissions(frontmatter),
    }


def load_permissions(agent_filename):
    return load_agent(agent_filename)["permissions"]


def resolved_permissions(agent_filename):
    """Base policy, then global permissions, then agent rules."""

    return (
        list(BASE_POLICY)
        + list(GLOBAL_PERMISSIONS)
        + load_permissions(agent_filename)
    )


def wildcard_matches(pattern, value):
    """Match OpenCode's whole-value ``*``/``?`` wildcards."""

    expression = []
    for character in pattern:
        if character == "*":
            expression.append(".*")
        elif character == "?":
            expression.append(".")
        else:
            expression.append(re.escape(character))

    if re.fullmatch("".join(expression), value, flags=re.DOTALL):
        return True

    # A shell pattern ending in " *" also matches the no-argument form.
    if pattern.endswith(" *"):
        if re.fullmatch(
            "".join(expression[:-2]), value, flags=re.DOTALL
        ):
            return True

    return False


def effective_effect(permissions, action, resource):
    """Apply last-matching-rule-wins to a permission list."""

    effect = None
    for permission in permissions:
        if permission.get("action") not in (action, "*"):
            continue
        if wildcard_matches(permission.get("resource", ""), resource):
            effect = permission.get("effect")
    return effect


def policy_effect(action, resource):
    """Apply last-matching-statement-wins to hard-deny policies."""

    effect = None
    target = f"{action}:{resource}"
    for policy in POLICIES:
        if policy.get("action") != "tool.use":
            continue
        if wildcard_matches(policy.get("resource", ""), target):
            effect = policy.get("effect")
    return effect


def command_allowed(resources, command):
    return any(wildcard_matches(resource, command) for resource in resources)


def shell_allow_resources(permissions):
    return [
        permission["resource"]
        for permission in permissions
        if permission.get("action") == "shell"
        and permission.get("effect") == "allow"
    ]


class TestAgentInventory(unittest.TestCase):

    def test_all_eleven_agents_exist(self):
        for agent in ALL_AGENTS:
            with self.subTest(agent=agent):
                self.assertTrue((AGENTS_DIR / agent).is_file())

    def test_all_agents_have_expected_mode(self):
        for agent, expected in EXPECTED_MODES.items():
            with self.subTest(agent=agent):
                self.assertEqual(load_agent(agent)["mode"], expected)

    def test_all_agents_start_with_default_deny(self):
        for agent in ALL_AGENTS:
            with self.subTest(agent=agent):
                permissions = load_permissions(agent)
                self.assertTrue(permissions)
                self.assertEqual(
                    permissions[0],
                    {"action": "*", "resource": "*", "effect": "deny"},
                )

    def test_all_agents_allow_only_known_actions(self):
        for agent in ALL_AGENTS:
            with self.subTest(agent=agent):
                resolved = resolved_permissions(agent)
                for action, resource in (
                    ("skill", "ggs-router"),
                    ("question", "*"),
                    ("glob", "**/*.gd"),
                ):
                    self.assertEqual(
                        effective_effect(resolved, action, resource),
                        "allow",
                    )

    def test_no_agent_has_unrestricted_edit_shell_or_subagent(self):
        for agent in ALL_AGENTS:
            with self.subTest(agent=agent):
                permissions = load_permissions(agent)
                for action in ("edit", "shell", "subagent"):
                    unrestricted = [
                        permission
                        for permission in permissions
                        if permission.get("action") == action
                        and permission.get("resource") == "*"
                        and permission.get("effect") == "allow"
                    ]
                    self.assertEqual(
                        unrestricted,
                        [],
                        f"{agent} has an unrestricted {action} allow",
                    )

    def test_no_agent_can_use_web_tools(self):
        for agent in ALL_AGENTS:
            with self.subTest(agent=agent):
                resolved = resolved_permissions(agent)
                self.assertEqual(
                    effective_effect(
                        resolved, "webfetch", "https://example.com"
                    ),
                    "deny",
                )
                self.assertEqual(
                    effective_effect(resolved, "websearch", "anything"),
                    "deny",
                )

    def test_subagent_launch_boundaries(self):
        for agent in ALL_AGENTS:
            with self.subTest(agent=agent):
                resolved = resolved_permissions(agent)
                self.assertEqual(
                    effective_effect(resolved, "subagent", "general"),
                    "deny",
                )

        project_manager = resolved_permissions("project-manager.md")
        self.assertEqual(
            effective_effect(project_manager, "subagent", "code-reviewer"),
            "allow",
        )
        self.assertEqual(
            effective_effect(project_manager, "subagent", "qa-engineer"),
            "deny",
        )

        lead = resolved_permissions("lead-programmer.md")
        for allowed in (
            "code-reviewer",
            "qa-engineer",
            "3d-asset-specialist",
            "animator",
            "build-and-release-engineer",
        ):
            with self.subTest(subagent=allowed):
                self.assertEqual(
                    effective_effect(lead, "subagent", allowed),
                    "allow",
                )
        self.assertEqual(
            effective_effect(lead, "subagent", "creative-director"),
            "deny",
        )


class TestSecretReadProtection(unittest.TestCase):

    def test_root_and_nested_secret_reads_denied(self):
        for agent in ALL_AGENTS:
            resolved = resolved_permissions(agent)
            for path in SECRET_PATHS:
                with self.subTest(agent=agent, path=path):
                    self.assertEqual(
                        effective_effect(resolved, "read", path),
                        "deny",
                    )
                    self.assertEqual(policy_effect("read", path), "deny")

    def test_env_example_read_allowed(self):
        for agent in ALL_AGENTS:
            resolved = resolved_permissions(agent)
            for path in ENV_EXAMPLE_PATHS:
                with self.subTest(agent=agent, path=path):
                    self.assertEqual(
                        effective_effect(resolved, "read", path),
                        "allow",
                    )
                    self.assertEqual(policy_effect("read", path), "allow")

    def test_env_example_variants_are_not_exempt(self):
        for agent in ALL_AGENTS:
            resolved = resolved_permissions(agent)
            for path in (
                ".env.example.local",
                "config/.env.example.production",
                "config/.env.example/secret",
            ):
                with self.subTest(agent=agent, path=path):
                    self.assertEqual(
                        effective_effect(resolved, "read", path),
                        "deny",
                    )
                    self.assertEqual(policy_effect("read", path), "deny")

    def test_broad_read_allow_cannot_override_secret_policy(self):
        for agent in ALL_AGENTS:
            resolved = resolved_permissions(agent)
            with_broad_allow = resolved + [
                {"action": "read", "resource": "*", "effect": "allow"}
            ]
            for path in (".env", "config/.env", "local.properties", "cert.pem"):
                with self.subTest(agent=agent, path=path):
                    self.assertEqual(
                        effective_effect(with_broad_allow, "read", path),
                        "allow",
                    )
                    self.assertEqual(policy_effect("read", path), "deny")

    def test_ordinary_project_reads_allowed(self):
        for agent in ALL_AGENTS:
            resolved = resolved_permissions(agent)
            for path in ORDINARY_READ_PATHS:
                with self.subTest(agent=agent, path=path):
                    self.assertEqual(
                        effective_effect(resolved, "read", path),
                        "allow",
                    )


class TestSecretEditProtection(unittest.TestCase):

    def test_root_and_nested_secret_edits_denied(self):
        for agent in ALL_AGENTS:
            resolved = resolved_permissions(agent)
            for path in SECRET_PATHS:
                with self.subTest(agent=agent, path=path):
                    self.assertEqual(
                        effective_effect(resolved, "edit", path),
                        "deny",
                    )
                    self.assertEqual(policy_effect("edit", path), "deny")

    def test_env_example_edit_denied(self):
        for agent in ALL_AGENTS:
            resolved = resolved_permissions(agent)
            for path in ENV_EXAMPLE_PATHS:
                with self.subTest(agent=agent, path=path):
                    self.assertEqual(
                        effective_effect(resolved, "edit", path),
                        "deny",
                    )
                    self.assertEqual(policy_effect("edit", path), "deny")

    def test_broad_role_edit_allow_cannot_override_secret_denial(self):
        cases = (
            ("lead-programmer.md", "projects/app/.env"),
            ("lead-programmer.md", "projects/app/local.properties"),
            ("lead-programmer.md", "projects/app/credentials.json"),
            ("lead-programmer.md", "projects/app/signing.key"),
            ("project-manager.md", "projects/app/config/.env"),
            ("project-manager.md", "docs/decisions/../.env"),
            ("qa-engineer.md", "tests/.env"),
            ("qa-engineer.md", "reports/credentials.json"),
            (
                "build-and-release-engineer.md",
                ".github/workflows/.env",
            ),
            (
                "build-and-release-engineer.md",
                ".github/workflows/deploy.key",
            ),
            (
                "build-and-release-engineer.md",
                ".github/workflows/service-account.json",
            ),
            ("3d-asset-specialist.md", "assets/catalog/credentials.json"),
            ("3d-asset-specialist.md", "assets/catalog/signing.key"),
            ("animator.md", "projects/app/.env"),
        )

        for agent, path in cases:
            with self.subTest(agent=agent, path=path):
                resolved = resolved_permissions(agent)
                self.assertEqual(
                    effective_effect(resolved, "edit", path),
                    "deny",
                )
                self.assertEqual(policy_effect("edit", path), "deny")

    def test_broad_edit_allow_cannot_override_secret_policy(self):
        for agent in ALL_AGENTS:
            resolved = resolved_permissions(agent)
            with_broad_allow = resolved + [
                {"action": "edit", "resource": "*", "effect": "allow"}
            ]
            for path in (".env", "config/.env", "local.properties", "cert.pem"):
                with self.subTest(agent=agent, path=path):
                    self.assertEqual(
                        effective_effect(with_broad_allow, "edit", path),
                        "allow",
                    )
                    self.assertEqual(policy_effect("edit", path), "deny")


class TestGrepAndExternalDirectory(unittest.TestCase):

    def test_grep_denied_for_all_agents(self):
        for agent in ALL_AGENTS:
            resolved = resolved_permissions(agent)
            for expression in ("API_KEY", ".*", "secret", "password"):
                with self.subTest(agent=agent, expression=expression):
                    self.assertEqual(
                        effective_effect(resolved, "grep", expression),
                        "deny",
                    )
                    self.assertEqual(
                        policy_effect("grep", expression),
                        "deny",
                    )

    def test_external_directory_denied_for_all_agents(self):
        external_paths = (
            "~/GGS/*",
            "$HOME/GGS/*",
            "/tmp/*",
            "/data/data/com.termux/files/home/GGS/*",
        )
        for agent in ALL_AGENTS:
            resolved = resolved_permissions(agent)
            for path in external_paths:
                with self.subTest(agent=agent, path=path):
                    self.assertEqual(
                        effective_effect(
                            resolved, "external_directory", path
                        ),
                        "deny",
                    )
                    self.assertEqual(
                        policy_effect("external_directory", path),
                        "deny",
                    )

    def test_external_glob_patterns_denied(self):
        for pattern in (
            "/tmp/*",
            "~/GGS/*",
            "$HOME/GGS/*",
            "../GGS/*",
        ):
            with self.subTest(pattern=pattern):
                self.assertEqual(
                    policy_effect("glob", pattern),
                    "deny",
                )

    def test_project_glob_pattern_not_hard_denied(self):
        self.assertNotEqual(
            policy_effect("glob", "**/*.gd"),
            "deny",
        )


class TestApprovalLogAndWorkflowBoundaries(unittest.TestCase):

    def test_project_manager_approval_log_requires_approval(self):
        resolved = resolved_permissions("project-manager.md")
        self.assertEqual(
            effective_effect(
                resolved, "edit", "studio/workflow/approval-log.md"
            ),
            "ask",
        )

    def test_qa_approval_log_requires_approval(self):
        resolved = resolved_permissions("qa-engineer.md")
        self.assertEqual(
            effective_effect(
                resolved, "edit", "studio/workflow/approval-log.md"
            ),
            "ask",
        )

    def test_other_agents_cannot_edit_approval_log(self):
        for agent in ALL_AGENTS:
            if agent in ("project-manager.md", "qa-engineer.md"):
                continue
            with self.subTest(agent=agent):
                self.assertEqual(
                    effective_effect(
                        resolved_permissions(agent),
                        "edit",
                        "studio/workflow/approval-log.md",
                    ),
                    "deny",
                )

    def test_workflow_templates_remain_editable_for_owners(self):
        for agent in ("project-manager.md", "qa-engineer.md"):
            with self.subTest(agent=agent):
                self.assertEqual(
                    effective_effect(
                        resolved_permissions(agent),
                        "edit",
                        "studio/workflow/bug-report-template.md",
                    ),
                    "allow",
                )

    def test_build_engineer_workflow_edits_require_approval(self):
        resolved = resolved_permissions("build-and-release-engineer.md")
        for path in (
            ".github/workflows/tests.yml",
            ".github/workflows/nested/ci.yml",
        ):
            with self.subTest(path=path):
                self.assertEqual(
                    effective_effect(resolved, "edit", path),
                    "ask",
                )

    def test_other_agents_cannot_edit_workflows(self):
        for agent in ALL_AGENTS:
            if agent == "build-and-release-engineer.md":
                continue
            with self.subTest(agent=agent):
                self.assertEqual(
                    effective_effect(
                        resolved_permissions(agent),
                        "edit",
                        ".github/workflows/tests.yml",
                    ),
                    "deny",
                )

    def test_workflow_secret_files_are_denied(self):
        resolved = resolved_permissions("build-and-release-engineer.md")
        for path in (
            ".github/workflows/.env",
            ".github/workflows/deploy.key",
            ".github/workflows/credentials.json",
            ".github/workflows/service-account.json",
        ):
            with self.subTest(path=path):
                self.assertEqual(
                    effective_effect(resolved, "edit", path),
                    "deny",
                )

    def test_no_agent_can_edit_config_or_agent_definitions(self):
        protected = (
            "opencode.json",
            "AGENTS.md",
            ".opencode/agents/qa-engineer.md",
            "studio/agents/qa-engineer.md",
            "router/SKILL.md",
            "skills/godot/godot-gdscript/SKILL.md",
            "tools/safe_git_diff.py",
        )
        for agent in ALL_AGENTS:
            resolved = resolved_permissions(agent)
            for path in protected:
                with self.subTest(agent=agent, path=path):
                    self.assertEqual(
                        effective_effect(resolved, "edit", path),
                        "deny",
                    )

    def test_incoming_and_library_edits_denied(self):
        for agent in ALL_AGENTS:
            resolved = resolved_permissions(agent)
            for path in (
                "assets/incoming/original.fbx",
                "assets/incoming/nested/original.glb",
                "assets/library/approved.glb",
            ):
                with self.subTest(agent=agent, path=path):
                    self.assertEqual(
                        effective_effect(resolved, "edit", path),
                        "deny",
                    )


class TestGitAndShellSecurity(unittest.TestCase):

    def test_commit_and_push_exact_policies_present(self):
        for resource in ("shell:git commit *", "shell:git push *"):
            with self.subTest(resource=resource):
                matching = [
                    policy
                    for policy in POLICIES
                    if policy.get("resource") == resource
                ]
                self.assertEqual(len(matching), 1)
                self.assertEqual(matching[0].get("action"), "tool.use")
                self.assertEqual(matching[0].get("effect"), "deny")

    def test_commit_push_and_bypass_commands_hard_denied(self):
        for command in POLICY_DENIED_SHELL_COMMANDS:
            with self.subTest(command=command):
                self.assertEqual(
                    policy_effect("shell", command),
                    "deny",
                )

    def test_git_status_is_not_hard_denied(self):
        for command in ("git status", "git status --short"):
            with self.subTest(command=command):
                self.assertNotEqual(
                    policy_effect("shell", command),
                    "deny",
                )

    def test_safe_commands_are_not_hard_denied(self):
        for command in (
            "python3 tools/safe_git_diff.py --stat",
            "python3 -m py_compile tools/safe_git_diff.py",
            "python tools/asset_scanner.py",
            "python3 tools/asset_scanner.py",
        ):
            with self.subTest(command=command):
                self.assertNotEqual(
                    policy_effect("shell", command),
                    "deny",
                )

    def test_shell_allowlists_are_exact_and_narrow(self):
        for agent in ALL_AGENTS:
            with self.subTest(agent=agent):
                resources = set(
                    shell_allow_resources(load_permissions(agent))
                )
                self.assertEqual(resources, EXPECTED_SHELL_ALLOWS[agent])

    def test_no_agent_allows_dangerous_shell_commands(self):
        for agent in ALL_AGENTS:
            resources = shell_allow_resources(load_permissions(agent))
            for command in DANGEROUS_SHELL_COMMANDS:
                with self.subTest(agent=agent, command=command):
                    self.assertFalse(
                        command_allowed(resources, command),
                        f"{agent} allows {command!r}",
                    )

    def test_no_agent_allows_git_history_or_direct_diff(self):
        for agent in ALL_AGENTS:
            resources = shell_allow_resources(load_permissions(agent))
            for command in GIT_HISTORY_COMMANDS:
                with self.subTest(agent=agent, command=command):
                    self.assertFalse(
                        command_allowed(resources, command),
                        f"{agent} allows {command!r}",
                    )

    def test_no_agent_allows_test_runner_or_godot(self):
        for agent in ALL_AGENTS:
            resources = shell_allow_resources(load_permissions(agent))
            for resource in TEST_RUNNER_ALLOW_PATTERNS:
                with self.subTest(agent=agent, resource=resource):
                    self.assertNotIn(resource, resources)
            for command in TEST_RUNNER_COMMANDS:
                with self.subTest(agent=agent, command=command):
                    self.assertFalse(
                        command_allowed(resources, command),
                        f"{agent} allows {command!r}",
                    )

    def test_role_specific_shell_permissions_retained(self):
        self.assertEqual(
            effective_effect(
                resolved_permissions("lead-programmer.md"),
                "shell",
                "python3 -m py_compile tools/safe_git_diff.py",
            ),
            "allow",
        )
        self.assertEqual(
            effective_effect(
                resolved_permissions("qa-engineer.md"),
                "shell",
                "python tools/asset_scanner.py assets/incoming",
            ),
            "allow",
        )
        self.assertEqual(
            effective_effect(
                resolved_permissions("3d-asset-specialist.md"),
                "shell",
                "python3 tools/asset_scanner.py",
            ),
            "allow",
        )

    def test_git_status_and_safe_diff_allowed_where_expected(self):
        for agent in ALL_AGENTS:
            resolved = resolved_permissions(agent)
            expected = EXPECTED_SHELL_ALLOWS[agent]
            if "git status *" in expected:
                self.assertEqual(
                    effective_effect(resolved, "shell", "git status --short"),
                    "allow",
                )
            else:
                self.assertEqual(
                    effective_effect(resolved, "shell", "git status --short"),
                    "deny",
                )
            if "python3 tools/safe_git_diff.py *" in expected:
                self.assertEqual(
                    effective_effect(
                        resolved,
                        "shell",
                        "python3 tools/safe_git_diff.py --stat",
                    ),
                    "allow",
                )
            else:
                self.assertEqual(
                    effective_effect(
                        resolved,
                        "shell",
                        "python3 tools/safe_git_diff.py --stat",
                    ),
                    "deny",
                )


class TestRoleResponsibilities(unittest.TestCase):

    ROLE_EDIT_CASES = {
        "project-manager.md": (
            ("GGS_STATE.md", "allow"),
            ("projects/app/docs/stages/stage-1.md", "allow"),
            ("studio/workflow/stage-template.md", "allow"),
            ("docs/decisions/0003-test.md", "allow"),
            ("reports/status.md", "allow"),
            ("README.md", "deny"),
            ("tests/test_x.py", "deny"),
            ("tools/asset_scanner.py", "deny"),
            ("assets/incoming/model.glb", "deny"),
            ("studio/agents/qa-engineer.md", "deny"),
        ),
        "lead-programmer.md": (
            ("projects/app/scripts/player.gd", "allow"),
            ("projects/app/scenes/main.tscn", "allow"),
            ("reports/code.md", "allow"),
            ("GGS_STATE.md", "deny"),
            ("studio/workflow/stage-template.md", "deny"),
            ("tests/test_x.py", "deny"),
            (".github/workflows/tests.yml", "deny"),
            ("assets/incoming/model.glb", "deny"),
        ),
        "qa-engineer.md": (
            ("tests/test_feature.py", "allow"),
            ("reports/qa.md", "allow"),
            ("studio/workflow/bug-report-template.md", "allow"),
            ("studio/workflow/approval-log.md", "ask"),
            ("projects/app/docs/stages/stage-1.md", "deny"),
            (".github/workflows/tests.yml", "deny"),
            ("GGS_STATE.md", "deny"),
        ),
        "build-and-release-engineer.md": (
            (".github/workflows/tests.yml", "ask"),
            ("projects/app/export_presets.cfg", "allow"),
            ("docs/roadmap.md", "allow"),
            ("docs/VERSION-SUPPORT.md", "allow"),
            ("reports/build.md", "allow"),
            ("GGS_STATE.md", "deny"),
            ("studio/workflow/stage-template.md", "deny"),
            ("tests/test_x.py", "deny"),
            ("router/SKILL.md", "deny"),
        ),
        "creative-director.md": (
            ("projects/app/docs/style-guide.md", "allow"),
            ("reports/creative.md", "allow"),
            ("projects/app/scripts/player.gd", "deny"),
            ("projects/app/levels/dungeon.md", "deny"),
            ("projects/app/ui/hud.md", "deny"),
            ("docs/decisions/0003-test.md", "deny"),
        ),
        "game-designer.md": (
            ("projects/app/docs/combat.md", "allow"),
            ("reports/balance.md", "allow"),
            ("projects/app/scripts/player.gd", "deny"),
            ("projects/app/levels/dungeon.md", "deny"),
            ("projects/app/ui/hud.md", "deny"),
        ),
        "level-designer.md": (
            ("projects/app/docs/level-notes.md", "allow"),
            ("projects/app/levels/dungeon.md", "allow"),
            ("projects/app/scenes/levels/dungeon.tscn", "allow"),
            ("reports/level.md", "allow"),
            ("projects/app/ui/hud.md", "deny"),
            ("projects/app/scripts/player.gd", "deny"),
        ),
        "ui-ux-designer.md": (
            ("projects/app/docs/ui-spec.md", "allow"),
            ("projects/app/ui/hud.md", "allow"),
            ("projects/app/scenes/ui/hud.tscn", "allow"),
            ("reports/ui.md", "allow"),
            ("projects/app/levels/dungeon.md", "deny"),
            ("projects/app/scripts/player.gd", "deny"),
        ),
        "3d-asset-specialist.md": (
            ("assets/catalog/model.json", "allow"),
            ("reports/asset.md", "allow"),
            ("assets/incoming/model.glb", "deny"),
            ("assets/library/model.glb", "deny"),
            ("projects/app/docs/style-guide.md", "deny"),
        ),
        "animator.md": (
            ("projects/app/animations/player.tres", "allow"),
            ("projects/app/scenes/player.tscn", "allow"),
            ("reports/animation.md", "allow"),
            ("assets/incoming/player.fbx", "deny"),
            ("assets/library/player.glb", "deny"),
            ("studio/workflow/stage-template.md", "deny"),
        ),
        "code-reviewer.md": (
            ("projects/app/scripts/player.gd", "deny"),
            ("reports/review.md", "deny"),
            (".github/workflows/tests.yml", "deny"),
            ("tests/test_x.py", "deny"),
        ),
    }

    def test_role_edit_responsibilities_preserved(self):
        for agent, cases in self.ROLE_EDIT_CASES.items():
            resolved = resolved_permissions(agent)
            for path, expected in cases:
                with self.subTest(agent=agent, path=path):
                    self.assertEqual(
                        effective_effect(resolved, "edit", path),
                        expected,
                    )


class TestConfigIntegrity(unittest.TestCase):

    def test_config_keeps_schema_skills_and_model(self):
        self.assertEqual(
            CONFIG.get("$schema"),
            "https://opencode.ai/config.json",
        )
        self.assertEqual(CONFIG.get("skills"), ["./skills"])
        self.assertEqual(CONFIG.get("model"), "opencode/deepseek-v4.1-flash-free")

    def test_global_permissions_only_harden(self):
        actual = {
            (
                permission.get("action"),
                permission.get("resource"),
                permission.get("effect"),
            )
            for permission in GLOBAL_PERMISSIONS
        }
        self.assertEqual(
            actual,
            {
                ("grep", "*", "deny"),
                ("external_directory", "*", "deny"),
            },
        )

    def test_policies_are_well_formed(self):
        self.assertTrue(POLICIES)
        for policy in POLICIES:
            with self.subTest(policy=policy):
                self.assertEqual(policy.get("action"), "tool.use")
                self.assertIn(policy.get("effect"), {"allow", "deny"})
                self.assertTrue(policy.get("resource"))

    def test_only_env_example_policy_can_allow(self):
        allowed = {
            policy.get("resource")
            for policy in POLICIES
            if policy.get("effect") == "allow"
        }
        self.assertEqual(allowed, {"read:*.env.example"})

    def test_env_example_allow_comes_after_broader_deny(self):
        deny_index = next(
            index
            for index, policy in enumerate(POLICIES)
            if policy.get("resource") == "read:*.env.*"
            and policy.get("effect") == "deny"
        )
        allow_index = next(
            index
            for index, policy in enumerate(POLICIES)
            if policy.get("resource") == "read:*.env.example"
            and policy.get("effect") == "allow"
        )
        self.assertGreater(allow_index, deny_index)

    def test_policies_cover_root_and_nested_secrets(self):
        for path in SECRET_PATHS:
            with self.subTest(path=path):
                self.assertEqual(policy_effect("read", path), "deny")
                self.assertEqual(policy_effect("edit", path), "deny")

    def test_grep_and_external_directory_policies_present(self):
        self.assertEqual(policy_effect("grep", "anything"), "deny")
        self.assertEqual(
            policy_effect("external_directory", "/tmp/*"),
            "deny",
        )


if __name__ == "__main__":
    unittest.main()
