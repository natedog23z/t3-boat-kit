#!/usr/bin/env node
// Offline. Only temp repos, fake T3 CLI, synthetic read-only T3 state and a temp HOME.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const scripts = path.resolve(import.meta.dirname, "../..");
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kit-prune-")));
const wt = path.join(home, ".t3/worktrees");
const refinery = path.join(home, "t3-refinery");
const repo = path.join(home, "parent");
const dbPath = path.join(home, ".t3/userdata/statev2.sqlite");
const cache = path.join(home, ".npm/_cacache/tmp");
const bin = path.join(home, "bin");
const env = {
  HOME: home, PATH: bin + path.delimiter + process.env.PATH, T3CODE_HOME: path.join(home, ".t3"),
  GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0",
  T3_KIT_SYNC_BOAT_CHECK_CMD: 'echo \'{"sandboxes":[]}\'',
};
const mkdir = (dir) => fs.mkdirSync(dir, { recursive: true });
const write = (file, text) => fs.writeFileSync(file, text);
const old = new Date(Date.now() - 48 * 3600_000);
const age = (file) => fs.utimesSync(file, old, old);
const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { env, encoding: "utf8" }).trim();
const exists = (file) => fs.existsSync(file);
let passed = 0;
function test(name, fn) {
  fn();
  console.log("ok  " + name);
  passed++;
}
function cli(args = [], extra = {}, code = 0, script = "prune-host.mjs") {
  const r = spawnSync(process.execPath, [path.join(scripts, script), "--json", ...args], {
    env: { ...env, ...extra }, encoding: "utf8",
  });
  assert.equal(r.status, code, r.stderr + r.stdout);
  return JSON.parse(r.stdout);
}
function tree(name, ...args) {
  const dir = path.join(wt, "repo", name);
  git(repo, "worktree", "add", "-q", ...args, dir, "main");
  age(path.join(dir, ".git"));
  age(dir);
  return dir;
}
function runDir(id, lock, value = { pid: process.pid, host: os.hostname() }) {
  const dir = path.join(refinery, "owner/repo", id);
  mkdir(dir);
  write(path.join(dir, "data"), "payload");
  if (lock) {
    mkdir(path.dirname(path.join(dir, lock)));
    write(path.join(dir, lock), JSON.stringify(value));
  }
  age(dir);
  return dir;
}
function skipped(report, file, reason) {
  assert.equal(report.skipped.find((s) => s.path === file)?.reason, reason, JSON.stringify(report));
  assert.ok(exists(file));
}

try {
  for (const dir of [repo, bin, cache, path.dirname(dbPath)]) mkdir(dir);
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE workflow_runs (run_id TEXT, status TEXT);
    CREATE TABLE projection_projects (project_id TEXT, workspace_root TEXT);
    CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT, project_id TEXT, payload_json TEXT, deleted_at TEXT);
    CREATE TABLE orchestration_v2_projection_runs (thread_id TEXT, completed_at TEXT, status TEXT);
  `);
  function thread(id, worktreePath, settled = false, updatedAt = old.toISOString()) {
    db.prepare("INSERT INTO orchestration_v2_projection_threads VALUES (?, 'project', ?, NULL)").run(id, JSON.stringify({
      id, worktreePath, settledOverride: settled ? "settled" : null, settledAt: settled ? old.toISOString() : null, unsettledAt: null, updatedAt,
    }));
  }
  const t3 = path.join(bin, "t3");
  write(t3, `#!/bin/sh
[ "$1 $2 $3 $5" = "workflow list --status --json" ] || exit 9
[ "$FAIL" != "$4" ] || exit 7
if [ -n "$BAD" ]; then echo "$BAD"
elif [ "$ACTIVE" = "$4" ]; then printf '[{"runId":"busy","status":"%s"}]\\n' "$4"
else echo '[]'; fi
`);
  fs.chmodSync(t3, 0o755);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.name", "Fixture");
  git(repo, "config", "user.email", ["fixture", "example.org"].join("@"));
  write(path.join(repo, ".gitignore"), "node_modules/\n");
  write(path.join(repo, "tracked"), "baseline");
  git(repo, "add", ".gitignore", "tracked");
  git(repo, "commit", "-qm", "baseline");
  git(repo, "init", "-q", "--bare", "-b", "main", path.join(home, "remote"));
  git(repo, "remote", "add", "origin", path.join(home, "remote"));
  git(repo, "push", "-q", "-u", "origin", "main");

  const clean = tree("clean", "-b", "clean");
  git(clean, "branch", "--set-upstream-to=origin/main");
  thread("done", clean, true);
  const detached = tree("detached", "--detach");
  const merged = tree("merged", "-b", "merged");
  const dirty = tree("dirty", "--detach");
  write(path.join(dirty, "tracked"), "edit");
  const untracked = tree("untracked", "--detach");
  write(path.join(untracked, "local"), "mine");
  age(untracked);
  const staged = tree("staged", "--detach");
  write(path.join(staged, "tracked"), "staged");
  git(staged, "add", "tracked");
  const ahead = tree("ahead", "-b", "ahead");
  git(ahead, "branch", "--set-upstream-to=origin/main");
  git(ahead, "commit", "-qm", "unpushed", "--allow-empty");
  const lost = tree("lost", "--detach");
  git(lost, "commit", "-qm", "unpushed", "--allow-empty");
  const unpublished = tree("unpublished", "-b", "unpublished");
  git(unpublished, "commit", "-qm", "unpushed", "--allow-empty");
  // Gone-upstream and squash/rebase-merged fixtures (remote branch deleted & pruned).
  const goneMerged = tree("gone-merged", "-b", "gone-merged");
  write(path.join(goneMerged, "gone-merged.txt"), "merged\n");
  git(goneMerged, "add", "gone-merged.txt");
  git(goneMerged, "commit", "-qm", "gone-merged");
  git(goneMerged, "push", "-q", "-u", "origin", "gone-merged");
  git(repo, "merge", "-q", "--no-ff", "gone-merged", "-m", "merge gone-merged");
  git(repo, "push", "-q", "origin", "main");
  git(repo, "push", "-q", "origin", "--delete", "gone-merged");
  age(goneMerged);

  const goneSquashed = tree("gone-squashed", "-b", "gone-squashed");
  write(path.join(goneSquashed, "sq1.txt"), "one\n");
  git(goneSquashed, "add", "sq1.txt");
  git(goneSquashed, "commit", "-qm", "sq1");
  write(path.join(goneSquashed, "sq2.txt"), "two\n");
  git(goneSquashed, "add", "sq2.txt");
  git(goneSquashed, "commit", "-qm", "sq2");
  git(goneSquashed, "push", "-q", "-u", "origin", "gone-squashed");
  git(repo, "merge", "-q", "--squash", "gone-squashed");
  git(repo, "commit", "-qm", "squash gone-squashed");
  git(repo, "push", "-q", "origin", "main");
  git(repo, "push", "-q", "origin", "--delete", "gone-squashed");
  age(goneSquashed);

  const goneRebased = tree("gone-rebased", "-b", "gone-rebased");
  write(path.join(goneRebased, "rebased.txt"), "rebased\n");
  git(goneRebased, "add", "rebased.txt");
  git(goneRebased, "commit", "-qm", "rebased");
  git(goneRebased, "push", "-q", "-u", "origin", "gone-rebased");
  git(repo, "cherry-pick", "gone-rebased");
  write(path.join(repo, "later.txt"), "after-squash\n");
  git(repo, "add", "later.txt");
  git(repo, "commit", "-qm", "later commit on main");
  git(repo, "push", "-q", "origin", "main");
  git(repo, "push", "-q", "origin", "--delete", "gone-rebased");
  age(goneRebased);

  const goneUnpushed = tree("gone-unpushed", "-b", "gone-unpushed");
  write(path.join(goneUnpushed, "dropped.txt"), "never-merged\n");
  git(goneUnpushed, "add", "dropped.txt");
  git(goneUnpushed, "commit", "-qm", "never merged");
  git(goneUnpushed, "push", "-q", "-u", "origin", "gone-unpushed");
  git(repo, "push", "-q", "origin", "--delete", "gone-unpushed");
  age(goneUnpushed);

  const squashedExtra = tree("squashed-extra", "-b", "squashed-extra");
  write(path.join(squashedExtra, "extra1.txt"), "first\n");
  git(squashedExtra, "add", "extra1.txt");
  git(squashedExtra, "commit", "-qm", "extra1");
  git(repo, "merge", "-q", "--squash", "squashed-extra");
  git(repo, "commit", "-qm", "squash extra1");
  git(repo, "push", "-q", "origin", "main");
  write(path.join(squashedExtra, "extra2.txt"), "unmerged-followup\n");
  git(squashedExtra, "add", "extra2.txt");
  git(squashedExtra, "commit", "-qm", "unmerged followup");
  age(squashedExtra);

  const orphanHist = tree("orphan-history", "--detach");
  git(orphanHist, "checkout", "-q", "--orphan", "orphan-history");
  git(orphanHist, "rm", "-rfq", ".");
  write(path.join(orphanHist, "state.json"), "{}\n");
  git(orphanHist, "add", "state.json");
  git(orphanHist, "commit", "-qm", "orphan commit");
  age(path.join(orphanHist, ".git"));
  age(orphanHist);

  git(repo, "fetch", "-q", "--prune", "origin");
  const unreadable = tree("bad-index", "--detach");
  write(git(unreadable, "rev-parse", "--path-format=absolute", "--git-path", "index"), "invalid index");
  const young = tree("young", "--detach");
  fs.utimesSync(young, new Date(), new Date());
  const youngGit = tree("young-git", "--detach");
  fs.utimesSync(path.join(youngGit, ".git"), new Date(), new Date());
  const open = tree("open", "--detach");
  thread("open", open);
  const autoOld = tree("auto-old", "--detach");
  thread("mcp:launch:old1", autoOld, false, old.toISOString());
  const autoRecent = tree("auto-recent", "--detach");
  thread("mcp:launch:new1", autoRecent, false, new Date().toISOString());
  const withNm = tree("with-node-modules", "--detach");
  mkdir(path.join(withNm, "node_modules/pkg"));
  mkdir(path.join(withNm, "node_modules/.bin"));
  write(path.join(withNm, "node_modules/pkg/cli.js"), "console.log(1)\n");
  fs.symlinkSync("../pkg/cli.js", path.join(withNm, "node_modules/.bin/tool"));
  age(withNm);
  const running = tree("running", "--detach");
  thread("running", running, true);
  db.exec("INSERT INTO orchestration_v2_projection_runs VALUES ('running', NULL, 'running')");
  const locked = tree("locked", "--detach");
  git(repo, "worktree", "lock", locked);
  const outside = path.join(home, "outside");
  mkdir(outside);
  write(path.join(outside, "keep"), "safe");
  const escape = path.join(wt, "repo/link");
  fs.symlinkSync(outside, escape);
  const nested = tree("nested", "--detach");
  fs.symlinkSync(outside, path.join(nested, "link"));
  age(nested);
  const broken = path.join(wt, "repo/broken");
  mkdir(broken);
  write(path.join(broken, ".git"), "not-a-gitdir");
  age(path.join(broken, ".git"));
  age(broken);
  const orphan = path.join(wt, "repo/orphan");
  mkdir(orphan);
  write(path.join(orphan, ".git"), "gitdir: " + path.join(repo, ".git/worktrees/absent"));
  age(path.join(orphan, ".git"));
  age(orphan);
  const finished = runDir("finished");
  const busy = runDir("busy");
  const held = runDir("held", ".swarm-refinery.lock");
  const clone = runDir("clone", "repo/.git/t3-refinery.lock");
  const stale = runDir("stale", ".swarm-refinery.lock", { pid: 99999999 });
  const recent = runDir("recent");
  fs.utimesSync(recent, new Date(), new Date());
  const linkRun = runDir("linked");
  fs.symlinkSync(outside, path.join(linkRun, "link"));
  age(linkRun);
  const temp = path.join(cache, "old");
  write(temp, "cache");
  age(temp);

  test("bad age exits 2", () => {
    for (const v of ["", " ", "-1", "NaN", "Infinity", "1hour"]) assert.ok(cli(["--min-age-hours=" + v], {}, 2).error);
  });
  test("unsafe or overlapping roots rejected before deletion", () => {
    for (const root of ["/", home, wt, path.join(wt, "repo")]) {
      assert.ok(cli(["--refinery-dir", root], {}, 2).error);
    }
    assert.ok(exists(clean) && exists(finished));
  });
  test("symlink root refused and custom roots isolated", () => {
    const alias = path.join(home, "alias");
    fs.symlinkSync(refinery, alias);
    const r = cli(["--worktrees-dir", path.join(home, "unused"), "--refinery-dir", alias]);
    skipped(r, alias, "symlink");
    assert.ok(exists(clean) && exists(finished));
  });
  test("command failure at each workflow status fails closed", () => {
    for (const FAIL of ["running", "waiting", "paused"]) assert.ok(cli([], { FAIL }, 1).error);
    assert.ok(exists(clean) && exists(finished));
  });
  test("malformed workflow response fails closed", () => {
    for (const BAD of ["oops", "{}", "[{}]"]) assert.ok(cli([], { BAD }, 1).error);
    assert.ok(exists(clean) && exists(finished));
  });
  test("missing or malformed thread state fails closed", () => {
    assert.ok(cli([], { T3CODE_HOME: outside }, 1).error);
    db.exec("INSERT INTO orchestration_v2_projection_threads VALUES ('bad','project','{}',NULL)");
    assert.ok(cli([], {}, 1).error);
    db.exec("DELETE FROM orchestration_v2_projection_threads WHERE thread_id='bad'");
    assert.ok(exists(clean) && exists(finished));
  });
  test("running, waiting and paused workflows protect worktrees and matching runs", () => {
    for (const ACTIVE of ["running", "waiting", "paused"]) {
      const r = cli(["--dry-run"], { ACTIVE });
      skipped(r, clean, "active-workflow");
      skipped(r, busy, "active-workflow");
    }
  });
  test("dry run reports candidates with zero reclaimed bytes", () => {
    const r = cli(["--dry-run", "--worktrees-dir", wt, "--refinery-dir", refinery]);
    assert.ok(r.items.some((i) => i.path === clean && i.bytes > 0));
    assert.ok(r.items.every((i) => i.action === "would-prune" && exists(i.path)));
    assert.equal(r.reclaimedBytes, 0);
  });
  db.exec("INSERT INTO workflow_runs VALUES ('busy','paused')");
  test("local active run protects worktrees even if CLI snapshot was idle", () => {
    const r = cli();
    skipped(r, busy, "active-workflow");
    skipped(r, clean, "active-workflow");
    assert.ok(!exists(finished) && !exists(stale));
    skipped(r, held, "locked");
    skipped(r, clone, "locked");
    skipped(r, recent, "too-new");
    skipped(r, linkRun, "symlink");
  });
  db.exec("DELETE FROM workflow_runs");
  const result = cli();
  test("pushed, detached, merged, gone-merged/squashed/rebased, idle-automated and internal-symlink worktrees unregistered, bytes accounted", () => {
    const list = git(repo, "worktree", "list", "--porcelain");
    for (const dir of [clean, detached, merged, goneMerged, goneSquashed, goneRebased, autoOld, withNm]) {
      assert.ok(!exists(dir) && !list.includes(dir), `expected pruned: ${dir}`);
      assert.ok(result.items.some((i) => i.path === dir && i.action === "pruned" && i.bytes > 0));
    }
    assert.equal(result.reclaimedBytes, result.items.reduce((n, i) => n + i.bytes, 0));
  });
  test("modified, untracked and staged files preserved", () => {
    for (const dir of [dirty, untracked, staged]) skipped(result, dir, "dirty");
  });
  test("unpushed, gone-unmerged, post-squash followup, and orphan-history branches preserved as unpushed", () => {
    for (const dir of [ahead, lost, unpublished, goneUnpushed, squashedExtra, orphanHist]) skipped(result, dir, "unpushed");
  });
  test("git status failure preserves a registered worktree", () => {
    skipped(result, unreadable, "unreadable");
    assert.ok(git(repo, "worktree", "list", "--porcelain").includes(unreadable));
  });
  test("young directory or .git preserved", () => {
    for (const dir of [young, youngGit]) skipped(result, dir, "too-new");
  });
  test("unsettled human, recent automated, and busy threads protected", () => {
    for (const dir of [open, autoRecent, running]) skipped(result, dir, "active-thread");
  });
  test("locked, unreadable and orphan gitdirs distinguished", () => {
    skipped(result, locked, "locked");
    skipped(result, broken, "unreadable");
    assert.ok(!exists(orphan));
  });
  test("symlink candidates and nested links refused", () => {
    for (const dir of [escape, nested, linkRun]) skipped(result, dir, "symlink");
    assert.equal(fs.readFileSync(path.join(outside, "keep"), "utf8"), "safe");
  });
  test("cache cleanup opt-in only", () => {
    assert.ok(exists(temp));
    cli(["--include-caches"]);
    assert.ok(!exists(temp));
  });
  // Missions share the same report. missions.db and kept receipts always survive.
  const missionsDir = path.join(home, ".local/state/t3-thread-missions");
  mkdir(missionsDir);
  const missionsDb = path.join(missionsDir, "missions.db");
  const store = new DatabaseSync(missionsDb);
  store.exec("CREATE TABLE missions (id TEXT PRIMARY KEY, record TEXT NOT NULL)");
  function mission(id, terminal, updated = old.getTime()) {
    store.prepare("INSERT OR REPLACE INTO missions VALUES (?, ?)").run(id, JSON.stringify({ terminal, updated }));
    const own = path.join(missionsDir, id);
    for (const rel of ["parent/checkout", "a1/qa-temp", "a1/kept"]) {
      mkdir(path.join(own, rel));
      write(path.join(own, rel, "file"), "payload");
    }
    write(path.join(own, "notes.md"), "mine");
    for (const rel of ["parent", "a1/qa-temp"]) age(path.join(own, rel));
    return own;
  }
  const scratch = (own) => [path.join(own, "parent"), path.join(own, "a1/qa-temp")];
  test("only old, ended Missions lose scratch, and receipts stay", () => {
    const ended = mission("ended", true);
    const fresh = mission("fresh", true, Date.now());
    const r = cli();
    for (const dir of scratch(ended)) {
      assert.ok(!exists(dir));
      assert.ok(r.items.some((i) => i.kind === "mission" && i.path === dir && i.bytes > 0));
    }
    assert.ok(exists(path.join(ended, "a1/kept/file")) && exists(path.join(ended, "notes.md")) && exists(missionsDb));
    for (const dir of scratch(fresh)) skipped(r, dir, "too-new");
  });
  test("an active Mission holds its scratch, its Refinery clone and every worktree", () => {
    const own = mission("live", false);
    const spare = tree("spare", "--detach");
    const clones = [runDir("live"), runDir("repo-live")];
    const r = cli();
    for (const dir of [...scratch(own), spare, ...clones]) skipped(r, dir, "active-mission");
    mission("live", true);
    cli();
    for (const dir of [...scratch(own), spare, ...clones]) assert.ok(!exists(dir), dir);
  });
  test("an unreadable Mission database and overlapping Mission roots fail closed", () => {
    const own = mission("guarded", true);
    store.exec("INSERT INTO missions VALUES ('broken', '{')");
    assert.ok(cli([], {}, 1).error);
    store.exec("DELETE FROM missions WHERE id='broken'");
    for (const dir of [wt, path.join(refinery, "x"), home]) assert.ok(cli(["--missions-dir", dir], {}, 2).error);
    assert.ok(scratch(own).every(exists));
  });
  store.close();
  const sync = (...args) => cli(["--prune", "--if-idle", ...args], {}, 0, "sync.mjs");
  const idle = runDir("idle");
  test("sync refuses missing or bypassed checks", () => {
    assert.equal(cli(["--prune"], { T3_KIT_SYNC_BOAT_CHECK_CMD: "" }, 1, "sync.mjs").result, "check-failed");
    for (const flag of ["--force", "--check-only"]) {
      assert.equal(spawnSync(process.execPath, [path.join(scripts, "sync.mjs"), "--prune", flag], { env }).status, 2);
    }
    assert.ok(exists(idle));
  });
  test("sync skips pruning on active Boat or workflow", () => {
    for (const extra of [{ ACTIVE: "paused" }, { T3_KIT_SYNC_BOAT_CHECK_CMD: 'echo \'{"sandboxes":["busy"]}\'' }]) {
      const r = cli(["--prune", "--if-idle"], extra, 0, "sync.mjs");
      assert.equal(r.result, "skipped-active-work");
      assert.ok(!r.prune && exists(idle));
    }
  });
  test("sync forwards dry run, then prunes only when idle", () => {
    assert.ok(sync("--dry-run").prune.items.some((i) => i.path === idle) && exists(idle));
    assert.ok(sync().prune.reclaimedBytes > 0 && !exists(idle));
  });
  test("LaunchAgent plist only enables pruning on request", () => {
    const plist = (...args) => execFileSync("bash", [path.join(scripts, "install-sync-agent.sh"), "--dry-run", ...args], { env, encoding: "utf8" });
    assert.ok(!plist().includes("--prune"));
    assert.match(plist("--prune"), /<string>--prune<\/string>/);
  });
  db.close();
  console.log(`${passed} prune fixtures passed`);
} finally {
  fs.rmSync(home, { recursive: true, force: true });
}
