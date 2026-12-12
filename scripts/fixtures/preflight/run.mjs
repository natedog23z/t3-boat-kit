#!/usr/bin/env node
// Runs scripts/preflight.mjs against every fixture directory here and compares the result with
// the fixture's expected.json. Exits 1 on any mismatch. Zero dependencies; Node >= 23.6.
//
//   node scripts/fixtures/preflight/run.mjs
//
// A fixture is a directory holding expected.json. Inputs map to flags by file name:
//   brief.md -> --brief, queue.json -> --queue, models.txt -> --models, tree.txt -> --tree,
//   AGENTS.md -> --agents (absent: --agents none),
//   protection*.json -> --protection each (none present: --protection unavailable),
//   running*.json -> --running each.
// expected.json: { row, result, exitCode, codes: [every finding code, any level], messageIncludes: [...],
//   effectiveWho?: the merge policy that applies, swarmAuthorized?: whether SWARM is authorized }.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.resolve(here, "../../preflight.mjs");

function argsFor(dir) {
  const has = (f) => fs.existsSync(path.join(dir, f));
  const p = (f) => path.join(dir, f);
  const files = fs.readdirSync(dir).sort();
  const args = ["--brief", p("brief.md"), "--queue", p("queue.json"), "--models", p("models.txt"), "--tree", p("tree.txt")];
  args.push("--agents", has("AGENTS.md") ? p("AGENTS.md") : "none");
  const protection = files.filter((f) => /^protection.*\.json$/.test(f));
  if (protection.length === 0) args.push("--protection", "unavailable");
  for (const f of protection) args.push("--protection", p(f));
  for (const f of files.filter((f) => /^running.*\.json$/.test(f))) args.push("--running", p(f));
  return [...args, "--json"];
}

const sameSet = (a, b) => a.length === b.length && [...a].sort().every((x, i) => x === [...b].sort()[i]);

const fixtures = fs
  .readdirSync(here, { withFileTypes: true })
  .filter((d) => d.isDirectory() && fs.existsSync(path.join(here, d.name, "expected.json")))
  .map((d) => d.name)
  .sort();

if (fixtures.length === 0) {
  console.error(`no fixtures found in ${here}`);
  process.exit(1);
}

let failed = 0;
for (const name of fixtures) {
  const dir = path.join(here, name);
  const expected = JSON.parse(fs.readFileSync(path.join(dir, "expected.json"), "utf8"));
  const run = spawnSync(process.execPath, [script, ...argsFor(dir)], { encoding: "utf8" });
  const problems = [];
  let out;
  try {
    out = JSON.parse(run.stdout);
  } catch {
    problems.push(`output is not JSON: ${run.stdout}${run.stderr}`);
  }
  if (out) {
    const codes = [...new Set((out.findings ?? []).map((f) => f.code))];
    const text = (out.findings ?? []).map((f) => f.message).join("\n");
    if (out.result !== expected.result) problems.push(`result ${out.result}, expected ${expected.result}`);
    if (run.status !== expected.exitCode) problems.push(`exit code ${run.status}, expected ${expected.exitCode}`);
    if (!sameSet(codes, expected.codes)) problems.push(`codes [${codes.join(", ")}], expected [${expected.codes.join(", ")}]`);
    for (const s of expected.messageIncludes ?? []) if (!text.includes(s)) problems.push(`no finding mentions ${JSON.stringify(s)}`);
    if (expected.effectiveWho !== undefined && out.mergeRules?.effectiveWho !== expected.effectiveWho) {
      problems.push(`effectiveWho ${out.mergeRules?.effectiveWho}, expected ${expected.effectiveWho}`);
    }
    if (expected.swarmAuthorized !== undefined && out.mergeRules?.swarmAuthorized !== expected.swarmAuthorized) {
      problems.push(`swarmAuthorized ${out.mergeRules?.swarmAuthorized}, expected ${expected.swarmAuthorized}`);
    }
    if (!/^STATUS \[[^\]]+\] /.test(out.status ?? "")) problems.push(`bad status line: ${out.status}`);
  }
  if (problems.length > 0) {
    failed++;
    console.log(`FAIL ${name}: ${problems.join("; ")}`);
    if (out) console.log(JSON.stringify(out, null, 2));
  } else {
    const detail = out.findings.map((f) => `${f.level.toUpperCase()} ${f.code}`).join(", ") || "no findings";
    console.log(`PASS ${name}: ${out.result} (exit ${run.status}; ${detail})`);
    console.log(`     ${out.status}`);
  }
}

console.log(`${fixtures.length - failed}/${fixtures.length} preflight fixtures passed`);
process.exit(failed === 0 ? 0 : 1);
