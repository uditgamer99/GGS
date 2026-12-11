import { ValidationError } from "../core/errors.ts";

export function asRecord(raw: unknown): Record<string, unknown> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new ValidationError("Tool input must be a JSON object");
  }
  return raw as Record<string, unknown>;
}

export function requiredString(input: Record<string, unknown>, key: string, max = 4096): string {
  const value = input[key];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new ValidationError(`"${key}" must be a non-empty string`);
  }
  if (value.length > max) throw new ValidationError(`"${key}" is too long (max ${max})`);
  return value;
}

export function optionalString(input: Record<string, unknown>, key: string, max = 4096): string | undefined {
  const value = input[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new ValidationError(`"${key}" must be a string`);
  if (value.length > max) throw new ValidationError(`"${key}" is too long (max ${max})`);
  return value;
}

export function optionalBoolean(input: Record<string, unknown>, key: string): boolean | undefined {
  const value = input[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "boolean") throw new ValidationError(`"${key}" must be a boolean`);
  return value;
}

export function optionalInteger(
  input: Record<string, unknown>,
  key: string,
  min: number,
  max: number,
): number | undefined {
  const value = input[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new ValidationError(`"${key}" must be an integer between ${min} and ${max}`);
  }
  return value;
}

export function optionalEnum<T extends string>(
  input: Record<string, unknown>,
  key: string,
  allowed: readonly T[],
): T | undefined {
  const value = input[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || !(allowed as readonly string[]).includes(value)) {
    throw new ValidationError(`"${key}" must be one of: ${allowed.join(", ")}`);
  }
  return value as T;
}

export function requiredEnum<T extends string>(
  input: Record<string, unknown>,
  key: string,
  allowed: readonly T[],
): T {
  const value = optionalEnum(input, key, allowed);
  if (value === undefined) throw new ValidationError(`"${key}" is required`);
  return value;
}

export function optionalStringArray(
  input: Record<string, unknown>,
  key: string,
  maxItems = 100,
): string[] | undefined {
  const value = input[key];
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string")) {
    throw new ValidationError(`"${key}" must be an array of strings`);
  }
  if (value.length > maxItems) throw new ValidationError(`"${key}" has too many entries`);
  return value as string[];
}
