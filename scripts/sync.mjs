#!/usr/bin/env node
// Installs or updates the kit's T3 workflows and skills on this machine. Zero dependencies; Node >= 23.6.
//
//   node scripts/sync.mjs [--dry-run] [--if-idle] [--force] [--json]
//                         [--channel stable|main | --ref <tag-or-40-char-sha> | --skip-git]
//                         [--kit-dir <path>] [--home <path>]
//
// What it does, in order:
//   1. Active-work gate (skipped only with --force). Boat sandboxes: `<home>/t3boat-run/run-mcp.sh list`
//      (JSON `sandboxes`), when that file exists. T3 workflows: `t3 workflow list --status running|waiting
//      --json`, when a t3 binary is found. Any non-empty list blocks. A check that errors fails closed.
//      Test overrides: T3_KIT_SYNC_BOAT_CHECK_CMD (run as-is) and T3_KIT_SYNC_WORKFLOW_CHECK_CMD
//      (run with `--status <running|waiting> --json` appended), both through `sh -c`.
//   2. Git (only with --channel or --ref): refuses a dirty checkout, fetches origin, and detaches at the
//      newest v* tag (stable), origin/main (main) or the given tag / SHA. --skip-git (the default) syncs
//      the checkout as it is.
//   3. Workflows: copies each workflows/*.ts to <home>/.t3/workflows/<name> (temp file + rename, 0644).
//      Other files there, such as your own workflows, are never touched. T3 hot-reloads the directory.
//   4. Skills: for each skills/<name>/SKILL.md, symlinks <home>/{.agents,.claude,.codex}/skills/<name> to
//      <kit>/skills/<name>. An existing real file or directory there is never replaced: it is reported as
//      `skipped: existing non-symlink`.
//   5. Drift report: compares git HEAD of <home>/t3-workflow/repos/{t3boat,t3-relay,t3-board} with the
//      SHAs pinned in versions.json. Report only.
//
// Exit codes: 0 synced (or --dry-run, or --if-idle with active work), 1 active work or a failed check,
// 2 usage, git or file error.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const SKILL_ROOTS = [".agents/skills", ".claude/skills", ".codex/skills"];
const COMPANION_REPOS = ["t3boat", "t3-relay", "t3-board"];
const SHA_RE = /^[0-9a-f]{40}$/;
const CHECK_TIMEOUT_MS = 30_000;

const USAGE = `Usage: node scripts/sync.mjs [options]

  --dry-run              print planned actions; change nothing
  --if-idle              exit 0 (not 1) when active T3 workflows or Boat sandboxes block the sync
  --force                skip the active-work gate (manual or emergency use only)
  --channel <stable|main>  fetch origin and detach at the newest v* tag or origin/main
  --ref <tag|sha>        fetch origin and detach at this tag or 40-char SHA
  --skip-git             sync the checkout as it is (default without --channel/--ref)
  --kit-dir <path>       kit checkout (default: this script's repo)
  --home <path>          home directory to install into (default: your home)
  --json                 print one JSON summary
  --help                 show this help`;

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
  const defaultKit = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  return {
    dryRun: v["dry-run"],
    ifIdle: v["if-idle"],
    force: v.force,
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
  return run("git", ["-C", kitDir, ...args], { timeout: 120_000 });
}

function failText(r) {
  return (r.error ?? r.stderr ?? r.stdout ?? `exit ${r.status}`).toString().slice(0, 300) || `exit ${r.status}`;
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

function findT3(home) {
  const dirs = [
    ...(process.env.PATH ?? "").split(path.delimiter),
    path.join(home, ".t3", "bin"),
    path.join(home, ".local", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ];
  for (const dir of dirs) {
    if (!dir) continue;
    const candidate = path.join(dir, "t3");
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {}
  }
  return null;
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
  const t3 = override ? null : findT3(home);
  if (!override && !t3) return { status: "skipped", detail: "no t3 binary found", active: [] };
  const active = [];
  for (const status of ["running", "waiting"]) {
    const r = override
      ? run("sh", ["-c", `${override} --status ${status} --json`])
      : run(t3, ["workflow", "list", "--status", status, "--json"]);
    if (!r.ok) return { status: "error", detail: `t3 workflow list --status ${status} failed: ${failText(r)}`, active: [] };
    try {
      const list = parseJsonLoose(r.stdout);
      if (!Array.isArray(list)) throw new Error("expected a JSON array");
      for (const item of list) {
        const id = item && typeof item === "object" ? `${item.workflow ?? "workflow"}:${item.runId ?? "?"}` : String(item);
        active.push(`${id} (${status})`);
      }
    } catch (err) {
      return { status: "error", detail: `t3 workflow list output unreadable: ${err.message}`, active: [] };
    }
  }
  return { status: active.length ? "active" : "idle", detail: `${active.length} run(s)`, active };
}

// ---------- Git ----------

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
    const tags = git(opts.kitDir, ["tag", "-l", "v*", "--sort=-v:refname"]);
    if (!tags.ok) throw new Error(`git tag failed: ${failText(tags)}`);
    target = tags.stdout.split("\n").map((t) => t.trim()).find(Boolean);
    if (!target) throw new Error("no v* tags found for the stable channel");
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

function syncWorkflows(opts, warnings) {
  const srcDir = path.join(opts.kitDir, "workflows");
  const destDir = path.join(opts.home, ".t3", "workflows");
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

// ---------- Main ----------

function printText(summary) {
  const out = [];
  out.push(`t3-boat-kit sync${summary.dryRun ? " (dry run)" : ""}: kit ${summary.kitDir} -> home ${summary.home}`);
  const g = summary.gate;
  if (g.forced) out.push("gate: skipped (--force)");
  else out.push(`gate: boat ${g.boat.status} (${g.boat.detail}); workflows ${g.workflows.status} (${g.workflows.detail})`);
  for (const a of [...(g.boat?.active ?? []), ...(g.workflows?.active ?? [])]) out.push(`  active: ${a}`);
  if (summary.message) out.push(summary.message);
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
    out.push(`drift ${d.repo}: ${d.status}${tail}`);
  }
  for (const w of summary.warnings) out.push(`warning: ${w}`);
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
    gate: { forced: opts.force, boat: null, workflows: null },
    git: null,
    workflows: [],
    skills: [],
    drift: [],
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

  if (!opts.force) {
    summary.gate.boat = checkBoat(opts.home);
    summary.gate.workflows = checkWorkflows(opts.home);
    const checks = [summary.gate.boat, summary.gate.workflows];
    const errored = checks.filter((c) => c.status === "error");
    const active = checks.some((c) => c.status === "active");
    if (errored.length > 0) {
      summary.blocked = true;
      summary.message = `active-work check failed (failing closed): ${errored.map((c) => c.detail).join("; ")}. Fix it or rerun with --force.`;
      if (!opts.dryRun) return finish(1, "check-failed");
    } else if (active) {
      summary.blocked = true;
      summary.message = opts.dryRun
        ? "active T3 workflows or Boat sandboxes found: a real run would not sync now."
        : "active T3 workflows or Boat sandboxes found; not syncing. Rerun when idle (or --force).";
      if (!opts.dryRun) return opts.ifIdle ? finish(0, "skipped-active-work") : finish(1, "blocked-active-work");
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
  return finish(0, opts.dryRun ? "dry-run" : "ok");
}

process.exitCode = main();
