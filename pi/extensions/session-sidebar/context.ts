import { estimateTokens, type ExtensionContext } from "@earendil-works/pi-coding-agent";

type Messages = ReturnType<ExtensionContext["sessionManager"]["buildSessionProjection"]>["messages"];

const colors = {
  System: "syntaxKeyword",
  Messages: "accent",
  Calls: "warning",
  Results: "success",
  Thinking: "thinkingXhigh",
  Other: "muted",
} as const;

export function contextParts(messages: Messages, used: number, filled: number) {
  const counts = {
    System: 0,
    Messages: 0, Calls: 0, Results: 0, Thinking: 0, Other: 0,
  };
  for (const message of messages) {
    switch (message.role) {
      case "system": counts.System += estimateTokens(message); break;
      case "assistant":
        for (const block of message.content) {
          const key = block.type === "toolCall" ? "Calls" : block.type === "thinking" ? "Thinking" : "Messages";
          counts[key] += estimateTokens({ ...message, content: [block] });
        }
        break;
      case "user": counts.Messages += estimateTokens(message); break;
      case "toolResult": counts.Results += estimateTokens(message); break;
      case "bashExecution":
        if (!message.excludeFromContext) counts.Results += estimateTokens(message);
        break;
      default: counts.Other += estimateTokens(message);
    }
  }

  // Keep Pi's total authoritative. Round cumulative boundaries so segments add up.
  const estimate = Object.values(counts).reduce((sum, count) => sum + count, 0);
  counts.Other += Math.max(0, used - estimate);
  const total = Math.max(estimate, used, 1);
  let cumulative = 0;
  let cells = 0;
  let tokens = 0;
  return (Object.keys(counts) as (keyof typeof counts)[]).map(label => {
    cumulative += counts[label];
    const next = Math.round(cumulative * used / total);
    const end = used ? Math.round(next * filled / used) : 0;
    const part = { label, color: colors[label], cells: end - cells, tokens: next - tokens };
    cells = end;
    tokens = next;
    return part;
  }).filter(part => part.tokens > 0);
}
