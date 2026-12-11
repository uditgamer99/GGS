import { redact } from "./redact.ts";

export type LogLevel = "debug" | "info" | "warn" | "error";

const LEVEL_WEIGHT: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

export class Logger {
  readonly #level: LogLevel;
  readonly #sink: (line: string) => void;

  constructor(level: LogLevel = "info", sink: (line: string) => void = (line) => console.error(line)) {
    this.#level = level;
    this.#sink = sink;
  }

  child(scope: string): Logger {
    return new Logger(this.#level, (line) => this.#sink(`[${scope}] ${line}`));
  }

  debug(message: string, context?: Record<string, unknown>): void {
    this.write("debug", message, context);
  }

  info(message: string, context?: Record<string, unknown>): void {
    this.write("info", message, context);
  }

  warn(message: string, context?: Record<string, unknown>): void {
    this.write("warn", message, context);
  }

  error(message: string, context?: Record<string, unknown>): void {
    this.write("error", message, context);
  }

  private write(level: LogLevel, message: string, context?: Record<string, unknown>): void {
    if (LEVEL_WEIGHT[level] < LEVEL_WEIGHT[this.#level]) return;
    const payload = context ? ` ${redact(JSON.stringify(context))}` : "";
    this.#sink(`[ggs:${level}] ${redact(message)}${payload}`);
  }
}

export const silentLogger = new Logger("error", () => undefined);
