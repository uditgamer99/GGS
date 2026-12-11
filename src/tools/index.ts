import type { ToolDefinition } from "./types.ts";
import { createFileTool, deleteFileTool, listDirTool, readFileTool, writeFileTool } from "./fs.ts";
import { grepTool, searchFilesTool } from "./search.ts";
import { gitDiffTool, gitStatusTool } from "./git.ts";
import { runBuildTool, runTestsTool, staticAnalysisTool } from "./exec.ts";
import { inspectAssetTool } from "./assets.ts";
import { writeReportTool } from "./reports.ts";

export function createDefaultTools(): ToolDefinition[] {
  return [
    readFileTool,
    listDirTool,
    searchFilesTool,
    grepTool,
    writeFileTool,
    createFileTool,
    deleteFileTool,
    gitStatusTool,
    gitDiffTool,
    runTestsTool,
    runBuildTool,
    staticAnalysisTool,
    inspectAssetTool,
    writeReportTool,
  ];
}
