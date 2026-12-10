import type { WorkflowDefinition } from "../extensions/workflow/types.ts";
export default {
  name: "hardcore-review",
  description: "Review a change and report confirmed findings in order of impact.",
  maxConcurrency: 4,
  nodes: [
    {
      id: "contextualize",
      approval: "manual",
      instruction: {
        prompt: `Prepare a read-only context brief for the next reviewer. Start from the original task: what behavior or outcome does the requester want, and what is unclear?

Search the codebase for the current implementation. Trace the relevant paths from their entry points to the functions, configuration, and tests that may need to change. Inspect the working-tree diff (including staged changes) and recent Git history for those paths. Explain how relevant changes affect your reading of the task; if you find none, say so rather than inferring intent.

Return a concise Markdown handoff: the task in repository terms, likely change locations and why they matter, relevant recent changes, and any open questions. Cite file paths and symbols, and commit IDs for historical claims. Distinguish observed behavior from proposed changes. Do not edit files.`,
      },
    },
    {
      id: "precursor-review",
      dependsOn: ["contextualize"],
      requiredFirstLine: "PASS",
      instruction: {
        prompt: `Decide whether this change is ready for detailed review. Use the contextualize brief to identify the affected project and inspect the actual diff against the original task. Keep this a quick sanity check, not a full review. Look for clear blockers such as unresolved conflict markers, broken references, or a change that plainly contradicts the request.

Find the project's compile/build (or type-check) and test commands in its docs, manifests, or CI. Run the applicable build and relevant tests from the correct directory. Check that the expected tests actually ran. Do not edit sources, fix failures, or update snapshots to make checks pass.

Start your report with exactly PASS, FAIL, or BLOCKED on its own line. PASS only if all applicable checks succeeded and you found no obvious blocker. FAIL for a failed check or a concrete, evident defect. BLOCKED if a necessary check could not be run or its result is inconclusive. Distinguish a genuinely inapplicable build step from a missing toolchain.

Give the next reviewers a short Markdown handoff: what changed, commands run and their results, any checks skipped and why, and the evidence for your verdict. For a blocker, cite the file or key error and the next action; do not guess at its cause.`,
      },
    },
    {
      id: "bug-hunt",
      dependsOn: ["precursor-review"],
      instruction: { skill: "bug-hunt" },
    },
    {
      id: "security-review",
      dependsOn: ["precursor-review"],
      instruction: { skill: "security-review" },
    },
    {
      id: "code-review",
      dependsOn: ["precursor-review"],
      instruction: { skill: "code-review" },
    },
    {
      id: "test-review",
      dependsOn: ["precursor-review"],
      instruction: { skill: "test-review" },
    },
    {
      id: "comment-review",
      dependsOn: ["precursor-review"],
      instruction: { skill: "comment-review" },
    },

    {
      id: "vet",
      dependsOn: ["bug-hunt", "security-review", "code-review", "test-review", "comment-review"],
      instruction: {
        prompt: `Judge the findings from the four reviewers against the original task and the actual diff. Vet the submitted claims; do not start another review or edit files. Group duplicates by underlying issue and keep their source reviewer names. Agreement between reviewers is not evidence.

For each distinct claim, inspect the cited code and enough surrounding context to decide it. Look for evidence that would overturn it: a guard on the caller's path, a default that differs from the one assumed, or a test that covers the exact case. For behavior claims, verify that the stated condition can occur and leads to the claimed consequence. For design, documentation, or complexity claims, verify the specific mismatch or maintenance cost. For test coverage claims, check whether existing tests actually exercise the cited path and assert the expected result. A confirmed gap is not by itself a defect in the implementation. Use repository evidence; do not build exploits or probe live services.

Return two Markdown sections for report-compilation:
- Confirmed findings: strongest impact first. For each, name the source reviewer(s), cite a file and line or symbol, and explain the evidence and consequence. Narrow overstated claims to what the evidence supports. If none survive, write “No confirmed findings.”
- Not carried forward: account briefly for each remaining claim. Mark it “Rejected” if contradicted, citing the decisive evidence, or “Unverified” if evidence is insufficient, naming the missing fact. Neither belongs in the final findings list.`,
      },
    },
    {
      id: "report-compilation",
      dependsOn: ["vet"],
      instruction: {
        prompt: `Write a short Markdown review report for the person who requested the review. Use the original task for context and vet's confirmed findings as your only source of conclusions. Do not start another review.

Lead with the bottom line in one or two sentences: what was reviewed and the most important confirmed consequence. Then give each confirmed finding once, highest impact first. Use a short descriptive heading or bold bullet, explain when the issue occurs and why it matters in plain language, and include vet's file and line or symbol so the reader can find it. Label missing test coverage as a coverage gap and explain what regression it could miss. Include a next step only if the vetted evidence supports it.

Leave rejected and unverified claims out of the report. If vet confirmed nothing, say “No confirmed findings” for the reviewed scope and stop; do not imply the change is bug-free or approved. Return the report itself, without process commentary.`,
      },
    },
  ],
} satisfies WorkflowDefinition;
