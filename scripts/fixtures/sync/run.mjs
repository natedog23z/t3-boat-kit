#!/usr/bin/env node
// Tests for scripts/sync.mjs and workflows/manifest.json. Zero dependencies; Node >= 23.6.
//
//   node scripts/fixtures/sync/run.mjs
//
// Every case runs sync.mjs against a fresh temp --home, with the gate's check commands replaced by
// mock-check.mjs (T3_KIT_SYNC_*_CHECK_CMD), so your real home, T3 server and Boat account are never
// touched. The runner also runs the preflight fixtures and the CI hygiene rules (read from
// .github/workflows/ci.yml) over the workflow and sync files. Exits 1 on any failure.

import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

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
      T3_KIT_SYNC_BOAT_CHECK_CMD: `"${process.execPath}" "${mock}" boat`,
      T3_KIT_SYNC_WORKFLOW_CHECK_CMD: `"${process.execPath}" "${mock}" workflows`,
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
  expect(r.json?.workflows.every((a) => a.action === "installed"), "workflow actions not all installed");
  expect(r.json?.skills.length === kitSkills.length * SKILL_ROOTS.length, "wrong number of skill actions");
  expect(r.json?.skills.every((a) => a.action === "linked"), "skill actions not all linked");
  expect(r.json?.drift.every((d) => d.status === "not-installed"), "drift should report not-installed");
  const leftovers = fs.readdirSync(path.join(home, ".t3", "workflows")).filter((f) => f.startsWith("."));
  expect(leftovers.length === 0, `temp files left behind: ${leftovers}`);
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

test("8. usage errors exit 2", (expect) => {
  const home = newHome();
  expect(sync(home, ["--channel", "beta"]).code === 2, "--channel beta accepted");
  expect(sync(home, ["--channel", "main", "--ref", "v1.0.0"]).code === 2, "--channel with --ref accepted");
  expect(sync(home, ["--skip-git", "--channel", "main"]).code === 2, "--skip-git with --channel accepted");
  expect(sync(home, ["--ref", "-x"]).code === 2, "bad --ref accepted");
  expect(sync(home, ["--bogus"]).code === 2, "unknown flag accepted");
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
  g(origin, "tag", "v1.0.0");
  const v1 = g(origin, "rev-parse", "HEAD");
  fs.writeFileSync(path.join(origin, "workflows", "demo.ts"), "// v2\n");
  g(origin, "commit", "-qam", "v2");
  const v2 = g(origin, "rev-parse", "HEAD");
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
  expect(g(clone, "rev-parse", "HEAD") === v1, "stable did not detach at v1.0.0");
  expect(fs.readFileSync(path.join(home, ".t3", "workflows", "demo.ts"), "utf8") === "// v1\n", "v1 not installed");

  const byRef = sync(home, ["--ref", v2], {}, clone);
  expect(byRef.code === 0, `--ref exit ${byRef.code}`);
  expect(g(clone, "rev-parse", "HEAD") === v2, "--ref did not detach at the SHA");
  expect(fs.readFileSync(path.join(home, ".t3", "workflows", "demo.ts"), "utf8") === "// v2\n", "v2 not installed");

  const main = sync(home, ["--channel", "main"], {}, clone);
  expect(main.code === 0, `main exit ${main.code}`);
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
  const files = (manifest.workflows ?? []).map((w) => w.file).sort();
  expect(
    JSON.stringify(files) === JSON.stringify(kitWorkflows.map((f) => `workflows/${f}`)),
    `manifest files ${files} != ${kitWorkflows}`,
  );
  for (const w of manifest.workflows ?? []) {
    const src = fs.readFileSync(path.join(repo, w.file), "utf8");
    expect(/^[a-z][a-z0-9-]*$/.test(w.name ?? ""), `bad name ${w.name}`);
    expect(Number.isInteger(w.version) && w.version >= 1, `${w.name}: bad version`);
    expect(typeof w.description === "string" && w.description.length > 20, `${w.name}: description`);
    expect(w.input && typeof w.input === "object", `${w.name}: input`);
    expect(w.output && typeof w.output === "object", `${w.name}: output`);
    for (const [key, field] of Object.entries(w.input ?? {})) {
      expect(typeof field.type === "string" && typeof field.required === "boolean", `${w.name}.input.${key}`);
    }
    const reg = src.match(/workflow\(\s*"([^"]+)",\s*\{\s*version:\s*(\d+)/);
    expect(reg?.[1] === w.name, `${w.file} registers "${reg?.[1]}", manifest says "${w.name}"`);
    expect(Number(reg?.[2]) === w.version, `${w.file} version ${reg?.[2]}, manifest ${w.version}`);
    expect((src.match(/\bworkflow\(\s*"/g) ?? []).length === 1, `${w.file} must register exactly one version`);
    expect(!/from\s+["'](?!node:)/.test(src), `${w.file} imports something other than node:*`);
  }
  const epic = manifest.workflows?.find((w) => w.name === "run-epic");
  expect(JSON.stringify(Object.keys(epic?.modelProfiles ?? {}).sort()) === JSON.stringify(["claude-codex", "claude-only", "multi-model"]), "modelProfiles");
  expect(JSON.stringify(epic?.output?.outcome?.enum) === JSON.stringify(["merged", "ready-for-owner", "needs-owner-review"]), "outcomes");
  expect(typeof epic?.behavior?.yoloRound3MajorFollowUpMerge === "string" && typeof epic?.behavior?.bareSlugRule === "string", "behavior notes");
  const save = manifest.workflows?.find((w) => w.name === "save-queue");
  expect(Array.isArray(save?.safety) && save.safety.length > 0, "save-queue safety notes");
});

test("11. preflight fixtures still pass", (expect) => {
  const r = spawnSync(process.execPath, [path.join(repo, "scripts", "fixtures", "preflight", "run.mjs")], { encoding: "utf8" });
  expect(r.status === 0, `preflight fixtures exit ${r.status}\n${r.stdout}${r.stderr}`);
});

test("12. CI hygiene rules pass on workflows/ and the sync files", (expect) => {
  // Rules are read from ci.yml so this test never drifts from CI (and never spells them out itself).
  const ci = fs.readFileSync(path.join(repo, ".github", "workflows", "ci.yml"), "utf8");
  const rules = [...ci.matchAll(/\{ label: "([^"]+)", re: \/(.+)\/([a-z]*) \}/g)].map((m) => ({ label: m[1], re: new RegExp(m[2], m[3]) }));
  expect(rules.length === 4, `expected 4 hygiene rules in ci.yml, found ${rules.length}`);
  const files = [
    ...fs.readdirSync(path.join(repo, "workflows")).map((f) => path.join("workflows", f)),
    path.join("scripts", "sync.mjs"),
    ...fs.readdirSync(here).map((f) => path.join("scripts", "fixtures", "sync", f)),
  ];
  for (const rel of files) {
    fs.readFileSync(path.join(repo, rel), "utf8").split(/\r?\n/).forEach((line, i) => {
      for (const rule of rules) expect(!rule.re.test(line), `${rel}:${i + 1}: forbidden ${rule.label}`);
    });
  }
  expect((fs.statSync(script).mode & 0o111) !== 0, "scripts/sync.mjs is not executable");
  expect(fs.readFileSync(script, "utf8").startsWith("#!/usr/bin/env node\n"), "sync.mjs shebang");
});

fs.rmSync(tmpRoot, { recursive: true, force: true });
const failed = results.filter((r) => r.problems.length > 0);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
