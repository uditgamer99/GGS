import type { TestContext } from "node:test";

export type FetchCall = {
  url: string;
  init: RequestInit;
};

/**
 * Replace global fetch for the duration of a test. The original fetch is
 * restored with `t.after`, so a failing assertion cannot leak the mock into
 * another test.
 */
export function mockFetch(
  t: TestContext,
  handler: (url: string, init: RequestInit) => Response | Promise<Response>,
): FetchCall[] {
  const originalFetch = globalThis.fetch;
  const calls: FetchCall[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const requestInit = init ?? {};
    calls.push({ url, init: requestInit });
    return handler(url, requestInit);
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  return calls;
}

export function jsonResponse(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

export function textResponse(
  body: string,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return new Response(body, { status, headers });
}

export function setEnv(t: TestContext, name: string, value: string | undefined): void {
  const previous = process.env[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
  t.after(() => {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  });
}

export function headersOf(call: FetchCall): Record<string, string> {
  const headers = call.init.headers;
  if (!headers) return {};
  if (headers instanceof Headers) {
    const output: Record<string, string> = {};
    headers.forEach((value, key) => {
      output[key] = value;
    });
    return output;
  }
  if (Array.isArray(headers)) return Object.fromEntries(headers);
  return { ...(headers as Record<string, string>) };
}

export function bodyOf(call: FetchCall): Record<string, unknown> {
  if (typeof call.init.body !== "string") {
    throw new Error("expected a stringified JSON request body");
  }
  return JSON.parse(call.init.body) as Record<string, unknown>;
}
