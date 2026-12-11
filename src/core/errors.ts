export type GgsErrorCode =
  | "security.outside_project"
  | "security.protected_resource"
  | "security.permission_denied"
  | "security.tool_denied"
  | "security.agent_cannot_delegate"
  | "security.approval_required"
  | "security.self_approval"
  | "security.dangerous_command"
  | "validation.invalid_input"
  | "validation.invalid_state_transition"
  | "not_found"
  | "provider.unavailable"
  | "provider.rate_limited"
  | "provider.invalid_response"
  | "workflow.blocked"
  | "agent.invalid_output"
  | "agent.no_action"
  | "config.invalid";

export class GgsError extends Error {
  readonly code: GgsErrorCode;
  readonly details: Record<string, unknown>;

  constructor(code: GgsErrorCode, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = "GgsError";
    this.code = code;
    this.details = details;
  }
}

export class SecurityError extends GgsError {
  constructor(
    code: Extract<GgsErrorCode, `security.${string}`>,
    message: string,
    details: Record<string, unknown> = {},
  ) {
    super(code, message, details);
    this.name = "SecurityError";
  }
}

export class ValidationError extends GgsError {
  constructor(message: string, details: Record<string, unknown> = {}) {
    super("validation.invalid_input", message, details);
    this.name = "ValidationError";
  }
}

export class NotFoundError extends GgsError {
  constructor(kind: string, id: string) {
    super("not_found", `${kind} not found: ${id}`, { kind, id });
    this.name = "NotFoundError";
  }
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  try {
    return JSON.stringify(error);
  } catch {
    return "unknown error";
  }
}

export function isGgsError(error: unknown): error is GgsError {
  return error instanceof GgsError;
}
