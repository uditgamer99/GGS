import { mkdir, readFile, rename, writeFile, appendFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";

export async function readJsonFile<T>(file: string, fallback: T): Promise<T> {
  try {
    const raw = await readFile(file, "utf8");
    return JSON.parse(raw) as T;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return fallback;
    if (error instanceof SyntaxError) {
      throw new Error(`Corrupt JSON state in ${file}; refusing to overwrite it silently.`);
    }
    throw error;
  }
}

export async function writeJsonFile(file: string, value: unknown): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const temporary = join(dirname(file), `.${randomUUID()}.tmp`);
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  await rename(temporary, file);
}

export async function appendJsonLine(file: string, value: unknown): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  await appendFile(file, `${JSON.stringify(value)}\n`, { mode: 0o600 });
}

export async function readJsonLines<T>(file: string): Promise<T[]> {
  try {
    const raw = await readFile(file, "utf8");
    return raw
      .split("\n")
      .filter((line) => line.trim().length > 0)
      .flatMap((line) => {
        try {
          return [JSON.parse(line) as T];
        } catch {
          return [];
        }
      });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

/** Serialise async mutations on a single JSON state file. */
export class JsonStore<T> {
  readonly file: string;
  readonly #initial: () => T;
  #chain: Promise<unknown> = Promise.resolve();

  constructor(file: string, initial: () => T) {
    this.file = file;
    this.#initial = initial;
  }

  async read(): Promise<T> {
    return readJsonFile<T>(this.file, this.#initial());
  }

  async update(mutator: (current: T) => T | void): Promise<T> {
    const operation = this.#chain.then(async () => {
      const current = await this.read();
      const result = mutator(current);
      const next = result === undefined ? current : result;
      await writeJsonFile(this.file, next);
      return next;
    });
    this.#chain = operation.catch(() => undefined);
    return operation;
  }
}

export function emptyObject<T>(): T {
  return {} as T;
}
