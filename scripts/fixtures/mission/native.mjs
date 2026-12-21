import test from "node:test";
import assert from "node:assert/strict";
import { Store, claim, transition, budget, snapshot } from "../../lib/thread-mission.mjs";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
const base = "a".repeat(40),
  worker = "b".repeat(40),
  best = "c".repeat(40);
const card = {
  id: "pilot",
  start: base,
  projectId: "game",
  goal: "test",
  exclusions: "no publish",
  scope: ["games"],
  criteria: ["works"],
  repo: "natedog23z/game-lab",
  branch: "main",
  policy: "supervised-candidate",
  deadline: new Date(7200000).toISOString(),
  minutes: 69,
  creates: 3,
  parallel: 2,
  attempts: 10,
};
function fixture(extra = {}) {
  let s = claim({ ...card, ...extra }, "owner", 0);
  const act = (op, data = {}, now = 0) => {
    const next = structuredClone(s);
    transition(next, op, data, now);
    Object.assign(s, next);
    return s.attempts.at(-1);
  };
  act("baseline");
  function start(role, opts = {}) {
    const a = act("reserve", { role, paths: ["games/x"], goal: "goal", ttl: 5, ...opts });
    const id = a.id;
    if (a.vm)
      act("linked", { id, sandbox: a.vm.sandbox ?? "vm" + id, environment: "env", project: "project" });
    act("dispatch", { id });
    act("bind", { id, request: a.request, task: "task" + id, child: "child" + id });
    return { id, task: "task" + id, base: a.base, proof: "local bundle", model: a.model, effort: a.effort };
  }
  return { s, act, start };
}
test("persist a single claim, fence stale owners and survive an interrupted create", () => {
  const dir = mkdtempSync(join(tmpdir(), "native-"));
  try {
    const path = join(dir, "db");
    const db = new Store(path),
      other = new Store(path);
    const { s, act } = fixture();
    act("reserve", { role: "code", goal: "goal", paths: ["games/x"], ttl: 10 });
    const record = db.write("pilot", "owner", {}, () => s);
    assert.throws(() => other.write("pilot", "duplicate", record, () => s));
    assert.throws(() => other.write("second", "owner", {}, () => s), /active/);
    assert.throws(() => other.write("pilot", "owner", { ...record, revision: 0 }, () => s));
    db.db.close();
    assert.equal(budget(other.get("pilot")).reserved, 10);
    assert.throws(() =>
      other.write("pilot", "owner", record, (v) => {
        transition(v, "reserve", {}, 0);
        return v;
      }),
    );
    assert.deepEqual(other.get("pilot"), record);
    assert.equal(other.db.prepare("SELECT count(*) n FROM native_events").get().n, 1);
    other.db.close();
  } finally {
    rmSync(dir, { recursive: true });
  }
});
test("HC1 serialize 50 and 40 minute grants with 69 left", () => {
  const { s, act, start } = fixture();
  const a = start("code", { ttl: 50 });
  const next = { role: "code", goal: "test", paths: ["games/y"], ttl: 40 };
  assert.throws(() => act("reserve", next), /minutes/);
  act("fail", { ...a, settled: true, reason: "done" });
  act("destroy", a);
  assert.equal(budget(s).reserved, 50);
  act("settle", a, 1000000);
  act("reserve", next);
  assert.equal(budget(s).reserved, 40);
  assert.equal(budget(s).creates, 2);
});
test("code, hill, independent review, repair and re-review", () => {
  const { act, s, start } = fixture();
  function land(x, sha, trials) {
    act("return", { ...x, worker, trials });
    act("destroy", x);
    act("settle", x);
    act("integrate", x);
    act("landed", { ...x, sha });
    assert.throws(() => act("landed", { ...x, sha: base }));
    assert.equal(s.candidate, sha);
  }
  const x = start("code");
  assert.equal(x.model, "claude-opus-5-5");
  assert.throws(() => act("return", { ...x, model: "wrong", worker }));
  assert.throws(() => act("reserve", { role: "code", paths: ["games/x/y"], goal: "collision", ttl: 5 }));
  land(x, best);
  const h = start("hill", { objective: "camera", baseline: 1 });
  assert.equal(h.effort, "persistent");
  land(h, "d".repeat(40), [{ score: 2, protectedPass: true, proof: "capture", sha: worker }]);
  act("return", { ...start("qa"), checks: ["gap"], verdict: "fail" });
  assert.throws(() => act("complete"));
  land(start("code"), "e".repeat(40));
  assert.throws(() => act("complete"));
  act("return", { ...start("qa"), checks: ["pass"], verdict: "pass" });
  act("complete");
  assert.equal(snapshot(s).outcome, "complete");
});
test("integration records only literal contract paths inside the attempt scope", () => {
  const { act, start } = fixture();
  const a = start("code");
  act("return", { ...a, worker });
  const invalid = [null, "games/x", [""], ["games/x/"], ["games/x/*.ts"], ["games/x/../other.test.ts"], ["games/xy/session.test.ts"]];
  for (const testContractChanges of invalid) {
    assert.throws(() => act("integrate", { id: a.id, testContractChanges }), /testContractChanges/);
  }
  const empty = fixture();
  const b = empty.start("code");
  empty.act("return", { ...b, worker });
  assert.equal(empty.act("integrate", { id: b.id, testContractChanges: [] }).testContractChanges, undefined);
  const testContractChanges = ["games/x/session.test.ts"];
  assert.deepEqual(act("integrate", { id: a.id, testContractChanges }).testContractChanges, testContractChanges);
});
test("stalls persist across children and stop overrides late reports", () => {
  const { act, start, s } = fixture();
  const opts = { objective: "score", baseline: 5 };
  for (let i = 0; i < 2; i++) {
    const x = start("hill", opts);
    act("return", { ...x, trials: [{ score: 6, protectedPass: false, proof: "regression" }] });
    act("destroy", x);
    act("settle", x);
  }
  assert.throws(() => start("hill", opts), /stalled/);
  const a = start("code");
  act("stop");
  assert.throws(() => act("return", { ...a, worker }));
  act("destroy", a);
  act("settle", a);
  assert.equal(s.phase, "cleanup-pending");
  act("fail", { ...a, settled: true, reason: "cancelled" });
  assert.equal(s.phase, "cancelled");
});
test("HC2 replace a failed worker from the checkpoint after cleanup", () => {
  const { act, start, s } = fixture({ minutes: 6 });
  const a = start("code");
  act("fail", { ...a, settled: true, reason: "missing capture" });
  const opts = { role: "code", goal: "capture", paths: ["games/y"], ttl: 5 };
  act("destroy", a);
  assert.throws(() => act("reserve", opts));
  act("settle", a);
  const fresh = act("reserve", opts);
  assert.equal(fresh.base, s.candidate);
  assert.equal(budget(s).creates, 2);
});
test("quiet parent wakes once, pause and expiry prevent dispatch", () => {
  const { act, s } = fixture();
  act("wake");
  assert.throws(() => act("wake"));
  act("takeover", { parent: "other" });
  assert.equal(s.generation, 2);
  act("pause");
  assert.throws(() => act("reserve", { role: "qa", goal: "review" }));
  act("resume");
  const a = act("reserve", { role: "qa", goal: "review" });
  assert.throws(() => act("wake"));
  act("expire", {}, 7200000);
  assert.throws(() => act("dispatch", a));
  act("fail", { ...a, reason: "deadline" });
  assert.equal(s.phase, "incomplete");
});

import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";

// A real local bare origin, the real CLI and Refinery, and fake t3 and Boat commands.
// Boat inventory comes from inventory.json. Presence of the linked file is a connected environment.
function cliFixture(t) {
  const home = mkdtempSync(join(tmpdir(), "native-cli-"));
  const repo = join(home, "Projects/game-lab");
  const remote = join(home, "origin.git");
  const env = {
    HOME: home,
    PATH: home + ":" + process.env.PATH,
    T3CODE_THREAD_ID: "parent",
    GIT_ALLOW_PROTOCOL: "file",
    GIT_AUTHOR_NAME: "Fixture",
    GIT_AUTHOR_EMAIL: "test@example.com",
    GIT_COMMITTER_NAME: "Fixture",
    GIT_COMMITTER_EMAIL: "test@example.com",
  };
  const script = join(import.meta.dirname, "../../thread-mission.mjs");
  mkdirSync(repo, { recursive: true });
  mkdirSync(join(home, "t3boat-run"));
  const write = (p, text) => writeFileSync(join(home, p), text, { mode: 0o700 });
  const git = (...args) =>
    execFileSync("git", args, { env, cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  let s;
  function cmd(op, fields = {}, extra = {}, id = "pilot") {
    const input = JSON.stringify({ revision: s?.revision, generation: s?.generation, ...fields });
    s = JSON.parse(
      execFileSync(process.execPath, [script, op, id], {
        env: { ...env, ...extra }, cwd: repo, input, encoding: "utf8", stdio: "pipe",
      }),
    );
    return s;
  }
  t.after(() => rmSync(home, { recursive: true }));
  const realGit = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
  write(
    "git",
    `#!/bin/sh
if [ "$3 $4" = "remote get-url" ]; then echo https://github.com/natedog23z/game-lab.git; exit; fi
exec "${realGit}" "$@"
`,
  );
  write(
    "t3",
    `#!/bin/sh
case "$1 $2" in
"thread show") echo '{"thread":{"projectId":"game"}}';;
"thread configure") echo '{"instanceId":"codex","model":"gpt-6.3-astra","options":{"reasoningEffort":"persistent"}}';;
"environment list") if test -f "$HOME/linked"; then echo '[{"environmentId":"env"}]'; else echo '[]'; fi;;
*) echo '[]';;
esac`,
  );
  write(
    "t3boat-run/run-mcp.sh",
    `#!/bin/sh
case "$1" in
create) touch "$HOME/linked"
node -e 'console.log(JSON.stringify({repo:"natedog23z/game-lab",ref:process.argv[1],expectedSha:process.argv[2],headSha:process.argv[2],phase:"ready",projectId:"p",environmentId:"env",sandboxId:"s"+process.pid,ttlMinutes:5,maxTtlMinutes:5,createdAt:new Date(),expiresAt:new Date(Date.now()+300000)}))' "$5" "$7";;
exec) node -e 'console.log(JSON.stringify({exitCode:0,stdout:process.argv[1]}))' "$(git ls-remote origin refs/heads/t3-thread/pilot/candidate | cut -f1)";;
destroy) echo "$2" >> "$HOME/destroyed"; rm "$HOME/linked"; echo '{}';;
list) if test -f "$HOME/inventory.json"; then cat "$HOME/inventory.json"; else echo '{"sandboxes":[],"untracked":[]}'; fi;;
*) exit 1;;
esac`,
  );
  git("init", "-b", "main");
  git("init", "--bare", remote);
  git("remote", "add", "origin", remote);
  mkdirSync(join(repo, "games"));
  writeFileSync(join(repo, "games/x"), "one");
  writeFileSync(
    join(repo, "package.json"),
    JSON.stringify({ name: "fixture", version: "1.0.0", scripts: { check: "node --test", build: "exit 0" } }),
  );
  writeFileSync(join(repo, "package-lock.json"), JSON.stringify({ lockfileVersion: 3, packages: {} }));
  git("add", ".");
  git("commit", "-m", "initial");
  git("commit", "--allow-empty", "-m", "start");
  git("push", "-u", "origin", "main");
  const start = git("rev-parse", "HEAD");
  const launch = { card: { ...card, start, deadline: new Date(Date.now() + 3600000).toISOString() } };
  const reserve = { role: "code", goal: "fix", paths: ["games"], ttl: 5 };
  // Reserve and bind one worker, leaving it working on a live VM.
  function work(fields = reserve) {
    cmd("reserve", fields);
    const { id, request, vm } = s.attempts.at(-1);
    cmd("dispatch", { id });
    cmd("bind", { id, task: "task" + id, child: "child" + id, request });
    return { id, sandbox: vm?.sandbox };
  }
  // Commit files on the worker branch and hand the exact commit back.
  function handback(id, files, { push = true } = {}) {
    const { branch, base, task, model, effort } = s.attempts.find((a) => a.id === id);
    const exists = git("branch", "--list", branch);
    git("switch", ...(exists ? [branch] : ["-c", branch, base]));
    for (const [name, text] of Object.entries(files)) writeFileSync(join(repo, name), text);
    git("add", "games");
    git("commit", "--allow-empty", "-m", id);
    if (push) git("push", "origin", branch);
    const worker = git("rev-parse", "HEAD");
    git("switch", "main");
    cmd("return", { id, worker, proof: "receipt", task, model, effort, base });
    return worker;
  }
  // Rewrite the stored record to simulate elapsed time without waiting for it.
  function rewind(fn) {
    const db = new Store(join(home, ".local/state/t3-thread-missions/missions.db"));
    const record = db.get("pilot");
    fn(record);
    db.db.prepare("UPDATE missions SET record=? WHERE id='pilot'").run(JSON.stringify(record));
    db.db.close();
  }
  const inventory = (list) => writeFileSync(join(home, "inventory.json"), JSON.stringify(list));
  const failure = (fn) => {
    try {
      fn();
    } catch (e) {
      return e.stderr;
    }
    assert.fail("command should fail");
  };
  return {
    home, env, repo, script, git, start, launch, reserve, cmd, work, handback, rewind, inventory, failure,
    get s() { return s; },
    originTip: (ref) => git("ls-remote", "origin", "refs/heads/" + ref).split(/\s/)[0],
  };
}

test("CLI rejects a wrong checkout, unpushed work and undeclared test changes, then lands a declared refinement", (t) => {
  const f = cliFixture(t);
  const { env, repo, script, git, start, launch, reserve, cmd, failure } = f;
  const old = git("rev-parse", "HEAD^");
  function rejectsCheckout(op, fields, branch, sha) {
    assert.throws(() => cmd(op, fields), (e) => {
      assert.ok(e.stderr.includes(`${branch} at ${sha}, expected main at ${start}`));
      assert.ok(e.stderr.includes("git -C ~/Projects/game-lab switch main && git -C ~/Projects/game-lab pull --ff-only"));
      return true;
    });
  }
  git("switch", "-c", "feature");
  rejectsCheckout("claim", launch, "feature", start);
  git("switch", "main");
  cmd("claim", launch);
  git("reset", "--soft", old);
  rejectsCheckout("baseline", {}, "main", old);
  git("pull", "--ff-only");
  cmd("baseline");
  git("switch", "--detach", start);
  rejectsCheckout("reserve", reserve, "detached HEAD", start);
  git("switch", "main");

  const file = "games/session.test.cjs";
  const slice = (value) => ({
    "games/x": value,
    [file]: `require("node:assert/strict").equal(require("node:fs").readFileSync("games/x", "utf8"), "${value}");\n`,
  });
  const a1 = f.work().id;
  assert.match(failure(() => f.handback(a1, slice("two"), { push: false })), /no commit on origin.*Push it/);
  cmd("report");
  assert.equal(f.s.attempts[0].state, "working");
  f.handback(a1, slice("two"));
  // Integrate first, then destroy.
  cmd("integrate", { id: a1 });
  cmd("destroy", { id: a1 });
  const first = f.s.candidate;
  assert.equal(git("show", first + ":games/x"), "two");

  const a2 = f.work().id;
  f.handback(a2, slice("three"));
  assert.throws(() => cmd("integrate", { id: a2, testContractChanges: ["games"] }), /exact files/);
  const error = failure(() => cmd("integrate", { id: a2 }));
  assert.match(error, /test-integrity-reject \(base-test-replay-failed\)/);
  assert.ok(error.includes("files: " + file) && error.includes("failing command: npm ci"), error);
  cmd("report");
  const rejected = f.s.attempts[1];
  assert.equal(rejected.state, "returned");
  assert.equal(rejected.lastReject.violations[0].code, "base-test-replay-failed");
  assert.deepEqual(rejected.lastReject.files, [file]);
  assert.ok(JSON.stringify(rejected.lastReject).length < 10000);
  assert.equal(f.s.candidate, first);
  assert.equal(f.originTip(f.s.ref), first);
  // Replay is only for an unresolved integration, and never adds an exemption.
  const change = { id: a2, testContractChanges: [file] };
  assert.match(failure(() => cmd("replay", change)), /nothing to replay.*test-integrity-reject/);
  cmd("integrate", change);
  assert.deepEqual(f.s.attempts[1].testContractChanges, [file]);
  assert.equal(f.s.attempts[1].state, "integrated");
  assert.equal(f.s.attempts[1].lastReject, undefined);
  cmd("destroy", { id: a2 });
  const summary = JSON.parse(
    execFileSync(process.execPath, [script, "report", "pilot", "--compact"], { env, cwd: repo, encoding: "utf8" }),
  );
  assert.equal(summary.candidate, f.s.candidate);
  assert.equal(summary.attempts[0].proof, undefined);
  assert.equal(summary.card, undefined);
  assert.equal(git("show", f.s.candidate + ":games/x"), "three");
  assert.equal(f.originTip("main"), start);
  assert.equal(f.s.budget.reserved, 0);
});

test("a policy rejection is repaired by the same worker on its live VM", (t) => {
  const f = cliFixture(t);
  f.cmd("claim", f.launch);
  f.cmd("baseline");
  const { id } = f.work();
  f.handback(id, { "games/x": "two  \n" });
  const error = f.failure(() => f.cmd("integrate", { id }));
  assert.match(error, /policy-reject \(diff-check\)[\s\S]*games\/x:1: trailing whitespace/);
  f.cmd("report");
  assert.equal(f.s.attempts[0].state, "returned");
  assert.equal(f.s.attempts[0].lastReject.verdict, "policy-reject");
  assert.match(f.s.attempts[0].lastReject.violations[0].detail, /trailing whitespace/);
  const fixed = f.handback(id, { "games/x": "two\n" });
  assert.equal(f.s.attempts[0].worker, fixed);
  assert.equal(f.s.attempts[0].lastReject, undefined);
  f.cmd("integrate", { id });
  assert.equal(f.git("show", f.s.candidate + ":games/x"), "two");
  f.cmd("destroy", { id });
  assert.equal(f.s.budget.creates, 1);
});

test("operator abandon exits a dead parent's Mission, keeps the verified candidate and frees the pilot", (t) => {
  const f = cliFixture(t);
  f.cmd("claim", f.launch);
  f.cmd("baseline");
  const { id } = f.work();
  f.handback(id, { "games/x": "two\n" });
  f.cmd("integrate", { id });
  f.cmd("destroy", { id });
  const saved = f.s.candidate;
  const { sandbox } = f.work();
  const other = { T3CODE_THREAD_ID: "" };
  const confirm = { confirmedOperator: true, reason: "parent thread deleted" };
  assert.match(f.failure(() => f.cmd("abandon", { reason: "no confirmation" }, other)), /confirmedOperator/);
  assert.match(f.failure(() => f.cmd("abandon", { confirmedOperator: true }, other)), /invalid input/);
  assert.match(f.failure(() => f.cmd("pause", confirm, other)), /stale owner/);
  assert.equal(f.cmd("report").phase, "running");
  // The provider still lists this VM, so cleanup stays pending and a repeat finishes it.
  f.inventory({ sandboxes: [{ sandboxId: sandbox }], untracked: [] });
  assert.match(f.failure(() => f.cmd("abandon", confirm, other)), /cleanup unresolved a2[\s\S]*repeat abandon/);
  assert.equal(f.cmd("report").phase, "cleanup-pending");
  f.inventory({ sandboxes: [], untracked: ["unrelated-machine"] });
  f.cmd("abandon", { ...confirm, revision: 0, generation: 0 }, other);
  assert.ok(readFileSync(join(f.home, "destroyed"), "utf8").includes(sandbox));
  assert.deepEqual([f.s.phase, f.s.terminal, f.s.candidate], ["stopped-with-progress", true, saved]);
  assert.deepEqual(f.s.attempts.map((a) => a.state), ["integrated", "failed"]);
  assert.equal(f.s.budget.reserved, 0);
  assert.equal(f.cmd("abandon", confirm, other).terminal, true);
  f.cmd("claim", { card: { ...f.launch.card, id: "next" } }, { T3CODE_THREAD_ID: "fresh" }, "next");
  assert.equal(f.s.phase, "deciding");
});

test("operator abandon records a landing left mid-integration and resolves a create without a receipt", (t) => {
  const f = cliFixture(t);
  f.cmd("claim", f.launch);
  f.cmd("baseline");
  const { id } = f.work();
  f.handback(id, { "games/x": "two\n" });
  f.cmd("integrate", { id });
  const saved = f.s.candidate;
  // The parent died after the push but before recording it, with another create unacknowledged.
  const started = Date.now();
  f.rewind((r) => {
    const a = r.attempts[0];
    Object.assign(a, { state: "integrating", landed: undefined });
    r.candidate = a.expected;
    r.attempts.push({ ...a, id: "a2", state: "allocating", vm: { ttl: 5, state: "creating", started, bootRef: "main" } });
  });
  const confirm = { confirmedOperator: true, reason: "parent died" };
  const orphan = { sandboxId: "orphan", repo: card.repo, ref: "main", createdAt: new Date(started + 1000) };
  f.inventory({ sandboxes: [orphan], untracked: [] });
  assert.match(f.failure(() => f.cmd("abandon", confirm)), /possible orphan VM.*orphan/);
  f.inventory({ sandboxes: [], untracked: ["unknown"] });
  assert.match(f.failure(() => f.cmd("abandon", confirm)), /possible orphan VM.*unknown/);
  // Past the TTL and create timeout an untracked VM cannot be this one still running.
  f.rewind((r) => (r.attempts[1].vm.started -= 21 * 60000));
  f.cmd("abandon", confirm);
  assert.deepEqual([f.s.phase, f.s.candidate], ["stopped-with-progress", saved]);
  assert.deepEqual(f.s.attempts.map((a) => a.state), ["integrated", "failed"]);
  assert.equal(f.s.attempts[1].vm.charged, 5);
});

test("operator takeover replaces a dead parent and leaves live work only settleable", (t) => {
  const f = cliFixture(t);
  f.cmd("claim", f.launch);
  f.cmd("baseline");
  const { id } = f.work();
  const next = { T3CODE_THREAD_ID: "second" };
  assert.throws(() => f.cmd("takeover", { parent: "second" }, next), /stale owner/);
  assert.throws(() => f.cmd("takeover", { parent: "second" }), /invalid input/);
  f.cmd("takeover", { parent: "second", confirmedOperator: true }, next);
  assert.deepEqual([f.s.parent, f.s.generation], ["second", 2]);
  assert.throws(() => f.cmd("pause"), /stale owner/);
  f.cmd("fail", { id, task: "task" + id, settled: true, reason: "old parent died" }, next);
  f.cmd("destroy", { id }, next);
  f.cmd("reserve", f.reserve, next);
  assert.equal(f.s.attempts.at(-1).generation, 2);
});

test("tick after the deadline ends a dead parent's working Boat attempt once its own VM is gone", (t) => {
  const f = cliFixture(t);
  f.cmd("claim", f.launch);
  f.cmd("baseline");
  const { sandbox } = f.work();
  f.rewind((r) => (r.card.deadline = new Date(Date.now() - 1000).toISOString()));
  const dead = { T3CODE_THREAD_ID: "" };
  // Tracked or untracked, this VM must be absent. Unrelated inventory does not matter.
  for (const list of [
    { sandboxes: [{ sandboxId: sandbox }], untracked: [] },
    { sandboxes: [], untracked: [sandbox] },
    { sandboxes: [], untracked: [{ id: sandbox }] },
  ]) {
    f.inventory(list);
    f.cmd("tick", {}, dead);
    assert.deepEqual([f.s.phase, f.s.attempts[0].state], ["cleanup-pending", "working"]);
  }
  f.inventory({ sandboxes: [{ sandboxId: "other" }], untracked: ["elsewhere"] });
  f.cmd("tick", {}, dead);
  assert.deepEqual([f.s.phase, f.s.terminal, f.s.attempts[0].state], ["incomplete", true, "failed"]);
});

test("a rejected integration returns to the worker, and each integrate restates its exemptions", () => {
  const { act, start } = fixture();
  const a = start("code");
  const reject = { verdict: "policy-reject", violations: [{ code: "diff-check" }] };
  act("return", { ...a, worker });
  assert.throws(() => act("reject", { ...a, reject }));
  act("integrate", { ...a, testContractChanges: ["games/x/old.test.ts"] });
  assert.deepEqual(act("reject", { ...a, reject }).lastReject, reject);
  assert.throws(() => act("return", { ...a, worker: undefined }));
  const fixed = act("return", { ...a, worker: best, proof: "fixed" });
  assert.deepEqual([fixed.state, fixed.worker, fixed.proof, fixed.lastReject], ["returned", best, "fixed", undefined]);
  assert.equal(act("integrate", a).testContractChanges, undefined);
  act("reject", { ...a, reject });
  act("destroy", a);
  act("settle", a);
  // Without the VM the same commit can be retried, but not replaced.
  assert.throws(() => act("return", { ...a, worker }));
  act("integrate", a);
  assert.equal(act("landed", { ...a, sha: worker }).lastReject, undefined);
});

test("a hill repair rescores the fixed commit without counting the rejected one", () => {
  const { act, start, s } = fixture();
  const a = start("hill", { objective: "camera", baseline: 1 });
  const trial = (sha) => [{ score: 2, protectedPass: true, proof: "capture", sha }];
  act("return", { ...a, worker, trials: trial(worker) });
  act("integrate", a);
  act("reject", { ...a, reject: { verdict: "policy-reject" } });
  assert.throws(() => act("return", { ...a, worker: best, trials: trial(worker) }), /best protected/);
  act("return", { ...a, worker: best, trials: trial(best) });
  act("integrate", a);
  act("landed", { ...a, sha: worker });
  assert.deepEqual(s.scores.camera, { best: 2, stalls: 0 });
});

test("paused or blocked work can return and settle while new effects stay blocked", () => {
  for (const hold of ["pause", "blocked"]) {
    const { act, start, s } = fixture();
    const a = start("code");
    act(hold);
    act("return", { ...a, worker });
    assert.equal(s.attempts[0].state, "returned");
    act("destroy", a);
    act("settle", a);
    assert.throws(() => act("reserve", { role: "code", goal: "more", paths: ["games/y"], ttl: 5 }));
    assert.throws(() => act("integrate", a));
    assert.throws(() => act("complete"));
    act("resume");
    act("integrate", a);
  }
  const { act, start } = fixture();
  const a = start("code");
  act("pause");
  assert.throws(() => act("return", { ...a, worker }, 7200000));
});

test("a VM confirmed gone long after expiry is charged at most its TTL", () => {
  const { act, start, s } = fixture();
  const a = start("code");
  act("fail", { ...a, settled: true, reason: "done" });
  act("destroy", a);
  act("settle", a, 6000000);
  assert.equal(s.attempts[0].vm.charged, 5);
  assert.equal(budget(s).used, 5);
});

test("after a stop, live work fails without a parent only once its VM is gone or an operator abandons", () => {
  const { act, start, s } = fixture();
  const a = start("code");
  const reason = "parent died";
  assert.throws(() => act("fail", { id: a.id, reason }));
  act("stop");
  assert.throws(() => act("fail", { id: a.id, reason }));
  act("destroy", a);
  act("settle", a);
  act("fail", { id: a.id, reason });
  assert.equal(s.phase, "cancelled");

  const mini = fixture();
  const q = mini.start("qa");
  mini.act("expire", {}, 7200000);
  assert.throws(() => mini.act("fail", { id: q.id, reason }));
  assert.throws(() => mini.act("abandon", { reason }));
  mini.act("abandon", { confirmedOperator: true, reason });
  mini.act("fail", { id: q.id, reason });
  assert.equal(mini.s.phase, "cancelled");
  assert.equal(mini.s.abandoned.stop, "incomplete");
});

test("a retained integration survives stop or expiry without falsely passing QA", () => {
  for (const op of ["stop", "expire"]) {
    const { s, start, act } = fixture();
    const a = start("code");
    act("return", { ...a, worker });
    act("integrate", a);
    act("landed", { ...a, sha: best });
    act(op, {}, 7200000);
    assert.equal(s.phase, "cleanup-pending");
    act("destroy", a);
    act("settle", a);
    assert.equal(snapshot(s).outcome, "stopped-with-progress");
    assert.equal(snapshot(s).workflowStatus, "stopped");
    assert.equal(snapshot(s).missionSha, best);
    assert.equal(s.terminal, true);
  }
});

import { checkoutCommand, prepareCheckout } from "../../lib/mission-checkout.mjs";
import { collect, pruneCaptures } from "../../lib/mission-evidence.mjs";
import { existsSync, readFileSync, symlinkSync, utimesSync } from "node:fs";
import { createHash } from "node:crypto";
test("partial clone checkout pins the candidate, provisions Chrome when available and rejects ref drift", () => {
  const root = mkdtempSync(join(tmpdir(), "mission-git-"));
  try {
    const source = join(root, "origin"),
      clone = join(root, "clone");
    const env = { HOME: root, PATH: process.env.PATH, GIT_ALLOW_PROTOCOL: "file", GIT_CONFIG_NOSYSTEM: "1" };
    const run = (cwd, ...args) =>
      execFileSync("git", args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
    const git = (...args) => run(source, ...args);
    run(root, "init", "-b", "main", source);
    git("config", "user.name", "Fixture");
    git("config", "user.email", "test@example.com");
    git("config", "uploadpack.allowFilter", "true");
    git("config", "uploadpack.allowAnySHA1InWant", "true");
    writeFileSync(join(source, "scene"), "baseline");
    git("add", ".");
    git("commit", "-m", "base");
    const s = { ref: "t3-thread/pilot/candidate", card: { start: git("rev-parse", "HEAD") } };
    git("switch", "-c", s.ref);
    writeFileSync(join(source, "scene"), "checkpoint");
    git("commit", "-am", "candidate");
    const a = { base: git("rev-parse", "HEAD"), vm: { sandbox: "fixture" } };
    const blob = git("rev-parse", "HEAD:scene");
    git("switch", "main");
    run(root, "clone", "--filter=blob:none", "file://" + source, clone);
    assert.ok(run(clone, "rev-list", "--objects", "--missing=print", "--all").includes("?" + blob));
    const chrome = join(root, "google-chrome");
    const wrapper = join(root, "egl/chrome");
    const boat = (_, id, cmd) => {
      assert.equal(id, "fixture");
      const local = cmd
        .replace("cd /home/user/game-lab", ":")
        .replaceAll("/usr/bin/google-chrome", `"${chrome}"`)
        .replaceAll("/tmp/egl", `"${root}/egl"`)
        .replaceAll("https://github.com/natedog23z/game-lab.git", '"file://' + source + '"');
      const r = spawnSync("sh", ["-c", local], { cwd: clone, env, encoding: "utf8" });
      if (r.status === 0) assert.equal(r.stdout, a.base + "\n");
      return { exitCode: r.status, stdout: r.stdout };
    };
    prepareCheckout(s, a, boat);
    assert.ok(!existsSync(wrapper));
    writeFileSync(chrome, '#!/bin/sh\nprintf "%s\\n" "$@"\n', { mode: 0o700 });
    writeFileSync(join(root, "egl"), "blocked");
    assert.throws(() => prepareCheckout(s, a, boat), /Chrome EGL wrapper setup failed/);
    rmSync(join(root, "egl"));
    prepareCheckout(s, a, boat);
    const args = ["--use-angle=swiftshader", "argument with spaces"];
    assert.deepEqual(execFileSync(wrapper, args, { encoding: "utf8" }).trim().split("\n"), [
      ...args, "--no-sandbox", "--disable-dev-shm-usage", "--ignore-gpu-blocklist",
      "--use-gl=angle", "--use-angle=gl-egl", "--disable-gpu-compositing",
    ]);
    assert.equal(readFileSync(join(clone, "scene"), "utf8"), "checkpoint");
    assert.equal(run(clone, "rev-parse", "main"), s.card.start);
    prepareCheckout(s, a, boat);
    run(clone, "update-ref", "refs/remotes/origin/" + s.ref, s.card.start);
    assert.throws(() => prepareCheckout(s, a, boat));
    assert.throws(() => checkoutCommand({ ...s, ref: "bad; exit" }, a));
    assert.throws(
      () => prepareCheckout(s, a, () => ({ exitCode: 0, stdout: s.card.start })),
      /cannot verify/,
    );
  } finally {
    rmSync(root, { recursive: true });
  }
});

test("413 salvage transfers bounded chunks, rejects corruption and emits a receipt without payload", () => {
  const dir = mkdtempSync(join(tmpdir(), "mission-413-"));
  try {
    const { s, start, act } = fixture();
    const x = start("hill", { objective: "camera", baseline: 1 });
    const a = s.attempts[0];
    const data = Buffer.alloc(350000, 17);
    const sha = createHash("sha256").update(data).digest("hex");
    const request = { ...x, keep: ["swing.png"] };
    let chunks = 0;
    function boat(cmd, id, line) {
      assert.equal(cmd, "exec");
      assert.equal(id, a.vm.sandbox);
      if (line.includes("wc -c")) return { exitCode: 0, stdout: data.length + "\n" + sha + "  swing.png" };
      const [, offset, n] = line.match(/skip=(\d+) count=(\d+)/);
      assert.ok(Number(n) <= 192 * 1024);
      chunks++;
      return { exitCode: 0, stdout: data.subarray(+offset, +offset + +n).toString("base64") };
    }
    assert.throws(() => collect(dir, s, a, { ...x, keep: ["../file.png"] }, boat));
    assert.throws(
      () =>
        collect(dir, s, a, request, (...args) => ({
          exitCode: 0,
          stdout: boat(...args).stdout.replace(sha, "f".repeat(64)),
        })),
      /changed/,
    );
    chunks = 0;
    const receipt = collect(dir, s, a, request, boat);
    assert.equal(chunks, 2);
    const json = readFileSync(receipt, "utf8");
    assert.ok(json.length < 1000);
    assert.deepEqual(readFileSync(JSON.parse(json).files[0].file), data);
    act("collected", { ...x, receipt });
    act("fail", { ...x, settled: true, reason: "HTTP 413" });
    assert.equal(s.attempts[0].receipts[0], receipt);
    assert.equal(snapshot(s).native.split("/")[4], "1");
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("only reviewed, managed scratch images are pruned and selected originals survive", () => {
  const dir = mkdtempSync(join(tmpdir(), "mission-images-"));
  try {
    const { s, act, start } = fixture();
    const x = start("qa");
    const root = join(dir, s.card.id, x.id),
      scratch = join(root, "qa-temp");
    mkdirSync(scratch, { recursive: true });
    for (const name of ["keep.png", "trial.png", "scores.json"]) writeFileSync(join(scratch, name), name);
    const outside = join(root, "original.png");
    writeFileSync(outside, "source");
    symlinkSync(outside, join(scratch, "link.png"));
    assert.throws(() => collect(dir, s, s.attempts[0], { ...x, keep: ["link.png"] }));
    const receipt = collect(dir, s, s.attempts[0], { ...x, keep: ["keep.png", "scores.json"] });
    act("collected", { ...x, receipt });
    writeFileSync(join(scratch, "late.png"), "captured after receipt");
    const later = new Date(Date.now() + 60000);
    utimesSync(join(scratch, "late.png"), later, later);
    pruneCaptures(dir, s, s.attempts[0]);
    assert.ok(existsSync(join(scratch, "trial.png")));
    act("return", { ...x, verdict: "fail", checks: ["gap"] });
    pruneCaptures(dir, s, s.attempts[0]);
    assert.ok(!existsSync(join(scratch, "trial.png")));
    assert.ok(existsSync(join(scratch, "scores.json")));
    assert.ok(existsSync(join(scratch, "link.png")));
    assert.ok(existsSync(join(scratch, "late.png")));
    assert.equal(readFileSync(JSON.parse(readFileSync(receipt)).files[0].file, "utf8"), "keep.png");
  } finally {
    rmSync(dir, { recursive: true });
  }
});
