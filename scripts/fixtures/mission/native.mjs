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

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";

test("CLI with disposable Git remote, stub T3 and Boat, real Refinery, no trunk writes", () => {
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
  function cmd(op, fields = {}) {
    const input = JSON.stringify({ revision: s?.revision, generation: s?.generation, ...fields });
    s = JSON.parse(
      execFileSync(process.execPath, [script, op, "pilot"], { env, cwd: repo, input, encoding: "utf8" }),
    );
  }
  try {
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
node -e 'console.log(JSON.stringify({repo:"natedog23z/game-lab",ref:process.argv[1],expectedSha:process.argv[2],headSha:process.argv[2],phase:"ready",projectId:"p",environmentId:"env",sandboxId:"s",ttlMinutes:5,maxTtlMinutes:5,createdAt:new Date(),expiresAt:new Date(Date.now()+300000)}))' "$5" "$7";;
exec) node -e 'console.log(JSON.stringify({exitCode:0,stdout:process.argv[1]}))' "$(git rev-parse HEAD)";;
destroy) rm "$HOME/linked"; echo '{}';;
list) echo '{"sandboxes":[],"untracked":[]}';;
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
      JSON.stringify({ name: "fixture", version: "1.0.0", scripts: { check: "exit 0", build: "exit 0" } }),
    );
    writeFileSync(join(repo, "package-lock.json"), JSON.stringify({ lockfileVersion: 3, packages: {} }));
    git("add", ".");
    git("commit", "-m", "initial");
    git("push", "origin", "main");
    const start = git("rev-parse", "HEAD");
    cmd("claim", { card: { ...card, start, deadline: new Date(Date.now() + 3600000).toISOString() } });
    cmd("baseline");
    cmd("reserve", { role: "code", goal: "fix", paths: ["games/x"], ttl: 5 });
    const a = s.attempts[0];
    cmd("dispatch", { id: a.id });
    cmd("bind", { id: a.id, task: "t", child: "c", request: a.request });
    git("switch", "-c", a.branch);
    writeFileSync(join(repo, "games/x"), "two");
    git("commit", "-am", "worker");
    git("push", "origin", a.branch);
    const worker = git("rev-parse", "HEAD");
    git("switch", "main");
    cmd("return", {
      id: a.id,
      worker,
      proof: "receipt",
      task: "t",
      model: a.model,
      effort: a.effort,
      base: start,
    });
    cmd("destroy", { id: a.id });
    cmd("integrate", { id: a.id });
    cmd("report");
    const summary = JSON.parse(
      execFileSync(process.execPath, [script, "report", "pilot", "--compact"], {
        env,
        cwd: repo,
        encoding: "utf8",
      }),
    );
    assert.equal(summary.candidate, s.candidate);
    assert.equal(summary.attempts[0].proof, undefined);
    assert.equal(summary.card, undefined);
    assert.equal(git("show", s.candidate + ":games/x"), "two");
    assert.equal(git("ls-remote", "origin", "refs/heads/main").split(/\s/)[0], start);
    assert.equal(s.budget.reserved, 0);
  } finally {
    rmSync(home, { recursive: true });
  }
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
test("a real partial clone reads missing candidate blobs, pins the checkout and rejects ref drift", () => {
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
    const boat = (_, id, cmd) => {
      assert.equal(id, "fixture");
      const local = cmd
        .replace("cd /home/user/game-lab", ":")
        .replaceAll("https://github.com/natedog23z/game-lab.git", '"file://' + source + '"');
      return {
        exitCode: 0,
        stdout: execFileSync("sh", ["-c", local], {
          cwd: clone,
          env,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
        }),
      };
    };
    prepareCheckout(s, a, boat);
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
