import assert from "node:assert/strict";
import test, { after } from "node:test";
import { registerHooks } from "node:module";
import { Dialogs } from "../extensions/workflow/dialogs.ts";

const hooks = registerHooks({
  resolve(id, ctx, next) {
    if (id !== "@earendil-works/pi-tui") return next(id, ctx);
    const module = `
      export class Text {
        constructor(text) { this.text = text; }
        render(width) { return this.text.split("\\n").flatMap(line => {
          const result = [];
          for (let i = 0; i < line.length; i += width) result.push(line.slice(i, i + width));
          return result.length ? result : [""];
        }); }
        invalidate() {}
      }
      export const truncateToWidth = (text, width) => text.slice(0, width);
      export const matchesKey = (data, key) => data === key;
    `;
    return { url: `data:text/javascript,${encodeURIComponent(module)}`, shortCircuit: true };
  },
});
after(() => hooks.deregister());
const { showApproval } = await import("../extensions/workflow/approval-view.ts");
const request = { id: "p", method: "select", title: "Allow unsandboxed host execution for command: npm test?", options: ["Deny", "Allow once"] };
const source = "Workflow software-factory / run-id / implement-1 / attempt-1";
const tick = () => new Promise(setImmediate);
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
function terminal() {
  let view;
  const ctx = { hasUI: true, mode: "tui", ui: {
    custom: (build, options) => new Promise((done) => {
      assert.equal(options.blocked.kind, "permission");
      view = build({ terminal: { rows: 20 }, requestRender() {} }, { fg: (_, text) => text },
        { matches: (data, key) => key === `tui.select.${data}` }, done);
    }),
  } };
  return { ctx, get view() { return view; } };
}

test("approval UI defaults to dismissal and maps only an explicit option back to the child", async () => {
  for (const [keys, expected] of [
    [["confirm"], undefined], [["cancel"], undefined],
    [["down", "confirm"], "Deny"],
    [["down", "down", "confirm"], "Allow once"],
  ]) {
    const ui = terminal();
    const result = showApproval(ui.ctx, source, request, new AbortController().signal);
    assert.match(ui.view.render(100).join("\n"), /› Dismiss \/ deny request/);
    for (const key of keys) ui.view.handleInput(key);
    assert.equal(await result, expected);
  }
});
test("approval shows source and the entire scrollable literal command, including long options", async () => {
  const ui = terminal();
  const long = { ...request, title: "Allow full network access?\n" + "first\n".repeat(30) + "last command\x1b[2J\r", options: ["Deny", "Allow once\n" + "long-option-".repeat(20)] };
  const result = showApproval(ui.ctx, source, long, new AbortController().signal);
  assert(ui.view.render(90).every((line) => !line.includes("\n")), "Picker labels remain single-line");
  const first = ui.view.render(90).join("\n");
  assert.match(first, /software-factory/);
  assert.match(first, /implement-1 \/ attempt-1/);
  const pages = [first];
  for (let i = 0; i < 10; i++) {
    ui.view.handleInput("pageDown");
    pages.push(ui.view.render(90).join("\n"));
  }
  assert.match(pages.join("\n"), /last command\\x1b\[2J\\x0d/);
  assert(!pages.join("\n").includes("\x1b"));
  ui.view.handleInput("home");
  assert.equal(ui.view.render(90).join("\n"), first);
  ui.view.handleInput("cancel");
  assert.equal(await result, undefined);
});
test("aborting a parent approval dismisses it, and already aborted/headless contexts open no dialog", async () => {
  const ctl = new AbortController(), ui = terminal();
  const answer = showApproval(ui.ctx, source, request, ctl.signal);
  ctl.abort();
  assert.equal(await answer, undefined);
  assert.equal(await showApproval({ ...ui.ctx, ui: { custom: () => assert.fail("Opened after cancellation") } }, source, request, ctl.signal), undefined);
  assert.equal(await showApproval({ hasUI: false }, source, request, new AbortController().signal), undefined);
});
test("RPC parents receive a source-labelled selection and exact child option mapping", async () => {
  const ctl = new AbortController();
  const ctx = { hasUI: true, mode: "rpc", ui: { select: async (title, options, settings) => {
    assert.match(title, /Workflow software-factory/);
    assert.match(title, /npm test/);
    assert.equal(options[0], "Dismiss workflow request");
    assert.equal(settings.signal, ctl.signal);
    return options[2];
  } } };
  assert.equal(await showApproval(ctx, source, request, ctl.signal), "Allow once");
  const confirm = { id: "c", method: "confirm", title: "Allow?", message: "Full command" };
  ctx.ui.select = async (_, options) => options[2];
  assert.equal(await showApproval(ctx, source, confirm, ctl.signal), true);
  ctx.ui.select = async (_, options) => options[1];
  assert.equal(await showApproval(ctx, source, confirm, ctl.signal), false);
  ctx.ui.select = async () => "not a displayed choice";
  assert.equal(await showApproval(ctx, source, request, ctl.signal), undefined);
});
test("launch approvals and worker requests share one serial dialog queue", async () => {
  const dialogs = new Dialogs(), ctl = new AbortController(), first = deferred(), order = [];
  const batch = dialogs.run(ctl.signal, async () => { order.push("batch"); return first.promise; });
  const worker = dialogs.run(ctl.signal, async () => { order.push("worker"); return "Allow once"; });
  await tick();
  assert(dialogs.busy);
  assert.deepEqual(order, ["batch"]);
  first.resolve("approve");
  assert.equal(await batch, "approve");
  assert.equal(await worker, "Allow once");
  assert.deepEqual(order, ["batch", "worker"]);
  assert(!dialogs.busy);
});
test("cancelling the queue dismisses the current dialog and skips queued requests", async () => {
  const dialogs = new Dialogs(), ctl = new AbortController();
  let aborted = false;
  const first = dialogs.run(ctl.signal, async (signal) => new Promise((resolve) => {
    signal.addEventListener("abort", () => { aborted = true; resolve(undefined); }, { once: true });
  }));
  const second = dialogs.run(ctl.signal, async () => assert.fail("Queued request opened after cancellation"));
  await tick();
  dialogs.cancel();
  assert.equal(await first, undefined);
  assert.equal(await second, undefined);
  assert(aborted);
  assert(!dialogs.busy);
  assert.equal(await dialogs.run(ctl.signal, async () => "next run"), "next run");
});
test("worker timeout/exit cancels its queued dialog, and a failed dialog does not strand the queue", async () => {
  const dialogs = new Dialogs(), ctl = new AbortController(), queued = new AbortController(), gate = deferred();
  const first = dialogs.run(ctl.signal, () => gate.promise);
  const second = dialogs.run(queued.signal, async () => assert.fail("Cancelled queued dialog opened"));
  queued.abort();
  gate.resolve();
  await Promise.all([first, second]);
  await assert.rejects(dialogs.run(ctl.signal, async () => { throw Error("UI error"); }), /UI error/);
  assert.equal(await dialogs.run(ctl.signal, async () => "next"), "next");
  assert(!dialogs.busy);
});
