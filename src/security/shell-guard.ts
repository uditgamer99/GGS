import { SAFE_COMMAND_BINARIES } from "../config.ts";
import { SecurityError } from "../core/errors.ts";

const SHELL_INTERPRETERS = new Set(["sh", "bash", "zsh", "dash", "ksh", "csh", "cmd", "powershell", "pwsh"]);
const SHELL_OPERATOR_TOKENS = new Set([";", "&&", "||", "|", "&", ">", ">>", "<", "`", "$(", "${", "(", ")"]);
const DANGEROUS_TOKENS = [/\brm\s+-rf\b/i, /\bmkfs\b/i, /\bdd\s+if=/i, /\bchmod\s+777\b/, /\b(curl|wget)\b.*\|\s*(sh|bash)/i];

/**
 * Validate an argv that GGS is about to execute. Commands are always spawned
 * without a shell; this is a second layer that rejects interpreters, shell
 * operators and dangerous binaries even if configuration is malicious.
 */
export function assertSafeArgv(argv: readonly string[]): void {
  if (!Array.isArray(argv) || argv.length === 0) {
    throw new SecurityError("security.dangerous_command", "Command must be a non-empty argv array");
  }
  if (argv.length > 128) {
    throw new SecurityError("security.dangerous_command", "Command has too many arguments");
  }
  const binary = argv[0] ?? "";
  if (binary.length === 0 || binary.includes("\0")) {
    throw new SecurityError("security.dangerous_command", "Invalid executable");
  }
  const base = binary.split("/").pop() ?? binary;
  if (SHELL_INTERPRETERS.has(base)) {
    throw new SecurityError("security.dangerous_command", `Shell interpreters are blocked: ${base}`);
  }
  if (!SAFE_COMMAND_BINARIES.has(base)) {
    throw new SecurityError("security.dangerous_command", `Executable is not allowlisted: ${binary}`);
  }
  for (const argument of argv.slice(1)) {
    if (argument.includes("\0") || argument.includes("\n") || argument.includes("\r")) {
      throw new SecurityError("security.dangerous_command", "Control characters are not allowed in arguments");
    }
    if (SHELL_OPERATOR_TOKENS.has(argument.trim())) {
      throw new SecurityError("security.dangerous_command", `Shell operator is not allowed: ${argument}`);
    }
  }
  const joined = argv.join(" ");
  for (const pattern of DANGEROUS_TOKENS) {
    if (pattern.test(joined)) {
      throw new SecurityError("security.dangerous_command", "Dangerous command pattern rejected");
    }
  }
}

/** Detect shell metacharacters in a free-form command string. */
export function findDangerousShellSyntax(command: string): string[] {
  const found: string[] = [];
  for (const token of [";", "|", "&", "`", "$(", ">", "<", "\n"]) {
    if (command.includes(token)) found.push(token);
  }
  return found;
}
