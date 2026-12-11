import { test } from "node:test";
import assert from "node:assert/strict";
import { postJson } from "../../src/providers/http.ts";
import type { HttpOptions } from "../../src/providers/http.ts";
import { ProviderError } from "../../src/providers/errors.ts";
import { jsonResponse, mockFetch, textResponse } from "../provider-helpers.ts";

function options(overrides: Partial<HttpOptions> = {}): HttpOptions {
  return {
    url: "https://provider.test/v1/chat",
    headers: {},
    body: { hello: "world" },
    timeoutMs: 1_000,
    maxRetries: 0,
    provider: "test-provider",
    ...overrides,
  };
}

const providerError = (code: string, retryable?: boolean, status?: number) =>
  (error: unknown): boolean => {
    assert.ok(error instanceof ProviderError, "expected a ProviderError");
    assert.equal(error.code, code);
    if (retryable !== undefined) assert.equal(error.retryable, retryable);
    if (status !== undefined) assert.equal(error.status, status);
    return true;
  };

test("postJson returns parsed JSON and sends a JSON POST", async (t) => {
  const calls = mockFetch(t, () => jsonResponse({ ok: true }));

  const result = await postJson(options());

  assert.equal(result.status, 200);
  assert.deepEqual(result.json, { ok: true });
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.url, "https://provider.test/v1/chat");
  assert.deepEqual(JSON.parse(String(calls[0]?.init.body)), { hello: "world" });
});

test("postJson returns an empty object for an empty successful response", async (t) => {
  mockFetch(t, () => textResponse(""));

  const result = await postJson(options());

  assert.equal(result.status, 200);
  assert.deepEqual(result.json, {});
});

test("postJson rejects malformed JSON instead of faking an empty response", async (t) => {
  const calls = mockFetch(t, () => textResponse('{"broken": '));

  await assert.rejects(postJson(options()), providerError("provider.invalid_response", false, 200));
  assert.equal(calls.length, 1);
});

test("postJson treats HTTP 400 as a final non-retryable error", async (t) => {
  const calls = mockFetch(t, () =>
    jsonResponse({ error: { message: "invalid request" } }, 400),
  );

  await assert.rejects(
    postJson(options({ maxRetries: 2 })),
    providerError("provider.unavailable", false, 400),
  );
  assert.equal(calls.length, 1);
});

test("postJson treats HTTP 401 as a final non-retryable error", async (t) => {
  const calls = mockFetch(t, () =>
    jsonResponse({ error: { message: "bad key" } }, 401),
  );

  await assert.rejects(
    postJson(options({ maxRetries: 2 })),
    providerError("provider.unavailable", false, 401),
  );
  assert.equal(calls.length, 1);
});

test("postJson retries HTTP 429 and honours a zero Retry-After without double waiting", async (t) => {
  let attempt = 0;
  const calls = mockFetch(t, () => {
    attempt += 1;
    if (attempt === 1) {
      return jsonResponse({ error: { message: "slow down" } }, 429, { "retry-after": "0" });
    }
    return jsonResponse({ ok: true });
  });

  const started = Date.now();
  const result = await postJson(options({ maxRetries: 1 }));
  const elapsed = Date.now() - started;

  assert.equal(result.status, 200);
  assert.equal(calls.length, 2);
  assert.ok(elapsed < 450, `expected an immediate Retry-After retry, took ${elapsed}ms`);
});

test("postJson retries HTTP 500 and succeeds on the next attempt", async (t) => {
  let attempt = 0;
  const calls = mockFetch(t, () => {
    attempt += 1;
    return attempt === 1
      ? jsonResponse({ error: { message: "temporary" } }, 500, { "retry-after": "0" })
      : jsonResponse({ ok: true });
  });

  const result = await postJson(options({ maxRetries: 1 }));

  assert.equal(result.status, 200);
  assert.equal(calls.length, 2);
});

test("postJson honours the retry budget for repeated HTTP 429 responses", async (t) => {
  const calls = mockFetch(t, () =>
    jsonResponse({ error: { message: "slow down" } }, 429, { "retry-after": "0" }),
  );

  await assert.rejects(
    postJson(options({ maxRetries: 2 })),
    providerError("provider.rate_limited", true, 429),
  );
  assert.equal(calls.length, 3);
});

test("postJson retries network failures and reports a retryable error", async (t) => {
  const calls = mockFetch(t, () => {
    throw new TypeError("fetch failed");
  });

  await assert.rejects(
    postJson(options({ maxRetries: 1 })),
    providerError("provider.unavailable", true),
  );
  assert.equal(calls.length, 2);
});

test("postJson retries timeouts and classifies them as retryable", async (t) => {
  const calls = mockFetch(
    t,
    (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        const signal = init.signal;
        if (!signal) {
          reject(new DOMException("no signal", "TimeoutError"));
          return;
        }
        if (signal.aborted) {
          reject(signal.reason);
          return;
        }
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      }),
  );

  await assert.rejects(
    postJson(options({ timeoutMs: 5, maxRetries: 1 })),
    providerError("provider.unavailable", true),
  );
  assert.equal(calls.length, 2);
});

test("postJson retries HTTP 408 request timeouts", async (t) => {
  let attempt = 0;
  const calls = mockFetch(t, () => {
    attempt += 1;
    return attempt === 1
      ? jsonResponse({ error: { message: "timeout" } }, 408, { "retry-after": "0" })
      : jsonResponse({ ok: true });
  });

  const result = await postJson(options({ maxRetries: 1 }));

  assert.equal(result.status, 200);
  assert.equal(calls.length, 2);
});

test("postJson keeps the retry count bounded even for a large configured budget", async (t) => {
  const calls = mockFetch(t, () =>
    jsonResponse({ error: { message: "slow down" } }, 429, { "retry-after": "0" }),
  );

  await assert.rejects(
    postJson(options({ maxRetries: 100 })),
    providerError("provider.rate_limited", true, 429),
  );
  assert.equal(calls.length, 6, "retry attempts must stay bounded");
});

test("postJson redacts credentials echoed by a provider error", async (t) => {
  const secret = [
    "sk-live-1234567890abcdef",
    "AIzaSyD-abcdefghijklmnopqrstuv",
    "Bearer abcdefghijklmnopqrstuvwxyz",
    "key=AIzaSyD-querysecret123456789",
  ].join(" ");
  mockFetch(t, () => jsonResponse({ error: { message: `Incorrect key: ${secret}` } }, 401));

  await assert.rejects(postJson(options()), (error: unknown) => {
    assert.ok(error instanceof ProviderError);
    for (const value of ["sk-live-1234567890abcdef", "AIzaSyD-abcdefghijklmnopqrstuv", "abcdefghijklmnopqrstuvwxyz", "AIzaSyD-querysecret123456789"]) {
      assert.ok(!error.message.includes(value), `error message leaked ${value}`);
    }
    assert.match(error.message, /HTTP 401/);
    return true;
  });
});
