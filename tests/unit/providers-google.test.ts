import { test } from "node:test";
import assert from "node:assert/strict";
import type { ProviderEntry } from "../../src/config.ts";
import { ProviderError } from "../../src/providers/errors.ts";
import { GoogleProvider } from "../../src/providers/google.ts";
import type { ChatRequest } from "../../src/providers/types.ts";
import { bodyOf, jsonResponse, mockFetch, setEnv } from "../provider-helpers.ts";

const ENV = "GGS_TEST_GOOGLE_KEY";
const KEY = "AIzaSyD-test-key-1234567890";

function entry(overrides: Partial<ProviderEntry> = {}): ProviderEntry {
  return {
    type: "google",
    model: "gemini-2.0-flash",
    baseUrl: "https://google.test/v1beta",
    apiKeyEnv: ENV,
    timeoutMs: 1_000,
    maxRetries: 0,
    ...overrides,
  };
}

const provider = (overrides: Partial<ProviderEntry> = {}): GoogleProvider =>
  new GoogleProvider("google", entry(overrides));

const simpleRequest = (messages: ChatRequest["messages"] = [{ role: "user", content: "hi" }]): ChatRequest => ({ messages });

const isProviderError = (code: string, retryable?: boolean) => (error: unknown): boolean => {
  assert.ok(error instanceof ProviderError, "expected a ProviderError");
  assert.equal(error.code, code);
  if (retryable !== undefined) assert.equal(error.retryable, retryable);
  return true;
};

test("Google provider sends the correct endpoint, key and serialized request", async (t) => {
  setEnv(t, ENV, KEY);
  const calls = mockFetch(t, () =>
    jsonResponse({
      candidates: [{ content: { parts: [{ text: "done" }] }, finishReason: "STOP" }],
      usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 2 },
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
        toolCalls: [{ id: "call_1", name: "read_file", arguments: { path: "a.ts" } }],
      },
      { role: "tool", toolCallId: "call_1", content: "file content" },
    ],
    tools: [
      { name: "read_file", description: "Read a file", inputSchema: { type: "object" } },
    ],
    temperature: 0.1,
    maxTokens: 256,
  });

  assert.equal(calls.length, 1);
  assert.equal(
    calls[0]?.url,
    `https://google.test/v1beta/models/gemini-2.0-flash:generateContent?key=${KEY}`,
  );

  const body = bodyOf(calls[0]!);
  assert.deepEqual(body.contents, [
    {
      role: "user",
      parts: [{ text: "hello" }, { text: "again" }],
    },
    {
      role: "model",
      parts: [{ functionCall: { name: "read_file", args: { path: "a.ts" } } }],
    },
    {
      role: "user",
      parts: [{ functionResponse: { name: "read_file", response: { result: "file content" } } }],
    },
  ]);
  assert.deepEqual(body.systemInstruction, { parts: [{ text: "be brief\n\nuse tools" }] });
  assert.deepEqual(body.generationConfig, { temperature: 0.1, maxOutputTokens: 256 });
  assert.deepEqual(body.tools, [
    {
      functionDeclarations: [
        { name: "read_file", description: "Read a file", parameters: { type: "object" } },
      ],
    },
  ]);
  assert.equal(result.content, "done");
  assert.equal(result.finishReason, "STOP");
  assert.deepEqual(result.usage, { inputTokens: 5, outputTokens: 2 });
});

test("Google provider parses function calls and assigns stable ids", async (t) => {
  setEnv(t, ENV, KEY);
  mockFetch(t, () =>
    jsonResponse({
      candidates: [
        {
          content: {
            parts: [
              { text: "calling" },
              { functionCall: { name: "read_file", args: { path: "a.ts" } } },
              { functionCall: { name: "list_dir", args: {} } },
            ],
          },
          finishReason: "STOP",
        },
      ],
    }),
  );

  const result = await provider().chat(simpleRequest());

  assert.equal(result.content, "calling");
  assert.equal(result.toolCalls.length, 2);
  assert.equal(result.toolCalls[0]?.name, "read_file");
  assert.deepEqual(result.toolCalls[0]?.arguments, { path: "a.ts" });
  assert.equal(result.toolCalls[1]?.name, "list_dir");
  assert.ok(result.toolCalls[0]?.id && result.toolCalls[0].id.length > 0);
  assert.notEqual(result.toolCalls[0]?.id, result.toolCalls[1]?.id);
});

test("Google provider rejects malformed function arguments", async (t) => {
  setEnv(t, ENV, KEY);
  let args: unknown = null;
  mockFetch(t, () =>
    jsonResponse({
      candidates: [{ content: { parts: [{ functionCall: { name: "read_file", args } }] } }],
    }),
  );

  for (const invalid of [null, [], "text", 42]) {
    args = invalid;
    await assert.rejects(provider().chat(simpleRequest()), isProviderError("provider.invalid_response", false));
  }
});

test("Google provider rejects a response without candidates", async (t) => {
  setEnv(t, ENV, KEY);
  let body: Record<string, unknown> = {};
  mockFetch(t, () => jsonResponse(body));

  await assert.rejects(provider().chat(simpleRequest()), isProviderError("provider.invalid_response", false));

  body = { candidates: [] };
  await assert.rejects(provider().chat(simpleRequest()), isProviderError("provider.invalid_response", false));
});

test("Google provider redacts an echoed API key in error messages", async (t) => {
  setEnv(t, ENV, KEY);
  mockFetch(t, () =>
    jsonResponse({ error: { message: `API key not valid: ${KEY}` } }, 400),
  );

  await assert.rejects(provider().chat(simpleRequest()), (error: unknown) => {
    assert.ok(error instanceof ProviderError);
    assert.equal(error.retryable, false);
    assert.ok(!error.message.includes(KEY));
    return true;
  });
});

test("Google provider refuses a missing key without making a request", async (t) => {
  setEnv(t, ENV, undefined);
  const calls = mockFetch(t, () => jsonResponse({ candidates: [] }));

  await assert.rejects(provider().chat(simpleRequest()), /GGS_TEST_GOOGLE_KEY/);
  assert.equal(calls.length, 0);
});
