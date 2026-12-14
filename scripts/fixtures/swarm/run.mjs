#!/usr/bin/env node
// Offline fixtures for the SWARM guards shared by workflows/run-swarm.ts and workflows/sync-upstream.ts.
// Zero dependencies, zero network, no Boat account; Node >= 23.6 (type stripping).
//
//   node scripts/fixtures/swarm/run.mjs
//
// The pure helpers live between the `// <swarm-guards>` and `// </swarm-guards>` markers in both
// workflows (the workflows import only node:*, so they cannot share a module). This runner checks the
// two copies are identical, loads one through Node's type stripping, and covers:
//   - classifyBoatError: create / resume / delete exits, timeouts and rejected calls
//   - boatEnvRepoProblem: the `boat env info <env> --json` shape, case-insensitive repo match, baseBranch
//   - waveSlugProblem, cross-checked against real `git check-ref-format`
//   - refNamespaceConflicts on real bare-repo `git ls-remote --heads` output: a non-default `t3-swarm`
//     branch, a prefix branch, the sync mirror branch, and a stale local remote-tracking ref
//   - diskStopMessage, and static checks on the workflow sources (t3-swarm/ prefix, no blind add-repo).
// Git runs with an isolated config (no global or system config). Exits 1 on any failure.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../../..");
const WORKFLOWS = ["run-swarm.ts", "sync-upstream.ts"];
const EXPORTS = [
  "classifyBoatError",
  "boatEnvRepoProblem",
  "waveSlugProblem",
  "parseLsRemoteHeads",
  "refNamespaceConflicts",
  "refConflictMessage",
  "diskStopMessage",
];

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "kit-swarm-test-"));
const gitConfig = path.join(tmpRoot, "gitconfig");
fs.writeFileSync(
  gitConfig,
  "[init]\n\tdefaultBranch = main\n[user]\n\tname = Fixture\n\temail = fixture@example.com\n[commit]\n\tgpgSign = false\n[advice]\n\tdetachedHead = false\n",
);
const ENV = { ...process.env, GIT_CONFIG_GLOBAL: gitConfig, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" };
for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"]) delete ENV[k];

let passed = 0;
const failures = [];
function expect(cond, msg) {
  if (cond) passed++;
  else failures.push(msg);
}
function section(name, fn) {
  try {
    return fn();
  } catch (e) {
    failures.push(`${name}: threw ${e?.stack ?? e}`);
  }
}
function gitRun(cwd, ...args) {
  return spawnSync("git", args, { cwd, encoding: "utf8", env: ENV });
}
function git(cwd, ...args) {
  const r = gitRun(cwd, ...args);
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed in ${cwd}: ${r.stderr}`);
  return r.stdout.trim();
}

// ---------- load the guard block ----------

function extractBlock(file) {
  const src = fs.readFileSync(path.join(repoRoot, "workflows", file), "utf8");
  const start = src.indexOf("// <swarm-guards>");
  const end = src.indexOf("// </swarm-guards>");
  if (start < 0 || end < start) throw new Error(`workflows/${file}: no // <swarm-guards> ... // </swarm-guards> block`);
  if (src.indexOf("// <swarm-guards>", start + 1) >= 0) throw new Error(`workflows/${file}: more than one swarm-guards block`);
  return src.slice(start, end + "// </swarm-guards>".length);
}

const blocks = WORKFLOWS.map(extractBlock);
expect(blocks[0] === blocks[1], "the swarm-guards blocks in run-swarm.ts and sync-upstream.ts must be identical");
const modFile = path.join(tmpRoot, "swarm-guards.ts");
fs.writeFileSync(modFile, `${blocks[0]}\nexport { ${EXPORTS.join(", ")} };\n`);
const G = await import(pathToFileURL(modFile).href);

// ---------- F6: classifyBoatError ----------

section("classifyBoatError", () => {
  const { classifyBoatError: cls } = G;
  const deleted = "[t3boat] creating sandbox\n[t3boat] setup failed, sandbox deleted: commit guard: repo-not-on-boat-env: o/r is not available\n";
  const ok = (op, r, want, label) => {
    const got = cls(op, { stdout: "", stderr: "", ...r });
    expect(got === want, `${label}: ${op} -> ${got}, want ${want}`);
  };
  // (a) the anchored deletion confirmation on stderr is setup
  ok("create", { code: 1, stderr: deleted }, "setup", "(a) create exit 1 + anchored deletion line");
  ok("create", { code: 1, stderr: "[t3boat] setup failed, sandbox deleted: install step failed\n" }, "setup", "(a) deletion line without a generic setup word");
  // ... only on stderr, only anchored, only for create
  ok("create", { code: 1, stdout: "[t3boat] setup failed, sandbox deleted: x\n" }, "error", "deletion line on stdout is not trusted");
  ok("create", { code: 1, stderr: "note: [t3boat] setup failed, sandbox deleted: x\n" }, "error", "unanchored deletion line is not trusted");
  ok("resume", { code: 1, stderr: "[t3boat] setup failed, sandbox deleted: x\n" }, "error", "resume never reads the deletion line");
  ok("park", { code: 1, stderr: deleted }, "error", "park never classifies setup");
  // (b) commit guard alone is not setup
  ok("create", { code: 1, stderr: "[t3boat] error: commit guard: HEAD is abc, expected def\n" }, "error", "(b) commit guard: alone");
  expect(cls("create", { code: 1, stdout: "", stderr: "commit guard: mismatch" }) !== "setup", "(b) commit guard: alone is never setup");
  // (c) retained / undeleted sandbox overrides every setup match
  for (const retained of [
    "[t3boat] setup failed, deleting sandbox sb-1 failed too",
    "(also: deleting sandbox sb-1 failed: 500 internal)",
    "delete failed: 502",
    "failed to delete sandbox sb-1",
    "sandbox left behind",
    "sandbox retained for debugging",
    "[t3boat] setup failed, keeping sandbox sb-1 for debugging",
    "sandbox sb-1 still exists",
    "orphan sandbox sb-1",
  ]) {
    ok("create", { code: 1, stderr: `${deleted}${retained}\n` }, "ambiguous", `(c) deletion line + "${retained}"`);
    ok("create", { code: 1, stderr: `[t3boat] error: commit guard: repo-not-on-boat-env: o/r\n${retained}\n` }, "ambiguous", `(c) repo-not-on-boat-env + "${retained}"`);
    ok("create", { code: 1, stderr: `start limit: next start at 12:00 nextStartAt\n${retained}\n` }, "ambiguous", `(c) capacity + "${retained}"`);
  }
  // (d) timeouts are ambiguous on create, whatever the text
  ok("create", { code: 143, timedOut: true, stderr: deleted }, "ambiguous", "(d) timedOut create with the deletion line");
  ok("create", { code: 1, timedOut: true, stderr: "repo-not-on-boat-env" }, "ambiguous", "(d) timedOut create with setup text");
  ok("create", { code: 0, timedOut: true, stderr: "BOAT_API_KEY" }, "ambiguous", "(d) timedOut create, code 0");
  // (e) rejected promises (code -1) are ambiguous on create
  ok("create", { code: -1, stderr: `t3boat create timed out after 60000ms: ${deleted}` }, "ambiguous", "(e) rejected create with the deletion line");
  ok("create", { code: -1, stderr: "spawn ENOENT repo-not-on-boat-env" }, "ambiguous", "(e) rejected create with setup text");
  // (f) delete: only a real non-zero exit saying not-found is already-gone
  ok("delete", { code: 1, stderr: "Error: sandbox sb-1 not found" }, "already-gone", "(f) delete exit 1 + not found");
  ok("delete", { code: 1, stderr: "no such sandbox" }, "already-gone", "(f) delete exit 1 + no such sandbox");
  ok("delete", { code: 1, stderr: "proxyconnect tcp: 404 sandbox not found" }, "error", "(f) delete transport error mentioning 404");
  ok("delete", { code: 1, stderr: "error: something else" }, "error", "(f) delete unknown error");
  ok("delete", { code: 1, timedOut: true, stderr: "sandbox sb-1 not found" }, "error", "(f) delete timeout + not found");
  ok("delete", { code: -1, stderr: "sandbox sb-1 not found" }, "error", "(f) delete rejection + not found");
  ok("delete", { code: 0, stderr: "sandbox sb-1 not found" }, "error", "(f) delete code 0 is never classified as gone");
  // existing behaviour kept
  ok("create", { code: 1, stderr: "start limit: retry later (nextStartAt 2026-01-01T00:00:00Z)" }, "capacity", "create start limit");
  ok("create", { code: 2, stderr: "vmSize large exceeds the cap" }, "setup", "create size cap");
  ok("create", { code: 1, stderr: "commit guard: repo-not-on-boat-env: o/r" }, "setup", "create repo-not-on-boat-env (generic setup match)");
  ok("create", { code: 1, stderr: "boom" }, "error", "create unknown error");
  ok("resume", { code: 1, stderr: "concurrency limit reached" }, "capacity", "resume concurrency limit");
  ok("resume", { code: 1, stderr: "BOAT_API_KEY missing" }, "setup", "resume setup");
  ok("resume", { code: -1, stderr: "BOAT_API_KEY missing" }, "error", "resume rejection is error");
});

// ---------- F5: boatEnvRepoProblem ----------

section("boatEnvRepoProblem", () => {
  const { boatEnvRepoProblem: chk } = G;
  const SECRET = "s3cr3t-value-never-echoed";
  const info = (rows) => ({
    environment: {
      name: "base",
      isDefault: true,
      variables: [{ name: "TOKEN", value: SECRET }],
      secretFiles: [{ path: "/x", content: SECRET }],
      selectedRepositories: rows,
    },
  });
  const row = (fullName, baseBranch) => ({ fullName, baseBranch, name: fullName.split("/")[1], setupScript: `echo ${SECRET}`, private: true });
  expect(chk(info([row("Acme/Widget", "main")]), "base", "acme/widget", "main") === null, "case-insensitive repo match on the right branch passes");
  const wrong = chk(info([row("acme/widget", "swarm-trunk")]), "base", "acme/widget", "main");
  expect(typeof wrong === "string" && wrong.startsWith("setup:"), "wrong baseBranch stops with setup:");
  expect(wrong?.includes("boat env add-repo base acme/widget --branch main"), `wrong branch names the exact fix: ${wrong}`);
  expect(wrong?.includes('"swarm-trunk"') && /shared|dedicated env/.test(wrong ?? ""), "wrong branch names the branch and the shared-env caveat");
  expect(chk(info([row("acme/widget", "Main")]), "base", "acme/widget", "main") !== null, "baseBranch is compared strictly (case-sensitive)");
  const missing = chk(info([row("acme/other", "main")]), "base", "acme/widget", "main");
  expect(missing?.startsWith("setup:") && missing.includes("boat env add-repo base acme/widget --branch main"), `missing repo names the fix: ${missing}`);
  expect(chk(info([]), "base", "acme/widget", "main")?.includes("is not on the Boat environment"), "empty repo list is a missing repo");
  const noBranch = chk(info([{ fullName: "acme/widget" }]), "base", "acme/widget", "main");
  expect(noBranch?.startsWith("setup:"), "a row without baseBranch fails closed");
  const notDefault = chk({ environment: { name: "custom", isDefault: false, variables: [{ value: SECRET }], selectedRepositories: [row("acme/widget", "main")] } }, "custom", "acme/widget", "main");
  expect(typeof notDefault === "string" && notDefault.startsWith("setup:") && notDefault.includes("isDefault: false") && !notDefault.includes(SECRET), "isDefault: false fails closed without echoing secrets");
  const missingDefault = chk({ environment: { name: "base", variables: [{ value: SECRET }], selectedRepositories: [row("acme/widget", "main")] } }, "base", "acme/widget", "main");
  expect(typeof missingDefault === "string" && missingDefault.startsWith("setup:") && !missingDefault.includes(SECRET), "missing isDefault fails closed without echoing secrets");
  for (const [label, raw] of [
    ["null", null],
    ["string", "nope"],
    ["no environment", { selectedRepositories: [] }],
    ["environment without repos", { environment: { name: "base", isDefault: true, variables: [{ value: SECRET }] } }],
    ["repos not an array", { environment: { isDefault: true, selectedRepositories: { fullName: "acme/widget" } } }],
    ["row not an object", { environment: { isDefault: true, selectedRepositories: [SECRET] } }],
  ]) {
    const msg = chk(raw, "base", "acme/widget", "main");
    expect(typeof msg === "string" && msg.startsWith("setup:"), `unknown shape (${label}) fails closed`);
    expect(!String(msg).includes(SECRET), `unknown shape (${label}) never echoes env contents`);
  }
  for (const msg of [wrong, missing, noBranch]) expect(!String(msg).includes(SECRET), "messages never echo env contents");
});

// ---------- F2/F9: wave slug + git check-ref-format ----------

section("waveSlugProblem", () => {
  const { waveSlugProblem: slugProblem } = G;
  const refOk = (ref) => gitRun(tmpRoot, "check-ref-format", ref).status === 0;
  const good = ["w1", "auth-v2", "Wave_3", "a.b", "x".repeat(64), "lockout", "a.locked"];
  const bad = ["", "w1.", "w1.lock", "W1.LOCK", "a..b", "-x", ".x", "_x", "x y", "x~1", "x^", "x:y", "x?", "x*", "x[", "x\\y", "x@{y", "x/y", "x".repeat(65), "sync", "SYNC"];
  for (const s of good) {
    expect(slugProblem(s) === null, `slug "${s}" should be accepted: ${slugProblem(s)}`);
    expect(refOk(`refs/heads/t3-swarm/${s}/run1/candidate`), `git accepts the ref for good slug "${s}"`);
  }
  for (const s of bad) expect(slugProblem(s) !== null, `slug "${s}" must be rejected`);
  // Cross-check: every slug git rejects inside the generated ref is rejected by waveSlugProblem too.
  const probes = [...good, ...bad, "a.", "a.lock", "ab..", "a@b", "a{b}", "a\tb", "x\u007f", ".lock", "a/.b"];
  for (const s of probes) {
    const ref = `refs/heads/t3-swarm/${s}/run1/candidate`;
    if (!refOk(ref)) expect(slugProblem(s) !== null, `git check-ref-format rejects ${JSON.stringify(ref)} but waveSlugProblem accepted ${JSON.stringify(s)}`);
  }
});

// ---------- F2/F9: namespace collisions against a real remote ----------

function world(name) {
  const dir = path.join(tmpRoot, name);
  fs.mkdirSync(dir);
  const remote = path.join(dir, "remote.git");
  git(dir, "init", "--bare", "--quiet", remote);
  const seed = path.join(dir, "seed");
  git(dir, "clone", "--quiet", remote, seed);
  fs.writeFileSync(path.join(seed, "README.md"), "# fixture\n");
  git(seed, "add", "README.md");
  git(seed, "commit", "--quiet", "-m", "base");
  git(seed, "push", "--quiet", "origin", "HEAD:refs/heads/main");
  return { dir, remote, seed };
}
const heads = (w) => G.parseLsRemoteHeads(git(w.dir, "ls-remote", "--heads", w.remote));
const swarmPlan = (wave, run) => {
  const base = `refs/heads/t3-swarm/${wave}/${run}`;
  return { planned: [`${base}/candidate`, `${base}/probe`, `${base}/stabilize/a1`], owned: [base], base };
};

section("namespace: non-default t3-swarm branch", () => {
  const w = world("ns-root");
  git(w.seed, "push", "--quiet", "origin", "HEAD:refs/heads/t3-swarm");
  const h = heads(w);
  expect(h.includes("refs/heads/main") && h.includes("refs/heads/t3-swarm"), `ls-remote parse: ${h.join(", ")}`);
  const { planned, owned } = swarmPlan("w1", "run1");
  const conflicts = G.refNamespaceConflicts(h, planned, owned);
  expect(conflicts.length > 0 && conflicts.every((c) => c.startsWith("refs/heads/t3-swarm ")), `a t3-swarm branch blocks every run ref: ${conflicts.join("; ")}`);
  const msg = G.refConflictMessage("acme/widget", conflicts);
  expect(msg.startsWith("setup: ref namespace conflict on origin (acme/widget)") && msg.includes("git push origin :t3-swarm`"), `remediation names the branch: ${msg}`);
  // The guard is real: git refuses the push the run would make.
  const push = gitRun(w.seed, "push", "origin", `HEAD:${planned[0]}`);
  expect(push.status !== 0, "pushing t3-swarm/w1/run1/candidate next to a t3-swarm branch fails, as the preflight predicts");
  // The sync namespace is blocked by the same branch.
  const sync = G.refNamespaceConflicts(h, ["refs/heads/t3-swarm/sync/run1/candidate"], ["refs/heads/t3-swarm/sync/run1"]);
  expect(sync.length > 0, "a t3-swarm branch blocks sync-upstream too");
});

section("namespace: prefix collision", () => {
  const w = world("ns-prefix");
  git(w.seed, "push", "--quiet", "origin", "HEAD:refs/heads/t3-swarm/w1");
  const h = heads(w);
  const one = swarmPlan("w1", "run1");
  const two = swarmPlan("w2", "run1");
  expect(G.refNamespaceConflicts(h, one.planned, one.owned).length > 0, "branch t3-swarm/w1 blocks wave w1");
  expect(G.refNamespaceConflicts(h, two.planned, two.owned).length === 0, "branch t3-swarm/w1 leaves wave w2 alone");
  expect(gitRun(w.seed, "push", "origin", `HEAD:${one.planned[0]}`).status !== 0, "git refuses the w1 push");
  expect(gitRun(w.seed, "push", "origin", `HEAD:${two.planned[0]}`).status === 0, "git accepts the w2 push");
  // A ref already inside this run's namespace (leftover or collision) is flagged.
  git(w.seed, "push", "--quiet", "origin", "HEAD:refs/heads/t3-swarm/w3/run1/slice-a/a1");
  const three = swarmPlan("w3", "run1");
  const inside = G.refNamespaceConflicts(heads(w), three.planned, three.owned);
  expect(inside.some((c) => c.includes("inside this run's namespace")), `leftover ref in the run namespace: ${inside.join("; ")}`);
  // Descendant of a planned leaf.
  const desc = G.refNamespaceConflicts(["refs/heads/t3-swarm/w4/run1/candidate/x"], swarmPlan("w4", "run1").planned);
  expect(desc.some((c) => c.includes("sits under")), "a branch under a planned leaf ref is flagged");
  // An unrelated branch whose name merely starts the same way is not.
  expect(G.refNamespaceConflicts(["refs/heads/t3-swarm-old", "refs/heads/swarm/w1/run1/candidate"], one.planned, one.owned).length === 0, "t3-swarm-old and legacy swarm/ refs do not collide");
});

section("namespace: sync mirror branch", () => {
  const planned = ["refs/heads/t3-swarm/sync/run1/candidate", "refs/heads/t3-swarm/sync/run1/probe"];
  const mirrorClash = (mirror) => G.refNamespaceConflicts([`refs/heads/${mirror}`], planned, ["refs/heads/t3-swarm"]);
  for (const m of ["t3-swarm", "t3-swarm/sync", "t3-swarm/sync/run1", "t3-swarm/upstream", "t3-swarm/sync/run1/candidate"]) {
    expect(mirrorClash(m).length > 0, `mirror-branch ${m} is refused`);
  }
  for (const m of ["upstream-main", "mirror/upstream", "t3-swarm-mirror"]) expect(mirrorClash(m).length === 0, `mirror-branch ${m} is fine`);
  // On a real remote: a mirror branch named t3-swarm/sync blocks the sync push.
  const w = world("ns-mirror");
  git(w.seed, "push", "--quiet", "origin", "HEAD:refs/heads/t3-swarm/sync");
  expect(G.refNamespaceConflicts(heads(w), planned, ["refs/heads/t3-swarm/sync/run1"]).length > 0, "remote t3-swarm/sync mirror blocks the sync refs");
  expect(gitRun(w.seed, "push", "origin", `HEAD:${planned[0]}`).status !== 0, "git refuses the sync candidate push");
});

section("namespace: stale remote-tracking ref", () => {
  const w = world("ns-stale");
  git(w.seed, "push", "--quiet", "origin", "HEAD:refs/heads/t3-swarm");
  const user = path.join(w.dir, "user");
  git(w.dir, "clone", "--quiet", w.remote, user);
  expect(gitRun(user, "rev-parse", "--verify", "--quiet", "refs/remotes/origin/t3-swarm").status === 0, "user clone tracks origin/t3-swarm");
  // The branch is deleted on the remote; the user's clone keeps a stale tracking ref.
  git(w.seed, "push", "--quiet", "origin", ":refs/heads/t3-swarm");
  const { planned, owned } = swarmPlan("w1", "run1");
  expect(G.refNamespaceConflicts(heads(w), planned, owned).length === 0, "ls-remote (the remote truth) shows no conflict: stale local refs never block a run");
  expect(gitRun(w.seed, "push", "origin", `HEAD:${planned[0]}`).status === 0, "the run's candidate push succeeds");
  // A plain fetch in the stale clone cannot create origin/t3-swarm/... next to origin/t3-swarm.
  const stale = gitRun(user, "fetch", "origin");
  expect(stale.status !== 0, "fetch in a clone with a stale origin/t3-swarm tracking ref fails");
  expect(gitRun(user, "rev-parse", "--verify", "--quiet", "refs/remotes/origin/t3-swarm").status === 0, "nothing deleted the stale ref on its own");
  // Targeted remediation, documented in docs/archive/swarm-mode-spec-v1.md: prune, or delete the one ref.
  const user2 = path.join(w.dir, "user2");
  git(w.dir, "clone", "--quiet", w.remote, user2);
  git(user2, "update-ref", "-d", "refs/remotes/origin/t3-swarm/w1/run1/candidate");
  git(user2, "update-ref", "refs/remotes/origin/t3-swarm", git(user2, "rev-parse", "HEAD"));
  expect(gitRun(user2, "fetch", "origin").status !== 0, "second clone reproduces the stale-ref fetch failure");
  git(user, "remote", "prune", "origin");
  expect(gitRun(user, "fetch", "origin").status === 0, "git remote prune origin fixes the fetch");
  expect(gitRun(user, "rev-parse", "--verify", "--quiet", `refs/remotes/origin/t3-swarm/w1/run1/candidate`).status === 0, "candidate tracked after prune");
  git(user2, "update-ref", "-d", "refs/remotes/origin/t3-swarm");
  expect(gitRun(user2, "fetch", "origin").status === 0, "git update-ref -d refs/remotes/origin/t3-swarm fixes the fetch");
  // A local branch named t3-swarm is never a conflict for remote-tracking refs (and is never touched).
  git(user2, "branch", "t3-swarm");
  expect(gitRun(user2, "fetch", "origin").status === 0, "a local t3-swarm branch does not block fetching origin/t3-swarm/...");
  expect(gitRun(user2, "rev-parse", "--verify", "--quiet", "refs/heads/t3-swarm").status === 0, "the local branch is untouched");
});

// ---------- F3: disk stop ----------

section("diskStopMessage", () => {
  const m = G.diskStopMessage(12.34, 20, "SWARM");
  expect(m.startsWith("capacity: only 12.3 GB free"), `measured free GB: ${m}`);
  expect(m.includes(">= 20 GB") && m.includes("SWARM"), "required GB and the workflow name");
  expect(m.includes("~/t3-refinery") && m.includes("~/.t3/worktrees") && m.includes("du -sh"), "inspection hints");
  expect(!/\brm\b/.test(m), "the message never tells anyone to rm blindly");
});

// ---------- static checks on the workflow sources ----------

section("workflow sources", () => {
  const read = (f) => fs.readFileSync(path.join(repoRoot, f), "utf8");
  const swarm = read("workflows/run-swarm.ts");
  const sync = read("workflows/sync-upstream.ts");
  for (const [name, src] of [["run-swarm.ts", swarm], ["sync-upstream.ts", sync]]) {
    expect(!/refs\/heads\/swarm\/|[`"']swarm\/(?:sync\/|\$\{)/.test(src), `${name}: no legacy swarm/ working refs`);
    expect(!/runCmd\("boat",\s*\["env",\s*"add-repo"|runProc\("boat",\s*\["env",\s*"add-repo"/.test(src), `${name}: never runs boat env add-repo`);
    expect(/boatEnvPreflight\(input\.repo, trunk\)/.test(src), `${name}: checks the Boat env in preflight`);
    expect(/await refPreflight\(/.test(src), `${name}: checks the ref namespace in preflight`);
    expect(/const MIN_FREE_DISK_GB = 20;/.test(src) && /diskStopMessage\(freeGb, MIN_FREE_DISK_GB/.test(src), `${name}: keeps the 20 GB disk stop`);
    expect(/classifyBoatError\("create", r\)/.test(src) && /classifyBoatError\("delete", second\)/.test(src), `${name}: create and delete use the op-aware classifier`);
  }
  const preflight = swarm.indexOf('const pre = yield* step(');
  const earlyTags = swarm.indexOf('yield* tags(["swarm", input.repo, cleanSlug])');
  expect(earlyTags >= 0 && earlyTags < preflight, "Mission Control gets the repo tag before swarm preflight");
  expect(swarm.includes('yield* tags(["swarm", input.repo, cleanSlug, trunk])', preflight), "resolved trunk keeps the repo tag");
  expect(/swarmRefBase[\s\S]*`t3-swarm\/\$\{cleanWaveSlug\(waveSlug\)\}\/\$\{runId\}`/.test(swarm), "run-swarm refs live under t3-swarm/<wave>/<run>");
  expect(/`t3-swarm\/sync\/\$\{runId\}`/.test(sync), "sync-upstream refs live under t3-swarm/sync/<run>");
  expect(/step\(`snapshot\/\$\{name\}`/.test(swarm), "run-swarm keeps snapshot/... step journaling in snap()");
  expect(/Cross-slice export contract/.test(swarm) && /exact exported symbol names and their exact signatures/.test(swarm), "plan-wave carries the cross-slice export contract");
  const a2 = swarm.slice(swarm.indexOf("agent.try(`work/${slice.slug}/a2`"), swarm.indexOf("a2 pushed`"));
  expect(a2.includes("slice.acceptanceCriteria.map"), "the a2 repair brief lists the slice's acceptance criteria");
});

fs.rmSync(tmpRoot, { recursive: true, force: true });
if (failures.length > 0) {
  console.error(`swarm fixtures: ${failures.length} failed, ${passed} passed`);
  for (const f of failures) console.error(`  FAIL ${f}`);
  process.exit(1);
}
console.log(`swarm fixtures: all ${passed} checks passed`);
