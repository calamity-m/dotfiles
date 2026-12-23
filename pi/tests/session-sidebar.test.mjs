import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { activeProfile, cacheUsage, contextUsage, fits, gitStatus, sidebarWidth } from "../extensions/session-sidebar/stats.ts";

function assistant(input, cacheRead, cacheWrite) {
  return {
    type: "message",
    message: { role: "assistant", usage: { input, cacheRead, cacheWrite, output: 500 } },
  };
}

test("cache hits weight all assistant inputs on the selected branch, including writes", () => {
  const branch = [{ type: "message", message: { role: "user" } }, assistant(0, 10, 0)];
  const stats = cacheUsage([...branch, { type: "compaction" }, assistant(30, 20, 40), assistant(0, 0, 0)]);
  assert.deepEqual(stats, { reads: 30, total: 100, rate: 0.3, recent: [1, 2 / 9] });
  assert.equal(cacheUsage([assistant(3, 0, 0)]).rate, 0);
  assert.equal(cacheUsage([assistant(0, 0, 0)]), undefined);
  assert.equal(cacheUsage([]), undefined);
});

test("recent trend keeps the last 16 prompts without dropping older hits from totals", () => {
  const stats = cacheUsage([assistant(16, 0, 0), ...Array(16).fill(assistant(0, 1, 0))]);
  assert.equal(stats.rate, 0.5);
  assert.deepEqual(stats.recent, Array(16).fill(1));
});

test("current context distinguishes unknown after compaction from empty and full", () => {
  const usage = { contextWindow: 128000, tokens: 42000 };
  assert.deepEqual(contextUsage(usage), { used: 42000, limit: 128000, remaining: 86000, rate: 42000 / 128000 });
  assert.equal(contextUsage({ ...usage, tokens: 0 }).remaining, 128000);
  assert.equal(contextUsage({ ...usage, tokens: 130000 }).remaining, 0);
  assert.equal(contextUsage({ ...usage, tokens: null }), undefined);
  assert.equal(contextUsage(undefined), undefined);
});

test("resizing reserves 28 cells only when at least 80 remain", () => {
  assert.equal(sidebarWidth, 28);
  assert.deepEqual([120, 108, 107, 28, 108].map(fits), [true, true, false, false, true]);
});

test("regular Pi reflows the visible viewport and restores its renderer on toggle and reload", async t => {
  const agentDir = await mkdtemp(join(tmpdir(), "sidebar-preference-"));
  t.after(() => rm(agentDir, { recursive: true, force: true }));
  const modules = {
    "@earendil-works/pi-coding-agent": `
      export const getAgentDir = () => ${JSON.stringify(agentDir)};
      export const estimateTokens = message => message.size ?? message.content[0].size;
    `,
    "@earendil-works/pi-tui": `
      export class HStack {}
      export const isViewportTUI = () => false;
      export const replaceControlCharacters = s => s;
      export const visibleWidth = s => s.length;
      export const truncateToWidth = (s, width) => s.slice(0, width);
      export const compositeTuiLine = (line, row, start) => line.padEnd(start) + row;
    `,
  };
  const hooks = registerHooks({
    resolve(name, context, next) {
      if (!modules[name]) return next(name, context);
      return { url: `data:text/javascript,${encodeURIComponent(modules[name])}`, shortCircuit: true };
    },
  });
  const { default: sidebar } = await import("../extensions/session-sidebar/index.ts").finally(() => hooks.deregister());
  const { contextParts } = await import("../extensions/session-sidebar/context.ts");
  const mixed = [
    { role: "system", size: 8 },
    { role: "system", size: 2 },
    { role: "user", size: 5 },
    { role: "assistant", content: [
      { type: "text", size: 5 }, { type: "toolCall", size: 10 }, { type: "thinking", size: 10 },
    ] },
    { role: "toolResult", size: 50 },
    { role: "bashExecution", excludeFromContext: true, size: 200 },
    { role: "compactionSummary", size: 5 },
  ];
  const parts = contextParts(mixed, 100, 20);
  assert.deepEqual(parts.map(p => [p.label, p.tokens, p.cells]), [
    ["System", 10, 2], ["Messages", 10, 2], ["Calls", 10, 2],
    ["Results", 50, 10], ["Thinking", 10, 2], ["Other", 10, 2],
  ]);
  assert.equal(new Set(parts.map(p => p.color)).size, 6);
  const scaled = contextParts(mixed, 67, 13);
  assert.equal(scaled.reduce((n, p) => n + p.cells, 0), 13);
  assert.equal(scaled.reduce((n, p) => n + p.tokens, 0), 67);

  const handlers = {};
  sidebar({
    on(event, fn) { handlers[event] = fn; },
    registerCommand(name, command) { handlers[name] = command.handler; },
  });
  const original = width => ["history", "x".repeat(width), "editor", "footer"];
  const renderer = { render: original, terminal: { rows: 3 }, requestRender() {} };
  // Pi's proxy returns a new bound function on every property read.
  const tui = new Proxy(renderer, {
    get(target, key) {
      const value = target[key];
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  let widget;
  const ctx = {
    mode: "tui", cwd: process.cwd(), getContextUsage() {},
    sessionManager: {
      getSessionId: () => "01234567-1234-4567-89ab-0123456789ab",
      getSessionName: () => undefined,
      getHeader: () => ({ parentSession: "/sessions/2026-05-01T00-00-00_abcdef01-1234-4567-89ab-0123456789ab.jsonl" }),
      getBranch: () => [],
      buildSessionProjection: () => ({ messages: [{ role: "user", size: 32000 }, { role: "toolResult", size: 64000 }] }),
    },
    ui: { setWidget(_name, factory) {
      widget?.dispose();
      widget = factory?.(tui, { fg: (_, text) => text });
    } },
  };
  handlers.session_start({ reason: "startup" }, ctx);
  assert.equal(renderer.render, original);
  await handlers.sidebar("", { ...ctx, mode: "rpc" });
  assert.equal(renderer.render, original);
  await handlers.sidebar("", ctx);
  assert.deepEqual(renderer.render(107), original(107));
  const lines = renderer.render(108);
  assert.equal(lines[0], "history");
  assert.equal(lines[1], "x".repeat(80) + "│ Context  —");
  assert.ok(lines[2].startsWith("editor"));
  assert.ok(lines[3].startsWith("footer"));
  assert.equal(lines.length, 4);

  renderer.terminal.rows = 24;
  ctx.getContextUsage = () => ({ tokens: 96000, contextWindow: 128000 });
  const branch = [assistant(100, 0, 0), { type: "compaction" }];
  ctx.sessionManager.getBranch = () => branch;
  handlers.turn_start({}, ctx);
  assert.ok(renderer.render(108)[0].endsWith("│ Context  75% used"));
  assert.ok(renderer.render(108)[7].endsWith("│ Cache    —"));
  assert.ok(renderer.render(108).some(line => line.endsWith("│ Turn     #2")));
  branch.push(assistant(0, 100, 0));
  handlers.turn_end({}, ctx);
  const panel = renderer.render(108).map(line => line.slice(80));
  assert.ok(panel.every(line => line.length <= sidebarWidth));
  assert.deepEqual(panel.slice(0, 12), [
    "│ Context  75% used",
    "│ ███████████████░░░░░",
    "│ Tokens   96k / 128k",
    "│ Free     32k",
    "│ ■ Messages ~32k",
    "│ ■ Results  ~64k",
    "│",
    "│ Cache    50% branch hits",
    "│ ██████████░░░░░░░░░░",
    "│ Reused   100 / 200",
    "│ Last     100% hits",
    "│ Recent → ·█",
  ]);
  assert.deepEqual(panel.slice(-3), ["│ Session  01234567", "│ Turn     #2", "│ Parent   abcdef01"]);
  ctx.sessionManager.getSessionName = () => "Sidebar work";
  handlers.session_info_changed({}, ctx);
  assert.ok(renderer.render(108).at(-2).endsWith("│ Name     Sidebar work"));
  renderer.terminal.rows = 19;
  assert.ok(renderer.render(108).at(-1).endsWith("│ Parent   abcdef01"));
  ctx.sessionManager.getBranch = () => [{ type: "compaction" }, assistant(1, 2, 0)];
  handlers.session_tree({}, ctx);
  assert.ok(renderer.render(108).some(line => line.endsWith("│ Turn     #1")));
  ctx.getContextUsage = () => ({ tokens: null, contextWindow: 128000 });
  handlers.session_compact({}, ctx);
  assert.ok(renderer.render(108)[0].endsWith("│ Context  —"));
  await handlers.sidebar("", ctx);
  assert.equal(renderer.render, original);
  await handlers.sidebar("", ctx);
  handlers.session_shutdown({ reason: "reload" }, ctx);
  assert.equal(renderer.render, original);
  handlers.session_start({ reason: "startup" }, { ...ctx, mode: "rpc" });
  assert.equal(renderer.render, original);
  for (const reason of ["reload", "resume", "fork", "startup"]) {
    handlers.session_start({ reason }, ctx);
    assert.notEqual(renderer.render, original);
    handlers.session_shutdown({ reason: "quit" }, ctx);
    assert.equal(renderer.render, original);
  }
  handlers.session_start({ reason: "startup" }, ctx);
  await handlers.sidebar("", ctx);
  handlers.session_start({ reason: "reload" }, ctx);
  assert.equal(renderer.render, original);
});

test("profile requires an explicit active name in the agent's profiles file", async t => {
  const dir = await mkdtemp(join(tmpdir(), "session-sidebar-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "pi-profiles.json");
  const read = () => activeProfile(dir, new AbortController().signal);
  assert.equal(await read(), undefined);
  await writeFile(file, "{");
  assert.equal(await read(), undefined);
  const profiles = { default: {}, work: {} };
  for (const active of [undefined, "missing", "work"]) {
    await writeFile(file, JSON.stringify({ active, profiles }));
    assert.equal(await read(), active === "work" ? "work" : undefined);
  }
});

test("Git reports unborn branches, untracked files, detached HEAD and cancellation", async t => {
  const cwd = await mkdtemp(join(tmpdir(), "session-sidebar-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const status = () => gitStatus(cwd, new AbortController().signal);
  assert.equal(await status(), undefined);
  git("init", "-q", "-b", "main");
  assert.deepEqual(await status(), { branch: "main", state: "clean" });
  await writeFile(join(cwd, "untracked"), "new");
  assert.deepEqual(await status(), { branch: "main", state: "dirty" });
  git("add", "untracked");
  git("-c", "user.name=test", "-c", "user.email=test@example.org", "commit", "--no-gpg-sign", "-qm", "fixture");
  git("checkout", "--detach", "-q");
  assert.deepEqual(await status(), { branch: git("rev-parse", "HEAD").slice(0, 8), state: "clean" });
  assert.equal(await gitStatus(cwd, AbortSignal.abort()), undefined);
});
