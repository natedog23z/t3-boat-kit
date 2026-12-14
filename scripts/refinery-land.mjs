#!/usr/bin/env node
// SWARM Refinery: the single deterministic writer that lands worker slices onto a wave's
// candidate ref and publishes the verified candidate to trunk with one compare-and-swap push.
// Zero dependencies; Node >= 23.6. See docs/archive/swarm-mode-spec-v1.md section 5.
//
//   node scripts/refinery-land.mjs <subcommand> [flags]      (or --input <json-file> with camelCase keys)
//
//   integrate        land one slice on the candidate ref (never on trunk)
//     --repo-dir <dir> --trunk <branch> --start-sha <sha> --candidate-ref <branch>
//     --worker-ref <branch> --worker-sha <sha> --worker-base-sha <sha>
//     --wave-slug <slug> --run-id <id> --slice-slug <slug> --slice-title <text>
//     --allowlist <json-array|file> [--exact-allowlist <json-array|file>]
//     [--test-contract-changes <json-array|file>] [--expected-candidate-sha <sha>]
//     [--remote origin] [--allow-protected-paths] [--allow-dep-changes]
//     [--verify-cmd <cmd>] [--verify-timeout-ms 300000]
//     [--base-test-cmd <cmd with optional {files}>] [--base-test-timeout-ms <ms>]
//     [--skip-push-candidate]
//     --allowlist entries name files or directories (a directory covers everything under it);
//     --exact-allowlist entries name single files only and never cover anything below them (for
//     outside-lab seams). --allowlist may be [] when --exact-allowlist is given. Every
//     --test-contract-changes entry must be an exact test file that exists at --start-sha.
//     A modified pre-existing test is replayed (startSha version against the new code) with
//     --base-test-cmd, or --verify-cmd when no --base-test-cmd is given; with neither the slice
//     is rejected (base-test-replay-unavailable). With --expected-candidate-sha the candidate tip
//     must be that SHA, or one squash commit on it carrying this slice's Swarm-Run, Swarm-Slice
//     and Swarm-Worker-Sha trailers (already-integrated); anything else is candidate-moved.
//   publish          CAS-push the verified candidate to trunk, then delete the ephemeral refs
//     --repo-dir --trunk --start-sha --candidate-sha [--candidate-ref] [--worker-refs-json <json|file>] [--remote]
//   bisect           drop the slice(s) that break --verify-cmd and rebuild the candidate ref
//     --repo-dir --start-sha --candidate-sha --candidate-ref --verify-cmd [--verify-timeout-ms] [--remote] [--skip-push-candidate]
//     Before it moves the candidate ref it journals <git-common-dir>/t3-bisect-receipts/<candidate-sha>.json;
//     a rerun with the same --candidate-sha after a crash (or after the refs already moved) replays
//     that receipt and returns the same bisected result with replayed: true.
//   verify-baseline  run --verify-cmd on one exact commit
//     --repo-dir --sha --verify-cmd [--verify-timeout-ms] [--remote]
//
//   Mutating subcommands take <git-common-dir>/t3-refinery.lock ([--lock-timeout-ms 120000] [--lock-stale-ms 21600000]).
//
// Output contract: every business verdict is ONE JSON object on stdout, `{ ok, verdict, ... }`,
// and exit code 0, whatever the verdict:
//   integrate:       integrated | already-integrated | candidate-moved | policy-reject | test-integrity-reject | conflict | verify-fail
//   publish:         published | already-published | trunk-moved | policy-reject
//   bisect:          bisected | candidate-green | bisect-failed | policy-reject
//   verify-baseline: baseline-ok | baseline-red
// Exit 2 is a usage error and exit 1 an unexpected crash (git or file-system failure, lock timeout);
// both print to stderr only, so a caller never mistakes a crash for a verdict.
//
// Commands (--verify-cmd, --base-test-cmd) run with /bin/sh in a fresh detached worktree, in their
// own process group, with a scrubbed environment plus CI=1; on timeout or exit the whole group is
// killed so no background process outlives the step.

import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { coveredBy, coveredByExact, extractMergeRulesBlock, hasGlobChars, normPath } from "./lib/allowlist.mjs";

class UsageError extends Error {}
class InfraError extends Error {}

const SHA_RE = /^[0-9a-f]{40}$/;
const ZERO_SHA = "0".repeat(40);
const SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const TAIL_CHARS = 4000;
const DEFAULT_VERIFY_TIMEOUT_MS = 300_000;

const PROTECTED_PATHS = [
  { re: /^agents\.md$/i, label: "AGENTS.md" },
  { re: /^\.github\//i, label: ".github/**" },
  { re: /^tsconfig[^/]*\.json$/i, label: "root tsconfig*.json" },
  { re: /^vitest\.config\.[^/]+$/i, label: "root vitest.config.*" },
  { re: /^\.?eslint[^/]*$/i, label: "root eslint*" },
  { re: /^biome\.jsonc?$/i, label: "root biome.json" },
];
const LOCKFILES = new Set(["package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb", "cargo.lock"]);
const DEP_FIELDS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies", "overrides", "resolutions"];
const TEST_PATTERNS = [/(^|\/)(?:test_[^/]+\.py|[^/]+_test\.(?:go|py|rb)|[^/]+_spec\.rb)$/i, /(^|\/)tests?\//i, /(^|\/)[^/]+\.(test|spec)\.[^/]+$/i, /(^|\/)__tests__\//, /^scripts\/fixtures\//];
const ENV_KEEP = ["PATH", "HOME", "LANG", "LC_ALL", "LC_CTYPE", "TMPDIR", "TMP", "TEMP", "SHELL", "USER", "LOGNAME", "TERM", "TZ"];
const GIT_ENV_DROP = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_COMMON_DIR", "GIT_PREFIX"];

// ---------- process-wide cleanup ----------

const cleanups = [];
const activeGroups = new Set();
function runCleanups() {
  for (const pgid of activeGroups) killGroup(pgid, "SIGKILL");
  activeGroups.clear();
  while (cleanups.length > 0) {
    try {
      cleanups.pop()();
    } catch {}
  }
}
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(sig, () => {
    runCleanups();
    process.stderr.write(`refinery-land: interrupted by ${sig}\n`);
    process.exit(1);
  });
}

// ---------- arguments ----------

const BOOL_FLAGS = new Set(["allow-protected-paths", "allow-dep-changes", "skip-push-candidate"]);
const VALUE_FLAGS = new Set([
  "input", "repo-dir", "remote", "trunk", "start-sha", "candidate-ref", "candidate-sha", "worker-ref", "worker-sha",
  "worker-base-sha", "wave-slug", "run-id", "slice-slug", "slice-title", "allowlist", "test-contract-changes",
  "verify-cmd", "verify-timeout-ms", "base-test-cmd", "base-test-timeout-ms", "worker-refs-json", "sha",
  "lock-timeout-ms", "lock-stale-ms", "expected-candidate-sha", "exact-allowlist",
]);
const SUBCOMMANDS = { integrate: cmdIntegrate, publish: cmdPublish, bisect: cmdBisect, "verify-baseline": cmdVerifyBaseline };
const USAGE = "usage: refinery-land.mjs <integrate|publish|bisect|verify-baseline> [--flag value ...] (see the header of scripts/refinery-land.mjs)";

const camel = (k) => k.replace(/-([a-z])/g, (_, c) => c.toUpperCase());

function parseBool(v, name) {
  if (typeof v === "boolean") return v;
  if (v === undefined || v === null) return false;
  const s = String(v).toLowerCase();
  if (["1", "true", "yes"].includes(s)) return true;
  if (["0", "false", "no", ""].includes(s)) return false;
  throw new UsageError(`--${name} must be true or false, got "${v}"`);
}

function parseArgs(argv) {
  const [sub, ...rest] = argv;
  if (!sub || sub === "--help" || sub === "-h") throw new UsageError(USAGE);
  if (!SUBCOMMANDS[sub]) throw new UsageError(`unknown subcommand "${sub}"\n${USAGE}`);
  const flags = {};
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (!a.startsWith("--")) throw new UsageError(`unexpected argument "${a}"`);
    let key = a.slice(2);
    let val;
    const eq = key.indexOf("=");
    if (eq >= 0) {
      val = key.slice(eq + 1);
      key = key.slice(0, eq);
    }
    if (BOOL_FLAGS.has(key)) {
      flags[camel(key)] = val === undefined ? true : parseBool(val, key);
      continue;
    }
    if (!VALUE_FLAGS.has(key)) throw new UsageError(`unknown flag --${key}`);
    if (val === undefined) {
      if (i + 1 >= rest.length) throw new UsageError(`--${key} needs a value`);
      val = rest[++i];
    }
    flags[camel(key)] = val;
  }
  let fromFile = {};
  if (flags.input !== undefined) {
    let text;
    try {
      text = fs.readFileSync(flags.input, "utf8");
    } catch (e) {
      throw new UsageError(`--input ${flags.input}: ${e.message}`);
    }
    try {
      fromFile = JSON.parse(text);
    } catch (e) {
      throw new UsageError(`--input ${flags.input} is not JSON: ${e.message}`);
    }
    if (!fromFile || typeof fromFile !== "object" || Array.isArray(fromFile)) throw new UsageError("--input must hold a JSON object");
  }
  const opts = { ...fromFile, ...flags };
  delete opts.input;
  return { sub, opts };
}

const kebab = (k) => k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

function reqStr(o, key) {
  const v = o[key];
  if (typeof v !== "string" || v.trim() === "") throw new UsageError(`--${kebab(key)} is required`);
  return v.trim();
}
const optStr = (o, key) => (typeof o[key] === "string" && o[key].trim() !== "" ? o[key].trim() : null);
function reqSha(o, key) {
  const v = reqStr(o, key).toLowerCase();
  if (!SHA_RE.test(v)) throw new UsageError(`--${kebab(key)} must be a 40-char hex commit SHA, got "${o[key]}"`);
  return v;
}
function optSha(o, key) {
  if (o[key] === undefined || o[key] === null || o[key] === "") return null;
  return reqSha(o, key);
}
function reqSlug(o, key) {
  const v = reqStr(o, key);
  if (!SLUG_RE.test(v)) throw new UsageError(`--${kebab(key)} must match ${SLUG_RE}, got "${v}"`);
  return v;
}
function optNum(o, key, def) {
  if (o[key] === undefined || o[key] === null || o[key] === "") return def;
  const n = Number(o[key]);
  if (!Number.isFinite(n) || n <= 0) throw new UsageError(`--${kebab(key)} must be a positive number`);
  return n;
}
function jsonList(o, key, { required = false } = {}) {
  const v = o[key];
  if (v === undefined || v === null || v === "") {
    if (required) throw new UsageError(`--${kebab(key)} is required`);
    return [];
  }
  let list = v;
  if (typeof v === "string") {
    const s = v.trim();
    let text = s;
    if (!s.startsWith("[")) {
      try {
        text = fs.readFileSync(s, "utf8");
      } catch (e) {
        throw new UsageError(`--${kebab(key)}: not a JSON array and not a readable file (${e.message})`);
      }
    }
    try {
      list = JSON.parse(text);
    } catch (e) {
      throw new UsageError(`--${kebab(key)} is not valid JSON: ${e.message}`);
    }
  }
  if (!Array.isArray(list)) throw new UsageError(`--${kebab(key)} must be a JSON array`);
  return list;
}
const headRef = (name) => (name.startsWith("refs/") ? name : `refs/heads/${name}`);
const oneLine = (s) => String(s).replace(/\s+/g, " ").trim();
const tail = (s, n = TAIL_CHARS) => (s.length > n ? s.slice(-n) : s);
const shQuote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- git ----------

let IDENT_ARGS = [];

function gitEnv() {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
  for (const k of GIT_ENV_DROP) delete env[k];
  return env;
}

function git(cwd, args, { allowFail = false, input } = {}) {
  const r = spawnSync("git", ["-c", "core.hooksPath=/dev/null", ...IDENT_ARGS, ...args], {
    cwd,
    input,
    encoding: "utf8",
    env: gitEnv(),
    maxBuffer: 512 * 1024 * 1024,
  });
  if (r.error) throw new InfraError(`git ${args[0]}: ${r.error.message}`);
  const res = { code: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
  if (!allowFail && r.status !== 0) {
    throw new InfraError(`git ${args.join(" ")} failed (exit ${r.status}): ${res.stderr.trim() || res.stdout.trim()}`);
  }
  return res;
}

const gitOut = (cwd, args) => git(cwd, args).stdout.trim();
const hasCommit = (repo, sha) => git(repo, ["cat-file", "-e", `${sha}^{commit}`], { allowFail: true }).code === 0;
const isAncestor = (repo, a, b) => {
  const r = git(repo, ["merge-base", "--is-ancestor", a, b], { allowFail: true });
  if (r.code === 0) return true;
  if (r.code === 1) return false;
  throw new InfraError(`git merge-base --is-ancestor ${a} ${b}: ${r.stderr.trim()}`);
};
const treeOf = (repo, rev) => gitOut(repo, ["rev-parse", `${rev}^{tree}`]);

function showFile(repo, rev, file) {
  const r = git(repo, ["show", `${rev}:${file}`], { allowFail: true });
  return r.code === 0 ? r.stdout : null;
}

function lsTree(repo, rev) {
  return git(repo, ["ls-tree", "-r", "--name-only", "-z", rev]).stdout.split("\0").filter(Boolean);
}

function localRef(repo, ref) {
  const r = git(repo, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], { allowFail: true });
  return r.code === 0 ? r.stdout.trim() : null;
}

// Remote ref values for the given full ref names; a missing ref maps to null.
function lsRemote(repo, remote, refs) {
  const out = git(repo, ["ls-remote", remote, ...refs]).stdout;
  const found = new Map();
  for (const line of out.split("\n")) {
    const [sha, name] = line.split("\t");
    if (sha && name) found.set(name.trim(), sha.trim());
  }
  return Object.fromEntries(refs.map((r) => [r, found.get(r) ?? null]));
}

function fetchRef(repo, remote, ref) {
  git(repo, ["fetch", "--no-tags", "--quiet", remote, ref]);
  return gitOut(repo, ["rev-parse", "FETCH_HEAD"]);
}

function ensureCommit(repo, remote, sha, refHint) {
  if (hasCommit(repo, sha)) return;
  if (refHint) git(repo, ["fetch", "--no-tags", "--quiet", remote, refHint], { allowFail: true });
  if (!hasCommit(repo, sha)) git(repo, ["fetch", "--no-tags", "--quiet", remote, sha], { allowFail: true });
  if (!hasCommit(repo, sha)) throw new InfraError(`commit ${sha} is not in ${repo} and could not be fetched from ${remote}`);
}

function setupRepo(o) {
  const dir = path.resolve(reqStr(o, "repoDir"));
  if (!fs.existsSync(dir)) throw new UsageError(`--repo-dir ${dir} does not exist`);
  const r = git(dir, ["rev-parse", "--git-common-dir"], { allowFail: true });
  if (r.code !== 0) throw new UsageError(`--repo-dir ${dir} is not a git repository`);
  const commonDir = path.resolve(dir, r.stdout.trim());
  const name = git(dir, ["config", "user.name"], { allowFail: true }).stdout.trim() || process.env.GIT_COMMITTER_NAME;
  const email = git(dir, ["config", "user.email"], { allowFail: true }).stdout.trim() || process.env.GIT_COMMITTER_EMAIL;
  IDENT_ARGS = [];
  if (!name) IDENT_ARGS.push("-c", "user.name=T3 Refinery");
  if (!email) IDENT_ARGS.push("-c", "user.email=refinery@localhost");
  return { dir, commonDir };
}

function addWorktree(repo, sha) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "t3-refinery-"));
  const dir = path.join(parent, "wt");
  let removed = false;
  const remove = () => {
    if (removed) return;
    removed = true;
    git(repo, ["worktree", "remove", "--force", "--force", dir], { allowFail: true });
    fs.rmSync(parent, { recursive: true, force: true });
    git(repo, ["worktree", "prune"], { allowFail: true });
  };
  cleanups.push(remove);
  try {
    git(repo, ["worktree", "add", "--detach", "--quiet", dir, sha]);
  } catch (e) {
    remove();
    throw e;
  }
  return { dir, remove };
}

function parseNameStatus(out) {
  const parts = out.split("\0");
  const entries = [];
  let i = 0;
  while (i < parts.length && parts[i]) {
    const st = parts[i++];
    const status = st[0];
    if (status === "R" || status === "C") {
      entries.push({ status, oldPath: parts[i++], path: parts[i++] });
    } else {
      entries.push({ status, oldPath: null, path: parts[i++] });
    }
  }
  return entries;
}

// Wave commits between start and candidate, oldest first, with their Swarm-* trailers.
function waveCommits(repo, startSha, candidateSha) {
  if (startSha === candidateSha) return [];
  const out = git(repo, ["log", "--reverse", "--first-parent", "--format=%H%x1f%P%x1f%B%x1e", `${startSha}..${candidateSha}`]).stdout;
  return out
    .split("\x1e")
    .map((r) => r.replace(/^\n+/, ""))
    .filter((r) => r.trim())
    .map((r) => {
      const [sha, parents, body] = r.split("\x1f");
      const trailer = (k) => body.match(new RegExp(`^${k}:[ \\t]*(\\S+)[ \\t]*$`, "m"))?.[1] ?? null;
      return {
        sha: sha.trim(),
        parents: parents.trim().split(/\s+/).filter(Boolean),
        message: body.replace(/\s+$/, "") + "\n",
        run: trailer("Swarm-Run"),
        slice: trailer("Swarm-Slice"),
        workerSha: trailer("Swarm-Worker-Sha"),
      };
    });
}

function commitTree(repo, tree, parent, message, env) {
  const r = spawnSync("git", ["-c", "core.hooksPath=/dev/null", ...IDENT_ARGS, "commit-tree", "--no-gpg-sign", tree, "-p", parent, "-F", "-"], {
    cwd: repo,
    input: message,
    encoding: "utf8",
    env: { ...gitEnv(), ...(env ?? {}) },
  });
  if (r.error || r.status !== 0) throw new InfraError(`git commit-tree failed: ${r.error?.message ?? r.stderr}`);
  return r.stdout.trim();
}

// Applies `pick` (one commit) onto the worktree's HEAD with a 3-way merge, without committing.
// Returns { ok: true, tree } or { ok: false, conflictedFiles, detail }.
function pickOnto(wt, pick) {
  const r = git(wt, ["cherry-pick", "--no-commit", pick], { allowFail: true });
  if (r.code !== 0) {
    const conflictedFiles = git(wt, ["diff", "--name-only", "--diff-filter=U", "-z"], { allowFail: true }).stdout.split("\0").filter(Boolean);
    git(wt, ["cherry-pick", "--abort"], { allowFail: true });
    git(wt, ["reset", "--hard", "--quiet"], { allowFail: true });
    return { ok: false, conflictedFiles, detail: tail((r.stderr || r.stdout).trim(), 2000) };
  }
  return { ok: true, tree: gitOut(wt, ["write-tree"]) };
}

// ---------- lock ----------

function readLockFile(file) {
  let text;
  let stat;
  try {
    stat = fs.statSync(file);
    text = fs.readFileSync(file, "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return undefined;
    throw new InfraError(`cannot read lock ${file}: ${e.message}`);
  }
  try {
    const v = JSON.parse(text);
    if (v && typeof v === "object") return { ...v, mtimeMs: stat.mtimeMs };
  } catch {}
  return { malformed: true, mtimeMs: stat.mtimeMs };
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
}

function lockIsStale(held, staleMs) {
  if (held.malformed) return Date.now() - held.mtimeMs > 5000;
  const age = Date.now() - Date.parse(held.startedAt);
  if (!Number.isFinite(age) || age > staleMs) return true;
  if ((held.host ?? os.hostname()) === os.hostname() && !pidAlive(held.pid)) return true;
  return false;
}

function breakStaleLock(file, held) {
  const aside = `${file}.stale-${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
  try {
    fs.renameSync(file, aside);
  } catch (e) {
    if (e.code === "ENOENT") return;
    throw new InfraError(`cannot break stale lock ${file}: ${e.message}`);
  }
  const moved = readLockFile(aside);
  const same = moved && (moved.malformed ? held.malformed : moved.token === held.token);
  if (!same) {
    // Another process replaced the stale lock between our read and the rename: put theirs back.
    try {
      fs.linkSync(aside, file);
    } catch {}
  }
  fs.rmSync(aside, { force: true });
}

async function acquireLock(commonDir, o) {
  const file = path.join(commonDir, "t3-refinery.lock");
  const timeoutMs = optNum(o, "lockTimeoutMs", 120_000);
  const staleMs = optNum(o, "lockStaleMs", 6 * 3600_000);
  const token = crypto.randomBytes(12).toString("hex");
  const body = JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), host: os.hostname(), token });
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const fd = fs.openSync(file, "wx", 0o644);
      fs.writeSync(fd, body);
      fs.closeSync(fd);
      break;
    } catch (e) {
      if (e.code !== "EEXIST") throw new InfraError(`cannot create lock ${file}: ${e.message}`);
    }
    const held = readLockFile(file);
    if (held === undefined) continue;
    if (lockIsStale(held, staleMs)) {
      breakStaleLock(file, held);
      continue;
    }
    if (Date.now() > deadline) {
      throw new InfraError(`refinery lock ${file} is held by pid ${held.pid ?? "?"} since ${held.startedAt ?? "?"}`);
    }
    await sleep(150);
  }
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    const cur = readLockFile(file);
    if (cur && cur.token === token) fs.rmSync(file, { force: true });
  };
  cleanups.push(release);
  return release;
}

// ---------- commands in a process group ----------

function killGroup(pgid, sig) {
  try {
    process.kill(-pgid, sig);
  } catch {}
}

function scrubbedEnv() {
  const env = {};
  for (const k of ENV_KEEP) if (process.env[k] !== undefined) env[k] = process.env[k];
  env.CI = "1";
  env.TURBO_CONCURRENCY = "2";
  return env;
}

function runCommand(cmd, { cwd, timeoutMs }) {
  return new Promise((resolve) => {
    const started = Date.now();
    let child;
    try {
      child = spawn("/bin/sh", ["-c", cmd], { cwd, env: scrubbedEnv(), detached: true, stdio: ["ignore", "pipe", "pipe"] });
    } catch (e) {
      resolve({ ok: false, exitCode: null, signal: null, timedOut: false, durationMs: 0, stdoutTail: "", stderrTail: e.message });
      return;
    }
    const pgid = child.pid;
    if (pgid) activeGroups.add(pgid);
    let out = "";
    let err = "";
    let outWin = "";
    let errWin = "";
    let infraMarker = false;
    const scanInfra = (win, chunk) => {
      const joined = win + chunk;
      if (joined.includes(INFRA_MARKER)) infraMarker = true;
      return joined.length > INFRA_MARKER.length ? joined.slice(-INFRA_MARKER.length) : joined;
    };
    const keep = (buf, chunk) => {
      const s = buf + chunk;
      return s.length > TAIL_CHARS * 4 ? s.slice(-TAIL_CHARS * 2) : s;
    };
    child.stdout.setEncoding("utf8").on("data", (c) => {
      outWin = scanInfra(outWin, c);
      out = keep(out, c);
    });
    child.stderr.setEncoding("utf8").on("data", (c) => {
      errWin = scanInfra(errWin, c);
      err = keep(err, c);
    });
    let timedOut = false;
    let exit = { code: null, signal: null };
    let settled = false;
    let capTimer = null;
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup(pgid, "SIGTERM");
      setTimeout(() => killGroup(pgid, "SIGKILL"), 2000).unref();
    }, timeoutMs);
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (capTimer) clearTimeout(capTimer);
      killGroup(pgid, "SIGKILL");
      activeGroups.delete(pgid);
      child.stdout.destroy();
      child.stderr.destroy();
      resolve({
        ok: !timedOut && exit.code === 0,
        exitCode: timedOut ? null : exit.code,
        signal: exit.signal,
        timedOut,
        durationMs: Date.now() - started,
        stdoutTail: tail(out),
        stderrTail: tail(err),
        infraMarker,
      });
    };
    child.on("error", (e) => {
      err += `\n${e.message}`;
      finish();
    });
    child.on("exit", (code, signal) => {
      exit = { code, signal };
      // Kill whatever the command left running in its group, so leftover background jobs release
      // the output pipes and never outlive the step; then give the pipes a moment to drain.
      killGroup(pgid, "SIGKILL");
      capTimer = setTimeout(finish, 3000);
    });
    child.on("close", finish);
  });
}

// The Boat verifier bridge prints this marker and exits 97 (or 98 when the VM expired) when the
// verifier itself failed: infrastructure, never a verdict on the commit.
const INFRA_MARKER = "T3-SWARM-INFRA:";
const INFRA_EXIT_CODES = new Set([97, 98]);

/**
 * Runs the verify command in a clean worktree at `sha`. A verifier infrastructure failure throws
 * InfraError at once (exit 1, nothing on stdout), before any verdict, bisect decision, receipt or ref move.
 */
async function verifyCommit(repo, sha, cmd, timeoutMs) {
  const wt = addWorktree(repo, sha);
  let r;
  try {
    r = await runCommand(cmd, { cwd: wt.dir, timeoutMs });
  } finally {
    wt.remove();
  }
  if (INFRA_EXIT_CODES.has(r.exitCode) || r.infraMarker || `${r.stdoutTail}\n${r.stderrTail}`.includes(INFRA_MARKER)) {
    throw new InfraError(`verifier infrastructure failure at ${sha} (exit ${r.exitCode}): ${(r.stderrTail || r.stdoutTail).trim().slice(-1500)}`);
  }
  return r;
}

const verifyFields = (r) => ({
  exitCode: r.exitCode,
  signal: r.signal,
  timedOut: r.timedOut,
  durationMs: r.durationMs,
  stderrTail: r.stderrTail,
  stdoutTail: r.stdoutTail,
});

// ---------- candidate ref ----------

// The candidate's current tip: the local ref, the remote ref, whichever descends from the
// other, or startSha when neither exists yet.
function resolveCandidate(repo, remote, candidateRef, startSha) {
  const remoteSha = lsRemote(repo, remote, [candidateRef])[candidateRef];
  if (remoteSha && !hasCommit(repo, remoteSha)) fetchRef(repo, remote, candidateRef);
  const localSha = localRef(repo, candidateRef);
  let sha = startSha;
  if (localSha && remoteSha && localSha !== remoteSha) {
    if (isAncestor(repo, remoteSha, localSha)) sha = localSha;
    else if (isAncestor(repo, localSha, remoteSha)) sha = remoteSha;
    else throw new InfraError(`candidate ref ${candidateRef} diverged: local ${localSha}, ${remote} ${remoteSha}`);
  } else {
    sha = localSha ?? remoteSha ?? startSha;
  }
  return { sha, localSha, remoteSha };
}

function setCandidate(repo, remote, candidateRef, newSha, cand, { push }) {
  git(repo, ["update-ref", candidateRef, newSha, cand.localSha ?? ZERO_SHA]);
  cand.localSha = newSha;
  if (!push) return false;
  if (cand.remoteSha === newSha) return true;
  git(repo, ["push", "--quiet", "--porcelain", `--force-with-lease=${candidateRef}:${cand.remoteSha ?? ""}`, remote, `${newSha}:${candidateRef}`]);
  cand.remoteSha = newSha;
  return true;
}

// ---------- integrate ----------

const isTestPath = (p) => TEST_PATTERNS.some((re) => re.test(p));
const baseName = (p) => p.slice(p.lastIndexOf("/") + 1);

function canon(v) {
  if (Array.isArray(v)) return `[${v.map(canon).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(",")}}`;
  return JSON.stringify(v ?? null);
}

function dirPrefixes(p) {
  const parts = p.split("/");
  const out = [];
  for (let i = 1; i < parts.length; i++) out.push(parts.slice(0, i).join("/"));
  return out;
}

function policyViolations(ctx) {
  const { repo, entries, allow, exactAllow = [], diffBase, workerSha, candidateSha, startSha, allowProtected, allowDeps } = ctx;
  const v = [];
  const touched = [...new Set(entries.flatMap((e) => (e.oldPath ? [e.oldPath, e.path] : [e.path])))];

  // Allowlist: subset or equality, both sides of a rename, case-folded. Exact-allowlist entries
  // (outside-lab seams) match single files only, never anything below a directory.
  if (allow.length === 0 && exactAllow.length === 0) v.push({ code: "empty-allowlist", message: "the slice allowlist is empty" });
  for (const e of [...allow, ...exactAllow]) if (hasGlobChars(e)) v.push({ code: "allowlist-glob", entry: e, message: `allowlist entry "${e}" uses a glob` });
  const usable = allow.filter((e) => !hasGlobChars(e));
  const usableExact = exactAllow.filter((e) => !hasGlobChars(e));
  for (const p of touched) {
    if (!coveredBy(p, usable, { caseInsensitive: true }) && !coveredByExact(p, usableExact, { caseInsensitive: true })) {
      v.push({ code: "outside-allowlist", path: p, message: `${p} is outside the slice allowlist` });
    }
  }

  // Whitespace errors and leftover conflict markers.
  const chk = git(repo, ["diff", "--no-ext-diff", "--check", diffBase, workerSha], { allowFail: true });
  if (chk.code !== 0) {
    const detail = (chk.stdout || chk.stderr).trim();
    if (!chk.stdout.trim()) throw new InfraError(`git diff --check failed: ${detail}`);
    v.push({ code: "diff-check", message: "git diff --check found whitespace errors or conflict markers", detail: tail(detail, 2000) });
  }

  // Case collisions against the candidate tree (files and directories), and inside the diff.
  const candFiles = lsTree(repo, candidateSha);
  const byFold = new Map();
  const addFold = (p) => {
    const k = p.toLowerCase();
    if (!byFold.has(k)) byFold.set(k, new Set());
    byFold.get(k).add(p);
  };
  for (const f of candFiles) {
    addFold(f);
    for (const d of dirPrefixes(f)) addFold(d);
  }
  const removed = new Set(entries.flatMap((e) => (e.status === "D" ? [e.path] : e.status === "R" ? [e.oldPath] : [])));
  const added = entries.filter((e) => e.status === "A" || e.status === "R" || e.status === "C").map((e) => e.path);
  const seenNew = new Map();
  for (const p of added) {
    for (const q of [...dirPrefixes(p), p]) {
      const others = [...(byFold.get(q.toLowerCase()) ?? [])].filter((x) => x !== q && !removed.has(x));
      if (others.length > 0) v.push({ code: "case-collision", path: q, existing: others[0], message: `${q} differs only in case from existing ${others[0]}` });
    }
    const prev = seenNew.get(p.toLowerCase());
    if (prev && prev !== p) v.push({ code: "case-collision", path: p, existing: prev, message: `${p} and ${prev} differ only in case` });
    seenNew.set(p.toLowerCase(), p);
  }

  // Protected paths.
  if (!allowProtected) {
    for (const p of touched) {
      const hit = PROTECTED_PATHS.find((r) => r.re.test(p));
      if (hit) v.push({ code: "protected-path", path: p, message: `${p} is protected (${hit.label})` });
    }
  }

  // Dependency guard: lockfiles anywhere.
  if (!allowDeps) {
    for (const p of touched) {
      if (LOCKFILES.has(baseName(p).toLowerCase())) v.push({ code: "dependency-change", path: p, message: `${p} is a lockfile; dependency changes need --allow-dep-changes` });
    }
  }

  // package.json: scripts are protected, dependency fields are guarded.
  for (const p of touched.filter((t) => baseName(t).toLowerCase() === "package.json")) {
    const parse = (text) => {
      if (text === null) return {};
      try {
        const j = JSON.parse(text);
        return j && typeof j === "object" && !Array.isArray(j) ? j : undefined;
      } catch {
        return undefined;
      }
    };
    const before = parse(showFile(repo, diffBase, p)) ?? {};
    const after = parse(showFile(repo, workerSha, p));
    if (after === undefined) {
      v.push({ code: "package-json-invalid", path: p, message: `${p} is not a valid JSON object after the change` });
      continue;
    }
    if (!allowProtected && canon(before.scripts) !== canon(after.scripts)) {
      v.push({ code: "protected-scripts", path: p, message: `${p} "scripts" changed; that needs --allow-protected-paths` });
    }
    if (!allowDeps) {
      const changed = DEP_FIELDS.filter((f) => canon(before[f]) !== canon(after[f]));
      if (changed.length > 0) v.push({ code: "dependency-change", path: p, fields: changed, message: `${p} changes ${changed.join(", ")}; that needs --allow-dep-changes` });
    }
  }

  // "## Merge rules" must stay normalized-identical (LF line ends, trailing whitespace trimmed) to
  // startSha, whatever --allow-protected-paths says.
  if (touched.some((p) => p.toLowerCase() === "agents.md")) {
    const startBlock = extractMergeRulesBlock(showFile(repo, startSha, "AGENTS.md")).block;
    const workerBlock = extractMergeRulesBlock(showFile(repo, workerSha, "AGENTS.md")).block;
    if (startBlock !== workerBlock) v.push({ code: "merge-rules-changed", path: "AGENTS.md", message: 'AGENTS.md "## Merge rules" differs from startSha' });
  }
  return v;
}

async function cmdIntegrate(o) {
  const { dir: repo, commonDir } = setupRepo(o);
  const remote = optStr(o, "remote") ?? "origin";
  const trunk = reqStr(o, "trunk");
  const startSha = reqSha(o, "startSha");
  const candidateRef = headRef(reqStr(o, "candidateRef"));
  const workerRef = headRef(reqStr(o, "workerRef"));
  const workerSha = reqSha(o, "workerSha");
  const workerBaseSha = reqSha(o, "workerBaseSha");
  const waveSlug = reqSlug(o, "waveSlug");
  const runId = reqSlug(o, "runId");
  const sliceSlug = reqSlug(o, "sliceSlug");
  const sliceTitle = oneLine(reqStr(o, "sliceTitle"));
  const exactAllow = jsonList(o, "exactAllowlist").map(normPath).filter(Boolean);
  const allow = jsonList(o, "allowlist", { required: exactAllow.length === 0 }).map(normPath).filter(Boolean);
  const contract = jsonList(o, "testContractChanges").map(normPath).filter(Boolean);
  const expectedCandidateSha = optSha(o, "expectedCandidateSha");
  const allowProtected = parseBool(o.allowProtectedPaths, "allow-protected-paths");
  const allowDeps = parseBool(o.allowDepChanges, "allow-dep-changes");
  const skipPush = parseBool(o.skipPushCandidate, "skip-push-candidate");
  const verifyCmd = optStr(o, "verifyCmd");
  const verifyTimeoutMs = optNum(o, "verifyTimeoutMs", DEFAULT_VERIFY_TIMEOUT_MS);
  const baseTestCmd = optStr(o, "baseTestCmd");
  const baseTestTimeoutMs = optNum(o, "baseTestTimeoutMs", verifyTimeoutMs);
  for (const ref of [candidateRef, workerRef]) {
    if (git(repo, ["check-ref-format", ref], { allowFail: true }).code !== 0) throw new UsageError(`invalid ref name ${ref}`);
  }

  const release = await acquireLock(commonDir, o);
  try {
    const base = { subcommand: "integrate", sliceSlug, workerSha, candidateRef };
    ensureCommit(repo, remote, startSha, `refs/heads/${trunk}`);
    const cand = resolveCandidate(repo, remote, candidateRef, startSha);
    const reject = (verdict, violations, extra = {}) => ({
      ok: false,
      verdict,
      ...base,
      reason: violations[0]?.code ?? verdict,
      violations,
      candidateSha: cand.sha,
      ...extra,
    });
    if (!isAncestor(repo, startSha, cand.sha)) {
      return reject("policy-reject", [{ code: "candidate-not-descendant", message: `candidate ${cand.sha} does not descend from startSha ${startSha}` }]);
    }

    // Idempotency: a crash after the candidate commit landed replays as already-integrated. A wave
    // commit is this slice's only when Swarm-Run, Swarm-Slice and Swarm-Worker-Sha all match.
    const isOurs = (c) => c.run === runId && c.slice === sliceSlug && c.workerSha === workerSha;
    const alreadyIntegrated = (landed) => {
      const pushed = setCandidate(repo, remote, candidateRef, cand.sha, cand, { push: !skipPush });
      return { ok: true, verdict: "already-integrated", ...base, candidateSha: cand.sha, commitSha: landed.sha, pushed };
    };
    if (expectedCandidateSha) {
      // The caller pinned the candidate it expects: the tip must be exactly that SHA, or exactly
      // one squash commit on top of it that is this slice's own landing. Anything else moved.
      if (cand.sha !== expectedCandidateSha) {
        const tipCommit = waveCommits(repo, startSha, cand.sha).at(-1);
        if (tipCommit && tipCommit.parents.length === 1 && tipCommit.parents[0] === expectedCandidateSha && isOurs(tipCommit)) {
          return alreadyIntegrated(tipCommit);
        }
        return { ok: false, verdict: "candidate-moved", ...base, reason: "candidate-moved", expectedCandidateSha, actualCandidateSha: cand.sha, candidateSha: cand.sha };
      }
    } else {
      const landed = waveCommits(repo, startSha, cand.sha).find(isOurs);
      if (landed) return alreadyIntegrated(landed);
    }

    // testContractChanges may only name exact test files that exist at startSha: a directory or
    // an unknown path would exempt tests nobody listed.
    const startFiles = new Set(lsTree(repo, startSha));
    const badContract = contract.filter((p) => p.endsWith("/") || hasGlobChars(p) || !startFiles.has(p));
    if (badContract.length > 0) {
      return reject(
        "policy-reject",
        badContract.map((p) => ({
          code: "invalid-test-contract-change",
          path: p,
          message: `testContractChanges entry "${p}" is not an exact file that exists at startSha; name single test files, never directories`,
        })),
      );
    }

    // Fetch and pin the worker's exact head.
    const remoteWorker = lsRemote(repo, remote, [workerRef])[workerRef];
    if (!remoteWorker) return reject("policy-reject", [{ code: "worker-ref-missing", message: `${workerRef} does not exist on ${remote}` }]);
    const fetched = fetchRef(repo, remote, workerRef);
    if (fetched !== workerSha) {
      return reject("policy-reject", [{ code: "worker-sha-mismatch", message: `${workerRef} is at ${fetched}, expected ${workerSha}`, fetchedSha: fetched }]);
    }
    if (!hasCommit(repo, workerBaseSha)) {
      return reject("policy-reject", [{ code: "worker-base-unknown", message: `worker base ${workerBaseSha} is not reachable` }]);
    }
    const mb = git(repo, ["merge-base", workerBaseSha, workerSha], { allowFail: true });
    if (mb.code !== 0) return reject("policy-reject", [{ code: "worker-base-unrelated", message: `${workerBaseSha} and ${workerSha} share no history` }]);
    const diffBase = mb.stdout.trim();
    if (diffBase !== workerBaseSha || !isAncestor(repo, startSha, workerBaseSha) || !isAncestor(repo, workerBaseSha, cand.sha)) {
      return reject("policy-reject", [{ code: "worker-base-mismatch", message: "worker must descend from its pinned base on the candidate history" }]);
    }
    const entries = parseNameStatus(git(repo, ["diff", "--no-ext-diff", "--no-textconv", "--name-status", "-M", "-z", diffBase, workerSha]).stdout);
    if (entries.length === 0) return reject("policy-reject", [{ code: "empty-diff", message: "the slice changes nothing" }], { diffBase });

    // Stage 1: policy guard.
    const violations = policyViolations({ repo, entries, allow, exactAllow, diffBase, workerSha, candidateSha: cand.sha, startSha, allowProtected, allowDeps });
    if (violations.length > 0) return reject("policy-reject", violations, { diffBase });

    // Stage 2a: pre-existing tests may not disappear unless the frozen plan names them exactly.
    // Later stages inherit every test added by verified stages. Exemptions remain pinned to trunk.
    const guardFiles = workerBaseSha === startSha ? startFiles : new Set(lsTree(repo, workerBaseSha));
    const guardedTest = (p) => guardFiles.has(p) && isTestPath(p) && !coveredByExact(p, contract, { caseInsensitive: false });
    const deletedTests = entries.flatMap((e) => (e.status === "D" ? [e.path] : e.status === "R" ? [e.oldPath] : [])).filter(guardedTest);
    if (deletedTests.length > 0) {
      return reject(
        "test-integrity-reject",
        deletedTests.map((p) => ({ code: "test-deleted", path: p, message: `pre-existing test ${p} was deleted or renamed and is not in testContractChanges` })),
        { diffBase },
      );
    }
    const modifiedTests = entries.filter((e) => (e.status === "M" || e.status === "T") && guardedTest(e.path)).map((e) => e.path);
    // Base-Test Replay is on by default: --base-test-cmd, else --verify-cmd; with neither, a
    // modified pre-existing test cannot be checked, so the slice is rejected rather than skipped.
    const replayCmd = baseTestCmd ?? verifyCmd;
    const replayTimeoutMs = baseTestCmd ? baseTestTimeoutMs : verifyTimeoutMs;
    if (modifiedTests.length > 0 && !replayCmd) {
      return reject(
        "test-integrity-reject",
        [{ code: "base-test-replay-unavailable", files: modifiedTests, message: "a pre-existing test was modified but neither --base-test-cmd nor --verify-cmd was given to replay it" }],
        { diffBase, files: modifiedTests },
      );
    }

    // Stage 3a: squash-apply diffBase..workerSha onto the candidate in a detached worktree.
    const squashSource = commitTree(repo, `${workerSha}^{tree}`, diffBase, `refinery squash source for ${workerSha}\n`);
    const wt = addWorktree(repo, cand.sha);
    let tree;
    let baseTestReplay;
    try {
      const picked = pickOnto(wt.dir, squashSource);
      if (!picked.ok) {
        return {
          ok: false,
          verdict: "conflict",
          ...base,
          reason: "conflict",
          conflictedFiles: picked.conflictedFiles,
          detail: picked.detail,
          candidateSha: cand.sha,
          diffBase,
        };
      }
      tree = picked.tree;
      if (tree === treeOf(repo, cand.sha)) {
        return reject("policy-reject", [{ code: "empty-after-apply", message: "the slice adds nothing on top of the candidate" }], { diffBase });
      }
      const startBlock = extractMergeRulesBlock(showFile(repo, startSha, "AGENTS.md")).block;
      const newBlock = extractMergeRulesBlock(showFile(repo, tree, "AGENTS.md")).block;
      if (startBlock !== newBlock) {
        return reject("policy-reject", [{ code: "merge-rules-changed", path: "AGENTS.md", message: 'the candidate result changes AGENTS.md "## Merge rules"' }], { diffBase });
      }

      // Stage 2b: Base-Test Replay. Put the worker base version of each modified pre-existing test
      // back on top of the new code and run it; a weakened or skipped test fails here.
      if (modifiedTests.length > 0) {
        git(wt.dir, ["checkout", "--quiet", workerBaseSha, "--", ...modifiedTests]);
        const cmd = replayCmd.includes("{files}") ? replayCmd.replaceAll("{files}", modifiedTests.map(shQuote).join(" ")) : replayCmd;
        const r = await runCommand(cmd, { cwd: wt.dir, timeoutMs: replayTimeoutMs });
        if (!r.ok) {
          return reject(
            "test-integrity-reject",
            [{ code: "base-test-replay-failed", files: modifiedTests, message: "the worker base version of a modified pre-existing test fails against the new code" }],
            { diffBase, failingCommand: cmd, files: modifiedTests, ...verifyFields(r) },
          );
        }
        baseTestReplay = { status: "passed", files: modifiedTests, command: baseTestCmd ? "base-test-cmd" : "verify-cmd", durationMs: r.durationMs };
      } else {
        baseTestReplay = { status: "not-needed", files: [] };
      }
    } finally {
      wt.remove();
    }

    // Stage 3b: the immutable squash commit.
    const message =
      `[wave-${waveSlug}/${sliceSlug}] ${sliceTitle}\n\n` +
      `Swarm-Wave: ${waveSlug}\nSwarm-Run: ${runId}\nSwarm-Slice: ${sliceSlug}\nSwarm-Worker-Sha: ${workerSha}\n`;
    const commitSha = commitTree(repo, tree, cand.sha, message);

    // Stage 4: verify that exact commit in a clean checkout before the candidate ref moves.
    if (verifyCmd) {
      const r = await verifyCommit(repo, commitSha, verifyCmd, verifyTimeoutMs);
      if (!r.ok) {
        return {
          ok: false,
          verdict: "verify-fail",
          ...base,
          reason: r.timedOut ? "verify-timeout" : "verify-fail",
          candidateSha: cand.sha,
          previousCandidateSha: cand.sha,
          attemptedCommitSha: commitSha,
          failingCommand: verifyCmd,
          ...verifyFields(r),
          baseTestReplay,
        };
      }
    }
    const previousCandidateSha = cand.sha;
    const pushed = setCandidate(repo, remote, candidateRef, commitSha, cand, { push: !skipPush });
    return {
      ok: true,
      verdict: "integrated",
      ...base,
      previousCandidateSha,
      candidateSha: commitSha,
      commitSha,
      diffBase,
      verified: Boolean(verifyCmd),
      pushed,
      baseTestReplay,
    };
  } finally {
    release();
  }
}

// ---------- publish ----------

function deleteRemoteRefs(repo, remote, items) {
  const warnings = [];
  const deleted = [];
  if (items.length === 0) return { warnings, deleted };
  let current;
  try {
    current = lsRemote(repo, remote, items.map((i) => i.ref));
  } catch (e) {
    return { warnings: [`could not list ${remote} refs for cleanup: ${e.message}`], deleted };
  }
  for (const { ref, sha } of items) {
    const at = current[ref];
    if (!at) continue;
    if (sha && at !== sha) {
      warnings.push(`${ref} is at ${at}, not ${sha}; left in place`);
      continue;
    }
    const r = git(repo, ["push", "--quiet", "--porcelain", `--force-with-lease=${ref}:${at}`, remote, `:${ref}`], { allowFail: true });
    if (r.code === 0) deleted.push(ref);
    else warnings.push(`could not delete ${ref}: ${(r.stderr || r.stdout).trim()}`);
  }
  return { warnings, deleted };
}

function cleanupAfterPublish(repo, remote, candidateRef, candidateSha, workerRefs) {
  const items = [];
  if (candidateRef) items.push({ ref: candidateRef, sha: candidateSha });
  items.push(...workerRefs);
  const { warnings, deleted } = deleteRemoteRefs(repo, remote, items);
  if (candidateRef) {
    const local = localRef(repo, candidateRef);
    if (local === candidateSha) git(repo, ["update-ref", "-d", candidateRef, candidateSha], { allowFail: true });
    else if (local) warnings.push(`local ${candidateRef} is at ${local}, not ${candidateSha}; left in place`);
  }
  return { cleanupWarnings: warnings, deletedRefs: deleted };
}

async function cmdPublish(o) {
  const { dir: repo, commonDir } = setupRepo(o);
  const remote = optStr(o, "remote") ?? "origin";
  const trunk = reqStr(o, "trunk");
  const trunkRef = headRef(trunk);
  const startSha = reqSha(o, "startSha");
  const candidateSha = reqSha(o, "candidateSha");
  const candidateRef = optStr(o, "candidateRef") ? headRef(optStr(o, "candidateRef")) : null;
  const rawWorkers = o.workerRefsJson !== undefined ? jsonList(o, "workerRefsJson") : jsonList(o, "workerRefs");
  const workerRefs = rawWorkers.map((w, i) => {
    if (!w || typeof w.ref !== "string" || !SHA_RE.test(String(w.sha ?? "").toLowerCase())) {
      throw new UsageError(`--worker-refs-json entry #${i + 1} needs { ref, sha } with a 40-char sha`);
    }
    return { ref: headRef(w.ref), sha: w.sha.toLowerCase() };
  });

  const release = await acquireLock(commonDir, o);
  try {
    const base = { subcommand: "publish", trunk, startSha, candidateSha };
    if (!hasCommit(repo, candidateSha) && candidateRef) git(repo, ["fetch", "--no-tags", "--quiet", remote, candidateRef], { allowFail: true });
    if (!hasCommit(repo, candidateSha)) {
      return { ok: false, verdict: "policy-reject", ...base, reason: "candidate-unknown", message: `candidate ${candidateSha} is not in the refinery clone` };
    }
    ensureCommit(repo, remote, startSha, trunkRef);
    if (!isAncestor(repo, startSha, candidateSha)) {
      return { ok: false, verdict: "policy-reject", ...base, reason: "candidate-not-descendant", message: `${candidateSha} does not descend from ${startSha}` };
    }
    const alreadyThere = (tip) => {
      if (!tip) return false;
      if (tip === candidateSha) return true;
      if (!hasCommit(repo, tip)) git(repo, ["fetch", "--no-tags", "--quiet", remote, trunkRef], { allowFail: true });
      return hasCommit(repo, tip) && isAncestor(repo, candidateSha, tip);
    };
    const done = (verdict, remoteSha) => ({
      ok: true,
      verdict,
      ...base,
      publishedSha: candidateSha,
      remoteSha,
      ...cleanupAfterPublish(repo, remote, candidateRef, candidateSha, workerRefs),
    });

    // Remote first: a crash after the push succeeded replays as already-published.
    const tip = lsRemote(repo, remote, [trunkRef])[trunkRef];
    if (alreadyThere(tip)) return done("already-published", tip);
    if (tip !== startSha) return { ok: false, verdict: "trunk-moved", ...base, remoteSha: tip };

    const push = git(repo, ["push", "--atomic", "--porcelain", `--force-with-lease=${trunkRef}:${startSha}`, remote, `${candidateSha}:${trunkRef}`], { allowFail: true });
    if (push.code !== 0) {
      const again = lsRemote(repo, remote, [trunkRef])[trunkRef];
      if (alreadyThere(again)) return done("already-published", again);
      if (again !== startSha) return { ok: false, verdict: "trunk-moved", ...base, remoteSha: again };
      throw new InfraError(`push to ${remote} ${trunkRef} failed while trunk is still at startSha: ${(push.stderr || push.stdout).trim()}`);
    }
    return done("published", candidateSha);
  } finally {
    release();
  }
}

// ---------- bisect ----------

function authorEnv(repo, sha) {
  const [name, email, date] = gitOut(repo, ["log", "-1", "--format=%an%x00%ae%x00%ad", "--date=raw", sha]).split("\0");
  return { GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_AUTHOR_DATE: date };
}

// Crash-safe bisect journal: one receipt per original candidate SHA, written (atomically) before
// the candidate ref moves, so a rerun after a crash or a lost response replays the same result.
const receiptFile = (commonDir, candidateSha) => path.join(commonDir, "t3-bisect-receipts", `${candidateSha}.json`);

function readReceipt(commonDir, candidateSha) {
  const file = receiptFile(commonDir, candidateSha);
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw new InfraError(`cannot read bisect receipt ${file}: ${e.message}`);
  }
  let r;
  try {
    r = JSON.parse(text);
  } catch (e) {
    throw new InfraError(`bisect receipt ${file} is not JSON: ${e.message}`);
  }
  if (!r || r.originalCandidateSha !== candidateSha || !SHA_RE.test(r.rebuiltCandidateSha ?? "") || !SHA_RE.test(r.startSha ?? "")) {
    throw new InfraError(`bisect receipt ${file} is malformed`);
  }
  return r;
}

function writeReceipt(commonDir, receipt) {
  const file = receiptFile(commonDir, receipt.originalCandidateSha);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
  const fd = fs.openSync(tmp, "w", 0o644);
  try {
    fs.writeSync(fd, `${JSON.stringify(receipt, null, 2)}\n`);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
}

async function cmdBisect(o) {
  const { dir: repo, commonDir } = setupRepo(o);
  const remote = optStr(o, "remote") ?? "origin";
  const startSha = reqSha(o, "startSha");
  const candidateSha = reqSha(o, "candidateSha");
  const candidateRef = headRef(reqStr(o, "candidateRef"));
  const verifyCmd = reqStr(o, "verifyCmd");
  const verifyTimeoutMs = optNum(o, "verifyTimeoutMs", DEFAULT_VERIFY_TIMEOUT_MS);
  const skipPush = parseBool(o.skipPushCandidate, "skip-push-candidate");

  const release = await acquireLock(commonDir, o);
  try {
    const base = { subcommand: "bisect", startSha, candidateRef };
    const reject = (reason, message) => ({ ok: false, verdict: "policy-reject", ...base, reason, message, candidateSha });

    // Replay: this candidate was already bisected (the receipt is journaled before the refs move).
    const receipt = readReceipt(commonDir, candidateSha);
    if (receipt) {
      if (receipt.startSha !== startSha) return reject("receipt-start-mismatch", `bisect receipt for ${candidateSha} was made with startSha ${receipt.startSha}, not ${startSha}`);
      const rebuilt = receipt.rebuiltCandidateSha;
      if (!hasCommit(repo, rebuilt)) git(repo, ["fetch", "--no-tags", "--quiet", remote, candidateRef], { allowFail: true });
      if (!hasCommit(repo, rebuilt)) return reject("receipt-candidate-unknown", `rebuilt candidate ${rebuilt} from the bisect receipt is not in the refinery clone`);
      const localSha = localRef(repo, candidateRef);
      const remoteSha = skipPush ? null : lsRemote(repo, remote, [candidateRef])[candidateRef];
      const settled = (sha) => !sha || sha === candidateSha || sha === rebuilt;
      if (!settled(localSha) || !settled(remoteSha)) {
        return reject("candidate-ref-moved", `${candidateRef} is at ${!settled(localSha) ? localSha : remoteSha}, neither ${candidateSha} nor the journaled ${rebuilt}`);
      }
      setCandidate(repo, remote, candidateRef, rebuilt, { localSha, remoteSha }, { push: !skipPush && remoteSha !== null });
      return {
        ok: true,
        verdict: "bisected",
        ...base,
        previousCandidateSha: candidateSha,
        candidateSha: rebuilt,
        keptSlices: receipt.keptSlices,
        droppedSlices: receipt.droppedSlices,
        replayed: true,
      };
    }

    if (!hasCommit(repo, candidateSha)) git(repo, ["fetch", "--no-tags", "--quiet", remote, candidateRef], { allowFail: true });
    if (!hasCommit(repo, candidateSha)) return reject("candidate-unknown", `candidate ${candidateSha} is not in the refinery clone`);
    ensureCommit(repo, remote, startSha, null);
    if (!isAncestor(repo, startSha, candidateSha)) return reject("candidate-not-descendant", `${candidateSha} does not descend from ${startSha}`);
    const localSha = localRef(repo, candidateRef);
    const remoteSha = skipPush ? null : lsRemote(repo, remote, [candidateRef])[candidateRef];
    if ((localSha && localSha !== candidateSha) || (remoteSha && remoteSha !== candidateSha)) {
      return reject("candidate-ref-moved", `${candidateRef} is at ${localSha ?? remoteSha}, not ${candidateSha}`);
    }
    const commits = waveCommits(repo, startSha, candidateSha);
    let prev = startSha;
    for (const c of commits) {
      if (c.parents.length !== 1 || c.parents[0] !== prev) return reject("nonlinear-candidate", `${c.sha} is not a linear wave commit on ${prev}`);
      prev = c.sha;
    }

    const results = new Map();
    const verifyAt = async (sha) => {
      if (!results.has(sha)) results.set(sha, await verifyCommit(repo, sha, verifyCmd, verifyTimeoutMs));
      return results.get(sha);
    };
    const sliceInfo = (c) => ({ slug: c.slice, commitSha: c.sha, workerSha: c.workerSha });

    const tipResult = await verifyAt(candidateSha);
    if (tipResult.ok) {
      return { ok: true, verdict: "candidate-green", ...base, candidateSha, previousCandidateSha: candidateSha, keptSlices: commits.map(sliceInfo), droppedSlices: [] };
    }
    const baseResult = await verifyAt(startSha);
    if (!baseResult.ok) {
      return { ok: false, verdict: "bisect-failed", ...base, reason: "baseline-red", candidateSha, failingCommand: verifyCmd, ...verifyFields(baseResult) };
    }

    // stack: the current candidate's wave commits (each with its original commit for reporting).
    let stack = commits.map((c) => ({ ...c, original: c.sha }));
    const dropped = [];
    const wt = addWorktree(repo, startSha);
    let tip;
    try {
      for (let round = 0; ; round++) {
        if (round > commits.length) throw new InfraError("bisect did not converge");
        // The stack tip fails and startSha passes: find the first failing prefix.
        let lo = 0;
        let hi = stack.length - 1;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if ((await verifyAt(stack[mid].sha)).ok) lo = mid + 1;
          else hi = mid;
        }
        const guilty = stack[hi];
        const failure = results.get(guilty.sha);
        dropped.push({ slug: guilty.slice, commitSha: guilty.original, workerSha: guilty.workerSha, reason: "verify-fail", exitCode: failure?.exitCode ?? null, timedOut: failure?.timedOut ?? false, stderrTail: failure?.stderrTail ?? "" });

        // Rebuild everything after the guilty commit on top of its parent.
        let parent = hi === 0 ? startSha : stack[hi - 1].sha;
        const rebuilt = stack.slice(0, hi);
        for (const c of stack.slice(hi + 1)) {
          git(wt.dir, ["reset", "--hard", "--quiet", parent]);
          const picked = pickOnto(wt.dir, c.sha);
          if (!picked.ok) {
            dropped.push({ slug: c.slice, commitSha: c.original, workerSha: c.workerSha, reason: "conflict", conflictedFiles: picked.conflictedFiles });
            continue;
          }
          const newSha = commitTree(repo, picked.tree, parent, c.message, authorEnv(repo, c.sha));
          rebuilt.push({ ...c, sha: newSha, parents: [parent] });
          parent = newSha;
        }
        stack = rebuilt;
        tip = stack.length > 0 ? stack[stack.length - 1].sha : startSha;
        if ((await verifyAt(tip)).ok) break;
      }
    } finally {
      wt.remove();
    }

    const keptSlices = stack.map((c) => ({ slug: c.slice, commitSha: c.sha, originalCommitSha: c.original, workerSha: c.workerSha }));
    writeReceipt(commonDir, { originalCandidateSha: candidateSha, startSha, rebuiltCandidateSha: tip, keptSlices, droppedSlices: dropped, verdict: "bisected" });
    setCandidate(repo, remote, candidateRef, tip, { localSha, remoteSha }, { push: !skipPush && remoteSha !== null });
    return {
      ok: true,
      verdict: "bisected",
      ...base,
      previousCandidateSha: candidateSha,
      candidateSha: tip,
      keptSlices,
      droppedSlices: dropped,
      verifyRuns: results.size,
      replayed: false,
    };
  } finally {
    release();
  }
}

// ---------- verify-baseline ----------

async function cmdVerifyBaseline(o) {
  const { dir: repo } = setupRepo(o);
  const remote = optStr(o, "remote") ?? "origin";
  const sha = reqSha(o, "sha");
  const verifyCmd = reqStr(o, "verifyCmd");
  const verifyTimeoutMs = optNum(o, "verifyTimeoutMs", DEFAULT_VERIFY_TIMEOUT_MS);
  ensureCommit(repo, remote, sha, null);
  const r = await verifyCommit(repo, sha, verifyCmd, verifyTimeoutMs);
  return { ok: r.ok, verdict: r.ok ? "baseline-ok" : "baseline-red", subcommand: "verify-baseline", sha, failingCommand: r.ok ? null : verifyCmd, ...verifyFields(r) };
}

// ---------- main ----------

function checkNodeVersion() {
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (major < 23 || (major === 23 && minor < 6)) throw new UsageError(`Node >= 23.6 required (running ${process.versions.node})`);
}

async function main() {
  let code = 0;
  try {
    checkNodeVersion();
    const { sub, opts } = parseArgs(process.argv.slice(2));
    const result = await SUBCOMMANDS[sub](opts);
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } catch (e) {
    if (e instanceof UsageError) {
      process.stderr.write(`refinery-land: ${e.message}\n`);
      code = 2;
    } else {
      process.stderr.write(`refinery-land: unexpected failure: ${e instanceof InfraError ? e.message : (e?.stack ?? e)}\n`);
      code = 1;
    }
  } finally {
    runCleanups();
  }
  process.exitCode = code;
}

await main();
