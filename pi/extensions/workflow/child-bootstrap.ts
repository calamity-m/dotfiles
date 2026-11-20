import { readFileSync, realpathSync, writeSync } from "node:fs";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { setTimeout as sleep } from "node:timers/promises";
import { check, hash } from "./definitions.ts";
export default function bootstrap(pi: ExtensionAPI) {
  if (process.env.PI_WORKFLOW_CHILD !== "1") return;
  // Extension hook errors are normally nonfatal. Fail closed in this one-shot child.
  async function guard(fn: () => Promise<void>) {
    try {
      await fn();
    } catch (e) {
      writeSync(2, `Workflow bootstrap: ${e}\n`);
      process.exit(78);
    }
  }
  pi.on("session_start", () =>
    guard(async () => {
      // Seed the initial transcript loadout before the prompt starts; a direct
      // MCP tool may not exist until its server connects, so validate later.
      const { tools } = JSON.parse(process.env.PI_WORKFLOW_SETTINGS!);
      pi.setActiveTools(tools);
    }),
  );
  pi.on("before_agent_start", (event, ctx) =>
    guard(async () => {
      const { model, thinking, tools, skillFile, skillHash } = JSON.parse(
        process.env.PI_WORKFLOW_SETTINGS!,
      );
      // MCP servers connect asynchronously at session_start. Pi waits for direct
      // tools at the first prompt, so inspect the registry here, not at startup.
      const unavailable = () => {
        const known = new Set(pi.getAllTools().map((t) => t.name));
        return tools.filter((name: string) => !known.has(name));
      };
      let missing = unavailable();
      const deadline = Date.now() + 10_000;
      while (
        missing.length &&
        missing.every((name: string) => name.startsWith("mcp__")) &&
        Date.now() < deadline
      ) {
        await sleep(50);
        missing = unavailable();
      }
      check(
        !missing.length,
        `Unavailable tools: ${missing.join(", ")}; install their extensions in the child or override tools`,
      );
      pi.setActiveTools(tools);
      check(
        `${ctx.model?.provider}/${ctx.model?.id}` === model,
        `Model ${model} unavailable; check provider configuration`,
      );
      check(
        pi.getThinkingLevel() === thinking,
        `Model cannot use thinking level ${thinking}`,
      );
      const selected = pi.getActiveTools();
      check(
        selected.length === tools.length &&
          tools.every((t) => selected.includes(t)),
        "Child tool selection differs from requested tools",
      );
      check(
        event.prompt && Buffer.byteLength(event.prompt) <= 1024 * 1024,
        "Expanded workflow input exceeds 1 MiB or is missing; reduce the instruction or handoff",
      );
      if (skillFile) {
        check(
          event.systemPromptOptions.skills?.some(
            (s) => realpathSync(s.filePath) === skillFile,
          ) && hash(readFileSync(skillFile)) === skillHash,
          "Selected skill changed or not loaded",
        );
        check(
          event.prompt &&
            event.prompt.startsWith("<skill ") &&
            event.prompt.split("\n", 1)[0].includes(`location="${skillFile}"`),
          "Native skill expansion missing or wrong skill file",
        );
      }
    }),
  );
}
