import type { Readable, Writable } from "node:stream";
import { writeSync } from "node:fs";
import { check } from "./definitions.ts";

export type ApprovalRequest =
  | { id: string; method: "select"; title: string; options: string[] }
  | { id: string; method: "confirm"; title: string; message: string };
export type Approve = (
  request: ApprovalRequest,
  signal: AbortSignal,
) => Promise<string | boolean | undefined>;

export async function rpc(
  input: Writable,
  output: Readable,
  logFd: number,
  prompt: string,
  signal: AbortSignal,
  approve?: Approve,
  observe?: (event: unknown) => void,
) {
  let accepted = false, settled = false, ending = false;
  const pending = new AbortController();
  const requests = new Set<string>();
  const alive = AbortSignal.any([signal, pending.signal]);
  const log = (record: object) => {
    writeSync(logFd, JSON.stringify(record) + "\n");
    observe?.(record);
  };
  const send = (record: object) => new Promise<void>((resolve, reject) => {
    input.write(JSON.stringify(record) + "\n", (error) => error ? reject(error) : resolve());
  });
  const end = () => {
    if (accepted && settled && !ending) {
      ending = true;
      pending.abort();
      input.end();
    }
  };
  async function respond(event: any) {
    check(typeof event.id === "string" && !requests.has(event.id), "Invalid or duplicate UI request ID");
    requests.add(event.id);
    check(event.timeout === undefined || (Number.isSafeInteger(event.timeout) && event.timeout >= 0), "Invalid UI timeout");
    const requestSignal = event.timeout === undefined ? alive
      : AbortSignal.any([alive, event.timeout === 0 ? AbortSignal.abort() : AbortSignal.timeout(event.timeout)]);
    let answer: string | boolean | undefined;
    if (event.method === "select" || event.method === "confirm") {
      check(typeof event.title === "string", "Invalid approval title");
      if (event.method === "select")
        check(Array.isArray(event.options) && event.options.every((s: unknown) => typeof s === "string"), "Invalid approval options");
      else check(typeof event.message === "string", "Invalid approval message");
      if (!requestSignal.aborted) {
        let cancel!: () => void;
        try {
          answer = await new Promise<string | boolean | undefined>((resolve) => {
            cancel = () => resolve(undefined);
            requestSignal.addEventListener("abort", cancel, { once: true });
            // A UI failure or a deadline must not strand the child, even when
            // the UI implementation ignores its AbortSignal.
            void Promise.resolve().then(() => requestSignal.aborted ? undefined : approve?.(event, requestSignal))
              .then(resolve, () => resolve(undefined));
          });
        } finally {
          requestSignal.removeEventListener("abort", cancel);
        }
      }
    }
    if (alive.aborted || ending) return;
    const response = { type: "extension_ui_response", id: event.id, ...(
      !requestSignal.aborted && event.method === "select" && typeof answer === "string" && event.options.includes(answer)
        ? { value: answer }
        : !requestSignal.aborted && event.method === "confirm" && answer === true
          ? { confirmed: true }
          : { cancelled: true }
    ) };
    log({ ...response, type: "workflow_ui_response" });
    await send(response);
  }
  // UI requests must not block consumption of stdout (including child exit and
  // settlement). Reject the transport on protocol/write errors, not UI refusal.
  let rejectInteraction!: (error: unknown) => void;
  const interactionError = new Promise<never>((_, reject) => { rejectInteraction = reject; });
  const read = async () => {
    let buffer = "";
    output.setEncoding("utf8");
    for await (const chunk of output) {
      buffer += chunk;
      let boundary: number;
      while ((boundary = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 1);
        const event = JSON.parse(line);
        check(typeof event?.type === "string", "Malformed RPC event");
        log(event);
        if (event.type === "response" && event.id === "workflow-prompt") {
          check(!accepted && event.success === true && event.data?.disposition === "started", event.error || "Child did not start the workflow prompt");
          accepted = true;
          end();
        }
        if (event.type === "agent_start") settled = false;
        if (event.type === "agent_settled") {
          settled = true;
          end();
        }
        if (event.type === "extension_ui_request" && ["select", "confirm", "input", "editor"].includes(event.method))
          void respond(event).catch(rejectInteraction);
      }
    }
    check(!buffer, "Unterminated RPC record");
    check(accepted, "Missing workflow prompt response");
  };
  // Attach the reader before submitting the prompt; a fast child can settle
  // before the prompt acknowledgement is emitted.
  const reading = read();
  try {
    await Promise.race([
      Promise.all([reading, send({ id: "workflow-prompt", type: "prompt", message: prompt })]),
      interactionError,
    ]);
  } finally {
    pending.abort();
    output.destroy();
    // No orphaned reader may write to the log after execute closes its fd.
    await reading.catch(() => {});
  }
}
