// Exercise the actual workflow generator offline. Named steps are journal boundaries.
// No step body, network operation, agent, VM, or publication is executed.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kit-completion-"));
const source = fs.readFileSync(new URL("../../../workflows/run-swarm.ts", import.meta.url), "utf8");
const sha = (n) => String(n).padStart(40, "0");
const criteria = [
  { id: "export", text: "CLI exports a file", proof: "runtime" },
  { id: "read", text: "Read the export in the web app", proof: "browser" },
];
const slice = (stage, slug, id) => ({
  stage, slug, title: slug, goal: slug, isDeps: false, isMigration: false,
  allowlist: ["src/"], criterionIds: [id], acceptanceCriteria: [id],
});
const plan = {
  slices: [slice(1, "cli", "export"), slice(2, "web", "read")],
  touchesUi: false, needsBrowser: false, testContractChanges: [], deferredWork: [],
};
const opts = { criteria, maxStages: 4, maxWorkers: 2, topology: "greenfield", labDirs: [], startFiles: [] };
const proof = (c) => ({ id: c.id, proof: c.proof, status: "pass", action: c.text, observed: "record visible", evidence: "fixture output" });
const verdict = { verdict: "pass", headSha: sha(2), criteriaResults: criteria.map(proof), missingRequirements: [],
  browserQaRan: true, blockers: [], majors: [], followUps: [] };

function* value(x) { return x; }
const empty = () => {};
const model = { model: "offline" };
const info = { trunk: "main", startSha: sha(0), maxWorkers: 2, verifyLocation: "local", topology: "greenfield",
  labDirs: [], models: { planner: model, worker: model, workerEscalation: model, qaSystems: model, qaUi: model } };
let calls, current, scenario;
function record(name) {
  assert(!calls.includes(name), "duplicate journal key " + name);
  calls.push(name);
}
function* step(name) {
  record(name);
  if (name === "preflight") return { blocked: null, info };
  if (name === "pin-start") return { startSha: sha(0), blocked: null };
  if (name === "baseline-cache") return true;
  if (name.startsWith("plan-validate")) return []; // Real validator covered separately below.
  if (name.startsWith("snapshot/") || name.startsWith("vm-park/")) return;
  if (name.startsWith("vm-create/")) return { ok: true, lease: {}, budgetMinutes: 20 };
  if (name.startsWith("vm-gate/")) return { blocked: null };
  if (name.startsWith("land/")) {
    const candidateSha = sha(++current);
    return { candidateSha, ok: true, commitSha: candidateSha };
  }
  if (name.startsWith("wave-full-verify")) return { verdict: "candidate-green" };
  if (name === "publish") return { verdict: "published", publishedSha: sha(current) };
  if (name === "cleanup") return { ok: true };
  assert.fail("unexpected step " + name);
}
function* agent(name, options) {
  record(name);
  if (name === "plan-wave") return { value: plan };
  if (name.startsWith("plan-repair")) return { value: slice(3, "repair", "read") };
  if (name.startsWith("work/")) {
    assert(options.brief.includes(sha(current)), "worker receives verified base");
    if (scenario === "bounce" && current === 1) return { outcome: "failed", reason: "blocked" };
    return { outcome: "done", value: { status: "pushed", headSha: sha(9), summary: "fixture" } };
  }
  assert(name.startsWith("wave-qa"));
  assert(options.brief.includes(criteria[0].text));
  const qa = structuredClone(verdict);
  qa.headSha = sha(current);
  if (scenario === "missing") qa.criteriaResults.pop();
  if (scenario === "wrong-proof") qa.criteriaResults[1].proof = "check";
  if (scenario === "no-browser") qa.browserQaRan = false;
  if (["repair", "cap"].includes(scenario) && current === 2) qa.criteriaResults[1].status = "fail";
  return { value: qa };
}
agent.try = agent;
globalThis.Schema = new Proxy({}, { get: () => empty });
globalThis.Schedule = { exponential: empty };
globalThis.Effect = { gen: (fn) => fn(), fn: (fn) => fn, tryPromise: empty, suspend: empty, map: empty,
  *all(tasks) { const rows = []; for (const task of tasks) rows.push(yield* task); return rows; } };
globalThis.T3 = {
  workflow: (_name, _spec, body) => body, step, agent, within: (_key, _opts, body) => body,
  title: value, tags: value, subject: value, stop: (reason) => { throw new Error(reason); },
  store: { entry: () => ({ update: empty }) },
};

try {
  const queueFile = path.join(dir, "queue.mts");
  const queue = fs.readFileSync(new URL("../../../workflows/save-queue.ts", import.meta.url), "utf8");
  fs.writeFileSync(queueFile, queue + "\nexport { waveQueueProblem };\n");
  const { waveQueueProblem } = await import(pathToFileURL(queueFile).href);
  const receipt = { type: "wave", status: "landed", runId: "fixture", acceptanceCriteria: criteria,
    verifiedCriteria: criteria.map(({ id, proof }) => ({ id, proof })), qaSha: sha(2), publishedSha: sha(2) };
  assert.equal(waveQueueProblem([receipt, { type: "wave", status: "merged" }, { type: "epic", status: "merged" }]), null);
  for (const bad of [{ status: "merged" }, { qaSha: sha(1) }, { verifiedCriteria: [] }, { verifiedCriteria: [criteria[0], criteria[0]] }]) {
    assert(waveQueueProblem([{ ...receipt, ...bad }]));
  }
  const file = path.join(dir, "runtime.mts");
  fs.writeFileSync(file, source + "\nexport { validatePlan, goalProblems, qaProblems, admitVm };\n");
  const { default: run, validatePlan, goalProblems, qaProblems, admitVm } = await import(pathToFileURL(file).href);
  // Exercise the real atomic admission callback against a synchronous in-memory ledger.
  let ledger;
  globalThis.Option = { isSome: (entry) => entry?.value !== undefined };
  globalThis.T3.store.entry = () => ({ update: function* (fn) {
    ledger = fn({ value: ledger });
    return { value: ledger };
  } });
  const ctx = { limits: { maxVmMinutes: 30, maxVmCreates: 2 }, spec: {}, reserveVerifier: true, onChange: value };
  const reserve = (slot) => admitVm(ctx, slot, 50, true).next().value;
  assert.equal(reserve("worker-0").grant, 20);
  assert.equal(reserve("worker-1").ok, false);
  assert.equal(reserve("verifier").grant, 10);
  assert.equal(ledger.creates, 2);
  globalThis.T3.store.entry = () => ({ update: empty });
  assert.deepEqual(validatePlan(plan, opts), []);
  assert(goalProblems([], 4).length);
  assert(goalProblems([criteria[0], criteria[0]], 4).length);
  assert(goalProblems(criteria, 1.5).length);
  for (const bad of [
    { deferredWork: ["later"] }, { slices: plan.slices.slice(0, 1) },
    { slices: [plan.slices[0], slice(1, "web", "read")] },
    { slices: [plan.slices[0], slice(2, "cli", "read")] },
    { slices: [plan.slices[0], slice(3, "web", "read")] },
    { slices: [...plan.slices, slice(3, "extra", "unknown")] },
  ]) assert(validatePlan({ ...plan, ...bad }, opts).length, JSON.stringify(bad));
  for (const kind of ["inspection", "runtime", "check"]) {
    const c = { ...criteria[0], proof: kind };
    const q = { ...verdict, browserQaRan: false, criteriaResults: [proof(c)] };
    assert.deepEqual(qaProblems(q, { criteria: [c], headSha: sha(2), browserRequired: false }), []);
  }
  for (const bad of [{ headSha: sha(1) }, { missingRequirements: ["omitted"] },
    { criteriaResults: [proof(criteria[0]), proof(criteria[0])] },
    { criteriaResults: [proof(criteria[0]), { ...proof(criteria[1]), evidence: " " }] }]) {
    assert(qaProblems({ ...verdict, ...bad }, { criteria, headSha: sha(2), browserRequired: true }).length);
  }
  for (scenario of ["pass", "repair", "cap", "bounce", "missing", "wrong-proof", "no-browser"]) {
    current = 0;
    calls = [];
    const execute = () => run({ repo: "example/test", goal: "Export and read", maxStages: scenario === "cap" ? 2 : 4, acceptanceCriteria: criteria, waveSlug: "sample" }, { id: "fixture" }).next().value;
    if (scenario === "pass" || scenario === "repair") {
      const result = execute();
      assert.equal(result.stagesCompleted, scenario === "repair" ? 3 : 2);
      assert.equal(result.qaSha, result.publishedSha);
      assert.equal(result.publishedSha, sha(result.stagesCompleted));
      assert(calls.includes("publish"));
    } else {
      assert.throws(execute, /qa-failed|bounced|incomplete-goal/);
      assert(!calls.includes("publish"));
      assert(!calls.some((key) => key.startsWith("plan-repair")));
    }
  }
  console.log("SWARM completion fixtures passed");
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
