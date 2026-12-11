import type { ProviderEntry } from "../config.ts";
import { ProviderError } from "./errors.ts";
import { postJson } from "./http.ts";
import type { ChatMessage, ChatRequest, ChatResponse, ModelProvider, ProviderToolCall } from "./types.ts";

type Part = Record<string, unknown>;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Native Google Gemini adapter (generateContent). Uses an API key from an
 * environment variable; the key is only sent in the query string and never
 * included in errors or logs.
 */
export class GoogleProvider implements ModelProvider {
  readonly id: string;
  readonly type = "google";
  readonly model: string;
  readonly supportsTools = true;
  readonly #entry: ProviderEntry;
  readonly #baseUrl: string;

  constructor(id: string, entry: ProviderEntry) {
    this.id = id;
    this.#entry = entry;
    this.model = entry.model;
    this.#baseUrl = (entry.baseUrl ?? "https://generativelanguage.googleapis.com/v1beta").replace(/\/+$/, "");
  }

  async chat(request: ChatRequest): Promise<ChatResponse> {
    const envName = this.#entry.apiKeyEnv ?? "GOOGLE_API_KEY";
    const key = process.env[envName];
    if (!key) {
      throw new ProviderError(
        this.id,
        "provider.unavailable",
        `Provider "${this.id}" is unavailable: environment variable ${envName} is not set.`,
      );
    }

    const system = request.messages
      .filter((message) => message.role === "system")
      .map((message) => message.content)
      .join("\n\n");

    const contents: Array<{ role: "user" | "model"; parts: Part[] }> = [];
    const callNames = new Map<string, string>();
    const append = (role: "user" | "model", parts: Part[]): void => {
      if (parts.length === 0) return;
      const last = contents[contents.length - 1];
      if (last && last.role === role) last.parts.push(...parts);
      else contents.push({ role, parts });
    };

    for (const message of request.messages) {
      if (message.role === "system") continue;

      if (message.role === "tool") {
        const name =
          message.name ??
          (message.toolCallId ? callNames.get(message.toolCallId) : undefined) ??
          "tool";
        append("user", [
          { functionResponse: { name, response: { result: message.content } } },
        ]);
        continue;
      }

      const role = message.role === "assistant" ? "model" : "user";
      const parts: Part[] = [];
      if (message.content.length > 0) parts.push({ text: message.content });
      for (const call of message.toolCalls ?? []) {
        if (!isPlainObject(call.arguments)) {
          throw new ProviderError(
            this.id,
            "provider.invalid_response",
            `Assistant tool call "${call.name}" arguments must be an object`,
          );
        }
        parts.push({ functionCall: { name: call.name, args: call.arguments } });
        callNames.set(call.id, call.name);
      }
      if (parts.length === 0) parts.push({ text: "(no output)" });
      append(role, parts);
    }

    const body: Record<string, unknown> = {
      contents,
      generationConfig: {
        temperature: request.temperature ?? 0.2,
        maxOutputTokens: request.maxTokens ?? 4096,
      },
    };
    if (system.length > 0) body.systemInstruction = { parts: [{ text: system }] };
    if (request.tools && request.tools.length > 0) {
      body.tools = [
        {
          functionDeclarations: request.tools.map((tool) => ({
            name: tool.name,
            description: tool.description,
            parameters: tool.inputSchema,
          })),
        },
      ];
    }

    const { json } = await postJson({
      url: `${this.#baseUrl}/models/${encodeURIComponent(this.model)}:generateContent?key=${encodeURIComponent(key)}`,
      headers: {},
      body,
      timeoutMs: this.#entry.timeoutMs ?? 90_000,
      maxRetries: this.#entry.maxRetries ?? 0,
      provider: this.id,
    });

    const candidates = json.candidates;
    if (!Array.isArray(candidates) || candidates.length === 0) {
      throw new ProviderError(this.id, "provider.invalid_response", "Google response had no candidates");
    }
    const candidate = candidates[0];
    if (!isPlainObject(candidate)) {
      throw new ProviderError(this.id, "provider.invalid_response", "Google response had a malformed candidate");
    }

    let parts: Array<Record<string, unknown>> = [];
    if (candidate.content !== undefined) {
      if (!isPlainObject(candidate.content) || !Array.isArray(candidate.content.parts)) {
        throw new ProviderError(this.id, "provider.invalid_response", "Google response had malformed content");
      }
      parts = candidate.content.parts.filter(
        (part): part is Record<string, unknown> => isPlainObject(part),
      );
    }

    let text = "";
    const toolCalls: ProviderToolCall[] = [];
    for (const part of parts) {
      if (typeof part.text === "string") text += part.text;
      const fn = part.functionCall;
      if (!isPlainObject(fn) || typeof fn.name !== "string") continue;
      if (fn.args !== undefined && !isPlainObject(fn.args)) {
        throw new ProviderError(
          this.id,
          "provider.invalid_response",
          `Google tool call "${fn.name}" had malformed arguments`,
        );
      }
      toolCalls.push({
        id: `call_${toolCalls.length}_${Date.now().toString(36)}`,
        name: fn.name,
        arguments: isPlainObject(fn.args) ? fn.args : {},
      });
    }

    const usage = json.usageMetadata as Record<string, unknown> | undefined;
    return {
      content: text,
      toolCalls,
      provider: this.id,
      model: this.model,
      ...(typeof candidate.finishReason === "string" ? { finishReason: candidate.finishReason } : {}),
      usage: {
        ...(typeof usage?.promptTokenCount === "number" ? { inputTokens: usage.promptTokenCount } : {}),
        ...(typeof usage?.candidatesTokenCount === "number" ? { outputTokens: usage.candidatesTokenCount } : {}),
      },
    };
  }
}
