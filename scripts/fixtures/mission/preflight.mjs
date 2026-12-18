// Exercise canonical Mission blocks and actual SWARM policy helpers. No host reads or provider calls.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "mission-preflight-"));
process.env.HOME = root;
globalThis.Schema = new Proxy({}, { get: () => () => {} });
globalThis.T3 = {};
const read = file => fs.readFileSync(new URL("../../../workflows/" + file, import.meta.url), "utf8");
const source = read("run-swarm.ts").split("export default workflow(")[0];
const sha = "a".repeat(40);
const tip = "b".repeat(40);
const criterion = { id: "export", text: "Export a file", proof: "runtime" };
const card = {
  repo: "Example/App", project: "p1", missionId: "pilot-1", trunk: "lab/test",
  goal: "Export data", briefPath: "docs/Mission #1.md", briefSha: sha,
  deadlineAt: "2099-01-01T10:30:00-06:00", acceptanceCriteria: [criterion],
  maxWaves: 3, maxWorkers: 2, maxStages: 4, waveVmCreates: 3, waveVmMinutes: 60,
  maxVmCreates: 9, maxVmMinutes: 180, vmSize: "small",
};
const policy = "## Merge rules\n- who: swarm\n- deploy-on-merge: no\n- conditions: verified\n- verify: npm test";
const meta = { full_name: "example/app", default_branch: card.trunk };
const file = content => ({ type: "file", encoding: "base64", size: Buffer.byteLength(content), content: Buffer.from(content).toString("base64") });
let live = {};
let calls = 0;
const mock = async (cmd, args) => {
  calls++;
  if (cmd === "sqlite3") return JSON.stringify(live.projects ?? [{ project_id: "p1", title: "App", workspace_root: "/fixture" }]);
  if (cmd === "git") {
    assert.deepEqual(args, ["-C", "/fixture", "remote", "get-url", "origin"]);
    return live.origin ?? "git@github.com:example/app.git";
  }
  assert.equal(cmd, "gh");
  assert.equal(args[0], "api");
  const repo = "repos/" + card.repo;
  switch (args[1]) {
    case repo: return JSON.stringify({ ...meta, ...live.meta });
    case repo + "/git/ref/heads/lab/test": return live.tip ?? tip;
    case repo + "/contents/AGENTS.md?ref=" + tip: return live.policy ?? policy;
    case repo + "/contents/docs/Mission%20%231.md?ref=" + sha: return JSON.stringify(live.file ?? file("Brief"));
    default: throw new Error("Unexpected external command");
  }
};

try {
  const mod = path.join(root, "fixture.mts");
  fs.writeFileSync(mod, [
    source, read("shared/mission-state.ts"), read("shared/mission-preflight.ts"),
    "export { cardProblem, missionSetup, missionEnrollment }; export function setMock(fn) { runCmd = fn; }",
  ].join("\n"));
  const { cardProblem, missionSetup, missionEnrollment, setMock } = await import(pathToFileURL(mod).href);
  setMock(mock);
  await assert.rejects(missionSetup(card), /disabled/);
  fs.mkdirSync(path.dirname(missionEnrollment), { recursive: true });
  fs.writeFileSync(missionEnrollment, "");
  assert.equal(cardProblem(card, Date.now()), null);
  assert.equal(cardProblem({ ...card, maxWaves: 32, maxStages: 16, maxWorkers: 6, waveVmCreates: 50,
    maxVmCreates: 50, waveVmMinutes: 1440, maxVmMinutes: 1440 }, Date.now()), null);
  for (const change of [
    { repo: "../app" }, { repo: "./app" }, { missionId: "Pilot" }, { missionId: "x/y" }, { trunk: "lab?bad" },
    { briefSha: "abc" }, { briefPath: "../brief" }, { briefPath: "/brief" }, { briefPath: "a/../b" },
    { briefPath: "a\\b" }, { briefPath: "a//b" }, { goal: " " }, { project: " " },
    { deadlineAt: "2099-01-01" }, { deadlineAt: "2099-02-30T00:00:00Z" }, { deadlineAt: "2000-01-01T01:00Z" },
    { maxWaves: 0 }, { maxWaves: 33 }, { maxWaves: 1.5 }, { maxStages: 17 }, { maxWorkers: 7 },
    { maxVmCreates: 2 }, { maxVmMinutes: 59 }, { maxVmMinutes: Infinity }, { waveVmMinutes: 9 },
    { waveVmCreates: 51, maxVmCreates: 51 }, { waveVmMinutes: 1441, maxVmMinutes: 1441 },
    { acceptanceCriteria: [] }, { acceptanceCriteria: [criterion, criterion] },
  ]) assert(cardProblem({ ...card, ...change }, Date.now()), JSON.stringify(change));
  await assert.rejects(missionSetup({ ...card, briefSha: "main" }), /commit SHA/);
  assert.equal(calls, 0);
  assert.deepEqual(await missionSetup(card), { project: "p1", tip, policy, isolation: "", brief: "Brief" });

  for (const [override, error] of [
    [{ projects: [] }, /registered T3/], [{ origin: "https://github.com/example/other" }, /registered T3/],
    [{ meta: { default_branch: "main" } }, /default branch/], [{ meta: { full_name: "new/name" } }, /repository/],
    [{ tip: "short" }, /pin remote/], [{ policy: "" }, /merge rules/],
    [{ policy: policy.replace("swarm", "owner-only") }, /merge rules/],
    [{ policy: policy.replace("no", "yes") }, /merge rules/],
    [{ policy: policy + "\n- who: swarm" }, /merge rules/],
    [{ policy: policy.replace("npm test", "") }, /merge rules/],
    [{ policy: policy + "\n- upstream-repo: pingdotgg/t3code" }, /qa-isolation/],
    [{ meta: { parent: { full_name: "pingdotgg/t3code" } }, policy: policy + "\n- qa-isolation: T3CODE_HOME=~/.t3" }, /qa-isolation/],
    [{ file: [] }, /brief/], [{ file: file(" ") }, /brief/], [{ file: file("a".repeat(32001)) }, /brief/],
    [{ file: file("bad\0file") }, /brief/], [{ file: { ...file("truncated"), size: 200 } }, /brief/],
  ]) {
    live = override;
    await assert.rejects(missionSetup(card), error);
  }
  const isolation = "T3CODE_HOME=/tmp/t3-lab-qa PORT=3999 APP_ID=dev.t3.lab";
  live = { policy: policy + "\n- upstream-repo: pingdotgg/t3code\n- qa-isolation: " + isolation };
  assert.equal((await missionSetup(card)).isolation, isolation);
  console.log("PASS Mission card, host enrollment, project binding, pinned brief and SWARM policy");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
