import type { WorkflowDefinition } from "../extensions/workflow/types.ts";
const unresolved = {
  unresolved: "Supply the intended skill or inline instructions.",
};
export default {
  name: "hardcore-review",
  description: "Review fan-out and vetted report (unfinished scaffold)",
  nodes: [
    { id: "contextualize", approval: "manual", instruction: unresolved },
    {
      id: "precursor-review",
      dependsOn: ["contextualize"],
      instruction: unresolved,
    },
    {
      id: "bug-hunt",
      dependsOn: ["precursor-review"],
      approval: "manual",
      instruction: { skill: "bug-hunt" },
    },
    {
      id: "security-review",
      dependsOn: ["precursor-review"],
      approval: "manual",
      instruction: unresolved,
    },
    {
      id: "code-review",
      dependsOn: ["precursor-review"],
      approval: "manual",
      instruction: unresolved,
    },
    {
      id: "vet",
      dependsOn: ["bug-hunt", "security-review", "code-review"],
      instruction: unresolved,
    },
    {
      id: "report-compilation",
      dependsOn: ["vet"],
      approval: "manual",
      instruction: unresolved,
    },
  ],
} satisfies WorkflowDefinition;
