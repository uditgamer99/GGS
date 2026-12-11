import type { ProviderEntry } from "../config.ts";
import { ProviderError } from "./errors.ts";
import { postJson } from "./http.ts";
import type { ChatMessage, ChatRequest, ChatResponse, ModelProvider, ProviderToolCall } from "./types.ts";

type ContentBlock = Record<string, unknown>;

export type AnthropicTurn = { role: "user" | "assistant"; content: ContentBlock[] };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Anthropic takes the system prompt as one top-level string field. */
export function anthropicSystem(messages: ChatMessage[]): string {
  return messages
    .filter((message) => message.role === "system")
    .map((message) => message.content)
    .join("\n\n");
}

/**
 * Build Anthropic Messages turns. Consecutive same-role messages are merged,
 * assistant tool calls become `tool_use` blocks and tool results become
 * `tool_result` blocks. This helper is shared by the request path and tests so
 * both can never drift apart.
 */
export function anthropicTurns(messages: ChatMessage[]): AnthropicTurn[] {
  const turns: AnthropicTurn[] = [];
  const pendingCalls = new Map<string, string>();
  const append = (role: "user" | "assistant", blocks: ContentBlock[]): void => {
    if (blocks.length === 0) return;
    const last = turns[turns.length - 1];
    if (last && last.role === role) last.content.push(...blocks);
    else turns.push({ role, content: blocks });
  };

  for (const message of messages) {
    if (message.role === "system") continue;

    if (message.role === "tool") {
      let toolUseId = message.toolCallId;
      if (!toolUseId && message.name) {
        for (const [id, name] of pendingCalls) {
          if (name === message.name) {
            toolUseId = id;
            break;
          }
        }
      }
      if (!toolUseId) toolUseId = "unknown";
      pendingCalls.delete(toolUseId);
      append("user", [
        { type: "tool_result", tool_use_id: toolUseId, content: message.content },
      ]);
    } else if (message.role === "assistant") {
      const blocks: ContentBlock[] = [];
      if (message.content.length > 0) blocks.push({ type: "text", text: message.content });
      for (const call of message.toolCalls ?? []) {
        if (!isPlainObject(call.arguments)) {
          throw new ProviderError(
            "anthropic",
            "provider.invalid_response",
            `Assistant tool call "${call.name}" arguments must be an object`,
          );
        }
        blocks.push({ type: "tool_use", id: call.id, name: call.name, input: call.arguments });
        pendingCalls.set(call.id, call.name);
      }
      if (blocks.length === 0) blocks.push({ type: "text", text: "(no output)" });
      append("assistant", blocks);
    } else {
      append("user", [{ type: "text", text: message.content }]);
    }
  }

  return turns;
}

/**
 * Anthropic Messages API adapter. Tool calls are translated both ways; the
 * system prompt is a top-level field and consecutive same-role turns are merged.
 */
export class AnthropicProvider implements ModelProvider {
  readonly id: string;
  readonly type = "anthropic";
  readonly model: string;
  readonly supportsTools = true;
  readonly #entry: ProviderEntry;
  readonly #baseUrl: string;

  constructor(id: string, entry: ProviderEntry) {
    this.id = id;
    this.#entry = entry;
    this.model = entry.model;
    this.#baseUrl = (entry.baseUrl ?? "https://api.anthropic.com").replace(/\/+$/, "");
  }

  async chat(request: ChatRequest): Promise<ChatResponse> {
    const envName = this.#entry.apiKeyEnv ?? "ANTHROPIC_API_KEY";
    const key = process.env[envName];
    if (!key) {
      throw new ProviderError(
        this.id,
        "provider.unavailable",
        `Provider "${this.id}" is unavailable: environment variable ${envName} is not set.`,
      );
    }

    const system = anthropicSystem(request.messages);
    const turns = anthropicTurns(request.messages);

    const body: Record<string, unknown> = {
      model: this.model,
      max_tokens: request.maxTokens ?? 4096,
      temperature: request.temperature ?? 0.2,
      messages: turns,
    };
    if (system.length > 0) body.system = system;
    if (request.tools && request.tools.length > 0) {
      body.tools = request.tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        input_schema: tool.inputSchema,
      }));
    }

    const { json } = await postJson({
      url: `${this.#baseUrl}/v1/messages`,
      headers: {
        "x-api-key": key,
        "anthropic-version": "2023-06-01",
      },
      body,
      timeoutMs: this.#entry.timeoutMs ?? 90_000,
      maxRetries: this.#entry.maxRetries ?? 0,
      provider: this.id,
    });

    const content = json.content;
    if (!Array.isArray(content)) {
      throw new ProviderError(this.id, "provider.invalid_response", "Anthropic response had no content blocks");
    }
    let text = "";
    const toolCalls: ProviderToolCall[] = [];
    for (const block of content) {
      if (!block || typeof block !== "object") continue;
      const record = block as Record<string, unknown>;
      if (record.type === "text" && typeof record.text === "string") text += record.text;
      if (record.type === "tool_use" && typeof record.name === "string") {
        if (record.input !== undefined && !isPlainObject(record.input)) {
          throw new ProviderError(
            this.id,
            "provider.invalid_response",
            `Anthropic tool call "${record.name}" had malformed arguments`,
          );
        }
        toolCalls.push({
          id:
            typeof record.id === "string" && record.id.length > 0
              ? record.id
              : `tool_${toolCalls.length}_${Date.now().toString(36)}`,
          name: record.name,
          arguments: isPlainObject(record.input) ? record.input : {},
        });
      }
    }
    const usage = json.usage as Record<string, unknown> | undefined;
    return {
      content: text,
      toolCalls,
      provider: this.id,
      model: this.model,
      ...(typeof json.stop_reason === "string" ? { finishReason: json.stop_reason } : {}),
      usage: {
        ...(typeof usage?.input_tokens === "number" ? { inputTokens: usage.input_tokens } : {}),
        ...(typeof usage?.output_tokens === "number" ? { outputTokens: usage.output_tokens } : {}),
      },
    };
  }
}
