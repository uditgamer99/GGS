import { test } from "node:test";
import assert from "node:assert/strict";
import type { ProviderEntry } from "../../src/config.ts";
import { ProviderError } from "../../src/providers/errors.ts";
import { AnthropicProvider, anthropicTurns } from "../../src/providers/anthropic.ts";
import type { ChatRequest } from "../../src/providers/types.ts";
import { bodyOf, headersOf, jsonResponse, mockFetch, setEnv } from "../provider-helpers.ts";

const ENV = "GGS_TEST_ANTHROPIC_KEY";
const KEY = "sk-ant-test-1234567890";

function entry(overrides: Partial<ProviderEntry> = {}): ProviderEntry {
  return {
    type: "anthropic",
    model: "claude-sonnet-4-5",
    baseUrl: "https://anthropic.test",
    apiKeyEnv: ENV,
    timeoutMs: 1_000,
    maxRetries: 0,
    ...overrides,
  };
}

const provider = (overrides: Partial<ProviderEntry> = {}): AnthropicProvider =>
  new AnthropicProvider("anthropic", entry(overrides));

const simpleRequest = (messages: ChatRequest["messages"] = [{ role: "user", content: "hi" }]): ChatRequest => ({ messages });

const isProviderError = (code: string, retryable?: boolean) => (error: unknown): boolean => {
  assert.ok(error instanceof ProviderError, "expected a ProviderError");
  assert.equal(error.code, code);
  if (retryable !== undefined) assert.equal(error.retryable, retryable);
  return true;
};

test("Anthropic provider sends the correct endpoint, headers and serialized turns", async (t) => {
  setEnv(t, ENV, KEY);
  const calls = mockFetch(t, () =>
    jsonResponse({
      content: [{ type: "text", text: "done" }],
      stop_reason: "end_turn",
      usage: { input_tokens: 9, output_tokens: 4 },
    }),
  );

  const result = await provider().chat({
    messages: [
      { role: "system", content: "be brief" },
      { role: "system", content: "use tools" },
      { role: "user", content: "hello" },
      { role: "user", content: "again" },
      {
        role: "assistant",
        content: "",
        toolCalls: [{ id: "toolu_1", name: "read_file", arguments: { path: "a.ts" } }],
      },
      { role: "tool", toolCallId: "toolu_1", name: "read_file", content: "file content" },
    ],
    tools: [
      { name: "read_file", description: "Read a file", inputSchema: { type: "object" } },
    ],
    temperature: 0.1,
    maxTokens: 256,
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.url, "https://anthropic.test/v1/messages");
  const headers = headersOf(calls[0]!);
  assert.equal(headers["x-api-key"], KEY);
  assert.equal(headers["anthropic-version"], "2023-06-01");
  assert.equal(headers["content-type"], "application/json");

  const body = bodyOf(calls[0]!);
  assert.equal(body.model, "claude-sonnet-4-5");
  assert.equal(body.max_tokens, 256);
  assert.equal(body.temperature, 0.1);
  assert.equal(body.system, "be brief\n\nuse tools");
  assert.deepEqual(body.messages, [
    {
      role: "user",
      content: [
        { type: "text", text: "hello" },
        { type: "text", text: "again" },
      ],
    },
    {
      role: "assistant",
      content: [{ type: "tool_use", id: "toolu_1", name: "read_file", input: { path: "a.ts" } }],
    },
    {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "file content" }],
    },
  ]);
  assert.deepEqual(body.tools, [
    { name: "read_file", description: "Read a file", input_schema: { type: "object" } },
  ]);
  assert.equal(result.content, "done");
  assert.equal(result.finishReason, "end_turn");
  assert.deepEqual(result.usage, { inputTokens: 9, outputTokens: 4 });
});

test("Anthropic provider parses text and tool-use blocks", async (t) => {
  setEnv(t, ENV, KEY);
  mockFetch(t, () =>
    jsonResponse({
      content: [
        { type: "text", text: "thinking" },
        { type: "tool_use", id: "toolu_abc", name: "read_file", input: { path: "a.ts" } },
        { type: "tool_use", name: "list_dir", input: {} },
      ],
      stop_reason: "tool_use",
      usage: { input_tokens: 1, output_tokens: 2 },
    }),
  );

  const result = await provider().chat(simpleRequest());

  assert.equal(result.content, "thinking");
  assert.equal(result.toolCalls.length, 2);
  assert.deepEqual(result.toolCalls[0], {
    id: "toolu_abc",
    name: "read_file",
    arguments: { path: "a.ts" },
  });
  assert.ok(result.toolCalls[1]?.id && result.toolCalls[1].id.length > 0);
});

test("anthropicTurns serializes assistant tool calls and tool results", () => {
  const turns = anthropicTurns([
    {
      role: "assistant",
      content: "",
      toolCalls: [{ id: "toolu_1", name: "read_file", arguments: { path: "a.ts" } }],
    },
    { role: "tool", toolCallId: "toolu_1", name: "read_file", content: "file content" },
  ]);

  assert.equal(turns.length, 2);
  assert.equal(turns[0]?.role, "assistant");
  assert.deepEqual(turns[0]?.content, [
    { type: "tool_use", id: "toolu_1", name: "read_file", input: { path: "a.ts" } },
  ]);
  assert.equal(turns[1]?.role, "user");
  assert.deepEqual(turns[1]?.content, [
    { type: "tool_result", tool_use_id: "toolu_1", content: "file content" },
  ]);
});

test("anthropicTurns resolves a missing tool-call id from the preceding assistant turn", () => {
  const turns = anthropicTurns([
    {
      role: "assistant",
      content: "",
      toolCalls: [{ id: "toolu_1", name: "read_file", arguments: {} }],
    },
    { role: "tool", name: "read_file", content: "file content" },
  ]);

  assert.deepEqual(turns[1]?.content, [
    { type: "tool_result", tool_use_id: "toolu_1", content: "file content" },
  ]);
});

test("Anthropic provider rejects malformed tool inputs and responses", async (t) => {
  setEnv(t, ENV, KEY);
  let body: unknown = {
    content: [{ type: "tool_use", id: "toolu_1", name: "read_file", input: [] }],
  };
  mockFetch(t, () => jsonResponse(body));

  await assert.rejects(provider().chat(simpleRequest()), isProviderError("provider.invalid_response", false));

  body = { content: "not blocks" };
  await assert.rejects(provider().chat(simpleRequest()), isProviderError("provider.invalid_response", false));
});

test("Anthropic provider reports API errors without leaking credentials", async (t) => {
  setEnv(t, ENV, KEY);
  mockFetch(t, () =>
    jsonResponse({ error: { message: "bad key AIzaSyD-abcdefghijklmnopqrstuv" } }, 401),
  );

  await assert.rejects(provider().chat(simpleRequest()), (error: unknown) => {
    assert.ok(error instanceof ProviderError);
    assert.equal(error.retryable, false);
    assert.equal(error.status, 401);
    assert.ok(!error.message.includes("AIzaSyD-abcdefghijklmnopqrstuv"));
    return true;
  });
});

test("Anthropic provider refuses a missing key without making a request", async (t) => {
  setEnv(t, ENV, undefined);
  const calls = mockFetch(t, () => jsonResponse({ content: [] }));

  await assert.rejects(provider().chat(simpleRequest()), /GGS_TEST_ANTHROPIC_KEY/);
  assert.equal(calls.length, 0);
});
