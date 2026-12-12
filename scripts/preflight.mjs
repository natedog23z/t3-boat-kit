#!/usr/bin/env node
// Epic preflight for t3-boat-kit parents. Zero dependencies; Node >= 23.6.
//
// The parent runs this as its first action, with inputs it captured from
// origin/<default> (see "Preflight" in grokbot/run-brief-template.md):
//
//   node scripts/preflight.mjs \
//     --brief brief.md            run brief; reads section 0, the Models and fallbackModel lines and the Preflight inputs block
//     --queue queue.json          the target repo's queue.json (optional `manager`: the single writer, a non-empty string)
//     --agents AGENTS.md          the target repo's AGENTS.md, or the literal `none` when the repo has none
//     --models models.txt         available models, one `provider/model` per line (or a JSON array of strings)
//     --protection <file>         branch protection / ruleset JSON for the default branch, or the literal `unavailable`;
//                                 repeatable (for example required_status_checks and rules/branches/<default>)
//     --tree tree.txt             `git ls-tree -r --name-only origin/<default>` output
//     [--running running.json]    optional, repeatable: JSON array of running epics [{"id", "allowlist", "migration"}]
//     [--json]                    print one JSON object instead of text
//
// Result levels, strictest wins: ok < warn < fix < block.
// Exit codes: 0 ok or warn, 1 block, 3 fix (fix the brief and run again), 2 usage or input error.
// Text output: one line per finding (`<LEVEL> <code>: <message>`), then `RESULT <level>`,
// then `STATUS [<epicId>] <phase>: preflight ...`, ready to post as the parent's STATUS line.

import fs from "node:fs";
import { normPath, entriesOverlap, coveredBy, extractMergeRulesBlock } from "./lib/allowlist.mjs";

const LEVELS = ["ok", "warn", "fix", "block"];
const EXIT = { ok: 0, warn: 0, block: 1, fix: 3 };
const MERGE_RULE_KEYS = [
  "who",
  "conditions",
  "deploy-on-merge",
  "docs-only-qa-exemption",
  "status-only-qa-exemption",
  // SWARM keys (docs/plans/swarm-mode-spec.md section 3); fork-only keys are optional on greenfield repos.
  "verify",
  "affected-verify",
  "verify-location",
  "upstream-repo",
  "upstream-branch",
  "mirror-branch",
  "lab-dirs",
  "qa-isolation",
  // Optional owner-pinned prep command run before `verify` on the Boat verifier (for example an install step).
  "prepare",
];
const MERGE_RULE_REQUIRED = ["who", "conditions", "deploy-on-merge"];
// Strictness order, strictest first: owner-only > manager-bot > parent > swarm.
const WHO_VALUES = ["owner-only", "manager-bot", "parent", "swarm"];
const VERIFY_LOCATIONS = ["boat", "local"];

class InputError extends Error {}

function checkNodeVersion() {
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (major < 23 || (major === 23 && minor < 6)) {
    throw new InputError(`Node >= 23.6 required (running ${process.versions.node})`);
  }
}

function parseArgs(argv) {
  const opts = { running: [], protection: [], json: false };
  const single = new Set(["brief", "queue", "agents", "models", "tree"]);
  const multi = new Set(["running", "protection"]);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--json") { opts.json = true; continue; }
    if (arg === "--help" || arg === "-h") { opts.help = true; continue; }
    const m = arg.match(/^--([a-z]+)(?:=(.*))?$/);
    if (!m || (!single.has(m[1]) && !multi.has(m[1]))) throw new InputError(`unknown argument: ${arg}`);
    const value = m[2] ?? argv[++i];
    if (value === undefined) throw new InputError(`--${m[1]} needs a value`);
    if (multi.has(m[1])) opts[m[1]].push(value);
    else opts[m[1]] = value;
  }
  if (!opts.help) {
    for (const key of [...single, "protection"]) {
      const v = opts[key];
      if (v === undefined || (Array.isArray(v) && v.length === 0)) throw new InputError(`missing --${key}`);
    }
  }
  return opts;
}

function readText(file, label) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch (err) {
    throw new InputError(`cannot read ${label} ${file}: ${err.code ?? err.message}`);
  }
}

function readJson(file, label) {
  const text = readText(file, label);
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new InputError(`${label} ${file} is not valid JSON: ${err.message}`);
  }
}

// ---------- brief ----------

const isPlaceholder = (v) => /[<>]/.test(v);

// Brief fields are bullet lines `- **<label>:** <value>`; values are backticked spans.
function parseBrief(text) {
  const fields = new Map();
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*-\s+\*\*([^*]+?):\*\*\s*(.*)$/);
    if (!m) continue;
    const label = m[1].trim();
    if (!fields.has(label)) fields.set(label, m[2]);
  }
  // The value is the leading run of comma-separated backticked entries; anything after it
  // (an explanatory note, even with backticks of its own) is ignored.
  const spans = (raw) => {
    const lead = (raw ?? "").match(/^\s*`[^`]*`(?:\s*,\s*`[^`]*`)*/);
    return lead ? [...lead[0].matchAll(/`([^`]*)`/g)].map((x) => x[1].trim()) : [];
  };
  const scalar = (label) => {
    const s = spans(fields.get(label))[0];
    return s === undefined || s === "" || isPlaceholder(s) ? undefined : s;
  };
  const list = (label) => {
    if (!fields.has(label)) return undefined;
    const values = spans(fields.get(label));
    if (values.length === 0 || values.some((v) => v === "" || isPlaceholder(v))) return undefined;
    if (values.length === 1 && values[0] === "none") return [];
    return values;
  };
  const modelsLabel = [...fields.keys()].find((k) => /^Models\b/.test(k));
  const models = [];
  let modelsIncomplete = !modelsLabel;
  if (modelsLabel) {
    for (const m of fields.get(modelsLabel).matchAll(/([A-Za-z]+)=`([^`]*)`/g)) {
      if (isPlaceholder(m[2]) || m[2].trim() === "") modelsIncomplete = true;
      else models.push({ role: m[1], model: normModel(m[2]) });
    }
    if (models.length === 0) modelsIncomplete = true;
  }
  const fallback = scalar("fallbackModel");
  if (fallback && fallback !== "none") models.push({ role: "fallbackModel", model: normModel(fallback) });
  const migration = scalar("migration");
  return {
    epicId: scalar("epicId"),
    branchPattern: scalar("branchPattern"),
    branches: list("branches"),
    allowlist: list("allowlist"),
    newPaths: list("newPaths"),
    migration: migration === undefined ? undefined : migration === "true" ? true : migration === "false" ? false : "invalid",
    models,
    modelsIncomplete,
  };
}

const normModel = (s) => s.trim().replace(/\s*\/\s*/g, "/");

// ---------- paths ----------

// normPath, entriesOverlap and coveredBy come from ./lib/allowlist.mjs (shared with refinery-land.mjs).

function makeTree(text) {
  const files = new Set(text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean));
  const isDir = (d) => {
    const prefix = d.endsWith("/") ? d : `${d}/`;
    for (const f of files) if (f.startsWith(prefix)) return true;
    return false;
  };
  return { exists: (p) => (p.endsWith("/") ? isDir(p) : files.has(p) || isDir(p)), isDir, files };
}

// An entry without a trailing "/" that names a directory on the default branch covers that directory.
const asDirIfTreeSaysSo = (p, tree) => (!p.endsWith("/") && !tree.files.has(p) && tree.isDir(p) ? `${p}/` : p);

// ---------- merge rules ----------

// Parses "## Merge rules" with the shared extractMergeRulesBlock and adds findings.
// Returns { who, effectiveWho, swarmAuthorized }: who is the declared value, or null when the
// section is missing; effectiveWho is "owner-only" whenever the section is invalid in any way
// (fenced or repeated heading, duplicate, unknown, missing or malformed key lines, bad who value),
// so a defective section never authorizes SWARM or any looser policy.
function checkMergeRules(text, addFinding) {
  // Every merge-rules-* or swarm-* finding makes the section invalid: none of them may authorize SWARM.
  let flagged = false;
  const add = (level, code, message) => {
    if (code.startsWith("merge-rules-") || code.startsWith("swarm-")) flagged = true;
    addFinding(level, code, message);
  };
  const result = (who, invalid) => {
    const effectiveWho = invalid || who === null || !WHO_VALUES.includes(who) ? "owner-only" : who;
    return { who, effectiveWho, swarmAuthorized: effectiveWho === "swarm" };
  };
  if (text === null) {
    add("warn", "merge-rules-missing", "target repo has no AGENTS.md; owner-only applies");
    return result(null, true);
  }
  const rules = extractMergeRulesBlock(text);
  const inside = rules.fencedHeadingLines;
  const outside = rules.headingLines;
  if (inside.length > 0) {
    add("warn", "merge-rules-in-fence", `AGENTS.md has "## Merge rules" inside a code fence (line ${inside.join(", ")}); paste it without the fence. The strictest reading (owner-only) applies`);
  }
  if (outside.length > 1) {
    add("warn", "merge-rules-duplicate", `AGENTS.md has ${outside.length} "## Merge rules" headings (lines ${outside.join(", ")}); keep one. The strictest reading applies`);
  }
  if (!rules.found) {
    if (inside.length === 0) add("warn", "merge-rules-missing", 'AGENTS.md has no "## Merge rules" section; owner-only applies');
    return result(null, true);
  }
  let invalid = inside.length > 0 || outside.length > 1 || rules.malformedLines.length > 0;
  for (const key of rules.duplicateKeys ?? []) {
    invalid = true;
    add("warn", "merge-rules-duplicate-key", `AGENTS.md "## Merge rules" has more than one "${key}" line; keep one. The strictest reading (owner-only) applies`);
  }
  for (const line of rules.malformedLines) {
    add("warn", "merge-rules-malformed-line", `AGENTS.md line ${line} in "## Merge rules" is not "- key: value"; the strictest reading applies`);
  }
  const keys = new Map();
  for (const [key, value] of Object.entries(rules.keys)) {
    if (!MERGE_RULE_KEYS.includes(key)) {
      invalid = true;
      add("warn", "merge-rules-unknown-key", `AGENTS.md "## Merge rules" has unknown key "${key}"; known keys: ${MERGE_RULE_KEYS.join(", ")}. The strictest reading applies`);
      continue;
    }
    keys.set(key, value);
  }
  for (const key of MERGE_RULE_REQUIRED) {
    if (!keys.has(key)) {
      invalid = true;
      add("warn", "merge-rules-missing-key", `AGENTS.md "## Merge rules" has no "${key}" line; the strictest reading applies`);
    } else if (!keys.get(key).trim()) {
      invalid = true;
      add("warn", "merge-rules-bad-value", `AGENTS.md "## Merge rules" "${key}" is empty; the strictest reading applies`);
    }
  }
  const who = keys.get("who") || null;
  if (who !== null && !WHO_VALUES.includes(who)) {
    invalid = true;
    add("warn", "merge-rules-bad-value", `AGENTS.md "## Merge rules" who is "${who}", not one of ${WHO_VALUES.join(" | ")}; owner-only applies`);
  }
  const deploy = keys.get("deploy-on-merge");
  if (deploy !== undefined && !["yes", "no"].includes(deploy)) {
    add("warn", "merge-rules-bad-value", `AGENTS.md "## Merge rules" deploy-on-merge is "${deploy}", not yes | no; treat merging as deploying`);
  }
  const verifyLocation = keys.get("verify-location");
  if (verifyLocation !== undefined && !VERIFY_LOCATIONS.includes(verifyLocation)) {
    add("warn", "merge-rules-bad-value", `AGENTS.md "## Merge rules" verify-location is "${verifyLocation}", not ${VERIFY_LOCATIONS.join(" | ")}; verification runs on a Boat VM`);
  }
  if (who === "swarm") {
    if (deploy !== "no") {
      add("block", "swarm-deploy-on-merge", `SWARM mode requires deploy-on-merge: no; AGENTS.md ${deploy === undefined ? "has no deploy-on-merge line" : `says "${deploy}"`}`);
    }
    if (!keys.get("verify")) {
      add("block", "swarm-verify-missing", "SWARM mode requires a pinned verify command in AGENTS.md ## Merge rules");
    }
  }
  // Only a single, clean section can opt into SWARM (or any policy looser than owner-only).
  if (flagged) invalid = true;
  if (who === "swarm" && invalid) {
    add("warn", "swarm-not-authorized", 'AGENTS.md "## Merge rules" declares who: swarm but the section is invalid; owner-only applies and SWARM is not authorized');
  }
  return result(who, invalid);
}

// ---------- branch protection ----------

// Returns { state: "unavailable" | "known", contexts: [] , note }.
function readProtection(arg) {
  if (arg === "unavailable") return { state: "unavailable", note: "passed as unavailable" };
  let text;
  try {
    text = fs.readFileSync(arg, "utf8").trim();
  } catch (err) {
    throw new InputError(`cannot read --protection ${arg}: ${err.code ?? err.message}`);
  }
  if (text === "" || text === "unavailable") return { state: "unavailable", note: `${arg} is ${text === "" ? "empty" : "unavailable"}` };
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return { state: "unavailable", note: `${arg} is not JSON` };
  }
  const contexts = [];
  const fromChecks = (obj) => {
    for (const c of obj?.contexts ?? []) if (typeof c === "string") contexts.push(c);
    for (const c of obj?.checks ?? []) if (typeof c?.context === "string") contexts.push(c.context);
  };
  if (Array.isArray(data)) {
    // GET repos/<o>/<r>/rules/branches/<branch>: an array of active rules.
    for (const rule of data) {
      if (rule?.type !== "required_status_checks") continue;
      for (const c of rule?.parameters?.required_status_checks ?? []) if (typeof c?.context === "string") contexts.push(c.context);
    }
    return { state: "known", contexts };
  }
  if (data && typeof data === "object") {
    if (Array.isArray(data.contexts) || Array.isArray(data.checks)) {
      fromChecks(data);
      return { state: "known", contexts };
    }
    if (data.required_status_checks !== undefined) {
      fromChecks(data.required_status_checks);
      return { state: "known", contexts };
    }
    if (typeof data.message === "string") {
      if (/not protected|not enabled/i.test(data.message)) return { state: "known", contexts };
      return { state: "unavailable", note: `${arg}: ${data.message}` };
    }
  }
  return { state: "unavailable", note: `${arg} has no status-check data` };
}

// ---------- main checks ----------

function runPreflight(opts) {
  const findings = [];
  const add = (level, code, message) => findings.push({ level, code, message });

  const brief = parseBrief(readText(opts.brief, "--brief"));
  const queue = readJson(opts.queue, "--queue");
  if (!queue || !Array.isArray(queue.items)) throw new InputError(`--queue ${opts.queue} has no items array`);
  // Optional single-writer field: absent means the repo's usual manager; present must name one.
  if ("manager" in queue && (typeof queue.manager !== "string" || queue.manager.trim() === "")) {
    add("fix", "queue-manager-invalid", `queue.json manager is ${JSON.stringify(queue.manager)}; it must be a non-empty string naming the single writer (for example "grok" or "claude"), or be left out`);
  }
  const tree = makeTree(readText(opts.tree, "--tree"));
  const agentsText = opts.agents === "none" ? null : readText(opts.agents, "--agents");
  const modelsText = readText(opts.models, "--models").trim();
  let available;
  if (modelsText.startsWith("[")) {
    const arr = readJson(opts.models, "--models");
    available = arr.filter((x) => typeof x === "string").map(normModel);
  } else {
    available = modelsText.split(/\r?\n/).map((l) => l.replace(/#.*/, "").trim()).filter(Boolean).map(normModel);
  }

  // Brief completeness: the parent fills these in and runs again.
  const missing = [];
  if (!brief.epicId) missing.push("epicId");
  if (!brief.branchPattern) missing.push("branchPattern");
  if (!brief.branches || brief.branches.length === 0) missing.push("branches");
  if (!brief.allowlist || brief.allowlist.length === 0) missing.push("allowlist");
  if (!brief.newPaths) missing.push("newPaths");
  if (brief.migration === undefined || brief.migration === "invalid") missing.push("migration");
  if (brief.modelsIncomplete) missing.push("Models");
  if (missing.length > 0) add("fix", "brief-incomplete", `brief is missing or has placeholders in: ${missing.join(", ")}; fill them in and run again`);

  const epicId = brief.epicId ?? "<epic-id>";
  const ownItem = queue.items.find((it) => it?.id === brief.epicId);
  const myMigration = brief.migration === true || ownItem?.migration === true;
  const myAllowlist = (brief.allowlist ?? []).map(normPath).map((p) => asDirIfTreeSaysSo(p, tree));
  const newPaths = (brief.newPaths ?? []).map(normPath);

  // Running epics: in-flight queue items plus any --running files, merged by id.
  const running = new Map();
  const addRunning = (id, allowlist, migration, source) => {
    if (!id || id === brief.epicId) return;
    const cur = running.get(id) ?? { id, allowlist: [], migration: false, sources: [] };
    cur.allowlist.push(...(Array.isArray(allowlist) ? allowlist : []).map(normPath).map((p) => asDirIfTreeSaysSo(p, tree)));
    cur.migration = cur.migration || migration === true;
    cur.sources.push(source);
    running.set(id, cur);
  };
  for (const it of queue.items) {
    if (it?.status === "running" || it?.status === "blocked") addRunning(it.id, it.allowlist, it.migration, "queue.json");
  }
  for (const file of opts.running) {
    const arr = readJson(file, "--running");
    if (!Array.isArray(arr)) throw new InputError(`--running ${file} must be a JSON array`);
    for (const e of arr) addRunning(e?.id, e?.allowlist, e?.migration, file);
  }

  // 1. Allowlist overlap with a running epic: block, naming the epic and the files.
  for (const other of running.values()) {
    const pairs = [];
    for (const mine of myAllowlist) {
      for (const theirs of other.allowlist) {
        if (entriesOverlap(mine, theirs)) pairs.push(mine === theirs ? mine : `${mine} ~ ${theirs}`);
      }
    }
    if (pairs.length > 0) {
      add("block", "allowlist-overlap", `allowlist overlaps running epic ${other.id}: ${[...new Set(pairs)].join(", ")}`);
    }
  }

  // 2. Second migration in flight: block.
  if (myMigration) {
    const others = [...running.values()].filter((r) => r.migration).map((r) => r.id);
    if (others.length > 0) add("block", "second-migration", `this epic is a migration and migration epic ${others.join(", ")} is already in flight`);
  }

  // 3. Unavailable model: block.
  const availableSet = new Set(available);
  for (const { role, model } of brief.models) {
    if (!availableSet.has(model)) add("block", "model-unavailable", `${role} model ${model} is not in the available model list`);
  }

  // 4. Allowlist path missing on the default branch and not marked new: fix and carry on.
  const absent = (brief.allowlist ?? []).map(normPath).filter((p) => !tree.exists(p) && !coveredBy(p, newPaths));
  if (absent.length > 0) {
    add("fix", "allowlist-path-missing", `allowlist paths not on the default branch and not in newPaths: ${absent.join(", ")}; correct them or list them in newPaths`);
  }

  // 5. Branch names against branchPattern: fix and carry on.
  if (brief.branchPattern) {
    let re;
    try {
      re = new RegExp(brief.branchPattern);
    } catch (err) {
      add("fix", "branch-pattern-invalid", `branchPattern is not a valid regular expression: ${err.message}`);
    }
    if (re) {
      const bad = (brief.branches ?? []).filter((b) => !re.test(b));
      if (bad.length > 0) add("fix", "branch-pattern", `branch names break branchPattern ${brief.branchPattern}: ${bad.join(", ")}; rename them`);
    }
  }

  // 6. Merge rules shape: warning, strictest reading applies.
  const mergeRules = checkMergeRules(agentsText, add);

  // 7. CI required on the default branch: warning; unavailable data is a separate warning.
  // SWARM repos publish without PRs and gate on the pinned verify command, not GitHub CI, so
  // neither warning applies to who: swarm.
  const prot = opts.protection.map(readProtection);
  const required = [...new Set(prot.filter((p) => p.state === "known").flatMap((p) => p.contexts))];
  if (required.length === 0 && !mergeRules.swarmAuthorized) {
    const unavailable = prot.filter((p) => p.state === "unavailable");
    if (unavailable.length > 0) {
      add("warn", "protection-unavailable", `branch-protection data unavailable (${unavailable.map((p) => p.note).join("; ")}); cannot tell whether CI is a required check`);
    } else {
      add("warn", "ci-not-required", "no required status check on the default branch: CI is not a required check");
    }
  }

  const result = findings.reduce((acc, f) => (LEVELS.indexOf(f.level) > LEVELS.indexOf(acc) ? f.level : acc), "ok");
  const codes = [...new Set(findings.filter((f) => f.level === result).map((f) => f.code))];
  let status;
  if (result === "ok") status = `STATUS [${epicId}] setup: preflight ok`;
  else if (result === "warn") status = `STATUS [${epicId}] setup: preflight ok with warnings: ${codes.join(", ")}`;
  else if (result === "fix") status = `STATUS [${epicId}] setup: preflight fix-and-continue: ${codes.join(", ")}`;
  else {
    const detail = findings.filter((f) => f.level === "block").map((f) => `${f.code} (${f.message})`).join("; ");
    status = `STATUS [${epicId}] blocked: preflight ${detail}; needs owner decision`;
  }
  return {
    result,
    exitCode: EXIT[result],
    findings,
    status,
    requiredChecks: required,
    mergeRules: { who: mergeRules.who, effectiveWho: mergeRules.effectiveWho, swarmAuthorized: mergeRules.swarmAuthorized },
  };
}

function main() {
  let opts;
  try {
    checkNodeVersion();
    opts = parseArgs(process.argv.slice(2));
    if (opts.help) {
      const src = fs.readFileSync(new URL(import.meta.url), "utf8").split("\n");
      console.log(src.slice(1, src.findIndex((l) => l.startsWith("import "))).map((l) => l.replace(/^\/\/ ?/, "")).join("\n").trim());
      return 0;
    }
    const out = runPreflight(opts);
    if (opts.json) {
      console.log(JSON.stringify(out, null, 2));
    } else {
      for (const f of out.findings) console.log(`${f.level.toUpperCase()} ${f.code}: ${f.message}`);
      console.log(`RESULT ${out.result}`);
      console.log(out.status);
    }
    return out.exitCode;
  } catch (err) {
    if (!(err instanceof InputError)) throw err;
    if (opts?.json) console.log(JSON.stringify({ result: "error", exitCode: 2, error: err.message }, null, 2));
    else console.error(`ERROR ${err.message}`);
    return 2;
  }
}

process.exitCode = main();
