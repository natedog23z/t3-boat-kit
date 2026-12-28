#!/usr/bin/env node
// Host maintenance only. Never called by a workflow or its preflight.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { ACTIVE_WORKFLOW_STATUSES, listActiveWorkflowRuns } from "./lib/t3-activity.mjs";

const usage = `Usage: node scripts/prune-host.mjs [options]
  --dry-run             report candidates without deleting anything
  --json                print a single JSON report
  --min-age-hours N     minimum age in hours (default 24)
  --worktrees-dir PATH  default ~/.t3/worktrees
  --refinery-dir PATH   default ~/t3-refinery
  --missions-dir PATH   default ~/.local/state/t3-thread-missions (ended Missions' scratch only)
  --include-caches      also remove old npm cache temporary files
  --help                show this help`;

function options() {
  const { values: v } = parseArgs({ options: {
    "dry-run": { type: "boolean" }, json: { type: "boolean" }, help: { type: "boolean" },
    "min-age-hours": { type: "string", default: "24" }, "include-caches": { type: "boolean" },
    "worktrees-dir": { type: "string", default: path.join(os.homedir(), ".t3/worktrees") },
    "refinery-dir": { type: "string", default: path.join(os.homedir(), "t3-refinery") },
    "missions-dir": { type: "string", default: path.join(os.homedir(), ".local/state/t3-thread-missions") },
  } });
  const hours = Number(v["min-age-hours"]);
  if (!v["min-age-hours"].trim() || !Number.isFinite(hours) || hours < 0) {
    throw new Error("--min-age-hours must be a non-negative finite number");
  }
  const roots = [v["worktrees-dir"], v["refinery-dir"], v["missions-dir"]].map((value) => {
    if (!value.trim()) throw new Error("empty root path");
    const root = normalize(value);
    if (root === path.parse(root).root || root === normalize(os.homedir()) || root === normalize(process.cwd())) {
      throw new Error("use dedicated worktree, Refinery and Mission roots");
    }
    return root + path.sep;
  });
  if (roots.some((a, i) => roots.some((b, j) => i !== j && a.startsWith(b)))) throw new Error("cleanup roots overlap");
  return { ...v, hours };
}

function command(bin, args, env = process.env) {
  return execFileSync(bin, args, {
    encoding: "utf8", timeout: 30_000, maxBuffer: 16 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"], env,
  }).trimEnd();
}

// Mission records, read-only. No database means no Missions. Any other problem is fatal.
async function readMissions(dir) {
  const file = path.join(dir, "missions.db");
  if (!fs.existsSync(file)) return new Map();
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return new Map(db.prepare("SELECT id, record FROM missions").all().map(({ id, record }) => {
      const s = JSON.parse(record);
      if (!/^[a-z][a-z0-9-]{0,39}$/.test(id) || !Number.isFinite(s.updated)) throw new Error();
      return [id, { terminal: s.terminal === true, updated: s.updated }];
    }));
  } finally {
    db.close();
  }
}

// Hold an active Mission's scratch and Refinery clone, and every worktree while any Mission runs.
function missionHold(missions, root, kind, dir, cutoff) {
  const active = [...missions].filter(([, m]) => !m.terminal).map(([id]) => id);
  if (kind === "worktree" && active.length) return "active-mission";
  const name = path.basename(dir).toLowerCase();
  if (kind === "refinery" && active.some((id) => name === id || name.endsWith("-" + id))) return "active-mission";
  if (kind !== "mission") return;
  const m = missions.get(path.relative(root, dir).split(path.sep)[0]);
  if (!m?.terminal) return "active-mission";
  if (m.updated > cutoff) return "too-new";
}

// The CLI's thread list is project-scoped and lacks worktree paths. Read the T3 v2
// projection across ALL projects, including snoozed threads. Schema drift is fatal.
async function activity(cutoff) {
  const workflows = new Set();
  const { DatabaseSync } = await import("node:sqlite");
  const base = process.env.T3CODE_HOME || path.join(os.homedir(), ".t3");
  const db = new DatabaseSync(path.join(base, "userdata/statev2.sqlite"), { readOnly: true });
  try {
    const threads = db.prepare(`
      SELECT t.thread_id, t.payload_json, p.workspace_root,
        EXISTS (SELECT 1 FROM orchestration_v2_projection_runs r
                WHERE r.thread_id = t.thread_id AND
                  (r.completed_at IS NULL OR r.status NOT IN ('completed','failed','cancelled','interrupted'))) busy
      FROM orchestration_v2_projection_threads t
      LEFT JOIN projection_projects p ON p.project_id = t.project_id
      WHERE t.deleted_at IS NULL`);
    const placeholders = ACTIVE_WORKFLOW_STATUSES.map(() => "?").join(",");
    const runs = db.prepare(`SELECT run_id FROM workflow_runs WHERE status IN (${placeholders})`);
    for (const { status, runs: rows } of listActiveWorkflowRuns({ command })) {
      for (const row of rows) {
        if (row.status !== status || typeof row.runId !== "string" || !row.runId.trim()) throw new Error();
        workflows.add(row.runId.toLowerCase());
      }
    }
    const version = db.prepare("PRAGMA data_version");
    let previous, check;
    function snapshot() {
      const { data_version } = version.get();
      if (previous === data_version) return check;
      previous = data_version;
      for (const { run_id } of runs.all(...ACTIVE_WORKFLOW_STATUSES)) {
        if (!run_id?.trim()) throw new Error();
        workflows.add(run_id.toLowerCase());
      }
      const paths = new Set();
      for (const row of threads.all()) {
        const t = JSON.parse(row.payload_json);
        if (t.id !== row.thread_id || ![null, "active", "settled"].includes(t.settledOverride) ||
            (t.worktreePath !== null && !path.isAbsolute(t.worktreePath))) throw new Error();
        if (!row.busy && t.settledOverride === "settled" && Number.isFinite(Date.parse(t.settledAt)) && !t.unsettledAt) continue;
        // Automated workflow/delegate step threads never set settledOverride="settled" when done.
        // Once idle (not busy), not explicitly pinned active, and untouched past min-age, let
        // worktree checks (dirty, unpushed, locked, active-workflow) decide safely.
        const isAutomated = /^(mcp:launch:|workflow:|thread:delegated-task:)/.test(row.thread_id);
        const updatedMs = Date.parse(t.updatedAt);
        if (!row.busy && isAutomated && t.settledOverride !== "active" && Number.isFinite(updatedMs) && updatedMs <= cutoff) continue;
        const dir = t.worktreePath ?? row.workspace_root;
        if (!path.isAbsolute(dir)) throw new Error();
        paths.add(normalize(dir));
        try {
          paths.add(normalize(fs.realpathSync(dir)));
        } catch (err) {
          if (err.code !== "ENOENT") throw err;
        }
      }
      check = (kind, dir) => {
        // Workflow list has run IDs but no complete worktree mapping. Hold all
        // worktrees while any workflow is live, including paused runs.
        if (kind === "worktree" && workflows.size) return "active-workflow";
        if (kind === "refinery" && workflows.has(path.basename(dir).toLowerCase())) return "active-workflow";
        const candidate = normalize(dir);
        for (const p of paths) {
          if (p === candidate || p.startsWith(candidate + path.sep)) return "active-thread";
        }
      };
      return check;
    }
    return { snapshot, close: () => db.close() };
  } catch (err) {
    db.close();
    throw err;
  }
}

function normalize(file) {
  return path.resolve(file).normalize().toLowerCase();
}

class Skip extends Error {}
function skip(reason) { throw new Skip(reason); }

function inspect(file) {
  const st = fs.lstatSync(file);
  if (st.isSymbolicLink() || fs.realpathSync(file) !== file) skip("symlink");
  return st;
}

function checkLock(file) {
  const lock = JSON.parse(fs.readFileSync(file, "utf8"));
  const pid = typeof lock === "number" ? lock : lock.pid;
  if (!Number.isInteger(pid) || pid <= 0 || (lock.host && lock.host !== os.hostname())) skip("locked");
  try {
    process.kill(pid, 0);
  } catch (err) {
    if (err.code === "ESRCH") return;
  }
  skip("locked"); // EPERM also means alive.
}

// Walk without following links. Refuse any symlink escaping rootNorm, any mount
// boundary or special file; skip over harmless internal symlinks (e.g. node_modules/.bin/*)
// without following them. Count logical file bytes, excluding shared hardlinks.
function measure(dir, device, kind, rootNorm) {
  let bytes = 0;
  for (const name of fs.readdirSync(dir)) {
    const file = path.join(dir, name);
    const st = fs.lstatSync(file);
    if (st.isSymbolicLink()) {
      const targetNorm = normalize(path.resolve(dir, fs.readlinkSync(file)));
      if (targetNorm !== rootNorm && !targetNorm.startsWith(rootNorm + path.sep)) skip("symlink");
      continue;
    }
    if (st.dev !== device) skip("unreadable");
    if (st.isDirectory()) bytes += measure(file, device, kind, rootNorm);
    else if (st.isFile()) {
      if (kind === "refinery" && [".swarm-refinery.lock", "t3-refinery.lock"].includes(name)) {
        checkLock(file);
      }
      if (st.nlink === 1) bytes += st.size;
    } else skip("unreadable");
  }
  return bytes;
}

const gitEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));
function git(dir, ...args) {
  return command("git", ["--no-optional-locks", "-C", dir, ...args], gitEnv);
}
function gitRaw(dir, ...args) {
  return execFileSync("git", ["--no-optional-locks", "-C", dir, ...args], {
    encoding: "utf8", timeout: 30_000, maxBuffer: 16 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"], env: gitEnv,
  });
}

function patchId(diff) {
  if (!diff) return "";
  const out = execFileSync("git", ["patch-id", "--stable"], {
    input: diff, encoding: "utf8", timeout: 30_000, maxBuffer: 16 * 1024 * 1024,
    stdio: ["pipe", "pipe", "pipe"], env: gitEnv,
  }).trim();
  return out.split(/\s+/)[0] || "";
}

// Read-only check for rebased, cherry-picked, or squash-merged commits on a trunk ref.
function isMergedEquivalent(parent, head) {
  const targets = new Set(
    git(parent, "for-each-ref", "--format=%(objectname)",
      "refs/remotes/*/HEAD", "refs/remotes/*/main", "refs/remotes/*/master",
      "refs/heads/main", "refs/heads/master",
    ).split(/\r?\n/).filter(Boolean),
  );
  for (const target of targets) {
    try {
      // Every non-merge commit in target..head is already patch-equivalent on target.
      if (git(parent, "rev-list", "--merges", "--count", `${target}..${head}`) === "0") {
        const cherry = git(parent, "cherry", target, head);
        if (cherry && !/^\+ /m.test(cherry)) return true;
      }
      // Multi-commit squash merge: match the net mb..head diff against a single-parent
      // commit in mb..target whose changed file set matches identically.
      const mb = git(parent, "merge-base", target, head);
      if (!mb || mb === head) continue;
      const branchFiles = gitRaw(parent, "diff", "--name-only", "--no-renames", "-z", mb, head)
        .split("\0").filter(Boolean).sort().join("\0");
      if (!branchFiles) continue;
      const log = gitRaw(parent, "log", "--first-parent", "-n", "200", "--format=format:%x1e%H", "--name-only", "--no-renames", "-z", `${mb}..${target}`);
      let branchPid;
      for (const block of log.split("\x1e")) {
        if (!block) continue;
        const nl = block.indexOf("\n");
        if (nl === -1) continue;
        const sha = block.slice(0, nl).replace(/\0+$/, "");
        const files = block.slice(nl + 1).split("\0").filter(Boolean).sort().join("\0");
        if (files !== branchFiles) continue;
        if (branchPid === undefined) {
          branchPid = patchId(gitRaw(parent, "diff", "--full-index", "--no-ext-diff", "--no-textconv", "--no-renames", mb, head));
          if (!branchPid) break;
        }
        const commitPid = patchId(gitRaw(parent, "diff-tree", "-p", "--full-index", "--no-ext-diff", "--no-textconv", "--no-renames", `${sha}^1`, sha));
        if (commitPid && commitPid === branchPid) return true;
      }
    } catch {
      // Unrelated histories (merge-base exit 1) or oversized diffs fall back to "unpushed".
    }
  }
  return false;
}

function worktree(dir, cutoff) {
  const marker = path.join(dir, ".git");
  const st = inspect(marker);
  if (!st.isFile()) skip("unreadable");
  if (st.mtimeMs > cutoff) skip("too-new");
  const match = /^gitdir: ([^\r\n]+)\r?\n?$/.exec(fs.readFileSync(marker, "utf8"));
  if (!match) skip("unreadable");
  const admin = path.resolve(dir, match[1]);
  const common = path.dirname(path.dirname(admin));
  const parent = path.dirname(common);
  if (path.basename(common) !== ".git" || path.basename(path.dirname(admin)) !== "worktrees") skip("unreadable");
  try {
    if (!inspect(admin).isDirectory()) skip("unreadable");
  } catch (err) {
    // No git status is possible for an orphan. Never discard uninspectable files.
    if (err.code !== "ENOENT" || fs.readdirSync(dir).length !== 1) throw err;
    return {
      remove() {
        if (fs.lstatSync(admin, { throwIfNoEntry: false })) skip("unreadable");
        fs.unlinkSync(marker);
        fs.rmdirSync(dir);
      },
    };
  }
  if (fs.lstatSync(path.join(admin, "locked"), { throwIfNoEntry: false })) skip("locked");
  const backlink = path.join(admin, "gitdir");
  if (!inspect(backlink).isFile() || path.resolve(admin, fs.readFileSync(backlink, "utf8").trimEnd()) !== marker ||
      git(dir, "rev-parse", "--show-toplevel") !== dir ||
      git(dir, "rev-parse", "--path-format=absolute", "--git-common-dir") !== common ||
      git(parent, "rev-parse", "--show-toplevel") !== parent) skip("unreadable");
  const head = git(dir, "rev-parse", "--verify", "HEAD");
  if (git(dir, "status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none")) skip("dirty");
  const branch = git(dir, "branch", "--show-current");
  const upstream = branch && git(dir, "for-each-ref", "--format=%(upstream)", "refs/heads/" + branch);
  const liveUpstream = upstream && git(parent, "for-each-ref", "--format=%(refname)", upstream).split(/\r?\n/).includes(upstream);
  if (liveUpstream) {
    if (git(dir, "rev-list", "--count", `${upstream}..HEAD`) !== "0") skip("unpushed");
  } else {
    const refs = git(parent, "for-each-ref", "--contains", head, "--format=%(refname)", "refs/remotes", "refs/heads/main", "refs/heads/master");
    if (!/^refs\/(remotes\/|heads\/(main|master)$)/m.test(refs) && !isMergedEquivalent(parent, head)) skip("unpushed");
  }
  return {
    parent,
    remove() {
      if (git(dir, "rev-parse", "--verify", "HEAD") !== head) skip("unpushed");
      git(parent, "worktree", "remove", dir);
    },
  };
}

function verifyUnchanged(file, st) {
  const now = inspect(file);
  if (st.dev !== now.dev || st.ino !== now.ino || st.mtimeMs !== now.mtimeMs) skip("too-new");
}

// Check the run lock and the actual clone lock again right before removal.
function checkRunLocks(dir) {
  for (const rel of [".swarm-refinery.lock", "repo/.git/t3-refinery.lock"]) {
    const file = path.join(dir, rel);
    if (fs.lstatSync(file, { throwIfNoEntry: false })) {
      if (!inspect(file).isFile()) skip("locked");
      checkLock(file);
    }
  }
}

async function prune(opts, report) {
  const cutoff = Date.now() - opts.hours * 3600_000;
  const live = await activity(cutoff);
  try {
    const missionsRoot = path.resolve(opts["missions-dir"]);
    async function holds() {
      const missions = await readMissions(missionsRoot);
      const check = live.snapshot();
      return {
        missions,
        reason: (kind, file) => missionHold(missions, missionsRoot, kind, file, cutoff) ?? check(kind, file),
      };
    }
    const { missions, reason: active } = await holds();
    const candidates = [];
    const parents = new Set();
    function skipped(kind, file, err) {
      report.skipped.push({ kind, path: file, reason: err instanceof Skip ? err.message : "unreadable" });
    }
    function scan(kind, file, depth, device) {
      try {
        const st = inspect(file);
        if (device !== undefined && st.dev !== device) skip("unreadable");
        if (depth) {
          if (!st.isDirectory()) skip("unreadable");
          for (const name of fs.readdirSync(file)) scan(kind, path.join(file, name), depth - 1, st.dev);
          return;
        }
        const reason = active(kind, file);
        if (reason) skip(reason);
        if (st.mtimeMs > cutoff) skip("too-new");
        if (kind === "cache" ? !st.isFile() || st.nlink !== 1 : !st.isDirectory()) skip("unreadable");
        candidates.push({ kind, file, st });
      } catch (err) {
        if (device === undefined && ["ENOENT", "ENOTDIR"].includes(err.code)) return;
        skipped(kind, file, err);
      }
    }
    scan("worktree", path.resolve(opts["worktrees-dir"]), 2);
    scan("refinery", path.resolve(opts["refinery-dir"]), 3);
    // Kept receipts and missions.db always stay. Only named scratch directories are candidates.
    for (const id of missions.keys()) {
      const own = path.join(missionsRoot, id);
      if (!fs.lstatSync(own, { throwIfNoEntry: false })?.isDirectory()) continue;
      scan("mission", path.join(own, "parent"), 0);
      for (const name of fs.readdirSync(own)) scan("mission", path.join(own, name, "qa-temp"), 0);
    }
    if (opts["include-caches"]) scan("cache", path.join(os.homedir(), ".npm/_cacache/tmp"), 1);

    for (const { kind, file, st } of candidates) {
      let bytes, action;
      try {
        verifyUnchanged(file, st);
        bytes = kind === "cache" ? st.size : measure(file, st.dev, kind, normalize(file));
        if (kind === "worktree") action = worktree(file, cutoff);
        else if (kind === "cache") action = { remove: () => fs.unlinkSync(file) };
        else action = { remove: () => fs.rmSync(file, { recursive: true }) };
      } catch (err) {
        skipped(kind, file, err);
        continue;
      }
      // Re-read live state after expensive checks. A failed refresh aborts the run.
      const reason = (await holds()).reason(kind, file);
      try {
        if (reason) skip(reason);
        verifyUnchanged(file, st);
        if (kind === "refinery") checkRunLocks(file);
        if (!opts["dry-run"]) {
          action.remove();
          if (action.parent) parents.add(action.parent);
          report.reclaimedBytes += bytes;
        }
        report.items.push({ kind, path: file, bytes, action: opts["dry-run"] ? "would-prune" : "pruned" });
      } catch (err) {
        skipped(kind, file, err);
      }
    }
    for (const parent of parents) {
      try { git(parent, "worktree", "prune"); }
      catch (err) { skipped("git-prune", parent, err); }
    }
  } finally {
    live.close();
  }
}

const report = { items: [], skipped: [], reclaimedBytes: 0 };
let opts;
try {
  opts = options();
  if (opts.help) console.log(usage);
  else await prune(opts, report);
} catch (err) {
  report.error = opts ? "T3 active-work inspection failed. Check the T3 CLI, local state schema and missions.db." : err.message;
  process.exitCode = opts ? 1 : 2;
}
if (!opts?.help) {
  if (process.argv.includes("--json")) console.log(JSON.stringify(report));
  else {
    if (report.error) console.error(report.error);
    for (const item of report.items) console.log(`${item.action} ${item.path} (${item.bytes} bytes)`);
    for (const item of report.skipped) console.log(`skip ${item.path} (${item.reason})`);
    console.log(`${report.items.length} ${opts?.["dry-run"] ? "eligible" : "pruned"}, ${report.skipped.length} skipped, ${report.reclaimedBytes} bytes reclaimed`);
  }
}
