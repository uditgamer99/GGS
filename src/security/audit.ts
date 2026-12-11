import { chmod } from "node:fs/promises";
import { appendJsonLine, readJsonLines } from "../storage/store.ts";
import type { AuditEvent } from "../core/types.ts";
import { newId, nowIso } from "../core/ids.ts";
import { redact } from "../core/redact.ts";

/**
 * Append-only security log. It is intentionally not accessible through agent
 * tools (it lives under the protected `.ggs/security/` directory).
 */
export class AuditLog {
  readonly file: string;
  #ready: Promise<void> | undefined;

  constructor(file: string) {
    this.file = file;
  }

  async record(
    type: string,
    actor: string,
    action: string,
    outcome: AuditEvent["outcome"],
    options: { resource?: string; detail?: string } = {},
  ): Promise<AuditEvent> {
    const event: AuditEvent = {
      id: newId.audit(),
      timestamp: nowIso(),
      type,
      actor,
      action,
      outcome,
      ...(options.resource !== undefined ? { resource: redact(options.resource) } : {}),
      ...(options.detail !== undefined ? { detail: redact(options.detail) } : {}),
    };
    try {
      await this.#ensureFile();
      await appendJsonLine(this.file, event);
    } catch {
      // Auditing must never crash the caller, but a failed audit is surfaced
      // by the dashboard's health check when the file is missing.
    }
    return event;
  }

  async list(limit = 100): Promise<AuditEvent[]> {
    const all = await readJsonLines<AuditEvent>(this.file);
    return all.slice(-Math.max(0, limit)).reverse();
  }

  async #ensureFile(): Promise<void> {
    this.#ready ??= (async () => {
      await appendJsonLine(this.file, {
        id: newId.audit(),
        timestamp: nowIso(),
        type: "audit.initialized",
        actor: "system",
        action: "audit.init",
        outcome: "recorded",
      } satisfies AuditEvent);
      try {
        await chmod(this.file, 0o600);
      } catch {
        // best effort; file creation already used mode 0600
      }
    })();
    await this.#ready;
  }
}
