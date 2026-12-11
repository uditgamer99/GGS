import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PathGuard } from "../../src/security/path-guard.ts";
import { Policy, DEFAULT_GLOBAL_CEILING } from "../../src/security/policy.ts";
import { AccessControl } from "../../src/security/access.ts";
import { BUILTIN_AGENTS } from "../../src/agents/definitions.ts";
import { makeWorkspace, cleanup } from "../helpers.ts";
import type { Permission } from "../../src/core/types.ts";

test("path guard rejects traversal and absolute paths outside the workspace", async () => {
  const root = await makeWorkspace("ggs-path");
  try {
    const guard = new PathGuard(root);
    assert.throws(() => guard.resolve("../escape.txt", "read"), /outside the project/);
    assert.throws(() => guard.resolve("/etc/passwd", "read"), /outside the project/);
    assert.equal(guard.resolve("src/app.ts", "write"), join(root, "src/app.ts"));
  } finally {
    await cleanup(root);
  }
});

test("path guard blocks symlink escapes", async () => {
  const root = await makeWorkspace("ggs-link");
  const outside = await makeWorkspace("ggs-outside");
  try {
    await writeFile(join(outside, "secret.txt"), "outside", "utf8");
    await symlink(outside, join(root, "escape-link"));
    const guard = new PathGuard(root);
    assert.throws(() => guard.resolve("escape-link/secret.txt", "read"), /symlink|outside/);
  } finally {
    await cleanup(root);
    await cleanup(outside);
  }
});

test("protected secrets are never readable and policy files are never writable", async () => {
  const root = await makeWorkspace("ggs-protected");
  try {
    await mkdir(join(root, "assets/library"), { recursive: true });
    const guard = new PathGuard(root);
    for (const path of [".env", ".env.local", "keys/server.pem", "android/release.keystore", "id_rsa", "secrets.json", ".git/config", ".ggs/tasks.json", ".ggs/security/approvals.json"]) {
      assert.throws(() => guard.resolve(path, "read"), /Protected resource/, path);
    }
    for (const path of ["src/security/policy.ts", "ggs.config.json", "studio/agents/qa-engineer.md", "assets/library/hero.glb", "assets/incoming/raw.glb", "skills/godot/SKILL.md", ".ggs/workflows.json"]) {
      assert.throws(() => guard.resolve(path, "write"), /Protected resource/, path);
    }
  } finally {
    await cleanup(root);
  }
});

test("default-deny permissions: global ceiling beats agent definitions", () => {
  const agents = [...BUILTIN_AGENTS];
  const policy = new Policy(agents);
  assert.equal(policy.can("lead-programmer", "fs.write"), true);
  assert.equal(policy.can("game-designer", "fs.write"), false);
  assert.equal(policy.can("lead-programmer", "fs.delete"), false);
  assert.equal(policy.can("lead-programmer", "git.write"), false);
  assert.equal(policy.can("build-and-release-engineer", "shell.exec"), false);
  assert.equal(policy.can("project-manager", "task.delegate"), true);
  assert.equal(policy.can("qa-engineer", "task.delegate"), false);
  assert.throws(() => policy.assert("qa-engineer", "fs.write"), /not permitted/);
  assert.throws(() => policy.getAgent("hacker"), /Unknown agent/);
});

test("a widened global ceiling still requires the agent allowlist", () => {
  const ceiling = new Set<Permission>([...DEFAULT_GLOBAL_CEILING, "fs.delete"]);
  const policy = new Policy(BUILTIN_AGENTS, ceiling);
  assert.equal(policy.can("lead-programmer", "fs.delete"), false);
  const custom = {
    ...BUILTIN_AGENTS[0]!,
    id: "lead-programmer" as const,
    permissions: [...BUILTIN_AGENTS.find((agent) => agent.id === "lead-programmer")!.permissions, "fs.delete" as Permission],
  };
  const widened = new Policy(BUILTIN_AGENTS.map((agent) => (agent.id === "lead-programmer" ? custom : agent)), ceiling);
  assert.equal(widened.can("lead-programmer", "fs.delete"), true);
});

test("access control maps permissions to path resolution", async () => {
  const root = await makeWorkspace("ggs-access");
  try {
    const policy = new Policy(BUILTIN_AGENTS);
    const access = new AccessControl(policy, new PathGuard(root));
    assert.equal(access.path("lead-programmer", "fs.read", "README.md", "read"), join(root, "README.md"));
    assert.throws(() => access.path("game-designer", "fs.write", "src/a.ts", "write"), /not permitted/);
    assert.throws(() => access.path("lead-programmer", "fs.read", ".env", "read"), /Protected|not permitted/);
  } finally {
    await cleanup(root);
  }
});
