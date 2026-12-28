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
  repo: "example/game-lab",
  branch: "main",
  deadline: new Date(7200000).toISOString(),
  minutes: 69,
  creates: 3,
  parallel: 2,
  attempts: 10,
};
const finding = (severity, title = severity + " problem") => ({
  severity, title, repro: "open it", actual: "wrong", expected: "right", files: ["games/x"],
});
function fixture(extra = {}) {
  let s = claim({ ...card, ...extra }, "owner", 0);
  const act = (op, data = {}, now = 0) => {
    const next = structuredClone(s);
    transition(next, op, data, now);
    for (const key of Object.keys(s)) if (!(key in next)) delete s[key];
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
    const second = (extra) => claim({ ...card, id: "second", ...extra }, "owner", 0);
    for (const extra of [{}, { repo: "Example/GAME-LAB" }])
      assert.throws(() => other.write("second", "owner", {}, () => second(extra)), /Mission pilot is already active/);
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
    // Another repo or branch runs concurrently. A finished Mission frees its own pair.
    other.write("second", "owner", {}, () => second({ repo: "example/other" }));
    other.write("third", "owner", {}, () => claim({ ...card, id: "third", branch: "release/2" }, "owner", 0));
    assert.deepEqual(other.active().map((r) => r.card.id), ["pilot", "second", "third"]);
    const { s: ended } = fixture();
    Object.assign(ended, record, { terminal: true });
    other.db.prepare("UPDATE missions SET record=? WHERE id='pilot'").run(JSON.stringify(ended));
    other.write("fourth", "owner", {}, () => claim({ ...card, id: "fourth" }, "owner", 0));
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
  assert.equal(x.model, "claude-opus-5-6");
  assert.throws(() => act("return", { ...x, model: "wrong", worker }));
  assert.throws(() => act("reserve", { role: "code", paths: ["games/x/y"], goal: "collision", ttl: 5 }));
  land(x, best);
  const h = start("hill", { objective: "camera", baseline: 1 });
  assert.equal(h.effort, "persistent");
  land(h, "d".repeat(40), [{ score: 2, protectedPass: true, proof: "capture", sha: worker }]);
  act("return", { ...start("review"), checks: ["gap"], verdict: "fail", findings: [finding("major")] });
  assert.throws(() => act("complete"));
  land(start("code"), "e".repeat(40));
  assert.throws(() => act("complete"));
  act("return", { ...start("review"), checks: ["pass"], verdict: "pass" });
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
  assert.throws(() => act("reserve", { role: "review", goal: "review" }));
  act("resume");
  const a = act("reserve", { role: "review", goal: "review" });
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
const mergeRules = (who, ...extra) =>
  ["# Guide", "", "## Merge rules", "- who: " + who, "- conditions: green CI", "- deploy-on-merge: no", ...extra, ""].join("\n");
const npmVerify = "- verify: npm ci --prefer-offline --no-audit --silent && npm run check && npm run build";
function cliFixture(t, { rules = mergeRules("swarm", npmVerify, "- verify-location: local") } = {}) {
  const home = mkdtempSync(join(tmpdir(), "native-cli-"));
  const repo = join(home, "Projects/game-lab");
  const remote = join(home, "origin.git");
  const env = {
    HOME: home,
    PATH: home + ":" + process.env.PATH,
    T3CODE_HOME: join(home, ".t3"),
    T3_WORKFLOW_LOCAL_CONFIG: join(home, "local.json"),
    T3_MISSION_POLL_MS: "20",
    T3_MISSION_CI_WAIT_MS: "0",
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
if [ "$3 $4" = "remote get-url" ]; then cat "$2/.url"; exit; fi
exec "${realGit}" "$@"
`,
  );
  write(
    "t3",
    `#!/bin/sh
case "$1 $2" in
"thread show") echo '{"thread":{"projectId":"game"}}';;
"project list") cat "$HOME/projects.json";;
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
node -e 'console.log(JSON.stringify({repo:process.argv[3].slice(19,-4),size:process.argv[4],ref:process.argv[1],expectedSha:process.argv[2],headSha:process.argv[2],phase:"ready",projectId:"p",environmentId:"env",sandboxId:"s"+process.pid,ttlMinutes:5,maxTtlMinutes:5,createdAt:new Date(),expiresAt:new Date(Date.now()+300000)}))' "$5" "$7" "$3" "$9";;
exec) case "$3" in *"base64 -d | sh") exec node "$HOME/vm.mjs" "$3";; esac
node -e 'console.log(JSON.stringify({exitCode:0,stdout:process.argv[1]}))' "$(git ls-remote origin refs/heads/t3-thread/pilot/candidate | cut -f1)";;
destroy) echo "$2" >> "$HOME/destroyed"; rm "$HOME/linked"; echo '{}';;
list) if test -f "$HOME/inventory.json"; then cat "$HOME/inventory.json"; else echo '{"sandboxes":[],"untracked":[]}'; fi;;
*) exit 1;;
esac`,
  );
  // The fake git reports this URL, so the real one can stay a local path.
  writeFileSync(join(repo, ".url"), "https://github.com/example/game-lab.git\n");
  writeFileSync(join(repo, ".gitignore"), ".url\n");
  writeFileSync(join(home, "projects.json"), JSON.stringify([{ id: "game", workspaceRoot: repo }]));
  writeFileSync(join(repo, "AGENTS.md"), rules);
  // Run a verifier script for real, with the VM's fixed paths moved under this HOME.
  write(
    "vm.mjs",
    `import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
const home = process.env.HOME;
if (existsSync(home + "/vm-down")) process.exit(1);
const local = (text) => text
  .replace(/printf %s ([\\w+/=]+) \\| base64 -d/g, (_, b) =>
    "printf %s " + Buffer.from(local(Buffer.from(b, "base64").toString())).toString("base64") + " | base64 -d")
  .replaceAll("/home/user/", home + "/vm/").replaceAll("/tmp/t3-mission-verify", home + "/vm/scratch");
const r = spawnSync("sh", ["-c", local(process.argv[2])], { encoding: "utf8" });
console.log(JSON.stringify({ exitCode: r.status, stdout: r.stdout, stderr: r.stderr }));
`,
  );
  // GitHub as one JSON file. \`rollups\` is what each successive PR read reports.
  write(
    "gh",
    `#!/usr/bin/env node
const fs = require("node:fs"), { execFileSync } = require("node:child_process");
const file = process.env.HOME + "/gh.json", args = process.argv.slice(2);
const g = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file)) : { issues: [], prs: [], rollups: [[]] };
const opt = (name) => args[args.indexOf(name) + 1];
const git = (...a) => execFileSync("git", a, { encoding: "utf8" }).trim();
const save = () => fs.writeFileSync(file, JSON.stringify(g));
const head = (name) => git("ls-remote", "origin", "refs/heads/" + name).split(/\\s/)[0];
const view = (pr) => ({ ...pr, headRefOid: pr.state === "MERGED" ? pr.headRefOid : head(pr.head) || pr.headRefOid });
(g.log ??= []).push(args.slice(0, 2).join(" "));
save();
const url = "https://github.com/example/game-lab/";
switch (args.slice(0, 2).join(" ")) {
  case "issue list": console.log(JSON.stringify(g.issues)); break;
  case "issue create":
    if (g.failIssues) process.exit(1);
    g.issues.push({ title: opt("--title"), body: opt("--body"), url: url + "issues/" + (g.issues.length + 1) });
    console.log(g.issues.at(-1).url); break;
  case "pr list": console.log(JSON.stringify(g.prs.filter((pr) => pr.head === opt("--head")).map(view))); break;
  case "pr create":
    g.prs.push({ number: 7, state: "OPEN", head: opt("--head"), base: opt("--base"), headRefOid: head(opt("--head")), title: opt("--title"), body: opt("--body"), mergeStateStatus: "CLEAN" });
    console.log(url + "pull/7"); break;
  case "api --method": g.prs[0].body = args.at(-1).slice(5); break;
  case "pr view": {
    const statusCheckRollup = g.rollups.length > 1 ? g.rollups.shift() : g.rollups[0];
    console.log(JSON.stringify({ ...view(g.prs[0]), statusCheckRollup })); break;
  }
  case "pr merge": {
    const pr = view(g.prs[0]);
    if (opt("--match-head-commit") !== pr.headRefOid || !args.includes("--squash")) process.exit(1);
    const oid = git("commit-tree", pr.headRefOid + "^{tree}", "-p", head("main"), "-m", "squash");
    git("push", "-q", "origin", oid + ":refs/heads/main", ":refs/heads/" + pr.head);
    g.prs[0] = { ...pr, state: "MERGED", mergeCommit: { oid } }; break;
  }
  default: process.exit(9);
}
save();
`,
  );
  git("init", "-b", "main");
  git("init", "--bare", "-b", "main", remote);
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
  // One worker slice, landed on the candidate with its VM gone.
  function build(text) {
    const { id } = work();
    handback(id, { "games/x": text + "\n" });
    cmd("integrate", { id });
    cmd("destroy", { id });
    return s.candidate;
  }
  function assign(role) {
    const { id } = work({ role, goal: "judge" });
    const { task, model, effort, base } = s.attempts.find((a) => a.id === id);
    return (verdict, findings) =>
      cmd("return", { id, task, model, effort, base, proof: "receipt", checks: ["seen"], verdict, findings });
  }
  const judge = (role, verdict, findings) => assign(role)(verdict, findings);
  const open = (extra) => {
    cmd("claim", { card: { ...launch.card, ...extra } });
    return cmd("baseline");
  };
  const github = (patch) => {
    const file = join(home, "gh.json");
    const now = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : { issues: [], prs: [], rollups: [[]] };
    if (patch) writeFileSync(file, JSON.stringify({ ...now, ...patch }));
    return { ...now, ...patch };
  };
  const originRefs = () =>
    git("ls-remote", "origin").split("\n").map((l) => l.split("\t")[1]).filter((r) => r !== "HEAD").sort();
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
    home, env, repo, remote, script, git, start, launch, reserve, cmd, work, handback, rewind, inventory, failure,
    build, assign, judge, github, originRefs, open,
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
  const q = mini.start("review");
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
    const s = { ref: "t3-thread/pilot/candidate", card: { repo: card.repo, start: git("rev-parse", "HEAD") } };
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
        .replaceAll("https://github.com/example/game-lab.git", '"file://' + source + '"');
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
    const x = start("review");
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
    act("return", { ...x, verdict: "fail", checks: ["gap"], findings: [finding("minor")] });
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

import { MERGE_RULE_KEYS, allowedPublishModes, mergePolicy } from "../../lib/allowlist.mjs";
import { ciState } from "../../lib/mission-publish.mjs";
import { defaultModels, missionModels, validate } from "../../lib/thread-mission.mjs";
import { DatabaseSync } from "node:sqlite";

const quick = "- verify: true";
const local = "- verify-location: local";
const passing = [[{ name: "test", status: "COMPLETED", conclusion: "SUCCESS" }]];

test("card v2 validates landing, UI, VM and queue fields and keeps legacy cards working", () => {
  const ok = (extra) => validate({ ...card, ...extra });
  ok({ policy: "supervised-candidate" });
  ok({ publishMode: "pr-auto", touchesUi: true, vmSize: "medium", queueItem: { itemId: "S1.2_a-b", attempt: 2 } });
  ok({ branch: "release/2026.1", repo: "Some-Org/my.app_2" });
  for (const extra of [
    { publishMode: "yolo" },
    { publishMode: "trunk", policy: "supervised-candidate" },
    { policy: "other" },
    { touchesUi: "yes" },
    { vmSize: "large" },
    { queueItem: { itemId: "a b", attempt: 1 } },
    { queueItem: { itemId: "a", attempt: 0 } },
    { repo: "example/x;rm" },
    { repo: "example/.." },
    { repo: "example" },
    { repo: "example/x\n" },
    { branch: "../main" },
    { branch: "main;x" },
    { branch: "-x" },
    { projectId: "a b" },
  ])
    assert.throws(() => ok(extra), /invalid Mission card/, JSON.stringify(extra));
});

test("merge policy fails closed and sets a cumulative landing ceiling", () => {
  const shared = readFileSync(join(import.meta.dirname, "../../../workflows/shared/merge-rules.ts"), "utf8");
  const keys = shared.match(/const MERGE_RULE_KEYS = (\[[\s\S]*?\]);/)[1];
  assert.deepEqual(MERGE_RULE_KEYS, JSON.parse(keys.replace(/,\s*\]/, "]")));
  const modes = (text) => allowedPublishModes(mergePolicy(text));
  const safe = ["candidate", "pr-safe"];
  assert.deepEqual(modes(mergeRules("owner-only", quick)), safe);
  assert.deepEqual(modes(mergeRules("manager-bot", quick)), safe);
  assert.deepEqual(modes(mergeRules("parent")), [...safe, "pr-auto"]);
  assert.deepEqual(modes(mergeRules("swarm", quick)), [...safe, "pr-auto", "trunk"]);
  assert.deepEqual(modes(mergeRules("swarm")), safe);
  assert.deepEqual(modes(mergeRules("swarm", quick).replace("merge: no", "merge: yes")), safe);
  for (const bad of [
    "",
    undefined,
    mergeRules("swarm", quick, "- who: swarm"),
    mergeRules("swarm", quick, "- surprise: yes"),
    mergeRules("swarm", quick, "prose"),
    mergeRules("swarm", quick, "- verify-location: moon"),
    mergeRules("swarm", quick) + mergeRules("swarm", quick),
    "```\n" + mergeRules("swarm", quick) + "```\n",
  ]) {
    assert.ok(mergePolicy(bad).problem);
    assert.equal(mergePolicy(bad).verify, undefined);
    assert.deepEqual(modes(bad), safe);
  }
});

test("mission models come from local.json, and a bad entry keeps its default", () => {
  const warnings = [];
  const code = ["codex", "other-model", "reasoningEffort", "high"];
  const models = missionModels({ code, review: ["short"], hill: ["a", "b;c", "d", "e"], qa: code }, (m) => warnings.push(m));
  assert.deepEqual(models, { ...defaultModels, code });
  assert.equal(warnings.length, 3);
  assert.deepEqual(missionModels(undefined), defaultModels);
  assert.deepEqual(missionModels("x"), defaultModels);
});

test("both reviewers judge one candidate concurrently, only when the card touches UI", () => {
  const { act, s, start } = fixture({ touchesUi: true, parallel: 1 });
  const review = start("review");
  assert.throws(() => act("reserve", { role: "review", goal: "again" }), /at most one/);
  assert.throws(() => act("reserve", { role: "plan", goal: "plan" }), /capacity/);
  const browser = start("browser-qa");
  assert.throws(() => act("reserve", { role: "code", paths: ["games/x"], goal: "fix", ttl: 5 }), /capacity/);
  assert.equal(s.attempts.filter((a) => a.state === "working").length, 2);
  assert.equal(snapshot(s).native, "review/0/0/none/0/2");
  act("return", { ...review, checks: ["ok"], verdict: "pass" });
  assert.equal(s.qaRounds, 0);
  assert.equal(snapshot(s).native.split("/")[0], "browser-qa");
  assert.throws(() => act("complete"), /QA gate/);
  // A missing verdict burns no round and only that reviewer runs again.
  act("return", { ...browser, checks: ["no GPU"], verdict: "missing" });
  assert.equal(s.qaRounds, 0);
  assert.throws(() => act("reserve", { role: "review", goal: "again" }), /already judged/);
  // Skipping a required reviewer cannot dodge the round count.
  assert.throws(() => act("reserve", { role: "code", paths: ["games/x"], goal: "fix", ttl: 5 }), /every required review/);
  act("return", { ...start("browser-qa"), checks: ["ok"], verdict: "pass" });
  assert.deepEqual(s.qaGate, { sha: base, passed: true, capped: false, rounds: 1, findings: [] });
  act("complete");

  const plain = fixture();
  assert.throws(() => plain.act("reserve", { role: "browser-qa", goal: "look" }), /touchesUi/);
  for (const role of ["qa", "parent", "constructor"])
    assert.throws(() => plain.act("reserve", { role, goal: "look" }), /unknown role/);
  const writer = fixture();
  writer.start("code");
  assert.throws(() => writer.act("reserve", { role: "review", goal: "look" }), /one settled candidate/);
});

test("review findings are required on a failure and strictly shaped", () => {
  const { act, start, s } = fixture();
  const r = start("review");
  const fail = (findings, checks = ["gap"]) => act("return", { ...r, checks, verdict: "fail", findings });
  for (const bad of [undefined, [], [{ severity: "major" }], [finding("critical")], [finding("major", "two\nlines")], [{ ...finding("major"), files: "x" }]])
    assert.throws(() => fail(bad), /findings need/);
  assert.throws(() => fail([finding("major")], []), /one check per criterion/);
  fail([finding("minor"), finding("nit")]);
  // Nothing above minor passes. The minor finding becomes a follow-up issue.
  assert.equal(s.qaGate.passed, true);
  assert.equal(s.qaGate.findings.length, 2);
});

// Three failed rounds, each on a new candidate.
function threeRounds(f, last) {
  for (const [i, severity] of ["blocker", "major", last].entries()) {
    const r = f.start("review");
    f.act("return", { ...r, checks: ["gap"], verdict: "fail", findings: [finding(severity)] });
    if (i === 2) break;
    const x = f.start("code");
    f.act("return", { ...x, worker });
    f.act("integrate", x);
    f.act("landed", { ...x, sha: String(i + 1).repeat(40) });
    f.act("destroy", x);
    f.act("settle", x);
    assert.deepEqual([f.s.reviews, f.s.qaGate], [{}, undefined]);
  }
}
test("round three caps with no blocker and stops with one", () => {
  const capped = fixture();
  threeRounds(capped, "major");
  assert.deepEqual([capped.s.qaRounds, capped.s.qaGate.passed, capped.s.qaGate.capped], [3, false, true]);
  assert.throws(() => capped.act("reserve", { role: "code", paths: ["games/x"], goal: "fix", ttl: 5 }), /rounds are used/);
  capped.act("complete");
  assert.deepEqual([snapshot(capped.s).qaRounds, snapshot(capped.s).qaCapped, capped.s.phase], [3, true, "complete"]);

  const blocked = fixture();
  threeRounds(blocked, "blocker");
  assert.deepEqual([blocked.s.phase, blocked.s.terminal, blocked.s.candidate], ["qa-p0-blocker", true, "2".repeat(40)]);
  assert.equal(snapshot(blocked.s).workflowStatus, "stopped");
  assert.throws(() => blocked.act("publish"));
});

test("a record from the single-qa kit still reads, reviews and completes", () => {
  const { s, act, start } = fixture();
  const a = start("review");
  Object.assign(s.attempts[0], { role: "qa" });
  for (const key of ["reviews", "qaRounds", "models"]) delete s[key];
  s.card.policy = "supervised-candidate";
  assert.equal(snapshot(s).native.split("/")[0], "review");
  act("return", { ...a, checks: ["ok"], verdict: "pass" });
  for (const key of ["reviews", "qaRounds", "qaGate"]) delete s[key];
  s.review = { id: "a1", sha: s.candidate, verdict: "pass" };
  act("complete");
  assert.deepEqual([s.phase, s.qaRounds, s.review], ["complete", 1, undefined]);
});

test("CI state needs every latest check to finish and pass", () => {
  const run = (name, conclusion, startedAt = "1") => ({ name, conclusion, startedAt, status: conclusion ? "COMPLETED" : "IN_PROGRESS" });
  assert.equal(ciState([]).state, "none");
  assert.equal(ciState([run("a", "SUCCESS"), run("b")]).state, "pending");
  assert.equal(ciState([run("a", "SUCCESS"), run("b", "SKIPPED"), { context: "c", state: "SUCCESS" }]).state, "passing");
  assert.equal(ciState([run("a", "SUCCESS"), { context: "c", state: "PENDING" }]).state, "pending");
  assert.deepEqual(ciState([run("a", "FAILURE"), run("b")]).failing, ["/a"]);
  assert.equal(ciState([run("a", "FAILURE"), run("a", "SUCCESS", "2")]).state, "passing");
});

// The exact public projection t3-relay and t3-board accept.
test("the snapshot matches the Relay and Board wire contract", () => {
  const always = [
    "missionId", "repo", "projectId", "missionRevision", "missionPhase", "missionWave", "missionMaxWaves", "vmCreatesLeft",
    "vmMinutesLeft", "steeringRevision", "native", "workflowStatus", "publishMode", "qaRounds", "qaCapped", "followUpCount",
  ];
  const wire = (s) => JSON.parse(JSON.stringify(snapshot(s)));
  const f = fixture({ publishMode: "pr-auto", queueItem: { itemId: "S1", attempt: 1 } });
  const native = /^(plan|code|hill|review|browser-qa|publish|idle)\/\d{1,6}\/\d{1,6}\/(none|cleanup|blocked|wake|retry|failed)\/[01]\/\d$/;
  assert.deepEqual(Object.keys(wire(f.s)).sort(), [...always, "missionSha", "itemId"].sort());
  f.act("return", { ...f.start("review"), checks: ["ok"], verdict: "pass" });
  f.act("publish");
  assert.deepEqual([wire(f.s).missionPhase, wire(f.s).workflowStatus], ["publishing", "running"]);
  assert.match(wire(f.s).native, /^publish\//);
  f.act("filed", { urls: ["https://github.com/example/game-lab/issues/1"] });
  f.act("opened", { number: 7 });
  assert.equal(wire(f.s).missionPhase, "awaiting-ci");
  f.act("pause");
  assert.equal(wire(f.s).workflowStatus, "paused");
  f.act("resume");
  assert.equal(f.s.phase, "awaiting-ci");
  f.act("complete", { mergeSha: best });
  const end = wire(f.s);
  assert.match(end.native, native);
  assert.deepEqual(
    { ...end, native: undefined, missionRevision: undefined, projectId: undefined },
    {
      missionId: "pilot", repo: "example/game-lab", missionPhase: "merged", outcome: "merged", workflowStatus: "completed",
      missionWave: 1, missionMaxWaves: 10, vmCreatesLeft: 3, vmMinutesLeft: 69, steeringRevision: 0, publishMode: "pr-auto",
      itemId: "S1", qaRounds: 1, qaCapped: false, followUpCount: 1, prNumber: 7, mergeSha: best, missionSha: best,
      prUrl: "https://github.com/example/game-lab/pull/7", native: undefined, missionRevision: undefined, projectId: undefined,
    },
  );
});

test("claim resolves any project, freezes the host roster and catches up a clean checkout", (t) => {
  const f = cliFixture(t);
  const claimWith = (extra, env, id = "pilot") => f.cmd("claim", { card: { ...f.launch.card, ...extra, id } }, env, id);
  const projects = readFileSync(join(f.home, "projects.json"), "utf8");
  writeFileSync(join(f.home, "projects.json"), "[]");
  assert.match(f.failure(() => claimWith()), /no local checkout for T3 project game/);
  writeFileSync(join(f.home, "projects.json"), projects);
  assert.match(f.failure(() => claimWith({ repo: "example/else" })), /origin that is not https:\/\/github.com\/example\/else/);
  // T3 CLIs without `project list` fall back to the server's own projection.
  writeFileSync(join(f.home, "projects.json"), "not json");
  mkdirSync(join(f.home, ".t3/userdata"), { recursive: true });
  const db = new DatabaseSync(join(f.home, ".t3/userdata/statev2.sqlite"));
  db.exec("CREATE TABLE projection_projects(project_id TEXT, workspace_root TEXT, deleted_at TEXT)");
  db.exec("CREATE TABLE workflow_runs(run_id TEXT, input_json TEXT)");
  db.prepare("INSERT INTO projection_projects VALUES('game', ?, NULL)").run(f.repo);
  db.prepare("INSERT INTO workflow_runs VALUES('r1', ?)").run(JSON.stringify({ repo: "Example/Game-Lab" }));
  db.prepare("INSERT INTO workflow_runs VALUES('r2', ?)").run(JSON.stringify({ repo: "example/other" }));
  db.close();
  // An active writer workflow blocks only its own repo, or any repo when it cannot be read.
  const t3 = readFileSync(join(f.home, "t3"), "utf8");
  const running = (runId) =>
    writeFileSync(join(f.home, "t3"), t3.replace("*) echo", `"workflow list") echo '[{"runId":"${runId}","workflow":"run-swarm"}]';;\n*) echo`));
  for (const runId of ["r1", "unknown"]) {
    running(runId);
    assert.match(f.failure(() => claimWith()), /active writer workflow/);
  }
  running("r2");
  // The parent must match the host roster. There is no silent downgrade.
  const parent = ["codex", "gpt-7-nova", "reasoningEffort", "persistent"];
  writeFileSync(join(f.home, "local.json"), JSON.stringify({ missionModels: { parent } }));
  assert.match(f.failure(() => claimWith()), /must be in project game on codex gpt-7-nova/);
  const code = ["codex", "gpt-7-nova", "reasoningEffort", "high"];
  writeFileSync(join(f.home, "local.json"), JSON.stringify({ missionModels: { code } }));
  // Behind but clean, as after an overnight landing.
  f.git("reset", "--hard", f.start + "^");
  claimWith({ vmSize: "medium" });
  assert.equal(f.git("rev-parse", "HEAD"), f.start);
  writeFileSync(join(f.home, "local.json"), "{}");
  f.cmd("baseline");
  f.work();
  assert.equal(f.s.attempts[0].model, "gpt-7-nova");
  assert.match(f.failure(() => claimWith({}, { T3CODE_THREAD_ID: "p2" }, "again")), /Mission pilot is already active on example\/game-lab main/);
});

test("two repos run concurrently and tick --all sweeps every active Mission past a failure", (t) => {
  const f = cliFixture(t, { rules: mergeRules("swarm", quick, local) });
  const all = () =>
    JSON.parse(execFileSync(process.execPath, [f.script, "tick", "--all"], { env: { ...f.env, T3CODE_THREAD_ID: "" }, encoding: "utf8" }));
  assert.deepEqual(all(), { missions: [] });
  f.open();
  const other = join(f.home, "other");
  execFileSync("git", ["clone", "-q", f.remote, other], { env: f.env });
  writeFileSync(join(other, ".url"), "https://github.com/example/other");
  writeFileSync(join(f.home, "projects.json"), JSON.stringify({ projects: [{ id: "game", workspaceRoot: f.repo }, { projectId: "o", path: other }] }));
  const second = { T3CODE_THREAD_ID: "second" };
  const t3 = readFileSync(join(f.home, "t3"), "utf8");
  writeFileSync(join(f.home, "t3"), t3.replace(`"thread show")`, `"thread show") test "$3" = parent ||  { echo '{"thread":{"projectId":"o"}}'; exit; };`));
  f.cmd("claim", { card: { ...f.launch.card, id: "zeta", repo: "example/other", projectId: "o" } }, second, "zeta");
  assert.equal(f.s.phase, "deciding");
  assert.deepEqual(all().missions.map((m) => [m.id, m.ok, m.terminal]), [["pilot", true, false], ["zeta", true, false]]);
  // One broken record does not stop the sweep.
  f.rewind((r) => delete r.card.deadline && (r.attempts = null));
  const swept = all().missions;
  assert.deepEqual(swept.map((m) => m.ok), [false, true]);
  assert.ok(swept[0].error);
  assert.match(spawnSync(process.execPath, [f.script, "tick"], { env: f.env, encoding: "utf8" }).stderr, /usage:.*[\s\S]*tick --all/);
});

test("candidate mode completes on the exact candidate, cleans scratch and keeps evidence and the ref", (t) => {
  const f = cliFixture(t, { rules: mergeRules("owner-only", quick, local) });
  assert.match(f.failure(() => f.cmd("claim", { card: { ...f.launch.card, publishMode: "trunk" } })), /allows candidate, pr-safe, not trunk/);
  assert.match(f.failure(() => f.cmd("claim", { card: { ...f.launch.card, publishMode: "pr-auto" } })), /not pr-auto \(who: owner-only/);
  f.open({ touchesUi: true });
  f.build("two");
  assert.match(f.failure(() => f.cmd("publish")), /QA gate is not satisfied/);
  // Both reviewers in flight at once through the real CLI.
  const review = f.assign("review");
  const browser = f.assign("browser-qa");
  assert.equal(f.s.attempts.filter((a) => a.state === "working").length, 2);
  browser("pass");
  review("pass");
  const state = join(f.home, ".local/state/t3-thread-missions/pilot");
  const run = join(f.home, "t3-refinery/game-lab-pilot");
  for (const path of [join(state, "parent/deep"), join(state, "a1/qa-temp"), join(state, "a1/kept"), run]) {
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, "file"), "x");
  }
  f.cmd("complete");
  assert.deepEqual([f.s.phase, f.s.terminal, f.s.followUpCount], ["complete", true, 0]);
  assert.ok(!existsSync(join(state, "parent")) && !existsSync(join(state, "a1/qa-temp")) && !existsSync(run));
  assert.ok(existsSync(join(state, "a1/kept/file")));
  assert.deepEqual(f.originRefs(), ["refs/heads/main", "refs/heads/t3-thread/pilot/a1", "refs/heads/t3-thread/pilot/candidate"]);
  assert.equal(f.cmd("publish").phase, "complete");
  assert.equal(f.github().log, undefined);
});

test("a capped trunk Mission files each follow-up once, lands by compare-and-swap and removes its branches", (t) => {
  const f = cliFixture(t, { rules: mergeRules("swarm", quick, local) });
  f.open({ publishMode: "trunk" });
  for (const [i, severity] of ["blocker", "major", "major"].entries()) {
    f.build("round " + i);
    f.judge("review", "fail", [finding(severity, "Bat " + i), finding("minor", "bat " + i + " "), finding("minor", f.home + "/secret"), finding("nit")]);
  }
  assert.deepEqual([f.s.qaRounds, f.s.qaGate.capped], [3, true]);
  assert.match(f.failure(() => f.cmd("complete")), /use publish for trunk/);
  // A failed issue leaves the intent recorded. The repeat resumes it without duplicates.
  f.github({ failIssues: true });
  assert.match(f.failure(() => f.cmd("publish")), /gh issue create failed/);
  assert.equal(f.cmd("report").phase, "publishing");
  const filed = { title: "[pilot] follow-up (major): Bat 2", url: "https://github.com/example/game-lab/issues/1" };
  f.github({ failIssues: false, issues: [filed] });
  const candidate = f.s.candidate;
  f.cmd("publish");
  assert.deepEqual([f.s.phase, f.s.publishedSha, f.s.followUpCount], ["landed", candidate, 2]);
  assert.equal(f.s.compareUrl, `https://github.com/example/game-lab/compare/${f.start}...${candidate}`);
  assert.deepEqual(f.github().issues.map((i) => i.title), [filed.title, "[pilot] follow-up (minor): ~/secret"]);
  assert.equal(f.originTip("main"), candidate);
  assert.deepEqual(f.originRefs(), ["refs/heads/main"]);
  assert.equal(f.git("for-each-ref", "refs/heads/t3-thread/pilot/candidate"), "");
  // The next slice starts from the new trunk with no manual pull.
  f.cmd("claim", { card: { ...f.launch.card, id: "next", start: candidate } }, { T3CODE_THREAD_ID: "fresh" }, "next");
  assert.equal(f.git("rev-parse", "HEAD"), candidate);
});

test("a moved trunk stops cleanly and a blocker in round three never publishes", (t) => {
  const f = cliFixture(t, { rules: mergeRules("swarm", quick, local) });
  f.open({ publishMode: "trunk" });
  const candidate = f.build("two");
  f.judge("review", "pass");
  const moved = f.git("commit-tree", f.start + "^{tree}", "-p", f.start, "-m", "someone else");
  f.git("push", "-q", "origin", moved + ":refs/heads/main");
  f.cmd("publish");
  assert.deepEqual([f.s.phase, f.s.terminal], ["stopped-with-progress", true]);
  assert.match(f.s.publishFailure, /^trunk-moved/);
  assert.deepEqual([f.originTip("main"), f.originTip(f.s.ref)], [moved, candidate]);
  assert.ok(f.originRefs().includes("refs/heads/t3-thread/pilot/a1"));

  const g = cliFixture(t, { rules: mergeRules("swarm", quick, local) });
  g.open({ publishMode: "trunk" });
  let last;
  for (let i = 0; i < 3; i++) {
    last = g.build("round " + i);
    g.judge("review", "fail", [finding("blocker")]);
  }
  assert.deepEqual([g.s.phase, g.s.terminal, g.s.qaRounds], ["qa-p0-blocker", true, 3]);
  assert.equal(g.cmd("publish").phase, "qa-p0-blocker");
  assert.deepEqual([g.originTip("main"), g.originTip(g.s.ref)], [g.start, last]);
});

test("pr-safe opens one PR, repairs red CI, then waits for the owner without merging", (t) => {
  const f = cliFixture(t, { rules: mergeRules("owner-only", quick, local) });
  f.open({ publishMode: "pr-safe" });
  f.build("two");
  f.judge("review", "fail", [finding("minor", "Polish")]);
  f.github({ rollups: [[{ name: "test", status: "COMPLETED", conclusion: "FAILURE" }]] });
  assert.match(f.failure(() => f.cmd("publish")), /CI failed on PR #7.*test/);
  f.cmd("report");
  assert.deepEqual([f.s.phase, f.s.publication, f.s.prNumber], ["deciding", undefined, 7]);
  // Another PR merging must not wedge this Mission.
  const moved = f.git("commit-tree", f.start + "^{tree}", "-p", f.start, "-m", "other PR");
  f.git("push", "-q", "origin", moved + ":refs/heads/main");
  const candidate = f.build("three");
  f.judge("review", "pass");
  f.github({ rollups: [[{ name: "test", status: "QUEUED" }]] });
  assert.equal(f.cmd("publish").phase, "awaiting-ci");
  assert.equal(f.originTip("mission/pilot"), candidate);
  // Tick finishes a quiet publication, even past the deadline.
  const dead = { T3CODE_THREAD_ID: "" };
  assert.equal(f.cmd("tick", {}, dead).phase, "awaiting-ci");
  f.github({ rollups: passing });
  f.rewind((r) => {
    r.updated -= 600000;
    r.card.deadline = new Date(Date.now() - 1000).toISOString();
  });
  f.cmd("tick", {}, dead);
  assert.deepEqual([f.s.phase, f.s.terminal, f.s.prUrl], ["ready-for-owner", true, "https://github.com/example/game-lab/pull/7"]);
  const { prs, issues, log } = f.github();
  assert.equal(prs.length, 1);
  assert.ok(!log.includes("pr merge"));
  assert.equal(issues.length, 1);
  assert.ok(prs[0].body.includes("Code review: seen") && prs[0].body.includes(candidate));
  assert.deepEqual(f.originRefs(), ["refs/heads/main", "refs/heads/mission/pilot"]);
  assert.equal(f.originTip("main"), moved);
});

test("pr-auto squash-merges only the verified head on green CI, and a tightened policy leaves it to the owner", (t) => {
  const rules = mergeRules("parent", quick, local);
  const f = cliFixture(t, { rules });
  f.open({ publishMode: "pr-auto" });
  const candidate = f.build("two");
  f.judge("review", "pass");
  // No reported checks is not green.
  assert.equal(f.cmd("publish").phase, "awaiting-ci");
  f.rewind((r) => (r.publication.opened -= 600000));
  assert.match(f.failure(() => f.cmd("publish")), /never merges without them/);
  f.cmd("report");
  f.github({ rollups: passing });
  f.cmd("publish");
  assert.deepEqual([f.s.phase, f.s.prNumber, f.s.mergeSha], ["merged", 7, f.originTip("main")]);
  assert.equal(f.git("ls-remote", "origin", "refs/heads/main").split("\t")[0], f.s.mergeSha);
  assert.notEqual(f.s.mergeSha, candidate);
  assert.deepEqual(f.originRefs(), ["refs/heads/main"]);

  const g = cliFixture(t, { rules });
  g.open({ publishMode: "pr-auto" });
  g.build("two");
  g.judge("review", "pass");
  assert.equal(g.cmd("publish").phase, "awaiting-ci");
  // The owner tightens AGENTS.md on origin while CI runs.
  const clone = join(g.home, "owner");
  execFileSync("git", ["clone", "-q", g.remote, clone], { env: g.env });
  writeFileSync(join(clone, "AGENTS.md"), mergeRules("owner-only", quick, local));
  execFileSync("git", ["-C", clone, "commit", "-qam", "tighten"], { env: g.env });
  execFileSync("git", ["-C", clone, "push", "-q", "origin", "main"], { env: g.env });
  g.github({ rollups: passing });
  assert.equal(g.cmd("publish").phase, "ready-for-owner");
  assert.ok(!g.github().log.includes("pr merge"));

  // A stale or conflicting PR would need a commit QA never saw, so it is left open.
  for (const mergeStateStatus of ["BEHIND", "DIRTY"]) {
    const h = cliFixture(t, { rules });
    h.open({ publishMode: "pr-auto" });
    const kept = h.build("two");
    h.judge("review", "pass");
    assert.equal(h.cmd("publish").phase, "awaiting-ci");
    h.github({ rollups: passing, prs: [{ ...h.github().prs[0], mergeStateStatus }] });
    h.cmd("publish");
    assert.equal(h.s.phase, "stopped-with-progress");
    assert.match(h.s.publishFailure, /^trunk-moved/);
    assert.equal(h.originTip(h.s.ref), kept);
    assert.ok(!h.github().log.includes("pr merge"));
  }
});

test("stopping a Mission whose publication already landed records the landing", (t) => {
  const f = cliFixture(t, { rules: mergeRules("swarm", quick, local) });
  f.open({ publishMode: "trunk" });
  const candidate = f.build("two");
  f.judge("review", "pass");
  f.rewind((r) => {
    r.publication = { started: Date.now() };
    r.phase = "publishing";
  });
  f.git("push", "-q", "origin", candidate + ":refs/heads/main");
  f.cmd("abandon", { confirmedOperator: true, reason: "parent died" });
  assert.deepEqual([f.s.phase, f.s.publishedSha], ["landed", candidate]);
});

test("verify-location boat runs the pinned command on the worker VM, and a VM failure is never a verdict", (t) => {
  const verify = `- verify: pwd >> "$HOME/verified"; ! grep -q bad games/x`;
  const f = cliFixture(t, { rules: mergeRules("owner-only", verify, "- prepare: touch prepared") });
  mkdirSync(join(f.home, "vm"));
  execFileSync("git", ["clone", "-q", f.remote, join(f.home, "vm/game-lab")], { env: f.env });
  f.open({ publishMode: "pr-safe" });
  assert.ok(!existsSync(join(f.home, "verified")));
  const { id } = f.work();
  f.handback(id, { "games/x": "bad\n" });
  assert.match(f.failure(() => f.cmd("integrate", { id })), /verify-fail/);
  f.cmd("report");
  f.handback(id, { "games/x": "good\n" });
  writeFileSync(join(f.home, "vm-down"), "");
  assert.match(f.failure(() => f.cmd("integrate", { id })), /T3-SWARM-INFRA/);
  f.cmd("report");
  assert.equal(f.s.attempts[0].state, "integrating");
  rmSync(join(f.home, "vm-down"));
  f.cmd("replay", { id });
  assert.equal(f.s.attempts[0].state, "integrated");
  const where = readFileSync(join(f.home, "verified"), "utf8").trim().split("\n");
  assert.ok(where.length === 2 && where.every((dir) => dir.endsWith("/vm/scratch/tree")), where.join());
  assert.ok(!f.originRefs().some((r) => r.endsWith("/verify")));
  // Without its VM the next integration cannot be verified off the host.
  f.cmd("destroy", { id });
  const next = f.work();
  f.handback(next.id, { "games/x": "better\n" });
  f.cmd("destroy", { id: next.id });
  assert.match(f.failure(() => f.cmd("integrate", { id: next.id })), /needs a live worker VM/);
});
