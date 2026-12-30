#!/usr/bin/env node
// Installs or updates the kit's T3 workflows and skills on this machine. Zero dependencies; Node >= 23.6.
//
//   node scripts/sync.mjs [--dry-run] [--if-idle] [--force | --prune] [--json] [--all [--no-restart]]
//                         [--channel stable|main | --ref <tag-or-40-char-sha> | --skip-git]
//                         [--kit-dir <path>] [--home <path>]
//   node scripts/sync.mjs --check-only [--json] [--kit-dir <path>] [--home <path>]
//
// What it does, in order:
//   1. Active-work gate (skipped only with --force). Boat sandboxes: `<home>/t3boat-run/run-mcp.sh list`
//      (JSON `sandboxes`), when that file exists. T3 workflows: `t3 workflow list --status
//      running|waiting|paused --json`, when a t3 binary is found (a paused run resumes on the version it
//      started with, so it blocks a reload too). Thread-native Missions: non-terminal records in
//      <home>/.local/state/t3-thread-missions/missions.db, read-only, when that file exists. Pilot SWARMs:
//      the same for <home>/.local/state/t3-swarm-pilots/swarms.db.
//      Any non-empty list blocks. A check that errors fails closed.
//      Test overrides: T3_KIT_SYNC_BOAT_CHECK_CMD (run as-is), T3_KIT_SYNC_WORKFLOW_CHECK_CMD
//      (run with `--status <running|waiting|paused> --json` appended) and
//      T3_KIT_SYNC_NATIVE_MISSION_CHECK_CMD (prints a JSON array of Mission IDs), all through `sh -c`.
//   2. Git (only with --channel or --ref): refuses a dirty checkout, fetches origin, and detaches at the
//      latest numeric v* release tag (stable), origin/main (main) or the given tag / SHA. --skip-git (the default) syncs
//      the checkout as it is.
//   3. Workflows: copies each workflows/*.ts to T3CODE_WORKFLOWS or <home>/.t3/workflows/ (atomic, 0644).
//      Other files there, such as your own workflows, are never touched. T3 hot-reloads the directory.
//   4. Skills: for each skills/<name>/SKILL.md, symlinks <home>/{.agents,.claude,.codex}/skills/<name> to
//      <kit>/skills/<name>. An existing real file or directory there is never replaced: it is reported as
//      `skipped: existing non-symlink`.
//   5. Drift report: compares git HEAD of <home>/t3-workflow/repos/{t3boat,t3-relay,t3-board} with the
//      SHAs pinned in versions.json. Report only, unless --all.
//   6. --all: each companion repo reported `needs-update` is moved to its pinned SHA. A dirty checkout is
//      skipped (`skipped-dirty`). Otherwise: git fetch origin, git checkout --detach <pinned>, install when
//      the lockfile changed and run the repo's tests; on failure it checks the old SHA out again
//      (`failed-rolled-back`). t3-relay's LaunchAgent (<home>/Library/LaunchAgents/*t3-relay*.plist) is
//      restarted with `launchctl kickstart -k` unless --no-restart; t3boat and t3-board get a next action.
//      Untracked and ignored files (.env, .env.local, routes.json, local.json, run-mcp.sh) and Keychain
//      secrets are never touched. Test overrides: T3_KIT_SYNC_REPO_TEST_CMD replaces install + test (run
//      through `sh -c` in the repo with args <repo> <old-sha> <new-sha>), and T3_KIT_SYNC_RESTART_CMD
//      replaces launchctl (args <label> <plist>).
//
// --check-only skips all of the above and changes nothing (no gate, no fetch, no writes): it reports the
// kit's SHA, exact tag and release, each workflow's installed state and version, companion repo drift and
// active thread-native Missions and Pilot SWARMs (informational there).
// --json includes kitCheckUpdates, ready to pass to the kit_check_updates MCP tool.
//
// Exit codes: 0 synced (or --dry-run, --check-only, or --if-idle with active work), 1 active work or a
// failed check, 2 usage, git or file error, 3 a companion repo update failed (left at or rolled back to
// its old SHA).

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { workflowVersions } from "./lib/workflow-registrations.mjs";
import { findT3Binary, listActiveWorkflowRuns, toolPath, WorkflowCommandError } from "./lib/t3-activity.mjs";

const SKILL_ROOTS = [".agents/skills", ".claude/skills", ".codex/skills"];
const COMPANION_REPOS = ["t3boat", "t3-relay", "t3-board"];
const RELEASE_TAG_RE = /^v\d+(?:\.\d+)*$/;
const SHA_RE = /^[0-9a-f]{40}$/;
const CHECK_TIMEOUT_MS = 30_000;
const INSTALL_TIMEOUT_MS = 15 * 60_000;
// Per companion repo: the lockfile whose change triggers an install, the install, and the test commands.
const COMPANION_STEPS = {
  t3boat: { lockfile: "package-lock.json", install: ["npm", "ci"], tests: [["npm", "test"]] },
  "t3-relay": { lockfile: "bun.lock", install: ["bun", "install", "--frozen-lockfile"], tests: [["bun", "test"]] },
  "t3-board": { lockfile: "package-lock.json", install: ["npm", "ci"], tests: [["npm", "run", "typecheck"], ["npm", "test"]] },
};
const COMPANION_NEXT_ACTIONS = {
  t3boat: "Toggle t3boat off/on in T3 Settings -> Tools (or restart T3 Code) to load the new t3boat process.",
  "t3-board": "Deploy updated board: cd ~/t3-workflow/repos/t3-board && vercel deploy --prod",
};

const USAGE = `Usage: node scripts/sync.mjs [options]

  --dry-run              print planned actions; change nothing
  --if-idle              exit 0 (not 1) when active T3 workflows, Boat sandboxes, thread-native
                         Missions or Pilot SWARMs block the sync
  --force                skip the active-work gate (manual or emergency use only)
  --prune                prune finished worktrees and Refinery runs only after all checks confirm idle
  --all                  also move drifted companion repos (t3boat, t3-relay, t3-board) to their
                         versions.json pins: install, test, roll back on failure, restart t3-relay
  --no-restart           with --all: do not restart the t3-relay LaunchAgent
  --check-only           report kit SHA/tag, installed workflows and repo drift; change nothing
  --channel <stable|main>  fetch origin and detach at the latest numeric v* release tag or origin/main
  --ref <tag|sha>        fetch origin and detach at this tag or 40-char SHA
  --skip-git             sync the checkout as it is (default without --channel/--ref)
  --kit-dir <path>       kit checkout (default: this script's repo)
  --home <path>          home directory to install into (default: your home)
  --json                 print one JSON summary
  --help                 show this help

T3CODE_WORKFLOWS overrides <home>/.t3/workflows/ for both sync and --check-only.`;

class UsageError extends Error {}

function parseCli(argv) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      strict: true,
      allowPositionals: false,
      options: {
        "dry-run": { type: "boolean", default: false },
        "if-idle": { type: "boolean", default: false },
        force: { type: "boolean", default: false },
        prune: { type: "boolean", default: false },
        all: { type: "boolean", default: false },
        "no-restart": { type: "boolean", default: false },
        "check-only": { type: "boolean", default: false },
        channel: { type: "string" },
        ref: { type: "string" },
        "skip-git": { type: "boolean", default: false },
        "kit-dir": { type: "string" },
        home: { type: "string" },
        json: { type: "boolean", default: false },
        help: { type: "boolean", default: false },
      },
    });
  } catch (err) {
    throw new UsageError(err.message);
  }
  const v = parsed.values;
  if (v.channel !== undefined && !["stable", "main"].includes(v.channel)) {
    throw new UsageError(`--channel must be "stable" or "main", got "${v.channel}"`);
  }
  if (v.channel !== undefined && v.ref !== undefined) throw new UsageError("use --channel or --ref, not both");
  if (v["skip-git"] && (v.channel !== undefined || v.ref !== undefined)) {
    throw new UsageError("--skip-git cannot be combined with --channel or --ref");
  }
  if (v.ref !== undefined && !SHA_RE.test(v.ref) && !/^[A-Za-z0-9][A-Za-z0-9._\/-]*$/.test(v.ref)) {
    throw new UsageError(`--ref must be a tag name or a 40-char lowercase SHA, got "${v.ref}"`);
  }
  if (v["check-only"]) {
    const clash = ["dry-run", "if-idle", "force", "prune", "all", "no-restart", "skip-git"].filter((k) => v[k]);
    if (v.channel !== undefined) clash.push("channel");
    if (v.ref !== undefined) clash.push("ref");
    if (clash.length) throw new UsageError(`--check-only cannot be combined with --${clash.join(", --")}`);
  }
  if (v["no-restart"] && !v.all) throw new UsageError("--no-restart only applies with --all");
  if (v.prune && v.force) throw new UsageError("--prune cannot be combined with --force");
  const defaultKit = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  return {
    dryRun: v["dry-run"],
    ifIdle: v["if-idle"],
    force: v.force,
    prune: v.prune,
    all: v.all,
    noRestart: v["no-restart"],
    checkOnly: v["check-only"],
    channel: v.channel ?? null,
    ref: v.ref ?? null,
    kitDir: path.resolve(v["kit-dir"] ?? defaultKit),
    home: path.resolve(v.home ?? os.homedir()),
    json: v.json,
    help: v.help,
  };
}

function run(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, { encoding: "utf8", timeout: CHECK_TIMEOUT_MS, ...opts });
  return {
    ok: !res.error && res.status === 0,
    status: res.status,
    stdout: (res.stdout ?? "").trim(),
    stderr: (res.stderr ?? "").trim(),
    error: res.error ? res.error.message : null,
  };
}

function git(kitDir, args) {
  // --no-optional-locks keeps `git status` from rewriting the index, so read-only checks write nothing.
  return run("git", ["--no-optional-locks", "-C", kitDir, ...args], { timeout: 120_000 });
}

function failText(r) {
  return (r.error ?? r.stderr ?? r.stdout ?? `exit ${r.status}`).toString().replace(/\s*\n\s*/g, " | ").slice(0, 300) || `exit ${r.status}`;
}

// ---------- Active-work gate ----------

function parseJsonLoose(text) {
  try {
    return JSON.parse(text);
  } catch {
    const start = text.search(/[[{]/);
    if (start < 0) throw new Error("no JSON in output");
    return JSON.parse(text.slice(start));
  }
}

function checkBoat(home) {
  const override = process.env.T3_KIT_SYNC_BOAT_CHECK_CMD;
  const script = path.join(home, "t3boat-run", "run-mcp.sh");
  let r;
  if (override) r = run("sh", ["-c", override]);
  else if (fs.existsSync(script)) r = run(script, ["list"]);
  else return { status: "skipped", detail: "no t3boat-run/run-mcp.sh", active: [] };
  if (!r.ok) return { status: "error", detail: `boat list failed: ${failText(r)}`, active: [] };
  try {
    const doc = parseJsonLoose(r.stdout);
    if (!doc || !Array.isArray(doc.sandboxes)) throw new Error("missing sandboxes array");
    const active = doc.sandboxes.map((s) => (s && typeof s === "object" ? (s.id ?? s.name ?? JSON.stringify(s)) : String(s)));
    return { status: active.length ? "active" : "idle", detail: `${active.length} sandbox(es)`, active };
  } catch (err) {
    return { status: "error", detail: `boat list output unreadable: ${err.message}`, active: [] };
  }
}

function checkWorkflows(home) {
  const override = process.env.T3_KIT_SYNC_WORKFLOW_CHECK_CMD;
  const t3 = override ? null : findT3Binary(home);
  if (!override && !t3) return { status: "skipped", detail: "no t3 binary found", active: [] };
  const active = [];
  function command(bin, args) {
    const result = run(bin, args);
    if (!result.ok) throw new Error(failText(result));
    return result.stdout;
  }
  try {
    for (const { status, runs } of listActiveWorkflowRuns({ command, binary: t3, override, parse: parseJsonLoose })) {
      for (const item of runs) {
        const id = item && typeof item === "object" ? `${item.workflow ?? "workflow"}:${item.runId ?? "?"}` : String(item);
        active.push(`${id} (${status})`);
      }
    }
  } catch (err) {
    const detail = err instanceof WorkflowCommandError ? err.message : `t3 workflow list output unreadable: ${err.message}`;
    return { status: "error", detail, active: [] };
  }
  return { status: active.length ? "active" : "idle", detail: `${active.length} run(s)`, active };
}

// Missions run this checkout's command and skill, so an update must wait until they are terminal.
function checkNativeMissions(home) {
  const override = process.env.T3_KIT_SYNC_NATIVE_MISSION_CHECK_CMD;
  try {
    let active;
    if (override) {
      const r = run("sh", ["-c", override]);
      if (!r.ok) throw new Error(failText(r));
      active = parseJsonLoose(r.stdout);
      if (!Array.isArray(active)) throw new Error("expected a JSON array");
      active = active.map(String);
    } else {
      const file = path.join(home, ".local/state/t3-thread-missions/missions.db");
      // Absent is idle. Any other stat error throws and fails closed.
      if (!fs.statSync(file, { throwIfNoEntry: false })) return { status: "idle", detail: "no Mission database", active: [] };
      const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
      const db = new DatabaseSync(file, { readOnly: true });
      try {
        db.exec("PRAGMA busy_timeout=5000");
        active = db
          .prepare("SELECT id FROM missions WHERE coalesce(json_extract(record,'$.terminal'),0)=0 ORDER BY id")
          .all()
          .map((row) => row.id);
      } finally {
        db.close();
      }
    }
    return { status: active.length ? "active" : "idle", detail: `${active.length} Mission(s)`, active };
  } catch (err) {
    return { status: "error", detail: `native Mission check failed: ${err.message}`, active: [] };
  }
}

// A Pilot can be planning, paused or in local QA with no sandbox or workflow for the other checks to see.
function checkPilotSwarms(home) {
  try {
    const file = path.join(home, ".local/state/t3-swarm-pilots/swarms.db");
    if (!fs.statSync(file, { throwIfNoEntry: false })) return { status: "idle", detail: "no Pilot database", active: [] };
    const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      db.exec("PRAGMA busy_timeout=5000");
      const active = db.prepare("SELECT id FROM swarms WHERE terminal = 0 ORDER BY id").all().map((row) => row.id);
      return { status: active.length ? "active" : "idle", detail: `${active.length} Pilot SWARM(s)`, active };
    } finally {
      db.close();
    }
  } catch (err) {
    return { status: "error", detail: `Pilot SWARM check failed: ${err.message}`, active: [] };
  }
}

function pruneHost(opts) {
  const script = fileURLToPath(new URL("./prune-host.mjs", import.meta.url));
  const env = { ...process.env, HOME: opts.home };
  if (opts.home !== os.homedir()) env.T3CODE_HOME = path.join(opts.home, ".t3");
  const t3 = findT3Binary(opts.home);
  if (t3) env.PATH = path.dirname(t3) + path.delimiter + env.PATH;
  const r = run(process.execPath, [script, "--json", ...(opts.dryRun ? ["--dry-run"] : [])], {
    env, timeout: INSTALL_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024,
  });
  if (!r.ok) throw new Error("host prune failed. Check T3 CLI and local thread state.");
  return JSON.parse(r.stdout);
}

// ---------- Git ----------

// Match compareReleases in mcp/src/source.ts without requiring a TypeScript runtime.
function compareReleaseTags(a, b) {
  const left = a.slice(1).split(".").map(Number);
  const right = b.slice(1).split(".").map(Number);
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function gitSync(opts) {
  const result = { mode: opts.channel ? `channel:${opts.channel}` : `ref:${opts.ref}`, from: null, to: null, target: null, actions: [] };
  const head = git(opts.kitDir, ["rev-parse", "HEAD"]);
  if (!head.ok) throw new Error(`${opts.kitDir} is not a git checkout: ${failText(head)}`);
  result.from = head.stdout;
  const dirty = git(opts.kitDir, ["status", "--porcelain"]);
  if (!dirty.ok) throw new Error(`git status failed: ${failText(dirty)}`);
  if (dirty.stdout) throw new Error(`refusing git sync: ${opts.kitDir} has uncommitted changes`);

  result.actions.push("git fetch origin --tags --prune --force");
  if (!opts.dryRun) {
    const f = git(opts.kitDir, ["fetch", "origin", "--tags", "--prune", "--force"]);
    if (!f.ok) throw new Error(`git fetch failed: ${failText(f)}`);
  }

  let target;
  if (opts.channel === "main") {
    target = "origin/main";
  } else if (opts.channel === "stable") {
    const tags = git(opts.kitDir, ["tag", "-l", "v*"]);
    if (!tags.ok) throw new Error(`git tag failed: ${failText(tags)}`);
    target = tags.stdout.split("\n").filter((tag) => RELEASE_TAG_RE.test(tag)).sort(compareReleaseTags).at(-1);
    if (!target) throw new Error("no numeric v* release tags found for the stable channel");
  } else if (SHA_RE.test(opts.ref)) {
    target = opts.ref;
    if (!git(opts.kitDir, ["cat-file", "-e", `${target}^{commit}`]).ok) {
      result.actions.push(`git fetch origin ${target}`);
      if (!opts.dryRun) {
        const f = git(opts.kitDir, ["fetch", "origin", target]);
        if (!f.ok) throw new Error(`git fetch of ${target} failed: ${failText(f)}`);
      }
    }
  } else {
    target = `refs/tags/${opts.ref}`;
  }
  result.target = target;
  const resolved = git(opts.kitDir, ["rev-parse", "--verify", "--quiet", `${target}^{commit}`]);
  if (!resolved.ok) {
    if (opts.dryRun) {
      result.to = null;
      result.actions.push(`git checkout --detach ${target} (not resolvable until fetched)`);
      return result;
    }
    throw new Error(`cannot resolve ${target}`);
  }
  result.to = resolved.stdout;
  if (result.to === result.from) {
    result.actions.push(`already at ${target} (${result.to})`);
    return result;
  }
  result.actions.push(`git checkout --detach ${result.to} (${target})`);
  if (!opts.dryRun) {
    const c = git(opts.kitDir, ["checkout", "--quiet", "--detach", result.to]);
    if (!c.ok) throw new Error(`git checkout failed: ${failText(c)}`);
  }
  return result;
}

// ---------- Workflows ----------

function workflowsDir(home) {
  const override = process.env.T3CODE_WORKFLOWS?.trim();
  return override ? path.resolve(override) : path.join(home, ".t3", "workflows");
}

function syncWorkflows(opts, warnings) {
  const srcDir = path.join(opts.kitDir, "workflows");
  const destDir = workflowsDir(opts.home);
  const actions = [];
  if (!fs.existsSync(srcDir)) {
    warnings.push(`no workflows/ directory in ${opts.kitDir}`);
    return actions;
  }
  const names = fs
    .readdirSync(srcDir, { withFileTypes: true })
    .filter((d) => d.isFile() && /^[A-Za-z0-9][A-Za-z0-9._-]*\.ts$/.test(d.name))
    .map((d) => d.name)
    .sort();
  for (const name of names) {
    const src = path.join(srcDir, name);
    const dest = path.join(destDir, name);
    const content = fs.readFileSync(src);
    let st = null;
    try {
      st = fs.lstatSync(dest);
    } catch (err) {
      if (err.code !== "ENOENT") throw err;
    }
    if (st && !st.isFile()) {
      const msg = `${dest}: skipped: existing non-regular file`;
      warnings.push(msg);
      actions.push({ name, dest, action: "skipped", detail: "existing non-regular file" });
      continue;
    }
    if (st && fs.readFileSync(dest).equals(content)) {
      if ((st.mode & 0o777) === 0o644) {
        actions.push({ name, dest, action: "unchanged" });
      } else {
        if (!opts.dryRun) fs.chmodSync(dest, 0o644);
        actions.push({ name, dest, action: "mode-fixed", detail: `${(st.mode & 0o777).toString(8)} -> 644` });
      }
      continue;
    }
    const action = st ? "updated" : "installed";
    if (!opts.dryRun) {
      fs.mkdirSync(destDir, { recursive: true });
      // The temp name starts with a dot and does not end in .ts, so T3 never loads it.
      const tmp = path.join(destDir, `.${name}.sync-${process.pid}-${Date.now()}`);
      try {
        fs.writeFileSync(tmp, content, { mode: 0o644 });
        fs.chmodSync(tmp, 0o644);
        fs.renameSync(tmp, dest);
      } catch (err) {
        fs.rmSync(tmp, { force: true });
        throw err;
      }
    }
    actions.push({ name, dest, action });
  }
  return actions;
}

// ---------- Skills ----------

function syncSkills(opts, warnings) {
  const skillsDir = path.join(opts.kitDir, "skills");
  const actions = [];
  if (!fs.existsSync(skillsDir)) {
    warnings.push(`no skills/ directory in ${opts.kitDir}`);
    return actions;
  }
  const names = fs
    .readdirSync(skillsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && fs.existsSync(path.join(skillsDir, d.name, "SKILL.md")))
    .map((d) => d.name)
    .sort();
  for (const name of names) {
    const target = path.join(skillsDir, name);
    for (const root of SKILL_ROOTS) {
      const parent = path.join(opts.home, root);
      const dest = path.join(parent, name);
      let st = null;
      try {
        st = fs.lstatSync(dest);
      } catch (err) {
        if (err.code !== "ENOENT") throw err;
      }
      if (st && !st.isSymbolicLink()) {
        warnings.push(`${dest}: skipped: existing non-symlink`);
        actions.push({ name, dest, action: "skipped", detail: "existing non-symlink" });
        continue;
      }
      if (st) {
        const current = fs.readlinkSync(dest);
        if (path.resolve(path.dirname(dest), current) === target) {
          actions.push({ name, dest, action: "unchanged" });
          continue;
        }
        if (!opts.dryRun) {
          const tmp = path.join(parent, `.${name}.sync-${process.pid}-${Date.now()}`);
          fs.symlinkSync(target, tmp, "dir");
          try {
            fs.renameSync(tmp, dest);
          } catch (err) {
            fs.rmSync(tmp, { force: true });
            throw err;
          }
        }
        actions.push({ name, dest, action: "relinked", detail: `was -> ${current}` });
        continue;
      }
      if (!opts.dryRun) {
        fs.mkdirSync(parent, { recursive: true });
        fs.symlinkSync(target, dest, "dir");
      }
      actions.push({ name, dest, action: "linked" });
    }
  }
  return actions;
}

// ---------- Drift ----------

function camel(name) {
  return name.replace(/-([a-z0-9])/g, (_, c) => c.toUpperCase());
}

function driftReport(opts, warnings) {
  let versions = null;
  try {
    versions = JSON.parse(fs.readFileSync(path.join(opts.kitDir, "versions.json"), "utf8"));
  } catch (err) {
    warnings.push(`versions.json unreadable: ${err.message}`);
  }
  const pinned = versions?.repos && typeof versions.repos === "object" ? versions.repos : {};
  return COMPANION_REPOS.map((dir) => {
    const entry =
      pinned[camel(dir)] ??
      pinned[dir] ??
      Object.values(pinned).find((e) => typeof e?.repo === "string" && e.repo.split("/")[1] === dir) ??
      null;
    const repoPath = path.join(opts.home, "t3-workflow", "repos", dir);
    const row = { repo: dir, path: repoPath, pinned: entry?.sha ?? null, installed: null, status: "" };
    if (!fs.existsSync(repoPath)) {
      row.status = "not-installed";
      return row;
    }
    const head = git(repoPath, ["rev-parse", "HEAD"]);
    if (!head.ok) {
      row.status = "error";
      row.detail = failText(head);
      return row;
    }
    row.installed = head.stdout;
    if (!entry?.sha) row.status = "not-pinned";
    else row.status = entry.sha === head.stdout ? "match" : "needs-update";
    return row;
  });
}

// ---------- Companion repos (--all) ----------

function findRelayPlist(home) {
  const dir = path.join(home, "Library", "LaunchAgents");
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((n) => n.includes("t3-relay") && n.endsWith(".plist")).sort();
  } catch {}
  return names.length ? path.join(dir, names[0]) : null;
}

/** Installs (when the lockfile changed) and tests a companion repo checked out at `to`. */
function installAndTest(opts, row, from, to) {
  const env = { ...process.env, PATH: toolPath(opts.home) };
  const override = process.env.T3_KIT_SYNC_REPO_TEST_CMD;
  if (override) {
    const r = run("sh", ["-c", override, "sh", row.repo, from, to], { cwd: row.path, env, timeout: INSTALL_TIMEOUT_MS });
    row.actions.push(`test hook (${r.ok ? "ok" : "failed"})`);
    return r.ok ? null : `test hook failed: ${failText(r)}`;
  }
  const steps = COMPANION_STEPS[row.repo];
  const lockChanged = !git(row.path, ["diff", "--quiet", from, to, "--", steps.lockfile]).ok;
  row.depsInstalled = lockChanged;
  for (const cmd of [...(lockChanged ? [steps.install] : []), ...steps.tests]) {
    const r = run(cmd[0], cmd.slice(1), { cwd: row.path, env, timeout: INSTALL_TIMEOUT_MS });
    row.actions.push(`${cmd.join(" ")} (${r.ok ? "ok" : "failed"})`);
    if (!r.ok) return `${cmd.join(" ")} failed: ${failText(r)}`;
  }
  return null;
}

function restartRelay(opts, row, summary) {
  const plist = findRelayPlist(opts.home);
  if (!plist) {
    row.restart = "no-launchagent";
    summary.nextActions.push("Restart t3-relay to load the update (no *t3-relay*.plist found in ~/Library/LaunchAgents).");
    return;
  }
  const label = path.basename(plist, ".plist");
  const override = process.env.T3_KIT_SYNC_RESTART_CMD;
  const uid = typeof process.getuid === "function" ? process.getuid() : 0;
  const plan = override ? `restart hook ${label}` : `launchctl kickstart -k gui/${uid}/${label}`;
  if (opts.dryRun) {
    row.actions.push(plan);
    row.restart = "planned";
    return;
  }
  const r = override
    ? run("sh", ["-c", override, "sh", label, plist])
    : run("launchctl", ["kickstart", "-k", `gui/${uid}/${label}`]);
  row.actions.push(`${plan} (${r.ok ? "ok" : "failed"})`);
  row.restart = r.ok ? "restarted" : "failed";
  if (!r.ok) {
    summary.warnings.push(`t3-relay restart failed: ${failText(r)}`);
    summary.nextActions.push(`Restart t3-relay by hand: launchctl kickstart -k gui/${uid}/${label}`);
  }
}

/** Moves one drifted companion repo to its pinned SHA; never overwrites local edits. */
function updateCompanion(opts, row, summary) {
  row.actions = [];
  const from = row.installed;
  const to = row.pinned;
  const dirty = git(row.path, ["status", "--porcelain"]);
  if (!dirty.ok || dirty.stdout) {
    row.status = "skipped-dirty";
    summary.warnings.push(`${row.repo}: skipped: ${dirty.ok ? "uncommitted changes" : failText(dirty)}; update it by hand (UPDATE.md#manual-recovery)`);
    return;
  }
  const steps = COMPANION_STEPS[row.repo];
  if (opts.dryRun) {
    row.actions.push(
      "git fetch origin",
      `git checkout --quiet --detach ${to}`,
      process.env.T3_KIT_SYNC_REPO_TEST_CMD
        ? "test hook"
        : `${steps.install.join(" ")} if ${steps.lockfile} changed; ${steps.tests.map((t) => t.join(" ")).join("; ")}`,
    );
    if (row.repo === "t3-relay" && !opts.noRestart) restartRelay(opts, row, summary);
    row.status = "planned";
    return;
  }
  const fail = (detail) => {
    row.status = "failed";
    row.detail = detail;
    summary.warnings.push(`${row.repo}: ${detail}`);
  };
  row.actions.push("git fetch origin");
  const fetched = git(row.path, ["fetch", "origin"]);
  if (!fetched.ok) return fail(`git fetch failed: ${failText(fetched)}`);
  if (!git(row.path, ["cat-file", "-e", `${to}^{commit}`]).ok) {
    row.actions.push(`git fetch origin ${to}`);
    const f = git(row.path, ["fetch", "origin", to]);
    if (!f.ok) return fail(`pinned commit ${to} not found on origin: ${failText(f)}`);
  }
  row.actions.push(`git checkout --quiet --detach ${to}`);
  const co = git(row.path, ["checkout", "--quiet", "--detach", to]);
  if (!co.ok) return fail(`git checkout failed: ${failText(co)}`);

  const failure = installAndTest(opts, row, from, to);
  if (failure) {
    const back = git(row.path, ["checkout", "--quiet", "--detach", from]);
    row.actions.push(`git checkout --quiet --detach ${from} (rollback ${back.ok ? "ok" : "FAILED"})`);
    if (back.ok && row.depsInstalled) {
      // Dependencies were installed from the new lockfile: reinstall the old ones.
      const r = run(steps.install[0], steps.install.slice(1), { cwd: row.path, env: { ...process.env, PATH: toolPath(opts.home) }, timeout: INSTALL_TIMEOUT_MS });
      row.actions.push(`${steps.install.join(" ")} (rollback ${r.ok ? "ok" : "failed"})`);
      if (!r.ok) summary.warnings.push(`${row.repo}: reinstalling the old dependencies failed: ${failText(r)}; run ${steps.install.join(" ")} there by hand`);
    }
    delete row.depsInstalled;
    row.status = back.ok ? "failed-rolled-back" : "failed-rollback-failed";
    row.detail = failure;
    summary.warnings.push(
      back.ok
        ? `${row.repo}: ${failure}; rolled back to ${from}`
        : `${row.repo}: ${failure}; ROLLBACK to ${from} FAILED: ${failText(back)}`,
    );
    return;
  }
  delete row.depsInstalled;
  row.status = "updated";
  row.installed = to;
  if (row.repo === "t3-relay" && !opts.noRestart) restartRelay(opts, row, summary);
  if (row.repo === "t3-relay" && opts.noRestart) summary.nextActions.push("Restart t3-relay to load the update (skipped: --no-restart).");
  if (COMPANION_NEXT_ACTIONS[row.repo]) summary.nextActions.push(COMPANION_NEXT_ACTIONS[row.repo]);
}

// ---------- Check only ----------

// kit_check_updates accepts optional values, but rejects nulls. Report only known installations.
function kitCheckUpdates({ kit, workflows, drift }) {
  return {
    installedRelease: typeof kit.release === "string" ? kit.release : undefined,
    installedRef: RELEASE_TAG_RE.test(kit.tag) ? kit.tag : kit.sha ?? undefined,
    workflowVersions: Object.fromEntries(
      workflows.filter((w) => w.name && Number.isFinite(w.installedVersion)).map((w) => [w.name, w.installedVersion]),
    ),
    installedRepos: Object.fromEntries(
      drift.filter((d) => SHA_RE.test(d.installed)).map((d) => [camel(d.repo), d.installed]),
    ),
  };
}

function checkOnly(opts, warnings) {
  const head = git(opts.kitDir, ["rev-parse", "HEAD"]);
  const tag = head.ok ? git(opts.kitDir, ["describe", "--tags", "--exact-match", "HEAD"]) : null;
  let release = null;
  try {
    release = JSON.parse(fs.readFileSync(path.join(opts.kitDir, "versions.json"), "utf8")).release ?? null;
  } catch {}
  if (!head.ok) warnings.push(`${opts.kitDir} is not a git checkout: ${failText(head)}`);
  const kit = { sha: head.ok ? head.stdout : null, tag: tag?.ok ? tag.stdout : null, release };

  const srcDir = path.join(opts.kitDir, "workflows");
  const destDir = workflowsDir(opts.home);
  const workflows = [];
  const names = fs.existsSync(srcDir) ? fs.readdirSync(srcDir).filter((n) => /^[A-Za-z0-9][A-Za-z0-9._-]*\.ts$/.test(n)).sort() : [];
  for (const file of names) {
    const kitText = fs.readFileSync(path.join(srcDir, file), "utf8");
    const versions = workflowVersions(kitText);
    let installedText = null;
    try {
      installedText = fs.readFileSync(path.join(destDir, file), "utf8");
    } catch {}
    const installed = workflowVersions(installedText ?? "");
    // Preserve a file-level record even for legacy files with no literal registration.
    if (!versions.size) versions.set(null, null);
    for (const [name, kitVersion] of versions) {
      workflows.push({
        file,
        name,
        kitVersion,
        installedVersion: installed.get(name) ?? null,
        status: installedText === null ? "missing" : installedText === kitText ? "current" : "differs",
      });
    }
  }
  return { kit, workflows };
}

// ---------- Main ----------

function printText(summary) {
  const out = [];
  if (summary.checkOnly) {
    const k = summary.kit;
    out.push(`t3-boat-kit check: kit ${summary.kitDir} -> home ${summary.home}`);
    out.push(`kit: ${k?.sha ?? "?"}${k?.tag ? ` (${k.tag})` : ""}, release ${k?.release ?? "?"}`);
    for (const w of summary.workflows) {
      out.push(`workflow ${w.name ? w.name + " in " : ""}${w.file}: ${w.status} (kit v${w.kitVersion ?? "?"}, installed ${w.installedVersion === null ? "-" : `v${w.installedVersion}`})`);
    }
    for (const d of summary.drift) {
      const tail = d.status === "needs-update" ? ` installed ${d.installed}, versions.json ${d.pinned}` : "";
      out.push(`drift ${d.repo}: ${d.status}${tail}`);
    }
    const n = summary.nativeMissions;
    if (n) out.push(`native Missions: ${n.status} (${n.detail})${n.active.length ? ` ${n.active.join(", ")}` : ""}`);
    const p = summary.pilotSwarms;
    if (p) out.push(`Pilot SWARMs: ${p.status} (${p.detail})${p.active.length ? ` ${p.active.join(", ")}` : ""}`);
    for (const w of summary.warnings) out.push(`warning: ${w}`);
    if (summary.message) out.push(summary.message);
    out.push(`result: ${summary.result}`);
    console.log(out.join("\n"));
    return;
  }
  out.push(`t3-boat-kit sync${summary.dryRun ? " (dry run)" : ""}: kit ${summary.kitDir} -> home ${summary.home}`);
  const g = summary.gate;
  if (g.forced) out.push("gate: skipped (--force)");
  else out.push(`gate: boat ${g.boat.status} (${g.boat.detail}); workflows ${g.workflows.status} (${g.workflows.detail}); native Missions ${g.nativeMissions.status} (${g.nativeMissions.detail}); Pilot SWARMs ${g.pilotSwarms.status} (${g.pilotSwarms.detail})`);
  for (const a of [g.boat, g.workflows, g.nativeMissions, g.pilotSwarms].flatMap((c) => c?.active ?? [])) out.push(`  active: ${a}`);
  if (summary.message) out.push(summary.message);
  if (summary.prune) {
    const p = summary.prune;
    out.push(`prune: ${p.items.length} ${summary.dryRun ? "eligible" : "removed"}, ${p.skipped.length} skipped, ${p.reclaimedBytes} bytes reclaimed`);
  }
  if (summary.git) {
    out.push(`git: ${summary.git.mode} ${summary.git.from ?? "?"} -> ${summary.git.to ?? "?"}`);
    for (const a of summary.git.actions) out.push(`  ${summary.dryRun ? "would " : ""}${a}`);
  } else if (summary.result !== "blocked-active-work" && summary.result !== "skipped-active-work" && summary.result !== "check-failed") {
    out.push("git: skipped (syncing the checkout as it is)");
  }
  for (const a of summary.workflows) out.push(`workflow ${a.name}: ${a.action}${a.detail ? ` (${a.detail})` : ""} ${a.dest}`);
  for (const a of summary.skills) out.push(`skill ${a.name}: ${a.action}${a.detail ? ` (${a.detail})` : ""} ${a.dest}`);
  for (const d of summary.drift) {
    const tail = d.status === "needs-update" ? ` installed ${d.installed}, versions.json ${d.pinned}` : "";
    out.push(`drift ${d.repo}: ${d.status}${tail}${d.detail ? ` (${d.detail})` : ""}`);
    for (const a of d.actions ?? []) out.push(`  ${summary.dryRun ? "would " : ""}${a}`);
  }
  for (const w of summary.warnings) out.push(`warning: ${w}`);
  for (const n of summary.nextActions) out.push(`next: ${n}`);
  out.push(`result: ${summary.result}`);
  console.log(out.join("\n"));
}

function main() {
  let opts;
  try {
    opts = parseCli(process.argv.slice(2));
  } catch (err) {
    console.error(`${err.message}\n\n${USAGE}`);
    return 2;
  }
  if (opts.help) {
    console.log(USAGE);
    return 0;
  }

  const summary = {
    kitDir: opts.kitDir,
    home: opts.home,
    dryRun: opts.dryRun,
    blocked: false,
    gate: { forced: opts.force, boat: null, workflows: null, nativeMissions: null, pilotSwarms: null },
    git: null,
    workflows: [],
    skills: [],
    drift: [],
    nextActions: [],
    warnings: [],
    message: null,
    result: "ok",
    exitCode: 0,
  };
  const finish = (code, result) => {
    summary.exitCode = code;
    summary.result = result;
    if (opts.json) console.log(JSON.stringify(summary, null, 2));
    else printText(summary);
    return code;
  };

  if (opts.checkOnly) {
    const report = { kitDir: opts.kitDir, home: opts.home, checkOnly: true, kit: null, workflows: [], drift: [], warnings: [], message: null, result: "check-only", exitCode: 0 };
    try {
      Object.assign(report, checkOnly(opts, report.warnings));
      report.drift = driftReport(opts, report.warnings);
      report.nativeMissions = checkNativeMissions(opts.home);
      report.pilotSwarms = checkPilotSwarms(opts.home);
      if (opts.json) report.kitCheckUpdates = kitCheckUpdates(report);
    } catch (err) {
      Object.assign(report, { message: `check failed: ${err.message}`, result: "error", exitCode: 2 });
    }
    if (opts.json) console.log(JSON.stringify(report, null, 2));
    else printText(report);
    return report.exitCode;
  }

  if (!opts.force) {
    summary.gate.boat = checkBoat(opts.home);
    summary.gate.workflows = checkWorkflows(opts.home);
    summary.gate.nativeMissions = checkNativeMissions(opts.home);
    summary.gate.pilotSwarms = checkPilotSwarms(opts.home);
    const checks = [summary.gate.boat, summary.gate.workflows, summary.gate.nativeMissions, summary.gate.pilotSwarms];
    const errored = checks.filter((c) => c.status === "error" || (opts.prune && c.status === "skipped"));
    const active = checks.some((c) => c.status === "active");
    if (errored.length > 0) {
      summary.blocked = true;
      summary.message = `active-work check failed (failing closed): ${errored.map((c) => c.detail).join("; ")}.`;
      if (!opts.prune) summary.message += " Fix it or rerun with --force.";
      if (!opts.dryRun || opts.prune) return finish(1, "check-failed");
    } else if (active) {
      summary.blocked = true;
      summary.message = opts.dryRun
        ? "active T3 workflows, Boat sandboxes, thread-native Missions or Pilot SWARMs found: a real run would not sync now."
        : "active T3 workflows, Boat sandboxes, thread-native Missions or Pilot SWARMs found; not syncing. Rerun when idle (or --force).";
      if (!opts.dryRun) return opts.ifIdle ? finish(0, "skipped-active-work") : finish(1, "blocked-active-work");
    }
  }

  if (opts.prune && !summary.blocked) {
    try {
      summary.prune = pruneHost(opts);
    } catch (err) {
      summary.message = err.message;
      return finish(1, "prune-failed");
    }
  }

  try {
    if (opts.channel || opts.ref) summary.git = gitSync(opts);
    summary.workflows = syncWorkflows(opts, summary.warnings);
    summary.skills = syncSkills(opts, summary.warnings);
    summary.drift = driftReport(opts, summary.warnings);
  } catch (err) {
    summary.message = `sync failed: ${err.message}`;
    return finish(2, "error");
  }
  if (opts.all) {
    for (const row of summary.drift) if (row.status === "needs-update") updateCompanion(opts, row, summary);
    if (summary.drift.some((d) => d.status.startsWith("failed"))) {
      summary.message = "a companion repo update failed; see drift and warnings.";
      return finish(3, "companion-failed");
    }
  }
  return finish(0, opts.dryRun ? "dry-run" : "ok");
}

process.exitCode = main();
