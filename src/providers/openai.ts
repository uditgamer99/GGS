import type { ProviderEntry } from "../config.ts";
import { ProviderError } from "./errors.ts";
import { postJson } from "./http.ts";
import type {
  ChatMessage,
  ChatRequest,
  ChatResponse,
  ModelProvider,
  ProviderToolCall,
} from "./types.ts";

type OpenAIMessage = Record<string, unknown>;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Reasoning models reject max_tokens and custom temperature values. */
function isReasoningModel(model: string): boolean {
  return /^(o1|o3|o4|gpt-5)/i.test(model);
}

/** Loopback and private-network hosts may legitimately use plain HTTP. */
function isLocalOrPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) return true;
  if (host === "::1" || host === "0.0.0.0") return true;
  if (/^127\./.test(host)) return true;
  if (/^10\./.test(host)) return true;
  if (/^192\.168\./.test(host)) return true;
  return /^172\.(1[6-9]|2\d|3[01])\./.test(host);
}

function assertEndpointIsSafe(id: string, baseUrl: string): void {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new ProviderError(id, "provider.unavailable", `Provider "${id}" has an invalid base URL.`);
  }
  if (url.protocol !== "https:" && !isLocalOrPrivateHost(url.hostname)) {
    throw new ProviderError(
      id,
      "provider.unavailable",
      `Provider "${id}" uses plain HTTP for a remote endpoint without apiKeyEnv. Use HTTPS or a local/private host.`,
    );
  }
}

function toOpenAIMessages(messages: ChatMessage[]): OpenAIMessage[] {
  return messages.map((message) => {
    if (message.role === "tool") {
      return {
        role: "tool",
        tool_call_id: message.toolCallId ?? message.name ?? "unknown",
        content: message.content,
      };
    }
    if (message.role === "assistant" && message.toolCalls && message.toolCalls.length > 0) {
      return {
        role: "assistant",
        content: message.content.length > 0 ? message.content : null,
        tool_calls: message.toolCalls.map((call) => ({
          id: call.id,
          type: "function",
          function: { name: call.name, arguments: JSON.stringify(call.arguments) },
        })),
      };
    }
    return { role: message.role, content: message.content };
  });
}

function parseToolCalls(raw: unknown, providerId: string): ProviderToolCall[] {
  if (!Array.isArray(raw)) return [];
  const calls: ProviderToolCall[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    const fn = record.function;
    if (!isPlainObject(fn) || typeof fn.name !== "string" || fn.name.length === 0) continue;
    let args: Record<string, unknown> = {};
    const rawArguments = fn.arguments;
    if (typeof rawArguments === "string") {
      const trimmed = rawArguments.trim();
      if (trimmed.length > 0) {
        let parsed: unknown;
        try {
          parsed = JSON.parse(trimmed);
        } catch {
          throw new ProviderError(
            providerId,
            "provider.invalid_response",
            `Tool call "${fn.name}" had invalid JSON arguments`,
          );
        }
        if (!isPlainObject(parsed)) {
          throw new ProviderError(
            providerId,
            "provider.invalid_response",
            `Tool call "${fn.name}" arguments must be a JSON object`,
          );
        }
        args = parsed;
      }
    } else if (isPlainObject(rawArguments)) {
      args = rawArguments;
    } else if (rawArguments !== undefined) {
      throw new ProviderError(
        providerId,
        "provider.invalid_response",
        `Tool call "${fn.name}" arguments must be a JSON object`,
      );
    }
    calls.push({
      id: typeof record.id === "string" && record.id.length > 0 ? record.id : `call_${calls.length}_${Date.now().toString(36)}`,
      name: fn.name,
      arguments: args,
    });
  }
  return calls;
}

/**
 * OpenAI-compatible chat-completions adapter. Works with OpenAI, Azure-style
 * gateways, OpenRouter, Ollama and other compatible local servers.
 */
export class OpenAICompatibleProvider implements ModelProvider {
  readonly id: string;
  readonly type = "openai-compatible";
  readonly model: string;
  readonly supportsTools = true;
  readonly #entry: ProviderEntry;
  readonly #baseUrl: string;

  constructor(id: string, entry: ProviderEntry) {
    this.id = id;
    this.#entry = entry;
    this.model = entry.model;
    this.#baseUrl = (entry.baseUrl ?? "https://api.openai.com/v1").replace(/\/+$/, "");
  }

  async chat(request: ChatRequest): Promise<ChatResponse> {
    const headers: Record<string, string> = {};
    if (this.#entry.apiKeyEnv) {
      const key = process.env[this.#entry.apiKeyEnv];
      if (!key) {
        throw new ProviderError(
          this.id,
          "provider.unavailable",
          `Provider "${this.id}" is unavailable: environment variable ${this.#entry.apiKeyEnv} is not set.`,
        );
      }
      headers.authorization = `Bearer ${key}`;
    } else {
      // Unauthenticated endpoints are only trusted over HTTPS or on a local /
      // private network (for example an Ollama server at 127.0.0.1:11434).
      assertEndpointIsSafe(this.id, this.#baseUrl);
    }

    const body: Record<string, unknown> = {
      model: this.model,
      messages: toOpenAIMessages(request.messages),
    };
    if (isReasoningModel(this.model)) {
      body.max_completion_tokens = request.maxTokens ?? 4000;
      if (request.temperature === 1) body.temperature = 1;
    } else {
      body.temperature = request.temperature ?? 0.2;
      body.max_tokens = request.maxTokens ?? 4000;
    }
    if (request.tools && request.tools.length > 0) {
      body.tools = request.tools.map((tool) => ({
        type: "function",
        function: {
          name: tool.name,
          description: tool.description,
          parameters: tool.inputSchema,
        },
      }));
      body.tool_choice = "auto";
    }

    const { json } = await postJson({
      url: `${this.#baseUrl}/chat/completions`,
      headers,
      body,
      timeoutMs: this.#entry.timeoutMs ?? 90_000,
      maxRetries: this.#entry.maxRetries ?? 0,
      provider: this.id,
    });

    const choices = json.choices as Array<Record<string, unknown>> | undefined;
    const choice = choices?.[0];
    const message = choice?.message as Record<string, unknown> | undefined;
    if (!message) {
      throw new ProviderError(this.id, "provider.invalid_response", "Provider returned no message");
    }
    const content = typeof message.content === "string" ? message.content : "";
    const usage = json.usage as Record<string, unknown> | undefined;
    return {
      content,
      toolCalls: parseToolCalls(message.tool_calls, this.id),
      provider: this.id,
      model: this.model,
      ...(typeof choice?.finish_reason === "string" ? { finishReason: choice.finish_reason } : {}),
      usage: {
        ...(typeof usage?.prompt_tokens === "number" ? { inputTokens: usage.prompt_tokens } : {}),
        ...(typeof usage?.completion_tokens === "number" ? { outputTokens: usage.completion_tokens } : {}),
      },
    };
  }
}
