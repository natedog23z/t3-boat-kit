#!/usr/bin/env node
// Offline CLI fixtures. All host paths and external probes are synthetic.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const script = path.resolve(import.meta.dirname, "../../health-check.mjs");
const now = "2026-12-01T00:00:00.000Z";
const privateMarker = "fixture-private-content";
const config = ".config/t3-workflow/local.json";
const emit = (value) => `printf '%s\\n' '${JSON.stringify(value)}'`;
const healthySync = { workflows: [{ file: "demo.ts", status: "current" }], drift: [] };
const failure = `echo ${privateMarker} >&2; exit 7`;

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "kit health "));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const env = {
    HOME: home, PATH: `${home}/bin:/usr/bin:/bin`,
    T3_KIT_HEALTH_FREE_GB: "25",
    T3_KIT_HEALTH_SYNC_CMD: emit(healthySync),
    T3_KIT_HEALTH_RELAY_CMD: failure,
    T3_KIT_HEALTH_WORKFLOW_CMD: "sh -c 'echo \"Workflow $*\" >> calls; echo \"[]\"' sh",
    T3_KIT_HEALTH_BOAT_CMD: 'echo Boat >> calls; echo \'{"sandboxes":[]}\'',
  };
  function write(name, text) {
    const file = path.join(home, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text, { mode: 0o700 });
    return file;
  }
  function run(args, expected) {
    const result = spawnSync(process.execPath, [script, "--home", home, "--now", now, ...args], {
      cwd: home, encoding: "utf8", env, timeout: 15_000,
    });
    assert.ifError(result.error);
    assert.ok(![result.stdout, result.stderr].some((s) => s.includes(privateMarker)), "private data leaked");
    assert.equal(result.status, expected, result.stdout + result.stderr);
    if (expected !== 2) assert.equal(result.stderr, "");
    return result.stdout;
  }
  function report(codes = [], args = []) {
    const gate = args.includes("--gate");
    const ok = codes.length === 0;
    const output = run(["--json", ...args], Number(gate ? ok : !ok));
    const doc = JSON.parse(output);
    assert.equal(doc.ok, ok);
    assert.equal(doc.mode, gate ? "gate" : "cli");
    assert.equal(doc.checkedAt, now);
    assert.deepEqual(doc.findings.map((f) => f.code), codes);
    return doc;
  }
  const calls = () => fs.readFileSync(path.join(home, "calls"), "utf8").trim().split("\n");
  return { home, env, write, run, report, calls };
}

test("healthy CLI and gate return opposite codes, optional components skip cleanly", (t) => {
  const { report, run, calls } = fixture(t);
  const { checks } = report();
  assert.equal(checks.disk.freeGb, 25);
  assert.equal(checks.deadLetters.status, "ok");
  assert.equal(checks.relayService.status, "skipped");
  assert.equal(checks.expiry.status, "skipped");
  assert.equal(checks.syncDrift.status, "ok");
  assert.equal(checks.boatSandboxes.status, "ok");
  assert.deepEqual(calls(), ["Workflow --status running --json", "Workflow --status waiting --json",
    "Workflow --status paused --json", "Boat"]);
  report([], ["--gate"]);
  run([], 0);
  run(["--gate"], 1);
});

test("low disk wakes the gate, including a fractional threshold and exact boundary", (t) => {
  const { env, report, run } = fixture(t);
  env.T3_KIT_HEALTH_FREE_GB = "24.5";
  assert.deepEqual(report(["low-disk"]).findings[0], { code: "low-disk", freeGb: 24.5, minDiskGb: 25 });
  report(["low-disk"], ["--gate"]);
  assert.match(run([], 1), /low-disk/);
  run(["--gate"], 0);
  report([], ["--min-disk-gb", "24.5"]);
  delete env.T3_KIT_HEALTH_FREE_GB;
  assert.ok(report([], ["--min-disk-gb", "0"]).checks.disk.freeGb >= 0);
});

test("dead letters report only filenames and physical line counts, including a partial final line", (t) => {
  const { write, report, run } = fixture(t);
  const dir = ".local/state/t3-relay/";
  write(dir + "dead-letter.empty.ndjson", "");
  write(dir + "other.ndjson", privateMarker);
  report();
  const data = privateMarker.repeat(4000) + "\n" + privateMarker;
  const file = write(dir + "dead-letter.one.ndjson", data);
  write(dir + "dead-letter.two.ndjson", privateMarker + "\n");
  assert.deepEqual(report(["relay-dead-letters"]).findings[0].files, [
    { name: "dead-letter.one.ndjson", lines: 2 }, { name: "dead-letter.two.ndjson", lines: 1 },
  ]);
  run([], 1);
  assert.equal(fs.readFileSync(file, "utf8"), data);
});

test("check every relay label, distinguish stopped or failed from running", (t) => {
  const { env, write, report } = fixture(t);
  write("Library/LaunchAgents/demo.plist", "");
  write("Library/LaunchAgents/demo.t3-relay.plist", "");
  report(["relay-not-running"]);
  env.T3_KIT_HEALTH_RELAY_CMD = `echo ${privateMarker}; if [ "$1" = demo.t3-relay ]; then echo '  state = running'; else echo 'state = stopped'; fi`;
  report();
  write("Library/LaunchAgents/t3-relay.other.plist", "");
  assert.equal(report(["relay-not-running"]).findings[0].label, "t3-relay.other");
  env.T3_KIT_HEALTH_RELAY_CMD = "echo 'state = stopped'; echo '    state = running'";
  report(["relay-not-running", "relay-not-running"]);
});

test("expiry rules include exact warning and expiry boundaries for all three fields", (t) => {
  const { write, report } = fixture(t);
  const date = (age) => new Date(Date.parse(now) - age * 86_400_000).toISOString().slice(0, 10);
  const fields = (a, b, c) => write(config, JSON.stringify({
    boatKeyIssuedAt: date(a), t3TokenIssuedAt: date(b), t3ConnectGrantedAt: date(c), other: privateMarker,
  }));
  fields(334, 334, 22);
  report();
  fields(335, 335, 23);
  const warnings = report(Array(3).fill("credential-expiring")).findings;
  assert.deepEqual(warnings.map((f) => [f.key, f.daysRemaining]), [
    ["boatKeyIssuedAt", 30], ["t3TokenIssuedAt", 30], ["t3ConnectGrantedAt", 7],
  ]);
  fields(366, 365, 32);
  const expired = report(Array(3).fill("credential-expired")).findings;
  assert.deepEqual(expired.map((f) => f.daysRemaining), [-1, 0, -2]);
});

test("blank dates skip, malformed dates and invalid config fail without disclosing values", (t) => {
  const { write, run, report } = fixture(t);
  write(config, '{"boatKeyIssuedAt":"","t3TokenIssuedAt":"  "}');
  assert.equal(report().checks.expiry.status, "skipped");
  write(config, JSON.stringify({ boatKeyIssuedAt: privateMarker, t3ConnectGrantedAt: "2026-02-30" }));
  const invalid = report(["expiry-invalid-date", "expiry-invalid-date"]).findings;
  assert.deepEqual(invalid.map((f) => f.key), ["boatKeyIssuedAt", "t3ConnectGrantedAt"]);
  const file = write(config, "{" + privateMarker);
  report(["local-config-invalid"], ["--gate"]);
  run([], 1);
  assert.equal(fs.readFileSync(file, "utf8"), "{" + privateMarker);
});

test("real sync --check-only honors both paths and detects absent or changed workflow files without installing", (t) => {
  const { home, env, write, report } = fixture(t);
  delete env.T3_KIT_HEALTH_SYNC_CMD;
  report(["sync-check-failed"], ["--kit-dir", path.join(home, "missing")]);
  const bundle = 'workflow("parent", { version: 1 });\nworkflow("child", { version: 1 });\n';
  write("kit/workflows/example.ts", bundle);
  write("kit/versions.json", '{"repos":{}}');
  const args = ["--kit-dir", path.join(home, "kit")];
  assert.equal(report(["workflow-drift"], args).findings[0].status, "missing");
  assert.equal(fs.existsSync(path.join(home, ".t3")), false);
  const dest = write(".t3/workflows/example.ts", "older");
  assert.equal(report(["workflow-drift"], args).findings[0].status, "differs");
  assert.equal(fs.readFileSync(dest, "utf8"), "older");
  write(".t3/workflows/example.ts", bundle);
  assert.equal(report([], args).checks.syncDrift.workflows, 2);
});

test("only installed companions needing an update trigger drift, sync failures never look healthy", (t) => {
  const { env, report } = fixture(t);
  const repos = ["t3boat", "t3-relay", "t3-board"];
  const drift = repos.map((repo, i) => ({ repo, status: ["missing", "match", "not-installed"][i] }));
  env.T3_KIT_HEALTH_SYNC_CMD = emit({ ...healthySync, drift });
  report();
  env.T3_KIT_HEALTH_SYNC_CMD = emit({ ...healthySync, drift: repos.map((repo) => ({ repo, status: "needs-update" })) });
  assert.deepEqual(report(Array(3).fill("companion-drift")).findings.map((f) => f.repo), repos);
  env.T3_KIT_HEALTH_SYNC_CMD = emit({ ...healthySync, drift: [{ repo: "t3boat", status: "error", detail: privateMarker }] });
  assert.deepEqual(report(["companion-check-failed"]).findings, [{ code: "companion-check-failed", repo: "t3boat" }]);
  for (const cmd of [failure, "echo invalid", emit({}), emit({ ...healthySync, result: "error" })]) {
    env.T3_KIT_HEALTH_SYNC_CMD = cmd;
    report(["sync-check-failed"]);
  }
});

test("idle hosts report only the count and sandbox IDs, list errors wake the gate", (t) => {
  const { env, report } = fixture(t);
  env.T3_KIT_HEALTH_BOAT_CMD = emit({ sandboxes: [{ id: "vm-1", metadata: privateMarker }, "vm-2"] });
  assert.deepEqual(report(["stray-boat-sandboxes"]).findings[0], {
    code: "stray-boat-sandboxes", count: 2, ids: ["vm-1", "vm-2"],
  });
  for (const cmd of [failure, "echo invalid", emit({})]) {
    env.T3_KIT_HEALTH_BOAT_CMD = cmd;
    report(["boat-check-failed"], ["--gate"]);
  }
});

for (const status of ["running", "waiting", "paused"]) {
  test(`a ${status} workflow suppresses Boat entirely`, (t) => {
    const { home, env, report } = fixture(t);
    env.T3_KIT_HEALTH_WORKFLOW_CMD = `sh -c 'if [ "$2" = ${status} ]; then echo "[{}]"; else echo "[]"; fi' sh`;
    assert.equal(report([], ["--gate"]).checks.boatSandboxes.status, "skipped-active-workflow");
    assert.equal(fs.existsSync(path.join(home, "calls")), false);
  });
}

test("unknown workflow activity blocks Boat, explicit skip or missing launcher skips both", (t) => {
  const { home, env, report } = fixture(t);
  for (const cmd of [failure, "echo invalid", "sh -c 'echo {}' sh"]) {
    env.T3_KIT_HEALTH_WORKFLOW_CMD = cmd;
    report(["workflow-check-failed"], ["--gate"]);
  }
  assert.equal(report([], ["--skip-boat"]).checks.boatSandboxes.status, "skipped");
  delete env.T3_KIT_HEALTH_BOAT_CMD;
  assert.equal(report().checks.boatSandboxes.status, "skipped");
  assert.equal(fs.existsSync(path.join(home, "calls")), false);
});

test("active work suppresses only Boat findings, other problems still wake T3", (t) => {
  const { env, report } = fixture(t);
  env.T3_KIT_HEALTH_WORKFLOW_CMD = "sh -c 'echo \"[{}]\"' sh";
  env.T3_KIT_HEALTH_FREE_GB = "0";
  env.T3_KIT_HEALTH_SYNC_CMD = failure;
  const { checks } = report(["low-disk", "sync-check-failed"], ["--gate"]);
  assert.equal(checks.boatSandboxes.status, "skipped-active-workflow");
});

test("a hung subprocess becomes a finding within the fixture's 15-second budget", (t) => {
  const { env, report } = fixture(t);
  env.T3_KIT_HEALTH_SYNC_CMD = "exec sleep 30";
  report(["sync-check-failed"], ["--gate"]);
});

test("default probes use the CLI status filters and only the list launcher command", (t) => {
  const { env, write, report, calls } = fixture(t);
  delete env.T3_KIT_HEALTH_WORKFLOW_CMD;
  delete env.T3_KIT_HEALTH_BOAT_CMD;
  write("bin/t3", '#!/bin/sh\necho "$*" >> calls\necho "[]"\n');
  write("t3boat-run/run-mcp.sh", '#!/bin/sh\necho "$*" >> calls\necho \'{"sandboxes":[]}\'\n');
  report();
  assert.deepEqual(calls(), ["workflow list --status running --json", "workflow list --status waiting --json",
    "workflow list --status paused --json", "list"]);
});

test("help and invalid arguments exit before probing the host", (t) => {
  const { run, home } = fixture(t);
  assert.match(run(["--help"], 0), /Usage:/);
  for (const args of [["--bad"], ["--now", "2026-02-30"], ["--now", "yesterday"], ["--home", ""],
    ["--kit-dir"], ["extra"], ...["-1", "", "Infinity", "NaN"].map((n) => ["--min-disk-gb=" + n])]) {
    run(["--gate", ...args], 2);
  }
  assert.equal(fs.existsSync(path.join(home, "calls")), false);
});
