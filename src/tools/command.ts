import { spawn } from "node:child_process";
import type { CommandSpec } from "../config.ts";
import { assertSafeArgv } from "../security/shell-guard.ts";
import { redact } from "../core/redact.ts";

export type CommandResult = {
  argv: string[];
  code: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  durationMs: number;
  stdout: string;
  stderr: string;
};

const MAX_CAPTURE = 32_000;

function sanitizedEnv(): NodeJS.ProcessEnv {
  const output: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (/api[_-]?key|access[_-]?token|auth[_-]?token|secret|password|passwd|credential|private[_-]?key/i.test(key)) {
      continue;
    }
    // Never leak the outer test-runner context into a child test process; it
    // would make the child silently skip its own suite.
    if (key === "NODE_TEST_CONTEXT") continue;
    output[key] = value;
  }
  return output;
}

function appendCapped(current: string, chunk: Buffer | string): string {
  if (current.length >= MAX_CAPTURE) return current;
  const text = chunk.toString();
  return (current + text).slice(0, MAX_CAPTURE);
}

/** Spawn without a shell, with a hard timeout and credential-stripped env. */
export function runCommand(spec: CommandSpec, cwd: string, defaultTimeoutMs = 120_000): Promise<CommandResult> {
  assertSafeArgv(spec.argv);
  const started = Date.now();
  const timeoutMs = spec.timeoutMs ?? defaultTimeoutMs;
  return new Promise((resolve, reject) => {
    const child = spawn(spec.argv[0] ?? "", spec.argv.slice(1), {
      cwd,
      shell: false,
      env: sanitizedEnv(),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);

    child.stdout.on("data", (chunk: Buffer) => {
      stdout = appendCapped(stdout, chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = appendCapped(stderr, chunk);
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      resolve({
        argv: [...spec.argv],
        code,
        signal,
        timedOut,
        durationMs: Date.now() - started,
        stdout: redact(stdout),
        stderr: redact(stderr),
      });
    });
  });
}

export function tail(text: string, lines = 40): string {
  const split = text.trimEnd().split("\n");
  return split.slice(-lines).join("\n");
}
