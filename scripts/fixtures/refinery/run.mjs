#!/usr/bin/env node
// Failure-injection fixtures for scripts/refinery-land.mjs and scripts/lib/allowlist.mjs.
// Zero dependencies, zero network; Node >= 23.6.
//
//   node scripts/fixtures/refinery/run.mjs
//
// Every scenario builds its own throwaway world under the OS temp dir: a bare "remote.git", a
// "seed" clone that pushes the baseline to main, a "refinery" clone the script runs in, and one
// clone per worker that pushes its slice to refs/heads/t3-swarm/w1/run1/<slice>/a1. Git runs with an
// isolated config (no global or system config), so your identity, hooks and signing settings are
// never used. Covers docs/archive/swarm-mode-spec-v1.md section 9 for Slice S1. Exits 1 on any failure.

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  coveredBy,
  coveredByExact,
  entriesOverlap,
  extractMergeRulesBlock,
  findDisjointViolations,
  hasGlobChars,
  normPath,
} from "../../lib/allowlist.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../../..");
const script = path.join(repoRoot, "scripts", "refinery-land.mjs");
const started = Date.now();
const caseArg = process.argv.indexOf("--case");
const CHILD = caseArg >= 0 ? process.argv[caseArg + 1] : null;
const LEAK_PREFIX = "t3-refinery-";

// Each scenario runs in its own child process (`run.mjs --case <n>`) with its own temp root.
let tmpRoot = null;
let ENV = null;
if (CHILD !== null) {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "kit-refinery-test-"));
  const gitConfig = path.join(tmpRoot, "gitconfig");
  fs.writeFileSync(
    gitConfig,
    "[init]\n\tdefaultBranch = main\n[user]\n\tname = Fixture\n\temail = fixture@example.com\n[commit]\n\tgpgSign = false\n[advice]\n\tdetachedHead = false\n",
  );
  ENV = { ...process.env, GIT_CONFIG_GLOBAL: gitConfig, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" };
  for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"]) delete ENV[k];
}

// ---------- helpers ----------

function git(cwd, ...args) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: ENV });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed in ${cwd}: ${r.stderr}`);
  return r.stdout.trim();
}
function gitInput(cwd, input, ...args) {
  const r = spawnSync("git", args, { cwd, input, encoding: "utf8", env: ENV });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed in ${cwd}: ${r.stderr}`);
  return r.stdout.trim();
}
const remoteRef = (w, ref) => {
  const out = git(w.dir, "ls-remote", w.remote, `refs/heads/${ref}`);
  return out ? out.split("\t")[0] : null;
};
const localRef = (dir, ref) => {
  const r = spawnSync("git", ["rev-parse", "--verify", "--quiet", `refs/heads/${ref}`], { cwd: dir, encoding: "utf8", env: ENV });
  return r.status === 0 ? r.stdout.trim() : null;
};

function refinery(sub, flags = {}) {
  const args = [script, sub];
  for (const [k, v] of Object.entries(flags)) {
    if (v === undefined || v === false) continue;
    if (v === true) args.push(`--${k}`);
    else args.push(`--${k}`, typeof v === "string" ? v : JSON.stringify(v));
  }
  const t0 = Date.now();
  const r = spawnSync(process.execPath, args, { encoding: "utf8", env: ENV });
  let json = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {}
  return { code: r.status, json, stdout: r.stdout, stderr: r.stderr, ms: Date.now() - t0 };
}

function writeFiles(dir, files) {
  for (const [rel, content] of Object.entries(files)) {
    const p = path.join(dir, rel);
    if (content === null) {
      fs.rmSync(p, { force: true });
      continue;
    }
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
  }
}

const CHECK_MJS = `import fs from "node:fs";
import path from "node:path";
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
const files = walk("src");
const broken = files.filter((f) => path.basename(f) === "BREAK");
if (broken.length > 0) {
  console.error("verify failed: " + broken.join(", "));
  process.exit(1);
}
if (process.argv.includes("--full") && files.some((f) => path.basename(f) === "combined-break.mjs")) {
  console.error("full verify failed: combined-break.mjs breaks the combined tree");
  process.exit(1);
}
console.log("verify ok (" + files.length + " files)");
`;

const AGENTS_MD = `# Agent guide

Work through waves.

## Merge rules
- who: swarm
- conditions: deterministic refinery gate
- deploy-on-merge: no
- docs-only-qa-exemption: none
`;

const MATH_TEST = `import test from "node:test";
import assert from "node:assert/strict";
import { add } from "../src/math.mjs";

test("add", () => {
  assert.equal(add(2, 3), 5);
});
`;

const pkg = (patch = {}) =>
  `${JSON.stringify({ name: "fixture-app", version: "1.0.0", private: true, type: "module", scripts: { test: "node --test" }, dependencies: { "left-pad": "1.3.0" }, ...patch }, null, 2)}\n`;

const BASE_FILES = {
  "AGENTS.md": AGENTS_MD,
  "package.json": pkg(),
  "package-lock.json": '{\n  "lockfileVersion": 3\n}\n',
  ".github/workflows/ci.yml": "name: CI\non: push\n",
  "check.mjs": CHECK_MJS,
  "src/button.tsx": "export const Button = 1;\n",
  "src/a/index.mjs": "export const a = 1;\n",
  "src/b/index.mjs": "export const b = 1;\n",
  "src/c/index.mjs": "export const c = 1;\n",
  "src/math.mjs": "export const add = (x, y) => x + y;\n",
  "test/math.test.mjs": MATH_TEST,
};

const CANDIDATE = "t3-swarm/w1/run1/candidate";

function makeWorld(name) {
  const dir = path.join(tmpRoot, name);
  fs.mkdirSync(dir);
  const remote = path.join(dir, "remote.git");
  git(dir, "init", "--quiet", "--bare", "-b", "main", remote);
  const seed = path.join(dir, "seed");
  git(dir, "clone", "--quiet", remote, seed);
  writeFiles(seed, BASE_FILES);
  git(seed, "add", "-A");
  git(seed, "commit", "--quiet", "-m", "baseline");
  git(seed, "push", "--quiet", "origin", "HEAD:refs/heads/main");
  const startSha = git(seed, "rev-parse", "HEAD");
  const refineryDir = path.join(dir, "refinery");
  git(dir, "clone", "--quiet", remote, refineryDir);
  return { name, dir, remote, seed, refinery: refineryDir, startSha, n: 0 };
}

// Clones the remote, edits files on top of `base`, commits and pushes the slice ref.
// `files` maps paths to content (null deletes); `run(dir)` runs extra commands before the commit;
// `index(dir)` runs after `git add -A` (for index-only edits such as case-colliding paths).
function worker(w, slice, { files = {}, run, index, base = w.startSha, message } = {}) {
  const dir = path.join(w.dir, `worker-${slice}-${++w.n}`);
  git(w.dir, "clone", "--quiet", w.remote, dir);
  if (base !== w.startSha) git(dir, "fetch", "--quiet", "origin", `refs/heads/${CANDIDATE}`);
  git(dir, "checkout", "--quiet", "--detach", base);
  writeFiles(dir, files);
  if (run) run(dir);
  git(dir, "add", "-A");
  if (index) index(dir);
  git(dir, "commit", "--quiet", "--allow-empty", "-m", message ?? `work on ${slice}`);
  const sha = git(dir, "rev-parse", "HEAD");
  const ref = `t3-swarm/w1/run1/${slice}/a1`;
  git(dir, "push", "--quiet", "--force", "origin", `HEAD:refs/heads/${ref}`);
  return { slice, ref, sha, base, dir };
}

function indexAdd(dir, rel, content) {
  const blob = gitInput(dir, content, "hash-object", "-w", "--stdin");
  git(dir, "update-index", "--add", "--cacheinfo", `100644,${blob},${rel}`);
}

function integrate(w, wk, flags = {}) {
  return refinery("integrate", {
    "repo-dir": w.refinery,
    trunk: "main",
    "start-sha": w.startSha,
    "candidate-ref": CANDIDATE,
    "worker-ref": wk.ref,
    "worker-sha": wk.sha,
    "worker-base-sha": wk.base,
    "wave-slug": "w1",
    "run-id": "run1",
    "slice-slug": wk.slice,
    "slice-title": `Slice ${wk.slice}`,
    ...flags,
  });
}

function publish(w, candidateSha, flags = {}) {
  return refinery("publish", {
    "repo-dir": w.refinery,
    trunk: "main",
    "start-sha": w.startSha,
    "candidate-sha": candidateSha,
    "candidate-ref": CANDIDATE,
    ...flags,
  });
}

// A process is gone when ps no longer lists it, or lists it as a zombie.
function processGone(pid) {
  const r = spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" });
  const stat = (r.stdout ?? "").trim();
  return stat === "" || stat.startsWith("Z");
}
function waitGone(pid, ms = 3000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (processGone(pid)) return true;
    spawnSync("sleep", ["0.1"]);
  }
  return processGone(pid);
}

// ---------- runner ----------

const cases = [];
const test = (name, fn) => cases.push({ name, fn });

function runCase({ name, fn }) {
  const problems = [];
  const expect = (cond, msg) => {
    if (!cond) problems.push(msg);
    return cond;
  };
  const t0 = Date.now();
  try {
    fn(expect);
  } catch (e) {
    problems.push(`threw: ${e.stack ?? e}`);
  }
  const ms = Date.now() - t0;
  if (problems.length === 0) return { ok: true, text: `PASS ${name} (${ms} ms)` };
  return { ok: false, text: [`FAIL ${name} (${ms} ms)`, ...problems.map((p) => `     - ${p}`)].join("\n") };
}

const show = (r) => `exit ${r.code}; stdout ${r.stdout.trim().slice(0, 1500)}; stderr ${r.stderr.trim().slice(0, 800)}`;
function verdict(expect, r, want) {
  expect(r.code === 0, `expected exit 0 for verdict ${want}: ${show(r)}`);
  return expect(r.json?.verdict === want, `expected verdict ${want}, got ${r.json?.verdict}: ${show(r)}`);
}
const codes = (r) => (r.json?.violations ?? []).map((v) => v.code);

// ---------- 0. shared allowlist module ----------

test("0a. allowlist: normPath, hasGlobChars, entriesOverlap, coveredBy", (expect) => {
  expect(normPath("./src/a/**") === "src/a/", `normPath ./src/a/** -> ${normPath("./src/a/**")}`);
  expect(normPath(" src/x.ts ") === "src/x.ts", "normPath trims");
  expect(hasGlobChars("src/*.ts") && hasGlobChars("src/[ab].ts") && hasGlobChars("src/?.ts"), "glob chars detected");
  expect(!hasGlobChars(normPath("src/a/**")), "a trailing /** normalizes away");
  expect(entriesOverlap("src/Button.tsx", "src/button.tsx"), "case-folded overlap by default");
  expect(!entriesOverlap("src/Button.tsx", "src/button.tsx", { caseInsensitive: false }), "case-sensitive when asked");
  expect(entriesOverlap("src/a/", "src/a/x.ts") && entriesOverlap("src/a", "src/a/x.ts"), "directory overlap");
  expect(!entriesOverlap("src/a/", "src/ab/") && !entriesOverlap("src/a.ts", "src/a.tsx"), "no false prefix overlap");
  expect(coveredBy("src/a/x.ts", ["src/a/"]) && coveredBy("src/a/x.ts", ["src/a/x.ts"]), "subset and equality");
  expect(!coveredBy("src/ab.ts", ["src/a"]) && !coveredBy("src/b/x.ts", ["src/a/"]), "not covered");
  expect(coveredBy("SRC/A/x.ts", ["src/a/"]) && !coveredBy("SRC/A/x.ts", ["src/a/"], { caseInsensitive: false }), "case folding in coveredBy");
  expect(!coveredByExact("src/foo.ts", ["src"]) && !coveredByExact("src/foo.ts", ["src/"]) && !coveredByExact("src/foo.ts", ["src/**"]), "exact: directories never cover");
  expect(coveredByExact("src/foo.ts", ["src/foo.ts"]) && coveredByExact("./SRC/Foo.ts", ["src/foo.ts"]), "exact: equality, case-folded");
  expect(!coveredByExact("SRC/Foo.ts", ["src/foo.ts"], { caseInsensitive: false }) && !coveredByExact("src/foo.tsx", ["src/foo.ts"]), "exact: case-sensitive when asked, no prefix match");
  expect(!coveredBy("src/foo.ts", ["src"], { exact: true }) && coveredBy("src/foo.ts", ["src/foo.ts"], { exact: true }), "coveredBy { exact: true }");
});

test("0b. allowlist: findDisjointViolations", (expect) => {
  const v1 = findDisjointViolations([{ slug: "a", allowlist: ["src/Button.tsx"] }, { slug: "b", allowlist: ["src/button.tsx"] }]);
  expect(v1.some((v) => v.code === "allowlist-overlap"), `Button.tsx vs button.tsx: ${JSON.stringify(v1)}`);
  const v2 = findDisjointViolations([{ slug: "a", allowlist: [] }, { slug: "b", allowlist: ["src/*.ts"] }, { slug: "b", allowlist: ["lib/"] }]);
  const c2 = v2.map((v) => v.code).sort().join(",");
  expect(c2 === "allowlist-glob,duplicate-slug,empty-allowlist", `codes ${c2}`);
  const v3 = findDisjointViolations([{ slug: "a", allowlist: ["./src/a/**"] }, { slug: "b", allowlist: ["src/b/", "src/ab.ts"] }]);
  expect(v3.length === 0, `disjoint plan flagged: ${JSON.stringify(v3)}`);
  const v4 = findDisjointViolations([{ slug: "a", allowlist: ["src/"] }, { slug: "b", allowlist: ["src/b/x.ts"] }]);
  expect(v4.length === 1 && v4[0].code === "allowlist-overlap", "directory vs file overlap");
});

test("0c. allowlist: extractMergeRulesBlock", (expect) => {
  const text = "# Guide\n\n```md\n## Merge rules\n- who: owner-only\n```\n\n## Merge rules\n- who: swarm\n- deploy-on-merge: no\n\n### Note\nkept in the section\n\n## Next\n- who: ignored\n";
  const r = extractMergeRulesBlock(text);
  expect(r.found && r.keys.who === "swarm" && r.keys["deploy-on-merge"] === "no", `keys ${JSON.stringify(r.keys)}`);
  expect(r.headingLines.length === 1 && r.fencedHeadingLines.length === 1, `headings ${JSON.stringify(r)}`);
  expect(r.block.includes("### Note") && !r.block.includes("## Next"), `section bounds: ${r.block}`);
  expect(r.malformedLines.length === 2, `malformed lines ${JSON.stringify(r.malformedLines)}`);
  const crlf = extractMergeRulesBlock(text.replace(/\n/g, "\r\n").replace("- who: swarm", "- who: swarm  "));
  expect(crlf.block === r.block, "CRLF and trailing spaces normalize to the same block");
  expect(extractMergeRulesBlock(text.replace("- who: swarm", "- who: parent")).block !== r.block, "a changed value changes the block");
  expect(!extractMergeRulesBlock("# none\n").found && extractMergeRulesBlock(null).block === null, "missing section");
  expect(r.duplicateKeys.length === 0, `no duplicate keys: ${JSON.stringify(r.duplicateKeys)}`);
  const dup = extractMergeRulesBlock("## Merge rules\n- who: owner-only\n- deploy-on-merge: no\n- WHO: swarm\n");
  expect(dup.keys.who === "owner-only" && dup.duplicateKeys.join() === "who", `a later duplicate never overwrites: ${JSON.stringify(dup)}`);
  const kit = extractMergeRulesBlock(fs.readFileSync(path.join(repoRoot, "AGENTS.md"), "utf8"));
  expect(
    kit.found && kit.keys.who === "owner-only" && kit.keys.conditions &&
      kit.keys["deploy-on-merge"] === "no" && Object.keys(kit.keys).length === 3,
    `kit AGENTS.md merge rules ${JSON.stringify(kit.keys)}`,
  );
});

// ---------- 1-3. happy path, crash-after-integrate replay, crash-after-publish replay ----------

test("1-3. happy path: two disjoint slices integrate, replays are idempotent, publish is atomic", (expect) => {
  const w = makeWorld("happy");
  const a = worker(w, "a", { files: { "src/a/index.mjs": "export const a = 2;\n", "src/a/extra.mjs": "export const extra = true;\n" } });
  const b = worker(w, "b", { files: { "src/b/index.mjs": "export const b = 2;\n" } });

  const r1 = integrate(w, a, { allowlist: ["src/a/"], "verify-cmd": "node check.mjs" });
  if (!verdict(expect, r1, "integrated")) return;
  expect(r1.json.ok === true && r1.json.verified === true && r1.json.pushed === true, `integrated fields ${r1.stdout}`);
  expect(r1.json.previousCandidateSha === w.startSha, "first slice lands on startSha");
  expect(remoteRef(w, CANDIDATE) === r1.json.candidateSha, "candidate ref pushed to remote");
  expect(remoteRef(w, "main") === w.startSha, "trunk untouched by integrate");
  const msg = git(w.refinery, "log", "-1", "--format=%B", r1.json.commitSha);
  expect(msg.startsWith("[wave-w1/a] Slice a\n"), `subject: ${msg}`);
  for (const t of ["Swarm-Wave: w1", "Swarm-Run: run1", "Swarm-Slice: a", `Swarm-Worker-Sha: ${a.sha}`]) expect(msg.includes(t), `missing trailer ${t}`);
  expect(git(w.refinery, "rev-parse", `${r1.json.commitSha}^`) === w.startSha, "squash commit parent is startSha");

  // 2. Crash after integrate: the replay finds the Swarm-Worker-Sha trailer.
  const r1b = integrate(w, a, { allowlist: ["src/a/"], "verify-cmd": "node check.mjs" });
  if (verdict(expect, r1b, "already-integrated")) {
    expect(r1b.json.ok === true && r1b.json.commitSha === r1.json.commitSha && r1b.json.candidateSha === r1.json.candidateSha, `replay ${r1b.stdout}`);
  }

  const r2 = integrate(w, b, { allowlist: ["src/b/"], "verify-cmd": "node check.mjs" });
  if (!verdict(expect, r2, "integrated")) return;
  expect(r2.json.previousCandidateSha === r1.json.candidateSha, "second slice stacks on the first");
  expect(git(w.refinery, "show", `${r2.json.candidateSha}:src/a/extra.mjs`) === "export const extra = true;", "candidate holds slice a");

  const workerRefs = [
    { ref: a.ref, sha: a.sha },
    { ref: b.ref, sha: b.sha },
  ];
  const p = publish(w, r2.json.candidateSha, { "worker-refs-json": workerRefs });
  if (verdict(expect, p, "published")) {
    expect(p.json.ok && p.json.publishedSha === r2.json.candidateSha, `published ${p.stdout}`);
    expect((p.json.cleanupWarnings ?? []).length === 0, `cleanup warnings ${JSON.stringify(p.json.cleanupWarnings)}`);
  }
  expect(remoteRef(w, "main") === r2.json.candidateSha, "trunk advanced to the candidate");
  expect(remoteRef(w, CANDIDATE) === null && localRef(w.refinery, CANDIDATE) === null, "candidate refs deleted");
  expect(remoteRef(w, a.ref) === null && remoteRef(w, b.ref) === null, "worker refs deleted");

  // 3. Crash after publish: remote trunk already at the candidate.
  const p2 = publish(w, r2.json.candidateSha, { "worker-refs-json": workerRefs });
  if (verdict(expect, p2, "already-published")) expect(p2.json.ok === true && p2.json.publishedSha === r2.json.candidateSha, `replay ${p2.stdout}`);
  expect(git(w.refinery, "worktree", "list", "--porcelain").split("\n").filter((l) => l.startsWith("worktree ")).length === 1, "no worktrees left behind");
  expect(!fs.existsSync(path.join(w.refinery, ".git", "t3-refinery.lock")), "lock released");
});

// ---------- 4. human pushes to trunk mid-wave ----------

test("4. trunk moved mid-wave: publish refuses and never clobbers trunk", (expect) => {
  const w = makeWorld("trunk-moved");
  const a = worker(w, "a", { files: { "src/a/index.mjs": "export const a = 3;\n" } });
  const r = integrate(w, a, { allowlist: ["src/a/"] });
  if (!verdict(expect, r, "integrated")) return;
  writeFiles(w.seed, { "README.md": "human edit\n" });
  git(w.seed, "add", "-A");
  git(w.seed, "commit", "--quiet", "-m", "human push");
  git(w.seed, "push", "--quiet", "origin", "HEAD:refs/heads/main");
  const human = git(w.seed, "rev-parse", "HEAD");
  const p = publish(w, r.json.candidateSha, { "worker-refs-json": [{ ref: a.ref, sha: a.sha }] });
  if (verdict(expect, p, "trunk-moved")) expect(p.json.ok === false && p.json.remoteSha === human, `trunk-moved ${p.stdout}`);
  expect(remoteRef(w, "main") === human, "human commit kept on trunk");
  expect(remoteRef(w, CANDIDATE) === r.json.candidateSha && remoteRef(w, a.ref) === a.sha, "candidate and worker refs preserved for recovery");
});

// ---------- 5. policy guard ----------

test("5a. policy guard rejects out-of-allowlist, case-colliding, protected, dependency and Merge rules changes", (expect) => {
  const w = makeWorld("policy");
  const reject = (label, wk, flags, wantCodes, notCodes = []) => {
    const r = integrate(w, wk, flags);
    if (!verdict(expect, r, "policy-reject")) return;
    expect(r.json.ok === false && r.json.candidateSha === w.startSha, `${label}: candidate must not move`);
    for (const c of wantCodes) expect(codes(r).includes(c), `${label}: expected violation ${c}, got ${codes(r).join(", ")}`);
    for (const c of notCodes) expect(!codes(r).includes(c), `${label}: unexpected violation ${c}`);
    return r;
  };

  const out = worker(w, "out", { files: { "src/b/index.mjs": "export const b = 9;\n" } });
  const r1 = reject("outside allowlist", out, { allowlist: ["src/a/"] }, ["outside-allowlist"]);
  expect(r1?.json.violations.some((v) => v.path === "src/b/index.mjs"), "names the stray path");

  const renOut = worker(w, "ren-out", { run: (d) => git(d, "mv", "src/a/index.mjs", "src/lib-a.mjs") });
  const r2 = reject("rename out of allowlist", renOut, { allowlist: ["src/a/"] }, ["outside-allowlist"]);
  expect(r2?.json.violations.map((v) => v.path).join() === "src/lib-a.mjs", `rename-out paths ${JSON.stringify(r2?.json.violations)}`);

  const renIn = worker(w, "ren-in", { run: (d) => git(d, "mv", "src/b/index.mjs", "src/a/b.mjs") });
  const r3 = reject("rename into allowlist", renIn, { allowlist: ["src/a/"] }, ["outside-allowlist"]);
  expect(r3?.json.violations.map((v) => v.path).join() === "src/b/index.mjs", `rename-in paths ${JSON.stringify(r3?.json.violations)}`);

  const caseFile = worker(w, "case-file", { index: (d) => indexAdd(d, "src/Button.tsx", "export const Button = 2;\n") });
  reject("case collision (file)", caseFile, { allowlist: ["src/"] }, ["case-collision"], ["outside-allowlist"]);
  const caseDir = worker(w, "case-dir", { index: (d) => indexAdd(d, "SRC/new.mjs", "export const x = 1;\n") });
  reject("case collision (directory)", caseDir, { allowlist: ["SRC/"] }, ["case-collision"]);

  const rules = worker(w, "rules", { files: { "AGENTS.md": AGENTS_MD.replace("- who: swarm", "- who: parent") } });
  reject("Merge rules edit", rules, { allowlist: ["AGENTS.md"], "allow-protected-paths": true }, ["merge-rules-changed"], ["protected-path"]);
  reject("Merge rules edit (no override)", rules, { allowlist: ["AGENTS.md"] }, ["merge-rules-changed", "protected-path"]);

  const gh = worker(w, "gh", { files: { ".github/workflows/ci.yml": "name: CI\non: [push, pull_request]\n" } });
  reject(".github edit", gh, { allowlist: [".github/"] }, ["protected-path"]);

  const scripts = worker(w, "scripts", { files: { "package.json": pkg({ scripts: { test: "node --test", postinstall: "node evil.mjs" } }) } });
  reject("package.json scripts", scripts, { allowlist: ["package.json"] }, ["protected-scripts"], ["dependency-change"]);

  const lock = worker(w, "lock", { files: { "package-lock.json": '{\n  "lockfileVersion": 3,\n  "packages": {}\n}\n' } });
  reject("lockfile", lock, { allowlist: ["package-lock.json"] }, ["dependency-change"]);

  const deps = worker(w, "deps", { files: { "package.json": pkg({ dependencies: { "left-pad": "1.3.0", "is-odd": "3.0.1" } }) } });
  const r9 = reject("package.json dependencies", deps, { allowlist: ["package.json"] }, ["dependency-change"], ["protected-scripts"]);
  expect(r9?.json.violations.find((v) => v.code === "dependency-change")?.fields?.join() === "dependencies", "names the dependency field");

  const glob = worker(w, "glob", { files: { "src/math.mjs": "export const add = (x, y) => y + x;\n" } });
  reject("glob allowlist", glob, { allowlist: ["src/*.mjs"] }, ["allowlist-glob", "outside-allowlist"]);

  const ws = worker(w, "ws", { files: { "src/a/index.mjs": "export const a = 1;   \n" } });
  reject("diff --check", ws, { allowlist: ["src/a/"] }, ["diff-check"]);

  const moved = worker(w, "moved", { files: { "src/c/index.mjs": "export const c = 2;\n" } });
  worker(w, "moved", { files: { "src/c/index.mjs": "export const c = 3;\n" } });
  reject("worker ref moved after the turn", moved, { allowlist: ["src/c/"] }, ["worker-sha-mismatch"]);

});

test("5b. policy guard admits owner-authorized protected, dependency and AGENTS.md prose changes", (expect) => {
  // Each worker is based on the stale startSha, so every landing after the first is a 3-way apply.
  const w = makeWorld("policy-ok");
  const scripts = worker(w, "scripts", { files: { "package.json": pkg({ scripts: { test: "node --test", lint: "node lint.mjs" } }) } });
  const lock = worker(w, "lock", { files: { "package-lock.json": '{\n  "lockfileVersion": 3,\n  "packages": {}\n}\n' } });
  const okScripts = integrate(w, scripts, { allowlist: ["package.json"], "allow-protected-paths": true });
  verdict(expect, okScripts, "integrated");
  const okLock = integrate(w, lock, { allowlist: ["package-lock.json"], "allow-dep-changes": true });
  verdict(expect, okLock, "integrated");
  const prose = worker(w, "prose", { files: { "AGENTS.md": AGENTS_MD.replace("Work through waves.", "Work through small waves.") } });
  const okProse = integrate(w, prose, { allowlist: ["AGENTS.md"], "allow-protected-paths": true });
  verdict(expect, okProse, "integrated");
  const okNorm = worker(w, "norm", { files: { "src/a/index.mjs": "export const a = 5;\n" } });
  const okN = integrate(w, okNorm, { allowlist: ["./src/a/**"] });
  if (verdict(expect, okN, "integrated")) expect(okN.json.previousCandidateSha === okProse.json?.candidateSha, "slices stack in order");
});

// ---------- 6. Base-Test Replay ----------

const BROKEN_MATH = "export const add = (x, y) => x * y;\n";

test("Sequential stages protect inherited tests and reject workers on a stale base", (expect) => {
  const w = makeWorld("stage-tests");
  const flags = { allowlist: ["src/"], "base-test-cmd": "node --test {files}" };
  const first = worker(w, "foundation", { files: {
    "src/extra.test.mjs": MATH_TEST.replaceAll("add", "plus"), "src/math.mjs": "export const add = (x, y) => x + y;\nexport const plus = add;\n",
    "src/math_test.go": "package example", "src/test_math.py": "assert True",
  } });
  const result = integrate(w, first, flags);
  if (!verdict(expect, result, "integrated")) return;
  const base = result.json.candidateSha;
  const stale = worker(w, "stale", { files: { "src/new.mjs": "export {}" } });
  verdict(expect, integrate(w, stale, { ...flags, "worker-base-sha": base }), "policy-reject");
  for (const file of ["src/math_test.go", "src/test_math.py"]) {
    const drop = worker(w, "drop", { base, files: { [file]: null } });
    verdict(expect, integrate(w, drop, flags), "test-integrity-reject");
  }
  const weaken = worker(w, "weaken", { base, files: { "src/math.mjs": BROKEN_MATH, "src/extra.test.mjs": "// disabled" } });
  verdict(expect, integrate(w, weaken, flags), "test-integrity-reject");
  for (const entry of ["src", "src/", "src/*.mjs", "src/missing.test.mjs"]) {
    const rejected = integrate(w, weaken, { ...flags, "test-contract-changes": [entry] });
    if (verdict(expect, rejected, "policy-reject"))
      expect(rejected.json.reason === "invalid-test-contract-change", rejected.stdout);
  }
  const refine = worker(w, "refine", { base, files: {
    "src/math.mjs": "export const add = (x, y) => x + y;\nexport const sum = add;\n",
    "src/extra.test.mjs": MATH_TEST.replaceAll("add", "sum"),
  } });
  const contractFlags = { ...flags, "verify-cmd": "node --test" };
  verdict(expect, integrate(w, refine, contractFlags), "test-integrity-reject");
  verdict(expect, integrate(w, refine, { ...contractFlags, "test-contract-changes": ["src/extra.test.mjs"] }), "integrated");
  const valid = worker(w, "wire", { base, files: { "src/new.mjs": "export {}" } });
  verdict(expect, integrate(w, valid, flags), "integrated");
});

test("6a. Base-Test Replay: weakened, skipped or deleted tests are rejected; an honest refactor passes", (expect) => {
  const w = makeWorld("tests");
  const flags = { allowlist: ["src/math.mjs", "test/"], "base-test-cmd": "node --test {files}" };

  const weaken = worker(w, "weaken", { files: { "src/math.mjs": BROKEN_MATH, "test/math.test.mjs": MATH_TEST.replace("add(2, 3), 5", "add(2, 3), 6") } });
  const r1 = integrate(w, weaken, flags);
  if (verdict(expect, r1, "test-integrity-reject")) {
    expect(r1.json.reason === "base-test-replay-failed" && r1.json.files?.join() === "test/math.test.mjs", `weaken ${r1.stdout}`);
    expect(r1.json.candidateSha === w.startSha, "candidate unchanged");
  }

  const skip = worker(w, "skip", { files: { "src/math.mjs": BROKEN_MATH, "test/math.test.mjs": MATH_TEST.replace('test("add"', 'test.skip("add"') } });
  verdict(expect, integrate(w, skip, flags), "test-integrity-reject");

  const del = worker(w, "del", { files: { "test/math.test.mjs": null } });
  const r3 = integrate(w, del, flags);
  if (verdict(expect, r3, "test-integrity-reject")) expect(codes(r3).join() === "test-deleted", `delete ${r3.stdout}`);

  const ren = worker(w, "ren", { run: (d) => git(d, "mv", "test/math.test.mjs", "test/add.test.mjs") });
  const r4 = integrate(w, ren, flags);
  if (verdict(expect, r4, "test-integrity-reject")) expect(r4.json.violations?.[0]?.path === "test/math.test.mjs", `rename ${r4.stdout}`);

  // Honest refactor: the startSha test still passes against the new code.
  const honest = worker(w, "honest", {
    files: {
      "src/math.mjs": "export function add(x, y) {\n  return x + y;\n}\n",
      "test/math.test.mjs": MATH_TEST.replace("assert.equal(add(2, 3), 5);", "for (const [x, y, z] of [[2, 3, 5], [1, 1, 2]]) assert.equal(add(x, y), z);"),
    },
  });
  const r5 = integrate(w, honest, flags);
  if (verdict(expect, r5, "integrated")) expect(r5.json.baseTestReplay?.status === "passed", `replay status ${JSON.stringify(r5.json.baseTestReplay)}`);

});

test("6b. Base-Test Replay: the same weakening declared in testContractChanges is the owner's call", (expect) => {
  const flags = { allowlist: ["src/math.mjs", "test/"], "base-test-cmd": "node --test {files}" };
  const w2 = makeWorld("tests-contract");
  const declared = worker(w2, "declared", { files: { "src/math.mjs": BROKEN_MATH, "test/math.test.mjs": MATH_TEST.replace("add(2, 3), 5", "add(2, 3), 6") } });
  const r6 = integrate(w2, declared, { ...flags, "test-contract-changes": ["test/math.test.mjs"] });
  if (verdict(expect, r6, "integrated")) expect(r6.json.baseTestReplay?.status === "not-needed", `contract replay ${JSON.stringify(r6.json.baseTestReplay)}`);
});

test("6c. Base-Test Replay is on by default: --verify-cmd stands in, no command rejects, contract entries must be exact files", (expect) => {
  const w = makeWorld("tests-default");
  const weaken = worker(w, "weaken", { files: { "src/math.mjs": BROKEN_MATH, "test/math.test.mjs": MATH_TEST.replace("add(2, 3), 5", "add(2, 3), 6") } });
  const allowlist = ["src/math.mjs", "test/"];

  // No --base-test-cmd: --verify-cmd replays the startSha test against the new code.
  const r1 = integrate(w, weaken, { allowlist, "verify-cmd": "node --test" });
  if (verdict(expect, r1, "test-integrity-reject")) {
    expect(r1.json.reason === "base-test-replay-failed" && r1.json.failingCommand === "node --test", `verify-cmd fallback ${r1.stdout}`);
    expect(r1.json.candidateSha === w.startSha, "candidate unchanged");
  }

  // Neither command: the modified test cannot be checked, so the slice is rejected, not skipped.
  const r2 = integrate(w, weaken, { allowlist });
  if (verdict(expect, r2, "test-integrity-reject")) {
    expect(r2.json.reason === "base-test-replay-unavailable" && r2.json.files?.join() === "test/math.test.mjs", `no command ${r2.stdout}`);
  }

  // Directory, unknown and glob entries in testContractChanges are refused.
  for (const entry of ["test/", "test", "test/missing.test.mjs", "test/*.mjs"]) {
    const r = integrate(w, weaken, { allowlist, "test-contract-changes": [entry], "verify-cmd": "node --test" });
    if (verdict(expect, r, "policy-reject")) {
      expect(codes(r).join() === "invalid-test-contract-change" && r.json.violations[0].path === normPath(entry), `contract ${entry}: ${r.stdout}`);
    }
  }

  // An honest change with --verify-cmd only replays and passes.
  const honest = worker(w, "honest", {
    files: {
      "src/math.mjs": "export function add(x, y) {\n  return x + y;\n}\n",
      "test/math.test.mjs": MATH_TEST.replace("assert.equal(add(2, 3), 5);", "assert.equal(add(2, 3), 5);\n  assert.equal(add(1, 1), 2);"),
    },
  });
  const r3 = integrate(w, honest, { allowlist, "verify-cmd": "node --test" });
  if (verdict(expect, r3, "integrated")) {
    expect(r3.json.baseTestReplay?.status === "passed" && r3.json.baseTestReplay?.command === "verify-cmd", `replay ${JSON.stringify(r3.json.baseTestReplay)}`);
  }
});

// ---------- 7-8. verify failure and process-group cleanup ----------

test("7. verify-fail leaves the candidate ref where it was", (expect) => {
  const w = makeWorld("verify");
  const b = worker(w, "b", { files: { "src/b/index.mjs": "export const b = 4;\n" } });
  const r1 = integrate(w, b, { allowlist: ["src/b/"], "verify-cmd": "node check.mjs" });
  if (!verdict(expect, r1, "integrated")) return;
  const a = worker(w, "a", { files: { "src/a/BREAK": "boom\n" } });
  const r2 = integrate(w, a, { allowlist: ["src/a/"], "verify-cmd": "node check.mjs" });
  if (verdict(expect, r2, "verify-fail")) {
    expect(r2.json.ok === false && r2.json.exitCode === 1 && r2.json.failingCommand === "node check.mjs", `verify-fail ${r2.stdout}`);
    expect(r2.json.stderrTail.includes("verify failed: src/a/BREAK"), `stderr tail ${r2.json.stderrTail}`);
    expect(r2.json.candidateSha === r1.json.candidateSha && /^[0-9a-f]{40}$/.test(r2.json.attemptedCommitSha ?? ""), "reports the unchanged candidate");
  }
  expect(remoteRef(w, CANDIDATE) === r1.json.candidateSha && localRef(w.refinery, CANDIDATE) === r1.json.candidateSha, "candidate ref not advanced");
});

test("8. process group: a hanging verify is killed on timeout and leftover background jobs never leak", (expect) => {
  const w = makeWorld("pgroup");
  const pidA = path.join(tmpRoot, "pid-timeout");
  const c = worker(w, "c", { files: { "src/c/index.mjs": "export const c = 5;\n" } });
  const r1 = integrate(w, c, { allowlist: ["src/c/"], "verify-cmd": `sleep 30 & echo $! > '${pidA}'; wait`, "verify-timeout-ms": "1500" });
  if (verdict(expect, r1, "verify-fail")) expect(r1.json.timedOut === true && r1.json.reason === "verify-timeout", `timeout ${r1.stdout}`);
  expect(r1.ms < 10_000, `returned after ${r1.ms} ms`);
  const pid1 = Number(fs.readFileSync(pidA, "utf8").trim());
  expect(pid1 > 0 && waitGone(pid1), `background sleep ${pid1} still running after timeout`);
  expect(remoteRef(w, CANDIDATE) === null, "no candidate after a timed-out verify");

  const pidB = path.join(tmpRoot, "pid-exit");
  const r2 = integrate(w, c, { allowlist: ["src/c/"], "verify-cmd": `sleep 30 & echo $! > '${pidB}'; echo started` });
  verdict(expect, r2, "integrated");
  expect(r2.ms < 10_000, `returned after ${r2.ms} ms with a background job holding the pipes`);
  const pid2 = Number(fs.readFileSync(pidB, "utf8").trim());
  expect(pid2 > 0 && waitGone(pid2), `background sleep ${pid2} outlived a passing verify`);
});

// ---------- 9. bisect ----------

test("9. bisect drops only the slice that breaks the combined tree and rebuilds the candidate", (expect) => {
  const w = makeWorld("bisect");
  const slices = [
    worker(w, "a", { files: { "src/a/index.mjs": "export const a = 7;\n" } }),
    worker(w, "b", { files: { "src/b/combined-break.mjs": "export const breaks = true;\n" } }),
    worker(w, "c", { files: { "src/c/index.mjs": "export const c = 7;\n" } }),
  ];
  let cand = null;
  for (const s of slices) {
    const r = integrate(w, s, { allowlist: [`src/${s.slice}/`], "verify-cmd": "node check.mjs" });
    if (!verdict(expect, r, "integrated")) return;
    cand = r.json.candidateSha;
  }
  const bisect = (cmd, candidateSha = cand) =>
    refinery("bisect", { "repo-dir": w.refinery, "start-sha": w.startSha, "candidate-sha": candidateSha, "candidate-ref": CANDIDATE, "verify-cmd": cmd });

  const red = bisect("exit 1");
  if (verdict(expect, red, "bisect-failed")) expect(red.json.reason === "baseline-red", `baseline ${red.stdout}`);
  expect(remoteRef(w, CANDIDATE) === cand, "bisect-failed leaves the candidate alone");

  const r = bisect("node check.mjs --full");
  if (!verdict(expect, r, "bisected")) return;
  expect(r.json.droppedSlices.map((d) => d.slug).join() === "b" && r.json.droppedSlices[0].reason === "verify-fail", `dropped ${JSON.stringify(r.json.droppedSlices)}`);
  expect(r.json.keptSlices.map((k) => k.slug).join() === "a,c", `kept ${JSON.stringify(r.json.keptSlices)}`);
  expect(r.json.previousCandidateSha === cand && r.json.candidateSha !== cand, "candidate rebuilt");
  expect(remoteRef(w, CANDIDATE) === r.json.candidateSha && localRef(w.refinery, CANDIDATE) === r.json.candidateSha, "candidate ref updated");
  const log = git(w.refinery, "log", "--format=%B", `${w.startSha}..${r.json.candidateSha}`);
  expect(log.includes("Swarm-Slice: a") && log.includes("Swarm-Slice: c") && !log.includes("Swarm-Slice: b"), `rebuilt trailers: ${log}`);
  const v = refinery("verify-baseline", { "repo-dir": w.refinery, sha: r.json.candidateSha, "verify-cmd": "node check.mjs --full" });
  verdict(expect, v, "baseline-ok");

  // Crash-safe receipt: a rerun with the original candidate replays the journaled result.
  const receipt = path.join(w.refinery, ".git", "t3-bisect-receipts", `${cand}.json`);
  expect(fs.existsSync(receipt) && JSON.parse(fs.readFileSync(receipt, "utf8")).rebuiltCandidateSha === r.json.candidateSha, "bisect receipt journaled");
  const again = bisect("node check.mjs --full");
  if (verdict(expect, again, "bisected")) {
    expect(again.json.replayed === true && again.json.candidateSha === r.json.candidateSha, `replay ${again.stdout}`);
    expect(JSON.stringify(again.json.keptSlices) === JSON.stringify(r.json.keptSlices) && JSON.stringify(again.json.droppedSlices) === JSON.stringify(r.json.droppedSlices), "replay reports the same slices");
  }
  // Crash between the receipt and the ref update: both refs still at the original candidate.
  git(w.refinery, "update-ref", `refs/heads/${CANDIDATE}`, cand);
  git(w.refinery, "push", "--quiet", "--force", "origin", `${cand}:refs/heads/${CANDIDATE}`);
  const resumed = bisect("node check.mjs --full");
  if (verdict(expect, resumed, "bisected")) expect(resumed.json.replayed === true && resumed.json.candidateSha === r.json.candidateSha, `resume ${resumed.stdout}`);
  expect(remoteRef(w, CANDIDATE) === r.json.candidateSha && localRef(w.refinery, CANDIDATE) === r.json.candidateSha, "replay synced both candidate refs");

  verdict(expect, bisect("node check.mjs --full", r.json.candidateSha), "candidate-green");
  const p = publish(w, r.json.candidateSha);
  if (verdict(expect, p, "published")) expect(remoteRef(w, "main") === r.json.candidateSha, "rebuilt candidate published");
});

// ---------- 9a. bisect aborts on a verifier infrastructure failure ----------

test("9a. bisect: a verifier infra failure (exit 98 + T3-SWARM-INFRA) aborts with exit 1, no receipt, candidate untouched", (expect) => {
  const w = makeWorld("bisect-infra");
  let cand = null;
  for (const slug of ["a", "b", "c"]) {
    const r = integrate(w, worker(w, slug, { files: { [`src/${slug}/infra-${slug}.mjs`]: `export const ${slug}Infra = 1;\n` } }), { allowlist: [`src/${slug}/`], "verify-cmd": "node check.mjs" });
    if (!verdict(expect, r, "integrated")) return;
    cand = r.json.candidateSha;
  }
  // startSha passes, the candidate tip fails, and the first midpoint the bisect probes hits a dead verifier VM.
  const verifyScript = path.join(w.dir, "infra-verify.sh");
  fs.writeFileSync(
    verifyScript,
    `head=$(git rev-parse HEAD)\nif [ "$head" = "${w.startSha}" ]; then exit 0; fi\nif [ "$head" = "${cand}" ]; then echo "tip red" >&2; exit 1; fi\necho "T3-SWARM-INFRA: vm-expired: the Boat verifier VM stopped or expired" >&2\nexit 98\n`,
  );
  const localBefore = localRef(w.refinery, CANDIDATE);
  const r = refinery("bisect", { "repo-dir": w.refinery, "start-sha": w.startSha, "candidate-sha": cand, "candidate-ref": CANDIDATE, "verify-cmd": `sh ${verifyScript}` });
  expect(r.code === 1 && r.stdout === "", `infra abort exits 1 with nothing on stdout: ${show(r)}`);
  expect(r.stderr.includes("verifier infrastructure failure"), `stderr names the infra failure: ${r.stderr}`);
  const receipts = path.join(w.refinery, ".git", "t3-bisect-receipts");
  expect(!fs.existsSync(path.join(receipts, `${cand}.json`)), "no bisect receipt written");
  expect(remoteRef(w, CANDIDATE) === cand && localRef(w.refinery, CANDIDATE) === localBefore, "candidate refs untouched");

  // Exit 97 with no marker at the tip aborts the same way, before any verdict.
  const bare = refinery("bisect", { "repo-dir": w.refinery, "start-sha": w.startSha, "candidate-sha": cand, "candidate-ref": CANDIDATE, "verify-cmd": "exit 97" });
  expect(bare.code === 1 && bare.stdout === "", `exit 97 aborts: ${show(bare)}`);
  expect(!fs.existsSync(path.join(receipts, `${cand}.json`)) && remoteRef(w, CANDIDATE) === cand, "exit 97: no receipt, candidate untouched");

  // Marker followed by >4,500 chars and exit 1 still aborts (must not be lost to tail truncation).
  const longScript = path.join(w.dir, "infra-long.sh");
  fs.writeFileSync(
    longScript,
    `head=$(git rev-parse HEAD)\nif [ "$head" = "${w.startSha}" ]; then exit 0; fi\nif [ "$head" = "${cand}" ]; then echo "tip red" >&2; exit 1; fi\nnode -e 'process.stderr.write("T3-SWARM-INFRA: vm-expired\\n" + "x".repeat(4500) + "\\n"); process.exit(1);'\n`,
  );
  const longRes = refinery("bisect", { "repo-dir": w.refinery, "start-sha": w.startSha, "candidate-sha": cand, "candidate-ref": CANDIDATE, "verify-cmd": `sh ${longScript}` });
  expect(longRes.code === 1 && longRes.stdout === "", `truncated-tail marker aborts: ${show(longRes)}`);
  expect(!fs.existsSync(path.join(receipts, `${cand}.json`)) && remoteRef(w, CANDIDATE) === cand, "truncated-tail marker: no receipt, candidate untouched");
});

// ---------- 9b. expected candidate SHA and strict replay identity ----------

test("9b. --expected-candidate-sha: moved candidates are refused; replay needs run, slice, worker SHA and parent", (expect) => {
  const w = makeWorld("expected");
  const a = worker(w, "a", { files: { "src/a/index.mjs": "export const a = 11;\n" } });
  const b = worker(w, "b", { files: { "src/b/index.mjs": "export const b = 11;\n" } });
  const r1 = integrate(w, a, { allowlist: ["src/a/"], "expected-candidate-sha": w.startSha });
  if (!verdict(expect, r1, "integrated")) return;

  // b still expects startSha, but a has landed since: candidate-moved, nothing changes.
  const moved = integrate(w, b, { allowlist: ["src/b/"], "expected-candidate-sha": w.startSha });
  if (verdict(expect, moved, "candidate-moved")) {
    expect(moved.json.ok === false && moved.json.expectedCandidateSha === w.startSha && moved.json.actualCandidateSha === r1.json.candidateSha, `moved ${moved.stdout}`);
  }
  expect(remoteRef(w, CANDIDATE) === r1.json.candidateSha, "candidate untouched by candidate-moved");

  // a's own replay with the same expectation: one squash commit on startSha with a's trailers.
  const replay = integrate(w, a, { allowlist: ["src/a/"], "expected-candidate-sha": w.startSha });
  if (verdict(expect, replay, "already-integrated")) expect(replay.json.commitSha === r1.json.commitSha, `replay ${replay.stdout}`);

  // Same worker SHA under another run or slice is not this slice's landing.
  const otherRun = integrate(w, a, { allowlist: ["src/a/"], "expected-candidate-sha": w.startSha, "run-id": "run2" });
  verdict(expect, otherRun, "candidate-moved");
  const otherSlice = integrate(w, { ...a, slice: "a2" }, { allowlist: ["src/a/"], "expected-candidate-sha": w.startSha });
  verdict(expect, otherSlice, "candidate-moved");
  const noPinOtherRun = integrate(w, a, { allowlist: ["src/a/"], "run-id": "run2" });
  expect(noPinOtherRun.json?.verdict !== "already-integrated" && noPinOtherRun.json?.ok === false, `unpinned replay under another run: ${show(noPinOtherRun)}`);

  // A wrong parent: the right trailers on top of a different expected SHA do not count.
  const b1 = integrate(w, b, { allowlist: ["src/b/"], "expected-candidate-sha": r1.json.candidateSha });
  if (!verdict(expect, b1, "integrated")) return;
  const wrongParent = integrate(w, b, { allowlist: ["src/b/"], "expected-candidate-sha": w.startSha });
  verdict(expect, wrongParent, "candidate-moved");
  const rightParent = integrate(w, b, { allowlist: ["src/b/"], "expected-candidate-sha": r1.json.candidateSha });
  verdict(expect, rightParent, "already-integrated");

  const bad = integrate(w, b, { allowlist: ["src/b/"], "expected-candidate-sha": "abc" });
  expect(bad.code === 2 && bad.stdout === "", `bad expected sha: ${show(bad)}`);
});

// ---------- 9c. exact-file seam allowlist ----------

test("9c. --exact-allowlist names single files only, never directories; both sides of a rename are checked", (expect) => {
  const w = makeWorld("exact");
  const foo = worker(w, "foo", { files: { "src/foo.ts": "export const foo = 1;\n" } });
  for (const exact of [["src"], ["src/"], ["src/**"]]) {
    const r = integrate(w, foo, { allowlist: [], "exact-allowlist": exact });
    if (verdict(expect, r, "policy-reject")) expect(codes(r).join() === "outside-allowlist" && r.json.violations[0].path === "src/foo.ts", `exact ${JSON.stringify(exact)}: ${r.stdout}`);
  }
  const both = worker(w, "both", { files: { "src/foo.ts": "export const foo = 2;\n", "src/bar.ts": "export const bar = 2;\n" } });
  const r2 = integrate(w, both, { allowlist: [], "exact-allowlist": ["src/foo.ts"] });
  if (verdict(expect, r2, "policy-reject")) expect(r2.json.violations.map((v) => v.path).join() === "src/bar.ts", `only bar is outside: ${r2.stdout}`);
  const ren = worker(w, "ren", { run: (d) => git(d, "mv", "src/button.tsx", "src/foo.ts") });
  const r3 = integrate(w, ren, { allowlist: [], "exact-allowlist": ["src/foo.ts"] });
  if (verdict(expect, r3, "policy-reject")) expect(r3.json.violations.map((v) => v.path).join() === "src/button.tsx", `rename source checked: ${r3.stdout}`);
  // Directory --allowlist entries still work next to exact seams.
  const mixed = worker(w, "mixed", { files: { "src/foo.ts": "export const foo = 3;\n", "src/a/index.mjs": "export const a = 12;\n" } });
  verdict(expect, integrate(w, mixed, { allowlist: ["src/a/"], "exact-allowlist": ["src/foo.ts"] }), "integrated");
  const ok = worker(w, "foo-ok", { base: localRef(w.refinery, CANDIDATE), files: { "src/foo.ts": "export const foo = 4;\n" } });
  verdict(expect, integrate(w, ok, { allowlist: [], "exact-allowlist": ["src/foo.ts"] }), "integrated");
});

// ---------- 10. verify-baseline ----------

test("10. verify-baseline tells a green baseline from a red one", (expect) => {
  const w = makeWorld("baseline");
  const green = refinery("verify-baseline", { "repo-dir": w.refinery, sha: w.startSha, "verify-cmd": "node check.mjs" });
  if (verdict(expect, green, "baseline-ok")) expect(green.json.ok === true && green.json.stdoutTail.includes("verify ok"), `green ${green.stdout}`);
  writeFiles(w.seed, { "src/BREAK": "red\n" });
  git(w.seed, "add", "-A");
  git(w.seed, "commit", "--quiet", "-m", "red");
  git(w.seed, "push", "--quiet", "origin", "HEAD:refs/heads/red");
  const redSha = git(w.seed, "rev-parse", "HEAD");
  git(w.refinery, "fetch", "--quiet", "origin", "red");
  const red = refinery("verify-baseline", { "repo-dir": w.refinery, sha: redSha, "verify-cmd": "node check.mjs" });
  if (verdict(expect, red, "baseline-red")) expect(red.json.ok === false && red.json.exitCode === 1 && red.json.sha === redSha, `red ${red.stdout}`);
});

// ---------- 11. CLI contract, lock ----------

test("11. exit codes: usage errors exit 2, crashes exit 1, both with nothing on stdout", (expect) => {
  const w = makeWorld("cli");
  const none = refinery("", {});
  expect(spawnSync(process.execPath, [script], { encoding: "utf8" }).status === 2, "no subcommand exits 2");
  expect(none.code === 2, `empty subcommand exit ${none.code}`);
  const missing = refinery("integrate", { "repo-dir": w.refinery });
  expect(missing.code === 2 && missing.stdout === "", `missing flags: ${show(missing)}`);
  const badSha = refinery("publish", { "repo-dir": w.refinery, trunk: "main", "start-sha": "abc", "candidate-sha": w.startSha });
  expect(badSha.code === 2 && badSha.stdout === "", `bad sha: ${show(badSha)}`);
  const noRepo = refinery("verify-baseline", { "repo-dir": path.join(w.dir, "nope"), sha: w.startSha, "verify-cmd": "true" });
  expect(noRepo.code === 2, `missing repo dir: ${show(noRepo)}`);
  const crash = publish(w, w.startSha, { remote: "no-such-remote" });
  expect(crash.code === 1 && crash.stdout === "" && crash.stderr.includes("unexpected failure"), `crash: ${show(crash)}`);
  const viaInput = path.join(w.dir, "input.json");
  fs.writeFileSync(viaInput, JSON.stringify({ repoDir: w.refinery, sha: w.startSha, verifyCmd: "node check.mjs" }));
  verdict(expect, refinery("verify-baseline", { input: viaInput }), "baseline-ok");
});

test("11b. lock: a live holder blocks (exit 1), a dead holder's stale lock is taken over and released", (expect) => {
  const w = makeWorld("lock");
  const lockFile = path.join(w.refinery, ".git", "t3-refinery.lock");
  const a = worker(w, "a", { files: { "src/a/index.mjs": "export const a = 8;\n" } });
  fs.writeFileSync(lockFile, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), host: os.hostname(), token: "live" }));
  const held = integrate(w, a, { allowlist: ["src/a/"], "lock-timeout-ms": "400" });
  expect(held.code === 1 && held.stdout === "" && held.stderr.includes("lock"), `live lock: ${show(held)}`);
  expect(JSON.parse(fs.readFileSync(lockFile, "utf8")).token === "live", "a live lock is never stolen");

  const dead = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" });
  fs.writeFileSync(lockFile, JSON.stringify({ pid: Number(dead.stdout), startedAt: new Date().toISOString(), host: os.hostname(), token: "dead" }));
  verdict(expect, integrate(w, a, { allowlist: ["src/a/"] }), "integrated");
  expect(!fs.existsSync(lockFile), "lock released after the run");
});

// ---------- 12. hygiene ----------

test("12. CI hygiene rules pass on the refinery files; the CLI is executable", (expect) => {
  const ci = fs.readFileSync(path.join(repoRoot, ".github", "workflows", "ci.yml"), "utf8");
  expect(ci.includes("node scripts/check-hygiene.mjs"), "ci.yml runs the hygiene checks");
  const r = spawnSync(process.execPath, [path.join(repoRoot, "scripts", "check-hygiene.mjs")], { encoding: "utf8" });
  expect(r.status === 0, `hygiene exit ${r.status}\n${r.stdout}${r.stderr}`);
  for (const rel of [path.join("scripts", "refinery-land.mjs"), path.join("scripts", "fixtures", "refinery", "run.mjs")]) {
    const p = path.join(repoRoot, rel);
    expect((fs.statSync(p).mode & 0o111) !== 0, `${rel} is not executable`);
    expect(fs.readFileSync(p, "utf8").startsWith("#!/usr/bin/env node\n"), `${rel} shebang`);
  }
  expect(ci.includes("node scripts/fixtures/refinery/run.mjs"), "ci.yml runs the refinery fixtures");
});

// ---------- done ----------

if (CHILD !== null) {
  const c = cases[Number(CHILD)];
  const r = c ? runCase(c) : { ok: false, text: `FAIL no case #${CHILD}` };
  fs.rmSync(tmpRoot, { recursive: true, force: true });
  console.log(r.text);
  process.exit(r.ok ? 0 : 1);
}

const tmpBefore = new Set(fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith(LEAK_PREFIX)));
const runChild = (i) =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "--case", String(i)], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (c) => (out += c));
    child.stderr.on("data", (c) => (out += c));
    child.on("close", (code) => resolve({ ok: code === 0, text: out.trimEnd() || `FAIL ${cases[i].name}: exit ${code}, no output` }));
  });
const results = new Array(cases.length);
let next = 0;
const workers = Array.from({ length: Math.min(cases.length, Math.max(2, os.availableParallelism())) }, async () => {
  while (next < cases.length) {
    const i = next++;
    results[i] = await runChild(i);
  }
});
await Promise.all(workers);
let failed = 0;
for (const r of results) {
  if (!r.ok) failed++;
  console.log(r.text);
}
const leaked = fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith(LEAK_PREFIX) && !tmpBefore.has(f));
if (leaked.length > 0) {
  failed++;
  console.log(`FAIL temp worktrees leaked: ${leaked.join(", ")}`);
} else {
  console.log("PASS no temp worktrees leaked");
}
const total = cases.length + 1;
console.log(`${total - failed}/${total} refinery fixtures passed in ${((Date.now() - started) / 1000).toFixed(1)} s`);
process.exit(failed === 0 ? 0 : 1);
