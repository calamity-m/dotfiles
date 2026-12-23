import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const dir = mkdtempSync(join(tmpdir(), "pi-session-name-"));
after(() => rmSync(dir, { recursive: true, force: true }));
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier !== "@earendil-works/pi-coding-agent") return next(specifier, context);
    const source = `export const getAgentDir = () => ${JSON.stringify(dir)}`;
    return { url: `data:text/javascript,${encodeURIComponent(source)}`, shortCircuit: true };
  },
});
const { default: extension } = await import("../extensions/session-name.ts");
hooks.deregister();

function setup(settings = { enabled: true, model: "local/team/model" }) {
  writeFileSync(join(dir, "session-name.json"), JSON.stringify(settings));
  const state = { requests: [] };
  extension({
    on(event, handler) { assert.equal(event, "turn_end"); state.handler = handler; },
    registerCommand(name, { handler }) {
      assert.equal(name, "session-name-model");
      state.configure = (args = "", choice) => handler(args, {
        hasUI: true,
        modelRegistry: { getAvailable: () => [{ provider: "local", id: "team/model" }] },
        ui: {
          select(_, options) { state.options = options; return choice; },
          notify(message, level) { state.notice = { message, level }; },
        },
      });
    },
    getSessionName: () => state.name,
    setSessionName(name) { state.name = name; },
  });
  state.turn = count => state.handler({}, {
    sessionManager: { getBranch: () => [
      { type: "message", message: { role: "user", content: "Fix parser" } },
      { type: "message", message: { role: "toolResult", content: "secret" } },
      ...Array.from({ length: count }, () => ({ type: "message", message: {
        role: "assistant", content: [{ type: "thinking", thinking: "secret" }, { type: "toolCall" }],
      } })),
    ] },
    modelRegistry: {
      find: (provider, id) => ({ provider, id }),
      async complete(model, context) {
        state.requests.push({ model, prompt: context.messages[0].content });
        state.duringRequest?.();
        return { stopReason: "stop", content: [{ type: "text", text: " Parser\nrepair " }] };
      },
    },
  });
  return state;
}

test("requires explicit opt-in and a qualified model", async () => {
  for (const settings of [{ enabled: false, model: "local/test" }, { enabled: true, model: "test" }]) {
    const state = setup(settings);
    await state.turn(5);
    assert.equal(state.requests.length, 0);
  }
});

test("picker enables naming immediately and off preserves the selected model", async () => {
  const state = setup({ enabled: false });
  await state.configure("", "local/team/model");
  assert.deepEqual(state.options, ["off", "local/team/model"]);
  await state.turn(5);
  assert.equal(state.name, "Parser repair");
  await state.configure("off");
  state.name = undefined;
  await state.turn(5);
  assert.equal(state.requests.length, 1);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "session-name.json"), "utf8")),
    { enabled: false, model: "local/team/model" });
});

test("cancellation and unavailable models leave settings unchanged", async () => {
  const state = setup({});
  await state.configure();
  await state.configure("unknown/model");
  assert.equal(state.notice.level, "warning");
  assert.equal(readFileSync(join(dir, "session-name.json"), "utf8"), "{}");
  await state.configure("local/team/model");
  await state.turn(5);
  assert.equal(state.name, "Parser repair");
});

test("counts persisted assistant turns and sends only transcript text on turn five", async () => {
  const state = setup();
  await state.turn(4);
  assert.equal(state.requests.length, 0);
  await state.turn(5);
  assert.equal(state.name, "Parser repair");
  state.name = undefined;
  await state.turn(6);
  assert.deepEqual(state.requests, [{ model: { provider: "local", id: "team/model" }, prompt: "user: Fix parser" }]);
});

test("respects names set before and during generation", async () => {
  const state = setup();
  state.name = "Existing";
  await state.turn(5);
  assert.equal(state.requests.length, 0);
  state.name = undefined;
  state.duringRequest = () => { state.name = "Manual"; };
  await state.turn(5);
  assert.equal(state.name, "Manual");
});

test("provider errors leave the session unnamed and do not interrupt the turn", async () => {
  const state = setup();
  state.duringRequest = () => { throw new Error("offline"); };
  await state.turn(5);
  assert.equal(state.name, undefined);
});
