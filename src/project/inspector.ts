import { readFile, readdir, stat } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { runCommand } from "../tools/command.ts";
import { walkFiles } from "../tools/walk.ts";
import { readJsonFile, writeJsonFile } from "../storage/store.ts";
import { nowIso, newId } from "../core/ids.ts";

export type Technology = {
  id: string;
  name: string;
  evidence: string;
  confidence: "verified" | "assumed";
};

export type DependencyInfo = {
  ecosystem: string;
  name: string;
  version: string;
  scope: "runtime" | "development" | "unknown";
};

export type ProjectContext = {
  root: string;
  name: string;
  inspectedAt: string;
  technologies: Technology[];
  topLevel: string[];
  fileCount: number;
  filesByExtension: Record<string, number>;
  dependencies: DependencyInfo[];
  docs: string[];
  tests: string[];
  assets: Record<string, number>;
  git: { isRepository: boolean; branch?: string };
  facts: string[];
  assumptions: string[];
  warnings: string[];
};

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function readSmall(path: string, max = 20_000): Promise<string> {
  const raw = await readFile(path, "utf8");
  return raw.slice(0, max);
}

async function detectTechnologies(root: string, warnings: string[]): Promise<Technology[]> {
  const found: Technology[] = [];
  const add = (id: string, name: string, evidence: string): void => {
    found.push({ id, name, evidence, confidence: "verified" });
  };

  if (await exists(join(root, "package.json"))) {
    add("node", "Node.js", "package.json exists");
    if (await exists(join(root, "tsconfig.json"))) add("typescript", "TypeScript", "tsconfig.json exists");
  }
  if (await exists(join(root, "project.godot"))) {
    let evidence = "project.godot exists";
    try {
      const text = await readSmall(join(root, "project.godot"), 5000);
      const version = /config_version\s*=\s*(\d+)/.exec(text);
      if (version) evidence += ` (config_version ${version[1]})`;
    } catch {
      warnings.push("project.godot could not be read");
    }
    add("godot", "Godot", evidence);
  }
  if ((await exists(join(root, "Assets"))) && (await exists(join(root, "ProjectSettings")))) {
    add("unity", "Unity", "Assets/ and ProjectSettings/ exist");
  }
  try {
    const entries = await readdir(root);
    const uproject = entries.find((entry) => entry.endsWith(".uproject"));
    if (uproject) add("unreal", "Unreal Engine", `${uproject} exists`);
  } catch {
    // root is unreadable; caller already validated it
  }
  if (await exists(join(root, "Cargo.toml"))) add("rust", "Rust", "Cargo.toml exists");
  if (await exists(join(root, "go.mod"))) add("go", "Go", "go.mod exists");
  if ((await exists(join(root, "pyproject.toml"))) || (await exists(join(root, "requirements.txt")))) {
    add("python", "Python", "pyproject.toml or requirements.txt exists");
  }
  if (await exists(join(root, "index.html"))) add("web", "Web/HTML", "index.html exists");
  if ((await exists(join(root, "pom.xml"))) || (await exists(join(root, "build.gradle")))) {
    add("jvm", "JVM/Android", "pom.xml or build.gradle exists");
  }
  if (await exists(join(root, "package-lock.json"))) add("npm", "npm", "package-lock.json exists");
  if (await exists(join(root, "pnpm-lock.yaml"))) add("pnpm", "pnpm", "pnpm-lock.yaml exists");
  if (await exists(join(root, "pubspec.yaml"))) add("flutter", "Flutter/Dart", "pubspec.yaml exists");
  return found;
}

async function inspectDependencies(root: string, warnings: string[]): Promise<DependencyInfo[]> {
  const output: DependencyInfo[] = [];
  try {
    const raw = await readFile(join(root, "package.json"), "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object") {
      const record = parsed as Record<string, unknown>;
      for (const [scope, key] of [
        ["runtime", "dependencies"],
        ["development", "devDependencies"],
      ] as const) {
        const section = record[key];
        if (section && typeof section === "object") {
          for (const [name, version] of Object.entries(section as Record<string, unknown>)) {
            output.push({ ecosystem: "npm", name, version: String(version), scope });
          }
        }
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") warnings.push("package.json could not be parsed");
  }
  try {
    const raw = await readFile(join(root, "requirements.txt"), "utf8");
    for (const line of raw.split("\n")) {
      const trimmed = line.trim();
      if (trimmed.length === 0 || trimmed.startsWith("#")) continue;
      const [name, version] = trimmed.split(/(?<![=<>!])=/);
      output.push({ ecosystem: "pypi", name: name ?? trimmed, version: version ?? "*", scope: "runtime" });
    }
  } catch {
    // optional
  }
  return output.slice(0, 200);
}

/** Inspect the repository without modifying it. */
export async function inspectProject(root: string): Promise<ProjectContext> {
  const warnings: string[] = [];
  const files = await walkFiles(root, { maxFiles: 5000, maxDepth: 12 });
  const technologies = await detectTechnologies(root, warnings);
  const dependencies = await inspectDependencies(root, warnings);
  const topLevel = (await readdir(root)).filter((entry) => !entry.startsWith(".")).sort();

  const filesByExtension: Record<string, number> = {};
  for (const file of files) {
    const extension = extname(file.relative).toLowerCase() || "(none)";
    filesByExtension[extension] = (filesByExtension[extension] ?? 0) + 1;
  }

  const docs = files
    .filter((file) => /(^|\/)(README|AGENTS|CONTRIBUTING)[^/]*\.md$/i.test(file.relative) || /^docs\/.+\.md$/i.test(file.relative))
    .map((file) => file.relative)
    .slice(0, 100);
  const tests = files
    .filter((file) => /(^|\/)(tests?|__tests__)\//.test(file.relative) || /\.(test|spec)\.[A-Za-z0-9]+$/.test(file.relative))
    .map((file) => file.relative)
    .slice(0, 100);

  const assets: Record<string, number> = {};
  for (const file of files) {
    if (!file.relative.startsWith("assets/")) continue;
    const segments = file.relative.split("/");
    const bucket = segments.slice(0, 2).join("/");
    assets[bucket] = (assets[bucket] ?? 0) + 1;
  }

  let git: ProjectContext["git"] = { isRepository: await exists(join(root, ".git")) };
  if (git.isRepository) {
    try {
      const branch = await runCommand({ argv: ["git", "rev-parse", "--abbrev-ref", "HEAD"], timeoutMs: 5000 }, root, 5000);
      if (branch.code === 0) git = { isRepository: true, branch: branch.stdout.trim() };
    } catch {
      warnings.push("git branch detection failed");
    }
  }

  const facts: string[] = [];
  for (const technology of technologies) facts.push(`${technology.name} detected: ${technology.evidence}`);
  facts.push(`${files.length} file(s) indexed (max depth 12, excludes node_modules/.git/.ggs/dist).`);
  facts.push(`Git repository: ${git.isRepository ? `yes${git.branch ? ` (branch ${git.branch})` : ""}` : "no"}.`);

  const assumptions: string[] = [];
  let name = basename(root) || "project";
  for (const candidate of ["README.md", "readme.md"]) {
    try {
      const readme = await readSmall(join(root, candidate), 5000);
      const heading = /^#\s+(.+)$/m.exec(readme);
      if (heading?.[1]) {
        name = heading[1].trim();
        assumptions.push(`Project name taken from ${candidate} heading: "${name}".`);
      }
      break;
    } catch {
      // no readme
    }
  }
  if (technologies.length === 0) {
    assumptions.push("No recognizable technology marker found; the workspace purpose is unknown.");
  }
  if (tests.length === 0) assumptions.push("No test files found; automated verification may be unavailable.");
  if (dependencies.length === 0) assumptions.push("No dependency manifest parsed; dependency coverage is unknown.");

  return {
    root,
    name,
    inspectedAt: nowIso(),
    technologies,
    topLevel,
    fileCount: files.length,
    filesByExtension,
    dependencies,
    docs,
    tests,
    assets,
    git,
    facts,
    assumptions,
    warnings,
  };
}

export type DecisionRecord = {
  id: string;
  date: string;
  title: string;
  decision: string;
  reason: string;
  madeBy: string;
  workflowId?: string;
};

/** Persistent project memory: context snapshot plus an append-only decision log. */
export class ProjectMemory {
  readonly contextFile: string;
  readonly decisionsFile: string;

  constructor(stateDir: string) {
    this.contextFile = join(stateDir, "project", "context.json");
    this.decisionsFile = join(stateDir, "project", "decisions.json");
  }

  async loadContext(): Promise<ProjectContext | undefined> {
    return readJsonFile<ProjectContext | undefined>(this.contextFile, undefined);
  }

  async saveContext(context: ProjectContext): Promise<void> {
    await writeJsonFile(this.contextFile, context);
  }

  async decisions(): Promise<DecisionRecord[]> {
    return readJsonFile<DecisionRecord[]>(this.decisionsFile, []);
  }

  async addDecision(input: Omit<DecisionRecord, "id" | "date">): Promise<DecisionRecord> {
    const record: DecisionRecord = {
      id: newId.decision(),
      date: nowIso(),
      ...input,
    };
    const existing = await this.decisions();
    existing.push(record);
    await writeJsonFile(this.decisionsFile, existing);
    return record;
  }
}
