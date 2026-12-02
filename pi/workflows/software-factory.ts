import { unrollRounds } from "../extensions/workflow/rounds.ts";
import type { WorkflowDefinition } from "../extensions/workflow/types.ts";

const maxRounds = 3;
const inspectionTools = ["read", "grep", "find", "ls"];

export default {
  name: "software-factory",
  description: `Implement, review, and revise a task in up to ${maxRounds} rounds.`,
  nodes: unrollRounds(maxRounds, ({ number, last, id, previous }) => {
    const priorJudge = previous?.("judge");
    return [
      {
        id: id("implement"),
        approval: "manual",
        ...(priorJudge ? {
          dependsOn: [priorJudge],
          when: { source: priorJudge, verdict: "REVISE" },
        } : {}),
        instruction: {
          prompt: `Implement round ${number} of ${maxRounds}. ${priorJudge
            ? "Use the previous judge's accepted findings to revise the existing implementation. Keep the original task and baseline; don't restart or undo unrelated work."
            : "Start from the original task or referenced plan. Identify the starting baseline and relevant pre-existing changes, then implement the requested work without disturbing unrelated changes."}

Run relevant checks. Do not commit or push. Give the reviewer a concise handoff for the full task: baseline, changed paths (including additions and deletions), behavior and tests, commands and actual results, and any unfinished work. Distinguish unrelated pre-existing changes from task changes.`,
        },
      },
      {
        id: id("review"),
        dependsOn: [id("implement")],
        tools: inspectionTools,
        instruction: {
          prompt: `Review the full implementation against the original task, not just this round's edits. Use the implementation handoff to locate changed code and tests, then inspect the actual files. Check correctness, missing requirements, and meaningful edge cases or test gaps. Treat reported check results as handoff evidence, not checks you ran. Do not edit files.

For each actionable finding, cite a path and symbol or line, explain the consequence, and identify what needs to change. Distinguish confirmed findings from review limitations. Say what you inspected and whether anything necessary could not be verified.`,
        },
      },
      {
        id: id("judge"),
        dependsOn: [id("implement"), id("review")],
        verdicts: { DONE: "ok", REVISE: last ? "incomplete" : "ok", BLOCKED: "incomplete" },
        tools: inspectionTools,
        instruction: {
          prompt: `Judge the review against the original task, the implementation handoff, and repository evidence. Verify actionable findings before accepting them. Do not edit files.

Start with exactly one of these tokens on its own line:
DONE — The requested work is complete, there is enough evidence to assess it, and no actionable findings remain.
REVISE — Concrete, actionable work remains that another implementation round could address.${last ? " This is the final round; report the remaining work rather than claiming completion." : ""}
BLOCKED — A human decision, missing prerequisite, or unresolved verification gap prevents a responsible verdict.

Below the verdict, summarize the full task's status and carry forward the implementation baseline and changed paths. For REVISE, list only accepted findings as concrete next actions with citations and expected outcomes. For BLOCKED, name what is missing and what a human should do next. For DONE, summarize the evidence for completion and any non-blocking limitations.`,
        },
      },
    ];
  }),
} satisfies WorkflowDefinition;
