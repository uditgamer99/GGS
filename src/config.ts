import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { AgentId } from "./core/types.ts";
import { GgsError } from "./core/errors.ts";

export type ProviderType = "mock" | "openai-compatible" | "anthropic" | "google";

export type ProviderEntry = {
  type: ProviderType;
  model: string;
  /** Base URL without a trailing slash, e.g. https://api.openai.com/v1 */
  baseUrl?: string;
  /** Name of the environment variable holding the key. Key values are never stored. */
  apiKeyEnv?: string;
  timeoutMs?: number;
  maxRetries?: number;
};

export type CommandSpec = {
  argv: string[];
  timeoutMs?: number;
  description?: string;
};

export type GgsConfig = {
  version: 1;
  projectName: string;
  stateDir: string;
  reportsDir: string;
  providers: {
    default: string;
    fallbacks: string[];
    entries: Record<string, ProviderEntry>;
  };
  agentModels: Partial<Record<AgentId, { provider?: string; model?: string }>>;
  commands: {
    test: Record<string, CommandSpec>;
    build?: CommandSpec;
    typecheck?: CommandSpec;
  };
  security: {
    interactive: boolean;
    maxToolIterations: number;
    maxTaskAttempts: number;
    maxFixCycles: number;
    maxCommandTimeoutMs: number;
    protectedRead: string[];
    protectedWrite: string[];
  };
  dashboard: {
    host: string;
    port: number;
    tokenEnv: string;
  };
};

export const SAFE_COMMAND_BINARIES = new Set([
  "node",
  "npm",
  "npx",
  "pnpm",
  "python",
  "python3",
  "godot",
  "godot4",
  "git",
  "dotnet",
  "cargo",
  "go",
  "make",
  "gradle",
  "tsc",
  "vitest",
  "pytest",
]);

export const DEFAULT_PROTECTED_READ = [
  ".env",
  ".env.*",
  "**/.env",
  "**/.env.*",
  "**/*.pem",
  "**/*.key",
  "**/*.p12",
  "**/*.pfx",
  "**/*.keystore",
  "**/*.jks",
  "**/id_rsa*",
  "**/id_ed25519*",
  "**/secrets*",
  "**/credentials*",
  ".git/**",
  ".ggs/**",
];

export const DEFAULT_PROTECTED_WRITE = [
  ...DEFAULT_PROTECTED_READ,
  // Director-owned assets and studio policy. Approval can never override these.
  "assets/incoming/**",
  "assets/library/**",
  ".opencode/**",
  "router/**",
  "skills/**",
  "studio/rules.md",
  "studio/testing-policy.md",
  "studio/agents/**",
  "src/security/**",
  "src/agents/definitions.ts",
  "config/ggs.config.json",
  "ggs.config.json",
  ".github/workflows/**",
];

export function defaultConfig(): GgsConfig {
  return {
    version: 1,
    projectName: "GGS",
    stateDir: ".ggs",
    reportsDir: "reports",
    providers: {
      default: "mock",
      fallbacks: [],
      entries: {
        mock: { type: "mock", model: "ggs-deterministic-v1", timeoutMs: 15_000 },
        openai: {
          type: "openai-compatible",
          model: "gpt-4o-mini",
          baseUrl: "https://api.openai.com/v1",
          apiKeyEnv: "OPENAI_API_KEY",
          timeoutMs: 90_000,
          maxRetries: 2,
        },
        anthropic: {
          type: "anthropic",
          model: "claude-sonnet-4-5",
          baseUrl: "https://api.anthropic.com",
          apiKeyEnv: "ANTHROPIC_API_KEY",
          timeoutMs: 90_000,
          maxRetries: 2,
        },
        google: {
          type: "google",
          model: "gemini-2.0-flash",
          baseUrl: "https://generativelanguage.googleapis.com/v1beta",
          apiKeyEnv: "GOOGLE_API_KEY",
          timeoutMs: 90_000,
          maxRetries: 2,
        },
        ollama: {
          type: "openai-compatible",
          model: "llama3.1",
          baseUrl: "http://127.0.0.1:11434/v1",
          timeoutMs: 120_000,
        },
      },
    },
    agentModels: {},
    commands: { test: {} },
    security: {
      interactive: false,
      maxToolIterations: 12,
      maxTaskAttempts: 2,
      maxFixCycles: 1,
      maxCommandTimeoutMs: 300_000,
      protectedRead: DEFAULT_PROTECTED_READ,
      protectedWrite: DEFAULT_PROTECTED_WRITE,
    },
    dashboard: {
      host: "127.0.0.1",
      port: 4173,
      tokenEnv: "GGS_DASHBOARD_TOKEN",
    },
  };
}

const PROVIDER_TYPES: readonly ProviderType[] = [
  "mock",
  "openai-compatible",
  "anthropic",
  "google",
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string" || entry.length === 0)) {
    throw new GgsError("config.invalid", `${field} must be an array of non-empty strings`);
  }
  return value as string[];
}

function rejectInlineSecrets(value: unknown, path = "config"): void {
  if (!isRecord(value)) return;
  for (const [key, entry] of Object.entries(value)) {
    const lower = key.toLowerCase();
    if (
      typeof entry === "string" &&
      entry.length > 0 &&
      !lower.endsWith("env") &&
      /(apikey|api_key|secret|password|credential)/.test(lower)
    ) {
      throw new GgsError(
        "config.invalid",
        `Inline secret field "${path}.${key}" is refused. Use an environment variable name in apiKeyEnv.`,
      );
    }
    rejectInlineSecrets(entry, `${path}.${key}`);
  }
}

function validateCommand(spec: unknown, field: string, maxTimeout: number): CommandSpec {
  if (!isRecord(spec) || !Array.isArray(spec.argv)) {
    throw new GgsError("config.invalid", `${field}.argv must be an array`);
  }
  const argv = spec.argv;
  if (argv.length === 0 || argv.some((part) => typeof part !== "string")) {
    throw new GgsError("config.invalid", `${field}.argv must contain executable and arguments`);
  }
  const binary = String(argv[0]);
  const base = binary.split("/").pop() ?? binary;
  if (!SAFE_COMMAND_BINARIES.has(base)) {
    throw new GgsError(
      "config.invalid",
      `${field}: executable "${binary}" is not in the safe command allowlist`,
    );
  }
  if (["sh", "bash", "zsh", "dash", "cmd", "powershell"].includes(base)) {
    throw new GgsError("config.invalid", `${field}: shell interpreters are not allowed`);
  }
  const timeoutMs = typeof spec.timeoutMs === "number" ? spec.timeoutMs : undefined;
  if (timeoutMs !== undefined && (timeoutMs <= 0 || timeoutMs > maxTimeout)) {
    throw new GgsError("config.invalid", `${field}.timeoutMs must be between 1 and ${maxTimeout}`);
  }
  return {
    argv: argv as string[],
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    ...(typeof spec.description === "string" ? { description: spec.description } : {}),
  };
}

/**
 * Load and validate GGS configuration. Invalid or secret-bearing configuration
 * is rejected rather than partially applied.
 */
export async function loadConfig(root: string, overrides: Partial<GgsConfig> = {}): Promise<GgsConfig> {
  const base = defaultConfig();
  let fileConfig: Record<string, unknown> = {};
  const file = join(root, "ggs.config.json");
  try {
    const raw = await readFile(file, "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) throw new GgsError("config.invalid", "ggs.config.json must be an object");
    rejectInlineSecrets(parsed);
    fileConfig = parsed;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }

  const knownKeys = new Set([
    "version",
    "projectName",
    "stateDir",
    "reportsDir",
    "providers",
    "agentModels",
    "commands",
    "security",
    "dashboard",
  ]);
  for (const key of Object.keys(fileConfig)) {
    if (!knownKeys.has(key)) {
      throw new GgsError("config.invalid", `Unknown configuration key: ${key}`);
    }
  }

  const providers = isRecord(fileConfig.providers) ? fileConfig.providers : {};
  const entries: Record<string, ProviderEntry> = { ...base.providers.entries };
  if (isRecord(providers.entries)) {
    for (const [name, candidate] of Object.entries(providers.entries)) {
      if (!isRecord(candidate)) throw new GgsError("config.invalid", `providers.entries.${name} must be an object`);
      const type = candidate.type;
      if (typeof type !== "string" || !(PROVIDER_TYPES as readonly string[]).includes(type)) {
        throw new GgsError("config.invalid", `providers.entries.${name}.type is invalid`);
      }
      if (typeof candidate.model !== "string" || candidate.model.length === 0) {
        throw new GgsError("config.invalid", `providers.entries.${name}.model is required`);
      }
      const baseUrl = candidate.baseUrl;
      if (baseUrl !== undefined) {
        if (typeof baseUrl !== "string" || !/^https?:\/\//.test(baseUrl)) {
          throw new GgsError("config.invalid", `providers.entries.${name}.baseUrl must be http(s)`);
        }
      }
      if (candidate.apiKeyEnv !== undefined && typeof candidate.apiKeyEnv !== "string") {
        throw new GgsError("config.invalid", `providers.entries.${name}.apiKeyEnv must be a string`);
      }
      entries[name] = {
        type: type as ProviderType,
        model: candidate.model,
        ...(typeof baseUrl === "string" ? { baseUrl: baseUrl.replace(/\/+$/, "") } : {}),
        ...(typeof candidate.apiKeyEnv === "string" ? { apiKeyEnv: candidate.apiKeyEnv } : {}),
        ...(typeof candidate.timeoutMs === "number" ? { timeoutMs: candidate.timeoutMs } : {}),
        ...(typeof candidate.maxRetries === "number" ? { maxRetries: candidate.maxRetries } : {}),
      };
    }
  }

  const defaultProvider =
    typeof providers.default === "string" ? providers.default : base.providers.default;
  if (!entries[defaultProvider]) {
    throw new GgsError("config.invalid", `Default provider "${defaultProvider}" is not configured`);
  }
  const fallbacks = providers.fallbacks === undefined ? base.providers.fallbacks : stringArray(providers.fallbacks, "providers.fallbacks");
  for (const fallback of fallbacks) {
    if (!entries[fallback]) {
      throw new GgsError("config.invalid", `Fallback provider "${fallback}" is not configured`);
    }
  }

  const security = isRecord(fileConfig.security) ? fileConfig.security : {};
  const maxCommandTimeoutMs =
    typeof security.maxCommandTimeoutMs === "number" && security.maxCommandTimeoutMs > 0
      ? security.maxCommandTimeoutMs
      : base.security.maxCommandTimeoutMs;

  const commandsRaw = isRecord(fileConfig.commands) ? fileConfig.commands : {};
  const testRaw = isRecord(commandsRaw.test) ? commandsRaw.test : {};
  const test: Record<string, CommandSpec> = {};
  for (const [suite, spec] of Object.entries(testRaw)) {
    test[suite] = validateCommand(spec, `commands.test.${suite}`, maxCommandTimeoutMs);
  }
  const build = commandsRaw.build === undefined ? undefined : validateCommand(commandsRaw.build, "commands.build", maxCommandTimeoutMs);
  const typecheck = commandsRaw.typecheck === undefined ? undefined : validateCommand(commandsRaw.typecheck, "commands.typecheck", maxCommandTimeoutMs);

  const agentModelsRaw = isRecord(fileConfig.agentModels) ? fileConfig.agentModels : {};
  const agentModels: GgsConfig["agentModels"] = {};
  for (const [agent, spec] of Object.entries(agentModelsRaw)) {
    if (!isRecord(spec)) throw new GgsError("config.invalid", `agentModels.${agent} must be an object`);
    if (spec.provider !== undefined && (typeof spec.provider !== "string" || !entries[spec.provider])) {
      throw new GgsError("config.invalid", `agentModels.${agent}.provider is not configured`);
    }
    agentModels[agent as AgentId] = {
      ...(typeof spec.provider === "string" ? { provider: spec.provider } : {}),
      ...(typeof spec.model === "string" ? { model: spec.model } : {}),
    };
  }

  const dashboard = isRecord(fileConfig.dashboard) ? fileConfig.dashboard : {};
  const stateDir = typeof fileConfig.stateDir === "string" ? fileConfig.stateDir : base.stateDir;
  const reportsDir = typeof fileConfig.reportsDir === "string" ? fileConfig.reportsDir : base.reportsDir;
  const relativeDir = /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/;
  if (!relativeDir.test(stateDir) || stateDir.split("/").includes("..")) {
    throw new GgsError("config.invalid", "stateDir must be a safe workspace-relative directory");
  }
  if (!relativeDir.test(reportsDir) || reportsDir.split("/").includes("..")) {
    throw new GgsError("config.invalid", "reportsDir must be a safe workspace-relative directory");
  }
  const config: GgsConfig = {
    ...base,
    projectName: typeof fileConfig.projectName === "string" ? fileConfig.projectName : base.projectName,
    stateDir,
    reportsDir,
    providers: { default: defaultProvider, fallbacks, entries },
    agentModels,
    commands: {
      test,
      ...(build ? { build } : {}),
      ...(typecheck ? { typecheck } : {}),
    },
    security: {
      interactive: typeof security.interactive === "boolean" ? security.interactive : base.security.interactive,
      maxToolIterations:
        typeof security.maxToolIterations === "number" && security.maxToolIterations > 0
          ? Math.min(security.maxToolIterations, 50)
          : base.security.maxToolIterations,
      maxTaskAttempts:
        typeof security.maxTaskAttempts === "number" && security.maxTaskAttempts > 0
          ? Math.min(security.maxTaskAttempts, 10)
          : base.security.maxTaskAttempts,
      maxFixCycles:
        typeof security.maxFixCycles === "number" && security.maxFixCycles >= 0
          ? Math.min(security.maxFixCycles, 5)
          : base.security.maxFixCycles,
      maxCommandTimeoutMs,
      protectedRead: [
        ...new Set([
          ...DEFAULT_PROTECTED_READ,
          `${stateDir}/**`,
          ...(security.protectedRead === undefined ? [] : stringArray(security.protectedRead, "security.protectedRead")),
        ]),
      ],
      protectedWrite: [
        ...new Set([
          ...DEFAULT_PROTECTED_WRITE,
          `${stateDir}/**`,
          ...(security.protectedWrite === undefined ? [] : stringArray(security.protectedWrite, "security.protectedWrite")),
        ]),
      ],
    },
    dashboard: {
      host: typeof dashboard.host === "string" ? dashboard.host : base.dashboard.host,
      port: typeof dashboard.port === "number" ? dashboard.port : base.dashboard.port,
      tokenEnv: typeof dashboard.tokenEnv === "string" ? dashboard.tokenEnv : base.dashboard.tokenEnv,
    },
  };

  return {
    ...config,
    ...overrides,
    providers: overrides.providers ?? config.providers,
    security: overrides.security ?? config.security,
    dashboard: overrides.dashboard ?? config.dashboard,
  };
}
