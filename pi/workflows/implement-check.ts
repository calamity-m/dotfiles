import { unrollRounds } from "../extensions/workflow/rounds.ts";
import type { WorkflowDefinition } from "../extensions/workflow/types.ts";

const maxRounds = 3;

export default {
  name: "implement-check",
  description: `Continue one implementation session with a fresh completion check each round (up to ${maxRounds}).`,
  nodes: unrollRounds(maxRounds, ({ id, previous, last }) => {
    const priorCheck = previous?.("check");
    return [
      {
        id: id("implement"),
        approval: "manual",
        sessionFrom: previous?.("implement"),
        dependsOn: priorCheck ? [priorCheck] : [],
        when: priorCheck ? { source: priorCheck, verdict: "REVISE" } : undefined,
        instruction: {
          prompt: `${priorCheck
            ? "Continue your previous implementation. Address the checker's outstanding requirements."
            : "Implement the original task."}
Run relevant checks. Summarize the full implementation, changed paths, check results and any unfinished work. Do not commit or push.`,
        },
      },
      {
        id: id("check"),
        dependsOn: [id("implement")],
        tools: ["read", "grep", "find", "ls"],
        verdicts: { DONE: "ok", REVISE: last ? "incomplete" : "ok", BLOCKED: "incomplete" },
        instruction: {
          prompt: `Inspect the actual files against the original task. Check only whether the requested work is complete, not style or optional improvements.

Start with exactly one token on its own line:
DONE — All requested work is complete.
REVISE — The implementor can address specific unfinished requirements.
BLOCKED — A missing prerequisite or human decision prevents completion or verification.

Briefly explain the evidence and list any remaining work.`,
        },
      },
    ];
  }),
} satisfies WorkflowDefinition;
