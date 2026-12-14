// Run the real cleanup hook and issue helpers offline with in-memory T3 services and commands.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

let saved;
function* value(x) { return x; }
globalThis.Schema = new Proxy({}, { get: () => () => {} });
globalThis.Option = { isSome: (o) => o.value !== undefined };
globalThis.Effect = {
  gen: (fn) => fn(), fn: (fn) => fn,
  *tryPromise(opts) { return yield opts.try(); },
  *fail(error) { throw error; },
};
globalThis.T3 = {
  workflow: (_, options) => options,
  store: { entry(key) {
    assert.equal(key, "run-epic/vms/fixture");
    return {
      get: value({ value: saved }),
      *set(ids) { saved = ids; },
      delete: (function* () { saved = undefined; })(),
    };
  } },
};

async function cleanup(workflow) {
  const task = workflow.onEnd({}, { id: "fixture" });
  let next = task.next();
  while (!next.done) next = task.next(await next.value);
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kit-workflow-retries-"));
try {
  for (const name of ["run-epic", "run-swarm"]) {
    const file = path.join(dir, name + ".mts");
    const src = fs.readFileSync(new URL(`../../../workflows/${name}.ts`, import.meta.url), "utf8");
    const extra = name === "run-epic" ? ", gradeQa" : "";
    fs.writeFileSync(file, src + `\nexport { fileFollowUps${extra} }; export function mockCommand(fn) { runCmd = fn; }\n`);
    const { default: workflow, mockCommand, fileFollowUps, gradeQa } = await import(pathToFileURL(file).href);

    if (name === "run-epic") {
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
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
