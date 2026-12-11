import { test } from "node:test";
import assert from "node:assert/strict";
import { defaultConfig } from "../../src/config.ts";
import type { GgsConfig, ProviderEntry } from "../../src/config.ts";
import type { AgentId } from "../../src/core/types.ts";
import { silentLogger } from "../../src/core/logger.ts";
import { ProviderError } from "../../src/providers/errors.ts";
import { ProviderRegistry } from "../../src/providers/registry.ts";
import type { ChatRequest } from "../../src/providers/types.ts";
import { jsonResponse, mockFetch, setEnv } from "../provider-helpers.ts";

const ALPHA_ENV = "GGS_TEST_REGISTRY_ALPHA";
const BETA_ENV = "GGS_TEST_REGISTRY_BETA";
const GAMMA_ENV = "GGS_TEST_REGISTRY_GAMMA";

function openaiEntry(model: string, baseUrl: string, apiKeyEnv?: string): ProviderEntry {
  return {
    type: "openai-compatible",
    model,
    baseUrl,
    ...(apiKeyEnv ? { apiKeyEnv } : {}),
    timeoutMs: 1_000,
    maxRetries: 0,
  };
}

function registryConfig(
  entries: Record<string, ProviderEntry>,
  defaultProvider: string,
  fallbacks: string[] = [],
  agentModels: GgsConfig["agentModels"] = {},
): GgsConfig {
  const config = defaultConfig();
  config.providers.entries = entries;
  config.providers.default = defaultProvider;
  config.providers.fallbacks = fallbacks;
  config.agentModels = agentModels;
  return config;
}

function makeRegistry(config: GgsConfig): ProviderRegistry {
  return new ProviderRegistry(config, silentLogger);
}

const request: ChatRequest = { messages: [{ role: "user", content: "hello" }] };

const openaiSuccess = (content: string) =>
  jsonResponse({
    choices: [{ message: { content }, finish_reason: "stop" }],
    usage: { prompt_tokens: 2, completion_tokens: 1 },
  });

const serverError = () => jsonResponse({ error: { message: "unavailable" } }, 500);

test("registry uses the configured default provider", async (t) => {
  setEnv(t, ALPHA_ENV, "alpha-key");
  const config = registryConfig(
    {
      mock: { type: "mock", model: "ggs-deterministic-v1" },
      alpha: openaiEntry("alpha-model", "https://alpha.test/v1", ALPHA_ENV),
    },
    "mock",
  );
  const registry = makeRegistry(config);

  const result = await registry.chat("qa-engineer" as AgentId, request);

  assert.equal(result.provider, "mock");
  assert.deepEqual(result.fallbackChain, ["mock"]);
});

test("registry honours an agent-specific provider", async (t) => {
  setEnv(t, ALPHA_ENV, "alpha-key");
  const calls = mockFetch(t, () => openaiSuccess("alpha"));
  const config = registryConfig(
    {
      mock: { type: "mock", model: "ggs-deterministic-v1" },
      alpha: openaiEntry("alpha-model", "https://alpha.test/v1", ALPHA_ENV),
    },
    "mock",
    [],
    { "qa-engineer": { provider: "alpha" } } as GgsConfig["agentModels"],
  );
  const registry = makeRegistry(config);

  const result = await registry.chat("qa-engineer" as AgentId, request);

  assert.equal(result.provider, "alpha");
  assert.equal(result.response.content, "alpha");
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.url, "https://alpha.test/v1/chat/completions");
});

test("registry falls back after a retryable primary failure and records usage", async (t) => {
  setEnv(t, ALPHA_ENV, "alpha-key");
  setEnv(t, BETA_ENV, "beta-key");
  const calls = mockFetch(t, (url) =>
    url.startsWith("https://alpha.test/") ? serverError() : openaiSuccess("beta"),
  );
  const config = registryConfig(
    {
      alpha: openaiEntry("alpha-model", "https://alpha.test/v1", ALPHA_ENV),
      beta: openaiEntry("beta-model", "https://beta.test/v1", BETA_ENV),
    },
    "alpha",
    ["beta"],
  );
  const registry = makeRegistry(config);

  const result = await registry.chat("qa-engineer" as AgentId, request);

  assert.equal(result.provider, "beta");
  assert.deepEqual(result.fallbackChain, ["alpha", "beta"]);
  assert.equal(calls.length, 2);
  const usage = registry.usage();
  assert.equal(usage.alpha?.requests, 1);
  assert.equal(usage.alpha?.failures, 1);
  assert.equal(usage.beta?.requests, 1);
  assert.equal(usage.beta?.failures, 0);
  assert.equal(usage.beta?.inputTokens, 2);
  assert.equal(usage.beta?.outputTokens, 1);
});

test("registry reports failure when every provider in the chain fails", async (t) => {
  setEnv(t, ALPHA_ENV, "alpha-key");
  setEnv(t, BETA_ENV, "beta-key");
  const calls = mockFetch(t, () => serverError());
  const config = registryConfig(
    {
      alpha: openaiEntry("alpha-model", "https://alpha.test/v1", ALPHA_ENV),
      beta: openaiEntry("beta-model", "https://beta.test/v1", BETA_ENV),
    },
    "alpha",
    ["beta"],
  );
  const registry = makeRegistry(config);

  await assert.rejects(registry.chat("qa-engineer" as AgentId, request), (error: unknown) => {
    assert.ok(error instanceof ProviderError);
    assert.equal(error.retryable, true);
    assert.match(error.message, /No model provider available/);
    return true;
  });
  assert.equal(calls.length, 2);
  const usage = registry.usage();
  assert.equal(usage.alpha?.failures, 1);
  assert.equal(usage.beta?.failures, 1);
});

test("registry does not attempt fallback for a non-retryable request error", async (t) => {
  setEnv(t, ALPHA_ENV, "alpha-key");
  setEnv(t, BETA_ENV, "beta-key");
  const calls = mockFetch(t, (url) =>
    url.startsWith("https://alpha.test/")
      ? jsonResponse({ error: { message: "bad request" } }, 400)
      : openaiSuccess("beta"),
  );
  const config = registryConfig(
    {
      alpha: openaiEntry("alpha-model", "https://alpha.test/v1", ALPHA_ENV),
      beta: openaiEntry("beta-model", "https://beta.test/v1", BETA_ENV),
    },
    "alpha",
    ["beta"],
  );
  const registry = makeRegistry(config);

  await assert.rejects(registry.chat("qa-engineer" as AgentId, request), (error: unknown) => {
    assert.ok(error instanceof ProviderError);
    assert.equal(error.retryable, false);
    assert.equal(error.status, 400);
    return true;
  });
  assert.equal(calls.length, 1);
});

test("registry falls back when the primary provider is not configured with a key", async (t) => {
  setEnv(t, ALPHA_ENV, undefined);
  setEnv(t, BETA_ENV, "beta-key");
  const calls = mockFetch(t, () => openaiSuccess("beta"));
  const config = registryConfig(
    {
      alpha: openaiEntry("alpha-model", "https://alpha.test/v1", ALPHA_ENV),
      beta: openaiEntry("beta-model", "https://beta.test/v1", BETA_ENV),
    },
    "alpha",
    ["beta"],
  );
  const registry = makeRegistry(config);

  const result = await registry.chat("qa-engineer" as AgentId, request);

  assert.equal(result.provider, "beta");
  assert.deepEqual(result.fallbackChain, ["alpha", "beta"]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.url, "https://beta.test/v1/chat/completions");
});

test("registry falls back after an authentication failure", async (t) => {
  setEnv(t, ALPHA_ENV, "alpha-key");
  setEnv(t, BETA_ENV, "beta-key");
  const calls = mockFetch(t, (url) =>
    url.startsWith("https://alpha.test/")
      ? jsonResponse({ error: { message: "unauthorized" } }, 401)
      : openaiSuccess("beta"),
  );
  const config = registryConfig(
    {
      alpha: openaiEntry("alpha-model", "https://alpha.test/v1", ALPHA_ENV),
      beta: openaiEntry("beta-model", "https://beta.test/v1", BETA_ENV),
    },
    "alpha",
    ["beta"],
  );
  const registry = makeRegistry(config);

  const result = await registry.chat("qa-engineer" as AgentId, request);

  assert.equal(result.provider, "beta");
  assert.deepEqual(result.fallbackChain, ["alpha", "beta"]);
  assert.equal(calls.length, 2);
});

test("registry removes duplicate fallback entries", async (t) => {
  setEnv(t, ALPHA_ENV, "alpha-key");
  setEnv(t, BETA_ENV, "beta-key");
  setEnv(t, GAMMA_ENV, "gamma-key");
  const calls = mockFetch(t, (url) => {
    if (url.startsWith("https://gamma.test/")) return openaiSuccess("gamma");
    return serverError();
  });
  const config = registryConfig(
    {
      alpha: openaiEntry("alpha-model", "https://alpha.test/v1", ALPHA_ENV),
      beta: openaiEntry("beta-model", "https://beta.test/v1", BETA_ENV),
      gamma: openaiEntry("gamma-model", "https://gamma.test/v1", GAMMA_ENV),
    },
    "alpha",
    ["beta", "beta", "gamma"],
  );
  const registry = makeRegistry(config);

  const result = await registry.chat("qa-engineer" as AgentId, request);

  assert.equal(result.provider, "gamma");
  assert.deepEqual(result.fallbackChain, ["alpha", "beta", "gamma"]);
  assert.equal(calls.filter((call) => call.url.startsWith("https://beta.test/")).length, 1);
});

test("registry caches providers by provider id and effective model", () => {
  const config = registryConfig(
    {
      alpha: openaiEntry("alpha-model", "https://alpha.test/v1", ALPHA_ENV),
    },
    "alpha",
  );
  const registry = makeRegistry(config);

  const first = registry.get("alpha");
  const second = registry.get("alpha");
  const overridden = registry.get("alpha", "other-model");

  assert.equal(first, second);
  assert.notEqual(first, overridden);
  assert.equal(overridden.model, "other-model");
});

test("registry availability does not claim endpoint health from a key alone", (t) => {
  setEnv(t, ALPHA_ENV, "alpha-key");
  setEnv(t, BETA_ENV, undefined);
  const config = registryConfig(
    {
      mock: { type: "mock", model: "ggs-deterministic-v1" },
      alpha: openaiEntry("alpha-model", "https://alpha.test/v1", ALPHA_ENV),
      beta: openaiEntry("beta-model", "https://beta.test/v1", BETA_ENV),
      ollama: {
        type: "openai-compatible",
        model: "llama3.1",
        baseUrl: "http://127.0.0.1:11434/v1",
        timeoutMs: 1_000,
      },
    },
    "mock",
  );
  const registry = makeRegistry(config);
  const descriptions = registry.list();
  const byId = new Map(descriptions.map((description) => [description.id, description]));

  assert.equal(byId.get("mock")?.available, true);
  assert.equal(byId.get("mock")?.healthVerified, true);

  assert.equal(byId.get("alpha")?.available, true);
  assert.equal(byId.get("alpha")?.healthVerified, false);
  assert.match(byId.get("alpha")?.reason ?? "", /not verified/i);

  assert.equal(byId.get("beta")?.available, false);
  assert.equal(byId.get("beta")?.healthVerified, false);
  assert.match(byId.get("beta")?.reason ?? "", new RegExp(BETA_ENV));

  assert.equal(byId.get("ollama")?.available, true);
  assert.equal(byId.get("ollama")?.healthVerified, false);
  assert.match(byId.get("ollama")?.reason ?? "", /not verified/i);
});
