// run-epic (v6): one epic, end to end, as a T3 workflow.
//
// Plan v1 (planner) -> plan review (reviewer) -> revise only on findings -> build on Boat or a local
// worktree + Draft PR (builder) -> independent QA, max 3 rounds with a prior-findings checklist and
// browser QA when the plan touches UI (qa) -> follow-up GitHub issues -> mark ready -> CI wait ->
// SAFE handoff, or YOLO check-behind / update-branch / pinned squash-merge. onEnd retains failed
// Boat VM deletions for retry. v4: everything after preflight runs inside the per-repo+trunk `within`
// lock (`repo-trunk:<owner/repo>:<base>`, limit 1) shared with run-swarm and sync-upstream. v5: QA
// passes only with zero blockers/majors and no protocol gap (exact head SHA, required browser QA),
// and YOLO stops if the PR head moved after QA.
//
// Models come from ~/.config/t3-workflow/local.json (optional; see resolveModels below) and fall
// back to the "multi-model" profile. Installed by scripts/sync.mjs in the workflow directory where
// T3 hot-reloads it. Only node:* imports; T3, Effect, Schema, Option and Schedule are T3 globals.

import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const { workflow, step, agent, within, pullRequests, title, tags, subject, stop, store } = T3;

const MAX_QA_ROUNDS = 3;
const DEFAULT_CODEX_QA_MODEL_ID = "gpt-6.3-astra";

// ---------- Models ----------

interface ModelSelection {
  instanceId: string;
  model: string;
  options: Array<{ id: string; value: string }>;
}

interface ModelSet {
  planner: ModelSelection;
  builder: ModelSelection;
  qa: ModelSelection;
}

type ModelProfile = "multi-model" | "claude-codex" | "claude-only";

const neon = (modelId = "gemini-4-neon"): ModelSelection => ({
  instanceId: "antigravity",
  model: modelId,
  options: [{ id: "thought_level", value: "medium" }],
});

const claude = (effort: "medium" | "high"): ModelSelection => ({
  instanceId: "claudeAgent",
  model: "claude-opus-5-5",
  options: [{ id: "effort", value: effort }],
});

const codex = (modelId: string): ModelSelection => ({
  instanceId: "codex",
  model: modelId,
  options: [{ id: "reasoningEffort", value: "medium" }],
});

function resolveQaOverride(modelId: string): ModelSelection {
  if (modelId.startsWith("gemini-")) return neon(modelId);
  if (modelId.startsWith("claude-")) return { ...claude("high"), model: modelId };
  return codex(modelId);
}

const MODEL_PROFILES: Record<ModelProfile, ModelSet> = {
  "multi-model": {
    planner: neon(),
    builder: claude("high"),
    qa: neon(),
  },
  "claude-codex": {
    planner: claude("medium"),
    builder: claude("high"),
    qa: codex(DEFAULT_CODEX_QA_MODEL_ID),
  },
  "claude-only": {
    planner: claude("medium"),
    builder: claude("high"),
    qa: claude("high"),
  },
};

function asModelSelection(raw: unknown): ModelSelection | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.instanceId !== "string" || !r.instanceId.trim()) return null;
  if (typeof r.model !== "string" || !r.model.trim()) return null;
  const options: Array<{ id: string; value: string }> = [];
  if (r.options !== undefined) {
    if (!Array.isArray(r.options)) return null;
    for (const o of r.options) {
      if (!o || typeof o !== "object") return null;
      const { id, value } = o as Record<string, unknown>;
      if (typeof id !== "string" || typeof value !== "string") return null;
      options.push({ id, value });
    }
  }
  return { instanceId: r.instanceId.trim(), model: r.model.trim(), options };
}

/**
 * Reads ~/.config/t3-workflow/local.json. Fails open to the "multi-model" profile when the file
 * is missing or invalid. Shape (every key optional):
 *   { "modelProfile": "multi-model" | "claude-codex" | "claude-only",
 *     "models": { "planner": {instanceId, model, options?}, "builder": {...}, "qa": {...} } }
 * "models" may also be a profile name string. Explicit models.* override the profile; the reviewer
 * always uses the builder model. input.qaModel then overrides the QA model id per run.
 */
async function resolveModels(qaModelOverride: string | undefined): Promise<ModelSet & { profile: ModelProfile }> {
  let config: Record<string, unknown> = {};
  try {
    const raw = await readFile(path.join(os.homedir(), ".config", "t3-workflow", "local.json"), "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) config = parsed as Record<string, unknown>;
  } catch {
    config = {};
  }
  const isProfile = (v: unknown): v is ModelProfile => typeof v === "string" && v in MODEL_PROFILES;
  const profile: ModelProfile = isProfile(config.modelProfile)
    ? config.modelProfile
    : isProfile(config.models)
      ? config.models
      : "multi-model";
  const base = MODEL_PROFILES[profile];
  const overrides =
    config.models && typeof config.models === "object" && !Array.isArray(config.models)
      ? (config.models as Record<string, unknown>)
      : {};
  const planner = asModelSelection(overrides.planner) ?? base.planner;
  const builder = asModelSelection(overrides.builder) ?? base.builder;
  let qa = asModelSelection(overrides.qa) ?? base.qa;
  const qaId = qaModelOverride?.trim();
  if (qaId) qa = resolveQaOverride(qaId);
  return { profile, planner, builder, qa };
}

// ---------- Commands ----------

function commandEnv(): NodeJS.ProcessEnv {
  const home = os.homedir();
  const extra = [
    path.join(home, ".local", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ];
  const current = process.env.PATH ?? "/usr/bin:/bin";
  return {
    ...process.env,
    PATH: [...extra, current].join(":"),
    BOAT_NO_UPDATE: "1",
  };
}

async function runCmd(cmd: string, args: ReadonlyArray<string>, timeoutMs = 120_000): Promise<string> {
  const { stdout } = await execFileAsync(cmd, [...args], {
    env: commandEnv(),
    timeout: timeoutMs,
    maxBuffer: 10 * 1024 * 1024,
  });
  return stdout.trim();
}

type AgentsWho = "owner-only" | "manager-bot" | "parent";
// Strictest first. A SWARM repo (who: swarm) has no run-epic YOLO path: it reads as owner-only here.
const WHO_STRICTNESS: ReadonlyArray<AgentsWho> = ["owner-only", "manager-bot", "parent"];
const stricterWho = (a: AgentsWho, b: AgentsWho): AgentsWho =>
  WHO_STRICTNESS.indexOf(a) <= WHO_STRICTNESS.indexOf(b) ? a : b;

// Shared blocks are synced from workflows/shared/ by scripts/sync-workflow-blocks.mjs.
// <shared:merge-rules>
const FENCE_RE = /^\s{0,3}(`{3,}|~{3,})(.*)$/;
const MERGE_HEADING_RE = /^\s{0,3}##\s+Merge rules\s*#*\s*$/i;
const SECTION_END_RE = /^\s{0,3}#{1,2}\s/;
const KEY_LINE_RE = /^\s*[-*]\s+([A-Za-z][A-Za-z0-9-]*)\s*:\s*(.*)$/;

interface MergeRules {
  found: boolean;
  block: string | null;
  keys: Record<string, string>;
  duplicateKeys: string[];
  headingLines: number[];
  fencedHeadingLines: number[];
  malformedLines: number[];
}

/** Same contract as scripts/lib/allowlist.mjs: a repeated key keeps its FIRST value and is listed in duplicateKeys. */
function extractMergeRulesBlock(agentsMdText: string | null): MergeRules {
  const empty: MergeRules = { found: false, block: null, keys: {}, duplicateKeys: [], headingLines: [], fencedHeadingLines: [], malformedLines: [] };
  if (typeof agentsMdText !== "string") return empty;
  const lines = agentsMdText.replace(/\r\n?/g, "\n").split("\n");
  let fence: string | null = null;
  const sections: Array<{ start: number; lines: string[] }> = [];
  const fencedHeadingLines: number[] = [];
  let current: { start: number; lines: string[] } | null = null;
  lines.forEach((line, idx) => {
    const f = line.match(FENCE_RE);
    let fenceLine = false;
    if (f && !fence) {
      fence = f[1];
      fenceLine = true;
    } else if (f && fence && f[1][0] === fence[0] && f[1].length >= fence.length && f[2].trim() === "") {
      fence = null;
      fenceLine = true;
    }
    if (!fenceLine && !fence && MERGE_HEADING_RE.test(line)) {
      current = { start: idx, lines: [line] };
      sections.push(current);
      return;
    }
    if (!fenceLine && fence === null && SECTION_END_RE.test(line)) {
      current = null;
      return;
    }
    if (!fenceLine && fence && MERGE_HEADING_RE.test(line)) fencedHeadingLines.push(idx + 1);
    if (current) current.lines.push(line);
  });
  if (sections.length === 0) return { ...empty, fencedHeadingLines };
  const normalize = (ls: string[]) => {
    const out = ls.map((l) => l.replace(/[ \t]+$/, ""));
    while (out.length > 0 && out[out.length - 1] === "") out.pop();
    return out.join("\n");
  };
  const keys: Record<string, string> = {};
  const duplicateKeys: string[] = [];
  const malformedLines: number[] = [];
  const first = sections[0];
  first.lines.slice(1).forEach((line, i) => {
    if (line.trim() === "") return;
    const m = line.match(KEY_LINE_RE);
    if (!m) {
      malformedLines.push(first.start + i + 2);
      return;
    }
    const key = m[1].toLowerCase();
    if (Object.hasOwn(keys, key)) {
      if (!duplicateKeys.includes(key)) duplicateKeys.push(key);
      return;
    }
    keys[key] = m[2].trim();
  });
  return {
    found: true,
    block: sections.map((s) => normalize(s.lines)).join("\n\n"),
    keys,
    duplicateKeys,
    headingLines: sections.map((s) => s.start + 1),
    fencedHeadingLines,
    malformedLines,
  };
}

// Accept older subscriber keys. SWARM also requires a pinned verify command.
const MERGE_RULE_KEYS = [
  "who",
  "conditions",
  "deploy-on-merge",
  "docs-only-qa-exemption",
  "status-only-qa-exemption",
  "verify",
  "affected-verify",
  "verify-location",
  "prepare",
  "upstream-repo",
  "upstream-branch",
  "mirror-branch",
  "lab-dirs",
  "qa-isolation",
];
const MERGE_RULE_REQUIRED = ["who", "conditions", "deploy-on-merge"];

/** Structural problems fail closed. Each workflow applies its own who and deploy policy. */
function mergeRulesProblems(rules: MergeRules, mode: "epic" | "swarm" = "swarm"): string[] {
  const p: string[] = [];
  if (rules.headingLines.length > 1) p.push(`${rules.headingLines.length} "## Merge rules" headings (lines ${rules.headingLines.join(", ")})`);
  if (rules.fencedHeadingLines.length > 0) p.push(`a "## Merge rules" heading inside a code fence (line ${rules.fencedHeadingLines.join(", ")})`);
  if (rules.malformedLines.length > 0) p.push(`lines that are not "- key: value" (line ${rules.malformedLines.join(", ")})`);
  if (rules.duplicateKeys.length > 0) p.push(`duplicate keys: ${rules.duplicateKeys.join(", ")}`);
  const unknown = Object.keys(rules.keys).filter((k) => !MERGE_RULE_KEYS.includes(k));
  if (unknown.length > 0) p.push(`unknown keys: ${unknown.join(", ")}`);
  const required = mode === "swarm" ? [...MERGE_RULE_REQUIRED, "verify"] : MERGE_RULE_REQUIRED;
  const missing = required.filter((k) => !(rules.keys[k] ?? "").trim());
  if (missing.length > 0) p.push(`missing required keys: ${missing.join(", ")}`);
  const location = rules.keys["verify-location"];
  if (location !== undefined && location !== "boat" && location !== "local") {
    p.push("verify-location must be boat or local");
  }
  return p;
}
// </shared:merge-rules>

/**
 * The AGENTS.md "## Merge rules" who: value, or "owner-only" unless the section is valid in every way:
 * exactly one heading outside a code fence and none inside one, every line "- key: value", no duplicate
 * or unknown keys, non-empty who/conditions/deploy-on-merge, and deploy-on-merge yes | no.
 */
function parseMergeRulesWho(agentsMd: string | null): AgentsWho {
  const rules = extractMergeRulesBlock(agentsMd);
  if (mergeRulesProblems(rules, "epic").length) return "owner-only";
  if (!["yes", "no"].includes(rules.keys["deploy-on-merge"])) return "owner-only";
  const raw = rules.keys.who;
  if (raw === "parent" || raw === "manager-bot" || raw === "owner-only") return raw;
  return "owner-only";
}

/** Reads origin/<baseBranch>'s tip SHA and its AGENTS.md "## Merge rules" who: value. */
async function readTrunkPolicy(repo: string, baseBranch: string): Promise<{ baseSha: string; agentsWho: AgentsWho }> {
  const baseSha = await runCmd("gh", ["api", `repos/${repo}/commits/${baseBranch}`, "--jq", ".sha"], 20_000);
  if (!/^[0-9a-f]{40}$/.test(baseSha)) {
    throw new Error(`Unexpected base SHA for ${repo}@${baseBranch}: ${baseSha}`);
  }
  let agentsMd: string | null = null;
  try {
    agentsMd = await runCmd(
      "gh",
      ["api", `repos/${repo}/contents/AGENTS.md?ref=${baseSha}`, "-H", "Accept: application/vnd.github.raw"],
      20_000,
    );
  } catch {
    agentsMd = null;
  }
  return { baseSha, agentsWho: parseMergeRulesWho(agentsMd) };
}

function vmStoreEntry(runId: string) {
  return store.entry(`run-epic/vms/${runId}`, Schema.Array(Schema.String));
}

// As in run-swarm, require a real nonzero exit and a sandbox-specific diagnostic.
// execFile includes the command in err.message, so match only the CLI's output.
const BOAT_TRANSPORT_RE =
  /proxyconnect|no such host|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|network|dial tcp|timeout|timed out|deadline exceeded|TLS handshake|getaddrinfo|connection refused|connection reset|\bdns\b|configuration|profile/i;
const BOAT_NOT_FOUND_RE =
  /\bsandbox(?:\s+[A-Za-z0-9._-]+)?\s+(?:not found|does not exist)\b|\bno such sandbox\b|\b404\b[^\n]*\bsandbox\b|\bsandbox\b[^\n]*\b404\b/i;

async function deleteVms(ids: readonly string[]) {
  const remaining: string[] = [];
  const failures: string[] = [];
  for (const id of ids) {
    try {
      await runCmd("boat", ["delete", "--yes", "--no-update", id], 60_000);
    } catch (err) {
      const e = err as { code?: number; killed?: boolean; signal?: string; stderr?: string; stdout?: string };
      const output = `${e?.stderr ?? ""}\n${e?.stdout ?? ""}`.trim();
      const exited = typeof e?.code === "number" && e.code > 0 && !e.killed && !e.signal;
      if (exited && BOAT_NOT_FOUND_RE.test(output) && !BOAT_TRANSPORT_RE.test(output)) continue;
      remaining.push(id);
      failures.push(`${id}: ${output || (err instanceof Error ? err.message : String(err))}`);
    }
  }
  return { remaining, failures };
}

// <shared:t3-project>
// ---------- T3 project resolution ----------

interface T3ProjectRow {
  project_id: string;
  title: string;
  workspace_root: string;
}

function normalizeGitHubRepo(remoteUrl: string): string | null {
  const trimmed = remoteUrl.trim().replace(/\.git$/i, "").replace(/\/+$/, "");
  const httpsMatch = trimmed.match(/^https?:\/\/(?:[^@]+@)?github\.com\/([^/]+\/[^/]+)$/i);
  if (httpsMatch) return httpsMatch[1].toLowerCase();
  const sshMatch = trimmed.match(/^git@github\.com:([^/]+\/[^/]+)$/i);
  if (sshMatch) return sshMatch[1].toLowerCase();
  const sshUrlMatch = trimmed.match(/^ssh:\/\/git@github\.com\/([^/]+\/[^/]+)$/i);
  if (sshUrlMatch) return sshUrlMatch[1].toLowerCase();
  return null;
}

function slugifyProjectName(name: string): string {
  return name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

async function listT3Projects(): Promise<ReadonlyArray<T3ProjectRow>> {
  const dbPath = path.join(os.homedir(), ".t3", "userdata", "statev2.sqlite");
  const raw = await runCmd(
    "sqlite3",
    ["-readonly", "-json", "-cmd", ".timeout 3000", dbPath, "SELECT project_id, title, workspace_root FROM projection_projects WHERE deleted_at IS NULL;"],
    10_000,
  );
  if (!raw) return [];
  const parsed = JSON.parse(raw) as unknown;
  if (!Array.isArray(parsed)) return [];
  return parsed.filter(
    (row): row is T3ProjectRow =>
      !!row &&
      typeof row === "object" &&
      typeof (row as T3ProjectRow).project_id === "string" &&
      typeof (row as T3ProjectRow).title === "string" &&
      typeof (row as T3ProjectRow).workspace_root === "string",
  );
}

async function readOriginRepo(workspaceRoot: string): Promise<string | null> {
  try {
    return normalizeGitHubRepo(await runCmd("git", ["-C", workspaceRoot, "remote", "get-url", "origin"], 5_000));
  } catch {
    return null;
  }
}

async function resolveT3Project(rawProject: string, repo: string): Promise<{ project: string | null; error: string | null }> {
  const trimmed = rawProject.trim();
  const projects = await listT3Projects();
  if (projects.length === 0) {
    return trimmed ? { project: trimmed, error: null } : { project: null, error: "No T3 projects found and input.project was empty." };
  }
  const byId = projects.find((p) => p.project_id === trimmed);
  if (byId) return { project: byId.project_id, error: null };
  const normPathInput = trimmed.replace(/\/+$/, "");
  if (normPathInput.startsWith("/")) {
    const byPath = projects.find((p) => p.workspace_root.replace(/\/+$/, "") === normPathInput);
    if (byPath) return { project: byPath.project_id, error: null };
  }
  const targetRepo = repo.trim().toLowerCase();
  const repoName = targetRepo.includes("/") ? targetRepo.split("/")[1] : targetRepo;
  const inputLower = trimmed.toLowerCase();
  const inputSlug = slugifyProjectName(trimmed);
  const matchesHint = (p: T3ProjectRow): boolean => {
    if (!inputLower) return false;
    const base = path.basename(p.workspace_root.replace(/\/+$/, "")).toLowerCase();
    return (
      p.title.trim().toLowerCase() === inputLower ||
      (inputSlug.length > 0 && slugifyProjectName(p.title) === inputSlug) ||
      base === inputLower ||
      (inputSlug.length > 0 && slugifyProjectName(base) === inputSlug)
    );
  };
  if (targetRepo.includes("/")) {
    const withRemotes = await Promise.all(projects.map(async (p) => ({ project: p, originRepo: await readOriginRepo(p.workspace_root) })));
    const remoteMatches = withRemotes.filter((e) => e.originRepo === targetRepo).map((e) => e.project);
    if (remoteMatches.length === 1) return { project: remoteMatches[0].project_id, error: null };
    if (remoteMatches.length > 1) return { project: (remoteMatches.find(matchesHint) ?? remoteMatches[0]).project_id, error: null };
  }
  const hintMatches = projects.filter(matchesHint);
  if (hintMatches.length === 1) return { project: hintMatches[0].project_id, error: null };
  if (hintMatches.length > 1 && repoName) {
    const byRepoBase = hintMatches.find((p) => path.basename(p.workspace_root.replace(/\/+$/, "")).toLowerCase() === repoName);
    if (byRepoBase) return { project: byRepoBase.project_id, error: null };
  }
  const available = projects.map((p) => `${p.title} (${p.project_id} -> ${p.workspace_root})`).join("; ");
  return { project: null, error: `Project "${rawProject}" (repo "${repo}") did not match any registered T3 project. Registered: ${available}` };
}
// </shared:t3-project>

// ---------- Schemas ----------

const RunEpicInput = Schema.Struct({
  /** T3 project id, absolute repo path, project title, or repo slug (resolved in preflight against T3 projects & repo remote). */
  project: Schema.String,
  /** GitHub owner/repo, for example "owner/repo". */
  repo: Schema.String,
  /** Bare slug for branch `epic/<slug>` and thread/PR tags; a leading `epic-` is stripped. */
  slug: Schema.String,
  /** Human-readable epic title. */
  title: Schema.String,
  /** Concrete goal, scope, and acceptance criteria for this epic. */
  goal: Schema.String,
  /** Optional default branch override (auto-detected from GitHub when omitted). */
  baseBranch: Schema.optional(Schema.String),
  /** Optional per-run mode tightening: "safe" forces owner-only; never loosens AGENTS.md. */
  mode: Schema.optional(Schema.Literals(["auto", "safe"])),
  /** Optional QA model id override (defaults to the QA model of the configured profile). */
  qaModel: Schema.optional(Schema.String),
  /** Where the builder codes slices: "boat" (default, boat.dev VM) or "local" (local worktree). */
  builderMode: Schema.optional(Schema.Literals(["boat", "local"])),
});

const ModelSelectionSchema = Schema.Struct({
  instanceId: Schema.String,
  model: Schema.String,
  options: Schema.Array(Schema.Struct({ id: Schema.String, value: Schema.String })),
});

const PreflightResult = Schema.Struct({
  project: Schema.NullOr(Schema.String),
  projectError: Schema.NullOr(Schema.String),
  baseBranch: Schema.String,
  baseSha: Schema.String,
  agentsWho: Schema.Literals(["owner-only", "manager-bot", "parent"]),
  effectiveMode: Schema.Literals(["yolo", "safe"]),
  // Optional so v3 runs journaled before model profiles existed replay with the old defaults.
  models: Schema.optional(
    Schema.Struct({
      profile: Schema.String,
      planner: ModelSelectionSchema,
      builder: ModelSelectionSchema,
      qa: ModelSelectionSchema,
    }),
  ),
});

const SlicePlan = Schema.Struct({
  name: Schema.String,
  goal: Schema.String,
  allowlist: Schema.Array(Schema.String),
  acceptanceCriteria: Schema.Array(Schema.String),
});

const EpicPlan = Schema.Struct({
  summary: Schema.String,
  touchesUi: Schema.Boolean,
  requiredChecks: Schema.Array(Schema.String),
  slices: Schema.Array(SlicePlan),
  planMarkdown: Schema.String,
  changesFromReview: Schema.optional(Schema.String),
});

function planBrief({ planMarkdown, touchesUi, requiredChecks, slices }: typeof EpicPlan.Type) {
  return [planMarkdown, "", JSON.stringify({ touchesUi, requiredChecks, slices }, null, 2)].join("\n");
}

const PlanReview = Schema.Struct({
  findings: Schema.Array(
    Schema.Struct({
      severity: Schema.Literals(["blocker", "non-blocker"]),
      title: Schema.String,
      detail: Schema.String,
    }),
  ),
  summary: Schema.String,
});

const BuildResult = Schema.Struct({
  branch: Schema.String,
  prNumber: Schema.Number,
  prUrl: Schema.String,
  headSha: Schema.String,
  sandboxIds: Schema.Array(Schema.String),
  touchesUi: Schema.Boolean,
  checksRun: Schema.Array(Schema.String),
  summary: Schema.String,
});

// <shared:qa-finding>
const QaFinding = Schema.Struct({
  severity: Schema.Literals(["blocker", "major", "minor", "nit"]),
  title: Schema.String,
  repro: Schema.String,
  actual: Schema.String,
  expected: Schema.String,
  files: Schema.Array(Schema.String),
});
// </shared:qa-finding>

// <shared:follow-ups>
// A retry can follow a partial batch.
async function fileFollowUps(repo: string, tag: string, items: readonly (typeof QaFinding.Type)[], intro: string, timeoutMs: number) {
  const raw = await runCmd("gh", [
    "issue", "list", "--repo", repo, "--state", "all", "--search", `"[${tag}]" in:title`,
    "--json", "title,url", "--limit", "200",
  ], 30_000);
  const existing = new Map<string, string>();
  const issues = JSON.parse(raw);
  if (!Array.isArray(issues)) throw new Error("Invalid gh issue list response");
  for (const issue of issues) {
    if (typeof issue?.title !== "string") throw new Error("Missing title in gh issue list");
    existing.set(issue.title, issue.url ?? "");
  }

  const created = new Set<string>();
  const seen = new Set<string>();
  for (const item of items) {
    const key = item.title.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const issueTitle = `[${tag}] follow-up (${item.severity}): ${item.title}`.slice(0, 200);
    if (existing.has(issueTitle)) {
      const url = existing.get(issueTitle);
      if (url) created.add(url);
      continue;
    }
    const body = [
      intro,
      "",
      `- **Severity:** \`${item.severity}\``,
      `- **Repro:** ${item.repro}`,
      `- **Actual:** ${item.actual}`,
      `- **Expected:** ${item.expected}`,
      `- **Files:** ${item.files.join(", ") || "n/a"}`,
    ].join("\n");
    const url = await runCmd("gh", ["issue", "create", "--repo", repo, "--title", issueTitle, "--body", body], timeoutMs);
    existing.set(issueTitle, url);
    if (url) created.add(url);
  }
  return [...created];
}
// </shared:follow-ups>

const QaVerdict = Schema.Struct({
  verdict: Schema.Literals(["pass", "fail"]),
  headSha: Schema.String,
  browserQaRan: Schema.Boolean,
  blockers: Schema.Array(QaFinding),
  majors: Schema.Array(QaFinding),
  followUps: Schema.Array(QaFinding),
  summary: Schema.String,
});

// QA passes only with zero blockers/majors AND no protocol gap: an exact 40-char head SHA match,
// browser QA when the epic touches UI, and no "fail" verdict that lists zero findings.
function gradeQa(qa: typeof QaVerdict.Type, currentSha: string, touchesUi: boolean): { passed: boolean; gap: string | null } {
  const clean = qa.blockers.length === 0 && qa.majors.length === 0;
  const sha = qa.headSha.trim().toLowerCase();
  const gap = !/^[0-9a-f]{40}$/.test(sha) || sha !== currentSha.toLowerCase()
    ? `QA reported head ${JSON.stringify(qa.headSha)}, expected exact ${currentSha}`
    : touchesUi && !qa.browserQaRan
      ? "required browser QA did not run (touchesUi)"
      : clean && qa.verdict !== "pass"
        ? `verdict "${qa.verdict}" with zero blockers/majors`
        : null;
  return { passed: clean && !gap, gap };
}

const FixResult = Schema.Struct({
  headSha: Schema.String,
  sandboxIds: Schema.Array(Schema.String),
  checksRun: Schema.Array(Schema.String),
  summary: Schema.String,
});

const RunEpicResult = Schema.Struct({
  outcome: Schema.Literals(["merged", "ready-for-owner", "needs-owner-review"]),
  mode: Schema.Literals(["yolo", "safe"]),
  repo: Schema.String,
  slug: Schema.String,
  prNumber: Schema.Number,
  prUrl: Schema.String,
  headSha: Schema.String,
  mergeSha: Schema.NullOr(Schema.String),
  qaRounds: Schema.Number,
  qaPassed: Schema.Boolean,
  followUpIssues: Schema.Array(Schema.String),
});

// ---------- Workflow ----------

// v3 resolves input.project (UUID, absolute path, title, repo slug, or a git origin remote matching
// input.repo) to the canonical T3 project_id in preflight, so slug inputs like "my-app" never stall
// plan-v1, and stops fast if no registered T3 project matches. Agent turns emit STATUS lines so
// t3-relay's phase filter only wakes the manager on real phase changes.
export default workflow(
  "run-epic",
  {
    version: 6,
    payload: RunEpicInput,
    returns: RunEpicResult,
    concurrency: 4,
    onEnd: (_input, end) =>
      Effect.gen(function* () {
        const entry = vmStoreEntry(end.id);
        const saved = yield* entry.get;
        const ids = Option.isSome(saved) ? saved.value : [];
        const { remaining, failures } = yield* Effect.tryPromise({
          try: () => deleteVms(ids),
          catch: (err) => new Error(String(err)),
        });
        if (remaining.length === 0) {
          yield* entry.delete;
          return;
        }
        yield* entry.set(remaining);
        return yield* Effect.fail(new Error(
          `run-epic ${end.id}: VM cleanup incomplete. IDs kept in T3.store run-epic/vms/${end.id}: ${failures.join("; ")}`,
        ));
      }),
  },
  Effect.fn(function* (input, run) {
    const cleanSlug = input.slug.trim().replace(/^epic-/, "");
    const tag = `epic-${cleanSlug}`;
    const branch = `epic/${cleanSlug}`;
    const builderMode = input.builderMode ?? "boat";

    yield* title(`[${tag}] ${input.title}`);
    yield* tags(["epic", input.repo, cleanSlug]);

    const pre = yield* step(
      "preflight",
      { returns: PreflightResult, retry: { times: 2, schedule: Schedule.exponential("2 seconds") } },
      Effect.tryPromise({
        try: async () => {
          const resolved = await resolveT3Project(input.project, input.repo);
          const models = await resolveModels(input.qaModel);
          await runCmd("gh", ["auth", "status"], 15_000);
          const repoMetaRaw = await runCmd("gh", ["api", `repos/${input.repo}`], 20_000);
          const repoMeta = JSON.parse(repoMetaRaw) as { default_branch?: string };
          const baseBranch = input.baseBranch ?? repoMeta.default_branch ?? "main";
          const { baseSha, agentsWho } = await readTrunkPolicy(input.repo, baseBranch);
          const effectiveMode: "yolo" | "safe" =
            input.mode === "safe" ? "safe" : agentsWho === "parent" ? "yolo" : "safe";
          return {
            project: resolved.project,
            projectError: resolved.error,
            baseBranch,
            baseSha,
            agentsWho,
            effectiveMode,
            models,
          };
        },
        catch: (err) => new Error(`Preflight failed: ${err instanceof Error ? err.message : String(err)}`),
      }),
    );

    if (!pre.project) {
      return yield* stop(
        pre.projectError ?? `Could not resolve T3 project for "${input.project}" (${input.repo})`,
      );
    }
    const project = pre.project;

    // v4: everything after preflight holds the repo+trunk lock shared with run-swarm and sync-upstream,
    // so an epic and a SWARM wave never race on the same repo/trunk.
    return yield* within(
      `repo-trunk:${input.repo.toLowerCase()}:${pre.baseBranch}`,
      { limit: 1 },
      Effect.gen(function* () {
        // Runs journaled before model profiles existed carry no `models`: replay with the v3 defaults.
        const fallback = MODEL_PROFILES["multi-model"];
        const plannerModel = pre.models?.planner ?? fallback.planner;
        const builderModel = pre.models?.builder ?? fallback.builder;
        const qaModel = pre.models?.qa ?? (input.qaModel?.trim() ? resolveQaOverride(input.qaModel.trim()) : fallback.qa);
        const worktree = { type: "worktree", baseRef: `origin/${pre.baseBranch}`, startFromOrigin: true } as const;

        // Re-pin inside the lock: a run may queue here for a long time behind another epic or wave
        // (and T3 releases `within` capacity while a run is paused), so trunk and AGENTS.md may have
        // moved since preflight. Take the current base SHA, and tighten (never loosen) the merge mode
        // if "## Merge rules" changed meanwhile.
        const pinned = yield* step(
          "pin-base",
          {
            returns: Schema.Struct({
              baseSha: Schema.String,
              agentsWho: Schema.Literals(["owner-only", "manager-bot", "parent"]),
              effectiveMode: Schema.Literals(["yolo", "safe"]),
              policyChanged: Schema.Boolean,
            }),
            retry: { times: 2, schedule: Schedule.exponential("2 seconds") },
          },
          Effect.tryPromise({
            try: async () => {
              const now = await readTrunkPolicy(input.repo, pre.baseBranch);
              const agentsWho = stricterWho(pre.agentsWho, now.agentsWho);
              const effectiveMode: "yolo" | "safe" =
                pre.effectiveMode === "yolo" && now.agentsWho === "parent" ? "yolo" : "safe";
              return { baseSha: now.baseSha, agentsWho, effectiveMode, policyChanged: now.agentsWho !== pre.agentsWho };
            },
            catch: (err) => new Error(`pin-base failed: ${err instanceof Error ? err.message : String(err)}`),
          }),
        );

        const plan1 = yield* agent("plan-v1", {
          project,
          title: `[${tag}] Plan v1 (${plannerModel.model})`,
          model: plannerModel,
          workspace: worktree,
          runtimeMode: "full-access",
          timeout: "30 minutes",
          returns: EpicPlan,
          brief: [
            `You are the T3 parent planner for [${tag}] "${input.title}" in ${input.repo} (base ${pre.baseBranch} @ ${pinned.baseSha}).`,
            `Effective merge mode: ${pinned.effectiveMode.toUpperCase()} (AGENTS.md who=${pinned.agentsWho}).`,
            "",
            "## Goal",
            input.goal,
            "",
            "## Instructions",
            "1. Read AGENTS.md, README.md, any northstar/architecture docs, and relevant source files in this checkout.",
            "2. Write a crisp, concrete implementation plan (Plan v1) split into small, focused slices for ONE epic PR.",
            "3. For each slice, list exact file allowlists and testable acceptance criteria.",
            "4. List the exact required build/test/lint commands (requiredChecks) and set touchesUi=true if any slice changes UI/UX or gameplay rendering.",
            "5. Do NOT edit or commit any files yet — return the structured Plan v1 only.",
            `6. Include this exact line in your final message before submitting: STATUS [${tag}] plan: v1 complete`,
          ].join("\n"),
        });

        const review = yield* agent("plan-review", {
          project,
          title: `[${tag}] Plan review (${builderModel.model})`,
          model: builderModel,
          workspace: worktree,
          runtimeMode: "full-access",
          timeout: "20 minutes",
          returns: PlanReview,
          brief: [
            `Review Plan v1 ONCE for [${tag}] "${input.title}" in ${input.repo} @ ${pinned.baseSha}.`,
            "Look ONLY for real architectural, scope, allowlist, missing-file, or verification risks. Do NOT nitpick style or invent weird edge cases.",
            "Do NOT edit any files.",
            `Include this exact line in your final message before submitting: STATUS [${tag}] plan-review: complete`,
            "",
            "## Goal",
            input.goal,
            "",
            "## Plan v1",
            planBrief(plan1.value),
          ].join("\n"),
        });

        let plan = plan1.value;
        if (review.value.findings.length > 0) {
          const revised = yield* agent("plan-v2", {
            thread: plan1.thread,
            timeout: "20 minutes",
            returns: EpicPlan,
            brief: [
              `Incorporate the single-pass plan review into Plan v2 for [${tag}] on branch ${branch}.`,
              "Only adopt real value-add fixes; ignore nitpicks. Keep all slice allowlists tight and acceptance criteria testable.",
              "Do NOT code the implementation yet — return the full revised plan and summarize changesFromReview.",
              `Include this exact line in your final message before submitting: STATUS [${tag}] plan: v2 complete`,
              "",
              "## Plan Review Findings",
              JSON.stringify(review.value, null, 2),
            ].join("\n"),
          });
          plan = revised.value;
        }

        const builderInstructions =
          builderMode === "boat"
            ? [
                "1. Create a Boat.dev VM via t3boat MCP (`boat_sandbox_create`) sized appropriately for this repo (or check `boat_sandbox_list` first).",
                `2. On the VM, fetch origin, create branch \`${branch}\` from \`${pinned.baseSha}\`, and verify \`git rev-parse HEAD\` equals \`${pinned.baseSha}\`.`,
                "3. Implement every slice cleanly on that branch. Run all required checks to completion on the exact final commit you push.",
                `4. Push \`${branch}\` to origin, then PARK the Boat VM (\`boat_sandbox_park\`) so it can be resumed quickly if QA finds an issue. Record every sandbox ID you created in \`sandboxIds\`.`,
              ]
            : [
                `1. In this isolated worktree, create branch \`${branch}\` from \`${pinned.baseSha}\` and verify \`git rev-parse HEAD\` equals \`${pinned.baseSha}\`.`,
                "2. Implement every slice cleanly on that branch. Run all required checks to completion on the exact final commit you push.",
                `3. Push \`${branch}\` to origin. Return \`sandboxIds: []\`.`,
              ];

        const build = yield* agent("build", {
          project,
          title: `[${tag}] Build (${builderModel.model}${builderMode === "boat" ? " / Boat" : ""})`,
          model: builderModel,
          workspace: worktree,
          runtimeMode: "full-access",
          timeout: "2 hours",
          returns: BuildResult,
          brief: [
            `Build [${tag}] "${input.title}" in ${input.repo} from base ${pre.baseBranch} @ ${pinned.baseSha} onto branch \`${branch}\`.`,
            "Keep the implementation direct, readable, and proportionate to the reviewed plan — no speculative abstractions, dead code, or over-engineered guards for unlikely edge cases.",
            "",
            "## Execution steps",
            ...builderInstructions,
            `5. Open ONE Draft PR against \`${pre.baseBranch}\` with title \`[${tag}] ${input.title}\` (\`gh pr create --draft ...\`) so CI starts immediately while QA runs.`,
            "6. Return the exact 40-char pushed `headSha`, `prNumber`, `prUrl`, `sandboxIds`, `touchesUi`, and `checksRun`.",
            `7. Include this exact line in your final message before submitting: STATUS [${tag}] build: draft PR opened`,
            "",
            "## Required checks",
            plan.requiredChecks.join(", ") || "Run the repo's build/test checks from package.json and AGENTS.md",
            "",
            "## Reviewed plan",
            planBrief(plan),
          ].join("\n"),
        });

        const prNumber = build.value.prNumber;
        const prUrl = build.value.prUrl;
        const touchesUi = plan.touchesUi || build.value.touchesUi;
        let currentSha = build.value.headSha;
        let trackedVms = [...build.value.sandboxIds];

        yield* subject(prUrl);

        if (trackedVms.length > 0) {
          yield* step("track-vms-init", { returns: Schema.Void }, vmStoreEntry(run.id).set(trackedVms));
        }

        let qaPassed = false;
        let roundsRun = 0;
        let priorOpenFindings: Array<typeof QaFinding.Type> = [];
        const followUpsToFile: Array<typeof QaFinding.Type> = [];
        let lastBlockers: Array<typeof QaFinding.Type> = [];
        let lastMajors: Array<typeof QaFinding.Type> = [];
        let qaGap: string | null = null;

        for (let round = 1; round <= MAX_QA_ROUNDS; round++) {
          roundsRun = round;
          const priorChecklist =
            round === 1
              ? "Round 1: fresh full pass against acceptance criteria."
              : [
                  `Round ${round} Prior Findings Checklist — verify each item below FIRST, plus probe immediate neighbors, without inventing new nitpicks:`,
                  ...priorOpenFindings.map((f, idx) => `${idx + 1}. [${f.severity}] ${f.title} (repro: ${f.repro})`),
                  ...(qaGap ? [`QA protocol gap in round ${round - 1} (correct it this round): ${qaGap}`] : []),
                ].join("\n");

          const browserRule = touchesUi
            ? "UI/UX changed: run real browser QA against a local dev server started in this worktree at exact HEAD on a free port, confirm zero console/runtime errors, and KILL the dev server before ending."
            : "No UI/UX files changed: skip browser QA and verify via build/tests/code review.";

          const qa = yield* agent(`qa-r${round}`, {
            project,
            title: `[${tag}] QA r${round} (${qaModel.model})`,
            model: qaModel,
            workspace: worktree,
            runtimeMode: "full-access",
            timeout: "45 minutes",
            returns: QaVerdict,
            brief: [
              `You are the bookend reviewer & QA (round ${round} of ${MAX_QA_ROUNDS}) for [${tag}] PR #${prNumber} (${prUrl}) at exact head SHA \`${currentSha}\`.`,
              "Verify that the planned feature actually works end to end as shipped, and catch real blockers or broken acceptance criteria — NOT contrived edge cases.",
              "",
              "## Setup",
              `1. Run \`git fetch origin ${branch} && git checkout ${currentSha}\` and confirm \`git rev-parse HEAD\` equals \`${currentSha}\`.`,
              "2. Do NOT edit or push repository files.",
              "",
              "## Review & QA focus (shipped feature + real blockers only)",
              "- Check the user-facing feature against the plan's goal and acceptance criteria, run required build/typecheck/tests, and verify the real code paths and runtime behavior.",
              "- **Do NOT fail QA or request over-engineering** for theoretical or strange edge cases, unlikely race conditions, speculative future-proofing, or style preferences.",
              "- If the PR works as intended with no real blockers or broken acceptance criteria, return `verdict: \"pass\"`. Keep `followUps` brief and only for genuinely worthwhile polish (no busywork).",
              "",
              "## Severity policy",
              "- `blocker`: build/typecheck/tests broken, runtime crash / white screen, security or data-loss bug, or core shipped feature does not work.",
              "- `major`: concrete, reproducible user-facing bug or broken acceptance criterion from the plan introduced by this PR.",
              "- `minor` / `nit`: optional polish or low-probability edge cases — put in `followUps` only if genuinely useful, NEVER fail QA for them.",
              `- Pre-existing baseline issues: if a finding reproduces identically on \`${pre.baseBranch}\` without this PR's changes, put it in \`followUps\` — NEVER fail QA for a pre-existing issue.`,
              "- Set `verdict: \"fail\"` ONLY if `blockers.length > 0 || majors.length > 0`. Otherwise `verdict: \"pass\"`.",
              "",
              "## Browser QA",
              browserRule,
              "",
              "## Scope & Checklist",
              priorChecklist,
              "",
              "## Reviewed plan and acceptance criteria",
              planBrief(plan),
              "",
              "## Required PR comment",
              `Post a concise PR comment on #${prNumber} starting with \`QA PASS: ${currentSha}\` or \`QA FAIL: ${currentSha}\` listing checks run and any findings, then return the structured verdict.`,
              `Include this exact line in your final message before submitting: STATUS [${tag}] qa: round ${round} complete`,
            ].join("\n"),
          });

          followUpsToFile.push(...qa.value.followUps);
          lastBlockers = [...qa.value.blockers];
          lastMajors = [...qa.value.majors];

          const graded = gradeQa(qa.value, currentSha, touchesUi);
          qaGap = graded.gap;
          if (graded.passed) {
            qaPassed = true;
            break;
          }

          priorOpenFindings = [...lastBlockers, ...lastMajors];

          // A protocol gap with no findings re-runs QA on the same head; there is nothing to fix.
          if (round < MAX_QA_ROUNDS && priorOpenFindings.length > 0) {
            const fix = yield* agent(`fix-r${round}`, {
              thread: build.thread,
              timeout: "1 hour",
              returns: FixResult,
              brief: [
                `QA round ${round} found ${priorOpenFindings.length} real issue(s) on PR #${prNumber} at \`${currentSha}\`.`,
                builderMode === "boat"
                  ? "For trivial 1-2 line fixes you may fix directly; for substantive fixes resume your parked Boat VM (`boat_sandbox_resume`), apply the fixes, run all required checks on the exact pushed SHA, push to `" + branch + "`, and re-park the VM."
                  : `Fix these on \`${branch}\`, run all required checks on the exact pushed SHA, and push.`,
                "Fix ONLY the numbered blockers/majors below (do NOT chase minor/nit follow-ups).",
                `Include this exact line in your final message before submitting: STATUS [${tag}] build: fix round ${round} pushed`,
                "",
                ...priorOpenFindings.map(
                  (f, idx) =>
                    `${idx + 1}. [${f.severity}] ${f.title}\n   Repro: ${f.repro}\n   Actual: ${f.actual}\n   Expected: ${f.expected}\n   Files: ${f.files.join(", ") || "see repro"}`,
                ),
              ].join("\n"),
            });

            currentSha = fix.value.headSha;
            const mergedVms = Array.from(new Set([...trackedVms, ...fix.value.sandboxIds]));
            if (mergedVms.length !== trackedVms.length) {
              trackedVms = mergedVms;
              yield* step(`track-vms-r${round}`, { returns: Schema.Void }, vmStoreEntry(run.id).set(trackedVms));
            }
          }
        }

        // Any blocker or QA protocol gap left after the last round stops the run: never merge or hand
        // off over a blocker or an unverified QA verdict.
        if (!qaPassed && (lastBlockers.length > 0 || qaGap)) {
          const reasons = [
            ...(lastBlockers.length > 0 ? [`${lastBlockers.length} blocker(s): ${lastBlockers.map((b) => b.title).join("; ")}`] : []),
            ...(qaGap ? [`QA protocol gap: ${qaGap}`] : []),
          ];
          return yield* stop(`QA failed after ${roundsRun} rounds on PR #${prNumber} @ ${currentSha}: ${reasons.join(" | ")}`);
        }

        // YOLO round-3 rule: 0 blockers and only majors left -> file the majors as follow-up issues and
        // merge once CI is green (outcome "merged", qaPassed false). SAFE hands off as needs-owner-review.
        if (!qaPassed && pinned.effectiveMode === "yolo") {
          followUpsToFile.push(...lastMajors);
        }

        const followUpIssues =
          followUpsToFile.length === 0
            ? []
            : yield* step(
                "file-followups",
                { returns: Schema.Array(Schema.String), retry: { times: 2, schedule: Schedule.exponential("2 seconds") } },
                Effect.tryPromise({
                  try: () => fileFollowUps(
                    input.repo, tag, followUpsToFile,
                    `Follow-up filed automatically from PR #${prNumber} (${prUrl}) at \`${currentSha}\` (after ${roundsRun} QA round(s)).`,
                    20_000,
                  ),
                  catch: (err) =>
                    new Error(`Failed filing follow-up issues: ${err instanceof Error ? err.message : String(err)}`),
                }),
              );

        yield* step("mark-ready", { returns: Schema.Void }, pullRequests.act({ project, url: prUrl }, "ready"));

        const standing = yield* pullRequests.wait(
          "ci-checks",
          { project, url: prUrl },
          { until: "checks", timeout: "2 hours" },
        );

        if (Option.isNone(standing)) {
          return yield* stop(`Timed out waiting for CI checks on PR #${prNumber} @ ${currentSha}`);
        }
        if (standing.value.state !== "open") {
          return yield* stop(`PR #${prNumber} is ${standing.value.state} before ship step`);
        }
        if (standing.value.checks !== "passing") {
          return yield* stop(`CI checks on PR #${prNumber} @ ${currentSha} are "${standing.value.checks}" (must be passing)`);
        }

        if (pinned.effectiveMode === "safe") {
          const statusLabel = qaPassed ? "ready-to-merge" : "needs-owner-review";
          yield* step(
            "post-safe-comment",
            { returns: Schema.Void },
            pullRequests.comment(
              { project, url: prUrl },
              [
                `STATUS [${tag}] ${statusLabel}: PR #${prNumber}, head ${currentSha}, ${prUrl}`,
                `- CI: passing | QA: ${qaPassed ? "PASS" : `unfinished after ${roundsRun} rounds (${lastMajors.length} major)`}`,
                `- Follow-up issues: ${followUpIssues.length > 0 ? followUpIssues.join(", ") : "none"}`,
                `- Mode: SAFE (AGENTS.md \`who: ${pinned.agentsWho}\`) — ready for owner merge on GitHub.`,
              ].join("\n"),
            ),
          );
          return {
            outcome: qaPassed ? "ready-for-owner" : "needs-owner-review",
            mode: "safe",
            repo: input.repo,
            slug: cleanSlug,
            prNumber,
            prUrl,
            headSha: currentSha,
            mergeSha: null,
            qaRounds: roundsRun,
            qaPassed,
            followUpIssues,
          };
        }

        // YOLO: if the base moved while this epic ran (clean BEHIND, zero conflicts), update the
        // branch from base and wait for CI once more before the pinned squash-merge.
        const behindCheck = yield* step(
          "check-behind",
          { returns: Schema.Struct({ mergeStateStatus: Schema.String, headSha: Schema.String }) },
          Effect.tryPromise({
            try: async () => {
              const raw = await runCmd(
                "gh",
                ["pr", "view", String(prNumber), "--repo", input.repo, "--json", "mergeStateStatus,headRefOid"],
                20_000,
              );
              const parsed = JSON.parse(raw) as { mergeStateStatus?: string; headRefOid?: string };
              return {
                mergeStateStatus: parsed.mergeStateStatus ?? "UNKNOWN",
                headSha: parsed.headRefOid ?? currentSha,
              };
            },
            catch: (err) => new Error(`check-behind failed: ${err instanceof Error ? err.message : String(err)}`),
          }),
        );

        // Merge only the head QA verified: an unexpected push after QA stops the run.
        if (behindCheck.headSha.toLowerCase() !== currentSha.toLowerCase()) {
          return yield* stop(
            `PR #${prNumber} head moved to ${behindCheck.headSha} after QA verified ${currentSha}; not merging an unverified head`,
          );
        }

        if (behindCheck.mergeStateStatus === "DIRTY") {
          return yield* stop(`PR #${prNumber} has merge conflicts with ${pre.baseBranch}`);
        }

        let mergeTargetSha = behindCheck.headSha;
        if (behindCheck.mergeStateStatus === "BEHIND") {
          yield* step(
            "update-branch",
            { returns: Schema.Void },
            pullRequests.act({ project, url: prUrl }, "update-branch"),
          );
          const updatedStanding = yield* pullRequests.wait(
            "ci-checks-after-update",
            { project, url: prUrl },
            { until: "checks", timeout: "2 hours" },
          );
          if (Option.isNone(updatedStanding)) {
            return yield* stop(`Timed out waiting for CI checks after updating PR #${prNumber}`);
          }
          if (updatedStanding.value.state !== "open") {
            return yield* stop(`PR #${prNumber} is ${updatedStanding.value.state} after branch update`);
          }
          if (updatedStanding.value.checks !== "passing") {
            return yield* stop(
              `CI checks after updating PR #${prNumber} are "${updatedStanding.value.checks}" (must be passing)`,
            );
          }
          mergeTargetSha = yield* step(
            "read-updated-head",
            { returns: Schema.String },
            Effect.tryPromise({
              try: async () => {
                const sha = await runCmd(
                  "gh",
                  ["pr", "view", String(prNumber), "--repo", input.repo, "--json", "headRefOid", "--jq", ".headRefOid"],
                  20_000,
                );
                if (!/^[0-9a-f]{40}$/.test(sha)) {
                  throw new Error(`Unexpected updated headRefOid: ${sha}`);
                }
                return sha;
              },
              catch: (err) => new Error(`read-updated-head failed: ${err instanceof Error ? err.message : String(err)}`),
            }),
          );
        }

        // The owner may have tightened "## Merge rules" while this epic ran: re-read AGENTS.md on the
        // live base branch and merge only if it still says who: parent.
        const mergePolicy = yield* step(
          "recheck-merge-policy",
          {
            returns: Schema.Struct({ baseSha: Schema.String, agentsWho: Schema.Literals(["owner-only", "manager-bot", "parent"]) }),
            retry: { times: 2, schedule: Schedule.exponential("2 seconds") },
          },
          Effect.tryPromise({
            try: () => readTrunkPolicy(input.repo, pre.baseBranch),
            catch: (err) => new Error(`recheck-merge-policy failed: ${err instanceof Error ? err.message : String(err)}`),
          }),
        );
        if (mergePolicy.agentsWho !== "parent") {
          return yield* stop(
            `Merge policy tightened while [${tag}] ran: AGENTS.md on ${pre.baseBranch} @ ${mergePolicy.baseSha} now says who: ${mergePolicy.agentsWho}. PR #${prNumber} @ ${mergeTargetSha} is CI-green and left for the owner; not merging.`,
          );
        }

        const mergeSha = yield* step(
          "merge-pr",
          { returns: Schema.String },
          Effect.tryPromise({
            try: async () => {
              await runCmd(
                "gh",
                [
                  "pr",
                  "merge",
                  String(prNumber),
                  "--repo",
                  input.repo,
                  "--squash",
                  "--delete-branch",
                  "--match-head-commit",
                  mergeTargetSha,
                ],
                60_000,
              );
              const sha = await runCmd(
                "gh",
                ["pr", "view", String(prNumber), "--repo", input.repo, "--json", "mergeCommit", "--jq", ".mergeCommit.oid"],
                20_000,
              );
              return sha || mergeTargetSha;
            },
            catch: (err) => new Error(`Pinned squash-merge failed: ${err instanceof Error ? err.message : String(err)}`),
          }),
        );

        return {
          outcome: "merged",
          mode: "yolo",
          repo: input.repo,
          slug: cleanSlug,
          prNumber,
          prUrl,
          headSha: mergeTargetSha,
          mergeSha,
          qaRounds: roundsRun,
          qaPassed,
          followUpIssues,
        };
      }),
    );
  }),
);
