import { safe, check } from "./definitions.ts";
export const usage =
  "/wf [list | run NAME [--approve-each] -- TASK | status [RUN] | resume RUN | retry RUN NODE | pause | cancel [RUN]]";
export function parse(args: string) {
  const raw = args.trim();
  if (!raw || raw === "list") return { op: "list" };
  const run = /^run\s+(\S+)\s+(?:(--approve-each)\s+)?--\s([\s\S]+)$/.exec(
    args.trimStart(),
  );
  if (run) {
    check(safe(run[1]) && run[3].trim(), usage);
    return { op: "run", name: run[1], each: !!run[2], task: run[3] };
  }
  const [op, ...ids] = raw.split(/\s+/);
  check(
    ids.every(safe) &&
      ((op === "pause" && !ids.length) ||
        (["status", "cancel"].includes(op) && ids.length <= 1) ||
        (op === "resume" && ids.length === 1) ||
        (op === "retry" && ids.length === 2)),
    usage,
  );
  return { op, id: ids[0], node: ids[1] };
}
