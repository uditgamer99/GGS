import { GgsError, type GgsErrorCode } from "../core/errors.ts";

export class ProviderError extends GgsError {
  readonly provider: string;
  readonly retryable: boolean;
  readonly status?: number;

  constructor(
    provider: string,
    code: Extract<GgsErrorCode, `provider.${string}`>,
    message: string,
    options: { retryable?: boolean; status?: number } = {},
  ) {
    super(code, message, { provider, status: options.status });
    this.name = "ProviderError";
    this.provider = provider;
    this.retryable = options.retryable ?? false;
    if (options.status !== undefined) this.status = options.status;
  }
}

export function isProviderError(error: unknown): error is ProviderError {
  return error instanceof ProviderError;
}
