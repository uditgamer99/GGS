import type { AgentId } from "../core/types.ts";
import type { GgsConfig, ProviderEntry } from "../config.ts";
import type { Logger } from "../core/logger.ts";
import { redact } from "../core/redact.ts";
import { ProviderError, isProviderError } from "./errors.ts";
import type { ChatRequest, ChatResponse, ModelProvider } from "./types.ts";
import { MockProvider } from "./mock.ts";
import { OpenAICompatibleProvider } from "./openai.ts";
import { AnthropicProvider } from "./anthropic.ts";
import { GoogleProvider } from "./google.ts";

export type ProviderDescription = {
  id: string;
  type: string;
  model: string;
  /** The provider is configured well enough to be attempted. */
  available: boolean;
  /** Endpoint health was actually verified (only true for the in-process mock). */
  healthVerified: boolean;
  reason?: string;
};

export type ProviderChatResult = {
  response: ChatResponse;
  provider: string;
  fallbackChain: string[];
};

type ProviderErrorCode = "provider.unavailable" | "provider.rate_limited" | "provider.invalid_response";

function providerCode(error: ProviderError): ProviderErrorCode {
  if (error.code === "provider.rate_limited" || error.code === "provider.invalid_response") {
    return error.code;
  }
  return "provider.unavailable";
}

/**
 * Fallback is useful for transient failures and for a provider that is simply
 * not configured (for example a missing key). It is not useful for a rejected
 * request or a malformed response: the same request would usually fail again.
 * Authentication failures are allowed to fall through to another provider.
 */
function shouldFallback(error: ProviderError): boolean {
  if (error.retryable) return true;
  if (error.code === "provider.unavailable" && error.status === undefined) return true;
  return error.status === 401 || error.status === 403 || error.status === 404;
}

type UsageStat = {
  requests: number;
  failures: number;
  inputTokens: number;
  outputTokens: number;
};

function createProvider(id: string, entry: ProviderEntry): ModelProvider {
  switch (entry.type) {
    case "mock":
      return new MockProvider(id);
    case "openai-compatible":
      return new OpenAICompatibleProvider(id, entry);
    case "anthropic":
      return new AnthropicProvider(id, entry);
    case "google":
      return new GoogleProvider(id, entry);
    default:
      throw new ProviderError(id, "provider.unavailable", `Unknown provider type: ${String(entry.type)}`);
  }
}

export class ProviderRegistry {
  readonly #providers = new Map<string, ModelProvider>();
  readonly #usage = new Map<string, UsageStat>();
  readonly config: GgsConfig;
  readonly logger: Logger;

  constructor(config: GgsConfig, logger: Logger) {
    this.config = config;
    this.logger = logger;
  }

  list(): ProviderDescription[] {
    return Object.entries(this.config.providers.entries).map(([id, entry]) => {
      const availability = this.availability(id, entry);
      return {
        id,
        type: entry.type,
        model: entry.model,
        available: availability.available,
        healthVerified: availability.healthVerified,
        ...(availability.reason !== undefined ? { reason: availability.reason } : {}),
      };
    });
  }

  get(providerId: string, modelOverride?: string): ModelProvider {
    const entry = this.config.providers.entries[providerId];
    if (!entry) {
      throw new ProviderError(
        providerId,
        "provider.unavailable",
        `Provider "${providerId}" is not configured.`,
      );
    }
    const effective: ProviderEntry = modelOverride ? { ...entry, model: modelOverride } : entry;
    const cacheKey = `${providerId}::${effective.model}`;
    const existing = this.#providers.get(cacheKey);
    if (existing) return existing;
    const provider = createProvider(providerId, effective);
    this.#providers.set(cacheKey, provider);
    return provider;
  }

  /** Chat with the primary provider, then configured fallbacks. */
  async chat(agentId: AgentId, request: ChatRequest, preferred?: { provider?: string; model?: string }): Promise<ProviderChatResult> {
    const configured = this.config.agentModels[agentId];
    const primary = preferred?.provider ?? configured?.provider ?? this.config.providers.default;
    const model = preferred?.model ?? configured?.model;
    const chain = [...new Set([primary, ...this.config.providers.fallbacks])];
    const tried: string[] = [];
    let lastError: ProviderError | undefined;

    for (let index = 0; index < chain.length; index += 1) {
      const providerId = chain[index]!;
      tried.push(providerId);
      try {
        const provider = this.get(providerId, providerId === primary ? model : undefined);
        const response = await provider.chat(request);
        this.recordUsage(providerId, response, false);
        if (tried.length > 1) {
          this.logger.warn("Provider fallback succeeded", { agentId, chain: tried.join(" -> ") });
        }
        return { response, provider: providerId, fallbackChain: tried };
      } catch (error) {
        const providerError = isProviderError(error)
          ? error
          : new ProviderError(providerId, "provider.unavailable", error instanceof Error ? error.message : "unknown provider error");
        lastError = providerError;
        this.recordFailure(providerId);
        this.logger.warn(`Provider ${providerId} unavailable`, { agentId, code: providerError.code, message: providerError.message });
        if (!shouldFallback(providerError)) {
          throw new ProviderError(
            providerId,
            providerCode(providerError),
            `Provider "${providerId}" failed for ${agentId}: ${redact(providerError.message)}`,
            {
              retryable: providerError.retryable,
              ...(providerError.status !== undefined ? { status: providerError.status } : {}),
            },
          );
        }
      }
    }

    throw new ProviderError(
      primary,
      lastError ? providerCode(lastError) : "provider.unavailable",
      `No model provider available for ${agentId}. Tried: ${tried.join(", ")}. Last error: ${redact(lastError?.message ?? "none")}`,
      {
        retryable: lastError?.retryable ?? false,
        ...(lastError?.status !== undefined ? { status: lastError.status } : {}),
      },
    );
  }

  usage(): Record<string, UsageStat> {
    return Object.fromEntries([...this.#usage.entries()].map(([key, value]) => [key, { ...value }]));
  }

  private availability(providerId: string, entry: ProviderEntry): { available: boolean; healthVerified: boolean; reason?: string } {
    if (entry.type === "mock") return { available: true, healthVerified: true };
    const envName = entry.apiKeyEnv;
    if (envName && !process.env[envName]) {
      return {
        available: false,
        healthVerified: false,
        reason: `Set ${envName} to enable this provider. Endpoint health is NOT verified.`,
      };
    }
    if (envName) {
      return {
        available: true,
        healthVerified: false,
        reason: `${envName} is set, but endpoint health is NOT verified.`,
      };
    }
    return {
      available: true,
      healthVerified: false,
      reason: `Endpoint ${entry.baseUrl ?? providerId} is configured, but its health is NOT verified.`,
    };
  }

  private recordUsage(providerId: string, response: ChatResponse, failed: boolean): void {
    const stat = this.#usage.get(providerId) ?? { requests: 0, failures: 0, inputTokens: 0, outputTokens: 0 };
    stat.requests += 1;
    if (failed) stat.failures += 1;
    stat.inputTokens += response.usage?.inputTokens ?? 0;
    stat.outputTokens += response.usage?.outputTokens ?? 0;
    this.#usage.set(providerId, stat);
  }

  private recordFailure(providerId: string): void {
    const stat = this.#usage.get(providerId) ?? { requests: 0, failures: 0, inputTokens: 0, outputTokens: 0 };
    stat.requests += 1;
    stat.failures += 1;
    this.#usage.set(providerId, stat);
  }
}
