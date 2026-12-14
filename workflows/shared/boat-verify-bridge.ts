// The Boat verifier bridge. refinery-land.mjs runs it as its --verify-cmd / --base-test-cmd inside a
// clean detached worktree; it pushes that exact commit (or a probe commit holding the worktree's
// local changes, e.g. replayed base tests) to the run's probe ref and runs the pinned command on the
// run's Boat verifier VM, so untrusted test code and postinstall scripts never run on the Mac.
// Infrastructure failures print the INFRA marker and exit 97 so they are never read as a verdict.
const BOAT_VERIFY_BRIDGE = String.raw`"use strict";
const childProcess = require("node:child_process");
const fs = require("node:fs");
const nodePath = require("node:path");

const INFRA = "T3-SWARM-INFRA";
const cfg = JSON.parse(fs.readFileSync(nodePath.join(__dirname, "verifier.json"), "utf8"));
const mode = process.argv[2];
const files = process.argv.slice(3);
const shq = (s) => "'" + String(s).split("'").join("'\\''") + "'";
const b64 = (s) => Buffer.from(s, "utf8").toString("base64");
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
// t3boat answers that mean the VM itself stopped, expired or vanished: infrastructure, never a verdict.
const VM_GONE = /no managed sandbox|is being destroyed|sandbox (?:is )?(?:stopped|parked|paused|not running|expired|terminated|deleted|destroyed)|(?:vm|sandbox|ttl) (?:has )?expired/i;

function fail(msg, code) {
  process.stderr.write(INFRA + ": " + msg + "\n");
  process.exit(code || 97);
}
function vmGone(msg) {
  fail("vm-expired: the Boat verifier VM stopped or expired: " + msg, 98);
}
function run(cmd, args, opts) {
  const r = childProcess.spawnSync(cmd, args, Object.assign({ encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }, opts || {}));
  return { code: r.status === null ? -1 : r.status, out: r.stdout || "", err: (r.stderr || "") + (r.error ? " " + r.error.message : "") };
}
function git(args) {
  const r = run("git", ["-c", "core.hooksPath=/dev/null", "-c", "user.name=T3 Refinery", "-c", "user.email=refinery@localhost"].concat(args));
  if (r.code !== 0) fail("git " + args[0] + " failed: " + (r.err || r.out).trim().slice(-800));
  return r.out.trim();
}
function boat(args) {
  let last = "";
  for (let i = 0; i < 3; i++) {
    const r = run(cfg.runner, args, { timeout: 720000 });
    if (r.code === 0) {
      try {
        return JSON.parse(r.out);
      } catch (e) {
        last = "unparseable output: " + r.out.slice(-400);
      }
    } else {
      last = (r.err || r.out).trim().slice(-800);
      if (VM_GONE.test(last)) vmGone("t3boat " + args[0] + ": " + last);
    }
    sleep(5000 * (i + 1));
  }
  fail("t3boat " + args[0] + " failed: " + last);
}
// verdict: the command's exit code is the verification result (only the job itself, run in the foreground).
function vmExec(script, verdict) {
  const res = boat(["exec", cfg.sandboxId, "printf '%s' '" + b64(script) + "' | base64 -d | sh"]);
  const out = { exitCode: Number(res.exitCode), stdout: String(res.stdout || ""), stderr: String(res.stderr || "") };
  if (!Number.isFinite(out.exitCode)) fail("t3boat exec returned no exit code");
  if (out.exitCode !== 0 && VM_GONE.test(out.stderr + "\n" + out.stdout)) vmGone((out.stderr || out.stdout).slice(-800));
  if (!verdict && out.exitCode !== 0) fail("control command on the Boat VM exited " + out.exitCode + ": " + (out.stderr || out.stdout).slice(-800));
  return out;
}

let sha = git(["rev-parse", "HEAD"]);
if (git(["status", "--porcelain", "--untracked-files=all"]) !== "") {
  git(["add", "-A"]);
  sha = git(["commit-tree", git(["write-tree"]), "-p", sha, "-m", "t3 swarm verify probe"]);
}
git(["push", "--quiet", "--force", "--no-verify", cfg.remote, sha + ":" + cfg.probeRef]);

let command;
if (mode === "full") command = "export TURBO_FORCE=1 TURBO_CACHE=remote:r,local:r; " + cfg.verify;
else if (mode === "verify") command = cfg.verify;
else if (mode === "affected") command = cfg.affectedVerify || cfg.verify;
else if (mode === "base-test") {
  if (!cfg.baseTest) fail("no base-test command configured");
  const list = files.map(shq).join(" ");
  command = cfg.baseTest.indexOf("{files}") >= 0 ? cfg.baseTest.split("{files}").join(list) : cfg.baseTest;
} else fail("unknown mode " + mode);

const dir = "/tmp/t3-swarm-verify";
const job = dir + "/" + "j" + Date.now() + "-" + process.pid;
const stamp = dir + "/deps.stamp";
const setupFail = (n, what) => "|| { echo " + shq(what) + " > " + job + ".setup; exit " + n + "; }";
// Dependencies: the owner-pinned prepare command (AGENTS.md "prepare") runs on EVERY verify, after
// git clean -ffdx (which deletes ignored outputs such as .venv, so a stamp cannot vouch for them). Only
// the fallback lockfile frozen install is skipped when its lockfile stamp matches and node_modules
// (kept by the clean) exists. A failure here is the commit's verdict (exit 1).
const prepare = [
  "T3_PREP=" + shq(cfg.prepare || ""),
  "T3_LOCK=; T3_INSTALL=",
  "if [ -f pnpm-lock.yaml ]; then T3_LOCK=pnpm-lock.yaml; T3_INSTALL='pnpm install --frozen-lockfile'",
  "elif [ -f package-lock.json ]; then T3_LOCK=package-lock.json; T3_INSTALL='npm ci'",
  "elif [ -f bun.lock ]; then T3_LOCK=bun.lock; T3_INSTALL='bun install --frozen-lockfile'",
  "elif [ -f yarn.lock ]; then T3_LOCK=yarn.lock; T3_INSTALL='yarn install --frozen-lockfile'; fi",
  "t3_hash() { if command -v sha256sum >/dev/null 2>&1; then sha256sum; else shasum -a 256; fi | cut -d' ' -f1; }",
  "if [ -n \"$T3_PREP\" ]; then",
  "  rm -f " + stamp,
  "  echo \"t3 swarm verify: prepare: $T3_PREP\"; sh -c \"$T3_PREP\" || { echo 't3 swarm verify: dependency preparation failed'; exit 1; }",
  "elif [ -n \"$T3_LOCK\" ]; then",
  "  T3_KEY=$( { printf '%s\\n' \"install:$T3_INSTALL\"; cat \"$T3_LOCK\"; } | t3_hash )",
  "  if [ \"$(cat " + stamp + " 2>/dev/null)\" != \"$T3_KEY\" ] || [ ! -d node_modules ]; then",
  "    rm -f " + stamp,
  "    echo \"t3 swarm verify: $T3_INSTALL\"; sh -c \"$T3_INSTALL\" || { echo 't3 swarm verify: dependency preparation failed'; exit 1; }",
  "    printf '%s' \"$T3_KEY\" > " + stamp,
  "  fi",
  "fi",
];
const inner = [
  "cd " + shq(cfg.workspacePath) + " " + setupFail(90, "cd workspace"),
  "git fetch --quiet --no-tags " + shq(cfg.remote) + " " + shq("+" + cfg.probeRef + ":refs/t3-swarm/probe") + " " + setupFail(91, "fetch probe ref"),
  "git checkout --quiet --force --detach " + sha + " " + setupFail(92, "checkout"),
  // Generated artifacts (dist, .next, .turbo, ...) never carry over between verified revisions.
  "git clean -ffdxq -e node_modules -e .pnpm-store " + setupFail(93, "clean"),
  "test \"$(git rev-parse HEAD)\" = " + sha + " " + setupFail(94, "HEAD mismatch"),
  "unset GITHUB_TOKEN GH_TOKEN",
  "export CI=1 TURBO_CONCURRENCY=2",
].concat(prepare, ["sh -c " + shq(command)]).join("\n");
const wrapper = [
  "echo $$ > " + dir + "/current.pid",
  "sh " + job + ".sh > " + job + ".log 2>&1",
  "echo $? > " + job + ".code.tmp && mv " + job + ".code.tmp " + job + ".code",
].join("\n");
const start = [
  "mkdir -p " + dir,
  "if [ -f " + dir + "/current.pid ]; then p=$(cat " + dir + "/current.pid); kill -TERM -- -$p 2>/dev/null || kill -TERM $p 2>/dev/null; fi",
  "printf '%s' '" + b64(inner) + "' | base64 -d > " + job + ".sh",
  "printf '%s' '" + b64(wrapper) + "' | base64 -d > " + job + ".run",
  "if command -v setsid >/dev/null 2>&1; then (setsid sh " + job + ".run </dev/null >/dev/null 2>&1 &); else (nohup sh " + job + ".run </dev/null >/dev/null 2>&1 &); fi",
  "sleep 2; echo started",
].join("\n");

vmExec(start, false);

let code = null;
for (let polls = 0; code === null; polls++) {
  sleep(polls === 0 ? 3000 : 15000);
  const st = vmExec(
    "if [ -f " + job + ".setup ]; then echo SETUP $(cat " + job + ".setup); " +
      "elif [ -f " + job + ".code ]; then echo DONE $(cat " + job + ".code); " +
      "elif [ -f " + dir + "/current.pid ] && kill -0 $(cat " + dir + "/current.pid) 2>/dev/null; then echo RUNNING; " +
      "else echo DEAD; fi",
    false,
  ).stdout.trim();
  if (st.startsWith("DONE")) {
    code = Number(st.split(/\s+/)[1]);
    if (!Number.isFinite(code)) fail("the verify job wrote no readable exit code: " + st);
  } else if (st.startsWith("SETUP")) {
    vmExec("sleep 1", false);
    const tailSetup = vmExec("tail -c 2000 " + job + ".log 2>/dev/null; cat " + job + ".setup 2>/dev/null; true", false).stdout;
    fail("verifier setup failed: " + tailSetup.slice(-1500));
  } else if (st.startsWith("DEAD")) {
    if (polls > 0) fail("the verify job on the Boat VM died without an exit code");
    // Background jobs are not kept by this VM: run it in the foreground once (t3boat exec caps at 600 s).
    const direct = vmExec(inner, true);
    process.stdout.write(direct.stdout.slice(-6000));
    process.stderr.write(direct.stderr.slice(-6000));
    if (direct.exitCode >= 90 && direct.exitCode <= 94) fail("verifier setup failed (exit " + direct.exitCode + ")");
    process.exit(direct.exitCode === 0 ? 0 : 1);
  } else if (!st.startsWith("RUNNING")) {
    fail("unexpected verify job status: " + st.slice(-400));
  }
}
const log = vmExec("tail -c 6000 " + job + ".log 2>/dev/null; rm -f " + job + ".sh " + job + ".run " + job + ".code " + job + ".log " + job + ".setup; true", false).stdout;
process.stderr.write(log);
process.exit(code === 0 ? 0 : 1);
`;
