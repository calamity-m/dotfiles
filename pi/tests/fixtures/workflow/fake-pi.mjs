#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
const input = readFileSync(0, "utf8");
if (input === "hang") {
  process.on("SIGTERM", () => {});
  writeFileSync("worker.pid", String(process.pid));
  setInterval(() => {}, 10000);
} else if (input === "fail") {
  console.error("fixture diagnostic");
  process.exitCode = 3;
} else {
  console.log(
    JSON.stringify({
      type: "message_end",
      message: {
        role: "assistant",
        stopReason: "stop",
        content: [{ type: "text", text: input }],
      },
    }),
  );
  console.log('{"type":"agent_settled","aborted":false}');
}
