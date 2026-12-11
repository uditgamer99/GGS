import { redact } from "../core/redact.ts";
import { ProviderError } from "./errors.ts";

export type HttpOptions = {
  url: string;
  headers: Record<string, string>;
  body: unknown;
  timeoutMs: number;
  maxRetries: number;
  provider: string;
};

const MAX_ATTEMPTS = 6;
const BASE_RETRY_DELAY_MS = 500;
const MAX_RETRY_DELAY_MS = 30_000;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Honour Retry-After seconds or an HTTP date, but never sleep unbounded. */
function retryAfterMs(header: string | null, fallbackMs: number): number {
  if (!header) return fallbackMs;
  const seconds = Number(header.trim());
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(seconds * 1000, MAX_RETRY_DELAY_MS);
  }
  const date = Date.parse(header);
  if (!Number.isNaN(date)) {
    return Math.max(0, Math.min(date - Date.now(), MAX_RETRY_DELAY_MS));
  }
  return fallbackMs;
}

function isTimeoutError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "TimeoutError" || error.name === "AbortError")
  );
}

function errorDetail(json: Record<string, unknown>): string | undefined {
  const raw = json.error;
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const message = (raw as Record<string, unknown>).message;
    if (typeof message === "string" && message.trim().length > 0) return message;
  }
  if (typeof raw === "string" && raw.trim().length > 0) return raw;
  return undefined;
}

/**
 * JSON POST with timeout, bounded exponential retry and no credential leakage
 * in error messages. `url` must never contain a secret in its path; Google puts
 * its key in a query string, so error messages intentionally omit the URL.
 */
export async function postJson(
  options: HttpOptions,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const attempts = Math.min(MAX_ATTEMPTS, Math.max(0, Math.floor(options.maxRetries)) + 1);
  let body: string;
  try {
    body = JSON.stringify(options.body);
  } catch {
    throw new ProviderError(
      options.provider,
      "provider.unavailable",
      `${options.provider} request body could not be serialized`,
      { retryable: false },
    );
  }

  let lastError: ProviderError | undefined;
  let nextDelayMs = BASE_RETRY_DELAY_MS;

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (attempt > 0) await delay(Math.min(nextDelayMs, MAX_RETRY_DELAY_MS));

    let response: Response;
    let text: string;
    try {
      response = await fetch(options.url, {
        method: "POST",
        headers: { "content-type": "application/json", ...options.headers },
        body,
        signal: AbortSignal.timeout(options.timeoutMs),
      });
      text = await response.text();
    } catch (error) {
      const timedOut = isTimeoutError(error);
      const retryable = timedOut || error instanceof TypeError;
      const reason = redact(error instanceof Error ? error.message : "unknown error");
      lastError = new ProviderError(
        options.provider,
        "provider.unavailable",
        `${options.provider} ${timedOut ? "request timed out" : "network request failed"}: ${reason}`,
        { retryable },
      );
      if (!retryable || attempt === attempts - 1) throw lastError;
      nextDelayMs = BASE_RETRY_DELAY_MS * 2 ** attempt;
      continue;
    }

    let json: Record<string, unknown> = {};
    if (text.trim().length > 0) {
      let parsed: unknown;
      let malformed = false;
      try {
        parsed = JSON.parse(text);
      } catch {
        malformed = true;
      }
      if (malformed) {
        // A broken 2xx body must never be reported as a valid empty response.
        if (response.ok) {
          throw new ProviderError(
            options.provider,
            "provider.invalid_response",
            `${options.provider} returned malformed JSON (HTTP ${response.status})`,
            { retryable: false, status: response.status },
          );
        }
      } else if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        json = parsed as Record<string, unknown>;
      } else if (response.ok) {
        throw new ProviderError(
          options.provider,
          "provider.invalid_response",
          `${options.provider} returned a non-object JSON response (HTTP ${response.status})`,
          { retryable: false, status: response.status },
        );
      }
    }

    if (response.ok) return { status: response.status, json };

    const status = response.status;
    const detail = errorDetail(json) ?? `HTTP ${status}`;
    const retryable = status === 408 || status === 429 || status >= 500;
    lastError = new ProviderError(
      options.provider,
      status === 429 ? "provider.rate_limited" : "provider.unavailable",
      `${options.provider} request failed (HTTP ${status}): ${redact(detail).slice(0, 500)}`,
      { retryable, status },
    );
    if (!retryable || attempt === attempts - 1) throw lastError;
    nextDelayMs = retryAfterMs(response.headers.get("retry-after"), BASE_RETRY_DELAY_MS * 2 ** attempt);
  }

  throw (
    lastError ??
    new ProviderError(
      options.provider,
      "provider.unavailable",
      `${options.provider} request failed`,
      { retryable: false },
    )
  );
}
