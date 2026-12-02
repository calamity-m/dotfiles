export type Instruction =
  | { skill: string; prompt?: never; unresolved?: never }
  | { prompt: string; skill?: never; unresolved?: never }
  | { unresolved: string; skill?: never; prompt?: never };
export type WorkflowNode = {
  id: string;
  dependsOn?: string[];
  instruction: Instruction;
  approval?: "auto" | "manual";
  requiredFirstLine?: string;
  verdicts?: Record<string, "ok" | "incomplete">;
  when?: { source: string; verdict: string };
  model?: string;
  thinking?: string;
  tools?: string[];
};
export type WorkflowDefinition = {
  name: string;
  description?: string;
  maxConcurrency?: number;
  nodes: WorkflowNode[];
};
export type Settings = { model: string; thinking: string; tools: string[] };
export type Resolved = WorkflowNode &
  Settings & { dependsOn: string[]; skillFile?: string; skillHash?: string };
export type Graph = Omit<WorkflowDefinition, "nodes"> & {
  maxConcurrency: number;
  nodes: Resolved[];
};
export type Attempt = {
  number: number;
  approved?: boolean;
  decision?: "approve" | "pause" | "cancel";
  error?: string;
  worker?: { pid: number; start: string };
  outputHash?: string;
};
export type RecordNode = {
  status:
    | "pending"
    | "awaiting-approval"
    | "approved"
    | "running"
    | "succeeded"
    | "failed"
    | "interrupted"
    | "cancelled"
    | "skipped";
  attempts: Attempt[];
  output?: string;
  verdict?: string;
  skipReason?: string;
};
export type State = {
  version: 1;
  id: string;
  cwd: string;
  task: string;
  graph: Graph;
  approveEach: boolean;
  status: "active" | "paused" | "blocked" | "succeeded" | "cancelled" | "incomplete";
  nodes: Record<string, RecordNode>;
};
