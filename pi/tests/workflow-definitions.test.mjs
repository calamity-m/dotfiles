import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discover, load, resolve } from "../extensions/workflow/definitions.ts";
const settings = { model: "p/m", thinking: "medium", tools: ["read"] };
const node = { id: "a", instruction: { prompt: "go" } };
const graph = (nodes, options = {}) =>
  resolve({ name: "demo", nodes, ...options }, "demo", settings, []);
test("validation rejects invalid graph and dispatch settings", () => {
  for (const nodes of [
    [],
    [node, node],
    ...[
      { id: ".." },
      { id: "constructor" },
      { dependsOn: ["unknown"] },
      { dependsOn: ["a"] },
      { tools: null },
      { tools: [""] },
      { tools: ["x", "x"] },
      { model: "bare" },
      { thinking: "quick" },
      { approval: "yes" },
      { instruction: {} },
      { instruction: { prompt: " " } },
      { instruction: { prompt: "x", skill: "y" } },
      { instruction: { skill: "missing" } },
    ].map((o) => [{ ...node, ...o }]),
    [
      { ...node, dependsOn: ["b"] },
      { ...node, id: "b", dependsOn: ["a"] },
    ],
    [node, { ...node, id: "b", dependsOn: ["a", "a"] }],
  ])
    assert.throws(() => graph(nodes));
  for (const v of [0, 0.5, -1, null, "3"])
    assert.throws(() => graph([node], { maxConcurrency: v }));
  assert.throws(() => graph([node], { name: "other" }));
  const g = graph([node, { ...node, id: "b", tools: [] }]);
  assert.deepEqual(
    g.nodes.map((n) => n.tools),
    [["read"], []],
  );
  assert.equal(g.maxConcurrency, 3);
});
test("scaffold names all six unresolved nodes together", async () => {
  const dir = new URL("../workflows/", import.meta.url).pathname,
    d = await load(dir, "hardcore-review");
  assert.throws(
    () => resolve(d, d.name, settings, []),
    (e) => {
      for (const n of d.nodes.filter((n) => "unresolved" in n.instruction))
        assert.match(e.message, new RegExp(`\n${n.id}:`));
      return e.message.split("\n").length === 7;
    },
  );
  assert.deepEqual(d.nodes.find((n) => n.id === "vet").dependsOn, [
    "bug-hunt",
    "security-review",
    "code-review",
  ]);
});
test("trusted TS reload by content, not filename", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "workflow-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const v of ["first", "other"]) {
    writeFileSync(
      join(dir, "demo.ts"),
      `const value: string = '${v}'; export default value;`,
    );
    assert.equal(await load(dir, "demo"), v);
  }
  assert.deepEqual(discover(dir), ["demo"]);
  await assert.rejects(load(dir, "../demo"));
});
