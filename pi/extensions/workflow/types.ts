export type Instruction =
  | { skill: string; prompt?: never; unresolved?: never }
  | { prompt: string; skill?: never; unresolved?: never }
  | { unresolved: string; skill?: never; prompt?: never };
export type CallbackContext = Readonly<{
  cwd: string;
  task: string;
  inputs: Readonly<Record<string, string>>;
  signal: AbortSignal;
}>;
export type CallbackResult = string | { report: string; cwd: string };
export type WorkflowCallback = (ctx: CallbackContext) => CallbackResult | Promise<CallbackResult>;

type Schedule = {
  id: string;
  dependsOn?: string[];
  cwdFrom?: string;
  approval?: "auto" | "manual";
  requiredFirstLine?: string;
  verdicts?: Record<string, "ok" | "incomplete">;
  when?: { source: string; verdict: string };
};
export type Settings = { model: string; thinking: string; tools: string[] };
export type WorkflowNode = Schedule & (
  | (Partial<Settings> & { instruction: Instruction; sessionFrom?: string; run?: never })
  | { run: WorkflowCallback; sessionFrom?: never; instruction?: never; model?: never; thinking?: never; tools?: never }
);
export type WorkflowDefinition = {
  name: string;
  description?: string;
  maxConcurrency?: number;
  nodes: WorkflowNode[];
};
type ResolvedSchedule = Schedule & { dependsOn: string[]; approval: "auto" | "manual" };
export type ResolvedAgent = ResolvedSchedule & Settings & {
  instruction: Instruction;
  sessionFrom?: string;
  skillFile?: string;
  skillHash?: string;
};
export type ResolvedCallback = ResolvedSchedule & {
  callback: { definitionHash: string };
};
export type Resolved = ResolvedAgent | ResolvedCallback;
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
  exportedCwd?: string;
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
