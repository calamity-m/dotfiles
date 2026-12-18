import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { discover, hash, load, resolve } from "../extensions/workflow/definitions.ts";
const settings = { model: "p/m", thinking: "medium", tools: ["read"] };
const node = { id: "a", instruction: { prompt: "go" } };
const graph = (nodes, options = {}) =>
  resolve({ name: "demo", nodes, ...options }, "demo", settings, []);
test("sessionFrom requires an upstream agent and an agent consumer", () => {
  const resolveNodes = (...nodes) =>
    resolve({ name: "demo", nodes }, "demo", settings, [], hash("demo"));
  const consumer = { ...node, id: "b", dependsOn: ["a"], sessionFrom: "a" };
  assert.equal(resolveNodes(consumer, node).nodes[0].sessionFrom, "a");
  for (const sessionFrom of ["missing", "b", null, 1])
    assert.throws(() => resolveNodes(node, { ...consumer, sessionFrom }), /sessionFrom/);
  assert.throws(() => resolveNodes(node, { ...consumer, dependsOn: [] }), /upstream agent/);
  assert.throws(() => resolveNodes({ id: "a", run() {} }, consumer), /must name an agent/);
  assert.throws(() => resolveNodes(node, { ...consumer, instruction: undefined, run() {} }), /agent-only/);
});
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
test("conditional dependencies require a declared verdict on a direct dependency", () => {
  const judge = { ...node, id: "judge", verdicts: { DONE: "ok", REVISE: "ok", BLOCKED: "incomplete" } };
  const next = {
    ...node,
    dependsOn: ["judge"],
    when: { source: "judge", verdict: "REVISE" },
  };
  assert.deepEqual(graph([next, judge]).nodes[0].when, next.when);
  for (const invalid of [null, [], {}, { "\nREVISE": "ok" }, { REVISE: "unknown" }])
    assert.throws(() => graph([{ ...judge, verdicts: invalid }]), /invalid verdicts/);
  assert.throws(() => graph([{ ...judge, requiredFirstLine: "DONE" }]), /invalid verdicts/);
  assert.throws(() => graph([{ ...next, dependsOn: [] }, judge]), /direct dependency/);
  assert.throws(() => graph([next, { ...judge, verdicts: { DONE: "ok" } }]), /undeclared verdict/);
  assert.throws(() => graph([next, { ...judge, dependsOn: ["a"] }]), /cycle/);
});
test("callbacks resolve without agent settings or execution and persist only their reference", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "wf-definition-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "demo.ts");
  const source = `export default { name: "demo", nodes: [
    { id: "inspect", verdicts: { READY: "ok" }, run() { throw Error("not during resolution"); } },
    { id: "prepare", dependsOn: ["inspect"], approval: "manual",
      when: { source: "inspect", verdict: "READY" }, requiredFirstLine: "OK",
      async run() { throw Error("not during resolution"); } },
  ] }`;
  writeFileSync(file, source);
  const { definition, definitionHash } = await load(dir, "demo");
  assert.equal(definitionHash, hash(source));
  const graph = resolve(definition, "demo", { model: "", thinking: "off", tools: [] }, [], definitionHash);
  for (const n of graph.nodes) {
    assert.deepEqual(n.callback, { definitionHash });
    for (const key of ["instruction", "run", "model", "thinking", "tools", "skillFile"])
      assert(!Object.hasOwn(n, key), key);
  }
  assert.deepEqual(JSON.parse(JSON.stringify(graph)).nodes, [
    { id: "inspect", dependsOn: [], approval: "auto", verdicts: { READY: "ok" }, callback: { definitionHash } },
    { id: "prepare", dependsOn: ["inspect"], approval: "manual", requiredFirstLine: "OK",
      when: { source: "inspect", verdict: "READY" }, callback: { definitionHash } },
  ]);

  writeFileSync(file, 'throw Error("imported changed file");');
  await assert.rejects(load(dir, "demo", definitionHash), /Workflow definition changed/);
  await assert.rejects(load(dir, "demo"), /imported changed file/);
});

test("callback validation rejects mixed dispatch and invalid shared settings", () => {
  const callback = { id: "local", run: () => "READY" };
  const verify = (nodes, digest = hash("demo")) =>
    resolve({ name: "demo", nodes }, "demo", settings, [], digest);
  for (const [n, error] of [
    [{ id: "local" }, /exactly one/],
    [{ ...callback, instruction: { prompt: "go" } }, /exactly one/],
    [{ ...callback, run: "go" }, /run must be a function/],
    [{ ...callback, run: null }, /run must be a function/],
    [{ ...callback, model: "p/m" }, /agent-only/],
    [{ ...callback, thinking: "off" }, /agent-only/],
    [{ ...callback, tools: [] }, /agent-only/],
    [{ ...callback, approval: "yes" }, /invalid approval/],
    [{ ...callback, requiredFirstLine: "A\nB" }, /single-line/],
    [{ ...callback, requiredFirstLine: "A", verdicts: { A: "ok" } }, /invalid verdicts/],
    [{ ...callback, when: { source: "other", verdict: "READY" } }, /direct dependency/],
  ]) assert.throws(() => verify([n]), error);
  assert.throws(() => verify([callback], "invalid"), /definition hash/);
  assert.throws(() => verify([
    { ...callback, dependsOn: ["a"], when: { source: "a", verdict: "READY" } }, node,
  ]), /undeclared verdict/);
});

test("cwdFrom round-trips and must name a direct callback dependency", () => {
  const producer = { id: "producer", run() { throw Error("not during resolution"); } };
  const agent = { ...node, dependsOn: ["producer"], cwdFrom: "producer" };
  const callback = { ...producer, id: "consumer", dependsOn: ["producer"], cwdFrom: "producer" };
  const verify = (nodes) => resolve({ name: "demo", nodes }, "demo", settings, [], hash("demo"));
  const saved = JSON.parse(JSON.stringify(verify([agent, callback, producer])));
  assert.deepEqual(saved.nodes.map((n) => n.cwdFrom), ["producer", "producer", undefined]);

  for (const [consumer, error] of [
    [{ ...callback, cwdFrom: "missing" }, /cwdFrom must name a direct dependency/],
    [{ ...callback, dependsOn: ["a"] }, /cwdFrom must name a direct dependency/],
    [{ ...callback, dependsOn: ["a"], cwdFrom: "a" }, /cwdFrom dependency a must be a callback/],
    [{ ...callback, cwdFrom: 1 }, /cwdFrom must name a direct dependency/],
    [{ ...callback, cwdFrom: null }, /cwdFrom must name a direct dependency/],
  ]) assert.throws(() => verify([agent, consumer, producer]), error);
});

function assertHardcoreReview(d) {
  const names = [...new Set(d.nodes.flatMap((n) =>
    "skill" in n.instruction ? [n.instruction.skill] : []))];
  const skills = names.map((name) => ({
    name,
    filePath: fileURLToPath(new URL(`../../agents/skills/${name}/SKILL.md`, import.meta.url)),
  }));
  const { nodes, maxConcurrency } = resolve(d, d.name, settings, skills);
  assert.ok(nodes.find((n) => n.id === "contextualize").instruction.prompt.trim());
  const precursor = nodes.find((n) => n.id === "precursor-review");
  assert.deepEqual(precursor.dependsOn, ["contextualize"]);
  assert.equal(precursor.requiredFirstLine, "PASS");
  const reviewers = nodes.filter((n) => "skill" in n.instruction);
  assert.ok(reviewers.length > 1, "Expected multiple skill reviewers");
  assert.ok(maxConcurrency > 1, "Reviewers must be able to run in parallel");
  for (const reviewer of reviewers) {
    assert.deepEqual(reviewer.dependsOn, [precursor.id]);
    assert.equal(reviewer.approval, "auto");
  }
  assert.deepEqual(
    new Set(nodes.find((n) => n.id === "vet").dependsOn),
    new Set(reviewers.map((n) => n.id)),
    "Vet must depend on every reviewer",
  );
  const report = nodes.find((n) => n.id === "report-compilation");
  assert.deepEqual(report.dependsOn, ["vet"]);
  assert.equal(report.approval, "auto");
  assert.ok(report.instruction.prompt.trim());
}
const workflowDir = fileURLToPath(new URL("../workflows/", import.meta.url));
test("hardcore-review gates parallel shipped skill reviewers before vet", async () => {
  assertHardcoreReview((await load(workflowDir, "hardcore-review")).definition);
});
test("hardcore-review contract accepts added reviewers but rejects missing skills or wiring", async () => {
  const d = structuredClone((await load(workflowDir, "hardcore-review")).definition);
  d.maxConcurrency = 2;
  const extra = { id: "additional-review", dependsOn: ["precursor-review"], instruction: { skill: "test-review" } };
  d.nodes.push(extra);
  const vet = d.nodes.find((n) => n.id === "vet");
  vet.dependsOn.unshift(extra.id);
  assertHardcoreReview(d);

  vet.dependsOn.shift();
  assert.throws(() => assertHardcoreReview(d), /Vet must depend on every reviewer/);
  vet.dependsOn.push(extra.id);
  extra.dependsOn = ["contextualize"];
  assert.throws(() => assertHardcoreReview(d), assert.AssertionError);
  extra.dependsOn = ["precursor-review"];
  extra.instruction.skill = "missing-review-fixture";
  assert.throws(() => assertHardcoreReview(d), /ENOENT/);
});
test("trusted TS reload by content, not filename", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "workflow-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const v of ["first", "other"]) {
    writeFileSync(
      join(dir, "demo.ts"),
      `const value: string = '${v}'; export default value;`,
    );
    assert.equal((await load(dir, "demo")).definition, v);
  }
  assert.deepEqual(discover(dir), ["demo"]);
  await assert.rejects(load(dir, "../demo"));
});
