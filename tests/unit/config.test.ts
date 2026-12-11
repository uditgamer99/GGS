import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { loadConfig } from "../../src/config.ts";
import { makeWorkspace, cleanup } from "../helpers.ts";

test("configuration defaults to mock and rejects inline secrets", async () => {
  const root = await makeWorkspace("ggs-config-secret");
  try {
    await writeFile(
      join(root, "ggs.config.json"),
      JSON.stringify({ version: 1, providers: { entries: { mock: { type: "mock", model: "x", apiKey: "sk-live-123" } } } }),
      "utf8",
    );
    await assert.rejects(loadConfig(root), /Inline secret/);
  } finally {
    await cleanup(root);
  }
});

test("configuration rejects shell interpreters, unsafe binaries and unknown keys", async () => {
  const root = await makeWorkspace("ggs-config-bad");
  try {
    await mkdir(join(root, "config"), { recursive: true });
    await writeFile(
      join(root, "ggs.config.json"),
      JSON.stringify({ version: 1, unexpected: true }),
      "utf8",
    );
    await assert.rejects(loadConfig(root), /Unknown configuration key/);

    await writeFile(
      join(root, "ggs.config.json"),
      JSON.stringify({ version: 1, commands: { test: { all: { argv: ["bash", "-c", "rm -rf /"] } } } }),
      "utf8",
    );
    await assert.rejects(loadConfig(root), /not in the safe command allowlist/);

    await writeFile(
      join(root, "ggs.config.json"),
      JSON.stringify({ version: 1, commands: { test: { all: { argv: ["node", "--test"] } } } }),
      "utf8",
    );
    const config = await loadConfig(root);
    assert.equal(config.providers.default, "mock");
    assert.deepEqual(config.commands.test.all?.argv, ["node", "--test"]);
  } finally {
    await cleanup(root);
  }
});

test("configuration rejects an escaping state directory and protects custom state", async () => {
  const root = await makeWorkspace("ggs-config-state");
  try {
    await writeFile(join(root, "ggs.config.json"), JSON.stringify({ version: 1, stateDir: "../escape" }), "utf8");
    await assert.rejects(loadConfig(root), /stateDir/);

    await writeFile(join(root, "ggs.config.json"), JSON.stringify({ version: 1, stateDir: "runtime-state" }), "utf8");
    const config = await loadConfig(root);
    assert.ok(config.security.protectedRead.includes("runtime-state/**"));
    assert.ok(config.security.protectedWrite.includes("runtime-state/**"));
    const { PathGuard } = await import("../../src/security/path-guard.ts");
    const guard = new PathGuard(root, config.security.protectedRead, config.security.protectedWrite);
    assert.throws(() => guard.resolve("runtime-state/tasks.json", "write"), /Protected resource/);
  } finally {
    await cleanup(root);
  }
});

test("configuration cannot remove mandatory protected paths", async () => {
  const root = await makeWorkspace("ggs-config-protected");
  try {
    await writeFile(
      join(root, "ggs.config.json"),
      JSON.stringify({ version: 1, security: { protectedRead: [], protectedWrite: [] } }),
      "utf8",
    );
    const config = await loadConfig(root);
    assert.ok(config.security.protectedRead.includes(".env"));
    assert.ok(config.security.protectedWrite.includes("src/security/**"));
    assert.ok(config.security.protectedWrite.includes("studio/agents/**"));
  } finally {
    await cleanup(root);
  }
});
