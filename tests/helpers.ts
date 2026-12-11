import { mkdtemp, mkdir, writeFile, readFile, rm, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultConfig } from "../src/config.ts";
import type { GgsConfig } from "../src/config.ts";
import { StudioEngine } from "../src/orchestrator/engine.ts";
import { silentLogger } from "../src/core/logger.ts";

export async function makeWorkspace(prefix = "ggs-test"): Promise<string> {
  return mkdtemp(join(tmpdir(), `${prefix}-`));
}

export async function cleanup(root: string): Promise<void> {
  await rm(root, { recursive: true, force: true });
}

export async function write(root: string, path: string, content: string): Promise<void> {
  const file = join(root, path);
  await mkdir(join(file, ".."), { recursive: true });
  await writeFile(file, content, "utf8");
}

export async function read(root: string, path: string): Promise<string> {
  return readFile(join(root, path), "utf8");
}

export async function seedDemoWorkspace(root: string): Promise<void> {
  await write(root, "README.md", "# Demo Project\n\nA temporary GGS workspace.\n");
  await write(root, "package.json", JSON.stringify({ name: "demo", type: "module", private: true }, null, 2));
  await mkdir(join(root, "docs"), { recursive: true });
  await mkdir(join(root, "tests"), { recursive: true });
}

export function testConfig(overrides: Partial<GgsConfig> = {}): GgsConfig {
  const config = defaultConfig();
  config.providers.default = "mock";
  config.providers.fallbacks = [];
  config.commands.test = { all: { argv: ["node", "--test", "tests"], timeoutMs: 60_000 } };
  config.security.interactive = false;
  config.security.maxTaskAttempts = 2;
  config.security.maxToolIterations = 16;
  return { ...config, ...overrides };
}

export async function makeEngine(
  root: string,
  options: { config?: GgsConfig; provider?: string; interactive?: boolean } = {},
): Promise<StudioEngine> {
  const config = options.config ?? testConfig();
  if (options.provider) config.providers.default = options.provider;
  return StudioEngine.create({
    root,
    config,
    interactive: options.interactive ?? false,
    logger: silentLogger,
    ...(options.provider ? { provider: options.provider } : {}),
  });
}

export async function fileExists(root: string, relative: string): Promise<boolean> {
  try {
    await readFile(join(root, relative));
    return true;
  } catch {
    return false;
  }
}

export async function chmodFile(root: string, relative: string, mode: number): Promise<void> {
  await chmod(join(root, relative), mode);
}

export const MOCK_REQUEST = "Build a small feature with design, implementation and automated tests for the demo workspace.";
