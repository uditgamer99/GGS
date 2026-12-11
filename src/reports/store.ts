import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { writeJsonFile, readJsonFile } from "../storage/store.ts";
import type { SystemReport } from "./report.ts";
import { renderWorkflowReport } from "./report.ts";
import { redact } from "../core/redact.ts";

export type ReportIndexEntry = {
  id: string;
  workflowId: string;
  overallStatus: string;
  request: string;
  generatedAt: string;
  markdownPath: string;
};

function safeName(name: string): string {
  return name.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 120) || "report";
}

export class ReportStore {
  readonly reportsDir: string;
  readonly stateReportsDir: string;
  readonly indexPath: string;

  constructor(root: string, reportsDirName: string, stateDir: string) {
    this.reportsDir = join(root, reportsDirName);
    this.stateReportsDir = join(stateDir, "reports");
    this.indexPath = join(this.stateReportsDir, "index.json");
  }

  async save(report: SystemReport): Promise<{ markdownPath: string; jsonPath: string }> {
    const name = safeName(`${report.workflowId}-${report.id}`);
    const markdownFile = join(this.reportsDir, `${name}.md`);
    const jsonFile = join(this.stateReportsDir, `${name}.json`);
    await mkdir(dirname(markdownFile), { recursive: true });
    await mkdir(this.stateReportsDir, { recursive: true });
    const markdown = renderWorkflowReport(report);
    await writeFile(markdownFile, markdown, "utf8");
    await writeJsonFile(jsonFile, report);
    const index = await readJsonFile<ReportIndexEntry[]>(this.indexPath, []);
    const filtered = index.filter((entry) => entry.id !== report.id);
    filtered.push({
      id: report.id,
      workflowId: report.workflowId,
      overallStatus: report.overallStatus,
      request: report.request,
      generatedAt: report.generatedAt,
      markdownPath: relative(process.cwd(), markdownFile).split("\\").join("/"),
    });
    await writeJsonFile(this.indexPath, filtered.slice(-200));
    return { markdownPath: markdownFile, jsonPath: jsonFile };
  }

  /** Internal generation of auxiliary stage reports (QA, review). */
  async saveMarkdown(name: string, content: string): Promise<string> {
    const file = join(this.reportsDir, `${safeName(name)}.md`);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, redact(content.endsWith("\n") ? content : `${content}\n`), "utf8");
    return file;
  }

  async index(): Promise<ReportIndexEntry[]> {
    return readJsonFile<ReportIndexEntry[]>(this.indexPath, []);
  }
}
