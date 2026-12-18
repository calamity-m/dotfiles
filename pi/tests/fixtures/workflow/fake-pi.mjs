#!/usr/bin/env node
import { appendFileSync, writeFileSync } from "node:fs";
const emit = (event) => console.log(JSON.stringify(event));
const finish = (text) => {
  emit({ type: "message_end", message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text }] } });
  emit({ type: "agent_settled", aborted: false });
};
let input, buffer = "", replies = 0;
function record(command) {
  if (command.type === "prompt") {
    input = command.message.startsWith("# Instruction\n") ? command.message.split("\n")[1] : command.message;
    if (input === "session") {
      const dir = process.argv[process.argv.indexOf("--session-dir") + 1];
      writeFileSync(`${dir}/fixture.jsonl`, JSON.stringify(process.argv.slice(2)));
    }
    if (input === "fail") {
      console.error("fixture diagnostic");
      process.exit(3);
    }
    if (input === "reject-prompt") {
      emit({ type: "response", id: command.id, success: false, error: "fixture rejected prompt" });
      return;
    }
    if (input === "settle-before-ack") finish(input);
    emit({ type: "response", id: command.id, command: "prompt", success: true, data: { disposition: input === "handled-prompt" ? "handled" : "started" } });
    if (input === "hang") {
      process.on("SIGTERM", () => {});
      writeFileSync("worker.pid", String(process.pid));
      emit({ type: "tool_execution_start", toolCallId: "checks", toolName: "bash", args: { command: "npm test" } });
      emit({ type: "tool_execution_update", toolCallId: "checks", toolName: "bash", partialResult: { content: [{ type: "text", text: "Tests still running" }] } });
      setInterval(() => {}, 10000);
    } else if (input.startsWith("approval") || ["confirm", "editor", "input", "exit-pending", "duplicate"].includes(input)) {
      writeFileSync("worker.pid", String(process.pid));
      const method = ["confirm", "editor", "input"].includes(input) ? input : "select";
      const request = { type: "extension_ui_request", id: "permission-1", method,
        title: "Allow unsandboxed host execution for command: printf 'full command\u2028with separator'?",
        options: ["Deny", "Allow once"], message: "Full command details", ...(
          input === "approval-timeout" ? { timeout: 20 } : input === "approval-timeout-zero" ? { timeout: 0 } : {}
        ) };
      emit(request);
      if (input === "approval-two") emit({ ...request, id: "permission-2" });
      if (input === "duplicate") emit(request);
      if (input === "exit-pending") setTimeout(() => process.exit(0), 30);
    } else if (!["settle-before-ack", "handled-prompt"].includes(input)) {
      finish(input);
    }
  } else if (command.type === "extension_ui_response") {
    appendFileSync("responses.jsonl", JSON.stringify(command) + "\n");
    const granted = command.value === "Allow once" || command.confirmed === true;
    if (granted) writeFileSync("executed", command.id);
    replies++;
    if (input !== "approval-two" || replies === 2) finish(granted ? "allowed" : "denied");
  }
}
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let at;
  while ((at = buffer.indexOf("\n")) !== -1) {
    const line = buffer.slice(0, at);
    buffer = buffer.slice(at + 1);
    record(JSON.parse(line));
  }
});
