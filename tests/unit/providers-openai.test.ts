import { test } from "node:test";
import assert from "node:assert/strict";
import type { ProviderEntry } from "../../src/config.ts";
import { ProviderError } from "../../src/providers/errors.ts";
import { OpenAICompatibleProvider } from "../../src/providers/openai.ts";
import type { ChatRequest } from "../../src/providers/types.ts";
import { bodyOf, headersOf, jsonResponse, mockFetch, setEnv } from "../provider-helpers.ts";

const ENV = "GGS_TEST_OPENAI_KEY";
const KEY = "sk-test-unit-1234567890";

function entry(overrides: Partial<ProviderEntry> = {}): ProviderEntry {
  return {
    type: "openai-compatible",
    model: "gpt-4o-mini",
    baseUrl: "https://openai.test/v1",
    apiKeyEnv: ENV,
    timeoutMs: 1_000,
    maxRetries: 0,
    ...overrides,
  };
}

function provider(overrides: Partial<ProviderEntry> = {}): OpenAICompatibleProvider {
  return new OpenAICompatibleProvider("openai", entry(overrides));
}

const simpleRequest = (messages: ChatRequest["messages"] = [{ role: "user", content: "hi" }]): ChatRequest => ({ messages });

const isProviderError = (code: string, retryable?: boolean) => (error: unknown): boolean => {
  assert.ok(error instanceof ProviderError, "expected a ProviderError");
  assert.equal(error.code, code);
  if (retryable !== undefined) assert.equal(error.retryable, retryable);
  return true;
};

test("OpenAI-compatible provider sends the correct URL, headers and messages", async (t) => {
  setEnv(t, ENV, KEY);
  const calls = mockFetch(t, () =>
    jsonResponse({
      choices: [{ message: { content: "done" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 7, completion_tokens: 3 },
    }),
  );

  const result = await provider().chat({
    messages: [
      { role: "system", content: "be brief" },
      { role: "user", content: "hello" },
      {
        role: "assistant",
        content: "",
        toolCalls: [{ id: "call_1", name: "read_file", arguments: { path: "a.ts" } }],
      },
      { role: "tool", toolCallId: "call_1", name: "read_file", content: "file content" },
    ],
    tools: [
      {
        name: "read_file",
        description: "Read a file",
        inputSchema: { type: "object", properties: { path: { type: "string" } } },
      },
    ],
    temperature: 0.1,
    maxTokens: 128,
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.url, "https://openai.test/v1/chat/completions");
  const headers = headersOf(calls[0]!);
  assert.equal(headers.authorization, `Bearer ${KEY}`);
  assert.equal(headers["content-type"], "application/json");

  const body = bodyOf(calls[0]!);
  assert.equal(body.model, "gpt-4o-mini");
  assert.equal(body.temperature, 0.1);
  assert.equal(body.max_tokens, 128);
  assert.deepEqual(body.messages, [
    { role: "system", content: "be brief" },
    { role: "user", content: "hello" },
    {
      role: "assistant",
      content: null,
      tool_calls: [
        {
          id: "call_1",
          type: "function",
          function: { name: "read_file", arguments: JSON.stringify({ path: "a.ts" }) },
        },
      ],
    },
    { role: "tool", tool_call_id: "call_1", content: "file content" },
  ]);
  assert.deepEqual(body.tools, [
    {
      type: "function",
      function: {
        name: "read_file",
        description: "Read a file",
        parameters: { type: "object", properties: { path: { type: "string" } } },
      },
    },
  ]);
  assert.equal(body.tool_choice, "auto");
  assert.equal(result.content, "done");
  assert.equal(result.finishReason, "stop");
  assert.deepEqual(result.usage, { inputTokens: 7, outputTokens: 3 });
});

test("OpenAI-compatible provider parses tool calls and falls back to a generated id", async (t) => {
  setEnv(t, ENV, KEY);
  mockFetch(t, () =>
    jsonResponse({
      choices: [
        {
          message: {
            content: null,
            tool_calls: [
              { id: "call_abc", function: { name: "read_file", arguments: '{"path":"a.ts"}' } },
              { function: { name: "list_dir", arguments: "{}" } },
            ],
          },
          finish_reason: "tool_calls",
        },
      ],
    }),
  );

  const result = await provider().chat(simpleRequest());

  assert.equal(result.content, "");
  assert.equal(result.toolCalls.length, 2);
  assert.deepEqual(result.toolCalls[0], {
    id: "call_abc",
    name: "read_file",
    arguments: { path: "a.ts" },
  });
  assert.equal(result.toolCalls[1]?.name, "list_dir");
  assert.ok(result.toolCalls[1]?.id && result.toolCalls[1].id.length > 0);
});

test("OpenAI-compatible provider rejects malformed tool arguments", async (t) => {
  setEnv(t, ENV, KEY);
  let args = "";
  mockFetch(t, () =>
    jsonResponse({
      choices: [{ message: { tool_calls: [{ id: "call_1", function: { name: "read_file", arguments: args } }] } }],
    }),
  );

  for (const invalid of ['["path"]', "null", '"text"', "{broken"]) {
    args = invalid;
    await assert.rejects(provider().chat(simpleRequest()), isProviderError("provider.invalid_response", false));
  }
});

test("OpenAI-compatible provider selects model-specific token parameters", async (t) => {
  setEnv(t, ENV, KEY);
  const calls = mockFetch(t, () => jsonResponse({ choices: [{ message: { content: "ok" } }] }));

  for (const model of ["o1-mini", "o3-mini", "o4-mini", "gpt-5"]) {
    await provider({ model }).chat(simpleRequest([{ role: "user", content: "hi" }]));
  }

  for (const [index, model] of ["o1-mini", "o3-mini", "o4-mini", "gpt-5"].entries()) {
    const body = bodyOf(calls[index]!);
    assert.equal(body.max_completion_tokens, 4000, `${model} should use max_completion_tokens`);
    assert.equal(body.max_tokens, undefined, `${model} must not send max_tokens`);
    assert.equal(body.temperature, undefined, `${model} must not send a custom temperature`);
  }
});

test("OpenAI-compatible provider reports API errors without leaking credentials", async (t) => {
  setEnv(t, ENV, KEY);
  let mode: "400" | "429" | "401" = "400";
  mockFetch(t, () => {
    if (mode === "429") return jsonResponse({ error: { message: "slow down" } }, 429, { "retry-after": "0" });
    if (mode === "401") {
      return jsonResponse({ error: { message: "Incorrect key AIzaSyD-abcdefghijklmnopqrstuv" } }, 401);
    }
    return jsonResponse({ error: { message: "bad request" } }, 400);
  });

  await assert.rejects(provider().chat(simpleRequest()), isProviderError("provider.unavailable", false));

  mode = "429";
  await assert.rejects(provider().chat(simpleRequest()), isProviderError("provider.rate_limited", true));

  mode = "401";
  await assert.rejects(provider().chat(simpleRequest()), (error: unknown) => {
    assert.ok(error instanceof ProviderError);
    assert.equal(error.retryable, false);
    assert.ok(!error.message.includes("AIzaSyD-abcdefghijklmnopqrstuv"));
    return true;
  });
});

test("OpenAI-compatible provider refuses a missing key without making a request", async (t) => {
  setEnv(t, ENV, undefined);
  const calls = mockFetch(t, () => jsonResponse({ choices: [{ message: { content: "unexpected" } }] }));

  await assert.rejects(provider().chat(simpleRequest()), /GGS_TEST_OPENAI_KEY/);
  assert.equal(calls.length, 0);
});

test("OpenAI-compatible provider allows local Ollama HTTP endpoints without a key", async (t) => {
  const calls = mockFetch(t, () => jsonResponse({ choices: [{ message: { content: "local" } }] }));
  const ollama = new OpenAICompatibleProvider("ollama", {
    type: "openai-compatible",
    model: "llama3.1",
    baseUrl: "http://127.0.0.1:11434/v1",
    timeoutMs: 1_000,
    maxRetries: 0,
  });

  const result = await ollama.chat(simpleRequest());

  assert.equal(result.content, "local");
  assert.equal(calls[0]?.url, "http://127.0.0.1:11434/v1/chat/completions");
  assert.equal(headersOf(calls[0]!).authorization, undefined);
});

test("OpenAI-compatible provider rejects unauthenticated plain HTTP remote endpoints", async (t) => {
  const calls = mockFetch(t, () => jsonResponse({ choices: [{ message: { content: "unexpected" } }] }));
  const remote = new OpenAICompatibleProvider("insecure", {
    type: "openai-compatible",
    model: "gpt-4o-mini",
    baseUrl: "http://example.com/v1",
    timeoutMs: 1_000,
    maxRetries: 0,
  });

  await assert.rejects(remote.chat(simpleRequest()), /HTTPS|apiKeyEnv/i);
  assert.equal(calls.length, 0);
});
