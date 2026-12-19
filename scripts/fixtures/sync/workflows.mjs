// Run workflow helpers offline with in-memory T3 services and commands.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { extractMergeRulesBlock, PROTECTED_PATHS } from "../../lib/allowlist.mjs";

let saved;
function* value(x) { return x; }
globalThis.Schema = new Proxy({}, { get: () => () => {} });
globalThis.Option = { isSome: (o) => o.value !== undefined };
globalThis.Effect = {
  gen: (fn) => fn(), fn: (fn) => fn,
  *tryPromise(opts) { return yield opts.try(); },
  *fail(error) { throw error; },
};
globalThis.Schedule = { exponential: (delay) => delay };
globalThis.T3 = {
  workflow: (_, options, body) => ({ ...options, body }),
  title: value, tags: value, subject: value,
  *step(name) { return yield { name }; },
  *agent(name, options) { return yield { name, ...options }; },
  within(key, options, body) {
    assert.equal(key, "repo-trunk:example/app:main");
    assert.equal(options.limit, 1);
    return body;
  },
  store: { entry(key) {
    assert.equal(key, "run-epic/vms/fixture");
    return {
      get: value({ value: saved }),
      *set(ids) { saved = ids; },
      delete: (function* () { saved = undefined; })(),
    };
  } },
};

function checkEpicPlanning(workflow) {
  assert.equal(workflow.version, 6);
  const original = {
    summary: "first", planMarkdown: "Original markdown", touchesUi: true, requiredChecks: ["check-original"],
    slices: [{ name: "original", goal: "fixture", allowlist: ["original.ts"], acceptanceCriteria: ["works"] }],
  };
  const revised = {
    ...original, planMarkdown: "Revised markdown", touchesUi: false, requiredChecks: ["check-revised"],
    slices: [{ ...original.slices[0], allowlist: ["revised.ts"] }], changesFromReview: "Update files",
  };
  const finding = { severity: "non-blocker", title: "Missing file", detail: "Update files" };
  for (const findings of [[], [finding]]) {
    const task = workflow.body({ repo: "Example/App", slug: "demo", title: "Demo", goal: "Fixture" }, { id: "fixture" });
    const advance = (name, result) => {
      const next = task.next(result);
      assert.equal(next.value.name, name);
      return next.value;
    };
    advance("preflight");
    advance("pin-base", { project: "fixture", baseBranch: "main" });
    advance("plan-v1", { baseSha: "a".repeat(40), effectiveMode: "safe", agentsWho: "owner-only" });
    const review = advance("plan-review", { value: original, thread: "planner" });
    for (const field of [original.planMarkdown, '"touchesUi": true', "check-original", "original.ts"]) {
      assert(review.brief.includes(field), field);
    }
    const response = { value: { findings, summary: "Reviewed" } };
    if (findings.length) {
      const revision = advance("plan-v2", response);
      assert.equal(revision.thread, "planner");
      assert(revision.brief.includes(finding.title));
    }
    const selected = findings.length ? revised : original;
    const build = advance("build", findings.length ? { value: revised } : response);
    assert(build.brief.includes(selected.planMarkdown));
    assert(build.brief.includes("## Required checks\n" + selected.requiredChecks[0]));
    const qa = advance("qa-r1", { value: { headSha: "b".repeat(40), sandboxIds: [], touchesUi: false } });
    assert(qa.brief.includes(selected.planMarkdown));
    assert.equal(qa.brief.includes("run real browser QA"), selected.touchesUi);
  }
  console.log("ok  run-epic builds and tests the original plan on clean review and revises only on findings");
}

async function cleanup(workflow) {
  const task = workflow.onEnd({}, { id: "fixture" });
  let next = task.next();
  while (!next.done) next = task.next(await next.value);
}

function checkPolicy(name, workflow) {
  const base = "## Merge rules\n- who: parent\n- conditions: CI\n- deploy-on-merge: no\n";
  const legacy = base.replace("parent", "manager-bot") + "- docs-only-qa-exemption: yes\n- status-only-qa-exemption: no\n";
  for (const [text, error, who = "owner-only"] of [
    [null, /missing required/],
    [base, null, "parent"],
    [legacy, null, "manager-bot"],
    [base.replace("parent", "swarm"), null],
    [base + "- verify-location: boat", null, "parent"],
    [(base + "- verify-location: local  ").replaceAll("\n", "\r\n"), null, "parent"],
    [base + "- verify-location: remote", /verify-location/],
    [base + "- verify-location:", /verify-location/],
    [base + "- WHO: owner-only", /duplicate keys/],
    [base + "- future: yes", /unknown keys/],
    [base + "prose", /not "- key: value"/],
    [base + base, /headings/],
    ["~~~md\n" + base + "~~~\n" + base, /inside a code fence/],
    ["```\n" + base + "```", /inside a code fence/],
  ]) {
    const rules = workflow.extractMergeRulesBlock(text);
    assert.deepEqual(rules, extractMergeRulesBlock(text), name);
    const problems = workflow.mergeRulesProblems(rules, "epic");
    if (error) assert.match(problems.join(), error);
    else assert.deepEqual(problems, []);
    if (name === "run-epic") assert.equal(workflow.parseMergeRulesWho(text), who);
    const swarm = text === null ? null : text.replace("- who: parent", "- who: swarm") + "\n- verify: npm test";
    const swarmRules = workflow.extractMergeRulesBlock(swarm);
    assert.deepEqual(swarmRules, extractMergeRulesBlock(swarm));
    const swarmProblems = workflow.mergeRulesProblems(swarmRules);
    if (error) assert.match(swarmProblems.join(), error);
    else assert.deepEqual(swarmProblems, []);
  }
  assert.match(workflow.mergeRulesProblems(extractMergeRulesBlock(base)).join(), /missing required keys: verify/);
  if (name === "run-swarm") {
    assert.deepEqual(workflow.PROTECTED_RULES, PROTECTED_PATHS);
    for (const [entry, touched, planned] of [
      [".github", false, true], [".GitHub/", true, true], [".github/workflows/a.yml", true, true],
      [".github-other", false, false], ["AGENTS.md/", false, true], ["src/AGENTS.md", false, false],
    ]) {
      assert.equal(PROTECTED_PATHS.some(({ re }) => re.test(entry)), touched, entry);
      assert.equal(workflow.isProtectedPath(entry), planned, entry);
    }
  }
  console.log(`ok  ${name} policy parity`);
}

async function checkQueue(dir) {
  const steps = [];
  globalThis.T3 = {
    workflow: (_, options, body) => body,
    title: value, tags: value, stop: (reason) => value({ stopped: reason }),
    step(name, opts, task) {
      assert.equal(name, "commit-queue");
      assert.deepEqual(opts.retry, { times: 2, schedule: "2 seconds" });
      steps.push(name);
      return task;
    },
  };
  const file = path.join(dir, "save-queue.mts");
  const src = fs.readFileSync(new URL("../../../workflows/save-queue.ts", import.meta.url), "utf8");
  fs.writeFileSync(file, src + "\nexport function mockGitHub(fn) { ghJson = fn; }\n");
  const { default: save, mockGitHub } = await import(pathToFileURL(file).href);
  const live = "a".repeat(40);
  const writes = [];
  mockGitHub(async (method, route, body) => {
    if (method === "PUT") {
      writes.push(body);
      return { commit: { sha: "b".repeat(40) } };
    }
    if (route.includes("/git/ref/")) return { object: { sha: live } };
    return { sha: live };
  });
  async function run(queueJson, expectedQueueBlobSha = live) {
    const task = save({ repo: "example/app", queueJson, expectedQueueBlobSha }, { id: "fixture" });
    let next = task.next();
    while (!next.done) next = task.next(await next.value);
    return next.value;
  }
  assert.equal((await run("{")).stopped, "Invalid queue JSON");
  assert.equal((await run("null")).stopped, "queueJson must contain an items array");
  assert.match((await run('{"items":[]}', "bad")).stopped, /^Invalid expectedQueueBlobSha/);
  assert.equal(steps.length, 0);
  await assert.rejects(run('{"items":[],"manager":" "}'), /manager must be a non-empty string/);
  assert.equal(steps.length, 1);
  const queue = { items: [{}], manager: "claude", extra: true };
  assert.match((await run(JSON.stringify(queue), null)).stopped, /stale-queue-blob/);
  assert.equal(writes.length, 0);
  const saved = await run(JSON.stringify(queue));
  assert.equal(saved.itemCount, 1);
  assert.equal(saved.manager, queue.manager);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].sha, live);
  assert.equal(Buffer.from(writes[0].content, "base64").toString(), JSON.stringify(queue, null, 2) + "\n");
  console.log("ok  save-queue preserves validation, retry boundary, CAS and pretty JSON");
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kit-workflow-retries-"));
process.env.HOME = dir; // Keep local Mission enrollment out of offline workflow registration.
try {
  for (const name of ["run-epic", "run-swarm", "sync-upstream"]) {
    const file = path.join(dir, name + ".mts");
    const src = fs.readFileSync(new URL(`../../../workflows/${name}.ts`, import.meta.url), "utf8");
    const extra = {
      "run-epic": "fileFollowUps, gradeQa, parseMergeRulesWho",
      "run-swarm": "fileFollowUps, PROTECTED_RULES, isProtectedPath",
      "sync-upstream": "",
    }[name];
    fs.writeFileSync(file, src + `\nexport { extractMergeRulesBlock, mergeRulesProblems, ${extra} }; export function mockCommand(fn) { runCmd = fn; }\n`);
    const mod = await import(pathToFileURL(file).href);
    checkPolicy(name, mod);
    if (name === "sync-upstream") continue;
    const { default: workflow, mockCommand, fileFollowUps, gradeQa } = mod;

    if (name === "run-epic") {
      checkEpicPlanning(workflow);
      const head = "AbC".padEnd(40, "0");
      const finding = { title: "broken", severity: "major", files: [] };
      const qa = (over) => ({ verdict: "pass", headSha: head.toLowerCase(), browserQaRan: true, blockers: [], majors: [], ...over });
      assert.deepEqual(gradeQa(qa({}), head, true), { passed: true, gap: null });
      assert.deepEqual(gradeQa(qa({ headSha: ` ${head.toUpperCase()} `, browserQaRan: false }), head, false), { passed: true, gap: null });
      assert.deepEqual(gradeQa(qa({ blockers: [finding] }), head, false), { passed: false, gap: null });
      assert.deepEqual(gradeQa(qa({ majors: [finding] }), head, false), { passed: false, gap: null });
      for (const headSha of ["b".repeat(40), head.slice(0, 12), ""]) {
        assert.match(gradeQa(qa({ headSha }), head, false).gap, /expected exact/);
        assert.equal(gradeQa(qa({ headSha }), head, false).passed, false);
      }
      assert.deepEqual(gradeQa(qa({ browserQaRan: false }), head, true), { passed: false, gap: "required browser QA did not run (touchesUi)" });
      assert.match(gradeQa(qa({ verdict: "fail" }), head, false).gap, /zero blockers/);
      assert.equal(gradeQa(qa({ verdict: "fail", majors: [finding] }), head, false).gap, null);
      console.log("ok  run-epic QA gate rejects findings and protocol gaps despite a pass verdict");

      const errors = {
        missing: "sandbox sb-1 not found", gone: "sandbox does not exist", absent: "no such sandbox",
        http: "404 sandbox", timeout: "timeout: sandbox not found", network: "network: 404 sandbox",
        dns: "DNS: no such sandbox", generic: "not found", killed: "sandbox not found",
      };
      saved = [...Object.keys(errors), "ok"];
      mockCommand(async (cmd, args) => {
        assert.equal(cmd, "boat");
        const id = args.at(-1);
        if (errors[id]) throw { code: 1, stderr: errors[id], killed: id === "killed" };
      });
      await assert.rejects(cleanup(workflow), /run-epic fixture.*run-epic\/vms\/fixture.*timeout:.*generic: not found/);
      assert.deepEqual(saved, ["timeout", "network", "dns", "generic", "killed"]);
      const retried = [];
      mockCommand(async (_, args) => retried.push(args.at(-1)));
      await cleanup(workflow);
      assert.deepEqual(retried, ["timeout", "network", "dns", "generic", "killed"]);
      assert.equal(saved, undefined);
      await cleanup(workflow);
      assert.equal(retried.length, 5);
      console.log("ok  run-epic cleanup retains and retries only unresolved IDs");
    }

    const tag = name === "run-epic" ? "epic-demo" : "wave-demo";
    const findings = ["First", " first ", "Second"].map((title) => ({ title, severity: "minor", files: [] }));
    const fileIssues = () => fileFollowUps("example/app", tag, findings, "fixture", 20_000);
    const issues = [{ title: `[${tag}] follow-up (minor): First`, url: "url-1" }];
    let listFails = true;
    let loseResponse = false;
    mockCommand(async (cmd, args) => {
      assert.equal(cmd, "gh");
      if (args[1] === "list") {
        assert.deepEqual(args, ["issue", "list", "--repo", "example/app", "--state", "all",
          "--search", `"[${tag}]" in:title`, "--json", "title,url", "--limit", "200"]);
        if (listFails) throw new Error("list failed");
        return JSON.stringify(issues);
      }
      assert.equal(args[1], "create");
      issues.push({ title: args[args.indexOf("--title") + 1], url: "url-2" });
      if (loseResponse) throw new Error("lost create response");
      return "url-2";
    });
    await assert.rejects(fileIssues(), /list failed/);
    assert.equal(issues.length, 1);
    listFails = false;
    assert.deepEqual(await fileIssues(), ["url-1", "url-2"]);
    assert.deepEqual(await fileIssues(), ["url-1", "url-2"]);
    assert.equal(issues.length, 2);
    assert.equal(issues[1].title, `[${tag}] follow-up (minor): Second`);
    issues.pop();
    loseResponse = true;
    await assert.rejects(fileIssues(), /lost create response/);
    assert.deepEqual(await fileIssues(), ["url-1", "url-2"]);
    assert.equal(issues.length, 2);
    console.log(`ok  ${name} fails closed on lookup and preserves existing URLs across retries`);
  }
  await checkQueue(dir);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
