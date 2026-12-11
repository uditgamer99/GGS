export const TASK_BLOCK_START = "<<<GGS_TASK>>>";
export const TASK_BLOCK_END = "<<<END_GGS_TASK>>>";

export type TaskExpectedOutput =
  | "plan"
  | "implementation"
  | "docs"
  | "qa"
  | "review"
  | "build"
  | "report";

export type TaskDirective = {
  taskId: string;
  agent: string;
  title: string;
  description: string;
  acceptanceCriteria: string[];
  expectedOutput: TaskExpectedOutput;
  files: string[];
  attempt: number;
  projectSummary?: string;
};
