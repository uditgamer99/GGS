import { readdir } from "node:fs/promises";
import { join, relative } from "node:path";
import type { Dirent, Stats } from "node:fs";

export const DEFAULT_EXCLUDED_DIRS = new Set([
  ".git",
  "node_modules",
  ".ggs",
  "dist",
  "coverage",
  ".next",
  ".cache",
  "__pycache__",
]);

export type WalkedFile = {
  absolute: string;
  relative: string;
  size: number;
};

export type WalkOptions = {
  maxFiles?: number;
  maxDepth?: number;
  excludeDirs?: ReadonlySet<string>;
  followSymlinks?: false;
};

/**
 * Recursively list regular files. Symlinks are never followed, which prevents
 * escaping the workspace through a planted link. `.git`, `node_modules`, GGS
 * state and build output are skipped by default.
 */
export async function walkFiles(root: string, options: WalkOptions = {}): Promise<WalkedFile[]> {
  const maxFiles = options.maxFiles ?? 5000;
  const maxDepth = options.maxDepth ?? 12;
  const excluded = options.excludeDirs ?? DEFAULT_EXCLUDED_DIRS;
  const output: WalkedFile[] = [];

  async function visit(directory: string, depth: number): Promise<void> {
    if (depth > maxDepth || output.length >= maxFiles) return;
    let entries: Dirent[];
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      if (output.length >= maxFiles) break;
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (excluded.has(entry.name)) continue;
        await visit(join(directory, entry.name), depth + 1);
      } else if (entry.isFile()) {
        const absolute = join(directory, entry.name);
        output.push({
          absolute,
          relative: relative(root, absolute).split("\\").join("/"),
          size: 0,
        });
      }
    }
  }

  await visit(root, 0);
  return output;
}

export function isBinary(buffer: Buffer): boolean {
  const sample = buffer.subarray(0, Math.min(buffer.length, 2048));
  return sample.includes(0);
}

export function statSize(stats: Stats): number {
  return stats.size;
}
