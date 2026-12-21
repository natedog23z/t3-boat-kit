#!/usr/bin/env node
// Tests for scripts/sync.mjs and workflows/manifest.json. Zero dependencies; Node >= 23.6.
//
//   node scripts/fixtures/sync/run.mjs
//
// Every case runs sync.mjs against a fresh temp --home, with the gate's Boat and workflow commands
// replaced by mock-check.mjs (T3_KIT_SYNC_*_CHECK_CMD), so your real home, T3 server and Boat account are never
// touched. The runner also calls the same hygiene script as CI. Exits 1 on any failure.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import { isBuiltin, stripTypeScriptTypes } from "node:module";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { workflowVersions } from "../../lib/workflow-registrations.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../../..");
const script = path.join(repo, "scripts", "sync.mjs");
const mock = path.join(here, "mock-check.mjs");
const SKILL_ROOTS = [".agents/skills", ".claude/skills", ".codex/skills"];

const kitWorkflows = fs.readdirSync(path.join(repo, "workflows")).filter((f) => f.endsWith(".ts")).sort();
const kitSkills = fs
  .readdirSync(path.join(repo, "skills"), { withFileTypes: true })
  .filter((d) => d.isDirectory() && fs.existsSync(path.join(repo, "skills", d.name, "SKILL.md")))
  .map((d) => d.name)
  .sort();

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "kit-sync-test-"));
let counter = 0;
const newHome = () => {
  const dir = path.join(tmpRoot, `home-${++counter}`);
  fs.mkdirSync(dir);
  return dir;
};

function sync(home, args = [], env = {}, kitDir = repo) {
  const res = spawnSync(process.execPath, [script, "--home", home, "--kit-dir", kitDir, "--json", ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      T3CODE_WORKFLOWS: "",
      T3_KIT_SYNC_BOAT_CHECK_CMD: `"${process.execPath}" "${mock}" boat`,
      T3_KIT_SYNC_WORKFLOW_CHECK_CMD: `"${process.execPath}" "${mock}" workflows`,
      T3_KIT_SYNC_NATIVE_MISSION_CHECK_CMD: "",
      MOCK_BOAT_JSON: "",
      ...env,
    },
  });
  let json = null;
  try {
    json = JSON.parse(res.stdout);
  } catch {}
  return { code: res.status, json, stdout: res.stdout, stderr: res.stderr };
}

// Recursive snapshot of a tree: type, mode, inode, mtime, symlink target and content hash per entry.
function snapshot(root) {
  const out = {};
  const walk = (dir) => {
    for (const name of fs.readdirSync(dir).sort()) {
      const p = path.join(dir, name);
      const st = fs.lstatSync(p);
      const rel = path.relative(root, p);
      if (st.isSymbolicLink()) out[rel] = `link:${fs.readlinkSync(p)}:${st.ino}:${st.mtimeMs}`;
      else if (st.isDirectory()) {
        out[rel] = `dir:${st.mode}`;
        walk(p);
      } else {
        const hash = crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");
        out[rel] = `file:${st.mode}:${st.ino}:${st.mtimeMs}:${hash}`;
      }
    }
  };
  if (fs.existsSync(root)) walk(root);
  return out;
}

const results = [];
function test(name, fn) {
  const problems = [];
  const expect = (cond, msg) => {
    if (!cond) problems.push(msg);
  };
  try {
    fn(expect);
  } catch (err) {
    problems.push(`threw: ${err.stack ?? err}`);
  }
  results.push({ name, problems });
  console.log(`${problems.length ? "FAIL" : "ok  "} ${name}`);
  for (const p of problems) console.log(`     - ${p}`);
}

function expectInstalled(expect, home) {
  for (const wf of kitWorkflows) {
    const dest = path.join(home, ".t3", "workflows", wf);
    expect(fs.existsSync(dest), `${wf} not installed`);
    if (!fs.existsSync(dest)) continue;
    expect(
      fs.readFileSync(dest).equals(fs.readFileSync(path.join(repo, "workflows", wf))),
      `${wf} content differs from kit`,
    );
    expect((fs.statSync(dest).mode & 0o777) === 0o644, `${wf} mode is not 0644`);
  }
  for (const root of SKILL_ROOTS) {
    for (const skill of kitSkills) {
      const dest = path.join(home, root, skill);
      let st = null;
      try {
        st = fs.lstatSync(dest);
      } catch {}
      expect(st?.isSymbolicLink(), `${root}/${skill} is not a symlink`);
      if (st?.isSymbolicLink()) {
        expect(fs.readlinkSync(dest) === path.join(repo, "skills", skill), `${root}/${skill} points elsewhere`);
      }
    }
  }
}

// ---------- Cases ----------

test("1. fresh sync installs workflows and links every skill", (expect) => {
  const home = newHome();
  const r = sync(home);
  expect(r.code === 0, `exit ${r.code}: ${r.stderr}${r.stdout}`);
  expect(kitWorkflows.includes("run-epic.ts") && kitWorkflows.includes("save-queue.ts"), "kit workflows missing");
  expectInstalled(expect, home);
  expect(fs.readdirSync(path.join(home, ".t3", "workflows")).sort().join() === kitWorkflows.join(), "installed non-workflow files");
  expect(r.json?.workflows.every((a) => a.action === "installed"), "workflow actions not all installed");
  expect(r.json?.skills.length === kitSkills.length * SKILL_ROOTS.length, "wrong number of skill actions");
  expect(r.json?.skills.every((a) => a.action === "linked"), "skill actions not all linked");
  expect(r.json?.drift.every((d) => d.status === "not-installed"), "drift should report not-installed");
  const leftovers = fs.readdirSync(path.join(home, ".t3", "workflows")).filter((f) => f.startsWith("."));
  expect(leftovers.length === 0, `temp files left behind: ${leftovers}`);
});

test("1b. T3CODE_WORKFLOWS redirects installs and read-only checks", (expect) => {
  const home = newHome();
  const dir = path.join(home, "custom workflows");
  const env = { T3CODE_WORKFLOWS: `  ${path.relative(process.cwd(), dir)}  ` };
  const installed = sync(home, [], env);
  expect(installed.code === 0, `sync exit ${installed.code}: ${installed.stderr}`);
  expect(!fs.existsSync(path.join(home, ".t3", "workflows")), "wrote to the default directory");
  for (const file of kitWorkflows) {
    expect(fs.readFileSync(path.join(dir, file)).equals(fs.readFileSync(path.join(repo, "workflows", file))), file);
  }
  fs.writeFileSync(path.join(dir, "run-epic.ts"), "// stale\n");
  const before = snapshot(home);
  const report = sync(home, ["--check-only"], env);
  expect(report.code === 0, `check-only exit ${report.code}`);
  expect([...new Set(report.json?.workflows.map((w) => w.file))].sort().join() === kitWorkflows.join(), "check-only must list only top-level workflows");
  for (const file of kitWorkflows) {
    const status = report.json?.workflows.find((w) => w.file === file)?.status;
    expect(status === (file === "run-epic.ts" ? "differs" : "current"), `${file}: ${status}`);
  }
  expect(JSON.stringify(snapshot(home)) === JSON.stringify(before), "check-only changed the home tree");
});

test("2. second run is idempotent (no rewrites)", (expect) => {
  const home = newHome();
  sync(home);
  const before = snapshot(home);
  const r = sync(home);
  expect(r.code === 0, `exit ${r.code}`);
  expect(r.json?.workflows.every((a) => a.action === "unchanged"), "workflows rewritten");
  expect(r.json?.skills.every((a) => a.action === "unchanged"), "skills relinked");
  expect(JSON.stringify(snapshot(home)) === JSON.stringify(before), "home tree changed on second run");
});

test("3. --dry-run makes zero filesystem changes", (expect) => {
  const home = newHome();
  const r = sync(home, ["--dry-run"]);
  expect(r.code === 0, `exit ${r.code}`);
  expect(r.json?.workflows.map((w) => w.name).sort().join() === kitWorkflows.join(), "dry-run must list only top-level workflows");
  expect(Object.keys(snapshot(home)).length === 0, "dry run wrote into an empty home");
  expect(r.json?.workflows.every((a) => a.action === "installed"), "dry run should plan installs");
  expect(r.json?.skills.every((a) => a.action === "linked"), "dry run should plan links");

  // Also on a populated home with a stale workflow and a wrongly pointed skill link.
  const home2 = newHome();
  sync(home2);
  fs.writeFileSync(path.join(home2, ".t3", "workflows", "run-epic.ts"), "// stale\n");
  const link = path.join(home2, ".codex", "skills", kitSkills[0]);
  fs.unlinkSync(link);
  fs.symlinkSync(tmpRoot, link);
  const before = snapshot(home2);
  const r2 = sync(home2, ["--dry-run"]);
  expect(r2.code === 0, `exit ${r2.code}`);
  expect(r2.json?.workflows.some((a) => a.name === "run-epic.ts" && a.action === "updated"), "should plan update");
  expect(r2.json?.skills.some((a) => a.dest === link && a.action === "relinked"), "should plan relink");
  expect(JSON.stringify(snapshot(home2)) === JSON.stringify(before), "dry run changed a populated home");
});

test("4a. active T3 workflow blocks with exit 1 and writes nothing", (expect) => {
  const home = newHome();
  const r = sync(home, [], { MOCK_WF_RUNNING: JSON.stringify([{ runId: "abc", workflow: "run-epic" }]) });
  expect(r.code === 1, `exit ${r.code}, expected 1`);
  expect(r.json?.result === "blocked-active-work", `result ${r.json?.result}`);
  expect(Object.keys(snapshot(home)).length === 0, "blocked run wrote files");
});

test("4b. waiting T3 workflow also blocks", (expect) => {
  const home = newHome();
  const r = sync(home, [], { MOCK_WF_WAITING: JSON.stringify([{ runId: "w1", workflow: "save-queue" }]) });
  expect(r.code === 1, `exit ${r.code}, expected 1`);
});

test("4b2. paused T3 workflow also blocks (it resumes on the version it started with)", (expect) => {
  const home = newHome();
  const r = sync(home, [], { MOCK_WF_PAUSED: JSON.stringify([{ runId: "p1", workflow: "run-swarm" }]) });
  expect(r.code === 1, `exit ${r.code}, expected 1`);
  expect(r.json?.result === "blocked-active-work", `result ${r.json?.result}`);
  expect(JSON.stringify(r.json?.gate?.workflows?.active ?? []).includes("run-swarm:p1 (paused)"), `active ${JSON.stringify(r.json?.gate?.workflows)}`);
  expect(Object.keys(snapshot(home)).length === 0, "blocked run wrote files");
});

test("4c. active Boat sandbox (via <home>/t3boat-run/run-mcp.sh) blocks with exit 1", (expect) => {
  const home = newHome();
  const dir = path.join(home, "t3boat-run");
  fs.mkdirSync(dir);
  const runMcp = path.join(dir, "run-mcp.sh");
  fs.writeFileSync(runMcp, `#!/bin/sh\necho '{"sandboxes":[{"id":"sb-1"}],"untracked":[]}'\n`, { mode: 0o755 });
  const before = snapshot(home);
  const r = sync(home, [], { T3_KIT_SYNC_BOAT_CHECK_CMD: "" });
  expect(r.code === 1, `exit ${r.code}, expected 1`);
  expect(r.json?.gate.boat.status === "active", `boat status ${r.json?.gate.boat.status}`);
  expect(JSON.stringify(snapshot(home)) === JSON.stringify(before), "blocked run wrote files");
});

test("5. --if-idle with an active workflow exits 0 and writes nothing", (expect) => {
  const home = newHome();
  const r = sync(home, ["--if-idle"], { MOCK_WF_RUNNING: JSON.stringify([{ runId: "abc" }]) });
  expect(r.code === 0, `exit ${r.code}, expected 0`);
  expect(r.json?.result === "skipped-active-work", `result ${r.json?.result}`);
  expect(Object.keys(snapshot(home)).length === 0, "--if-idle run wrote files");
});

// A private Mission database like the one scripts/thread-mission.mjs keeps.
function missionDb(home, ...records) {
  const file = path.join(home, ".local/state/t3-thread-missions/missions.db");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec("CREATE TABLE IF NOT EXISTS missions(id TEXT PRIMARY KEY, record TEXT NOT NULL)");
  for (const [id, record] of records) db.prepare("INSERT OR REPLACE INTO missions VALUES(?,?)").run(id, JSON.stringify(record));
  db.close();
  return file;
}

test("5b. an active thread-native Mission blocks sync, --if-idle skips it, and a terminal one allows it", (expect) => {
  const home = newHome();
  missionDb(home, ["old", { terminal: true, phase: "complete" }], ["pilot", { phase: "running" }]);
  const before = JSON.stringify(snapshot(home));
  const blocked = sync(home);
  expect(blocked.code === 1 && blocked.json?.result === "blocked-active-work", `exit ${blocked.code}, ${blocked.json?.result}`);
  expect(JSON.stringify(blocked.json?.gate.nativeMissions?.active) === '["pilot"]', JSON.stringify(blocked.json?.gate.nativeMissions));
  const idle = sync(home, ["--if-idle"]);
  expect(idle.code === 0 && idle.json?.result === "skipped-active-work", `--if-idle exit ${idle.code}, ${idle.json?.result}`);
  expect(sync(home, ["--prune", "--if-idle"]).json?.result === "skipped-active-work", "--prune ran with an active Mission");
  const check = sync(home, ["--check-only"]);
  expect(check.code === 0 && check.json?.nativeMissions?.status === "active", `check-only ${JSON.stringify(check.json?.nativeMissions)}`);
  expect(JSON.stringify(snapshot(home)) === before, "a blocked, skipped or check-only run wrote files");
  // terminal: false is still active.
  missionDb(home, ["pilot", { phase: "cleanup-pending", terminal: false }]);
  expect(sync(home).code === 1, "a Mission pending cleanup did not block");
  missionDb(home, ["pilot", { phase: "stopped-with-progress", terminal: true }]);
  const done = sync(home);
  expect(done.code === 0 && done.json?.gate.nativeMissions.status === "idle", `terminal exit ${done.code}`);
  expectInstalled(expect, home);
});

test("5c. an unreadable Mission database fails closed, and the check command can be overridden", (expect) => {
  const home = newHome();
  const file = missionDb(home);
  fs.writeFileSync(file, "not a database");
  const broken = sync(home, ["--if-idle"]);
  expect(broken.code === 1 && broken.json?.result === "check-failed", `exit ${broken.code}, ${broken.json?.result}`);
  expect(broken.json?.message.includes("native Mission check failed"), broken.json?.message);
  const override = (cmd) => sync(newHome(), [], { T3_KIT_SYNC_NATIVE_MISSION_CHECK_CMD: cmd });
  expect(override("echo '[\"pilot\"]'").json?.result === "blocked-active-work", "override with an active Mission");
  expect(override("echo '[]'").code === 0, "override with no Missions");
  for (const bad of ["exit 7", "echo '{}'"]) expect(override(bad).json?.result === "check-failed", `${bad} did not fail closed`);
});

test("6. existing non-symlink skill directory is preserved and reported", (expect) => {
  const home = newHome();
  const skill = kitSkills[0];
  const userDir = path.join(home, ".claude", "skills", skill);
  fs.mkdirSync(userDir, { recursive: true });
  fs.writeFileSync(path.join(userDir, "SKILL.md"), "my own copy\n");
  const userFile = path.join(home, ".agents", "skills", skill);
  fs.mkdirSync(path.dirname(userFile), { recursive: true });
  fs.writeFileSync(userFile, "a plain file\n");
  const r = sync(home);
  expect(r.code === 0, `exit ${r.code}`);
  expect(fs.lstatSync(userDir).isDirectory(), "user directory replaced");
  expect(fs.readFileSync(path.join(userDir, "SKILL.md"), "utf8") === "my own copy\n", "user SKILL.md changed");
  expect(fs.readFileSync(userFile, "utf8") === "a plain file\n", "user file changed");
  const skipped = r.json?.skills.filter((a) => a.action === "skipped").map((a) => a.dest) ?? [];
  expect(skipped.includes(userDir) && skipped.includes(userFile), `skipped list ${skipped}`);
  expect(r.json?.warnings.some((w) => w.includes("skipped: existing non-symlink")), "no skipped warning");
  expect(fs.lstatSync(path.join(home, ".codex", "skills", skill)).isSymbolicLink(), "other roots not linked");
});

test("6b. custom workflows in ~/.t3/workflows are left untouched", (expect) => {
  const home = newHome();
  const dir = path.join(home, ".t3", "workflows");
  fs.mkdirSync(dir, { recursive: true });
  const custom = path.join(dir, "my-flow.ts");
  fs.writeFileSync(custom, "// mine\n", { mode: 0o600 });
  const before = fs.lstatSync(custom);
  const r = sync(home);
  expect(r.code === 0, `exit ${r.code}`);
  const after = fs.lstatSync(custom);
  expect(fs.readFileSync(custom, "utf8") === "// mine\n", "custom workflow content changed");
  expect(after.mtimeMs === before.mtimeMs && (after.mode & 0o777) === 0o600, "custom workflow metadata changed");
});

test("7. a failing check command fails closed; --force bypasses the gate", (expect) => {
  const home = newHome();
  const r = sync(home, [], { MOCK_FAIL: "1" });
  expect(r.code === 1, `exit ${r.code}, expected 1`);
  expect(r.json?.result === "check-failed", `result ${r.json?.result}`);
  expect(Object.keys(snapshot(home)).length === 0, "failed check still wrote files");
  const garbage = sync(home, [], { MOCK_WF_RUNNING: "not json" });
  expect(garbage.code === 1, `unparseable output: exit ${garbage.code}, expected 1`);
  const forced = sync(home, ["--force"], { MOCK_FAIL: "1", MOCK_WF_RUNNING: "[1]" });
  expect(forced.code === 0, `--force exit ${forced.code}`);
  expectInstalled(expect, home);
});

test("7b. malformed workflow rows keep the unreadable-output diagnostic and clear prior results", (expect) => {
  const r = sync(newHome(), [], { MOCK_WF_RUNNING: '[{"runId":"active"}]', MOCK_WF_PAUSED: '[{"workflow":{"toString":1}}]' });
  const gate = r.json?.gate.workflows;
  expect(r.code === 1 && gate.status === "error" && !gate.active.length, "malformed output did not fail closed");
  expect(gate.detail.startsWith("t3 workflow list output unreadable: "), gate.detail);
});

test("8. usage errors exit 2", (expect) => {
  const home = newHome();
  expect(sync(home, ["--channel", "beta"]).code === 2, "--channel beta accepted");
  expect(sync(home, ["--channel", "main", "--ref", "v1.0.0"]).code === 2, "--channel with --ref accepted");
  expect(sync(home, ["--skip-git", "--channel", "main"]).code === 2, "--skip-git with --channel accepted");
  expect(sync(home, ["--ref", "-x"]).code === 2, "bad --ref accepted");
  expect(sync(home, ["--bogus"]).code === 2, "unknown flag accepted");
  expect(sync(home, ["--check-only", "--all"]).code === 2, "--check-only with --all accepted");
  expect(sync(home, ["--check-only", "--channel", "stable"]).code === 2, "--check-only with --channel accepted");
  expect(sync(home, ["--no-restart"]).code === 2, "--no-restart without --all accepted");
  expect(Object.keys(snapshot(home)).length === 0, "usage error wrote files");
});

test("9. --channel stable / --ref detach a kit clone; dirty clone is refused; drift is reported", (expect) => {
  const g = (cwd, ...args) => {
    const r = spawnSync("git", ["-C", cwd, ...args], {
      encoding: "utf8",
      env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" },
    });
    if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const origin = path.join(tmpRoot, "origin-kit");
  fs.mkdirSync(path.join(origin, "workflows"), { recursive: true });
  fs.mkdirSync(path.join(origin, "skills", "demo-skill"), { recursive: true });
  fs.writeFileSync(path.join(origin, "skills", "demo-skill", "SKILL.md"), "---\nname: demo-skill\n---\n");
  fs.writeFileSync(path.join(origin, "workflows", "demo.ts"), "// v1\n");
  g(origin, "init", "-q", "-b", "main");
  g(origin, "add", "-A");
  g(origin, "commit", "-qm", "v1");
  g(origin, "tag", "v1.10.0");
  const v1 = g(origin, "rev-parse", "HEAD");
  fs.writeFileSync(path.join(origin, "workflows", "demo.ts"), "// v2\n");
  g(origin, "commit", "-qam", "v2");
  const v2 = g(origin, "rev-parse", "HEAD");
  for (const tag of ["v1.9.9", "v-test", "v999.0-rc1", "v2.alpha"]) g(origin, "tag", tag);
  fs.writeFileSync(
    path.join(origin, "versions.json"),
    JSON.stringify({ repos: { t3boat: { repo: "owner/t3boat", sha: "0".repeat(40) } } }),
  );
  g(origin, "add", "-A");
  g(origin, "commit", "-qm", "pins");
  const clone = path.join(tmpRoot, "clone-kit");
  spawnSync("git", ["clone", "-q", origin, clone]);

  const home = newHome();
  const companion = path.join(home, "t3-workflow", "repos", "t3boat");
  fs.mkdirSync(companion, { recursive: true });
  g(companion, "init", "-q");
  g(companion, "commit", "-q", "--allow-empty", "-m", "x");

  const stable = sync(home, ["--channel", "stable"], {}, clone);
  expect(stable.code === 0, `stable exit ${stable.code}: ${stable.stdout}${stable.stderr}`);
  expect(g(clone, "rev-parse", "HEAD") === v1, "stable did not detach at v1.10.0");
  expect(fs.readFileSync(path.join(home, ".t3", "workflows", "demo.ts"), "utf8") === "// v1\n", "v1 not installed");

  const byRef = sync(home, ["--ref", v2], {}, clone);
  expect(byRef.code === 0, `--ref exit ${byRef.code}`);
  expect(g(clone, "rev-parse", "HEAD") === v2, "--ref did not detach at the SHA");
  expect(fs.readFileSync(path.join(home, ".t3", "workflows", "demo.ts"), "utf8") === "// v2\n", "v2 not installed");

  const main = sync(home, ["--channel", "main"], {}, clone);
  expect(main.code === 0, `main exit ${main.code}`);
  const check = sync(home, ["--check-only"], {}, clone).json?.kitCheckUpdates;
  expect(check?.installedRef === g(clone, "rev-parse", "HEAD"), "untagged kit should report its SHA");
  expect(check?.installedRelease === undefined && Object.keys(check.workflowVersions).length === 0, "omit unknown release and versions");
  expect(check?.installedRepos.t3boat === g(companion, "rev-parse", "HEAD") && !("t3Relay" in check.installedRepos), "omit absent repos");
  const drift = main.json?.drift.find((d) => d.repo === "t3boat");
  expect(drift?.status === "needs-update", `t3boat drift ${drift?.status}`);
  expect(main.json?.drift.find((d) => d.repo === "t3-relay")?.status === "not-installed", "t3-relay drift");

  fs.writeFileSync(path.join(clone, "workflows", "demo.ts"), "// local edit\n");
  const dirty = sync(home, ["--channel", "main"], {}, clone);
  expect(dirty.code === 2, `dirty clone exit ${dirty.code}, expected 2`);
});

test("10. workflows/manifest.json matches workflows/*.ts and has a valid schema", (expect) => {
  const manifest = JSON.parse(fs.readFileSync(path.join(repo, "workflows", "manifest.json"), "utf8"));
  expect(manifest.schemaVersion === 1, "schemaVersion must be 1");
  expect(/^\d+\.\d+\.\d+$/.test(manifest.minT3Version ?? ""), "minT3Version must be semver");
  expect(Array.isArray(manifest.workflows), "workflows must be an array");
  const files = [...new Set((manifest.workflows ?? []).map((w) => w.file))].sort();
  expect(
    JSON.stringify(files) === JSON.stringify(kitWorkflows.map((f) => `workflows/${f}`)),
    `manifest files ${files} != ${kitWorkflows}`,
  );
  for (const w of manifest.workflows ?? []) {
    expect(/^[a-z][a-z0-9-]*$/.test(w.name ?? ""), `bad name ${w.name}`);
    expect(Number.isInteger(w.version) && w.version >= 1, `${w.name}: bad version`);
    expect(typeof w.description === "string" && w.description.length > 20, `${w.name}: description`);
    expect(w.input && typeof w.input === "object", `${w.name}: input`);
    expect(w.output && typeof w.output === "object", `${w.name}: output`);
    for (const [key, field] of Object.entries(w.input ?? {})) {
      expect(typeof field.type === "string" && typeof field.required === "boolean", `${w.name}.input.${key}`);
    }
  }
  for (const file of files) {
    const src = fs.readFileSync(path.join(repo, file), "utf8");
    const declared = manifest.workflows.filter((w) => w.file === file).map((w) => [w.name, w.version]).sort();
    const registered = [...workflowVersions(src)].sort();
    expect(JSON.stringify(registered) === JSON.stringify(declared), `${file}: ${registered} does not match ${declared}`);
    stripTypeScriptTypes(src); // T3 loads erasable TypeScript only.
    expect(!/^\s*(?:export\s+)?(?:declare\s+)?(?:const\s+)?(?:enum|namespace)\s+/m.test(src), `${file}: enum or namespace`);
    for (const m of src.matchAll(/^\s*(?:import|export)\b[^;\n]*\bfrom\s*["']([^"']+)["']|^\s*import\s*["']([^"']+)["']|\bimport\s*\(\s*["']([^"']+)["']\s*\)/gm)) {
      const specifier = m[1] ?? m[2] ?? m[3];
      expect(specifier.startsWith("node:") && isBuiltin(specifier), `${file}: invalid import ${specifier}`);
    }
  }
  const epic = manifest.workflows?.find((w) => w.name === "run-epic");
  expect(JSON.stringify(Object.keys(epic?.modelProfiles ?? {}).sort()) === JSON.stringify(["claude-codex", "claude-only", "multi-model"]), "modelProfiles");
  expect(JSON.stringify(epic?.output?.outcome?.enum) === JSON.stringify(["merged", "ready-for-owner", "needs-owner-review"]), "outcomes");
  expect(typeof epic?.behavior?.yoloRound3MajorFollowUpMerge === "string" && typeof epic?.behavior?.bareSlugRule === "string", "behavior notes");
  const save = manifest.workflows?.find((w) => w.name === "save-queue");
  expect(Array.isArray(save?.safety) && save.safety.length > 0, "save-queue safety notes");
});

test("10b. hygiene reads several registrations per file and rejects duplicate keys and undiscoverable registration headers", () => {
  const parse = (src) => workflowVersions(src, { validateFile: "bundle.ts" });
  const child = 'const child = workflow("child", { version: 1 });';
  const bundle = parse(`export default workflow("parent", { version: 2 });\n${child}\nworkflow("parent", { version: 1 });`);
  assert.deepEqual([...bundle], [["parent", 2], ["child", 1]]);
  assert.throws(() => parse(child + '\nworkflow("child", { version: 1 });'), /duplicate/);
  assert.throws(() => parse(child + '\nworkflow("parent", { version: dynamic });'), /literal/);
});

test("11. repository passes CI hygiene checks", (expect) => {
  const r = spawnSync(process.execPath, [path.join(repo, "scripts", "check-hygiene.mjs")], { encoding: "utf8" });
  expect(r.status === 0, `hygiene exit ${r.status}\n${r.stdout}${r.stderr}`);
});

test("11b. workflow block drift fails by default and --write restores exact bytes", (expect) => {
  const root = newHome();
  const tool = path.join(root, "scripts/sync-workflow-blocks.mjs");
  fs.mkdirSync(path.dirname(tool));
  fs.copyFileSync(path.join(repo, "scripts/sync-workflow-blocks.mjs"), tool);
  fs.mkdirSync(path.join(root, "workflows/shared"), { recursive: true });
  const file = path.join(root, "workflows/demo.ts");
  const original = "before\n// <shared:test>\nstale\n// </shared:test>\nafter\n";
  fs.writeFileSync(file, original);
  fs.writeFileSync(path.join(root, "workflows/shared/test.ts"), "const test = '$&';\n\n");
  const run = (...args) => spawnSync(process.execPath, [tool, ...args], { encoding: "utf8" });
  const drift = run();
  expect(drift.status === 1 && drift.stderr.includes("node scripts/sync-workflow-blocks.mjs --write"), "missing drift hint");
  expect(fs.readFileSync(file, "utf8") === original, "check changed the file");
  expect(run("--write").status === 0 && run("--check").status === 0, "failed to refresh block");
  expect(fs.readFileSync(file, "utf8") === original.replace("stale", () => "const test = '$&';\n"), "wrong inline bytes");
  fs.writeFileSync(file, original.replace("</shared:test>", "</shared:wrong>"));
  expect(run("--write").status === 1, "mismatched markers accepted");
});

test("12. sync script is executable with a Node shebang", (expect) => {
  expect((fs.statSync(script).mode & 0o111) !== 0, "scripts/sync.mjs is not executable");
  expect(fs.readFileSync(script, "utf8").startsWith("#!/usr/bin/env node\n"), "sync.mjs shebang");
});

// ---------- Companion repos (--all) and --check-only ----------

const GIT_ENV = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };
function gitc(cwd, ...args) {
  const r = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", env: GIT_ENV });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

// A home with companion repos cloned from local origins and detached at an old commit, and a small kit
// (a git repo tagged v9.9.9) whose versions.json pins each repo to the origin's newer commit.
function companionFixture(dirs = ["t3boat", "t3-relay"]) {
  const id = ++counter;
  const home = path.join(tmpRoot, `home-${id}`);
  fs.mkdirSync(home);
  const repos = {};
  for (const dir of dirs) {
    const origin = path.join(tmpRoot, `origin-${dir}-${id}`);
    fs.mkdirSync(origin);
    gitc(origin, "init", "-q", "-b", "main");
    fs.writeFileSync(path.join(origin, "app.txt"), "v1\n");
    gitc(origin, "add", "-A");
    gitc(origin, "commit", "-qm", "v1");
    const old = gitc(origin, "rev-parse", "HEAD");
    fs.writeFileSync(path.join(origin, "app.txt"), "v2\n");
    gitc(origin, "commit", "-qam", "v2");
    const pinned = gitc(origin, "rev-parse", "HEAD");
    const clone = path.join(home, "t3-workflow", "repos", dir);
    fs.mkdirSync(path.dirname(clone), { recursive: true });
    gitc(tmpRoot, "clone", "-q", origin, clone);
    gitc(clone, "checkout", "-q", "--detach", old);
    repos[dir] = { path: clone, old, pinned };
  }
  const kit = path.join(tmpRoot, `kit-${id}`);
  fs.mkdirSync(path.join(kit, "workflows"), { recursive: true });
  fs.mkdirSync(path.join(kit, "skills", "demo-skill"), { recursive: true });
  fs.writeFileSync(path.join(kit, "skills", "demo-skill", "SKILL.md"), "---\nname: demo-skill\n---\n");
  fs.writeFileSync(path.join(kit, "workflows", "demo.ts"), 'workflow("demo", { version: 2 });\n');
  const camel = { t3boat: "t3boat", "t3-relay": "t3Relay", "t3-board": "t3Board" };
  const pins = Object.fromEntries(Object.entries(repos).map(([dir, r]) => [camel[dir], { repo: `owner/${dir}`, sha: r.pinned }]));
  fs.writeFileSync(path.join(kit, "versions.json"), JSON.stringify({ release: "9.9.9", repos: pins }));
  gitc(kit, "init", "-q", "-b", "main");
  gitc(kit, "add", "-A");
  gitc(kit, "commit", "-qm", "kit");
  gitc(kit, "tag", "v9.9.9");
  const plist = path.join(home, "Library", "LaunchAgents", "com.example.t3-relay.plist");
  fs.mkdirSync(path.dirname(plist), { recursive: true });
  fs.writeFileSync(plist, "<plist/>\n");
  const testLog = path.join(tmpRoot, `test-hook-${id}.log`);
  const restartLog = path.join(tmpRoot, `restart-${id}.log`);
  const env = {
    T3_KIT_SYNC_REPO_TEST_CMD: `echo "$1 $2 $3" >> "${testLog}"; [ "$1" != "$FAIL_REPO" ]`,
    T3_KIT_SYNC_RESTART_CMD: `echo "$1" >> "${restartLog}"`,
    FAIL_REPO: "",
  };
  const readLog = (f) => (fs.existsSync(f) ? fs.readFileSync(f, "utf8").trim().split("\n").filter(Boolean) : []);
  return { home, kit, repos, env, testLines: () => readLog(testLog), restartLines: () => readLog(restartLog) };
}

const head = (dir) => gitc(dir, "rev-parse", "HEAD");
const driftOf = (r, repo) => r.json?.drift.find((d) => d.repo === repo);

test("13. --all moves drifted companion repos to their pins, runs the test hook and restarts t3-relay", (expect) => {
  const f = companionFixture();
  const r = sync(f.home, ["--all"], f.env, f.kit);
  expect(r.code === 0, `exit ${r.code}: ${r.stdout}${r.stderr}`);
  for (const dir of ["t3boat", "t3-relay"]) {
    expect(head(f.repos[dir].path) === f.repos[dir].pinned, `${dir} not at its pin`);
    expect(driftOf(r, dir)?.status === "updated", `${dir} status ${driftOf(r, dir)?.status}`);
  }
  expect(driftOf(r, "t3-board")?.status === "not-installed", "t3-board should stay not-installed");
  const lines = f.testLines();
  expect(lines.includes(`t3boat ${f.repos.t3boat.old} ${f.repos.t3boat.pinned}`), `test hook args: ${lines}`);
  expect(lines.includes(`t3-relay ${f.repos["t3-relay"].old} ${f.repos["t3-relay"].pinned}`), `test hook args: ${lines}`);
  expect(JSON.stringify(f.restartLines()) === JSON.stringify(["com.example.t3-relay"]), `restarts: ${f.restartLines()}`);
  expect(driftOf(r, "t3-relay")?.restart === "restarted", "t3-relay restart not reported");
  expect(r.json?.nextActions.some((a) => a.includes("Toggle t3boat off/on")), "t3boat next action missing");

  // A second run finds everything at its pin and does nothing; --no-restart never restarts.
  const again = sync(f.home, ["--all", "--no-restart"], f.env, f.kit);
  expect(again.code === 0, `second run exit ${again.code}`);
  expect(driftOf(again, "t3-relay")?.status === "match", "second run should report match");
  expect(f.testLines().length === 2 && f.restartLines().length === 1, "second run ran hooks again");
});

test("13b. --all --no-restart updates t3-relay without restarting it", (expect) => {
  const f = companionFixture(["t3-relay"]);
  const r = sync(f.home, ["--all", "--no-restart"], f.env, f.kit);
  expect(r.code === 0, `exit ${r.code}`);
  expect(head(f.repos["t3-relay"].path) === f.repos["t3-relay"].pinned, "t3-relay not updated");
  expect(f.restartLines().length === 0, "restarted despite --no-restart");
  expect(r.json?.nextActions.some((a) => a.includes("--no-restart")), "no restart reminder");
});

test("14. --all --dry-run changes no companion repo, runs no hook and restarts nothing", (expect) => {
  const f = companionFixture();
  const before = snapshot(f.home);
  const r = sync(f.home, ["--all", "--dry-run"], f.env, f.kit);
  expect(r.code === 0, `exit ${r.code}: ${r.stdout}${r.stderr}`);
  for (const dir of ["t3boat", "t3-relay"]) {
    expect(head(f.repos[dir].path) === f.repos[dir].old, `${dir} moved in a dry run`);
    expect(driftOf(r, dir)?.status === "planned", `${dir} status ${driftOf(r, dir)?.status}`);
  }
  expect(driftOf(r, "t3-relay")?.actions.some((a) => a.startsWith("git checkout --quiet --detach")), "no planned checkout");
  expect(f.testLines().length === 0 && f.restartLines().length === 0, "dry run ran a hook");
  expect(JSON.stringify(snapshot(f.home)) === JSON.stringify(before), "dry run changed the home tree");
});

test("15. --all skips a dirty companion repo and keeps its edits", (expect) => {
  const f = companionFixture();
  const file = path.join(f.repos.t3boat.path, "app.txt");
  fs.writeFileSync(file, "my local edit\n");
  const r = sync(f.home, ["--all"], f.env, f.kit);
  expect(r.code === 0, `exit ${r.code}: ${r.stdout}`);
  expect(driftOf(r, "t3boat")?.status === "skipped-dirty", `t3boat status ${driftOf(r, "t3boat")?.status}`);
  expect(head(f.repos.t3boat.path) === f.repos.t3boat.old, "dirty t3boat moved");
  expect(fs.readFileSync(file, "utf8") === "my local edit\n", "local edit lost");
  expect(r.json?.warnings.some((w) => w.startsWith("t3boat: skipped")), "no dirty warning");
  expect(driftOf(r, "t3-relay")?.status === "updated", "clean t3-relay should still update");
});

test("16. --all rolls a companion repo back when its tests fail and exits 3", (expect) => {
  const f = companionFixture();
  const r = sync(f.home, ["--all"], { ...f.env, FAIL_REPO: "t3-relay" }, f.kit);
  expect(r.code === 3, `exit ${r.code}, expected 3`);
  expect(r.json?.result === "companion-failed", `result ${r.json?.result}`);
  expect(driftOf(r, "t3-relay")?.status === "failed-rolled-back", `t3-relay status ${driftOf(r, "t3-relay")?.status}`);
  expect(head(f.repos["t3-relay"].path) === f.repos["t3-relay"].old, "t3-relay not rolled back");
  expect(f.restartLines().length === 0, "restarted a failed t3-relay");
  expect(driftOf(r, "t3boat")?.status === "updated", "t3boat should still update");
  expect(head(f.repos.t3boat.path) === f.repos.t3boat.pinned, "t3boat not at its pin");
});

test("17. --check-only --json reports kit, workflows and drift with zero writes, even with active work", (expect) => {
  const f = companionFixture(["t3boat", "t3-relay", "t3-board"]);
  const installed = sync(f.home, [], {}, f.kit);
  expect(installed.code === 0, `setup sync exit ${installed.code}`);
  fs.writeFileSync(path.join(f.home, ".t3", "workflows", "demo.ts"), 'workflow("demo", { version: 1 });\n');
  const before = { home: snapshot(f.home), kit: snapshot(f.kit) };
  const r = sync(f.home, ["--check-only"], { ...f.env, MOCK_WF_RUNNING: JSON.stringify([{ runId: "r1" }]), MOCK_FAIL: "1" }, f.kit);
  expect(r.code === 0, `exit ${r.code}: ${r.stdout}${r.stderr}`);
  expect(r.json?.result === "check-only", `result ${r.json?.result}`);
  expect(r.json?.kit?.sha === head(f.kit) && r.json?.kit?.tag === "v9.9.9" && r.json?.kit?.release === "9.9.9", `kit ${JSON.stringify(r.json?.kit)}`);
  const args = r.json?.kitCheckUpdates;
  expect(args?.installedRelease === "9.9.9" && args.installedRef === "v9.9.9", "kit_check_updates release and ref");
  expect(args?.workflowVersions.demo === 1, "report the installed workflow version, not the kit version");
  expect(args?.installedRepos.t3boat === f.repos.t3boat.old && args.installedRepos.t3Relay === f.repos["t3-relay"].old &&
    args.installedRepos.t3Board === f.repos["t3-board"].old, "report installed companion SHAs under MCP keys");
  const wf = r.json?.workflows.find((w) => w.file === "demo.ts");
  expect(wf?.status === "differs" && wf?.kitVersion === 2 && wf?.installedVersion === 1, `workflow ${JSON.stringify(wf)}`);
  for (const dir of ["t3boat", "t3-relay"]) {
    const d = driftOf(r, dir);
    expect(d?.status === "needs-update" && d?.installed === f.repos[dir].old && d?.pinned === f.repos[dir].pinned, `${dir} drift ${JSON.stringify(d)}`);
  }
  expect(r.json?.gate === undefined, "check-only should not run the gate");
  expect(JSON.stringify(snapshot(f.home)) === JSON.stringify(before.home), "check-only changed the home tree");
  expect(JSON.stringify(snapshot(f.kit)) === JSON.stringify(before.kit), "check-only changed the kit");
  expect(f.testLines().length === 0 && f.restartLines().length === 0, "check-only ran a hook");
});

test("17b. check-only compares each registration by name, including children and earlier versions", (expect) => {
  const home = newHome();
  const kit = newHome();
  const installed = path.join(home, ".t3", "workflows");
  fs.mkdirSync(installed, { recursive: true });
  fs.mkdirSync(path.join(kit, "workflows"));
  const old = [
    'export default workflow("original", { version: 3 });',
    'workflow("original", { version: 2 });',
    'const child = workflow("child", { version: 1 });',
  ];
  fs.writeFileSync(path.join(installed, "bundle.ts"), old.join("\n"));
  fs.writeFileSync(path.join(kit, "workflows", "bundle.ts"), [
    '// workflow("ignored", { version: 1 });',
    'const child = workflow("child", { version: 2 });',
    'workflow("newcomer", { version: 1 });',
    old[0],
  ].join("\n"));
  const report = sync(home, ["--check-only"], {}, kit);
  expect(report.code === 0, `check-only: ${report.stderr}`);
  const rows = report.json?.workflows.map((w) => [w.name, w.kitVersion, w.installedVersion]);
  expect(JSON.stringify(rows) === JSON.stringify([["child", 2, 1], ["newcomer", 1, null], ["original", 3, 3]]), JSON.stringify(rows));
  const versions = report.json?.kitCheckUpdates?.workflowVersions;
  expect(versions?.original === 3 && versions.child === 1 && !("newcomer" in versions), "MCP versions must reflect only installed names");
});

test("18. install-sync-agent.sh --dry-run prints a valid daily plist and writes nothing", (expect) => {
  const installer = path.join(repo, "scripts", "install-sync-agent.sh");
  expect((fs.statSync(installer).mode & 0o111) !== 0, "install-sync-agent.sh is not executable");
  const home = newHome();
  const runInstaller = (...args) => spawnSync("bash", [installer, ...args], { encoding: "utf8", env: { ...process.env, HOME: home } });
  const r = runInstaller("--dry-run");
  expect(r.status === 0, `exit ${r.status}: ${r.stderr}`);
  const xml = r.stdout;
  // Well-formed: every element closes in order (no XML library needed, so this also runs on Linux CI).
  const stack = [];
  const body = xml.replace(/<\?xml[^>]*\?>/, "").replace(/<!DOCTYPE[^>]*>/, "");
  for (const m of body.matchAll(/<(\/?)([A-Za-z]+)[^>]*?(\/?)>/g)) {
    if (m[3]) continue;
    if (m[1]) expect(stack.pop() === m[2], `unbalanced </${m[2]}>`);
    else stack.push(m[2]);
  }
  expect(stack.length === 0, `unclosed elements: ${stack}`);
  const lint = spawnSync("plutil", ["-lint", "-"], { input: xml, encoding: "utf8" });
  if (!lint.error) expect(lint.status === 0, `plutil -lint: ${lint.stdout}${lint.stderr}`);
  const strings = [...xml.matchAll(/<string>([^<]*)<\/string>/g)].map((m) => m[1]);
  expect(strings.includes("com.t3workflow.t3-kit-sync"), "default label missing");
  expect(strings.includes(path.join(repo, "scripts", "sync.mjs")), "sync.mjs path missing");
  for (const arg of ["--channel", "stable", "--all", "--if-idle"]) expect(strings.includes(arg), `missing ${arg}`);
  expect(/<key>StartCalendarInterval<\/key>\s*<dict>\s*<key>Hour<\/key>\s*<integer>5<\/integer>\s*<key>Minute<\/key>\s*<integer>0<\/integer>/.test(xml), "StartCalendarInterval 05:00 missing");
  expect(strings.includes(path.join(home, "Library", "Logs", "t3-kit-sync.log")), "log path missing");
  const custom = runInstaller("--dry-run", "--channel", "main", "--hour", "7", "--minute", "30", "--label", "com.example.kit-sync");
  expect(custom.status === 0 && custom.stdout.includes("<string>main</string>") && custom.stdout.includes("<integer>7</integer>") && custom.stdout.includes("<integer>30</integer>") && custom.stdout.includes("<string>com.example.kit-sync</string>"), "custom flags not applied");
  for (const bad of [["--hour", "24"], ["--minute", "60"], ["--channel", "beta"], ["--label", "a b"], ["--bogus"]]) {
    expect(runInstaller("--dry-run", ...bad).status === 2, `${bad.join(" ")} accepted`);
  }
  expect(Object.keys(snapshot(home)).length === 0, "dry run wrote into HOME");
});

fs.rmSync(tmpRoot, { recursive: true, force: true });
const failed = results.filter((r) => r.problems.length > 0);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
