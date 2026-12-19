// Exercise the actual workflow generator offline. Named steps are journal boundaries.
// Run the full verification step against a fake Refinery. No network, agents, VMs or publication.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kit-completion-"));
process.env.HOME = dir; // Keep local Mission enrollment out of offline workflow registration.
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
  browserQaRan: true, blockers: [], majors: [], followUps: [], summary: "Changed: fixture\nWorked: fast\nFriction: none\nNext: polish" };

function* value(x) { return x; }
const empty = () => {};
const model = { model: "offline" };
const info = { trunk: "main", startSha: sha(0), maxWorkers: 2, verifyLocation: "local", verify: "npm test", topology: "greenfield",
  labDirs: [], models: { planner: model, worker: model, workerEscalation: model, qaSystems: model, qaUi: model } };
let calls, current, scenario;
function record(name) {
  assert(!calls.includes(name), "duplicate journal key " + name);
  calls.push(name);
}
function* step(name, _opts, task) {
  record(name);
  if (name === "preflight") {
    const boat = { ...info, verifyLocation: "boat", nodeBin: "node", maxVmCreates: 3 };
    return { blocked: null, info: scenario === "batch-red" ? boat : info };
  }
  if (name.startsWith("vm-plan/")) return yield* task;
  if (name.startsWith("vm-ensure/verifier/")) return { ok: true, budgetMinutes: 20 };
  if (name === "pin-start") return { startSha: sha(0), blocked: null };
  if (name === "baseline-cache") return true;
  if (name.startsWith("plan-validate")) return []; // Real validator covered separately below.
  if (name.startsWith("snapshot/") || name.startsWith("vm-park/")) return;
  if (name.startsWith("vm-create/")) {
    if (scenario.startsWith("batch-") && name === "vm-create/cli") {
      yield "slow-create";
      record("cli-ready");
      if (scenario.startsWith("batch-retry")) return { ok: false, kind: "transient-setup", message: "fixture" };
      if (scenario === "batch-ambiguous" || scenario === "batch-setup") {
        return { ok: false, kind: scenario === "batch-setup" ? "setup" : "vm-recovery-ambiguous", message: "fixture" };
      }
    }
    return { ok: true, lease: {}, budgetMinutes: 20 };
  }
  if (name === "vm-retry/cli") return scenario === "batch-retry-pass" ? { ok: true, lease: {} } : { ok: false, kind: "transient-setup", message: "failed again" };
  if (name.startsWith("vm-gate/")) return scenario === "batch-expired" ? [20, 4] : [20, 12];
  if (name.startsWith("land/")) {
    const candidateSha = sha(++current);
    return { candidateSha, ok: true, commitSha: candidateSha };
  }
  if (name.startsWith("wave-full-verify")) return yield* task;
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
    if ((scenario === "bounce" && current === 1) || (scenario === "batch-bounce" && name === "work/web/a1")) return { outcome: "failed", reason: "blocked" };
    return { outcome: "done", value: { status: "pushed", headSha: sha(9), summary: "fixture" } };
  }
  assert(name.startsWith("wave-qa"));
  assert(options.brief.includes(criteria[0].text));
  assert(options.brief.includes("User / Player Critique"));
  assert(options.brief.includes("unscripted first-impression pass"));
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
globalThis.Effect = { gen: (fn) => fn(), fn: (fn) => fn, suspend: empty, *map(task, fn) { return fn(yield* task); },
  *tryPromise(opts) { return yield opts.try(); },
  *all(tasks) {
    // Start all siblings before completing a suspended create.
    const first = tasks.map((task) => task.next());
    const rows = [];
    for (const [i, result] of first.entries()) {
      if (!result.done) assert.equal(result.value, "slow-create");
      rows.push(result.done ? result.value : yield* tasks[i]);
    }
    return rows;
  } };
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
  for (const bad of [{ status: "merged" }, { qaSha: sha(1) }, { qaSha: "abc", publishedSha: "abc" },
    { acceptanceCriteria: [] }, { acceptanceCriteria: [criteria[0], criteria[0]] },
    { verifiedCriteria: [] }, { verifiedCriteria: [criteria[0], criteria[0]] },
    { verifiedCriteria: [criteria[0], { ...criteria[1], proof: "check" }] }]) {
    assert(waveQueueProblem([{ ...receipt, ...bad }]));
  }
  const file = path.join(dir, "runtime.mts");
  fs.writeFileSync(file, source + "\nexport { executeWave, validatePlan, goalProblems, qaProblems, admitVm, resolveModels, persistentLaunchProblem }; export function mockRefinery(fn) { refinery = fn; }\n");
  const { default: run, executeWave, validatePlan, goalProblems, qaProblems, admitVm, resolveModels, persistentLaunchProblem, mockRefinery } = await import(pathToFileURL(file).href);
  const persistentModels = await resolveModels("gemini-4-neon", "persistent");
  assert.deepEqual(persistentModels.worker, {
    instanceId: "codex",
    model: "gpt-6.3-astra",
    options: [{ id: "reasoningEffort", value: "persistent" }],
  });
  assert.equal(persistentModels.qaUi.model, "gemini-4-neon");
  assert.equal(persistentLaunchProblem({ workerPreset: "persistent", maxWorkers: 1, qaModel: "gemini-4-neon" }, persistentModels), null);
  assert.equal(persistentLaunchProblem({ workerPreset: "default", maxWorkers: 3 }, persistentModels), null);
  assert.match(persistentLaunchProblem({ workerPreset: "persistent", qaModel: "gemini-4-neon" }, persistentModels) ?? "", /maxWorkers: 1/);
  assert.match(persistentLaunchProblem({ workerPreset: "persistent", maxWorkers: 2, qaModel: "gemini-4-neon" }, persistentModels) ?? "", /maxWorkers: 1/);
  assert.match(persistentLaunchProblem({ workerPreset: "persistent", maxWorkers: 1 }, persistentModels) ?? "", /non-Codex qaModel/);
  const codexQaModels = await resolveModels("gpt-6.3-astra", "persistent");
  assert.match(persistentLaunchProblem({ workerPreset: "persistent", maxWorkers: 1, qaModel: "gpt-6.3-astra" }, codexQaModels) ?? "", /non-Codex QA reviewer/);
  const defaultModels = await resolveModels(undefined, "default");
  assert.notEqual(defaultModels.worker.options[0]?.value, "persistent");
  async function execute(waveSlug) {
    const executeRun = scenario === "mission-split" ? executeWave : run;
    const task = executeRun({ repo: "example/test", goal: "Export and read", maxStages: scenario === "cap" ? 2 : 4,
      acceptanceCriteria: criteria, waveSlug }, { id: "fixture" }, { trunk: "main", tip: sha(0), deadline: Date.now() + 7200000 });
    let next = task.next();
    while (!next.done) next = task.next(await next.value);
    return next.value;
  }
  mockRefinery(async (_paths, _pin, command, input) => {
    assert.equal(command, "verify-baseline");
    assert.equal(input.sha, sha(current));
    record("verified/" + current);
    if (scenario === "batch-red") {
      assert.match(input.verifyCmd, /boat-verify\.cjs' full$/);
      assert.equal(input.verifyTimeoutMs, 18 * 60_000);
      return { verdict: "baseline-red", stderrTail: "test failed" };
    }
    assert.equal(input.verifyCmd, "export TURBO_FORCE=1 TURBO_CACHE=remote:r,local:r; npm test");
    return { verdict: "baseline-ok" };
  });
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
  ledger = undefined;
  ctx.limits = { maxVmCreates: 2, maxVmMinutes: 200 };
  assert(reserve("worker-0").ok);
  assert.equal(reserve("worker-1").ok, false);
  assert(reserve("verifier").ok);
  delete ctx.reserveVerifier;
  assert.equal(reserve("worker-2").ok, false);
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
    if (scenario === "pass" || scenario === "repair") {
      const result = await execute("sample");
      assert.equal(result.stagesCompleted, scenario === "repair" ? 3 : 2);
      assert.equal(result.outcome, "landed");
      assert.equal(result.qaSha, result.candidateSha);
      assert.equal(result.qaSha, result.publishedSha);
      assert.equal(result.publishedSha, sha(result.stagesCompleted));
      assert.equal(result.playtest, verdict.summary);
      assert.equal(calls.filter((key) => key.startsWith("verified/")).length, result.stagesCompleted);
      for (const key of ["bouncedSlices", "uncoveredCriteria", "deferredWork"]) assert(!(key in result));
      assert.equal(waveQueueProblem([{ type: "wave", status: result.outcome, runId: result.runId,
        acceptanceCriteria: criteria, qaSha: result.qaSha, publishedSha: result.publishedSha,
        verifiedCriteria: result.criteriaResults.map(({ id, proof }) => ({ id, proof })) }]), null);
      assert(calls.includes("publish"));
    } else {
      await assert.rejects(execute("sample"), /qa-failed|bounced|incomplete-goal/);
      assert(!calls.includes("publish"));
      assert(!calls.some((key) => key.startsWith("plan-repair")));
    }
  }
  plan.slices[1].stage = 1;
  plan.slices[1].allowlist = ["web/"];
  assert.deepEqual(validatePlan(plan, opts), []);
  // Replay the two parked Game Lab slots through actual stage scheduling.
  scenario = "mission-split";
  current = 0;
  calls = [];
  info.maxVmMinutes = 90;
  info.maxVmCreates = 3;
  const parked = { creates: 2, leases: [16.20, 4.58].map((activeMinutes, i) => ({
    slotId: "worker-" + i, activeMinutes, activeSince: null, state: "parked",
  })) };
  globalThis.T3.store.entry = key => ({
    get: value({ value: key.startsWith("mission-ttl/") ? (key.endsWith("worker-0") ? 50 : 40) : parked }),
    update: empty,
  });
  await execute("split");
  assert.deepEqual(calls.filter(k => /^(vm-plan|vm-create|vm-gate|work|vm-park)\//.test(k)), [
    "vm-plan/stage-1/from-0", "vm-create/cli", "vm-gate/stage-1/from-0", "work/cli/a1", "vm-park/cli/a1",
    "vm-plan/stage-1/from-1", "vm-create/web", "vm-gate/stage-1/from-1", "work/web/a1", "vm-park/web/a1",
  ]);
  assert(calls.includes("publish"));
  globalThis.T3.store.entry = () => ({ update: empty });
  delete info.maxVmMinutes;
  delete info.maxVmCreates;
  for (scenario of ["batch-pass", "batch-red", "batch-bounce", "batch-setup", "batch-ambiguous", "batch-expired", "batch-retry-pass", "batch-retry-fail"]) {
    current = 0;
    calls = [];
    if (scenario === "batch-retry-pass") {
      await execute("batch");
      assert.deepEqual(calls.filter((k) => k.startsWith("vm-retry/")), ["vm-retry/cli"]);
      assert(calls.indexOf("vm-retry/cli") < calls.indexOf("work/web/a1"));
      assert(calls.includes("publish"));
    } else if (scenario === "batch-pass") {
      await execute("batch");
      assert.deepEqual(calls.filter((key) => key.startsWith("verified/")), ["verified/2"]);
      assert.deepEqual(calls.filter((k) => /^(vm-create|cli-ready|vm-gate|work\/)/.test(k)),
        ["vm-create/cli", "vm-create/web", "cli-ready", "vm-gate/stage-1", "work/cli/a1", "work/web/a1"]);
      assert(calls.includes("publish"));
    } else if (scenario === "batch-red") {
      await assert.rejects(execute("batch"), {
        message: `incomplete-goal: stage-1 full verification failed on ${sha(2)} (candidate kept on t3-swarm/batch/fixture/candidate): stderr: test failed`,
      });
      assert.deepEqual(calls.filter((key) => key.startsWith("verified/")), ["verified/2"]);
      assert(calls.includes("vm-ensure/verifier/wave-full-verify/stage-1"));
      assert(calls.includes("vm-park/verifier/stage-1"));
      assert(!calls.some((key) => key.startsWith("wave-qa") || key === "publish"));
    } else if (scenario === "batch-bounce") {
      await assert.rejects(execute("batch"), /incomplete-goal: stage-1 blocked, candidate .*: web /);
      assert(calls.includes("land/cli/a1"));
      assert(!calls.some((key) => key.startsWith("wave-full-verify") || key.startsWith("wave-qa") || key === "publish"));
    } else {
      await assert.rejects(execute("batch"), /blocked: (setup|transient-setup|vm-budget)|vm-recovery-ambiguous:/);
      assert(calls.includes("cli-ready"));
      assert(!calls.some((k) => k.startsWith("work/") || k.startsWith("land/") || k === "publish"));
    }
  }
  console.log("SWARM completion fixtures passed");
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
