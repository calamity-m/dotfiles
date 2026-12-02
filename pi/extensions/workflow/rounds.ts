import { check } from "./definitions.ts";
import type { WorkflowNode } from "./types.ts";

type Round = {
  number: number;
  last: boolean;
  id: (step: string) => string;
  previous?: (step: string) => string;
};

export function unrollRounds(count: number, build: (round: Round) => WorkflowNode[]) {
  check(Number.isSafeInteger(count) && count > 0, "Expected a positive integer round count");
  const ids = (round: number) => (step: string) => `r${round}-${step}`;
  const nodes: WorkflowNode[] = [];
  for (let number = 1; number <= count; number++) {
    nodes.push(...build({
      number,
      last: number === count,
      id: ids(number),
      previous: number === 1 ? undefined : ids(number - 1),
    }));
  }
  return nodes;
}
