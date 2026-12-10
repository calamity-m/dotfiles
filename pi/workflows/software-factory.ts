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
        ...(priorJudge
          ? {
              dependsOn: [priorJudge],
              when: { source: priorJudge, verdict: "REVISE" },
            }
          : {}),
        instruction: {
          prompt: `Implement round ${number} of ${maxRounds}. ${
            priorJudge
              ? "Use the previous judge's accepted findings to revise the existing implementation. Keep the original task and baseline; don't restart or undo unrelated work."
              : "Start from the original task or referenced plan. Identify the starting baseline and relevant pre-existing changes, then implement the requested work without disturbing unrelated changes."
          }

Run relevant checks. Do not commit or push. Give the reviewer a concise handoff for the full task: baseline, changed paths (including additions and deletions), behavior and tests, commands and actual results, and any unfinished work. Distinguish unrelated pre-existing changes from task changes.`,
        },
      },
      {
        id: id("review"),
        dependsOn: [id("implement")],
        tools: inspectionTools,
        instruction: {
          prompt: `Review the full implementation against the original task, not just this round's edits. Use the implementation handoff to locate changed code and tests, then inspect the actual files. Check correctness, missing requirements, and meaningful edge cases or test gaps. Treat reported check results as handoff evidence, not checks you ran. Do not edit files.

Report only evidence-backed, actionable findings. For each finding:
- Cite the relevant file and line or symbol, or the exact command and relevant reported output. Separate code you inspected from results reported by the implementer.
- State the expected behavior and its basis in the original task or an established repository contract. Trace the concrete condition through the code to the consequence; do not assume inputs, caller behavior, or requirements that you have not verified. A code trace can establish a defect without a runtime reproduction.
- Identify the smallest necessary correction and its expected outcome.

Before reporting a finding, inspect relevant callers, guards, defaults, and tests for evidence that would disprove it. For missing behavior or coverage, identify the specific requirement or meaningful behavior and the relevant implementation or tests you inspected; absence in one file is not proof that it is missing everywhere. A missing test alone is not evidence of an implementation defect. Do not turn hypothetical risks, preferred designs, or a sense that something ought to exist into required work.

Keep unverified concerns and review limitations separate from findings, naming the missing evidence rather than asserting a defect. Say what you inspected and whether anything necessary could not be verified. If no findings meet this standard, say so; do not invent work to fill the report.`,
        },
      },
      {
        id: id("judge"),
        dependsOn: [id("implement"), id("review")],
        verdicts: {
          DONE: "ok",
          REVISE: last ? "incomplete" : "ok",
          BLOCKED: "incomplete",
        },
        tools: inspectionTools,
        instruction: {
          prompt: `Judge the review against the original task, the implementation handoff, and repository evidence. Independently verify each actionable finding before accepting it; the reviewer's confidence or a citation alone is not evidence. Do not edit files.

For each finding, inspect the cited code or reported output and enough surrounding context to verify the expected behavior, the triggering condition, and the claimed consequence. Check callers, guards, defaults, and tests for counterevidence. Distinguish inspected code from implementer-reported check results; do not claim to have run checks. Accept reasoned code traces, but reject conclusions that depend on unverified assumptions about requirements, inputs, reachability, or behavior. Narrow overstated claims to what the evidence actually establishes.

Accept missing-implementation or test-gap findings only when tied to a concrete task requirement or established behavior and supported by inspection of the relevant code or tests. Missing coverage does not by itself prove broken behavior. Do not require speculative hardening, preferred designs, or additions merely because they feel absent. Mark unsupported claims as unverified and contradicted claims as rejected; neither belongs in the next round's required work. An unverified concern is not automatically a blocker: use BLOCKED only when the missing evidence is necessary to assess the requested work, and explain why.

Start with exactly one of these tokens on its own line:
DONE — The requested work is complete, there is enough evidence to assess it, and no actionable findings remain.
REVISE — Concrete, actionable work remains that another implementation round could address.${last ? " This is the final round; report the remaining work rather than claiming completion." : ""}
BLOCKED — A human decision, missing prerequisite, or unresolved verification gap prevents a responsible verdict.

Below the verdict, summarize the full task's status and carry forward the implementation baseline and changed paths. Briefly account for rejected or unverified review claims separately, citing counterevidence or naming the missing fact. For REVISE, list only accepted, evidence-backed findings as concrete next actions with citations and expected outcomes. For BLOCKED, name what is missing, why it prevents assessment, and what a human should do next. For DONE, summarize the evidence for completion and any non-blocking limitations.`,
        },
      },
    ];
  }),
} satisfies WorkflowDefinition;
