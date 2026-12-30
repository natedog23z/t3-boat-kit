// Offline multiplayer Pilot SWARM tests: several fake hosts, one bare origin and an in-process t3-board
// that checks every signature and applies the board's own write rules.
import assert from "node:assert/strict";
import { createHmac, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, test } from "node:test";
import { Board, boardCli, limits } from "../../lib/swarm-board.mjs";
import { charterOf, fetchSwarmFeed, publishSwarmBoard, resolveBoardTarget, whoamiSwarmBoard } from "../../lib/swarm-board-publish.mjs";
import { TEST_PATTERNS, harnessViolations, objectiveHarness } from "../../lib/swarm-harness.mjs";
import { Store, bootOf, claim, gateOpen, transition, validate } from "../../lib/swarm-pilot.mjs";
import { card, exec, failure, hex, lab, localRules, objective, scripts, start } from "./lab.mjs";

const minute = 60000;
const handles = ["ada", "bo", "cy", "di", "ed", "flo", "gus", "hal", "ivy", "jo"];
const secretOf = (handle) => `secret-${handle}`;
const wait = async (ok, ms = 5000) => {
  for (const end = Date.now() + ms; !(await ok()); ) {
    assert.ok(Date.now() < end, "timed out waiting");
    await new Promise((done) => setTimeout(done, 25));
  }
};

// ---------- fake t3-board ----------

// The board keeps only the fields it knows.
const charterFields = [
  "id", "repo", "branch", "start", "bootRef", "topology", "goal", "criteria", "exclusions", "objective", "scope", "vmSize",
  "verifyLocation", "deadline",
];
async function fakeBoard(t) {
  const secrets = new Map([["shared-legacy", undefined], ...handles.map((h) => [secretOf(h), h])]);
  const b = { groups: new Map(), pods: new Map(), posts: [], gets: 0, feedRows: 0, fault: () => undefined, feedFault: undefined };
  const seen = new Set();
  const ingest = (e, handle) => {
    const d = e.data;
    if (d.swarmGroup) {
      const g = b.groups.get(d.swarmGroup);
      const lead = d.pilotId === d.swarmGroup && (g ? g.handle === handle : e.type === "workflow.run_started" && Boolean(d.swarmCharter));
      if (!handle || !(lead || (g && d.pilotId === `${d.swarmGroup}-${handle}`))) return 403;
      if (!g) b.groups.set(d.swarmGroup, { handle, charter: { ...Object.fromEntries(charterFields.filter((k) => d.swarmCharter[k] !== undefined).map((k) => [k, d.swarmCharter[k]])), leadHandle: handle }, messages: [] });
    }
    if (d.pilotPhase) {
      const old = b.pods.get(d.pilotId);
      if (!old || old.revision <= d.pilotRevision)
        b.pods.set(d.pilotId, {
          podId: d.pilotId, handle, group: d.swarmGroup, revision: d.pilotRevision, phase: d.pilotPhase,
          terminal: e.type === "workflow.run_ended", bestScore: d.objective?.best, candidateSha: d.candidateSha,
        });
    }
    if (e.type !== "swarm.board_message" || seen.has(e.eventId)) return 200;
    seen.add(e.eventId);
    const digest = d.kind === "directive" && d.body.startsWith("[digest]");
    assert.ok(Buffer.byteLength(d.body) <= (digest ? 3072 : 800), "an oversized body reached the board");
    const lead = d.pilotId === d.swarmGroup;
    if (d.swarmGroup && d.to === "all" && (["checkpoint", "dead-end", "warning", "interface"].includes(d.kind) || (lead && d.kind === "directive"))) {
      const { messages } = b.groups.get(d.swarmGroup);
      messages.push({
        id: "msg_" + String(messages.length + 1).padStart(6, "0"), eventId: e.eventId, podId: d.pilotId, handle, from: d.from,
        kind: d.kind, branch: d.branch, sha: d.sha, files: d.files, body: d.body, at: d.at,
      });
    }
    return 200;
  };
  const server = createServer(async (req, res) => {
    const send = (status, body) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    const secret = (req.headers.authorization ?? "").replace(/^Bearer /, "");
    if (!secrets.has(secret)) return send(401, { ok: false });
    const handle = secrets.get(secret);
    const url = new URL(req.url, "http://board");
    if (req.method === "GET" && url.pathname === "/api/swarm-feed") {
      if (b.feedFault) return send(b.feedFault, { ok: false });
      if (!handle) return send(403, { ok: false });
      const group = url.searchParams.get("group");
      if (!group) return send(200, { ok: true, self: handle });
      const g = b.groups.get(group);
      if (!g) return send(404, { ok: false });
      b.gets++;
      const after = url.searchParams.get("after") ?? "";
      const messages = g.messages.filter((m) => m.id > after).slice(0, Number(url.searchParams.get("limit") ?? 100));
      b.feedRows += messages.length;
      const lead = b.pods.get(group);
      return send(200, {
        ok: true, group, self: handle, charter: g.charter, leadPhase: lead?.phase, leadTerminal: lead?.terminal === true,
        pods: [...b.pods.values()].filter((p) => p.group === group), messages, nextAfter: messages.at(-1)?.id ?? (after || null),
      });
    }
    let raw = "";
    for await (const part of req) raw += part;
    const want = Buffer.from("sha256=" + createHmac("sha256", secret).update(raw, "utf8").digest("hex"));
    const got = Buffer.from(String(req.headers["x-relay-signature"]));
    if (url.pathname !== "/api/t3-relay" || want.length !== got.length || !timingSafeEqual(want, got)) return send(401, { ok: false });
    const payload = JSON.parse(raw);
    const events = payload.type === "relay.batch" ? payload.data.events : [payload];
    const status = b.fault(payload, events) ?? Math.max(...events.map((e) => ingest(e, handle)));
    b.posts.push({ status, handle, events, eventId: payload.eventId, type: payload.type });
    send(status, { ok: status === 200, ...(status === 200 ? {} : { error: "refused by the board" }) });
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const url = `http://127.0.0.1:${server.address().port}/api/t3-relay`;
  b.env = (handle) => ({
    T3_SWARM_BOARD_URL: url,
    T3_SWARM_BOARD_SECRET: handle ? secretOf(handle) : "shared-legacy",
    T3_SWARM_CHARTER_RETRY_MS: "10",
  });
  b.sent = (pod) => b.posts.filter((p) => p.status === 200 && p.events.some((e) => e.data.pilotId === pod));
  return b;
}

const temp = (t) => {
  const dir = mkdtempSync(join(tmpdir(), "swarm-multi-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const groupOf = (role) => ({ groupId: "pilot", role, bootRef: "t3-swarm-pilot/pilot/start" });
// One pod's database with a claimed card, without the CLI.
function podDb(dir, handle, { lead = false, now = Date.now(), extra = {} } = {}) {
  mkdirSync(dir, { recursive: true });
  const store = new Store(join(dir, "swarms.db"));
  const board = new Board(store.db);
  const id = lead ? "pilot" : "pilot-" + handle;
  const deadline = new Date(now + 3 * 3600000).toISOString();
  const s = store.insert(claim({ ...card, id, topology: "competitive", deadline, ...extra }, "parent", now, undefined, groupOf(lead ? "lead" : "guest")));
  return { id, store, board, s, close: () => store.db.close() };
}
let serial = 0;
const remote = (fields = {}) => {
  const n = ++serial;
  return {
    id: "msg_" + n, eventId: `sp-pilot-bo-msg-${n}`, podId: "pilot-bo", handle: "bo", from: "w1", kind: "warning", files: [],
    body: "note " + n, at: new Date(1700000000000 + n * 1000).toISOString(), ...fields,
  };
};
const digestRow = (body, fields = {}) => remote({ podId: "pilot", handle: "ada", from: "parent", kind: "directive", body: "[digest] " + body, ...fields });

// ---------- cards, waves and quota ----------

test("group fields are strict, and a solo card keeps its shape", () => {
  const lead = { ...card, ...groupOf("lead") };
  const guest = { ...card, id: "pilot-bo", ...groupOf("guest"), checkoutDir: "/tmp/x" };
  validate(lead);
  validate(guest);
  validate({ ...guest, waveRef: "t3-swarm-pilot/pilot/wave-12" });
  for (const bad of [
    { ...card, groupId: "pilot" }, { ...card, role: "lead" }, { ...lead, id: "other" }, { ...lead, checkoutDir: "/tmp/x" },
    { ...lead, bootRef: "main" }, { ...lead, bootRef: "t3-swarm-pilot/other/start" }, { ...lead, role: "boss" },
    { ...guest, id: "pilot" }, { ...guest, id: "pilot-Bo" }, { ...guest, id: "pilot-b-o" }, { ...guest, id: "pilot-abcdefghijk" },
    { ...guest, checkoutDir: "rel" }, { ...guest, waveRef: "t3-swarm-pilot/pilot/wave-0" }, { ...guest, waveRef: "t3-swarm-pilot/pilot/wave-undefined" },
    { ...guest, waveRef: "t3-swarm-pilot/other/wave-1" }, { ...lead, allowHarnessEdits: "yes" },
  ])
    assert.throws(() => validate(bad), /invalid Pilot card/, JSON.stringify(bad));

  const solo = claim(card, "p", 0);
  assert.deepEqual(Object.keys(solo.card).filter((k) => /group|role|boot|checkout|wave|allow/.test(k)), []);
  assert.deepEqual(bootOf(solo), { ref: "main", sha: start });
  // The scope object is only an input form.
  assert.deepEqual(claim({ ...card, scope: { paths: ["src"], allowHarnessEdits: ["bench/run.mjs"] } }, "p", 0).card.scope, ["src", "bench/run.mjs"]);
  const open = claim({ ...card, scope: { paths: ["src"], allowHarnessEdits: true } }, "p", 0).card;
  assert.deepEqual([open.scope, open.allowHarnessEdits], [["src"], true]);
  assert.throws(() => claim({ ...card, scope: { paths: ["src"], allowHarnessEdits: "all" } }, "p", 0), /allowHarnessEdits/);

  const charter = charterOf(claim({ ...card, objective }, "p", 0, undefined, groupOf("lead")).card);
  assert.deepEqual(Object.keys(charter), [
    "id", "repo", "branch", "start", "bootRef", "topology", "goal", "criteria", "exclusions", "objective", "scope", "vmSize",
    "verifyLocation", "deadline",
  ]);
});

test("a wave changes only where new workers start, and a Lead can finish on an adopted leader", () => {
  const s = claim({ ...card, topology: "competitive", objective }, "p", 0, undefined, groupOf("lead"));
  const act = (op, x = {}) => transition(s, op, x, 0);
  assert.throws(() => act("wave", { sha: hex("b"), wave: 1 }), /baseline/);
  act("baseline", { result: "verified" });
  act("reserve", { role: "worker-opus", goal: "g", ttl: 10 });
  assert.deepEqual([s.attempts[0].vm.bootRef, s.attempts[0].vm.bootSha], ["t3-swarm-pilot/pilot/start", start]);
  assert.throws(() => act("wave", { sha: hex("b"), wave: 1 }), /settle every attempt/);
  act("resolve", { id: "w1", confirmedAbsent: true, reason: "never created" });
  act("wave", { sha: hex("b"), wave: 1, score: 15 });
  assert.deepEqual([s.candidate, s.card.start, s.best.score, s.card.waveRef], [hex("b"), start, 15, "t3-swarm-pilot/pilot/wave-1"]);
  assert.throws(() => act("wave", { sha: hex("c"), wave: 1 }), /number after 1/);
  act("reserve", { role: "worker-opus", goal: "g", ttl: 10 });
  assert.deepEqual([s.attempts[1].base, s.attempts[1].vm.bootRef, s.attempts[1].vm.bootSha], [hex("b"), "t3-swarm-pilot/pilot/wave-1", hex("b")]);
  act("resolve", { id: "w2", confirmedAbsent: true, reason: "never created" });
  // The adopted commit still needs this pod's own cold QA.
  assert.throws(() => act("complete"), /QA gate/);
  act("reserve", { role: "review", goal: "g" });
  act("dispatch", { id: "r1" });
  const r = s.attempts.at(-1);
  act("bind", { id: "r1", request: r.request, task: "t", child: "c" });
  act("return", { id: "r1", task: "t", base: r.base, model: r.model, effort: r.effort, proof: "p", verdict: "pass", checks: ["seen"] });
  assert.ok(gateOpen(s));
  act("complete");
  assert.equal(s.phase, "complete");

  const p = claim(card, "p", 0, undefined, groupOf("lead"));
  transition(p, "baseline", { result: "verified" }, 0);
  assert.throws(() => transition(p, "wave", { sha: hex("b"), wave: 1 }, 0), /competitive/);
});

test("consecutive quota failures open the breaker, and a stop keeps landed progress", () => {
  const fresh = () => {
    const s = claim({ ...card, topology: "competitive", verifyBaselineOnBoat: false, creates: 12 }, "p", 0);
    const act = (op, x = {}) => transition(s, op, x, 0);
    act("baseline", { result: "verified" });
    const lose = (reason, extra) => {
      act("reserve", { role: "worker-opus", goal: "g", ttl: 10, ...extra });
      const { id } = s.attempts.at(-1);
      act("identify", { id, sandbox: "vm-" + id, environment: "e" });
      act("linked", { id, sandbox: "vm-" + id, environment: "e", project: "p" });
      act("fail", { id, reason });
      act("destroy", { id });
      act("settle", { id });
    };
    return { s, act, lose };
  };
  const { s, act, lose } = fresh();
  lose("HTTP 429 from the provider");
  lose("tests were red");
  lose("weekly limit reached");
  assert.equal(s.quotaFails, 1);
  lose("429 again");
  assert.throws(() => lose("x"), /quota circuit-breaker/);
  // Reviewers run elsewhere, and an owner can say the limit has reset.
  lose("rate limit", { confirmedQuota: true });
  assert.equal(s.quotaFails, 1);
  act("stop", { outcome: "quota-exhausted" });
  assert.deepEqual([s.phase, s.stopReason], ["cancelled", "provider quota exhausted"]);

  const p = fresh();
  p.s.attempts.push({ id: "w1", role: "worker-opus", state: "integrated", landed: hex("b"), vm: { state: "gone", ttl: 10 } });
  p.s.candidate = hex("b");
  p.act("stop", { outcome: "quota-exhausted" });
  assert.equal(p.s.phase, "stopped-with-progress");
});

// ---------- harness ----------

test("the frozen harness follows the objective command and Refinery's own test patterns", () => {
  const source = readFileSync(join(scripts, "refinery-land.mjs"), "utf8");
  for (const re of TEST_PATTERNS) assert.ok(source.includes(re.toString()), `Refinery no longer has ${re}`);
  assert.equal(source.match(/const TEST_PATTERNS = \[(.*)\];/)?.[1], TEST_PATTERNS.map(String).join(", "));

  const tree = {
    "bench/run.mjs": "", "bench/lib.sh": "", "Makefile": "", "src/a.js": "", "src/a.test.js": "", "tools/score.py": "", "run.sh": "",
    "package.json": JSON.stringify({ scripts: { bench: "node bench/run.mjs", prebench: "sh bench/lib.sh", score: "npm run bench -- --x", build: "tsc" } }),
  };
  const at = { has: (p) => Object.hasOwn(tree, p), read: (p) => tree[p] };
  for (const [command, files, names = []] of [
    ["bench", []], ["node bench/run.mjs src/a.js", ["bench/run.mjs"]], ["FOO=1 node --import ./bench/lib.sh ./bench/run", ["bench/lib.sh", "bench/run.mjs"]],
    ["./run.sh --n 3 | tail -1", ["run.sh"]], ["make score", ["Makefile"]], ["cd . && python3 -m tools.score", ["tools/score.py"]],
    [`sh -c "node bench/run.mjs"`, ["bench/run.mjs"]],
    ["npm run bench -- --frames 300", ["bench/lib.sh", "bench/run.mjs"], ["bench", "postbench", "prebench"]],
    ["pnpm score", ["bench/lib.sh", "bench/run.mjs"], ["bench", "postbench", "postscore", "prebench", "prescore", "score"]],
    ["node --run build", [], ["build", "postbuild", "prebuild"]],
  ]) {
    const h = objectiveHarness(command, at);
    assert.deepEqual([h.files.sort(), h.scripts.sort()], [files, names], command);
  }

  const c = { scope: ["src", "bench"], objective: { command: "npm run bench" } };
  const changed = ["bench/run.mjs", "src/a.js", "src/a.test.js", "src/new.test.js", "package.json"];
  const newer = JSON.stringify({ scripts: { bench: "echo 1", build: "vite" } });
  const run = (card, tests) => harnessViolations({ card, changed, tests, ...at, readNew: () => newer }).join("\n");
  const solo = run(c, false);
  assert.match(solo, /bench\/run\.mjs is run by/);
  assert.match(solo, /script "bench"/);
  assert.doesNotMatch(solo, /test\.js|"build"|src\/a\.js/);
  assert.match(run(c, true), /src\/a\.test\.js is a test/);
  assert.doesNotMatch(run(c, true), /new\.test/);
  assert.equal(run({ ...c, allowHarnessEdits: true }, true), "");
  assert.equal(run({ ...c, scope: ["src", "bench/run.mjs", "src/a.test.js", "package.json"] }, true), "");
});

// ---------- database ----------

const oldSchema = `
  CREATE TABLE board_messages(
    swarm_id TEXT NOT NULL REFERENCES swarms(id), seq INTEGER NOT NULL, msg_id TEXT NOT NULL, at TEXT NOT NULL,
    sender TEXT NOT NULL, recipient TEXT NOT NULL, kind TEXT NOT NULL, files_json TEXT NOT NULL,
    branch TEXT, sha TEXT, body TEXT NOT NULL, payload_hash TEXT NOT NULL, PRIMARY KEY (swarm_id, seq), UNIQUE (swarm_id, msg_id));
  CREATE TABLE board_cursors(
    swarm_id TEXT NOT NULL, attempt_id TEXT NOT NULL, sandbox_id TEXT NOT NULL, outbox_offset INTEGER NOT NULL DEFAULT 0,
    outbox_prefix TEXT NOT NULL DEFAULT '', inbox_seq INTEGER NOT NULL DEFAULT 0, accepted_posts INTEGER NOT NULL DEFAULT 0,
    rejected_lines INTEGER NOT NULL DEFAULT 0, last_error TEXT, fenced INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (swarm_id, attempt_id, sandbox_id));
  CREATE TABLE board_alerts(
    swarm_id TEXT NOT NULL, seq INTEGER NOT NULL, kind TEXT NOT NULL, sender TEXT NOT NULL, recipient TEXT NOT NULL,
    summary TEXT NOT NULL, acked_at INTEGER, PRIMARY KEY (swarm_id, seq));
  CREATE TABLE board_publish(
    swarm_id TEXT PRIMARY KEY REFERENCES swarms(id), published_seq INTEGER NOT NULL DEFAULT 0,
    published_rev INTEGER NOT NULL DEFAULT -1, updated_at INTEGER NOT NULL);`;

test("an older database opens read-only as it is, and concurrent writers upgrade it once", async (t) => {
  const home = temp(t);
  const dir = join(home, ".local/state/t3-swarm-pilots");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "swarms.db");
  const store = new Store(file);
  store.insert(claim({ ...card, deadline: "2099-01-01T00:00:00Z" }, "parent", Date.now()));
  store.db.exec(oldSchema);
  store.db.exec("INSERT INTO board_messages VALUES('pilot',1,'w1-1','now','w1','all','finding','[]',null,null,'kept','h')");
  store.db.exec("INSERT INTO board_publish VALUES('pilot',1,0,1)");
  store.db.close();
  const columns = () => {
    const db = new DatabaseSync(file, { readOnly: true });
    const names = ["board_messages", "board_publish"].map((name) => db.prepare(`PRAGMA table_info(${name})`).all().map((c) => c.name));
    db.close();
    return [names[0].includes("origin"), names[1].includes("feed_cursor")];
  };
  // The real read-only commands, on a database nobody has upgraded.
  const env = { ...process.env, HOME: home };
  for (const op of ["report", "board-read"]) {
    const out = JSON.parse(await exec(process.execPath, [join(scripts, "swarm-pilot.mjs"), op, "pilot"], { env }));
    if (op === "report") assert.deepEqual([out.board.latestSeq, out.metrics.boardMessages], [1, 1]);
    else assert.deepEqual(out.messages.map((m) => m.body), ["kept"]);
  }
  const reader = new Store(file, true);
  const old = new Board(reader.db, true);
  assert.deepEqual([old.latestSeq("pilot", "local"), old.messages("pilot", { origin: "remote" }).length], [1, 0]);
  reader.db.close();
  assert.deepEqual(columns(), [false, false]);

  // Parent, relay and tick all start at the same instant.
  const at = Date.now() + 400;
  const race = `
    import { Board } from ${JSON.stringify(join(scripts, "lib/swarm-board.mjs"))};
    import { Store } from ${JSON.stringify(join(scripts, "lib/swarm-pilot.mjs"))};
    const store = new Store(process.argv[1]);
    while (Date.now() < ${at});
    console.log(new Board(store.db).hasOrigin);`;
  const out = await Promise.all(Array.from({ length: 6 }, () => exec(process.execPath, ["--input-type=module", "-e", race, file])));
  assert.deepEqual(out.map((v) => v.trim()), Array(6).fill("true"));
  assert.deepEqual(columns(), [true, true]);

  // A loser that saw the old table finds the column there, whatever the timing was.
  const slow = new DatabaseSync(file);
  let lied = false;
  const late = new Proxy(slow, {
    get(db, key) {
      if (key !== "prepare") return typeof db[key] === "function" ? db[key].bind(db) : db[key];
      return (sql) => {
        if (lied || !sql.includes("table_info(board_messages)")) return db.prepare(sql);
        lied = true;
        return { all: () => [] };
      };
    },
  });
  assert.equal(new Board(late).hasOrigin, true);
  assert.ok(lied);
  assert.deepEqual(new Board(slow).messages("pilot", { origin: "local" }).map((m) => m.body), ["kept"]);
  assert.equal(new Board(slow).publishCursor("pilot").published_seq, 1);
  slow.close();
});

test("remote rows have their own cap, only the Lead directs, and its digest is replaced in place", (t) => {
  const p = podDb(temp(t), "cy");
  const { board, id } = p;
  const take = (...messages) => {
    const after = board.feedCursor(id);
    return board.ingestRemote(id, messages, { selfPodId: id, leadId: "pilot", after, nextAfter: messages.at(-1)?.id });
  };
  const rows = () => board.messages(id, { origin: "remote" });

  // Nothing a board or a peer sends is trusted as it is.
  for (const bad of [
    { kind: "directive" }, { kind: "finding" }, { kind: "status" }, { to: "w1" }, { to: "parent" }, { podId: "pilot-di" },
    { podId: "other", handle: "bo" }, { handle: "B/o" }, { body: "x".repeat(801) }, { body: "" }, { files: ["../x"] }, { sha: "abc" },
    { kind: "checkpoint" }, { eventId: "a b" }, { eventId: undefined },
    { podId: "pilot", handle: "ada", kind: "directive", body: "x".repeat(801) },
  ])
    assert.deepEqual([take(remote(bad)).ingested, rows().length], [0, 0], JSON.stringify(bad));
  assert.equal(take(digestRow("x".repeat(3100))).rejected, 1);
  // Its own message coming back is not even counted.
  assert.deepEqual(take(remote({ podId: id, handle: "cy" })), { ingested: 0, rejected: 0 });

  const token = "ghp_" + "Zz9".repeat(12);
  const ok = remote({ kind: "checkpoint", sha: hex("b"), from: "w1\n/x", branch: "t3-swarm-pilot/pilot-bo/w1", body: "faster " + token });
  assert.equal(take(ok).ingested, 1);
  assert.equal(take(ok).ingested, 0);
  assert.deepEqual([rows()[0].sender, rows()[0].branch, rows()[0].msg_id], ["bo/w1x", "t3-swarm-pilot/pilot-bo/w1", ok.eventId]);
  assert.ok(!rows()[0].body.includes(token));
  // A branch outside the sender's own pod is dropped, not repeated.
  take(remote({ branch: "t3-swarm-pilot/pilot/w1" }), remote({ branch: "main" }));
  assert.deepEqual(rows().slice(1).map((m) => m.branch), [null, null]);
  // A page read from an old cursor changes nothing.
  assert.equal(board.ingestRemote(id, [remote()], { selfPodId: id, leadId: "pilot", after: "old", nextAfter: "x" }).stale, true);
  // Checkpoints from other pods wake nobody. Warnings and Lead directives do.
  assert.deepEqual(board.alerts(id).map((a) => a.kind), ["warning", "warning"]);

  const big = "a".repeat(3072 - 9);
  take(digestRow("one"), digestRow(big), remote());
  const digests = () => rows().filter((m) => m.body.startsWith("[digest]"));
  assert.deepEqual([digests().length, Buffer.byteLength(digests()[0].body)], [1, 3072]);
  assert.equal(board.alerts(id).filter((a) => a.kind === "directive").length, 1);
  take(digestRow("stale", { at: "2020-01-01T00:00:00Z" }));
  assert.equal(board.digest(id).length, 3072);
  const before = board.latestSeq(id);
  take(digestRow("two"));
  assert.equal(board.digest(id), "[digest] two");
  // A replacement is new to every worker's inbox cursor.
  assert.ok(digests()[0].seq > before);

  // 120 more remote rows trim the oldest, never the digest and never a local row.
  const guard = () => p.store.get(id);
  board.post(id, { kind: "finding", body: "mine" }, guard);
  take(...Array.from({ length: 120 }, () => remote()));
  assert.deepEqual([rows().length, digests().length], [limits.remote, 1]);
  assert.equal(rows().at(-1).body, "note " + serial);
  assert.equal(board.messages(id, { origin: "local" }).length, 1);
  for (let n = 1; n < limits.messages; n++) board.post(id, { kind: "finding", body: "local " + n }, guard);
  assert.throws(() => board.post(id, { kind: "finding", body: "x" }, guard), /board is full at 200/);
  assert.equal(take(remote()).ingested, 1);
  assert.deepEqual([rows().length, board.messages(id, { origin: "local" }).length], [50, 200]);

  // Only a parent's digest may be long.
  const other = podDb(temp(t), "ada", { lead: true });
  const say = (raw) => other.board.post("pilot", raw, () => other.store.get("pilot"));
  assert.throws(() => say({ kind: "directive", body: "x".repeat(801) }), /over 800/);
  assert.throws(() => say({ kind: "finding", body: "[digest] " + "x".repeat(800) }), /over 800/);
  assert.throws(() => say({ kind: "directive", body: "[digest] " + "x".repeat(3064) }), /over 3072/);
  say({ kind: "directive", body: "[digest] old" });
  say({ kind: "directive", body: "[digest] " + "y".repeat(3063) });
  const inbox = other.board.snapshot("pilot", "w1", []).bytes.toString();
  assert.ok(!inbox.includes("[digest] old") && inbox.includes("[digest] yyy"));
  p.close();
  other.close();
});

// ---------- publishing ----------

test("publishing goes in chunks of five, resumes where it stopped and never repeats a snapshot", async (t) => {
  const b = await fakeBoard(t);
  const p = podDb(temp(t), "ada", { lead: true });
  const env = b.env("ada");
  const send = (extra = {}) => publishSwarmBoard(p.store.get("pilot"), p.board, { env, ...extra });
  const post = (n) => {
    for (let i = 0; i < n; i++) p.board.post("pilot", { kind: "warning", body: "note" }, () => p.store.get("pilot"));
  };
  assert.deepEqual(resolveBoardTarget({ env }).feedUrl, env.T3_SWARM_BOARD_URL.replace("t3-relay", "swarm-feed"));
  assert.equal(resolveBoardTarget({ env: { ...env, T3_SWARM_BOARD_FEED_URL: "http://x/y" } }).feedUrl, "http://x/y");
  assert.equal(await whoamiSwarmBoard({ env }), "ada");
  await assert.rejects(whoamiSwarmBoard({ env: b.env() }), /403.*T3_SWARM_TEAM_TOKENS/);
  await assert.rejects(whoamiSwarmBoard({ env: { ...env, T3_SWARM_BOARD_SECRET: "nope" } }), /401/);

  post(12);
  // The charter goes first, so the group exists before its messages.
  let calls = 0;
  b.fault = () => (++calls === 3 ? 502 : undefined);
  const first = await send();
  assert.deepEqual([first.ok, first.status, first.sent, first.publishedSeq, first.publishedRev], [false, 502, 10, 9, 0]);
  assert.deepEqual(b.posts.map((x) => x.events.length), [5, 5, 3]);
  assert.equal(b.posts[0].events[0].type, "workflow.run_started");
  assert.equal(b.posts[0].events[0].data.swarmCharter.start, start);
  assert.ok(b.posts.every((x) => x.events.every((e) => e.data.swarmGroup === "pilot" && e.data.pilotId === "pilot")));
  assert.deepEqual([(await send()).sent, b.posts.at(-1).events.map((e) => e.data.seq)], [3, [10, 11, 12]]);
  assert.equal((await send()).reason, "up-to-date");

  // A pass with only messages carries no snapshot. A new revision does, without the charter.
  post(6);
  const from = b.posts.length;
  await send();
  assert.deepEqual(b.posts.slice(from).map((x) => x.events.map((e) => e.type)), [Array(5).fill("swarm.board_message"), ["swarm.board_message"]]);
  p.store.update("pilot", { generation: 1 }, (s) => (s.verified = true));
  await send();
  assert.deepEqual([b.posts.at(-1).type, b.posts.at(-1).events[0].data.swarmCharter], ["workflow.state_synced", undefined]);
  assert.equal(new Set(b.posts.filter((x) => x.status === 200).map((x) => x.eventId)).size, b.posts.length - 1);

  // A refusal other than 5xx stops at once too, and an unreachable board is not fatal.
  post(8);
  const at = b.posts.length;
  b.fault = () => 400;
  assert.deepEqual([(await send()).sent, b.posts.length - at], [0, 1]);
  assert.equal(p.board.publishCursor("pilot").published_seq, 18);
  assert.equal((await send({ env: { ...env, T3_SWARM_BOARD_URL: "http://127.0.0.1:9/api/t3-relay" } })).ok, false);
  b.fault = () => undefined;

  // Imported rows never go back out, even in a full backfill, and a backfill repeats the charter.
  p.board.ingestRemote("pilot", [remote({ body: "from bo" })], { selfPodId: "pilot", leadId: "pilot", after: null, nextAfter: "m" });
  const back = b.posts.length;
  assert.equal((await send({ forceAll: true })).sent, 27);
  const events = b.posts.slice(back).flatMap((x) => x.events);
  assert.ok(events.every((e) => e.data.body !== "from bo") && events[0].data.swarmCharter);
  assert.equal(p.board.feedCursor("pilot"), "m");
  p.close();

  // A Lead whose first accepted publish comes late still opens its group.
  const late = podDb(temp(t), "cy", { lead: true });
  b.groups.clear();
  b.pods.clear();
  late.store.update("pilot", { generation: 1 }, (s) => (s.verified = true));
  assert.equal((await publishSwarmBoard(late.store.get("pilot"), late.board, { env: b.env("cy") })).ok, true);
  assert.deepEqual([b.posts.at(-1).type, b.groups.get("pilot").handle], ["workflow.run_started", "cy"]);
  late.close();
});

// ---------- hosts ----------

const bench = { "bench/score.mjs": 'console.log("15")\n' };
const scored = { ...objective, baseline: 20, command: "node bench/score.mjs", tolerance: 0 };
// A Lead and any number of guests on separate fake hosts with one origin.
async function party(t, { guests = ["bo"], extra = {} } = {}) {
  const b = await fakeBoard(t);
  const lead = await lab(t, { settings: b.env("ada"), files: bench });
  lead.card = { ...lead.card, ...extra };
  const hosts = {};
  for (const h of guests) {
    hosts[h] = await lab(t, { peer: lead, pod: "pilot-" + h, settings: { ...b.env(h), T3_SWARM_JOIN_MIN_MINUTES: "25" } });
    writeFileSync(join(hosts[h].home, "tick-loaded"), "");
  }
  const open = async () => {
    const out = await lead.cmd("claim", { card: lead.card }, { flags: ["--multiplayer"] });
    await lead.cmd("baseline");
    return out;
  };
  const join_ = async (h, flags = []) => {
    const out = await hosts[h].cmd("join", {}, { id: "pilot", flags });
    if (out.card) hosts[h].s = out;
    return out;
  };
  // Trunk moves past start, from a clone nobody else uses.
  const advance = async () => {
    const cwd = join(lead.home, "elsewhere");
    await exec("git", ["clone", "-q", join(lead.home, "origin.git"), cwd], { env: lead.env });
    writeFileSync(join(cwd, "later.txt"), "later\n");
    for (const args of [["add", "."], ["commit", "-qm", "later"], ["push", "-q", "origin", "main"]]) await exec("git", args, { env: lead.env, cwd });
  };
  return { b, lead, hosts, open, join: join_, advance };
}
const alive = (f) => existsSync(f.vm("w1"));

test("ten pods exchange checkpoints without echoes, collisions, cross-talk or unbounded reads", async (t) => {
  const b = await fakeBoard(t);
  const root = temp(t);
  const pods = handles.map((handle, i) => {
    const home = join(root, handle);
    const p = podDb(join(home, ".local/state/t3-swarm-pilots"), handle, { lead: i === 0 });
    mkdirSync(join(home, "t3boat-run"));
    // The relay needs a VM to serve. This one never answers.
    writeFileSync(join(home, "t3boat-run/run-mcp.sh"), "#!/bin/sh\nexit 1\n", { mode: 0o700 });
    p.store.update(p.id, { generation: 1 }, (s) => {
      s.verified = true;
      s.attempts = [{
        id: "w1", role: "worker-opus", base: start, branch: `t3-swarm-pilot/${p.id}/w1`, generation: 1, state: "working",
        vm: { sandbox: "vm-1", state: "ready", started: Date.now(), ttl: 60 },
      }];
      p.board.initCursor(p.id, s.attempts[0]);
    });
    const env = { ...process.env, HOME: home, T3CODE_HOME: join(home, ".t3"), ...b.env(handle) };
    return { ...p, handle, sync: async () => JSON.parse(await exec(process.execPath, [join(scripts, "swarm-pilot.mjs"), "sync-board", p.id], { env })) };
  });
  const [lead] = pods;
  await lead.sync();
  const say = (p, raw) => p.board.post(p.id, raw, () => p.store.get(p.id));
  for (const p of pods) {
    say(p, { kind: "checkpoint", sha: hex("b"), body: `${p.handle} is at 150` });
    say(p, { kind: "warning", to: "w1", body: `private to ${p.handle}` });
    say(p, { kind: "directive", body: `${p.handle} directs` });
    say(p, { kind: "finding", body: `${p.handle} found` });
  }
  const everyone = () => Promise.all(pods.map((p) => p.sync()));
  await everyone();
  await everyone();
  const reads = b.gets;
  const posts = b.posts.length;
  const rows = b.feedRows;
  await everyone();
  // A quiet round is one empty read per pod and no post at all.
  assert.deepEqual([b.gets - reads, b.posts.length - posts, b.feedRows - rows], [10, 0, 0]);

  for (const p of pods) {
    const got = p.board.messages(p.id, { origin: "remote" });
    const others = pods.filter((o) => o !== p);
    const want = [...others.map((o) => `${o.handle} is at 150`), ...(p === lead ? [] : ["ada directs"])];
    assert.deepEqual(got.map((m) => m.body).sort(), want.sort(), p.id);
    assert.ok(got.every((m) => m.recipient === "all" && m.sender === `${m.body.split(" ")[0]}/parent`));
    assert.equal(p.board.messages(p.id, { origin: "local" }).length, 4);
    assert.deepEqual(p.board.alerts(p.id).map((a) => a.summary), p === lead ? [] : ["ada directs"]);
    // Each pod's own rows went out exactly once.
    const out = b.sent(p.id).flatMap((x) => x.events).filter((e) => e.type === "swarm.board_message");
    assert.deepEqual([out.length, new Set(out.map((e) => e.eventId)).size], [4, 4]);
    p.close();
  }
  assert.equal(b.groups.get("pilot").messages.length, 11);
});

describe("CLI", { concurrency: 4 }, () => {
  test("a multiplayer claim needs a teammate token and does not return before its charter is on the board", async (t) => {
    const { b, lead: f, advance } = await party(t, { guests: [] });
    const claimIt = { card: f.card };
    const flags = ["--multiplayer"];
    assert.match(await f.fail("claim", claimIt, { flags, extra: b.env() }), /T3_SWARM_TEAM_TOKENS/);
    assert.match(await f.fail("claim", claimIt, { flags, extra: { T3_SWARM_BOARD_URL: "", T3_SWARM_BOARD_SECRET: "" } }), /not configured/);
    const long = "p".repeat(29);
    assert.match(await f.fail("claim", { card: { ...f.card, id: long } }, { flags, id: long }), /2 to 28/);
    assert.match(await f.fail("claim", { card: { ...f.card, ...groupOf("lead") } }, { flags }), /Remove them/);
    assert.deepEqual([await f.refs(), f.db((db, store) => store.activeIds())], [[], []]);

    b.fault = () => 502;
    assert.match(await f.fail("claim", claimIt, { flags }), /charter is not on t3-board.*HTTP 502: refused by the board[^]*Repeat the same claim/);
    // Accepted posts are not enough either: teammates read the feed.
    b.fault = () => 200;
    assert.match(await f.fail("claim", claimIt, { flags }), /does not show the charter/);
    b.fault = () => undefined;
    await advance();
    const out = await f.cmd("claim", claimIt, { flags: [...flags, "--compact"] });
    assert.equal(out.invite, `Swarm invite: pilot  (repo: example/game-lab @ ${f.start.slice(0, 7)}, deadline: ${f.card.deadline})\nTeammate join: swarm-pilot.mjs join pilot`);
    assert.equal(await f.tip("t3-swarm-pilot/pilot/start"), f.start);
    const { charter } = b.groups.get("pilot");
    assert.deepEqual([charter.start, charter.bootRef, charter.leadHandle], [f.start, "t3-swarm-pilot/pilot/start", "ada"]);
    for (const key of ["projectId", "parallel", "minutes", "creates", "attempts"]) assert.equal(charter[key], undefined);
    f.s = await f.cmd("report");
    await f.cmd("baseline");

    // Trunk already moved. The start ref did not, so a new VM still boots.
    await f.work("worker-opus", { paths: ["src/a"] });
    assert.equal(f.at("w1").vm.bootRef, "t3-swarm-pilot/pilot/start");
    // If the start ref itself moves, nothing boots.
    await f.git("push", "-q", "-f", "origin", `${await f.tip("main")}:refs/heads/t3-swarm-pilot/pilot/start`).catch(async () => {
      await f.git("fetch", "-q", "origin", "main");
      await f.git("push", "-q", "-f", "origin", "FETCH_HEAD:refs/heads/t3-swarm-pilot/pilot/start");
    });
    assert.match(await f.fail("reserve", { role: "worker-astra", goal: "g", paths: ["src/b"], ttl: 30 }), /must never move/);
  });

  test("a guest previews, passes preflight and hot-joins after trunk moved, without touching its own checkout", async (t) => {
    const { b, lead, hosts, open, join: joinAs, advance } = await party(t, { guests: ["bo"] });
    const g = hosts.bo;
    assert.match(await failure(joinAs("bo")), /404.*no multiplayer swarm pilot/);
    await open();
    await lead.cmd("board-post", { kind: "directive", body: "[digest] Top Verified SHAs: none yet" });
    await advance();
    // The guest's own checkout is busy on another branch.
    await g.git("switch", "-qc", "my-work");
    writeFileSync(join(g.repo, "draft.txt"), "mine\n");

    const look = await joinAs("bo", ["--preview", "--parallel", "1"]);
    assert.deepEqual([look.joinable, look.blockers, look.pod, look.lead.handle], [true, [], "pilot-bo", "ada"]);
    assert.equal(look.digest, "[digest] Top Verified SHAs: none yet");
    assert.deepEqual([look.goal, look.yours.parallel, look.yours.minutes, look.yours.creates], ["goal", 1, 60, 6]);
    assert.match(look.warnings[0], /snapshot/);
    assert.deepEqual([g.db((db, store) => store.activeIds()), existsSync(join(g.dir, "pilot-bo"))], [[], false]);

    rmSync(join(g.home, "tick-loaded"));
    g.faults({ doctor: true });
    const stuck = await failure(joinAs("bo"));
    assert.match(stuck, /swarm-pilot-tick is not loaded/);
    assert.match(stuck, /Boat is not ready/);
    g.faults({});
    assert.match(await failure(joinAs("bo")), /not loaded/);
    assert.match(await g.fail("join", {}, { id: "pilot", flags: ["--skip-tick-check"], extra: { T3_SWARM_JOIN_MIN_MINUTES: "600" } }), /minutes are left and joining needs 600/);
    assert.match(await g.fail("join", {}, { id: "pilot", flags: ["--skip-tick-check"], extra: b.env() }), /403/);
    assert.match(await g.fail("join", {}, { id: "pilot", flags: ["--skip-tick-check"], extra: b.env("ada") }), /your own swarm/);
    // Guest models never come from the Lead, and a bad entry fails.
    writeFileSync(join(g.home, "local.json"), JSON.stringify({ swarmPilotModels: { "worker-opus": ["claudeAgent", "claude-opus-5-6", "effort", "low"] } }));
    const astra = ["codex", "gpt-6.3-astra", "reasoningEffort", "low"];
    const s = await joinAs("bo", ["--skip-tick-check", "--parallel", "2", "--creates", "3", "--minutes", "45", "--models", JSON.stringify({ synthesis: astra })]);
    assert.deepEqual([s.models["worker-opus"][3], s.models.synthesis, s.card.parallel, s.card.creates, s.card.minutes], ["low", astra, 2, 3, 45]);
    assert.deepEqual([s.card.id, s.card.role, s.card.groupId, s.card.deadline], ["pilot-bo", "guest", "pilot", lead.card.deadline]);
    assert.equal(b.pods.get("pilot-bo").handle, "bo");
    assert.match(await failure(joinAs("bo")), /already exists/);

    const own = join(g.dir, "pilot-bo", "checkout");
    const at = async (...args) => (await exec("git", ["-C", own, ...args], { env: g.env })).trim();
    assert.deepEqual([await at("rev-parse", "HEAD"), await at("branch", "--show-current")], [lead.start, ""]);
    assert.deepEqual([await g.git("branch", "--show-current"), readFileSync(join(g.repo, "draft.txt"), "utf8")], ["my-work", "mine\n"]);
    assert.equal((await g.cmd("report")).board.digest, "[digest] Top Verified SHAs: none yet");

    await g.cmd("baseline");
    await g.work("worker-opus", { paths: ["src/a"] });
    assert.equal(g.at("w1").vm.bootSha, lead.start);
    // Its history was delivered with the VM.
    assert.deepEqual((await g.read("w1")).map((m) => m.from), ["ada/parent"]);
    await g.build("w1", { "src/a/v": "2\n" });
    await g.cmd("integrate", { id: "w1" });
    assert.equal(b.pods.get("pilot-bo").candidateSha, await g.tip("t3-swarm-pilot/pilot-bo/candidate"));

    // A changed worktree stops new work, with the command that repairs it.
    await at("switch", "-q", "--detach", "origin/main").catch(() => at("switch", "-q", "--detach", g.at("w1").worker));
    assert.match(await g.fail("reserve", { role: "worker-astra", goal: "g", paths: ["src/b"], ttl: 30 }), /switch --detach/);
    await at("switch", "-q", "--detach", lead.start);
    await g.cmd("destroy", { id: "w1" });
    await g.cmd("stop");
    assert.deepEqual([g.s.phase, existsSync(own)], ["stopped-with-progress", false]);
    assert.match(await failure(joinAs("bo")), /cannot rejoin/);
    assert.ok(existsSync(join(g.repo, "draft.txt")));
  });

  test("two live pods share findings, inspect each other and keep the harness frozen", async (t) => {
    const { b, lead, hosts, open, join: joinAs, advance } = await party(t, { extra: { scope: ["src", "bench"] } });
    const g = hosts.bo;
    await open();
    await joinAs("bo");
    await g.cmd("baseline");
    await Promise.all([lead.work("worker-opus", { paths: ["src/a"] }), g.work("worker-opus", { paths: ["src/a", "src/b"] })]);
    await advance();
    const sha = await lead.commit("w1", { "src/a/v": "2\n" });
    await lead.board("w1", "post", "--kind", "checkpoint", "--sha", sha, "--body", "two is faster");
    await lead.board("w1", "post", "--kind", "warning", "--to", "parent", "--body", "only for ada");
    await lead.cmd("board-post", { kind: "directive", to: "w1", body: "only for ada's w1" });
    await lead.cmd("board-post", { kind: "directive", body: "[digest] round one" });
    await lead.cmd("sync-board");
    const pass = await g.cmd("sync-board");
    assert.deepEqual([pass.remote, pass.pushed, pass.errors], [2, 1, []]);
    assert.deepEqual(pass.alerts.map((a) => [a.kind, a.from]), [["directive", "ada/parent"]]);
    const inbox = await g.read("w1");
    assert.deepEqual(inbox.map((m) => [m.from, m.kind]).sort(), [["ada/parent", "directive"], ["ada/w1", "checkpoint"]]);
    const mark = inbox.find((m) => m.kind === "checkpoint");
    assert.deepEqual([mark.branch, mark.sha], ["t3-swarm-pilot/pilot/w1", sha]);

    // Diffed against the charter's start, on one fetched branch, and only with a commit.
    const stat = await g.board("w1", "inspect", mark.branch, sha);
    assert.match(stat, /src\/a\/v/);
    assert.doesNotMatch(stat, /later/);
    assert.match(await g.board("w1", "inspect", mark.branch, sha, "--patch"), /\+2/);
    await assert.rejects(g.board("w1", "inspect", mark.branch), /usage/);
    await assert.rejects(g.board("w1", "inspect", mark.branch, hex("9")), /not a commit/);
    for (const ref of ["t3-swarm-pilot/other/w1", "t3-swarm-pilot/pilot/start", "main", "t3-swarm-pilot/pilot-BO/w1"])
      await assert.rejects(g.board("w1", "inspect", ref, sha), /usage/, ref);

    // A guest may not touch an existing test. The attempt stays live for the repair.
    const cheat = await g.commit("w1", { "src/a/v": "3\n", "src/a/x.test.js": "3\n" });
    assert.match(await failure(g.give("w1", cheat)), /harness-changed[^]*src\/a\/x\.test\.js is a test/);
    const { state } = (await g.cmd("report")).attempts[0];
    assert.equal(state, "working");
    await g.build("w1", { "src/a/x.test.js": "1\n", "src/a/y.test.js": "new\n" });
    await g.cmd("integrate", { id: "w1" });

    // The round trip ends here: neither pod publishes what it imported.
    await lead.cmd("sync-board");
    await g.cmd("sync-board");
    const bodies = b.sent("pilot-bo").flatMap((p) => p.events).map((e) => e.data.body);
    assert.ok(!bodies.includes("two is faster") && !bodies.includes("[digest] round one"));
    assert.equal(b.groups.get("pilot").messages.length, 2);
    // The feed's failure never stops a pod's own board.
    b.feedFault = 500;
    const cut = await g.cmd("sync-board");
    assert.deepEqual([cut.syncedVms, cut.errors[0].code], [1, "feed"]);
  });

  test("only an ended Lead stops a guest, including after its last publish had failed", async (t) => {
    const { b, lead, hosts, open, join: joinAs } = await party(t, { guests: ["bo", "cy"] });
    const g = hosts.bo;
    await open();
    for (const [h, f] of Object.entries(hosts)) {
      await joinAs(h);
      await f.cmd("baseline");
      await f.work("worker-opus", { paths: ["src/a"] });
    }
    const steady = async (why) => {
      const out = await g.cmd("tick");
      assert.deepEqual([out.terminal, alive(g)], [false, true], why);
    };
    await lead.cmd("pause");
    assert.equal(b.pods.get("pilot").phase, "paused");
    await steady("paused");
    await lead.cmd("resume");
    await lead.cmd("blocked", { reason: "owner away" });
    await steady("blocked");
    await lead.cmd("resume");
    await steady("deciding");
    b.pods.get("pilot").phase = "final-qa";
    await steady("final-qa");
    b.feedFault = 502;
    await steady("board down");
    b.feedFault = undefined;

    // The Lead ends while the board refuses it. The guests see nothing yet.
    b.fault = (payload, events) => (events[0].data.pilotId === "pilot" ? 502 : undefined);
    await lead.cmd("stop", { reason: "done" });
    assert.equal(lead.s.phase, "cancelled");
    await steady("unpublished end");
    const all = () => lead.cmd("tick", {}, { id: "--all" });
    assert.deepEqual((await all()).swarms.map((x) => [x.id, x.ok, x.terminal]), [["pilot", true, true]]);
    await steady("still unpublished");
    b.fault = () => undefined;
    await all();
    assert.equal(b.pods.get("pilot").terminal, true);
    assert.deepEqual((await all()).swarms, []);

    // The relay tells the parent at once and leaves the teardown to tick.
    const pass = await g.cmd("relay", {}, { flags: ["--max-seconds", "5"] });
    assert.equal(pass.reason, "lead-ended");
    assert.match(pass.alerts.at(-1).summary, /Lead swarm ended as cancelled/);
    assert.ok(alive(g));
    assert.match((await g.read("w1")).at(-1).body, /Push final work now/);
    for (const f of Object.values(hosts)) {
      const out = await f.cmd("tick");
      assert.deepEqual([out.terminal, out.phase, out.attempts[0].vm.state], [true, "cancelled", "gone"]);
      assert.match(out.stopReason, /Lead swarm ended as cancelled/);
    }
    assert.equal((await g.cmd("board-read", {}, { flags: ["--alerts"] })).alerts.filter((a) => /ended/.test(a.summary)).length, 1);
  });

  test("a completed Lead also ends its guests", async (t) => {
    const { lead, hosts, open, join: joinAs } = await party(t);
    const g = hosts.bo;
    await open();
    await joinAs("bo");
    await g.cmd("baseline");
    await g.work("worker-opus", { paths: ["src/a"] });
    await lead.work("worker-opus", { paths: ["src/a"] });
    await lead.build("w1", { "src/a/v": "2\n" });
    await lead.cmd("integrate", { id: "w1" });
    await lead.cmd("destroy", { id: "w1" });
    const review = await lead.work("review");
    assert.equal(lead.s.phase, "final-qa");
    assert.equal((await g.cmd("tick")).terminal, false);
    await lead.give(review, undefined, { verdict: "pass", checks: ["seen"] });
    await lead.cmd("complete");
    // The start ref outlives the Lead, so a late guest can still finish its cleanup.
    assert.ok((await lead.refs()).includes("pilot/start"));
    assert.match(await failure(joinAs("bo", ["--skip-tick-check"])), /already ended as complete/);
    const out = await g.cmd("tick");
    assert.deepEqual([out.terminal, out.stopReason], [true, "the Lead swarm ended as complete"]);
  });

  test("a wave moves every pod onto a guest's verified leader, and the scored script stays frozen", async (t) => {
    const { lead, hosts, open, join: joinAs, advance } = await party(t, {
      extra: { topology: "competitive", objective: scored, scope: ["src", "bench"], verifyBaselineOnBoat: false },
    });
    const g = hosts.bo;
    await open();
    await joinAs("bo");
    await g.cmd("baseline");
    // The guest inherits verifyBaselineOnBoat from its own defaults.
    await g.cmd("reserve", { role: "worker-opus", goal: "g", ttl: 30 });
    await g.launch("w1");
    const win = async (f, id, files, score) => {
      const sha = await f.commit(id, files);
      writeFileSync(f.vm(id, "tmp", f.at(id).request, "r.json"), "{}");
      const { receipt } = await f.cmd("collect", { id, task: "task-" + id, keep: ["r.json"] });
      return f.give(id, sha, { score, protectedPass: true, proof: receipt });
    };
    mkdirSync(g.vm("w1", "tmp", g.at("w1").request), { recursive: true });
    assert.match(await failure(win(g, "w1", { "bench/score.mjs": 'console.log("1")\n' }, 1)), /bench\/score\.mjs is run by the objective/);
    await win(g, "w1", { "bench/score.mjs": bench["bench/score.mjs"], "src/a/v": "5\n" }, 12);
    await g.cmd("select", { winners: ["w1"], mode: "integrate", reason: "best" });
    await g.cmd("integrate", { id: "w1" });
    await g.cmd("destroy", { id: "w1" });
    const best = g.s.candidate;
    await advance();

    const wave = (f, ...flags) => f.cmd("wave-rebase", {}, { flags });
    assert.match(await failure(wave(g, "--sha", best)), /has not published a wave/);
    assert.match(await failure(wave(lead, "--sha", hex("9"))), /not a verified candidate/);
    assert.match(await failure(wave(lead, "--sha", lead.start)), /land a verified candidate/);
    const { pods } = await lead.cmd("board-read", {}, { flags: ["--pods"] });
    assert.deepEqual(pods.map((p) => [p.podId, p.bestScore, p.candidateSha]), [["pilot", undefined, undefined], ["pilot-bo", 12, best]]);
    const out = await wave(lead, "--sha", best);
    assert.deepEqual([out.candidate, out.wave.wave, out.best.score], [best, 1, 12]);
    assert.match(out.hints.join(), /wave-1/);
    assert.deepEqual(await Promise.all(["wave-1", "start", "candidate"].map((r) => lead.tip("t3-swarm-pilot/pilot/" + r))), [best, lead.start, best]);
    // Repeating it is harmless, and a published wave never moves.
    assert.equal((await wave(lead, "--sha", best)).revision, out.revision);
    assert.match(await failure(wave(lead, "--sha", lead.start, "--wave", "1")), /already at/);
    await wave(g, "--sha", best);
    assert.equal(g.s.card.waveRef, "t3-swarm-pilot/pilot/wave-1");

    // The next workers boot from the wave, and their work lands through the same Refinery.
    await lead.work("worker-opus");
    assert.deepEqual([lead.at("w1").vm.bootRef, lead.at("w1").base], ["t3-swarm-pilot/pilot/wave-1", best]);
    mkdirSync(lead.vm("w1", "tmp", lead.at("w1").request), { recursive: true });
    await win(lead, "w1", { "src/b/v": "6\n" }, 9);
    await lead.cmd("select", { winners: ["w1"], mode: "integrate", reason: "best" });
    await lead.cmd("integrate", { id: "w1" });
    assert.equal(lead.s.best.score, 9);
    assert.ok(!(await g.refs()).some((r) => r.includes("pre-wave")));
    // Meanwhile the guest landed something else on wave 1. Moving to wave 2 keeps that line under its own ref.
    await g.work("worker-opus");
    mkdirSync(g.vm("w2", "tmp", g.at("w2").request), { recursive: true });
    await win(g, "w2", { "src/a/v": "7\n" }, 11);
    await g.cmd("select", { winners: ["w2"], mode: "integrate", reason: "best" });
    await g.cmd("integrate", { id: "w2" });
    const line = g.s.candidate;
    await wave(lead, "--sha", lead.s.candidate);
    const next = await wave(g, "--sha", lead.s.candidate, "--wave", "2");
    assert.deepEqual([next.candidate, next.wave.wave, next.best.score], [lead.s.candidate, 2, 9]);
    assert.equal(await g.tip("t3-swarm-pilot/pilot-bo/pre-wave-2"), line);
    // Refinery accepts the moved candidate, so the next landing works.
    await g.cmd("destroy", { id: "w2" });
    await g.work("worker-astra");
    assert.equal(g.at("w3").vm.bootSha, lead.s.candidate);
    mkdirSync(g.vm("w3", "tmp", g.at("w3").request), { recursive: true });
    await win(g, "w3", { "src/a/v": "8\n" }, 7);
    await g.cmd("select", { winners: ["w3"], mode: "integrate", reason: "best" });
    await g.cmd("integrate", { id: "w3" });
    assert.equal(g.s.best.score, 7);
  });
});

test("the VM command only learns about other pods in a group", () => {
  const a = { id: "w1", vm: { started: 0, ttl: 60 }, role: "worker-opus", base: start };
  const s = (group) => ({ ...claim({ ...card, topology: "competitive" }, "p", 0, undefined, group), attempts: [a] });
  assert.ok(!boardCli(s({}), a).includes('"podBranch"'));
  assert.ok(boardCli(s(groupOf("lead")), a).includes('"podBranch"'));
});
