// Offline Pilot SWARM tests: the real CLI, Refinery and board CLI, a local bare origin, and fake t3
// and Boat commands. Every fake sandbox has its own filesystem, clone and T3 environment link.
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { createHash, createHmac } from "node:crypto";
import { createServer } from "node:http";
import {
  appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync,
  symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, test } from "node:test";
import { Board, drainVm, limits, redact, redactDeep, syncPass, validateMessage } from "../../lib/swarm-board.mjs";
import {
  Store, budget, claim, defaultSwarmModels, gateOpen, improves, swarmModels, transition, validate,
} from "../../lib/swarm-pilot.mjs";

const hex = (c) => c.repeat(40);
const start = hex("a");
const minute = 60000;
const card = {
  id: "pilot", projectId: "game", repo: "example/game-lab", branch: "main", start, topology: "partitioned",
  goal: "goal", criteria: ["works"], exclusions: "none", scope: ["src"], deadline: "2030-01-01T00:00:00.000Z",
  parallel: 2, minutes: 300, creates: 8, attempts: 20,
};
const objective = {
  slug: "frame-ms", baseline: 20, direction: "lower", unit: "ms", command: "bench", samples: 3, aggregation: "median", tolerance: 0.5,
};
const finding = (severity) => ({
  severity, title: severity + " problem", repro: "open it", actual: "wrong", expected: "right", files: ["src/a/v"],
});

// ---------- pure state machine ----------

function machine(extra = {}) {
  const s = claim({ ...card, ...extra }, "parent", 0);
  let n = 0;
  const act = (op, data = {}, now = 0) => {
    const next = structuredClone(s);
    transition(next, op, data, now);
    for (const key of Object.keys(s)) if (!(key in next)) delete s[key];
    Object.assign(s, next);
    return s.attempts.find((a) => a.id === data.id) ?? s.attempts.at(-1);
  };
  act("baseline", { result: "deferred" });
  if (s.card.verifyBaselineOnBoat) act("baseline", { result: "verified" });
  function work(role, opts = {}) {
    const boat = !["review", "browser-qa"].includes(role);
    const paths = boat && role !== "synthesis" && s.card.topology === "partitioned" ? ["src/a"] : undefined;
    const { id } = act("reserve", { role, goal: "goal", paths, ttl: boat ? 10 : undefined, ...opts });
    if (boat) {
      act("identify", { id, sandbox: "vm-" + id, environment: "env-" + id });
      act("linked", { id, sandbox: "vm-" + id, environment: "env-" + id, project: "p" });
    }
    act("dispatch", { id });
    const a = act("bind", { id, request: "swarm-pilot-" + id, task: "task-" + id, child: "child-" + id });
    return { id, task: a.task, base: a.base, model: a.model, effort: a.effort, proof: "proof" };
  }
  const gone = (id) => {
    act("destroy", { id });
    act("settle", { id });
  };
  // A finished worker with a pushed commit and, for an objective, a scored receipt.
  function finish(x, worker, score) {
    const receipt = `kept/receipt-${x.id}-${worker[0]}.json`;
    if (score !== undefined) act("collected", { id: x.id, receipt });
    act("return", { ...x, worker, ...(score === undefined ? {} : { score, protectedPass: true, proof: "see " + receipt }) });
  }
  const land = (id, sha) => {
    act("integrate", { id });
    act("landed", { id, sha });
  };
  const judge = (role, verdict = "pass", findings = []) => act("return", { ...work(role), verdict, checks: ["seen"], findings });
  return { s, act, work, gone, finish, land, judge };
}

test("the card and roster are validated strictly and frozen", () => {
  validate({ ...card, topology: "competitive", objective, vmSize: "medium", verifyLocation: "local", verifyBaselineOnBoat: false });
  for (const bad of [
    { id: "Bad" }, { id: "memory" }, { repo: "example/.." }, { repo: "example/x;rm" }, { branch: "a..b" }, { branch: "x.lock" },
    { start: "abc" }, { projectId: "a b" }, { topology: "mesh" }, { touchesUi: "yes" }, { verifyLocation: "vm" },
    { scope: [] }, { scope: ["src/*"] }, { scope: ["../x"] }, { goal: " " }, { criteria: [] }, { criteria: ["ok", ""] },
    { goal: "x".repeat(4001) }, { parallel: 5 }, { minutes: 9 }, { minutes: 721 }, { creates: 13 }, { attempts: 31 },
    { vmSize: "large" }, { maxPostsPerWorker: 4 }, { relayIntervalSec: 61 }, { deadline: "tomorrow" },
    { objective: { ...objective, direction: "down" } }, { objective: { ...objective, tolerance: -1 } },
  ])
    assert.throws(() => validate({ ...card, ...bad }), /invalid Pilot card/, JSON.stringify(bad));
  assert.throws(() => claim(card, "p", Date.parse(card.deadline)), /deadline has passed/);
  const s = claim({ ...card, topology: "competitive" }, "p", 0);
  assert.deepEqual(
    [s.generation, s.revision, s.card.verifyBaselineOnBoat, s.card.verifyLocation, s.card.maxPostsPerWorker],
    [1, 0, true, "boat", 25],
  );
  assert.deepEqual([claim(card, "p", 0).card.verifyBaselineOnBoat, claim(card, "p", 0).card.maxPostsPerWorker], [false, 15]);
  validate({ ...card, maxPostsPerWorker: 50 });
  assert.throws(() => validate({ ...card, maxPostsPerWorker: 51 }), /invalid Pilot card/);
  assert.equal(limits.messages, 200);

  assert.deepEqual(swarmModels(), defaultSwarmModels);
  const astra = ["codex", "gpt-6.3-astra", "reasoningEffort", "high"];
  assert.deepEqual(swarmModels({ synthesis: astra }).synthesis, astra);
  assert.equal(swarmModels({ review: ["antigravity", "m", "k", "v"] }).review[0], "antigravity");
  for (const role of ["worker-opus", "worker-astra", "synthesis"])
    assert.throws(() => swarmModels({ [role]: ["antigravity", "gemini-4-neon", "thought_level", "high"] }), /runs on Boat/);
  for (const bad of [[], "x", { nope: astra }, { review: ["codex"] }]) assert.throws(() => swarmModels(bad));
});

test("partitioned rejects overlap, competitive allows it, and an unresolved effect blocks new work", () => {
  const p = machine();
  p.work("worker-opus");
  for (const paths of [["src/a"], ["src/A/deep"], ["src"]])
    assert.throws(() => p.act("reserve", { role: "worker-astra", goal: "g", paths, ttl: 10 }), /disjoint/);
  assert.throws(() => p.act("reserve", { role: "worker-astra", goal: "g", paths: ["docs"], ttl: 10 }), /inside the card scope/);
  assert.throws(() => p.act("reserve", { role: "worker-astra", goal: "g", ttl: 10 }), /paths must be literal/);
  p.act("reserve", { role: "worker-astra", goal: "g", paths: ["src/b"], ttl: 10 });
  assert.throws(() => p.act("reserve", { role: "worker-opus", goal: "g", paths: ["src/c"], ttl: 10 }), /unfinished create/);
  assert.equal(budget(p.s).reserved, 20);

  const c = machine({ topology: "competitive" });
  assert.deepEqual([c.work("worker-opus").id, c.work("worker-astra").id], ["w1", "w2"]);
  assert.deepEqual(c.s.attempts[1].paths, ["src"]);
  assert.throws(() => c.act("reserve", { role: "worker-opus", goal: "g", ttl: 10 }), /parallel slot/);
  assert.throws(() => c.act("destroy", { id: "w1" }), /return or fail/);
});

test("a Boat baseline must pass before a competitor is dispatched", () => {
  const s = claim({ ...card, topology: "competitive" }, "p", 0);
  const act = (op, x = {}) => transition(s, op, x, 0);
  assert.throws(() => act("reserve", { role: "worker-opus", goal: "g", ttl: 10 }), /baseline first/);
  act("baseline", { result: "deferred" });
  act("reserve", { role: "worker-opus", goal: "g", ttl: 10 });
  act("identify", { id: "w1", sandbox: "x", environment: "e" });
  act("linked", { id: "w1", sandbox: "x", environment: "e", project: "p" });
  assert.throws(() => act("dispatch", { id: "w1" }), /run baseline again/);
  act("baseline", { result: "verified" });
  act("dispatch", { id: "w1" });
});

test("scores are strict in both directions, bound to a pushed SHA and a receipt", () => {
  assert.ok(improves(objective, 19.4, 20) && !improves(objective, 19.5, 20) && !improves(objective, 21, 20));
  const up = { ...objective, direction: "higher" };
  assert.ok(improves(up, 20.6, 20) && !improves(up, 20.5, 20) && !improves(up, 19, 20));

  for (const [direction, good, bad] of [["lower", 15, 19.8], ["higher", 25, 20.2]]) {
    const m = machine({ topology: "competitive", objective: { ...objective, direction } });
    const x = m.work("worker-opus");
    const worker = hex("b");
    assert.throws(() => m.act("return", { ...x, worker }), /needs a score/);
    assert.throws(() => m.act("return", { ...x, worker, score: good, protectedPass: true }), /collected receipt/);
    m.act("collected", { id: x.id, receipt: "kept/r.json" });
    const scored = { ...x, worker, score: good, protectedPass: true, proof: "kept/r.json" };
    assert.throws(() => m.act("return", { ...scored, protectedPass: false }), /protectedPass true/);
    assert.throws(() => m.act("return", { ...scored, score: { score: good, protectedPass: true, sha: hex("c"), proof: "kept/r.json" } }), /pushed worker sha/);
    m.act("return", { ...scored, score: bad });
    assert.equal(m.s.attempts[0].score.improved, false);
    assert.throws(() => m.act("select", { winners: ["w1"], mode: "integrate", reason: "r" }), /no strict improvement/);
    // A better commit needs fresh evidence.
    assert.throws(() => m.act("return", { ...scored, worker: hex("c") }), /fresh evidence/);
    m.act("collected", { id: x.id, receipt: "kept/r2.json" });
    m.act("return", { ...scored, worker: hex("c"), proof: "kept/r2.json" });
    assert.throws(() => m.act("integrate", { id: "w1" }), /select this attempt/);
    m.act("select", { winners: ["w1"], mode: "integrate", reason: "fastest" });
    assert.throws(() => m.act("return", { ...scored, worker: hex("d"), proof: "kept/r2.json" }), /froze this commit|fresh evidence/);
    m.land("w1", hex("e"));
    assert.equal(m.s.best.score, good);
    assert.throws(() => m.act("stop", { outcome: "no-improvement" }), /nothing integrated/);
  }
  const none = machine({ topology: "competitive", objective });
  none.act("return", { ...none.work("worker-astra") });
  assert.equal(none.s.attempts[0].state, "closed");
  none.gone("w1");
  none.act("stop", { outcome: "no-improvement" });
  assert.deepEqual([none.s.phase, none.s.terminal], ["no-improvement", true]);
});

test("select frees slots at full capacity and synthesis lands over the frozen inputs", () => {
  const m = machine({ topology: "competitive", objective, parallel: 2 });
  m.finish(m.work("worker-opus"), hex("b"), 17);
  m.finish(m.work("worker-astra"), hex("c"), 18);
  assert.throws(() => m.act("reserve", { role: "synthesis", goal: "g", ttl: 10 }), /parallel slot/);
  assert.throws(() => m.act("select", { winners: ["w1", "w2"], mode: "integrate", reason: "r" }), /one winner/);
  m.act("select", { winners: ["w1"], mode: "synthesize", reason: "combine" });
  assert.deepEqual(m.s.attempts.map((a) => a.state), ["returned", "superseded"]);
  assert.deepEqual(m.s.selection.winners[0], { id: "w1", branch: "t3-swarm-pilot/pilot/w1", sha: hex("b"), score: 17, proof: "see kept/receipt-w1-b.json" });
  assert.throws(() => m.act("reserve", { role: "synthesis", goal: "g", ttl: 10 }), /parallel slot/);
  assert.throws(() => m.act("integrate", { id: "w1" }), /mode integrate first/);
  m.gone("w2");
  const input = (id, sha) => ({ id, branch: "t3-swarm-pilot/pilot/" + id, sha });
  assert.throws(() => m.act("reserve", { role: "synthesis", goal: "g", ttl: 10, inputs: [input("w1", hex("f"))] }), /exact frozen/);
  const x = m.work("synthesis", { inputs: [input("w1", hex("b")), input("w2", hex("c"))] });
  assert.equal(x.id, "s1");
  assert.throws(() => m.act("select", { winners: ["w1"], mode: "integrate", reason: "r" }), /settle the running synthesis/);
  assert.throws(() => m.act("return", { ...x, worker: hex("d") }), /needs a score/);
  m.finish(x, hex("d"), 14);
  m.land("s1", hex("e"));
  assert.deepEqual(m.s.attempts.map((a) => a.state), ["superseded", "superseded", "integrated"]);
  assert.equal(m.s.selection, undefined);
  assert.equal(m.s.selections.length, 1);

  // Dependent partitioned slices: synthesis covers the union of both, and nothing wider.
  const p = machine();
  p.finish(p.work("worker-opus"), hex("b"));
  p.finish(p.work("worker-astra", { paths: ["src/b"] }), hex("c"));
  p.act("select", { winners: ["w1", "w2"], mode: "synthesize", reason: "they only verify together" });
  p.gone("w1");
  assert.throws(() => p.act("reserve", { role: "synthesis", goal: "g", ttl: 10, paths: ["src/c"] }), /union/);
  p.work("synthesis");
  assert.deepEqual(p.s.attempts[2].paths, ["src/a", "src/b"]);
});

test("cold QA is strict, counts only settled rounds, and ends after two", () => {
  const ready = (extra) => {
    const m = machine(extra);
    assert.throws(() => m.act("reserve", { role: "review", goal: "g" }), /integrate a candidate/);
    assert.throws(() => m.act("complete"), /QA gate/);
    m.finish(m.work("worker-opus"), hex("b"));
    m.land("w1", hex("1"));
    m.gone("w1");
    return m;
  };
  const fix = (m, sha) => {
    const x = m.work("worker-opus");
    m.finish(x, hex("c"));
    m.land(x.id, sha);
    m.gone(x.id);
  };
  const m = ready();
  assert.throws(() => m.act("reserve", { role: "browser-qa", goal: "g" }), /touchesUi/);
  m.judge("review", "missing");
  assert.equal(m.s.qaRounds, 0);
  // Only minor findings, but the reviewer said fail.
  m.judge("review", "fail", [finding("minor")]);
  assert.deepEqual([m.s.qaRounds, gateOpen(m.s)], [1, false]);
  assert.throws(() => m.act("complete"), /QA gate/);
  assert.throws(() => m.act("reserve", { role: "review", goal: "g" }), /already judged/);
  fix(m, hex("2"));
  m.judge("review");
  assert.ok(gateOpen(m.s));
  assert.ok(!gateOpen({ ...m.s, attempts: [] }));
  m.act("complete");
  assert.deepEqual([m.s.phase, m.s.terminal], ["complete", true]);
  m.act("distilled", { sha256: "f".repeat(64), bytes: 1 });

  const ui = ready({ touchesUi: true });
  ui.judge("review");
  assert.ok(!gateOpen(ui.s));
  assert.throws(() => ui.act("reserve", { role: "worker-opus", goal: "g", paths: ["src/a"], ttl: 10 }), /every required review/);
  // A pass that carries a major finding is not a pass.
  ui.judge("browser-qa", "pass", [finding("major")]);
  assert.deepEqual([ui.s.qaRounds, gateOpen(ui.s)], [1, false]);
  fix(ui, hex("3"));
  ui.judge("review");
  ui.judge("browser-qa", "fail", [finding("blocker")]);
  assert.deepEqual([ui.s.phase, ui.s.terminal, ui.s.candidate], ["qa-failed", true, hex("3")]);
  for (const checks of [[], [" "], ["a", "b"]]) {
    const bad = ready();
    assert.throws(() => bad.act("return", { ...bad.work("review"), verdict: "pass", checks }), /one check per criterion/);
  }
});

test("a repair, a pause, a takeover and a stop each keep the record consistent", () => {
  const m = machine();
  const x = m.work("worker-opus");
  m.act("pause");
  m.finish(x, hex("b"));
  assert.throws(() => m.act("integrate", { id: "w1" }), /not ready/);
  m.act("resume");
  assert.throws(() => m.act("integrate", { id: "w1", testContractChanges: ["docs/x"] }), /testContractChanges/);
  m.act("integrate", { id: "w1" });
  assert.equal(m.s.attempts[0].probeRef, "t3-swarm-pilot/pilot/verify-w1");
  m.act("reject", { id: "w1", reject: { verdict: "verify-fail" } });
  m.act("collected", { id: "w1", receipt: "kept/again.json" });
  m.finish(x, hex("c"));
  assert.equal(m.s.attempts[0].lastReject, undefined);
  assert.throws(() => m.act("blocked"), /reason/);
  m.act("takeover", { parent: "next", confirmedOperator: true });
  assert.throws(() => m.act("integrate", { id: "w1" }), /not ready/);
  m.act("stop", {});
  assert.equal(m.s.phase, "cleanup-pending");
  m.act("fail", { id: "w1", reason: "stopped" });
  m.gone("w1");
  assert.deepEqual([m.s.phase, m.s.terminal], ["cancelled", true]);
  assert.throws(() => m.act("steer", { text: "x" }), /has ended/);
});

// ---------- board ----------

test("messages are bounded, redacted and never trusted for identity", () => {
  const from = { sender: "w1", recipients: ["w1", "w2"] };
  const ok = { msgId: "w1-1", kind: "finding", to: "all", body: "hi" };
  const clean = validateMessage({ ...ok, from: "parent", branch: "main", seq: 99, at: "never" }, from);
  assert.deepEqual(Object.keys(clean).sort(), ["body", "files", "kind", "msgId", "sha", "to"]);
  for (const bad of [
    { kind: "directive" }, { kind: "gossip" }, { to: "w9" }, { to: "r1" }, { body: "" }, { body: "é".repeat(401) },
    { body: "\ud800" }, { files: ["/etc/passwd"] }, { files: ["a/../b"] }, { files: ["a\nb"] }, { files: Array(11).fill("a") },
    { files: ["x".repeat(201)] }, { sha: "abc" }, { kind: "checkpoint" }, { msgId: "w2-1" }, { msgId: "w1-a b" },
    { msgId: "w1-ghp_" + "a1".repeat(15) },
  ])
    assert.throws(() => validateMessage({ ...ok, ...bad }, from), undefined, JSON.stringify(bad));
  assert.equal(validateMessage({ ...ok, body: "é".repeat(400) }, from).body.length, 400);
  assert.throws(() => validateMessage({ ...ok, msgId: "parent-1", to: "parent" }, { ...from, sender: "parent" }), /recipient/);

  // Built from pieces so that no secret-shaped text is committed.
  const long = "Ab1".repeat(12);
  for (const secret of [
    "ghp_" + long, "github_pat_" + long, "sk-ant-" + long, "sk-proj-" + long, "AIza" + long, "boat_" + long, "Bearer " + long,
    "GITHUB_TOKEN=" + long, `-----BEGIN RSA ${"PRIVATE"} KEY-----\n${long}\n-----END RSA ${"PRIVATE"} KEY-----`,
    `https://user:${long}@github.com/x`,
  ])
    assert.ok(!redact(`see ${secret} now`).includes(long), secret.slice(0, 12));
  assert.equal(redact("boat_sandbox_configure and " + hex("a")), "boat_sandbox_configure and " + hex("a"));
  const mac = ["", "Users", "someone", "x"].join("/");
  assert.equal(redact(`${mac} /home/user/repo/y /srv/me/z /srv/men`, "/srv/me"), "~/x ~/repo/y ~/z /srv/men");
  assert.deepEqual(redactDeep({ a: [mac] }), { a: ["~/x"] });
});

// A live two-worker Pilot in a real database, without the CLI.
function transport(t, extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), "swarm-board-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const file = join(dir, "swarms.db");
  const store = new Store(file);
  const board = new Board(store.db);
  const s = claim({ ...card, topology: "competitive", ...extra }, "parent", Date.now());
  store.insert(s);
  s.attempts = ["w1", "w2"].map((id) => ({
    id, role: "worker-opus", base: start, branch: "t3-swarm-pilot/pilot/" + id, generation: 1, state: "working",
    vm: { sandbox: "vm-" + id, state: "ready", started: Date.now(), ttl: 60 },
  }));
  store.update("pilot", { generation: 1, revision: 0 }, (r) => {
    r.attempts = s.attempts;
    for (const a of s.attempts) board.initCursor("pilot", a);
  });
  const outbox = { w1: Buffer.alloc(0), w2: Buffer.alloc(0) };
  const cursor = (id = "w1") => board.cursor("pilot", id, "vm-" + id);
  // What one remote pull returns.
  const pulled = (id, offset) => ({
    size: outbox[id].length,
    head: outbox[id].subarray(0, limits.prefix),
    data: outbox[id].subarray(offset, offset + limits.pull),
  });
  const ingest = (id = "w1") => {
    const from = cursor(id);
    return board.ingest("pilot", s.attempts.find((a) => a.id === id), 1, from, pulled(id, from.outbox_offset));
  };
  const write = (id, ...lines) => (outbox[id] = Buffer.concat([outbox[id], ...lines.map((l) => Buffer.from(l))]));
  const msg = (n, fields = {}) => JSON.stringify({ msgId: "w1-" + n, kind: "finding", body: "note " + n, ...fields }) + "\n";
  return { file, store, board, s, outbox, cursor, pulled, ingest, write, msg };
}

test("outbox ingestion survives partial, malformed, oversized, rewritten and conflicting lines", (t) => {
  const b = transport(t, { maxPostsPerWorker: 5 });
  const line = b.msg(1);
  b.write("w1", line.slice(0, 20));
  assert.equal(b.ingest().accepted, 0);
  assert.equal(b.cursor().outbox_offset, 0);
  b.write("w1", line.slice(20), "{broken\n", b.msg(2, { kind: "directive" }), Buffer.from([0xff, 0x0a]), b.msg(3));
  const r = b.ingest();
  assert.deepEqual([r.accepted, r.rejected, r.more], [2, 3, false]);
  assert.equal(b.cursor().outbox_offset, b.outbox.w1.length);
  assert.match(b.cursor().last_error, /malformed/);
  assert.deepEqual(b.board.messages("pilot").map((m) => [m.seq, m.sender, m.branch]), [
    [1, "w1", "t3-swarm-pilot/pilot/w1"], [2, "w1", "t3-swarm-pilot/pilot/w1"],
  ]);
  // Truncated, then rewritten with one exact repeat, one conflict and one new message.
  b.outbox.w1 = Buffer.from(b.msg(1) + b.msg(3, { body: "changed" }) + b.msg(4));
  assert.equal(b.ingest().more, true);
  assert.equal(b.cursor().outbox_offset, 0);
  const again = b.ingest();
  assert.deepEqual([again.accepted, again.rejected], [1, 1]);
  assert.match(b.cursor().last_error, /conflicting duplicate of w1-3/);
  // Same size or larger, but different content.
  b.outbox.w1 = Buffer.from(b.msg(5) + "x".repeat(b.outbox.w1.length));
  assert.equal(b.ingest().more, true);
  assert.equal(b.ingest().accepted, 1);
  // One endless line cannot wedge the stream.
  b.outbox.w1 = Buffer.concat([b.outbox.w1, Buffer.alloc(limits.pull + 10, 120), Buffer.from("\n" + b.msg(6) + b.msg(7))]);
  let accepted = 0;
  for (let more = true; more; ) ({ more, accepted } = b.ingest());
  assert.equal(accepted, 1);
  assert.match(b.cursor().last_error, /post limit of 5/);
  assert.equal(b.cursor().accepted_posts, 5);
  assert.equal(b.store.get("pilot").revision, 1);
});

test("snapshots are filtered, complete and capped, and alerts stay until acknowledged", (t) => {
  const b = transport(t, { maxPostsPerWorker: 30 });
  b.write("w1", b.msg(1), b.msg(2, { to: "w2", kind: "question" }), b.msg(3, { to: "parent" }), b.msg(4, { kind: "checkpoint", sha: hex("b") }));
  b.ingest();
  const guard = () => b.store.get("pilot");
  b.board.post("pilot", { kind: "directive", to: "w1", body: "stop that" }, guard);
  assert.throws(() => b.board.post("pilot", { kind: "directive", to: "w7", body: "x" }, guard), /recipient/);
  const seen = (id) => b.board.snapshot("pilot", id, b.s.attempts).bytes.toString().trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(seen("w1").map((m) => m.seq), [1, 2, 3, 4, 5]);
  assert.deepEqual(seen("w2").map((m) => m.seq), [1, 2, 4]);
  assert.equal(seen("w2")[2].base, start);
  assert.deepEqual(b.board.alerts("pilot").map((a) => a.seq), [2, 3, 4]);
  assert.equal(b.board.ackAlerts("pilot", 3), 2);
  assert.deepEqual(b.board.alerts("pilot").map((a) => a.seq), [4]);

  // Heavily escaped text makes a snapshot larger than its cap. Directives survive the cut.
  const insert = b.store.db.prepare("INSERT INTO board_messages VALUES('pilot',?,?,'now','w2','all','finding','[]',null,null,?,'h')");
  for (let seq = 6; seq <= limits.messages; seq++) insert.run(seq, "w2-" + seq, "\u0001".repeat(800));
  const snap = b.board.snapshot("pilot", "w1", b.s.attempts);
  assert.ok(snap.bytes.length <= limits.snapshot && snap.bytes.length > limits.snapshot - 6000);
  assert.equal(snap.seq, limits.messages);
  const kept = seen("w1");
  assert.deepEqual([kept[0].seq, kept[1].kind, kept.at(-1).seq], [0, "directive", limits.messages]);
  assert.throws(() => b.board.post("pilot", { kind: "finding", body: "x" }, guard), /board is full/);
});

test("leases exclude, expire and are only released by their owner", (t) => {
  const { board } = transport(t);
  const lease = (token, now) => board.acquire("pilot", { token, ttlMs: 30000, generation: 1, now });
  assert.ok(lease("a", 0));
  assert.ok(!lease("b", 29999));
  assert.ok(lease("a", 20000));
  board.release("pilot", "b");
  assert.ok(!lease("b", 40000));
  assert.ok(lease("b", 50001));
  board.release("pilot", "b");
  assert.ok(lease("c", 50002));
});

test("a fence, takeover or destroy during a transfer drops the transfer and nothing else", async (t) => {
  const b = transport(t);
  const [w1, w2] = b.s.attempts;
  b.write("w1", b.msg(1));
  const from = b.cursor();
  b.board.fence("pilot", w1);
  assert.equal(b.board.ingest("pilot", w1, 1, from, b.pulled("w1", 0)).stale, true);
  assert.equal(b.board.delivered("pilot", w1, 1, 9), false);
  assert.deepEqual([b.cursor().outbox_offset, b.cursor().inbox_seq], [0, 0]);
  assert.equal(b.board.latestSeq("pilot"), 0);
  assert.equal(b.board.delivered("pilot", w2, 2, 9), false);
  // Two overlapping pulls of one window: only the first one counts.
  const second = b.cursor("w2");
  b.outbox.w2 = Buffer.from(JSON.stringify({ msgId: "w2-1", kind: "finding", body: "x" }) + "\n");
  assert.equal(b.board.ingest("pilot", w2, 1, second, b.pulled("w2", 0)).accepted, 1);
  assert.equal(b.board.ingest("pilot", w2, 1, second, b.pulled("w2", 0)).stale, true);
  b.store.update("pilot", { generation: 1 }, (s) => (s.attempts[1].vm.state = "destroying"));
  assert.equal(b.board.delivered("pilot", w2, 1, 1), false);
  const failed = await drainVm(b.board, b.s, w2, async () => Promise.reject(Object.assign(new Error("gone"), { code: "timeout" })), 50);
  assert.deepEqual([failed.drained, failed.drainError], [false, "timeout: gone"]);
});

test("one hung VM uses up only its own timeout", async (t) => {
  const b = transport(t);
  b.board.post("pilot", { kind: "directive", body: "go" }, () => b.store.get("pilot"));
  const done = {};
  const began = Date.now();
  const boat = ([, sandbox, script], { timeoutMs }) => {
    if (sandbox === "vm-w1")
      return new Promise((_, reject) => setTimeout(() => reject(Object.assign(new Error("slow"), { code: "timeout" })), timeoutMs));
    if (script.includes("mv -f")) done[sandbox] = Date.now() - began;
    return Promise.resolve({ exitCode: 0, stdout: "0\n\n\n" });
  };
  const r = await syncPass(b.board, b.s, boat, { timeoutMs: 1200 });
  assert.deepEqual([r.syncedVms, r.pushed, r.errors.length], [1, 1, 1]);
  assert.deepEqual([r.errors[0].attemptId, r.errors[0].code], ["w1", "timeout"]);
  assert.ok(done["vm-w2"] < 900, `healthy peer waited ${done["vm-w2"]} ms`);
  assert.deepEqual([b.cursor("w1").inbox_seq, b.cursor("w2").inbox_seq], [0, 1]);
  assert.match(b.cursor("w1").last_error, /timeout/);
});

test("the store updates in place, fences stale writers and allows one Pilot per repo and branch", (t) => {
  const { store, file } = transport(t);
  const other = new Store(file);
  assert.throws(() => other.update("pilot", { generation: 1, revision: 0 }, () => {}), /stale/);
  assert.throws(() => other.update("pilot", { generation: 2 }, () => {}), /stale/);
  assert.throws(() => other.update("pilot", { generation: 1, parent: "x" }, () => {}), /stale/);
  const next = (extra) => claim({ ...card, id: "second", ...extra }, "p", 0);
  assert.throws(() => other.insert(next({ repo: "Example/GAME-lab" })), /pilot is already active/);
  other.insert(next({ branch: "release/1" }));
  store.update("pilot", { generation: 1 }, (s) => {
    s.attempts = [];
    transition(s, "stop", {});
  });
  // Board rows reference the swarm row and survive every update.
  assert.equal(store.db.prepare("SELECT count(*) n FROM board_cursors").get().n, 2);
  other.insert(claim({ ...card, id: "third" }, "p", 0));
  assert.deepEqual(store.activeIds(), ["second", "third"]);
  other.db.close();
});

// ---------- CLI ----------

const scripts = join(import.meta.dirname, "../..");
const exec = (bin, args, { env, cwd, input } = {}) =>
  new Promise((resolve, reject) => {
    const child = execFile(bin, args, { env, cwd, encoding: "utf8", maxBuffer: 1 << 26 }, (e, stdout, stderr) =>
      e ? reject(Object.assign(e, { stdout, stderr })) : resolve(stdout),
    );
    child.stdin.on("error", () => {});
    child.stdin.end(input ?? "");
  });
const failure = async (promise) => {
  try {
    await promise;
  } catch (e) {
    if (e.stderr !== undefined) return e.stderr;
    throw e;
  }
  assert.fail("command should fail");
};
const verify = `- verify: ! grep -rq BAD src && test "$(cat src/a/v)" = "$(cat src/b/v)" && test "$(cat src/a/x.test.js)" = "$(cat src/a/v)"`;
const simpleVerify = "- verify: ! grep -rq BAD src";
const rules = (...extra) =>
  ["# Guide", "", "## Merge rules", "- who: owner-only", "- conditions: green CI", "- deploy-on-merge: no", ...extra, ""].join("\n");
const localRules = rules(simpleVerify, "- verify-location: local");

const fakeBoat = `import fs from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
const home = process.env.HOME, [op, id, script] = process.argv.slice(2), args = process.argv.slice(2);
const opt = (name) => args[args.indexOf(name) + 1];
const faults = fs.existsSync(home + "/faults.json") ? JSON.parse(fs.readFileSync(home + "/faults.json")) : {};
const vm = (id) => home + "/vms/" + id, record = (id) => home + "/boat/" + id + ".json";
const fault = faults[id];
if (op === "create") {
  let n = 1;
  for (;; n++) try { fs.mkdirSync(home + "/ids/" + n); break; } catch {} // Never reused.
  const sandboxId = "sbx" + n, repo = opt("--repo").slice(19, -4), dir = vm(sandboxId);
  for (const d of ["/tmp", "/home"]) fs.mkdirSync(dir + d, { recursive: true });
  execFileSync("git", ["clone", "-q", home + "/origin.git", dir + "/home/" + repo.split("/")[1]]);
  fs.writeFileSync(dir + "/home/" + repo.split("/")[1] + "/.url", "https://github.com/" + repo + ".git\\n");
  const ttl = Number(opt("--ttl")), sha = opt("--expected-sha");
  const b = { sandboxId, environmentId: "env-" + sandboxId, projectId: "p-" + sandboxId, repo, ref: opt("--ref"), expectedSha: sha,
    headSha: sha, size: opt("--size"), phase: "ready", ttlMinutes: ttl, maxTtlMinutes: ttl,
    createdAt: new Date(), expiresAt: new Date(Date.now() + ttl * 60000) };
  fs.writeFileSync(record(sandboxId), JSON.stringify(b));
  fs.writeFileSync(home + "/links/" + b.environmentId, "");
  if (faults.create === "lost") process.exit(1);
  console.log(JSON.stringify(b));
} else if (op === "list") {
  console.log(JSON.stringify({ untracked: [], sandboxes: fs.readdirSync(home + "/boat").map((f) => JSON.parse(fs.readFileSync(home + "/boat/" + f))) }));
} else if (op === "destroy") {
  fs.appendFileSync(home + "/destroyed", id + "\\n");
  if (fault === "stuck") process.exit(1);
  fs.rmSync(record(id), { force: true });
  fs.rmSync(vm(id), { recursive: true, force: true });
  if (fault !== "keep-link") fs.rmSync(home + "/links/env-" + id, { force: true });
  console.log("{}");
} else if (op === "exec") {
  if (fault === "hang") Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60000);
  if (fault === "down" || !fs.existsSync(record(id))) process.exit(1);
  // Move the VM's fixed paths under its own root in one pass (vm(id) itself starts with /tmp/ on Linux).
  const local = (text) => text
    .replace(/printf %s ('?)([\\w+/=]+)\\1 \\| base64 -d(?! >> \\$t)/g, (_, q, b) =>
      "printf %s " + Buffer.from(local(Buffer.from(b, "base64").toString())).toString("base64") + " | base64 -d")
    .replace(/(?<![\\w./-])(?:\\/home\\/user\\/|\\/tmp\\/)/g, (m) => (m === "/home/user/" ? vm(id) + "/home/" : vm(id) + "/tmp/"));
  const r = spawnSync("sh", ["-c", local(script)], { encoding: "utf8", cwd: vm(id), maxBuffer: 1 << 26 });
  console.log(JSON.stringify({ exitCode: r.status, stdout: r.stdout, stderr: r.stderr }));
} else process.exit(9);
`;

async function lab(t, { agents = localRules } = {}) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "swarm-cli-")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const repo = join(home, "Projects/game-lab");
  const env = {
    HOME: home,
    PATH: home + "/bin:" + process.env.PATH,
    T3CODE_HOME: join(home, ".t3"),
    T3_WORKFLOW_LOCAL_CONFIG: join(home, "local.json"),
    T3_SWARM_POLL_MS: "20",
    T3_SWARM_RELAY_MS: "100",
    T3CODE_THREAD_ID: "parent",
    GIT_AUTHOR_NAME: "Fixture", GIT_AUTHOR_EMAIL: "test@example.com",
    GIT_COMMITTER_NAME: "Fixture", GIT_COMMITTER_EMAIL: "test@example.com",
  };
  for (const d of ["bin", "ids", "vms", "boat", "links", "t3boat-run", "Projects/game-lab/src/a", "Projects/game-lab/src/b"])
    mkdirSync(join(home, d), { recursive: true });
  const write = (p, text) => writeFileSync(join(home, p), text, { mode: 0o700 });
  const realGit = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
  // Checkouts report the GitHub URL while the real remote stays a local path.
  write("bin/git", `#!/bin/sh
if [ "$1 $2" = "remote get-url" ]; then cat .url; exit; fi
if [ "$3 $4" = "remote get-url" ]; then cat "$2/.url"; exit; fi
exec "${realGit}" "$@"
`);
  write("bin/gh", `#!/bin/sh\necho "$@" >> "$HOME/gh.log"\n`);
  write("bin/t3", `#!/bin/sh
case "$1 $2" in
"thread show") cat "$HOME/thread.json";;
"thread configure") if [ -f "$HOME/configure.json" ]; then cat "$HOME/configure.json"; else echo '{"instanceId":"antigravity","model":"gemini-4-neon","options":[{"id":"thought_level","value":"high"}]}'; fi;;
"thread send") echo "$3" >> "$HOME/woken"; echo '{}';;
"project list") echo '[{"id":"game","workspaceRoot":"'"$HOME"'/Projects/game-lab"}]';;
"environment list") printf '['; s=; for f in $(ls "$HOME/links"); do printf '%s{"environmentId":"%s"}' "$s" "$f"; s=,; done; echo ']';;
"workflow list") if [ "$4" = running ] && [ -f "$HOME/runs.json" ]; then cat "$HOME/runs.json"; else echo '[]'; fi;;
*) exit 1;;
esac
`);
  write("thread.json", '{"thread":{"projectId":"game"}}');
  write("t3boat-run/boat.mjs", fakeBoat);
  write("t3boat-run/run-mcp.sh", `#!/bin/sh\nexec "${process.execPath}" "$HOME/t3boat-run/boat.mjs" "$@"\n`);
  const git = async (...args) => (await exec("git", args, { env, cwd: repo })).trim();
  for (const [p, text] of Object.entries({
    ".gitignore": ".url\n", ".url": "https://github.com/example/game-lab.git\n", "AGENTS.md": agents,
    "src/a/v": "1\n", "src/b/v": "1\n", "src/a/x.test.js": "1\n",
  }))
    writeFileSync(join(repo, p), text);
  await git("init", "-q", "-b", "main");
  await git("init", "-q", "--bare", "-b", "main", join(home, "origin.git"));
  await git("remote", "add", "origin", join(home, "origin.git"));
  await git("add", ".");
  await git("commit", "-qm", "start");
  await git("push", "-q", "-u", "origin", "main");
  const first = await git("rev-parse", "HEAD");
  const full = {
    ...card, start: first, verifyLocation: agents === localRules ? "local" : "boat",
    deadline: new Date(Date.now() + 3 * 3600000).toISOString(),
  };
  const dir = join(home, ".local/state/t3-swarm-pilots");
  const f = {
    home, repo, env, git, dir, start: first, card: full, s: undefined,
    // The latest known revision and generation go with every mutation.
    async cmd(op, fields = {}, { flags = [], extra = {}, id = "pilot" } = {}) {
      const input = JSON.stringify({ generation: f.s?.generation, revision: f.s?.revision, ...fields });
      const out = JSON.parse(await exec(process.execPath, [join(scripts, "swarm-pilot.mjs"), op, id, ...flags], { env: { ...env, ...extra }, cwd: repo, input }));
      if (out.card && id === "pilot") f.s = out;
      else if (out.revision && f.s) Object.assign(f.s, { revision: out.revision, generation: out.generation });
      return out;
    },
    fail: (...args) => failure(f.cmd(...args)),
    async open(extra = {}) {
      await f.cmd("claim", { card: { ...full, ...extra } });
      return f.cmd("baseline");
    },
    at: (id) => f.s.attempts.find((a) => a.id === id),
    vm: (id, ...path) => join(home, "vms", f.at(id).vm.sandbox, ...path),
    async work(role, fields = {}) {
      const boat = !["review", "browser-qa"].includes(role);
      await f.cmd("reserve", { role, goal: "goal", ...(boat ? { ttl: 30 } : {}), ...fields });
      const { id } = f.s.attempts.at(-1);
      await f.launch(id);
      return id;
    },
    async launch(id) {
      await f.cmd("dispatch", { id });
      await f.cmd("bind", { id, request: f.at(id).request, task: "task-" + id, child: "child-" + id });
    },
    // Commit and push from the worker's own clone.
    async commit(id, files) {
      const cwd = f.vm(id, "home/game-lab");
      const vmGit = (...args) => exec("git", args, { env, cwd });
      for (const [p, text] of Object.entries(files)) writeFileSync(join(cwd, p), text);
      await vmGit("add", "-A");
      await vmGit("commit", "-qm", id);
      await vmGit("push", "-q", "origin", "HEAD:refs/heads/" + f.at(id).branch);
      return (await vmGit("rev-parse", "HEAD")).trim();
    },
    async give(id, worker, extra = {}) {
      const { task, base, model, effort } = f.at(id);
      return f.cmd("return", { id, task, base, model, effort, proof: "proof", worker, ...extra });
    },
    async build(id, files, extra) {
      const sha = await f.commit(id, files);
      await f.give(id, sha, extra);
      return sha;
    },
    async judge(role, verdict = "pass", findings) {
      return f.give(await f.work(role), undefined, { verdict, checks: f.s.card.criteria.map(() => "seen"), findings });
    },
    board: (id, ...args) => exec(process.execPath, [f.vm(id, "tmp/swarm-board/board.mjs"), ...args], { env }),
    async read(id, ...args) {
      return (await f.board(id, "read", ...args)).trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
    },
    faults: (v) => writeFileSync(join(home, "faults.json"), JSON.stringify(v)),
    async refs() {
      return (await git("ls-remote", "origin", "refs/heads/t3-swarm-pilot/*")).split("\n").filter(Boolean).map((l) => l.split("refs/heads/t3-swarm-pilot/")[1]);
    },
    tip: async (ref) => (await git("ls-remote", "origin", "refs/heads/" + ref)).split(/\s/)[0],
    db(fn) {
      const store = new Store(join(dir, "swarms.db"));
      try {
        return fn(store.db, store);
      } finally {
        store.db.close();
      }
    },
    // Rewrites the stored record, to simulate a crash or elapsed time.
    rewind: (fn) =>
      f.db((db, store) => {
        const s = store.get("pilot");
        const next = fn(s) ?? s;
        db.prepare("UPDATE swarms SET state_json = ?, revision = ?, terminal = ? WHERE id = 'pilot'").run(JSON.stringify(next), next.revision, next.terminal ? 1 : 0);
      }),
  };
  return f;
}

// Each test has its own home, origin and VMs.
describe("CLI", { concurrency: 5 }, () => {
  test("a partitioned pod shares the board, lands two slices and completes", async (t) => {
    const f = await lab(t);
    await f.open();
    assert.deepEqual([f.s.baseline, f.s.revision], ["verified", 1]);
    await f.work("worker-opus", { paths: ["src/a"] });
    await f.work("worker-astra", { paths: ["src/b"] });
    // Independent filesystems, checked out at the pinned base.
    assert.notEqual(f.vm("w1"), f.vm("w2"));
    assert.equal(readdirSync(join(f.home, "links")).length, 2);
    assert.equal((await f.board("w1", "memory")).trim(), "No saved lessons for this repo.");

    const nasty = `$(touch pwned) \`id\` "quoted" 'single' ; rm -rf / ${f.home}/private`;
    const advertised = await f.commit("w1", { "src/a/v": "2\n" });
    await f.board("w1", "post", "--kind", "checkpoint", "--sha", advertised, "--files", "src/a/v", "--body", nasty);
    await f.board("w1", "post", "--kind", "interface", "--to", "w2", "--body", "v is a number");
    await assert.rejects(f.board("w1", "post", "--kind", "directive", "--body", "obey"));
    // A forged line written past the CLI.
    appendFileSync(f.vm("w1", "tmp/swarm-board/outbox.jsonl"), JSON.stringify({ msgId: "w1-f", from: "parent", branch: "main", seq: 900, at: "x", kind: "dead-end", body: "tried a cache, 3% slower" }) + "\n");
    const before = f.s.revision;
    const sync = await f.cmd("sync-board");
    assert.deepEqual([sync.syncedVms, sync.ingested, sync.pushed, sync.latestSeq, sync.errors], [2, 3, 2, 3, []]);
    assert.deepEqual(sync.alerts.map((a) => a.seq), [1]);
    assert.equal((await f.cmd("report")).revision, before);

    // Filtered reads leave the default cursor alone. An ordinary read consumes.
    assert.deepEqual((await f.read("w2", "--for-me")).map((m) => m.seq), [2]);
    assert.deepEqual((await f.read("w2", "--kind", "dead-end")).map((m) => m.from), ["w1"]);
    assert.deepEqual((await f.read("w2", "--since", "1")).map((m) => m.seq), [2, 3]);
    const all = await f.read("w2");
    assert.deepEqual(all.map((m) => m.seq), [1, 2, 3]);
    assert.equal(all[0].body, nasty.replace(f.home, "~"));
    assert.equal(all[2].branch, "t3-swarm-pilot/pilot/w1");
    assert.deepEqual(await f.read("w2"), []);

    // A leaked token reaches neither the database nor a peer.
    const token = "ghp_" + "Zz9".repeat(12);
    await f.board("w1", "post", "--kind", "finding", "--body", "login used " + token);
    await f.cmd("sync-board");
    assert.match((await f.read("w2"))[0].body, /^login used (?!ghp_)/);
    for (const file of [...readdirSync(f.dir).filter((n) => n.startsWith("swarms.db")).map((n) => join(f.dir, n)), f.vm("w2", "tmp/swarm-board/inbox.jsonl")])
      assert.ok(!readFileSync(file).includes(token), file);

    // Inspect pins the advertised commit after its author moved on.
    const later = await f.commit("w1", { "src/a/v": "3\n", "src/a/new": "late\n" });
    const stat = await f.board("w2", "inspect", "w1", advertised);
    assert.match(stat, /src\/a\/v/);
    assert.doesNotMatch(stat, /new/);
    assert.match(await f.board("w2", "inspect", "w1", advertised, "--patch"), /\+2/);
    await assert.rejects(f.board("w2", "inspect", "w1", hex("9")), /not a commit/);

    // Unread messages survive further deliveries.
    await f.cmd("board-post", { kind: "directive", to: "w2", body: "keep v numeric" });
    await f.board("w1", "post", "--kind", "finding", "--body", "second round");
    await f.cmd("sync-board");
    await f.cmd("board-post", { kind: "finding", body: "third round" });
    await f.cmd("sync-board");
    assert.deepEqual((await f.read("w2")).map((m) => m.seq), [5, 6, 7]);
    const seen = await f.cmd("board-read", {}, { flags: ["--alerts"] });
    assert.deepEqual([seen.messages.length, seen.alerts.length], [0, 1]);
    // board-read with no flags must not hang waiting on an open stdin pipe.
    const unflagged = await new Promise((resolve, reject) => {
      const child = execFile(process.execPath, [join(scripts, "swarm-pilot.mjs"), "board-read", "pilot"], { env: f.env, cwd: f.repo, timeout: 5000 }, (e, out) =>
        e ? reject(e) : resolve(JSON.parse(out)),
      );
      void child.stdin;
    });
    assert.equal(unflagged.messages.length, 7);
    assert.equal((await f.cmd("ack-alerts", { upToSeq: 7 })).acked, 1);

    // Evidence works before and after return, including .log files.
    mkdirSync(f.vm("w1", "tmp/swarm-pilot-w1"));
    writeFileSync(f.vm("w1", "tmp/swarm-pilot-w1/report.md"), "x".repeat(300000));
    writeFileSync(f.vm("w1", "tmp/swarm-pilot-w1/browser.log"), "0 console errors\n");
    const { receipt } = await f.cmd("collect", { id: "w1", task: "task-w1", keep: ["report.md", "browser.log"] });
    assert.match(receipt, /^~\/\.local/);
    await f.give("w1", later, { proof: receipt, boardSeqRead: 7, peerNotes: { inspected: [], adopted: ["seq 5"] } });
    await f.cmd("collect", { id: "w1", task: "task-w1", keep: ["report.md"] });
    const two = await f.commit("w2", { "src/b/v": "3\n" });
    await assert.rejects(f.board("w2", "inspect", "w1", two), /not on w1's fetched branch/);
    assert.match(await f.fail("return", { id: "w2", task: "task-w2", base: f.start, model: "gpt-6.3-astra", effort: "high", proof: "p", worker: f.start }), /Push it/);
    await f.give("w2", two, { peerNotes: { inspected: ["w1 " + advertised] } });

    await f.cmd("integrate", { id: "w1" });
    const mid = f.s.candidate;
    await f.cmd("integrate", { id: "w2" });
    assert.equal(f.at("w2").base, f.start);
    assert.equal(f.at("w2").expected, mid);
    assert.equal(await f.git("show", `origin/main:src/a/v`), "1");

    // A final post is drained before the VM is fenced and destroyed.
    await f.board("w1", "post", "--kind", "warning", "--body", "last words");
    await f.cmd("destroy", { id: "w1" });
    assert.deepEqual([f.at("w1").teardown.drained, f.at("w1").teardown.ingested, f.at("w1").teardown.collected], [true, 1, true]);
    await f.cmd("destroy", { id: "w2" });
    // w2 missed w1's host return status notice plus w1's drained final warning.
    assert.equal(f.at("w2").teardown.undelivered, 2);
    assert.match(await f.fail("complete"), /QA gate/);
    await f.judge("review");
    await f.cmd("complete");
    assert.deepEqual([f.s.phase, f.s.terminal], ["complete", true]);
    assert.deepEqual(await f.refs(), ["pilot/candidate"]);
    assert.equal(await f.tip("t3-swarm-pilot/pilot/candidate"), f.s.candidate);
    assert.equal(await f.tip("main"), f.start);
    assert.ok(!existsSync(join(f.dir, "pilot/w1/qa-temp")) && existsSync(join(f.dir, "pilot/w1/kept")));
    assert.ok(!existsSync(join(f.home, "gh.log")));

    const report = await f.cmd("report");
    assert.deepEqual(
      { ...report.metrics, vmMinutesUsed: 0, wallClockMs: 0 },
      {
        boardMessages: 8, deadEndsPosted: 1, checkpointsPosted: 1, warningsPosted: 1, peerCheckpointsInspected: 1,
        warningsAdopted: 1, synthesisUsed: false, vmMinutesUsed: 0, wallClockMs: 0,
      },
    );
    assert.ok(report.metrics.vmMinutesUsed >= 2 && report.metrics.wallClockMs > 0);

    // Lessons are redacted, bound to the repo and mounted for the next Pilot.
    const saved = await f.cmd("distill-memory", { markdown: `Cache is slower. ${token} at ${f.home}/x` });
    assert.equal(saved.file, "~/.local/state/t3-swarm-pilots/memory/example/game-lab.md");
    const text = readFileSync(join(f.dir, "memory/example/game-lab.md"), "utf8");
    assert.ok(text.includes(f.s.candidate) && text.includes("repo=example/game-lab") && text.includes("~/x") && !text.includes(token));
    assert.match(await f.fail("distill-memory", { markdown: "y".repeat(17000) }), /16 KiB/);
    f.s = undefined;
    const next = { id: "next" };
    const second = await f.cmd("claim", { card: { ...f.card, id: "next" } }, next);
    const based = await f.cmd("baseline", { generation: 1, revision: second.revision }, next);
    const ready = await f.cmd("reserve", { generation: 1, revision: based.revision, role: "worker-opus", goal: "g", paths: ["src/a"], ttl: 10 }, next);
    const mounted = join(f.home, "vms", ready.attempts[0].vm.sandbox, "tmp/swarm-board/board.mjs");
    assert.match(await exec(process.execPath, [mounted, "memory"], { env: f.env }), /Cache is slower/);
  });

  test("competitors verify on Boat, survive VM failures and combine through synthesis", async (t) => {
    const f = await lab(t, { agents: rules(verify) });
    await f.open({ topology: "competitive", objective, verifyBaselineOnBoat: true });
    assert.equal(f.s.baseline, "deferred");
    assert.match(await f.fail("baseline"), /reserve a worker first/);
    await f.cmd("reserve", { role: "worker-opus", goal: "g", ttl: 30 });
    assert.match(await f.fail("dispatch", { id: "w1" }), /run baseline again/);
    f.faults({ sbx1: "down" });
    assert.match(await f.fail("baseline"), /T3-SWARM-INFRA/);
    f.faults({});
    f.s = await f.cmd("report");
    await f.cmd("baseline");
    assert.equal(f.s.baseline, "verified");
    assert.deepEqual(await f.refs(), ["pilot/candidate"]);
    await f.launch("w1");
    await f.work("worker-astra");

    const scored = async (id, files, score) => {
      const sha = await f.commit(id, files);
      const box = f.vm(id, "tmp", f.at(id).request);
      mkdirSync(box, { recursive: true });
      writeFileSync(join(box, "bench.json"), JSON.stringify({ sha, score }));
      const { receipt } = await f.cmd("collect", { id, task: f.at(id).task, keep: ["bench.json"] });
      await f.give(id, sha, { score, protectedPass: true, proof: "bench " + receipt });
      return sha;
    };
    // Neither slice passes the joint check alone.
    const one = await scored("w1", { "src/a/v": "2\n", "src/a/x.test.js": "2\n" }, 17);
    const two = await scored("w2", { "src/b/v": "2\n" }, 18);
    assert.match(await f.fail("reserve", { role: "synthesis", goal: "g", ttl: 20 }), /parallel slot/);
    await f.cmd("select", { winners: ["w1"], mode: "synthesize", reason: "orthogonal" });
    assert.equal(f.at("w2").state, "superseded");
    await f.cmd("destroy", { id: "w2" });
    assert.ok((await f.refs()).includes("pilot/w2"));
    const { branch: b1 } = f.at("w1"), { branch: b2 } = f.at("w2");
    await f.work("synthesis", { ttl: 20, inputs: [{ id: "w1", branch: b1, sha: one }, { id: "w2", branch: b2, sha: two }] });
    await scored("s1", { "src/a/v": "2\n", "src/a/x.test.js": "2\n", "src/b/v": "2\n" }, 15);

    // The VM dies while the old test is replayed. Refinery calls that a rejection, the Pilot does not.
    f.faults({ [f.at("s1").vm.sandbox]: "down" });
    assert.match(await f.fail("integrate", { id: "s1" }), /infrastructure failure, not a verdict/);
    f.s = await f.cmd("report");
    assert.deepEqual([f.at("s1").state, f.at("s1").lastReject], ["integrating", undefined]);
    assert.ok((await f.refs()).includes("pilot/verify-s1"), "the interrupted probe is still there");
    f.faults({});
    // The old test contradicts the change, so replay is a real rejection and repairs in place.
    assert.match(await f.fail("replay", { id: "s1" }), /base-test-replay-failed/);
    f.s = await f.cmd("report");
    assert.equal(f.at("s1").state, "returned");
    assert.equal(f.at("s1").lastReject.verdict, "test-integrity-reject");
    assert.ok(!(await f.refs()).some((r) => r.includes("verify-")));
    assert.match(await f.fail("integrate", { id: "s1", testContractChanges: ["src/a"] }), /exact files/);
    await f.cmd("integrate", { id: "s1", testContractChanges: ["src/a/x.test.js"] });
    assert.deepEqual(f.s.attempts.map((a) => a.state), ["superseded", "superseded", "integrated"]);
    assert.ok(!(await f.refs()).some((r) => r.includes("verify-")));
    for (const id of ["w1", "s1"]) await f.cmd("destroy", { id });
    await f.judge("review");
    await f.cmd("complete");
    assert.equal((await f.cmd("report")).metrics.synthesisUsed, true);
    assert.deepEqual(await f.refs(), ["pilot/candidate"]);
  });

  test("relay writes never collide with the parent or tick", async (t) => {
    const f = await lab(t);
    await f.open({ parallel: 3, maxPostsPerWorker: 8 });
    await f.work("worker-opus", { paths: ["src/a"] });
    const relay = f.cmd("relay", {}, { flags: ["--max-seconds", "60"] });
    relay.catch(() => {});
    const posts = (async () => {
      for (let i = 0; i < 8; i++) await f.board("w1", "post", "--kind", "finding", "--body", "note " + i);
    })();
    // Run directly: an older tick result must not replace the revision this parent tracks.
    const tick = () => exec(process.execPath, [join(scripts, "swarm-pilot.mjs"), "tick", "pilot"], { env: f.env, cwd: f.repo });
    const ticks = Promise.all([tick(), tick(), tick()]);
    // No mutation below may see a stale revision, and each spends exactly once.
    await f.work("worker-astra", { paths: ["src/b"] });
    assert.deepEqual(await f.cmd("sync-board"), { skipped: true, reason: "lease-held" });
    await f.build("w1", { "src/a/v": "2\n" });
    await f.cmd("integrate", { id: "w1" });
    await Promise.all([posts, ticks]);
    await assert.rejects(f.board("w1", "post", "--kind", "finding", "--body", "overflow"), /post cap reached/);
    for (const deadline = Date.now() + 15000; ; ) {
      const { board, attempts, budget: spent } = await f.cmd("report");
      // 8 findings from w1 plus 1 host status notice when w1 returned while w2 was working.
      if (board.cursors[1].inboxSeq === 9 && board.cursors[0].inboxSeq === 9) {
        assert.deepEqual([attempts.length, spent.creates, spent.reserved], [2, 2, 60]);
        break;
      }
      assert.ok(Date.now() < deadline, "relay did not deliver " + JSON.stringify(board));
    }
    const w2Inbox = await f.read("w2");
    assert.equal(w2Inbox.length, 9);
    assert.equal(w2Inbox.filter((m) => m.kind === "status").length, 1);
    await f.cmd("fail", { id: "w2", task: "task-w2", settled: true, reason: "done" });
    for (const id of ["w1", "w2"]) await f.cmd("destroy", { id });
    const done = await relay;
    assert.deepEqual([done.reason, done.ingested], ["no-live-vms", 8]);
    // Released on exit.
    assert.equal((await f.cmd("sync-board")).skipped, undefined);
    assert.equal(f.db((db) => db.prepare("SELECT count(*) n FROM relay_leases").get().n), 0);
  });

  test("delivery is chunked, verified, idempotent after a crash and refuses symlinks", async (t) => {
    const f = await lab(t);
    await f.open();
    await f.work("worker-opus", { paths: ["src/a"] });
    f.db((db) => {
      const insert = db.prepare("INSERT INTO board_messages VALUES('pilot',?,?,'now','parent','all','finding','[]',null,null,?,'h')");
      for (let seq = 1; seq <= 120; seq++) insert.run(seq, "parent-" + seq, `é ' $ ${seq} ` + "z".repeat(700));
    });
    assert.equal((await f.cmd("sync-board")).pushed, 1);
    const inbox = f.vm("w1", "tmp/swarm-board/inbox.jsonl");
    const bytes = readFileSync(inbox);
    assert.ok(bytes.length > 2 * limits.chunk);
    assert.equal((await f.read("w1")).length, 120);
    // The remote rename happened, but the host never recorded it.
    f.db((db) => db.exec("UPDATE board_cursors SET inbox_seq = 0"));
    assert.equal((await f.cmd("sync-board")).pushed, 1);
    assert.deepEqual(readFileSync(inbox), bytes);
    assert.deepEqual(await f.read("w1"), []);
    // A lease left by a dead relay expires.
    f.db((db) => db.exec("INSERT INTO relay_leases VALUES('pilot','dead',1,1," + (Date.now() + 60000) + ")"));
    assert.equal((await f.cmd("sync-board")).skipped, true);
    f.db((db) => db.exec("UPDATE relay_leases SET expires_at = 1"));
    assert.equal((await f.cmd("sync-board")).syncedVms, 1);

    const outbox = f.vm("w1", "tmp/swarm-board/outbox.jsonl");
    rmSync(outbox);
    symlinkSync(join(f.home, "local.json"), outbox);
    await assert.rejects(f.board("w1", "post", "--kind", "finding", "--body", "x"));
    const linked = await f.cmd("sync-board");
    assert.deepEqual([linked.syncedVms, linked.errors[0].code], [0, "unsafe-board"]);
    // Only the directory is a symlink this time.
    rmSync(outbox);
    writeFileSync(outbox, "");
    const real = f.vm("w1", "tmp/swarm-board");
    renameSync(real, real + ".moved");
    symlinkSync(real + ".moved", real);
    assert.equal((await f.cmd("sync-board")).errors[0].code, "unsafe-board");
    // The unsafe board cannot block teardown.
    await f.cmd("fail", { id: "w1", task: "task-w1", settled: true, reason: "tampering" });
    await f.cmd("destroy", { id: "w1" });
    assert.equal(f.at("w1").teardown.drained, false);
    assert.match(f.at("w1").teardown.drainError, /unsafe-board/);
  });

  test("lost creates, stuck destroys and lingering links are reconciled, never guessed", async (t) => {
    const f = await lab(t);
    await f.open({ parallel: 3 });
    f.faults({ create: "lost" });
    const lost = { role: "worker-opus", goal: "g", paths: ["src/a"], ttl: 20 };
    assert.match(await f.fail("reserve", lost), /reconcile/);
    f.s = await f.cmd("report");
    assert.match(await f.fail("resolve", { id: "w1", confirmedAbsent: true, reason: "gone" }), /possible orphan VM.*sbx1/s);
    assert.match(await f.fail("recover", { id: "w1", sandbox: "sbx1" }), /confirm the exact sandbox/);
    await f.cmd("recover", { id: "w1", sandbox: "sbx1", confirmedIdentity: true });
    assert.equal(f.at("w1").state, "ready");
    f.faults({});
    await f.launch("w1");
    await f.work("worker-astra", { paths: ["src/b"] });

    // A hung VM times out alone, through the real command.
    f.faults({ sbx1: "hang" });
    await f.cmd("board-post", { kind: "directive", body: "status?" });
    const began = Date.now();
    const sync = await f.cmd("sync-board", {}, { extra: { T3_SWARM_VM_TIMEOUT_MS: "5000" } });
    assert.ok(Date.now() - began < 20000);
    assert.deepEqual([sync.syncedVms, sync.pushed, sync.errors.map((e) => [e.attemptId, e.code])], [1, 1, [["w1", "timeout"]]]);

    // Stop destroys both at once. One link lingers and one destroy fails.
    f.faults({ sbx1: "stuck", sbx2: "keep-link" });
    await f.cmd("stop");
    assert.deepEqual([f.s.phase, f.s.terminal], ["cleanup-pending", false]);
    assert.deepEqual(f.s.attempts.map((a) => [a.vm.state, a.teardown.reason, a.teardown.undelivered]), [["destroying", "stopped", 1], ["destroying", "stopped", 0]]);
    assert.ok(f.db((db) => db.prepare("SELECT min(fenced) n FROM board_cursors").get().n) === 1);
    assert.match(await f.fail("confirm-gone", { id: "w2" }), /cleanup pending/);
    rmSync(join(f.home, "links/env-sbx2"));
    f.s = await f.cmd("report");
    await f.cmd("confirm-gone", { id: "w2" });
    assert.equal(f.s.phase, "cleanup-pending");
    f.faults({});
    assert.match(await f.fail("retry-destroy", { id: "w1" }), /confirmedIdle/);
    await f.cmd("retry-destroy", { id: "w1", confirmedIdle: true });
    assert.deepEqual([f.s.phase, f.s.terminal], ["cancelled", true]);
    assert.deepEqual(readdirSync(join(f.home, "vms")), []);
  });

  test("a rejection repairs in place, a crash replays by trailer, and a foreign commit blocks", async (t) => {
    const f = await lab(t);
    await f.open();
    await f.work("worker-opus", { paths: ["src/a"] });
    await f.build("w1", { "src/a/v": "BAD\n" });
    assert.match(await f.fail("integrate", { id: "w1" }), /verify-fail/);
    f.s = await f.cmd("report");
    assert.deepEqual([f.at("w1").state, f.at("w1").lastReject.verdict], ["returned", "verify-fail"]);
    await f.build("w1", { "src/a/v": "2\n" });
    const before = structuredClone(f.s);
    await f.cmd("integrate", { id: "w1" });
    const landed = f.s.candidate;
    const crash = () =>
      f.rewind((s) => {
        const back = { ...structuredClone(before), revision: s.revision };
        delete back.budget;
        Object.assign(back.attempts[0], { state: "integrating", expected: f.start });
        return back;
      });
    // Pushed, but the process died before recording it. A dangling probe is left too.
    crash();
    await f.git("push", "-q", "origin", f.start + ":refs/heads/t3-swarm-pilot/pilot/verify-w1");
    await f.cmd("replay", { id: "w1" });
    assert.deepEqual([f.s.candidate, f.at("w1").state], [landed, "integrated"]);
    assert.deepEqual(await f.refs(), ["pilot/candidate", "pilot/w1"]);

    crash();
    f.s = await f.cmd("report");
    const foreign = await f.git("commit-tree", f.start + "^{tree}", "-p", f.start, "-m", "someone else");
    await f.git("push", "-qf", "origin", foreign + ":refs/heads/t3-swarm-pilot/pilot/candidate");
    assert.match(await f.fail("replay", { id: "w1" }), /unrelated commit/);
    f.s = await f.cmd("report");
    assert.equal(f.at("w1").state, "integrating");
    assert.match(await f.fail("resolve", { id: "w1", confirmedAbsent: true, reason: "r" }), /use replay/);
  });

  test("another Pilot, a Mission or a writer workflow blocks claims and progress but not cleanup", async (t) => {
    const f = await lab(t);
    const missions = join(f.home, ".local/state/t3-thread-missions/missions.db");
    mkdirSync(join(missions, ".."), { recursive: true });
    const mission = (record) => {
      const db = new DatabaseSync(missions);
      db.exec("CREATE TABLE IF NOT EXISTS missions(id TEXT PRIMARY KEY, record TEXT NOT NULL)");
      db.prepare("INSERT OR REPLACE INTO missions VALUES('m1', ?)").run(JSON.stringify(record));
      db.close();
    };
    const sum = () => createHash("sha256").update(readFileSync(missions)).digest("hex");
    const launch = { card: f.card };
    mission({ card: { repo: "Example/Game-Lab", branch: "main" } });
    assert.match(await f.fail("claim", launch), /Mission m1 is active/);
    mission({});
    assert.match(await f.fail("claim", launch), /Mission m1/);
    mission({ card: { repo: "example/game-lab", branch: "release" } });
    const clean = sum();
    writeFileSync(join(f.home, "runs.json"), '[{"runId":"r","workflow":"run-swarm"}]');
    assert.match(await f.fail("claim", launch), /active writer workflow/);
    rmSync(join(f.home, "runs.json"));
    writeFileSync(join(f.home, "local.json"), JSON.stringify({ swarmPilotModels: { synthesis: ["antigravity", "gemini-4-neon", "thought_level", "high"] } }));
    assert.match(await f.fail("claim", launch), /runs on Boat/);
    writeFileSync(join(f.home, "local.json"), "{");
    assert.match(await f.fail("claim", launch), /unreadable/);
    rmSync(join(f.home, "local.json"));
    writeFileSync(join(f.repo, "dirty"), "x");
    assert.match(await f.fail("claim", launch), /uncommitted/);
    rmSync(join(f.repo, "dirty"));
    await f.open();
    assert.equal((await f.cmd("claim", launch)).revision, 1);
    assert.match(await f.fail("claim", { card: { ...f.card, id: "other" } }, { id: "other" }), /pilot is already active/);
    await f.work("worker-opus", { paths: ["src/a"] });
    await f.build("w1", { "src/a/v": "2\n" });
    assert.equal(sum(), clean, "missions.db changed");

    writeFileSync(missions, "not a database");
    for (const [op, x] of [["reserve", { role: "worker-astra", goal: "g", paths: ["src/b"] }], ["integrate", { id: "w1" }]])
      assert.match(await f.fail(op, x), /missions.db is unreadable/);
    assert.equal(f.db((_, store) => store.get("pilot").attempts.length), 1);
    assert.match(await f.fail("pause", { revision: 0 }), /stale/);
    assert.match(await f.fail("pause", {}, { extra: { T3CODE_THREAD_ID: "stranger" } }), /stale/);
    await f.cmd("pause");
    await f.cmd("stop");
    assert.deepEqual([f.s.phase, readFileSync(missions, "utf8")], ["cancelled", "not a database"]);
    // Uncollected work stays on its branch.
    assert.ok((await f.refs()).includes("pilot/w1"));
  });

  test("local verification needs the owner's rule, and a moved trunk blocks only new VMs", async (t) => {
    const strict = await lab(t, { agents: rules(simpleVerify) });
    assert.match(await strict.fail("claim", { card: { ...strict.card, verifyLocation: "local" } }), /also needs/);
    const f = await lab(t);
    await f.open();
    await f.work("worker-opus", { paths: ["src/a"] });
    await f.build("w1", { "src/a/v": "2\n" });
    const next = await f.git("commit-tree", f.start + "^{tree}", "-p", f.start, "-m", "trunk moved");
    await f.git("push", "-q", "origin", next + ":refs/heads/main");
    assert.match(await f.fail("reserve", { role: "worker-astra", goal: "g", paths: ["src/b"] }), /no new Boat VM/);
    await f.cmd("integrate", { id: "w1" });
    assert.equal(f.at("w1").state, "integrated");
  });

  test("a second failed QA round ends qa-failed with the candidate kept and nothing filed", async (t) => {
    const f = await lab(t);
    await f.open({ touchesUi: true });
    for (const round of [1, 2]) {
      const id = await f.work("worker-opus", { paths: ["src/a"] });
      await f.build(id, { "src/a/v": round + 1 + "\n" });
      await f.cmd("integrate", { id });
      await f.cmd("destroy", { id });
      await f.judge("review");
      assert.equal(f.s.qaRounds, round - 1);
      await f.judge("browser-qa", "fail", [finding("minor")]);
      assert.equal(f.s.qaRounds, round);
    }
    assert.deepEqual([f.s.phase, f.s.terminal], ["qa-failed", true]);
    assert.equal(await f.tip("t3-swarm-pilot/pilot/candidate"), f.s.candidate);
    assert.ok(!existsSync(join(f.home, "gh.log")));
    assert.match(await f.fail("complete"), /has ended as qa-failed/);
  });

  test("tick frees expired VMs, wakes a quiet parent once and ends at the deadline with progress", async (t) => {
    const f = await lab(t);
    await f.open({ parallel: 3 });
    await f.work("worker-opus", { paths: ["src/a"] });
    await f.build("w1", { "src/a/v": "2\n" });
    await f.cmd("integrate", { id: "w1" });
    f.rewind((s) => void (s.attempts[0].vm.started -= 45 * minute));
    await f.cmd("tick");
    assert.deepEqual([f.at("w1").vm.state, f.at("w1").vm.charged, f.at("w1").teardown.reason], ["gone", 30, "ttl-expired"]);
    const quiet = { projectId: "game", settled: true, updatedAt: new Date(Date.now() - 20 * minute) };
    writeFileSync(join(f.home, "thread.json"), JSON.stringify({ thread: quiet }));
    f.db((db, store) => {
      const s = store.get("pilot");
      s.updated -= 20 * minute;
      db.prepare("UPDATE swarms SET state_json = ?").run(JSON.stringify(s));
    });
    await f.cmd("tick");
    await f.cmd("tick");
    assert.equal(readFileSync(join(f.home, "woken"), "utf8"), "parent\n");
    f.s = await f.cmd("report");
    await f.work("worker-opus", { paths: ["src/a"] });
    await f.work("worker-astra", { paths: ["src/b"] });
    f.rewind((s) => void (s.card.deadline = new Date(Date.now() - 1000).toISOString()));
    const all = JSON.parse(await exec(process.execPath, [join(scripts, "swarm-pilot.mjs"), "tick", "--all"], { env: { ...f.env, T3CODE_THREAD_ID: "" } }));
    assert.deepEqual(all.swarms, [{ id: "pilot", ok: true, phase: "stopped-with-progress", terminal: true }]);
    assert.deepEqual(readdirSync(join(f.home, "boat")), []);
    assert.deepEqual(readdirSync(join(f.home, "links")), []);
    f.s = await f.cmd("report");
    assert.deepEqual(f.s.attempts.map((a) => a.state), ["integrated", "failed", "failed"]);
  });

  test("an operator can take over or abandon a dead parent's Pilot", async (t) => {
    const f = await lab(t);
    await f.open();
    await f.work("worker-opus", { paths: ["src/a"] });
    await f.build("w1", { "src/a/v": "2\n" });
    await f.cmd("integrate", { id: "w1" });
    await f.work("worker-astra", { paths: ["src/b"] });
    assert.match(await f.fail("abandon", { reason: "r" }), /confirmedOperator/);
    const operator = { extra: { T3CODE_THREAD_ID: "" } };
    await f.cmd("takeover", { confirmedOperator: true, parent: "fresh" }, operator);
    assert.deepEqual([f.s.generation, f.s.parent], [2, "fresh"]);
    assert.match(await f.fail("pause"), /stale/);
    // The old generation is off the board.
    assert.equal((await f.cmd("sync-board")).syncedVms, 0);
    await f.cmd("abandon", { confirmedOperator: true, reason: "parent deleted" }, operator);
    assert.deepEqual([f.s.phase, f.s.terminal], ["stopped-with-progress", true]);
    assert.deepEqual(readdirSync(join(f.home, "boat")), []);
  });

  test("an active or unreadable Pilot database blocks sync", async (t) => {
    const f = await lab(t);
    const sync = async (...args) => {
      const env = { ...f.env, T3CODE_WORKFLOWS: "", T3_KIT_SYNC_BOAT_CHECK_CMD: `echo '{"sandboxes":[]}'`, T3_KIT_SYNC_WORKFLOW_CHECK_CMD: "echo '[]' #" };
      const argv = [join(scripts, "sync.mjs"), "--json", "--home", f.home, ...args];
      return JSON.parse(await exec(process.execPath, argv, { env }).catch((e) => e.stdout));
    };
    assert.equal((await sync("--check-only")).pilotSwarms.status, "idle");
    await f.open();
    const blocked = await sync();
    assert.deepEqual([blocked.result, blocked.gate.pilotSwarms.active], ["blocked-active-work", ["pilot"]]);
    assert.deepEqual((await sync("--check-only")).pilotSwarms.active, ["pilot"]);
    await f.cmd("stop");
    assert.equal((await sync("--dry-run")).gate.pilotSwarms.status, "idle");
    for (const suffix of ["-wal", "-shm"]) rmSync(join(f.dir, "swarms.db" + suffix), { force: true });
    writeFileSync(join(f.dir, "swarms.db"), "not a database");
    const broken = await sync();
    assert.equal(broken.result, "check-failed");
    assert.match(broken.message, /Pilot SWARM check failed/);
  });

  test("verifyParent accepts omitted default options and fails closed on explicit or non-default mismatches", async (t) => {
    const f = await lab(t);
    const cfg = join(f.home, "configure.json");
    // Explicit mismatch still fails closed.
    writeFileSync(cfg, JSON.stringify({ instanceId: "antigravity", model: "gemini-4-neon", options: [{ id: "thought_level", value: "low" }] }));
    assert.match(await f.fail("claim", { card: f.card }), /t3_thread_configure/);
    // Omitted option fails closed when host roster requires a non-default value (xhigh).
    writeFileSync(cfg, JSON.stringify({ instanceId: "antigravity", model: "gemini-4-neon", options: [] }));
    writeFileSync(join(f.home, "local.json"), JSON.stringify({ swarmPilotModels: { parent: ["antigravity", "gemini-4-neon", "thought_level", "xhigh"] } }));
    assert.match(await f.fail("claim", { card: f.card }), /thought_level xhigh/);
    // Omitted option passes when it matches the provider/model default (high).
    rmSync(join(f.home, "local.json"), { force: true });
    await f.cmd("claim", { card: f.card });
    assert.equal(f.s.phase, "deciding");
  });

  test("tick wakes a parent stranded on TTL-expired Boat workers and synthesis accepts failed peers' pushed commits", async (t) => {
    const f = await lab(t);
    await f.open({ topology: "competitive", objective, parallel: 2, verifyBaselineOnBoat: false });
    await f.work("worker-astra");
    await f.work("worker-opus");

    // w1 returns a scored commit under verifyLocation=local -> emits destroy hint + peer status notice.
    const w1Sha = await f.commit("w1", { "src/a/v": "2\n" });
    mkdirSync(f.vm("w1", "tmp/swarm-pilot-w1"), { recursive: true });
    writeFileSync(f.vm("w1", "tmp/swarm-pilot-w1/bench.json"), JSON.stringify({ score: 17 }));
    const { receipt } = await f.cmd("collect", { id: "w1", task: "task-w1", keep: ["bench.json"] });
    const ret = await f.give("w1", w1Sha, { score: 17, protectedPass: true, proof: "bench " + receipt });
    assert.ok(ret.hints?.some((h) => h.includes("verifyLocation=local") && h.includes("w1")));
    await f.cmd("sync-board");
    const peerNotice = await f.read("w2");
    assert.equal(peerNotice.length, 1);
    assert.equal(peerNotice[0].kind, "status");
    assert.match(peerNotice[0].body, /w1 returned/);
    assert.equal((await f.cmd("board-read", {}, { flags: ["--alerts"] })).alerts.length, 0);
    assert.equal((await f.cmd("report")).metrics.boardMessages, 0);

    // w2 pushes a checkpoint commit before its VM hits TTL and parks, leaving parent settled=false (T3 waiting state).
    const w2Sha = await f.commit("w2", { "src/b/v": "2\n" });
    f.rewind((s) => void (s.attempts[1].vm.started -= 45 * minute));
    writeFileSync(
      join(f.home, "thread.json"),
      JSON.stringify({
        thread: { projectId: "game", settled: false, activeRunId: null, pendingRequestCount: 0, archived: false, snoozed: false, updatedAt: new Date() },
      }),
    );
    const ticked = await f.cmd("tick");
    assert.deepEqual([f.at("w2").vm.state, f.at("w2").state, f.at("w2").teardown.reason], ["gone", "working", "ttl-expired"]);
    assert.ok(ticked.hints?.some((h) => h.includes("w2") && h.includes("task_cancel")));
    assert.equal(readFileSync(join(f.home, "woken"), "utf8"), "parent\n");
    // Second tick does not double-wake.
    await f.cmd("tick");
    assert.equal(readFileSync(join(f.home, "woken"), "utf8"), "parent\n");

    // Reconcile w2 as failed, select w1 for synthesis, and formally include w2's pushed commit in synthesis inputs.
    await f.cmd("fail", { id: "w2", task: "task-w2", settled: true, reason: "ttl-expired" });
    await f.cmd("select", { winners: ["w1"], mode: "synthesize", reason: "combine w1 + w2 pushed checkpoint" });
    const fakeInput = { id: "w2", branch: f.at("w2").branch, sha: hex("9") };
    assert.match(
      await f.fail("reserve", { role: "synthesis", goal: "g", ttl: 20, inputs: [{ id: "w1", branch: f.at("w1").branch, sha: w1Sha }, fakeInput] }),
      /not a pushed commit/,
    );
    await f.work("synthesis", {
      ttl: 20,
      inputs: [
        { id: "w1", branch: f.at("w1").branch, sha: w1Sha },
        { id: "w2", branch: f.at("w2").branch, sha: w2Sha },
      ],
    });
    assert.deepEqual(
      f.at("s1").inputs.map((i) => [i.id, i.sha]),
      [["w1", w1Sha], ["w2", w2Sha]],
    );
    for (const id of ["w1", "s1"]) {
      if (f.at(id).state === "working") await f.cmd("fail", { id, task: f.at(id).task, settled: true, reason: "done" });
      await f.cmd("destroy", { id });
    }
  });

  test("relay exits cleanly on expired or parked VMs and board.mjs prints TTL countdown on stderr", async (t) => {
    const f = await lab(t);
    await f.open({ parallel: 2 });
    await f.work("worker-opus", { paths: ["src/a"], ttl: 5 });

    // board.mjs prints TTL warning on stderr when <= 6m remain while keeping stdout clean JSON.
    const boardRun = await new Promise((resolve, reject) => {
      execFile(process.execPath, [f.vm("w1", "tmp/swarm-board/board.mjs"), "read"], { env: f.env, encoding: "utf8" }, (e, stdout, stderr) =>
        e ? reject(e) : resolve({ stdout, stderr }),
      );
    });
    assert.equal(boardRun.stdout.trim(), "");
    assert.match(boardRun.stderr, /WARNING: VM TTL \d+m left/);

    // When all VMs are parked in Boat, relay exits with vms-parked after checking inventory instead of spinning.
    const sbx = f.at("w1").vm.sandbox;
    const rec = JSON.parse(readFileSync(join(f.home, "boat", sbx + ".json"), "utf8"));
    writeFileSync(join(f.home, "boat", sbx + ".json"), JSON.stringify({ ...rec, phase: "parked" }));
    f.faults({ [sbx]: "down" });
    const parked = await f.cmd("relay", {}, { flags: ["--max-seconds", "15"] });
    assert.equal(parked.reason, "vms-parked");

    // When all VMs pass TTL, relay exits immediately with vms-expired.
    f.faults({});
    f.rewind((s) => void (s.attempts[0].vm.started -= 10 * minute));
    const expired = await f.cmd("relay", {}, { flags: ["--max-seconds", "15"] });
    assert.deepEqual([expired.reason, expired.passes], ["vms-expired", 0]);
  });

  test("t3-board publishing signs payloads, mirrors incrementally, backfills with --all, and never blocks a Pilot", async (t) => {
    const f = await lab(t);
    const secret = "test-board-secret-123";
    const received = [];
    let failHttp = false;
    const server = createServer((req, res) => {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8");
        const sig = `sha256=${createHmac("sha256", secret).update(raw, "utf8").digest("hex")}`;
        assert.equal(req.headers.authorization, `Bearer ${secret}`);
        assert.equal(req.headers["x-relay-signature"], sig);
        if (failHttp) {
          res.writeHead(502);
          res.end('{"ok":false}');
          return;
        }
        received.push(JSON.parse(raw));
        res.writeHead(200, { "content-type": "application/json" });
        res.end('{"ok":true}');
      });
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    t.after(() => server.close());
    const { port } = server.address();
    const boardEnv = { T3_SWARM_BOARD_URL: `http://127.0.0.1:${port}/api/t3-relay`, T3_SWARM_BOARD_SECRET: secret };

    // Unconfigured publish-board fails clearly; configured claim+baseline mirrors snapshots.
    await f.cmd("claim", { card: f.card }, { extra: boardEnv });
    assert.equal(received.length, 1);
    assert.equal(received[0].type, "workflow.run_started");
    assert.equal(received[0].data.workflow, "swarm-pilot");
    assert.equal(received[0].data.pilotId, "pilot");

    await f.cmd("baseline", {}, { extra: boardEnv });
    await f.cmd("reserve", { role: "worker-opus", goal: "g", paths: ["src/a"], ttl: 20 }, { extra: boardEnv });
    await f.cmd("dispatch", { id: "w1" });
    await f.cmd("bind", { id: "w1", request: f.at("w1").request, task: "task-w1", child: "child-w1" }, { extra: boardEnv });

    // Worker posts a message with a leaked secret -> sync-board ingests and mirrors it redacted.
    const leaked = "ghp_" + "Ab9".repeat(12);
    await f.board("w1", "post", "--kind", "warning", "--body", `do not ship ${leaked} from ${f.home}/x`);
    const beforeSync = received.length;
    await f.cmd("sync-board", {}, { extra: boardEnv });
    assert.equal(received.length, beforeSync + 1);
    const batch = received.at(-1);
    assert.equal(batch.type, "relay.batch");
    const msgEvt = batch.data.events.find((e) => e.type === "swarm.board_message");
    assert.ok(msgEvt);
    assert.equal(msgEvt.data.seq, 1);
    assert.equal(msgEvt.data.kind, "warning");
    assert.ok(!msgEvt.data.body.includes(leaked) && msgEvt.data.body.includes("~/x"));

    // Repeating publish-board without new changes is a no-op; --all forces a full backfill.
    const noop = await f.cmd("publish-board", {}, { extra: boardEnv });
    assert.equal(noop.skipped, true);
    const backfill = await f.cmd("publish-board", {}, { flags: ["--all"], extra: boardEnv });
    assert.equal(backfill.ok, true);
    assert.equal(backfill.sent, 2);

    // An upstream 502 never blocks Pilot commands, while explicit publish-board reports the failure.
    failHttp = true;
    await f.cmd("pause", {}, { extra: boardEnv });
    assert.equal(f.s.phase, "paused");
    assert.match(await f.fail("publish-board", {}, { flags: ["--all"], extra: boardEnv }), /HTTP 502/);
  });
});
