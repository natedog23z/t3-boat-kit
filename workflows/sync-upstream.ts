// sync-upstream (v1): merges a green upstream commit into a SWARM oss-fork lab as one two-parent merge.
//
// preflight (AGENTS.md ## Merge rules: who swarm, deploy-on-merge no, verify, upstream-repo,
// upstream-branch, mirror-branch; newest upstream commit with green CI; mirror must be an ancestor)
// -> repo-trunk lock (shared with run-swarm and run-epic) -> Boat VM -> resolver agent merges, resolves
// conflicts, regenerates the lockfile and repairs seams, pushes refs/heads/t3-swarm/sync/<run>/candidate
// -> deterministic validation (parents exactly [oldLab, upstream], merge rules normalized-identical, seam
// invariant, remerge-diff) + full uncached verify on the VM -> one regression QA pass (qa-isolation
// respected) -> compare-and-swap push of the lab, then fast-forward of the mirror (a failed mirror push
// only sets mirrorUpdated=false) -> destroy the VM. onEnd destroys leftovers from T3.store.
//
// Installed by scripts/sync.mjs into ~/.t3/workflows/. Only node:* imports; T3, Effect, Schema, Option,
// Duration and Schedule are T3 globals.

import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const { workflow, step, agent, within, title, tags, subject, stop, store } = T3;

const MIN_FREE_DISK_GB = 20;
const SHA_RE = /^[0-9a-f]{40}$/;
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const SIZES = ["small", "medium", "large"];
const INFRA_MARKER = "T3-SWARM-INFRA";

// Shared blocks are synced from workflows/shared/ by scripts/sync-workflow-blocks.mjs.
// <shared:swarm-models>
// ---------- Models ----------

interface ModelSelection {
  instanceId: string;
  model: string;
  options: Array<{ id: string; value: string }>;
}

interface SwarmModelSet {
  planner: ModelSelection;
  worker: ModelSelection;
  workerEscalation: ModelSelection;
  qaUi: ModelSelection;
  qaSystems: ModelSelection;
  upstreamSync: ModelSelection;
}

type ModelProfile = "multi-model" | "claude-codex" | "claude-only";
type WorkerPreset = "default" | "persistent";

const neon = (level: "medium" | "high" = "medium", modelId = "gemini-4-neon"): ModelSelection => ({
  instanceId: "antigravity",
  model: modelId,
  options: [{ id: "thought_level", value: level }],
});

const claudeModel = (modelId: string, effort: "medium" | "high"): ModelSelection => ({
  instanceId: "claudeAgent",
  model: modelId,
  options: [{ id: "effort", value: effort }],
});

const codex = (modelId: string, effort: "medium" | "high" | "persistent" = "high"): ModelSelection => ({
  instanceId: "codex",
  model: modelId,
  options: [{ id: "reasoningEffort", value: effort }],
});

const SONNET = "claude-sonnet-5-5";
const OPUS = "claude-opus-5-5";
const ASTRA = "gpt-6.3-astra";
const PERSISTENT_WORKER = codex(ASTRA, "persistent");

function resolveQaOverride(modelId: string): ModelSelection {
  if (modelId.startsWith("gemini-")) return neon("medium", modelId);
  if (modelId.startsWith("claude-")) return claudeModel(modelId, "high");
  return codex(modelId, "high");
}

const MODEL_PROFILES: Record<ModelProfile, SwarmModelSet> = {
  "multi-model": {
    planner: neon("medium"),
    worker: claudeModel(SONNET, "high"),
    workerEscalation: claudeModel(OPUS, "high"),
    qaUi: neon("medium"),
    qaSystems: codex(ASTRA, "high"),
    upstreamSync: codex(ASTRA, "high"),
  },
  "claude-codex": {
    planner: claudeModel(OPUS, "medium"),
    worker: claudeModel(SONNET, "high"),
    workerEscalation: claudeModel(OPUS, "high"),
    qaUi: codex(ASTRA, "high"),
    qaSystems: codex(ASTRA, "high"),
    upstreamSync: codex(ASTRA, "high"),
  },
  "claude-only": {
    planner: claudeModel(OPUS, "medium"),
    worker: claudeModel(SONNET, "high"),
    workerEscalation: claudeModel(OPUS, "high"),
    qaUi: claudeModel(OPUS, "high"),
    qaSystems: claudeModel(OPUS, "high"),
    upstreamSync: claudeModel(OPUS, "high"),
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
 * Reads ~/.config/t3-workflow/local.json (fail-open, same shape as run-epic):
 *   { "modelProfile": "multi-model" | "claude-codex" | "claude-only",
 *     "models": { "planner", "worker", "workerEscalation", "qa", "upstreamSync", "builder": {instanceId, model, options?} } }
 * "worker" falls back to "builder" when unset. Precedence: input.qaModel (QA only) / input.workerPreset
 * ("persistent" -> Astra 6.3 persistent for first-pass worker) -> models.<role> -> modelProfile -> multi-model.
 * Without an explicit qa model, UI waves on greenfield repos get the profile's UI QA model and every other wave
 * the systems QA model (Astra 6.3 in multi-model).
 */
async function resolveModels(qaModelOverride: string | undefined, workerPreset?: WorkerPreset) {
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
  const plannerOverride = asModelSelection(overrides.planner);
  const qaOverride = qaModelOverride?.trim() ? resolveQaOverride(qaModelOverride.trim()) : asModelSelection(overrides.qa);
  const defaultWorker = asModelSelection(overrides.worker) ?? asModelSelection(overrides.builder) ?? base.worker;
  return {
    profile,
    plannerExplicit: plannerOverride !== null,
    planner: plannerOverride ?? base.planner,
    worker: workerPreset === "persistent" ? PERSISTENT_WORKER : defaultWorker,
    workerEscalation: asModelSelection(overrides.workerEscalation) ?? base.workerEscalation,
    qaExplicit: qaOverride !== null,
    qaUi: qaOverride ?? base.qaUi,
    qaSystems: qaOverride ?? base.qaSystems,
    upstreamSync: asModelSelection(overrides.upstreamSync) ?? base.upstreamSync,
  };
}
// </shared:swarm-models>

// <shared:swarm-commands>
const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const tailText = (s: string, n = 3000): string => (s.length > n ? s.slice(-n) : s);

// ---------- Commands ----------

function commandEnv(): NodeJS.ProcessEnv {
  const home = os.homedir();
  const extra = [path.join(home, ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin"];
  const current = process.env.PATH ?? "/usr/bin:/bin";
  return { ...process.env, PATH: [...extra, current].join(":"), BOAT_NO_UPDATE: "1", GIT_TERMINAL_PROMPT: "0" };
}

async function runCmd(cmd: string, args: ReadonlyArray<string>, timeoutMs = 120_000, cwd?: string): Promise<string> {
  const { stdout } = await execFileAsync(cmd, [...args], {
    env: commandEnv(),
    timeout: timeoutMs,
    maxBuffer: 32 * 1024 * 1024,
    ...(cwd ? { cwd } : {}),
  });
  return stdout.trim();
}

interface ProcResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** Runs a command to completion and reports its exit code (never throws on a non-zero exit). */
function runProc(cmd: string, args: ReadonlyArray<string>, opts: { timeoutMs: number; cwd?: string }): Promise<ProcResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, [...args], {
      env: commandEnv(),
      cwd: opts.cwd,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const cap = (buf: string, chunk: string) => {
      const s = buf + chunk;
      return s.length > 16 * 1024 * 1024 ? s.slice(-8 * 1024 * 1024) : s;
    };
    child.stdout.setEncoding("utf8").on("data", (c: string) => (stdout = cap(stdout, c)));
    child.stderr.setEncoding("utf8").on("data", (c: string) => (stderr = cap(stderr, c)));
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-(child.pid ?? 0), "SIGTERM");
      } catch {}
      setTimeout(() => {
        try {
          process.kill(-(child.pid ?? 0), "SIGKILL");
        } catch {}
      }, 5_000).unref();
    }, opts.timeoutMs);
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (timedOut) {
        reject(new Error(`${path.basename(cmd)} ${args[0] ?? ""} timed out after ${opts.timeoutMs}ms: ${tailText(stderr, 800)}`));
        return;
      }
      resolve({ code: code ?? -1, stdout, stderr });
    });
  });
}

function promise<A>(label: string, f: () => Promise<A>) {
  return Effect.tryPromise({ try: f, catch: (e: unknown) => new Error(`${label}: ${errText(e)}`) });
}

/** Like promise(), but never fails: a rejection becomes fallback(error). */
function safePromise<A>(label: string, f: () => Promise<A>, fallback: (e: unknown) => A) {
  return promise(label, async () => {
    try {
      return await f();
    } catch (e) {
      return fallback(e);
    }
  });
}
// </shared:swarm-commands>

// <shared:allowlist>
function normPath(p: unknown): string {
  let s = String(p ?? "").trim();
  while (s.startsWith("./")) s = s.slice(2);
  if (s.endsWith("/**")) s = s.slice(0, -2);
  return s;
}

function isUnder(p: string, entry: string): boolean {
  if (p === entry) return true;
  const dir = entry.endsWith("/") ? entry : `${entry}/`;
  return p.startsWith(dir);
}

function coveredBy(p: string, entries: ReadonlyArray<string>): boolean {
  const x = normPath(p).toLowerCase();
  if (!x) return false;
  return entries.some((e) => {
    const y = normPath(e).toLowerCase();
    return y !== "" && isUnder(x, y);
  });
}

const splitList = (v: string | undefined): string[] =>
  (v ?? "")
    .split(",")
    .map((s) => normPath(s))
    .filter(Boolean);
// </shared:allowlist>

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

// <shared:swarm-preflight>
// ---------- Host checks ----------

async function freeDiskGb(dir: string): Promise<number> {
  const out = await runCmd("df", ["-kP", dir], 10_000);
  const line = out.split("\n").filter(Boolean)[1] ?? "";
  const avail = Number(line.trim().split(/\s+/)[3]);
  if (!Number.isFinite(avail)) throw new Error(`could not parse df output: ${out}`);
  return avail / (1024 * 1024);
}

function boatRunner(): string {
  return process.env.T3BOAT_RUN_SCRIPT?.trim() || path.join(os.homedir(), "t3boat-run", "run-mcp.sh");
}

async function readAgentsMd(repo: string, sha: string): Promise<string | null> {
  try {
    return await runCmd("gh", ["api", `repos/${repo}/contents/AGENTS.md?ref=${sha}`, "-H", "Accept: application/vnd.github.raw"], 20_000);
  } catch {
    return null;
  }
}

// ---------- t3boat CLI (~/t3boat-run/run-mcp.sh) ----------

interface BoatSandbox {
  sandboxId: string;
  phase: string;
  createdAt: string;
  environmentId: string | null;
  projectId: string | null;
  workspacePath: string | null;
  repo: string | null;
  expectedSha: string | null;
  headSha: string | null;
}

function asSandbox(raw: unknown): BoatSandbox | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.sandboxId !== "string" || !r.sandboxId) return null;
  const str = (v: unknown) => (typeof v === "string" && v ? v : null);
  return {
    sandboxId: r.sandboxId,
    phase: typeof r.phase === "string" ? r.phase : "unknown",
    createdAt: typeof r.createdAt === "string" ? r.createdAt : "",
    environmentId: str(r.environmentId),
    projectId: str(r.projectId),
    workspacePath: str(r.workspacePath),
    repo: str(r.repo),
    expectedSha: str(r.expectedSha),
    headSha: str(r.headSha),
  };
}

// <swarm-guards> Pure helpers shared verbatim by run-swarm.ts and sync-upstream.ts (keep the two copies
// identical; scripts/fixtures/swarm/run.mjs extracts this block from both files and tests it offline).

/** The t3boat / boat call a failure came from: only `create` may read t3boat's deletion confirmation. */
type BoatOp = "create" | "resume" | "park" | "delete";

/** A finished CLI call; a timeout or a rejected promise is reported as code -1 (or timedOut). */
interface BoatOutcome {
  code: number;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
}

/**
 * capacity: refused before anything started (start or concurrency limit). setup: a configuration
 * refusal after which no VM is left (or t3boat confirmed it deleted the VM). ambiguous: a VM may exist
 * (timeout, rejected call, retained sandbox, failed deletion). already-gone: delete found no sandbox.
 */
type BoatErrorKind = "capacity" | "setup" | "error" | "ambiguous" | "already-gone";

/** t3boat's own progress line once a failed setup's sandbox is confirmed deleted (anchored, stderr only). */
const BOAT_SETUP_DELETED_RE = /^\[t3boat\] setup failed, sandbox deleted:/m;
/** Any sign the sandbox survived a failure. Always wins over a setup match: cleanup is never bypassed. */
const BOAT_RETAINED_RE =
  /delete failed|failed to delete|deleting sandbox\b[^\n]*\bfailed|sandbox left behind|sandbox retained|keeping sandbox|still exists|orphan/i;
const BOAT_CAPACITY_RE = /start limit:|concurrency limit|nextStartAt/i;
const BOAT_SETUP_RE = /repo-not-on-boat-env|exceeds the cap|T3BOAT_MAX_SIZE|BOAT_API_KEY|T3BOAT_ALLOWED_OWNERS|not allowed/i;
const BOAT_TRANSPORT_RE =
  /proxyconnect|no such host|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|network|dial tcp|i\/o timeout|TLS handshake|\bdns\b|configuration|profile/i;
const BOAT_NOT_FOUND_RE =
  /sandbox(?:\s+[A-Za-z0-9._-]+)?\s+(?:not found|does not exist)|no such sandbox|no managed sandbox|(?:\b404\b[^\n]*sandbox|sandbox[^\n]*\b404\b)/i;

/**
 * Classifies a failed t3boat / boat call. Only a real non-zero exit (code > 0, not timed out) is read
 * at all: a timeout or rejected promise is "ambiguous" on create (a VM may exist) and "error" on every
 * other call (delete fails closed, never "already-gone").
 */
function classifyBoatError(op: BoatOp, r: BoatOutcome): BoatErrorKind {
  const exited = r.code > 0 && r.timedOut !== true;
  if (!exited) return op === "create" ? "ambiguous" : "error";
  const text = `${r.stderr}\n${r.stdout}`;
  if (op === "delete") return BOAT_NOT_FOUND_RE.test(text) && !BOAT_TRANSPORT_RE.test(text) ? "already-gone" : "error";
  if (op === "create" && BOAT_RETAINED_RE.test(text)) return "ambiguous";
  if (BOAT_CAPACITY_RE.test(text)) return "capacity";
  if (op === "create" && BOAT_SETUP_DELETED_RE.test(r.stderr)) return "setup";
  if (op === "create" || op === "resume") return BOAT_SETUP_RE.test(text) ? "setup" : "error";
  return "error";
}

/**
 * Checks `boat env info <env> --json` for the repo and its clone branch. Returns null when the env
 * clones `repo` from `trunk`, else a setup: message with the exact fix. Never quotes the env's contents
 * (variables, secret files, setup scripts): an unknown response shape fails closed with no echo.
 */
function boatEnvRepoProblem(raw: unknown, boatEnv: string, repo: string, trunk: string): string | null {
  const fix = `boat env add-repo ${boatEnv} ${repo} --branch ${trunk}`;
  const shared = `(this mints a new version of the Boat environment "${boatEnv}" and changes what every sandbox on that env clones; if "${boatEnv}" is shared with other repos or branches, use a dedicated env instead)`;
  const env = raw && typeof raw === "object" ? (raw as Record<string, unknown>).environment : null;
  const rows = env && typeof env === "object" ? (env as Record<string, unknown>).selectedRepositories : null;
  if (!env || typeof env !== "object" || !Array.isArray(rows)) {
    return `setup: \`boat env info ${boatEnv} --json\` has an unknown response shape (no environment.selectedRepositories array); check the env by hand with \`boat env info ${boatEnv}\``;
  }
  const isDefault = (env as Record<string, unknown>).isDefault;
  if (isDefault !== true) {
    return isDefault === false
      ? `setup: the Boat environment "${boatEnv}" is not the account's default environment (isDefault: false), but the pinned t3boat CLI always creates VMs against the default environment; set T3_SWARM_BOAT_ENV to the default env or update the default env on Boat`
      : `setup: \`boat env info ${boatEnv} --json\` has an unknown response shape (environment.isDefault is not a boolean); check the env by hand with \`boat env info ${boatEnv}\``;
  }
  const want = repo.trim().toLowerCase();
  let row: Record<string, unknown> | null = null;
  for (const r of rows) {
    if (!r || typeof r !== "object") {
      return `setup: \`boat env info ${boatEnv} --json\` lists a repository entry of an unknown shape; check the env by hand with \`boat env info ${boatEnv}\``;
    }
    const name = (r as Record<string, unknown>).fullName;
    if (typeof name === "string" && name.trim().toLowerCase() === want) row = r as Record<string, unknown>;
  }
  if (!row) return `setup: ${repo} is not on the Boat environment "${boatEnv}", so VMs cannot clone it. Fix: \`${fix}\` ${shared}`;
  const branch = row.baseBranch;
  if (typeof branch !== "string" || !branch) {
    return `setup: the Boat environment "${boatEnv}" lists ${repo} without a baseBranch; check it with \`boat env info ${boatEnv}\` and fix it with \`${fix}\` ${shared}`;
  }
  if (branch !== trunk) {
    return `setup: the Boat environment "${boatEnv}" clones ${repo} from branch "${branch}", not trunk "${trunk}", so every VM would start from the wrong branch. Fix: \`${fix}\` ${shared}`;
  }
  return null;
}

/** Why a wave slug cannot name `t3-swarm/<slug>/...` refs, or null. git check-ref-format still runs on every ref. */
function waveSlugProblem(slug: string): string | null {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(slug)) return `"${slug}" must be a letter or digit followed by up to 63 letters, digits, ".", "_" or "-"`;
  if (slug.includes("..")) return `"${slug}" must not contain ".."`;
  if (slug.endsWith(".")) return `"${slug}" must not end with "."`;
  if (/\.lock$/i.test(slug)) return `"${slug}" must not end with ".lock"`;
  if (slug.toLowerCase() === "sync") return `"${slug}" is reserved for sync-upstream (t3-swarm/sync/...)`;
  return null;
}

/** Branch refs from `git ls-remote --heads` output ("<sha>\t<ref>" lines). */
function parseLsRemoteHeads(out: string): string[] {
  const refs: string[] = [];
  for (const line of out.split("\n")) {
    const ref = line.split("\t")[1]?.trim();
    if (ref && ref.startsWith("refs/heads/")) refs.push(ref);
  }
  return refs;
}

/**
 * Refs that would make pushing one of `planned` fail or collide: the same ref, a namespace ancestor
 * (a branch `t3-swarm` blocks `t3-swarm/x/...`), a descendant, or any ref already inside an `owned`
 * namespace (the run's own prefix must be empty). Each message names the blocking ref.
 */
function refNamespaceConflicts(existing: ReadonlyArray<string>, planned: ReadonlyArray<string>, owned: ReadonlyArray<string> = []): string[] {
  const out = new Set<string>();
  for (const e of existing) {
    for (const p of planned) {
      if (e === p) out.add(`${e} already exists (it is one of this run's refs)`);
      else if (p.startsWith(`${e}/`)) out.add(`${e} is a branch where this run needs the namespace ${e}/ (for ${p})`);
      else if (e.startsWith(`${p}/`)) out.add(`${e} sits under ${p}, which this run must create as a branch`);
    }
    for (const o of owned) if (e.startsWith(`${o}/`)) out.add(`${e} already exists inside this run's namespace ${o}/`);
  }
  return [...out];
}

/** The remediation text for a namespace conflict found on origin before any VM is created. */
function refConflictMessage(repo: string, conflicts: ReadonlyArray<string>): string {
  const ref = /^refs\/heads\/(\S+)/.exec(conflicts[0] ?? "")?.[1] ?? "<branch>";
  return (
    `setup: ref namespace conflict on origin (${repo}): ${conflicts.join("; ")}. Git cannot hold a branch and a namespace of the same name, ` +
    `so pushes would fail mid-run. Rename or delete the conflicting branch on origin (e.g. \`git push origin :${ref}\` once you have checked nobody needs it), then relaunch.`
  );
}

/** The capacity stop for a Mac mini below the free-disk floor: measured, required, and where to look. */
function diskStopMessage(freeGb: number, minGb: number, what: string): string {
  return (
    `capacity: only ${freeGb.toFixed(1)} GB free on the Mac mini; ${what} needs >= ${minGb} GB free in the home volume. ` +
    "Inspect before deleting anything: `du -sh ~/t3-refinery/*/*/* ~/.t3/worktrees/* 2>/dev/null | sort -h | tail -20`. " +
    "Per-run clones under ~/t3-refinery/ belong to their runs (a finished run removes its own), and ~/.t3/worktrees/ holds T3 thread worktrees: " +
    "remove only what you have confirmed is finished, then relaunch."
  );
}
// </swarm-guards>

/**
 * The Boat environment every VM clones from must hold the repo on its trunk. Read-only: a shared env is
 * never mutated here (no `boat env add-repo`); a missing repo or another baseBranch stops the run with
 * the exact fix. t3boat's CLI `create` (the pinned t3boat) takes no environment flag, so VMs clone from
 * the account's default Boat environment, "base"; T3_SWARM_BOAT_ENV names it only when the account's
 * default env is called something else. (local.json `boatEnv` is the MCP boatEnvironment, which the CLI
 * never passes, so it is not what VMs clone from.)
 */
async function boatEnvPreflight(repo: string, trunk: string): Promise<string | null> {
  const boatEnv = process.env.T3_SWARM_BOAT_ENV?.trim() || "base";
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(boatEnv)) return `setup: T3_SWARM_BOAT_ENV "${boatEnv}" is not a Boat environment name`;
  let r: ProcResult;
  try {
    r = await runProc("boat", ["env", "info", boatEnv, "--json", "--no-update"], { timeoutMs: 90_000 });
  } catch {
    return `setup: \`boat env info ${boatEnv} --json\` did not finish (timeout or spawn error); check \`boat env info ${boatEnv}\` by hand`;
  }
  if (r.code !== 0) {
    // Only boat's first error line: never the response body (it can carry env variables or scripts).
    const firstLine = (r.stderr.trim().split("\n")[0] ?? "").slice(0, 200);
    return `setup: \`boat env info ${boatEnv} --json\` exited ${r.code}${firstLine ? `: ${firstLine}` : ""}`;
  }
  let json: unknown = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    json = null;
  }
  return boatEnvRepoProblem(json, boatEnv, repo, trunk);
}

/**
 * Before any VM exists: every ref the run will push passes `git check-ref-format`, and no branch on
 * origin shares its namespace (`git ls-remote --heads`). `alsoExisting` adds refs the run will create
 * or move that may not exist yet. Stale local remote-tracking refs are never touched here.
 */
async function refPreflight(repo: string, planned: ReadonlyArray<string>, owned: ReadonlyArray<string>, alsoExisting: ReadonlyArray<string> = []): Promise<string | null> {
  for (const ref of [...planned, ...owned]) {
    const r = await runProc("git", ["check-ref-format", ref], { timeoutMs: 10_000 });
    if (r.code !== 0) return `setup: the generated ref "${ref}" is not a valid git ref name (git check-ref-format)`;
  }
  const out = await runCmd(
    "git",
    ["-c", "credential.helper=", "-c", "credential.helper=!gh auth git-credential", "ls-remote", "--heads", `https://github.com/${repo}.git`],
    120_000,
  );
  const conflicts = refNamespaceConflicts([...parseLsRemoteHeads(out), ...alsoExisting], planned, owned);
  return conflicts.length > 0 ? refConflictMessage(repo, conflicts) : null;
}

async function boatCli(args: ReadonlyArray<string>, timeoutMs: number): Promise<ProcResult & { json: unknown }> {
  const r = await runProc(boatRunner(), args, { timeoutMs });
  let json: unknown = null;
  try {
    json = JSON.parse(r.stdout.trim());
  } catch {
    json = null;
  }
  return { ...r, json };
}

async function boatDoctor(vmSize: string) {
  const block = (problem: string) => ({ problem, boatMaxSize: null });
  const runner = boatRunner();
  if (!existsSync(runner)) return block(`setup: t3boat launcher ${runner} not found (set T3BOAT_RUN_SCRIPT)`);
  const doctor = await boatCli(["doctor"], 120_000);
  const report = doctor.json as { ok?: boolean; checks?: Array<{ name?: string; status?: string; detail?: string; fix?: string }>; settings?: { maxSize?: string } } | null;
  if (!report || typeof report !== "object") return block(`setup: t3boat doctor gave no report: ${tailText(doctor.stderr || doctor.stdout, 800)}`);
  if (report.ok !== true) {
    const failing = (report.checks ?? []).filter((c) => c.status === "fail").map((c) => `${c.name}: ${c.detail}${c.fix ? ` (fix: ${c.fix})` : ""}`);
    return block(`setup: t3boat doctor failed: ${failing.join("; ") || "see `run-mcp.sh doctor`"}`);
  }
  const boatMaxSize = report.settings?.maxSize ?? "small";
  if (SIZES.indexOf(vmSize) > SIZES.indexOf(boatMaxSize)) {
    return block(
      `setup: vmSize ${vmSize} exceeds the t3boat cap T3BOAT_MAX_SIZE=${boatMaxSize}. Fix: add \`export T3BOAT_MAX_SIZE=${vmSize}\` to ~/t3boat-run/run-mcp.sh, or launch with vmSize "${boatMaxSize}".`,
    );
  }
  return { problem: null, boatMaxSize };
}
// </shared:swarm-preflight>

/** The sync run's working-ref namespace on origin: t3-swarm/sync/<run> (candidate, probe). */
function syncRefBase(runId: string): string {
  return `t3-swarm/sync/${runId}`;
}

const IS_SWARM_WAVE = false;
// <shared:vm-ledger>
// ---------- Crash-safe VM leases (T3.store) ----------
//
// Every VM is a lease in T3.store. Spend admission (maxVmCreates, maxVmMinutes) is ONE atomic
// read-modify-write of the ledger that also records the activation and its minute reservation, so
// parallel workers can never collectively overshoot. Minutes count from acquisition (provisioning
// included); a running lease holds max(elapsed, reservation) until it is parked or destroyed. The
// sandbox id is persisted the moment `t3boat create` returns it, before anything else is checked.

const CREATE_TIMEOUT_MS = 40 * 60_000;
const RESUME_TIMEOUT_MS = 20 * 60_000;
/** The smallest activation the ledger admits; a smaller remainder of maxVmMinutes counts as exhausted. */
const MIN_VM_GRANT_MINUTES = 10;
/** A VM handed out with less usable budget than this (after provisioning) is parked and reported as vm-budget. */
const MIN_VM_USABLE_MINUTES = 5;
const SETUP_PHASES = new Set(["creating", "installing", "starting", "linking"]);

const VmLeaseSchema = Schema.Struct({
  slotId: Schema.String,
  sandboxId: Schema.NullOr(Schema.String),
  environmentId: Schema.NullOr(Schema.String),
  projectId: Schema.NullOr(Schema.String),
  workspacePath: Schema.NullOr(Schema.String),
  ownerRunId: Schema.String,
  leaseGeneration: Schema.Number,
  state: Schema.Literals(["creating", "ready", "parked", "destroyed", "delete-failed"]),
  repo: Schema.String,
  expectedSha: Schema.String,
  requestedAt: Schema.String,
  /** Start of the current activation (acquisition or resume request); null while parked or gone. */
  activeSince: Schema.NullOr(Schema.String),
  /** Minutes banked by settled activations. */
  activeMinutes: Schema.Number,
  /** Minutes reserved for the current activation (0 when settled). */
  reservedMinutes: Schema.Number,
  error: Schema.NullOr(Schema.String),
});

const VmLedgerSchema = Schema.Struct({ creates: Schema.Number, leases: Schema.Array(VmLeaseSchema) });

const VmStepResult = Schema.Struct({
  ok: Schema.Boolean,
  kind: Schema.String,
  message: Schema.String,
  lease: Schema.NullOr(VmLeaseSchema),
  /** Whole minutes the caller may still use this VM for (0 unless ok); recorded, so replay sees the same value. */
  budgetMinutes: Schema.Number,
});

type VmLease = typeof VmLeaseSchema.Type;
type VmLedger = typeof VmLedgerSchema.Type;
type VmStepOut = typeof VmStepResult.Type;

interface VmContext {
  runId: string;
  ledgerKey: string;
  spec: { repo: string; ref: string; expectedSha: string; size: string };
  limits: { maxVmCreates: number; maxVmMinutes: number };
  reserveVerifier?: boolean;
  deadline?: number;
  authorize?: () => any;
  onChange: (ledger: VmLedger) => any;
}

const EMPTY_LEDGER: VmLedger = { creates: 0, leases: [] };
const vmOk = (lease: VmLease | null, message = "ok", budgetMinutes = 0): VmStepOut => ({ ok: true, kind: "ok", message, lease, budgetMinutes });
const vmFail = (kind: string, message: string, lease: VmLease | null = null): VmStepOut => ({ ok: false, kind, message, lease, budgetMinutes: 0 });

/** The run's stop reason for a VM step that failed. */
function vmStopReason(out: VmStepOut, what: string): string {
  return out.kind === "vm-recovery-ambiguous" ? `vm-recovery-ambiguous: ${what}: ${out.message}` : `blocked: ${out.kind}; ${what}: ${out.message}`;
}

/** A T3 agent timeout that never outlives the VM minutes the lease was granted. */
function agentTimeout(budgetMinutes: number, capMinutes: number): string {
  return `${Math.max(1, Math.min(capMinutes, Math.floor(budgetMinutes) - 2))} minutes`;
}

function latestLease(ledger: VmLedger, slotId: string): VmLease | null {
  let best: VmLease | null = null;
  for (const l of ledger.leases) if (l.slotId === slotId && (!best || l.leaseGeneration > best.leaseGeneration)) best = l;
  return best;
}

function replaceLease(ledger: VmLedger, lease: VmLease): VmLedger {
  return {
    creates: ledger.creates,
    leases: ledger.leases.map((l) => (l.slotId === lease.slotId && l.leaseGeneration === lease.leaseGeneration ? lease : l)),
  };
}

function elapsedMinutes(since: string | null, nowMs: number): number {
  if (!since) return 0;
  const t = Date.parse(since);
  return Number.isFinite(t) ? Math.max(0, (nowMs - t) / 60_000) : 0;
}

/**
 * Minutes the run has used or holds: banked minutes plus, per running lease, max(elapsed, reservation).
 * "Running" covers creating, ready and delete-failed leases (a VM whose deletion failed may still run,
 * so its reservation is released only once it is confirmed parked or destroyed), plus a parked lease
 * whose resume was just admitted.
 */
function vmMinutesCommitted(ledger: VmLedger, nowMs: number): number {
  return ledger.leases.reduce(
    (sum, l) => sum + l.activeMinutes + (l.activeSince ? Math.max(elapsedMinutes(l.activeSince, nowMs), l.reservedMinutes) : 0),
    0,
  );
}

/** A lease that stopped running: its minutes are banked and its activation and reservation cleared. */
function settleMinutes(lease: VmLease, nowMs: number): VmLease {
  return { ...lease, activeMinutes: lease.activeMinutes + elapsedMinutes(lease.activeSince, nowMs), activeSince: null, reservedMinutes: 0 };
}

/** Minutes left of the lease's current reservation. */
function leaseBudget(lease: VmLease, nowMs: number): number {
  return lease.activeSince ? lease.reservedMinutes - elapsedMinutes(lease.activeSince, nowMs) : 0;
}

function ledgerEntry(key: string) {
  return store.entry(key, VmLedgerSchema);
}

function readLedger(ctx: VmContext) {
  return Effect.map(ledgerEntry(ctx.ledgerKey).get, (o: any) => (Option.isSome(o) ? (o.value as VmLedger) : EMPTY_LEDGER));
}

function updateLedger(ctx: VmContext, f: (l: VmLedger) => VmLedger) {
  return Effect.gen(function* () {
    const res = yield* ledgerEntry(ctx.ledgerKey).update((cur: any) => f(Option.isSome(cur) ? (cur.value as VmLedger) : EMPTY_LEDGER));
    const next: VmLedger = Option.isSome(res) ? (res.value as VmLedger) : EMPTY_LEDGER;
    yield* ctx.onChange(next);
    return next;
  });
}

type Admission = { ok: true; lease: VmLease; grant: number; remaining: number } | { ok: false; message: string };

/**
 * Spend admission in ONE atomic ledger update: checks maxVmCreates (create) and the minutes left of
 * maxVmMinutes after every running lease's commitment, then records the activation with its
 * reservation: a new "creating" intent (create) or the slot's latest lease re-activated (resume or
 * renew; it banks what it used so far first). Nothing is written when admission is refused.
 */
function admitVm(ctx: VmContext, slotId: string, desiredMinutes: number, create: boolean) {
  return Effect.gen(function* () {
    if (ctx.authorize && !(yield* ctx.authorize())) return { ok: false, message: "Mission stopped or expired" };
    // t3boat resume reuses the original --max-ttl. Never reactivate a parked
    // Mission sandbox under a shorter reservation than the provider can enforce.
    const ceiling = ctx.deadline === undefined ? null : store.entry(`mission-ttl/${ctx.runId}/${slotId}`, Schema.Number);
    const priorCap = ceiling && !create ? yield* ceiling.get : null;
    let decision = { ok: false, message: "the VM ledger update did not run" } as Admission;
    yield* updateLedger(ctx, (l) => {
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const current = latestLease(l, slotId);
      const reserveCreate = ctx.reserveVerifier === true && slotId !== "verifier" &&
        !l.leases.some((lease) => lease.slotId === "verifier" && (lease.state === "ready" || lease.state === "parked"));
      if (create && l.creates + Number(reserveCreate) >= ctx.limits.maxVmCreates) {
        const usage = IS_SWARM_WAVE ? `${l.creates} used, ${Number(reserveCreate)} reserved` : `${l.creates} VM creates this run`;
        decision = { ok: false, message: `maxVmCreates ${ctx.limits.maxVmCreates} reached (${usage})` };
        return l;
      }
      if (!create && !current) {
        decision = { ok: false, message: `no VM lease for slot ${slotId}` };
        return l;
      }
      const base = !create && current ? replaceLease(l, settleMinutes(current, nowMs)) : l;
      const remaining = ctx.limits.maxVmMinutes - vmMinutesCommitted(base, nowMs);
      // Hold back a verifier activation atomically, even during parallel worker admission.
      const reserve = ctx.reserveVerifier && slotId !== "verifier" ? MIN_VM_GRANT_MINUTES : 0;
      const clockLimit = ctx.deadline === undefined ? Infinity : (ctx.deadline - nowMs) / 60_000;
      const grant = Math.floor(Math.min(desiredMinutes, remaining - reserve, clockLimit));
      if (ceiling && !create && current?.state === "parked" &&
          (!priorCap || !Option.isSome(priorCap) || priorCap.value > grant)) {
        decision = { ok: false, message: "Original sandbox lifetime exceeds Mission grant. Resume refused." };
        return l;
      }
      if (grant < MIN_VM_GRANT_MINUTES) {
        decision = {
          ok: false,
          message: `maxVmMinutes ${ctx.limits.maxVmMinutes} exhausted (${Math.ceil(ctx.limits.maxVmMinutes - remaining)} committed, ${Math.max(0, Math.floor(remaining))} left; an activation needs >= ${MIN_VM_GRANT_MINUTES})`,
        };
        return l;
      }
      if (create) {
        const intent: VmLease = {
          slotId,
          sandboxId: null,
          environmentId: null,
          projectId: null,
          workspacePath: null,
          ownerRunId: ctx.runId,
          leaseGeneration: (current?.leaseGeneration ?? 0) + 1,
          state: "creating",
          repo: ctx.spec.repo,
          expectedSha: ctx.spec.expectedSha,
          requestedAt: nowIso,
          activeSince: nowIso,
          activeMinutes: 0,
          reservedMinutes: grant,
          error: null,
        };
        decision = { ok: true, lease: intent, grant, remaining };
        return { creates: l.creates + 1, leases: [...l.leases, intent] };
      }
      const activated: VmLease = { ...settleMinutes(current as VmLease, nowMs), activeSince: nowIso, reservedMinutes: grant };
      decision = { ok: true, lease: activated, grant, remaining };
      return replaceLease(l, activated);
    });
    if (ceiling && create && decision.ok) yield* ceiling.set(decision.grant);
    return decision;
  });
}

const normRepoName = (r: string): string =>
  r.trim().toLowerCase().replace(/^https?:\/\/github\.com\//, "").replace(/\.git$/, "").replace(/\/+$/, "");

async function boatList(requireTracked = false): Promise<BoatSandbox[]> {
  const r = await boatCli(["list"], 120_000);
  if (r.code !== 0 || !r.json || typeof r.json !== "object") throw new Error(`t3boat list failed: ${tailText(r.stderr || r.stdout, 800)}`);
  const { sandboxes: rows, untracked } = r.json as Record<string, unknown>;
  if (requireTracked && (!Array.isArray(untracked) || untracked.length)) {
    throw new Error("Cannot rule out untracked Boat sandboxes for an interrupted create");
  }
  // A malformed answer is never read as "no sandboxes": recovery and cleanup would then close leases blind.
  if (!Array.isArray(rows)) throw new Error(`t3boat list returned no sandboxes array: ${tailText(r.stdout, 800)}`);
  const parsed = rows.map(asSandbox);
  if (parsed.some((s) => s === null)) throw new Error(`t3boat list returned a sandbox row without a sandboxId: ${tailText(r.stdout, 800)}`);
  return parsed as BoatSandbox[];
}

/**
 * Sandboxes in `t3boat list` that could be the one an interrupted create made for `lease`: same repo
 * and pinned commit (or unknown), created since its intent (or unknown), and claimed by no lease of the
 * run. Ownership across parallel slots is never guessed from this list; it only names candidates.
 */
function unclaimedFor(rows: ReadonlyArray<BoatSandbox>, ledger: VmLedger, lease: VmLease): BoatSandbox[] {
  const claimed = new Set(ledger.leases.filter((l) => l.sandboxId).map((l) => l.sandboxId as string));
  const since = Date.parse(lease.requestedAt) - 120_000;
  return rows.filter(
    (s) =>
      (s.repo === null || normRepoName(s.repo) === normRepoName(lease.repo)) &&
      (s.expectedSha === null || s.expectedSha === lease.expectedSha) &&
      s.phase !== "destroying" &&
      !(Date.parse(s.createdAt) < since) &&
      !claimed.has(s.sandboxId),
  );
}

/**
 * `t3boat destroy`; only when t3boat says the sandbox is not one it manages does this fall back to
 * `boat delete`. A refusal (protected, unverifiable, transport error) is never bypassed.
 */
async function destroyOne(sandboxId: string): Promise<{ ok: boolean; message: string }> {
  const first = await boatCli(["destroy", sandboxId], 10 * 60_000);
  if (first.code === 0) return { ok: true, message: "destroyed" };
  const firstText = `${first.stderr}${first.stdout}`.trim();
  if (!(first.code > 0 && /no managed sandbox/i.test(firstText))) return { ok: false, message: tailText(`t3boat destroy refused or failed: ${firstText}`, 1500) };
  let second: ProcResult;
  try {
    second = await runProc("boat", ["delete", "--yes", "--no-update", sandboxId], { timeoutMs: 120_000 });
  } catch (e) {
    return { ok: false, message: tailText(`t3boat destroy: ${firstText} | boat delete error: ${errText(e)}`, 1500) };
  }
  if (second.code === 0) return { ok: true, message: "deleted with boat delete (not managed by t3boat)" };
  const secondText = `${second.stderr}${second.stdout}`.trim();
  // Only an explicit sandbox-specific not-found exit means the sandbox is gone; DNS, proxy, config and
  // transport errors ("no such host", "proxyconnect tcp: 404", "profile does not exist", ...), timeouts
  // and rejected calls fail cleanup (classifyBoatError("delete", ...)).
  if (classifyBoatError("delete", second) === "already-gone") return { ok: true, message: "already gone" };
  return { ok: false, message: tailText(`t3boat destroy: ${firstText} | boat delete: ${secondText}`, 1500) };
}

function createArgs(spec: VmContext["spec"], grant: number, remaining: number, keepAlive: boolean): string[] {
  const minutes = (n: number) => Math.min(24 * 60, Math.max(5, Math.floor(n)));
  // A keep-alive VM (verifier) renews its TTL even while idle, up to a ceiling of the run's remaining
  // budget; a worker VM is renewed only while its thread is busy, up to its own reservation.
  const maxTtl = minutes(keepAlive ? remaining : grant);
  const ttl = Math.min(maxTtl, minutes(keepAlive ? grant : Math.min(60, grant)));
  return [
    "create",
    "--repo",
    `https://github.com/${spec.repo}.git`,
    "--ref",
    spec.ref,
    "--expected-sha",
    spec.expectedSha,
    "--size",
    spec.size,
    "--ttl",
    String(ttl),
    "--max-ttl",
    String(maxTtl),
    "--no-snapshot",
    ...(keepAlive ? ["--keep-alive"] : []),
  ];
}

/** Hands a running lease to the caller with its remaining budget; too little left parks it as vm-budget. */
function handOut(ctx: VmContext, lease: VmLease, message: string) {
  return Effect.gen(function* () {
    const budget = Math.floor(leaseBudget(lease, Date.now()));
    if (budget >= MIN_VM_USABLE_MINUTES) return vmOk(lease, message, budget);
    yield* parkVm(ctx, lease.slotId);
    return vmFail("vm-budget", `only ${Math.max(0, budget)} of the VM's reserved minutes are left (maxVmMinutes ${ctx.limits.maxVmMinutes})`, lease);
  });
}

/** Destroys a VM the run cannot use and records the result on its lease. */
function discardVm(ctx: VmContext, lease: VmLease, kind: string, message: string) {
  return Effect.gen(function* () {
    const id = lease.sandboxId as string;
    const res: { ok: boolean; message: string } = yield* safePromise("destroy VM", () => destroyOne(id), (e) => ({ ok: false, message: errText(e) }));
    const settled = settleMinutes(lease, Date.now());
    yield* updateLedger(ctx, (l) =>
      replaceLease(l, res.ok ? { ...settled, state: "destroyed", error: message } : { ...lease, state: "delete-failed", error: `${message}; destroy failed: ${res.message}` }),
    );
    return vmFail(kind, res.ok ? message : `${message} (destroying ${id} failed: ${res.message})`, lease);
  });
}

// A workflow replay can interrupt the Effect while its detached CLI promise keeps running.
// Record only a definitive result inside that promise, before returning to the Effect.
// Never use a repo/SHA match alone to assign ownership across concurrent creates.
function receiptDir(ctx: VmContext): string {
  const run = createHash("sha256").update(ctx.ledgerKey).digest("hex");
  return path.join(os.homedir(), ".local", "state", "t3-workflow", "creates", run);
}

function receiptFile(ctx: VmContext, lease: VmLease): string {
  const key = [lease.ownerRunId, lease.slotId, lease.leaseGeneration, lease.requestedAt, lease.repo, lease.expectedSha];
  return path.join(receiptDir(ctx), createHash("sha256").update(JSON.stringify(key)).digest("hex") + ".json");
}

async function recordCreate(ctx: VmContext, lease: VmLease, result: ProcResult & { json: unknown }) {
  const sandbox = asSandbox(result.json);
  const deleted = !sandbox && BOAT_SETUP_DELETED_RE.test(result.stderr) && classifyBoatError("create", result) === "setup";
  if (!deleted && !(result.code === 0 && sandbox)) return;
  await mkdir(receiptDir(ctx), { recursive: true, mode: 0o700 });
  await writeFile(receiptFile(ctx, lease), JSON.stringify({ sandboxId: sandbox?.sandboxId ?? null, deleted }),
    { mode: 0o600, flag: "wx" });
}

function reconcileReceipt(ctx: VmContext, lease: VmLease) {
  return Effect.gen(function* () {
    if (lease.sandboxId || lease.state !== "creating" || lease.ownerRunId !== ctx.runId) return lease;
    const receipt = yield* safePromise("read create receipt", async () => {
      const data = JSON.parse(await readFile(receiptFile(ctx, lease), "utf8"));
      if (data.deleted === true && data.sandboxId === null) return { deleted: true, sandboxId: null };
      if (data.deleted === false && typeof data.sandboxId === "string" && data.sandboxId) return { deleted: false, sandboxId: data.sandboxId };
      return null;
    }, () => null);
    if (!receipt) return lease;
    const recovered: VmLease = receipt.deleted
      ? { ...settleMinutes(lease, Date.now()), state: "destroyed", error: "t3boat confirmed deletion after setup failed" }
      : { ...lease, sandboxId: receipt.sandboxId };
    yield* updateLedger(ctx, (l) => replaceLease(l, recovered));
    return recovered;
  });
}

/** Admits, creates and validates a new VM for the slot; the sandbox id is stored as soon as t3boat returns one. */
function createVm(ctx: VmContext, slotId: string, desiredMinutes: number, keepAlive: boolean) {
  return Effect.gen(function* () {
    const adm: Admission = yield* admitVm(ctx, slotId, desiredMinutes, true);
    if (!adm.ok) return vmFail("vm-budget", adm.message);
    const intent = adm.lease;
    const r = yield* safePromise(
      "t3boat create",
      async () => {
        const result = await boatCli(createArgs(ctx.spec, adm.grant, ctx.deadline ? adm.grant : adm.remaining, keepAlive), Math.min(CREATE_TIMEOUT_MS, adm.remaining * 60_000));
        // A disk error must not swallow the actual create result. The ledger remains authoritative.
        await recordCreate(ctx, intent, result).catch(() => undefined);
        return result;
      },
      (e) => ({ code: -1, stdout: "", stderr: errText(e), json: null }),
    );
    const sb = asSandbox(r.json);
    let lease: VmLease = intent;
    if (sb) {
      lease = { ...intent, sandboxId: sb.sandboxId, workspacePath: sb.workspacePath };
      const persisted = lease;
      yield* updateLedger(ctx, (l) => replaceLease(l, persisted));
    }
    const text = `${r.stderr}\n${r.stdout}`;
    if (r.code !== 0 || !sb) {
      // r.code -1 is a timeout or a rejected call: always ambiguous (classifyBoatError gates on code > 0).
      const kind = r.code !== 0 ? classifyBoatError("create", r) : "error";
      const message = r.code !== 0 ? tailText(text.trim(), 1500) : `t3boat create returned no sandbox: ${tailText(r.stdout, 800)}`;
      // With a sandbox id the VM is always destroyed here, whatever the classification said.
      if (sb) return yield* discardVm(ctx, lease, kind === "ambiguous" ? "error" : kind, message);
      if (kind === "capacity" || kind === "setup") {
        // t3boat refused before creating anything (start limit, size cap, credentials), or confirmed on
        // stderr that it deleted the sandbox of a failed setup; a retained or undeleted sandbox is "ambiguous".
        yield* updateLedger(ctx, (l) => replaceLease(l, { ...settleMinutes(intent, Date.now()), state: "destroyed", error: message }));
        // Retry only an explicit transient transport failure after confirmed deletion.
        if (IS_SWARM_WAVE && kind === "setup" && /^\[t3boat\] setup failed, sandbox deleted:.*\b(?:ECONNRESET|ETIMEDOUT|EAI_AGAIN)\b/m.test(r.stderr)) {
          return vmFail("transient-setup", message);
        }
        return vmFail(kind, message);
      }
      // Unknown whether a VM exists: the intent stays "creating" (no sandbox id) so cleanup reconciles it,
      // and the run stops as vm-recovery-ambiguous instead of treating it as an ordinary failure.
      const unresolved: VmLease = { ...intent, error: message };
      yield* updateLedger(ctx, (l) => replaceLease(l, unresolved));
      return vmFail(
        "vm-recovery-ambiguous",
        `slot ${slotId}: t3boat create ended without a sandbox id and its outcome is unknown (${message}). A VM may exist: inspect \`run-mcp.sh list\` and destroy orphans by hand.`,
        unresolved,
      );
    }
    if (!sb.environmentId || !sb.projectId) {
      return yield* discardVm(ctx, lease, "error", `t3boat create returned no environment/project for ${sb.sandboxId}: ${tailText(r.stdout, 800)}`);
    }
    if (sb.headSha && sb.headSha !== ctx.spec.expectedSha) {
      return yield* discardVm(ctx, lease, "error", `VM ${sb.sandboxId} checked out ${sb.headSha}, expected ${ctx.spec.expectedSha}`);
    }
    const ready: VmLease = { ...lease, environmentId: sb.environmentId, projectId: sb.projectId, workspacePath: sb.workspacePath, state: "ready", error: null };
    yield* updateLedger(ctx, (l) => replaceLease(l, ready));
    return yield* handOut(ctx, ready, "created");
  });
}

/** Parks the slot's ready VM (guarded by owner run and lease generation); a no-op otherwise. */
function parkVm(ctx: VmContext, slotId: string) {
  return Effect.gen(function* () {
    const ledger: VmLedger = yield* readLedger(ctx);
    const lease = latestLease(ledger, slotId);
    if (!lease || lease.ownerRunId !== ctx.runId || lease.state !== "ready" || !lease.sandboxId) return vmOk(lease, "nothing to park");
    const r = yield* promise("t3boat park", () => boatCli(["park", lease.sandboxId as string], 10 * 60_000));
    if (r.code !== 0) {
      const message = tailText(`${r.stderr}${r.stdout}`.trim(), 1000);
      yield* updateLedger(ctx, (l) => replaceLease(l, { ...lease, error: `park failed: ${message}` }));
      return vmFail("error", message, lease);
    }
    const parked: VmLease = { ...settleMinutes(lease, Date.now()), state: "parked", error: null };
    yield* updateLedger(ctx, (l) => replaceLease(l, parked));
    return vmOk(parked);
  });
}

/**
 * Re-activates the slot's VM with a fresh reservation (atomic admission first): a ready VM is renewed
 * in place, a parked one is resumed (boat hands back a NEW environmentId/projectId, recorded on the
 * lease). Resume keeps the create's keep-alive and per-activation --max-ttl.
 */
function resumeVm(ctx: VmContext, slotId: string, desiredMinutes: number) {
  return Effect.gen(function* () {
    const ledger: VmLedger = yield* readLedger(ctx);
    const lease = latestLease(ledger, slotId);
    if (!lease || lease.ownerRunId !== ctx.runId || !lease.sandboxId) return vmFail("error", `no VM lease for slot ${slotId}`);
    if (lease.state !== "ready" && lease.state !== "parked") return vmFail("error", `VM for slot ${slotId} is ${lease.state}`, lease);
    const adm: Admission = yield* admitVm(ctx, slotId, desiredMinutes, false);
    if (!adm.ok) return vmFail("vm-budget", adm.message, lease);
    if (lease.state === "ready") return yield* handOut(ctx, adm.lease, "renewed");
    const r = yield* promise("t3boat resume", () => boatCli(["resume", lease.sandboxId as string], Math.min(RESUME_TIMEOUT_MS, adm.remaining * 60_000)));
    const text = `${r.stderr}\n${r.stdout}`;
    const sb = r.code === 0 ? asSandbox(r.json) : null;
    if (!sb || !sb.environmentId || !sb.projectId) {
      const kind = r.code === 0 ? "error" : classifyBoatError("resume", r);
      const message = tailText(text.trim(), 1500);
      // The provisioning minutes are banked; the lease stays parked.
      yield* updateLedger(ctx, (l) => replaceLease(l, { ...settleMinutes(adm.lease, Date.now()), error: `resume failed: ${message}` }));
      return vmFail(kind, message, lease);
    }
    const ready: VmLease = {
      ...adm.lease,
      environmentId: sb.environmentId,
      projectId: sb.projectId,
      workspacePath: sb.workspacePath ?? lease.workspacePath,
      state: "ready",
      error: null,
    };
    yield* updateLedger(ctx, (l) => replaceLease(l, ready));
    return yield* handOut(ctx, ready, "resumed");
  });
}

/**
 * Replay of a lease left "creating". With a recorded sandbox id the VM is looked up by that id and
 * adopted or discarded. A missing local record alone cannot authorize a replacement. Never guess
 * which parallel slot owns an unclaimed sandbox. Name the candidates for manual cleanup.
 */
function recoverCreate(ctx: VmContext, ledger: VmLedger, intent: VmLease, desiredMinutes: number) {
  return Effect.gen(function* () {
    const initial: VmLease = yield* reconcileReceipt(ctx, intent);
    if (initial.state === "destroyed") return vmFail("setup", initial.error ?? "setup failed", initial);
    const rows: BoatSandbox[] = yield* promise("t3boat list", () => boatList());
    // A slow list may overlap the original command finishing.
    const prior: VmLease = yield* reconcileReceipt(ctx, initial);
    if (prior.state === "destroyed") return vmFail("setup", prior.error ?? "setup failed", prior);
    if (!prior.sandboxId) {
      const ids = unclaimedFor(rows, ledger, prior).map((s) => `${s.sandboxId} (${s.phase}, created ${s.createdAt || "?"})`);
      return vmFail(
        "vm-recovery-ambiguous",
        `slot ${prior.slotId}: a t3boat create started at ${prior.requestedAt} was interrupted before it returned a sandbox id. Unclaimed ${prior.repo}@${prior.expectedSha.slice(0, 12)} sandboxes: ${ids.join(", ") || "none listed yet (the create may still be running)"}. The run does not guess which slot owns one: inspect them with \`run-mcp.sh list\` and destroy orphans by hand.`,
        prior,
      );
    }
    const sb = rows.find((s) => s.sandboxId === prior.sandboxId);
    if (!sb) {
      return vmFail("vm-recovery-ambiguous", `slot ${prior.slotId}: recorded VM absent from local list, awaiting exact-ID cleanup`, prior);
    }
    if (SETUP_PHASES.has(sb.phase)) return vmFail("error", `VM ${sb.sandboxId} for slot ${prior.slotId} is still ${sb.phase} after an interrupted create`, prior);
    const usable =
      (sb.phase === "ready" || sb.phase === "parked") &&
      Boolean(sb.environmentId && sb.projectId) &&
      (!sb.headSha || sb.headSha === prior.expectedSha) &&
      (!sb.expectedSha || sb.expectedSha === prior.expectedSha);
    if (!usable) return yield* discardVm(ctx, prior, "error", `VM ${sb.sandboxId} (${sb.phase}) from an interrupted create is unusable`);
    const adopted: VmLease = {
      ...prior,
      environmentId: sb.environmentId,
      projectId: sb.projectId,
      workspacePath: sb.workspacePath ?? prior.workspacePath,
      state: sb.phase === "parked" ? "parked" : "ready",
      error: null,
    };
    const recorded = adopted.state === "parked" ? settleMinutes(adopted, Date.now()) : adopted;
    yield* updateLedger(ctx, (l) => replaceLease(l, recorded));
    return yield* resumeVm(ctx, prior.slotId, desiredMinutes);
  });
}

/**
 * Hands the slot a running VM with a fresh reservation of up to desiredMinutes: renews a ready lease,
 * resumes a parked one, recovers an interrupted create, or (when opts.create) creates a new VM.
 */
function ensureVm(ctx: VmContext, slotId: string, desiredMinutes: number, opts: { create: boolean; keepAlive: boolean }) {
  return Effect.gen(function* () {
    const ledger: VmLedger = yield* readLedger(ctx);
    const prior = latestLease(ledger, slotId);
    if (prior && prior.ownerRunId === ctx.runId && (prior.state === "ready" || prior.state === "parked")) {
      return (yield* resumeVm(ctx, slotId, desiredMinutes)) as VmStepOut;
    }
    if (prior && prior.ownerRunId === ctx.runId && prior.state === "creating") {
      return (yield* recoverCreate(ctx, ledger, prior, desiredMinutes)) as VmStepOut;
    }
    if (!opts.create) return vmFail("error", prior ? `VM for slot ${slotId} is ${prior.state}` : `no VM lease for slot ${slotId}`, prior);
    return (yield* createVm(ctx, slotId, desiredMinutes, opts.keepAlive)) as VmStepOut;
  });
}

/**
 * Destroys every live lease of the run. Failed deletions stay "delete-failed"; an interrupted create
 * without a sandbox id is only closed when a working `t3boat list` shows no unclaimed candidate and
 * the create has surely timed out. Anything unresolved is returned as a failure, never as destroyed.
 */
function destroyAllVms(ctx: VmContext) {
  return Effect.gen(function* () {
    const ledger: VmLedger = yield* readLedger(ctx);
    const failures: string[] = [];
    let rows: BoatSandbox[] | null = null;
    let listError: string | null = null;
    for (const entry of ledger.leases) {
      if (entry.state === "destroyed" || entry.ownerRunId !== ctx.runId) continue;
      const lease: VmLease = yield* reconcileReceipt(ctx, entry);
      if (lease.state === "destroyed") continue;
      if (!lease.sandboxId) {
        if (rows === null && listError === null) {
          const got: BoatSandbox[] | string = yield* safePromise<BoatSandbox[] | string>("t3boat list", () => boatList(true), (e) => errText(e));
          if (typeof got === "string") listError = got;
          else rows = got;
        }
        if (rows === null) {
          failures.push(`${lease.slotId}: t3boat list failed (${listError}); its interrupted create stays unresolved`);
          continue;
        }
        const current: VmLedger = yield* readLedger(ctx);
        const unclaimed = unclaimedFor(rows, current, lease);
        if (unclaimed.length > 0) {
          const message = `vm-recovery-ambiguous: unclaimed sandboxes ${unclaimed.map((s) => s.sandboxId).join(", ")} may come from the interrupted create of slot ${lease.slotId}; inspect them and destroy orphans by hand`;
          failures.push(message);
          yield* updateLedger(ctx, (l) => replaceLease(l, { ...lease, error: message }));
          continue;
        }
        const ageMs = Date.now() - Date.parse(lease.requestedAt);
        if (!(ageMs > CREATE_TIMEOUT_MS + 5 * 60_000)) {
          const deadline = Date.parse(lease.requestedAt) + CREATE_TIMEOUT_MS + 5 * 60_000;
          const when = Number.isFinite(deadline) ? new Date(deadline).toISOString() : "unknown";
          failures.push(`${lease.slotId}: create outcome unknown; waiting for a receipt or reconciliation after ${when}`);
          continue;
        }
        yield* updateLedger(ctx, (l) =>
          replaceLease(l, { ...settleMinutes(lease, Date.now()), state: "destroyed", error: lease.error ?? "never created: no unclaimed sandbox in t3boat list after the create timeout" }),
        );
        continue;
      }
      const id = lease.sandboxId;
      const res: { ok: boolean; message: string } = yield* safePromise("destroy VM", () => destroyOne(id), (e) => ({ ok: false, message: errText(e) }));
      const now = Date.now();
      if (res.ok) {
        yield* updateLedger(ctx, (l) => replaceLease(l, { ...settleMinutes(lease, now), state: "destroyed", error: null }));
      } else {
        failures.push(`${lease.slotId} (${id}): ${res.message}`);
        // The VM may still run: a delete-failed lease keeps its activation, so its minutes stay committed.
        yield* updateLedger(ctx, (l) => replaceLease(l, { ...lease, state: "delete-failed", error: res.message }));
      }
    }
    return { ok: failures.length === 0, failures };
  });
}
// </shared:vm-ledger>

// <shared:boat-verify-bridge>
// The Boat verifier bridge. refinery-land.mjs runs it as its --verify-cmd / --base-test-cmd inside a
// clean detached worktree; it pushes that exact commit (or a probe commit holding the worktree's
// local changes, e.g. replayed base tests) to the run's probe ref and runs the pinned command on the
// run's Boat verifier VM, so untrusted test code and postinstall scripts never run on the Mac.
// Infrastructure failures print the INFRA marker and exit 97 so they are never read as a verdict.
const BOAT_VERIFY_BRIDGE = String.raw`"use strict";
const childProcess = require("node:child_process");
const fs = require("node:fs");
const nodePath = require("node:path");

const INFRA = "T3-SWARM-INFRA";
const cfg = JSON.parse(fs.readFileSync(nodePath.join(__dirname, "verifier.json"), "utf8"));
const mode = process.argv[2];
const files = process.argv.slice(3);
const shq = (s) => "'" + String(s).split("'").join("'\\''") + "'";
const b64 = (s) => Buffer.from(s, "utf8").toString("base64");
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
// t3boat answers that mean the VM itself stopped, expired or vanished: infrastructure, never a verdict.
const VM_GONE = /no managed sandbox|is being destroyed|sandbox (?:is )?(?:stopped|parked|paused|not running|expired|terminated|deleted|destroyed)|(?:vm|sandbox|ttl) (?:has )?expired/i;

function fail(msg, code) {
  process.stderr.write(INFRA + ": " + msg + "\n");
  process.exit(code || 97);
}
function vmGone(msg) {
  fail("vm-expired: the Boat verifier VM stopped or expired: " + msg, 98);
}
function run(cmd, args, opts) {
  const r = childProcess.spawnSync(cmd, args, Object.assign({ encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }, opts || {}));
  return { code: r.status === null ? -1 : r.status, out: r.stdout || "", err: (r.stderr || "") + (r.error ? " " + r.error.message : "") };
}
function git(args) {
  const r = run("git", ["-c", "core.hooksPath=/dev/null", "-c", "user.name=T3 Refinery", "-c", "user.email=refinery@localhost"].concat(args));
  if (r.code !== 0) fail("git " + args[0] + " failed: " + (r.err || r.out).trim().slice(-800));
  return r.out.trim();
}
function boat(args) {
  let last = "";
  for (let i = 0; i < 3; i++) {
    const r = run(cfg.runner, args, { timeout: 720000 });
    if (r.code === 0) {
      try {
        return JSON.parse(r.out);
      } catch (e) {
        last = "unparseable output: " + r.out.slice(-400);
      }
    } else {
      last = (r.err || r.out).trim().slice(-800);
      if (VM_GONE.test(last)) vmGone("t3boat " + args[0] + ": " + last);
    }
    sleep(5000 * (i + 1));
  }
  fail("t3boat " + args[0] + " failed: " + last);
}
// verdict: the command's exit code is the verification result (only the job itself, run in the foreground).
function vmExec(script, verdict) {
  const res = boat(["exec", cfg.sandboxId, "printf '%s' '" + b64(script) + "' | base64 -d | sh"]);
  const out = { exitCode: Number(res.exitCode), stdout: String(res.stdout || ""), stderr: String(res.stderr || "") };
  if (!Number.isFinite(out.exitCode)) fail("t3boat exec returned no exit code");
  if (out.exitCode !== 0 && VM_GONE.test(out.stderr + "\n" + out.stdout)) vmGone((out.stderr || out.stdout).slice(-800));
  if (!verdict && out.exitCode !== 0) fail("control command on the Boat VM exited " + out.exitCode + ": " + (out.stderr || out.stdout).slice(-800));
  return out;
}

let sha = git(["rev-parse", "HEAD"]);
if (git(["status", "--porcelain", "--untracked-files=all"]) !== "") {
  git(["add", "-A"]);
  sha = git(["commit-tree", git(["write-tree"]), "-p", sha, "-m", "t3 swarm verify probe"]);
}
git(["push", "--quiet", "--force", "--no-verify", cfg.remote, sha + ":" + cfg.probeRef]);

let command;
if (mode === "full") command = "export TURBO_FORCE=1 TURBO_CACHE=remote:r,local:r; " + cfg.verify;
else if (mode === "verify") command = cfg.verify;
else if (mode === "affected") command = cfg.affectedVerify || cfg.verify;
else if (mode === "base-test") {
  if (!cfg.baseTest) fail("no base-test command configured");
  const list = files.map(shq).join(" ");
  command = cfg.baseTest.indexOf("{files}") >= 0 ? cfg.baseTest.split("{files}").join(list) : cfg.baseTest;
} else fail("unknown mode " + mode);

const dir = "/tmp/t3-swarm-verify";
const job = dir + "/" + "j" + Date.now() + "-" + process.pid;
const stamp = dir + "/deps.stamp";
const setupFail = (n, what) => "|| { echo " + shq(what) + " > " + job + ".setup; exit " + n + "; }";
// Dependencies: the owner-pinned prepare command (AGENTS.md "prepare") runs on EVERY verify, after
// git clean -ffdx (which deletes ignored outputs such as .venv, so a stamp cannot vouch for them). Only
// the fallback lockfile frozen install is skipped when its lockfile stamp matches and node_modules
// (kept by the clean) exists. A failure here is the commit's verdict (exit 1).
const prepare = [
  "T3_PREP=" + shq(cfg.prepare || ""),
  "T3_LOCK=; T3_INSTALL=",
  "if [ -f pnpm-lock.yaml ]; then T3_LOCK=pnpm-lock.yaml; T3_INSTALL='pnpm install --frozen-lockfile'",
  "elif [ -f package-lock.json ]; then T3_LOCK=package-lock.json; T3_INSTALL='npm ci'",
  "elif [ -f bun.lock ]; then T3_LOCK=bun.lock; T3_INSTALL='bun install --frozen-lockfile'",
  "elif [ -f yarn.lock ]; then T3_LOCK=yarn.lock; T3_INSTALL='yarn install --frozen-lockfile'; fi",
  "t3_hash() { if command -v sha256sum >/dev/null 2>&1; then sha256sum; else shasum -a 256; fi | cut -d' ' -f1; }",
  "if [ -n \"$T3_PREP\" ]; then",
  "  rm -f " + stamp,
  "  echo \"t3 swarm verify: prepare: $T3_PREP\"; sh -c \"$T3_PREP\" || { echo 't3 swarm verify: dependency preparation failed'; exit 1; }",
  "elif [ -n \"$T3_LOCK\" ]; then",
  "  T3_KEY=$( { printf '%s\\n' \"install:$T3_INSTALL\"; cat \"$T3_LOCK\"; } | t3_hash )",
  "  if [ \"$(cat " + stamp + " 2>/dev/null)\" != \"$T3_KEY\" ] || [ ! -d node_modules ]; then",
  "    rm -f " + stamp,
  "    echo \"t3 swarm verify: $T3_INSTALL\"; sh -c \"$T3_INSTALL\" || { echo 't3 swarm verify: dependency preparation failed'; exit 1; }",
  "    printf '%s' \"$T3_KEY\" > " + stamp,
  "  fi",
  "fi",
];
const inner = [
  "cd " + shq(cfg.workspacePath) + " " + setupFail(90, "cd workspace"),
  "git fetch --quiet --no-tags " + shq(cfg.remote) + " " + shq("+" + cfg.probeRef + ":refs/t3-swarm/probe") + " " + setupFail(91, "fetch probe ref"),
  "git checkout --quiet --force --detach " + sha + " " + setupFail(92, "checkout"),
  // Generated artifacts (dist, .next, .turbo, ...) never carry over between verified revisions.
  "git clean -ffdxq -e node_modules -e .pnpm-store " + setupFail(93, "clean"),
  "test \"$(git rev-parse HEAD)\" = " + sha + " " + setupFail(94, "HEAD mismatch"),
  "unset GITHUB_TOKEN GH_TOKEN",
  "export CI=1 TURBO_CONCURRENCY=2",
].concat(prepare, ["sh -c " + shq(command)]).join("\n");
const wrapper = [
  "echo $$ > " + dir + "/current.pid",
  "sh " + job + ".sh > " + job + ".log 2>&1",
  "echo $? > " + job + ".code.tmp && mv " + job + ".code.tmp " + job + ".code",
].join("\n");
const start = [
  "mkdir -p " + dir,
  "if [ -f " + dir + "/current.pid ]; then p=$(cat " + dir + "/current.pid); kill -TERM -- -$p 2>/dev/null || kill -TERM $p 2>/dev/null; fi",
  "printf '%s' '" + b64(inner) + "' | base64 -d > " + job + ".sh",
  "printf '%s' '" + b64(wrapper) + "' | base64 -d > " + job + ".run",
  "if command -v setsid >/dev/null 2>&1; then (setsid sh " + job + ".run </dev/null >/dev/null 2>&1 &); else (nohup sh " + job + ".run </dev/null >/dev/null 2>&1 &); fi",
  "sleep 2; echo started",
].join("\n");

vmExec(start, false);

let code = null;
for (let polls = 0; code === null; polls++) {
  sleep(polls === 0 ? 3000 : 15000);
  const st = vmExec(
    "if [ -f " + job + ".setup ]; then echo SETUP $(cat " + job + ".setup); " +
      "elif [ -f " + job + ".code ]; then echo DONE $(cat " + job + ".code); " +
      "elif [ -f " + dir + "/current.pid ] && kill -0 $(cat " + dir + "/current.pid) 2>/dev/null; then echo RUNNING; " +
      "else echo DEAD; fi",
    false,
  ).stdout.trim();
  if (st.startsWith("DONE")) {
    code = Number(st.split(/\s+/)[1]);
    if (!Number.isFinite(code)) fail("the verify job wrote no readable exit code: " + st);
  } else if (st.startsWith("SETUP")) {
    vmExec("sleep 1", false);
    const tailSetup = vmExec("tail -c 2000 " + job + ".log 2>/dev/null; cat " + job + ".setup 2>/dev/null; true", false).stdout;
    fail("verifier setup failed: " + tailSetup.slice(-1500));
  } else if (st.startsWith("DEAD")) {
    if (polls > 0) fail("the verify job on the Boat VM died without an exit code");
    // Background jobs are not kept by this VM: run it in the foreground once (t3boat exec caps at 600 s).
    const direct = vmExec(inner, true);
    process.stdout.write(direct.stdout.slice(-6000));
    process.stderr.write(direct.stderr.slice(-6000));
    if (direct.exitCode >= 90 && direct.exitCode <= 94) fail("verifier setup failed (exit " + direct.exitCode + ")");
    process.exit(direct.exitCode === 0 ? 0 : 1);
  } else if (!st.startsWith("RUNNING")) {
    fail("unexpected verify job status: " + st.slice(-400));
  }
}
const log = vmExec("tail -c 6000 " + job + ".log 2>/dev/null; rm -f " + job + ".sh " + job + ".run " + job + ".code " + job + ".log " + job + ".setup; true", false).stdout;
process.stderr.write(log);
process.exit(code === 0 ? 0 : 1);
`;
// </shared:boat-verify-bridge>

// ---------- Sync helpers ----------

interface SyncPaths {
  runRoot: string;
  repoDir: string;
  bridge: string;
  verifierConfig: string;
}

function syncPaths(repo: string, runId: string): SyncPaths {
  const [owner, name] = repo.split("/");
  const runRoot = path.join(os.homedir(), "t3-refinery", owner, name, runId);
  return {
    runRoot,
    repoDir: path.join(runRoot, "repo"),
    bridge: path.join(runRoot, "kit", "boat-verify.cjs"),
    verifierConfig: path.join(runRoot, "kit", "verifier.json"),
  };
}

const git = (repoDir: string, args: ReadonlyArray<string>, timeoutMs = 120_000) => runCmd("git", ["-C", repoDir, ...args], timeoutMs);

async function gitOk(repoDir: string, args: ReadonlyArray<string>, timeoutMs = 120_000): Promise<boolean> {
  const r = await runProc("git", ["-C", repoDir, ...args], { timeoutMs });
  return r.code === 0;
}

async function lsRemoteSha(repoDir: string, remote: string, ref: string): Promise<string | null> {
  const out = await git(repoDir, ["ls-remote", remote, ref], 60_000);
  const sha = out.split(/\s+/)[0] ?? "";
  return SHA_RE.test(sha) ? sha : null;
}

/**
 * Strict CI evidence for one upstream commit, read from EVERY page of its check runs and commit
 * statuses: green needs at least one successful check run or "success" status, and nothing pending,
 * failing, cancelled, timed out or waiting for action. Neutral or skipped results alone never count.
 */
async function upstreamCiEvidence(upstreamRepo: string, sha: string): Promise<{ green: boolean; detail: string }> {
  const lines = (out: string) =>
    out
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => JSON.parse(s) as Record<string, unknown>);
  const runs = lines(
    await runCmd(
      "gh",
      ["api", "--paginate", `repos/${upstreamRepo}/commits/${sha}/check-runs?per_page=100`, "--jq", ".check_runs[] | {name, status, conclusion} | @json"],
      120_000,
    ),
  );
  // The statuses list is newest first: the first entry per context is its current state.
  const statusRows = lines(
    await runCmd("gh", ["api", "--paginate", `repos/${upstreamRepo}/commits/${sha}/statuses?per_page=100`, "--jq", ".[] | {context, state} | @json"], 120_000),
  );
  const latest = new Map<string, string>();
  for (const s of statusRows) {
    const context = String(s.context ?? "");
    if (!latest.has(context)) latest.set(context, String(s.state ?? ""));
  }
  const bad: string[] = [];
  let positive = 0;
  for (const r of runs) {
    const name = String(r.name ?? "check");
    const status = String(r.status ?? "");
    const conclusion = r.conclusion === null || r.conclusion === undefined ? "" : String(r.conclusion);
    if (status !== "completed") bad.push(`${name}: ${status || "pending"}`);
    else if (conclusion === "success") positive++;
    // failure, cancelled, timed_out, action_required, stale, startup_failure, or none at all.
    else if (conclusion !== "neutral" && conclusion !== "skipped") bad.push(`${name}: ${conclusion || "no conclusion"}`);
  }
  for (const [context, state] of latest) {
    if (state === "success") positive++;
    else bad.push(`${context}: ${state || "unknown"}`);
  }
  if (bad.length > 0) return { green: false, detail: `not green: ${bad.slice(0, 10).join(", ")}${bad.length > 10 ? ", ..." : ""}` };
  if (positive === 0) return { green: false, detail: "no passing check run or success status (neutral/skipped only, or no CI at all)" };
  return { green: true, detail: `${positive} passing check(s)/status(es)` };
}

/** The newest of the last 30 FIRST-PARENT commits of the upstream branch with strict green CI. */
async function findGreenUpstreamSha(repoDir: string, upstreamRepo: string, branch: string): Promise<{ sha: string | null; tried: string[] }> {
  const out = await git(repoDir, ["rev-list", "--first-parent", "-n", "30", `refs/remotes/upstream/${branch}`], 60_000);
  const tried: string[] = [];
  for (const sha of out.split("\n").map((s) => s.trim()).filter((s) => SHA_RE.test(s))) {
    try {
      const ci = await upstreamCiEvidence(upstreamRepo, sha);
      if (ci.green) return { sha, tried };
      tried.push(`${sha.slice(0, 12)} ${ci.detail}`);
    } catch (e) {
      // Unreadable CI is never green: try the next older first-parent commit.
      tried.push(`${sha.slice(0, 12)} CI unreadable: ${errText(e)}`);
    }
  }
  return { sha: null, tried };
}

// ---------- Schemas ----------

const SyncUpstreamInput = Schema.Struct({
  /** T3 project id, absolute repo path, project title, or repo slug (resolved like run-epic). */
  project: Schema.String,
  /** GitHub owner/repo of the lab fork (its default branch is the lab trunk). */
  repo: Schema.String,
  /** queue.json item id (part of the idempotency key). */
  itemId: Schema.String,
  /** 1, 2, ...: a retry bumps it so its idempotency key launches a new run. */
  attempt: Schema.Number,
  /** Bare slug for the run's title and tags. */
  slug: Schema.String,
  /** Upstream commit to merge (its CI must be strictly green too); default: the newest green first-parent commit. */
  upstreamSha: Schema.optional(Schema.String),
  /** Boat VM size for the merge + full verify (default medium). */
  vmSize: Schema.optional(Schema.Literals(["small", "medium"])),
  /** Regression QA model id override. */
  qaModel: Schema.optional(Schema.String),
});

const ModelSelectionSchema = Schema.Struct({
  instanceId: Schema.String,
  model: Schema.String,
  options: Schema.Array(Schema.Struct({ id: Schema.String, value: Schema.String })),
});

const SyncPreflightInfo = Schema.Struct({
  project: Schema.String,
  trunk: Schema.String,
  oldLabSha: Schema.String,
  upstreamRepo: Schema.String,
  upstreamBranch: Schema.String,
  mirrorBranch: Schema.String,
  oldMirrorSha: Schema.NullOr(Schema.String),
  upstreamSha: Schema.String,
  alreadyMerged: Schema.Boolean,
  verify: Schema.String,
  prepare: Schema.NullOr(Schema.String),
  labDirs: Schema.Array(Schema.String),
  qaIsolation: Schema.NullOr(Schema.String),
  mergeRulesBlock: Schema.String,
  vmSize: Schema.Literals(["small", "medium"]),
  nodeBin: Schema.String,
  resolverModel: ModelSelectionSchema,
  qaModel: ModelSelectionSchema,
});

const SyncPreflightResult = Schema.Struct({ blocked: Schema.NullOr(Schema.String), info: Schema.NullOr(SyncPreflightInfo) });

const ResolverHandoff = Schema.Struct({
  status: Schema.Literals(["pushed", "blocked"]),
  mergeSha: Schema.String,
  conflictedFiles: Schema.Array(Schema.String),
  lockfileRegenerated: Schema.Boolean,
  seamRepairs: Schema.Array(Schema.String),
  checksRun: Schema.Array(Schema.String),
  summary: Schema.String,
  blockedReason: Schema.NullOr(Schema.String),
});

const ValidationOutcome = Schema.Struct({
  ok: Schema.Boolean,
  problems: Schema.Array(Schema.String),
  remergeDiffSummary: Schema.String,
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

const QaVerdict = Schema.Struct({
  verdict: Schema.Literals(["pass", "fail"]),
  headSha: Schema.String,
  browserQaRan: Schema.Boolean,
  blockers: Schema.Array(QaFinding),
  majors: Schema.Array(QaFinding),
  followUps: Schema.Array(QaFinding),
  summary: Schema.String,
});
type QaVerdictT = typeof QaVerdict.Type;

/**
 * Every reason the sync QA result cannot pass the merge: it must be for the exact merge SHA, say
 * "pass", carry no blockers and no majors, and (when the lab declares qa-isolation) have run browser QA.
 */
function qaProblems(qa: QaVerdictT, opts: { headSha: string; browserRequired: boolean }): string[] {
  const p: string[] = [];
  if (!SHA_RE.test(qa.headSha) || qa.headSha !== opts.headSha) p.push(`QA reported headSha ${qa.headSha || "(empty)"}, not the exact merge ${opts.headSha}`);
  if (qa.verdict !== "pass") p.push(`verdict is "${qa.verdict}"`);
  if (qa.blockers.length > 0) p.push(`${qa.blockers.length} blocker(s): ${qa.blockers.map((f) => f.title).join("; ")}`);
  if (qa.majors.length > 0) p.push(`${qa.majors.length} major(s): ${qa.majors.map((f) => f.title).join("; ")}`);
  if (opts.browserRequired && qa.browserQaRan !== true) p.push("browser QA was required (the lab declares qa-isolation) but browserQaRan is false");
  return p;
}

const SyncUpstreamResult = Schema.Struct({
  outcome: Schema.Literals(["synced", "already-up-to-date"]),
  runId: Schema.String,
  itemId: Schema.String,
  attempt: Schema.Number,
  repo: Schema.String,
  trunk: Schema.String,
  mirrorBranch: Schema.String,
  upstreamRepo: Schema.String,
  upstreamSha: Schema.String,
  oldLabSha: Schema.String,
  publishedLabSha: Schema.NullOr(Schema.String),
  mirrorUpdated: Schema.Boolean,
  remergeDiffSummary: Schema.String,
  qaPassed: Schema.Boolean,
  cleanupOk: Schema.Boolean,
});

// ---------- Preflight ----------

async function syncPreflight(input: typeof SyncUpstreamInput.Type, runId: string): Promise<typeof SyncPreflightResult.Type> {
  const block = (msg: string) => ({ blocked: msg, info: null });
  if (!REPO_RE.test(input.repo) || input.repo.includes("..")) return block(`setup: repo "${input.repo}" is not owner/repo`);
  if (input.upstreamSha !== undefined && !SHA_RE.test(input.upstreamSha.trim().toLowerCase())) {
    return block(`setup: upstreamSha "${input.upstreamSha}" is not a 40-char commit SHA`);
  }
  const resolved = await resolveT3Project(input.project, input.repo);
  if (!resolved.project) return block(resolved.error ?? `setup: could not resolve T3 project "${input.project}"`);
  const models = await resolveModels(input.qaModel);
  await runCmd("gh", ["auth", "status"], 15_000);
  const meta = JSON.parse(await runCmd("gh", ["api", `repos/${input.repo}`], 20_000)) as { default_branch?: string; parent?: { full_name?: string } };
  const trunk = meta.default_branch ?? "main";
  const labTip = await runCmd("gh", ["api", `repos/${input.repo}/commits/${trunk}`, "--jq", ".sha"], 20_000);
  if (!SHA_RE.test(labTip)) throw new Error(`unexpected SHA for ${input.repo}@${trunk}: ${labTip}`);

  const rules = extractMergeRulesBlock(await readAgentsMd(input.repo, labTip));
  if (!rules.found || !rules.block) return block(`policy: ${input.repo}@${trunk} has no "## Merge rules" section in AGENTS.md`);
  const ruleProblems = mergeRulesProblems(rules);
  if (ruleProblems.length > 0) {
    return block(`policy: AGENTS.md "## Merge rules" on ${trunk} is invalid (${ruleProblems.join("; ")}); the strictest reading (owner-only) applies, so SWARM is not authorized`);
  }
  const keys = rules.keys;
  if (keys.who !== "swarm") return block(`policy: AGENTS.md who is "${keys.who ?? "(missing)"}", not swarm`);
  if (keys["deploy-on-merge"] !== "no") return block(`policy: sync-upstream requires deploy-on-merge: no (AGENTS.md says "${keys["deploy-on-merge"] ?? "(missing)"}")`);
  const verify = (keys.verify ?? "").trim();
  if (!verify) return block("policy: sync-upstream requires a pinned verify command in AGENTS.md ## Merge rules");
  const upstreamRepo = keys["upstream-repo"]?.trim() ?? "";
  const upstreamBranch = keys["upstream-branch"]?.trim() ?? "";
  const mirrorBranch = keys["mirror-branch"]?.trim() ?? "";
  if (!REPO_RE.test(upstreamRepo) || !upstreamBranch || !mirrorBranch) {
    return block("policy: sync-upstream requires upstream-repo, upstream-branch and mirror-branch in AGENTS.md ## Merge rules");
  }
  if (mirrorBranch === trunk) return block(`policy: mirror-branch must differ from the lab trunk ${trunk}`);
  const qaIsolation = keys["qa-isolation"]?.trim() || null;
  const isT3Fork = /t3code/i.test(upstreamRepo) || /t3code/i.test(meta.parent?.full_name ?? "");
  if (isT3Fork && !qaIsolation) {
    return block(
      "blocked: qa-isolation; syncing a T3 Code / Electron fork needs regression QA, but AGENTS.md declares no qa-isolation (T3CODE_HOME/--base-dir, ports, app id). Add `- qa-isolation: ...` to ## Merge rules.",
    );
  }

  // The mirror branch must stay outside the t3-swarm/ working-ref namespace (sync pushes t3-swarm/sync/<run>/...).
  const refBase = syncRefBase(runId);
  const plannedRefs = [`refs/heads/${refBase}/candidate`, `refs/heads/${refBase}/probe`];
  const mirrorClash = refNamespaceConflicts([`refs/heads/${mirrorBranch}`], plannedRefs, ["refs/heads/t3-swarm"]);
  if (mirrorClash.length > 0) {
    return block(`policy: mirror-branch "${mirrorBranch}" collides with the sync working refs (${mirrorClash.join("; ")}); pick a mirror-branch outside t3-swarm/ in AGENTS.md ## Merge rules`);
  }

  const freeGb = await freeDiskGb(os.homedir());
  if (freeGb < MIN_FREE_DISK_GB) return block(diskStopMessage(freeGb, MIN_FREE_DISK_GB, "sync-upstream"));
  const nodeBin = await runCmd("sh", ["-c", "command -v node"], 5_000);
  const vmSize: "small" | "medium" = input.vmSize ?? "medium";
  const { problem } = await boatDoctor(vmSize);
  if (problem) return block(problem);
  const envProblem = await boatEnvPreflight(input.repo, trunk);
  if (envProblem) return block(envProblem);

  // Every ref this sync pushes is a valid name, and nothing on origin shares its namespace, before any VM.
  const refProblem = await refPreflight(input.repo, plannedRefs, [`refs/heads/${refBase}`]);
  if (refProblem) return block(refProblem);

  // Per-run clone with the upstream remote; every ancestry check below is local and deterministic.
  const paths = syncPaths(input.repo, runId);
  await mkdir(paths.runRoot, { recursive: true });
  if (!existsSync(path.join(paths.repoDir, ".git"))) {
    await rm(paths.repoDir, { recursive: true, force: true });
    await runCmd(
      "git",
      ["-c", "credential.helper=", "-c", "credential.helper=!gh auth git-credential", "clone", "--no-tags", "--quiet", `https://github.com/${input.repo}.git`, paths.repoDir],
      30 * 60_000,
    );
  }
  await git(paths.repoDir, ["config", "--local", "--replace-all", "credential.helper", ""], 10_000);
  await git(paths.repoDir, ["config", "--local", "--add", "credential.helper", "!gh auth git-credential"], 10_000);
  if (!(await gitOk(paths.repoDir, ["remote", "get-url", "upstream"]))) {
    await git(paths.repoDir, ["remote", "add", "upstream", `https://github.com/${upstreamRepo}.git`], 10_000);
  }
  await git(paths.repoDir, ["fetch", "--no-tags", "--quiet", "origin", `+refs/heads/${trunk}:refs/remotes/origin/${trunk}`, `+refs/heads/${mirrorBranch}:refs/remotes/origin/${mirrorBranch}`], 30 * 60_000).catch(
    async () => git(paths.repoDir, ["fetch", "--no-tags", "--quiet", "origin", `+refs/heads/${trunk}:refs/remotes/origin/${trunk}`], 30 * 60_000),
  );
  await git(paths.repoDir, ["fetch", "--no-tags", "--quiet", "upstream", `+refs/heads/${upstreamBranch}:refs/remotes/upstream/${upstreamBranch}`], 30 * 60_000);
  await mkdir(path.dirname(paths.bridge), { recursive: true });
  await writeFile(paths.bridge, BOAT_VERIFY_BRIDGE, "utf8");

  // The same strict CI check applies to an explicit upstreamSha and to automatic selection.
  let upstreamSha = input.upstreamSha?.trim().toLowerCase() ?? null;
  if (upstreamSha) {
    let ci: { green: boolean; detail: string };
    try {
      ci = await upstreamCiEvidence(upstreamRepo, upstreamSha);
    } catch (e) {
      ci = { green: false, detail: `CI unreadable: ${errText(e)}` };
    }
    if (!ci.green) return block(`blocked: upstream-ci; ${upstreamRepo}@${upstreamSha.slice(0, 12)} has no strictly green CI (${ci.detail})`);
  } else {
    const found = await findGreenUpstreamSha(paths.repoDir, upstreamRepo, upstreamBranch);
    if (!found.sha) {
      return block(
        `blocked: upstream-ci; no first-parent commit with strictly green CI among the newest 30 on ${upstreamRepo}@${upstreamBranch}: ${tailText(found.tried.join("; "), 1500)}`,
      );
    }
    upstreamSha = found.sha;
  }
  if (!(await gitOk(paths.repoDir, ["merge-base", "--is-ancestor", upstreamSha, `refs/remotes/upstream/${upstreamBranch}`]))) {
    return block(`policy: ${upstreamSha} is not on ${upstreamRepo}@${upstreamBranch}`);
  }
  if (input.upstreamSha !== undefined) {
    // An explicit SHA must be on the branch's first-parent history, not a side-branch commit reachable
    // only through a merge. The walk stops at the SHA's parents, so its output stays small.
    const firstParents = await git(paths.repoDir, ["rev-list", "--first-parent", `refs/remotes/upstream/${upstreamBranch}`, "--not", `${upstreamSha}^@`], 5 * 60_000);
    if (!firstParents.split(/\s+/).includes(upstreamSha)) {
      return block(`policy: upstreamSha ${upstreamSha} is not on the first-parent history of ${upstreamRepo}@${upstreamBranch} (a side-branch commit); pass a commit from the branch's own first-parent line`);
    }
  }
  const oldMirrorSha = await lsRemoteSha(paths.repoDir, "origin", `refs/heads/${mirrorBranch}`);
  if (oldMirrorSha && !(await gitOk(paths.repoDir, ["merge-base", "--is-ancestor", oldMirrorSha, upstreamSha]))) {
    return block(`policy: ${mirrorBranch} (${oldMirrorSha.slice(0, 12)}) is not an ancestor of ${upstreamSha.slice(0, 12)}; the mirror must be a pure upstream fast-forward`);
  }
  const alreadyMerged = await gitOk(paths.repoDir, ["merge-base", "--is-ancestor", upstreamSha, labTip]);
  return {
    blocked: null,
    info: {
      project: resolved.project,
      trunk,
      oldLabSha: labTip,
      upstreamRepo,
      upstreamBranch,
      mirrorBranch,
      oldMirrorSha,
      upstreamSha,
      alreadyMerged,
      verify,
      prepare: keys.prepare?.trim() || null,
      labDirs: splitList(keys["lab-dirs"]),
      qaIsolation,
      mergeRulesBlock: rules.block,
      vmSize,
      nodeBin,
      resolverModel: models.upstreamSync,
      qaModel: models.qaExplicit ? models.qaUi : models.qaSystems,
    },
  };
}

/** Fast-forwards the mirror branch to upstreamSha (lease on the old tip). Never rolls the lab back. */
async function fastForwardMirror(repoDir: string, mirrorBranch: string, oldMirrorSha: string | null, upstreamSha: string): Promise<boolean> {
  const ref = `refs/heads/${mirrorBranch}`;
  const tip = await lsRemoteSha(repoDir, "origin", ref).catch(() => null);
  if (tip === upstreamSha) return true;
  if (tip !== oldMirrorSha) return false;
  const lease = oldMirrorSha ? `--force-with-lease=${ref}:${oldMirrorSha}` : `--force-with-lease=${ref}:`;
  const r = await runProc("git", ["-C", repoDir, "push", "--porcelain", lease, "origin", `${upstreamSha}:${ref}`], { timeoutMs: 10 * 60_000 });
  if (r.code === 0) return true;
  return (await lsRemoteSha(repoDir, "origin", ref).catch(() => null)) === upstreamSha;
}

// ---------- Workflow ----------

export default workflow(
  "sync-upstream",
  {
    version: 1,
    payload: SyncUpstreamInput,
    returns: SyncUpstreamResult,
    concurrency: 2,
    onEnd: (input, end) =>
      Effect.gen(function* () {
        const ctx: VmContext = {
          runId: end.id,
          ledgerKey: `sync-upstream/vms/${end.id}`,
          spec: { repo: input.repo, ref: "", expectedSha: "", size: "medium" },
          limits: { maxVmCreates: 0, maxVmMinutes: 0 },
          onChange: () => Effect.succeed(undefined),
        };
        const result: { ok: boolean; failures: string[] } = yield* destroyAllVms(ctx);
        const ledger: VmLedger = yield* readLedger(ctx);
        if (result.ok && ledger.leases.every((l) => l.state === "destroyed")) {
          yield* ledgerEntry(ctx.ledgerKey).delete;
          yield* safePromise("remove create receipts", () => rm(receiptDir(ctx), { recursive: true, force: true }), () => undefined);
        }
        yield* safePromise("remove sync clone", () => rm(syncPaths(input.repo, end.id).runRoot, { recursive: true, force: true }), () => undefined);
        // Unresolved VMs (delete-failed, refused destroy, interrupted create): fail so T3 retries onEnd.
        if (!result.ok) {
          return yield* Effect.fail(new Error(`sync-upstream ${end.id}: VM cleanup incomplete; leases kept in T3.store sync-upstream/vms/${end.id}: ${result.failures.join("; ")}`));
        }
      }),
  },
  Effect.fn(function* (input, run) {
    const cleanSlug = input.slug.trim().replace(/^wave-/, "");
    const tag = `sync-${cleanSlug}`;
    yield* title(`[${tag}] Sync upstream into ${input.repo}`);

    const pre = yield* step(
      "preflight",
      { returns: SyncPreflightResult, retry: { times: 2, schedule: Schedule.exponential("2 seconds") } },
      Effect.tryPromise({
        try: () => syncPreflight(input, run.id),
        catch: (err: unknown) => new Error(`Preflight failed: ${errText(err)}`),
      }),
    );
    if (pre.blocked !== null || pre.info === null) return yield* stop(pre.blocked ?? "preflight failed");
    const info = pre.info;
    const trunk = info.trunk;
    const paths = syncPaths(input.repo, run.id);
    const candidateShort = `${syncRefBase(run.id)}/candidate`;
    const candidateRef = `refs/heads/${candidateShort}`;
    const probeRef = `refs/heads/${syncRefBase(run.id)}/probe`;
    yield* tags(["swarm", "sync-upstream", input.repo, cleanSlug, trunk]);
    yield* subject(`https://github.com/${input.repo}/compare/${trunk}...${candidateShort}`);

    const base = {
      runId: run.id,
      itemId: input.itemId,
      attempt: input.attempt,
      repo: input.repo,
      trunk,
      mirrorBranch: info.mirrorBranch,
      upstreamRepo: info.upstreamRepo,
      upstreamSha: info.upstreamSha,
    };

    return yield* within(
      `repo-trunk:${input.repo.toLowerCase()}:${trunk}`,
      { limit: 1 },
      Effect.gen(function* () {
        // Re-pin the lab tip inside the lock: trunk may have moved while this run queued.
        const pinned = yield* step(
          "pin-lab",
          { returns: Schema.Struct({ oldLabSha: Schema.String, alreadyMerged: Schema.Boolean, blocked: Schema.NullOr(Schema.String) }) },
          Effect.tryPromise({
            try: async () => {
              const tip = await lsRemoteSha(paths.repoDir, "origin", `refs/heads/${trunk}`);
              if (!tip) throw new Error(`could not read origin/${trunk}`);
              if (tip !== info.oldLabSha) {
                const rules = extractMergeRulesBlock(await readAgentsMd(input.repo, tip));
                if (rules.block !== info.mergeRulesBlock) {
                  return { oldLabSha: tip, alreadyMerged: false, blocked: `policy: AGENTS.md "## Merge rules" changed on ${trunk} while this sync queued; relaunch` };
                }
                // Same section text, but a fenced or repeated heading may have been added around it.
                const problems = mergeRulesProblems(rules);
                if (problems.length > 0) {
                  return { oldLabSha: tip, alreadyMerged: false, blocked: `policy: AGENTS.md "## Merge rules" on ${trunk} @ ${tip.slice(0, 12)} is invalid (${problems.join("; ")}); owner-only applies` };
                }
                await git(paths.repoDir, ["fetch", "--no-tags", "--quiet", "origin", `+refs/heads/${trunk}:refs/remotes/origin/${trunk}`], 30 * 60_000);
              }
              const merged = await gitOk(paths.repoDir, ["merge-base", "--is-ancestor", info.upstreamSha, tip]);
              return { oldLabSha: tip, alreadyMerged: merged, blocked: null };
            },
            catch: (err: unknown) => new Error(`pin-lab failed: ${errText(err)}`),
          }),
        );
        if (pinned.blocked) return yield* stop(pinned.blocked);
        const oldLabSha = pinned.oldLabSha;

        if (pinned.alreadyMerged) {
          const mirrorUpdated = yield* step(
            "mirror-fast-forward",
            { returns: Schema.Boolean },
            safePromise("mirror fast-forward", () => fastForwardMirror(paths.repoDir, info.mirrorBranch, info.oldMirrorSha, info.upstreamSha), () => false),
          );
          yield* step("cleanup-noop", { returns: Schema.Void }, safePromise("remove sync clone", () => rm(paths.runRoot, { recursive: true, force: true }), () => undefined));
          return {
            ...base,
            outcome: "already-up-to-date" as const,
            oldLabSha,
            publishedLabSha: null,
            mirrorUpdated,
            remergeDiffSummary: "",
            qaPassed: false,
            cleanupOk: true,
          };
        }

        // Deterministic conflict preview (no code runs): git merge-tree on the local clone.
        const preview = yield* step(
          "detect-conflicts",
          { returns: Schema.Struct({ conflicted: Schema.Array(Schema.String) }) },
          Effect.tryPromise({
            try: async () => {
              const r = await runProc("git", ["-C", paths.repoDir, "merge-tree", "--write-tree", "--name-only", "--no-messages", oldLabSha, info.upstreamSha], {
                timeoutMs: 10 * 60_000,
              });
              if (r.code === 0) return { conflicted: [] };
              if (r.code !== 1) throw new Error(`git merge-tree failed: ${tailText(r.stderr, 800)}`);
              return { conflicted: r.stdout.split("\n").slice(1).map((s) => s.trim()).filter(Boolean) };
            },
            catch: (err: unknown) => new Error(`detect-conflicts failed: ${errText(err)}`),
          }),
        );

        // Boat VM for the merge, the resolver turn and the full verify.
        const vctx: VmContext = {
          runId: run.id,
          ledgerKey: `sync-upstream/vms/${run.id}`,
          spec: { repo: input.repo, ref: trunk, expectedSha: oldLabSha, size: info.vmSize },
          limits: { maxVmCreates: 2, maxVmMinutes: 240 },
          onChange: () => Effect.succeed(undefined),
        };
        // One keep-alive VM; admission reserves its minutes atomically and its max-ttl is the remaining budget.
        const vm = yield* step("vm-ensure/sync", { returns: VmStepResult }, ensureVm(vctx, "sync", 150, { create: true, keepAlive: true }));
        if (!vm.ok || !vm.lease) return yield* stop(vmStopReason(vm, "Boat VM for the sync"));
        const lease = vm.lease;

        const resolver = yield* agent.try("resolve-sync", {
          environment: lease.environmentId as string,
          project: lease.projectId as string,
          title: `[${tag}] Merge ${info.upstreamRepo}@${info.upstreamSha.slice(0, 12)} (${info.resolverModel.model} / Boat)`,
          model: info.resolverModel,
          runtimeMode: "full-access",
          timeout: agentTimeout(vm.budgetMinutes, 90),
          returns: ResolverHandoff,
          brief: [
            `You are the upstream-sync resolver for the lab fork ${input.repo} (trunk \`${trunk}\`), on an isolated Boat VM.`,
            `Merge upstream ${info.upstreamRepo}@${info.upstreamBranch} commit \`${info.upstreamSha}\` into lab \`${oldLabSha}\` as ONE two-parent merge commit.`,
            "",
            "## Steps",
            `1. \`git fetch origin ${trunk}\` and \`git checkout --detach ${oldLabSha}\`; confirm \`git rev-parse HEAD\` equals \`${oldLabSha}\`.`,
            `2. \`git remote add upstream https://github.com/${info.upstreamRepo}.git\` (ignore "already exists"), then \`git fetch upstream ${info.upstreamSha}\`.`,
            `3. \`git merge --no-ff --no-edit ${info.upstreamSha} -m "Sync upstream ${info.upstreamRepo}@${info.upstreamSha.slice(0, 12)}"\`.`,
            preview.conflicted.length > 0
              ? `   A deterministic preview found conflicts in: ${preview.conflicted.join(", ")}`
              : "   A deterministic preview found no textual conflicts; still check that the lab seams compile against the new upstream.",
            "4. Resolve conflicts preferring upstream's version of upstream code; keep the lab's additive seams (1-5 line hooks) and re-apply them onto upstream's new code when it moved.",
            "5. Lockfiles: take upstream's lockfile, then regenerate it with the package manager so the lab's own dependencies are included. Never hand-edit lockfiles.",
            `6. Lab code lives under lab-dirs (${info.labDirs.join(", ") || "none declared"}); repair lab code there when upstream APIs changed. Never touch AGENTS.md "## Merge rules".`,
            `7. Commit the merge (\`git commit --no-edit\` once all conflicts are resolved) so HEAD has exactly two parents: ${oldLabSha} then ${info.upstreamSha}. Never rebase, squash or create extra commits.`,
            `8. Run \`env -u GITHUB_TOKEN -u GH_TOKEN sh -c '${info.verify.replace(/'/g, "'\\''")}'\` and fix what the merge broke (amend the merge commit; keep both parents).`,
            `9. \`git push origin HEAD:${candidateRef}\`, confirm \`git ls-remote origin ${candidateRef}\` equals HEAD, stop background processes, and return status "pushed" with the 40-char mergeSha.`,
            "",
            "If a conflict cannot be resolved safely (semantic rewrites of lab seams, deleted upstream APIs with no clear replacement), do not guess: return status \"blocked\" and start blockedReason with `BLOCKED:` naming the files and why.",
            `Include this exact line in your final message before submitting: STATUS [${tag}] sync: merge pushed`,
          ].join("\n"),
        });
        if (resolver.outcome !== "done") return yield* stop(`blocked: sync resolver failed: ${resolver.reason}`);
        if (resolver.value.status !== "pushed" || !SHA_RE.test(resolver.value.mergeSha)) {
          return yield* stop(`blocked: sync-conflict; ${resolver.value.blockedReason ?? resolver.value.summary}`);
        }
        const mergeSha = resolver.value.mergeSha;

        // Deterministic validation on the local clone, then the full uncached verify on the VM.
        const validation = yield* step(
          "validate-merge",
          { returns: ValidationOutcome },
          Effect.tryPromise({
            try: async () => {
              const problems: string[] = [];
              await git(paths.repoDir, ["fetch", "--no-tags", "--quiet", "origin", `+${candidateRef}:refs/t3-sync/candidate`], 30 * 60_000);
              const remote = await lsRemoteSha(paths.repoDir, "origin", candidateRef);
              if (remote !== mergeSha) problems.push(`${candidateRef} is at ${remote ?? "(missing)"}, not ${mergeSha}`);
              const parents = (await git(paths.repoDir, ["rev-list", "--parents", "-n", "1", mergeSha])).split(/\s+/).slice(1);
              if (parents.length !== 2 || parents[0] !== oldLabSha || parents[1] !== info.upstreamSha) {
                problems.push(`merge parents are [${parents.join(", ")}], expected [${oldLabSha}, ${info.upstreamSha}]`);
              }
              const showAgents = async (sha: string) => {
                const r = await runProc("git", ["-C", paths.repoDir, "show", `${sha}:AGENTS.md`], { timeoutMs: 30_000 });
                return r.code === 0 ? r.stdout : null;
              };
              if (extractMergeRulesBlock(await showAgents(mergeSha)).block !== extractMergeRulesBlock(await showAgents(oldLabSha)).block) {
                problems.push('AGENTS.md "## Merge rules" is not normalized-identical to the lab before the sync');
              }
              // Seam invariant: what the lab adds over upstream must be lab-dirs or files the lab already carried.
              const names = async (a: string, b: string) =>
                new Set((await git(paths.repoDir, ["diff", "--name-only", "--no-renames", a, b], 5 * 60_000)).split("\n").filter(Boolean));
              const labDelta = await names(info.upstreamSha, mergeSha);
              const priorBase = (await git(paths.repoDir, ["merge-base", oldLabSha, info.upstreamSha])).trim();
              const carried = await names(priorBase, oldLabSha);
              const stray = [...labDelta].filter((p) => !coveredBy(p, info.labDirs) && !carried.has(p));
              if (stray.length > 0) problems.push(`seam invariant: the merge adds lab changes to upstream files the lab did not carry before: ${stray.slice(0, 20).join(", ")}`);
              let summary = "";
              const remerge = await runProc("git", ["-C", paths.repoDir, "show", "--remerge-diff", "--stat", "--format=", mergeSha], { timeoutMs: 5 * 60_000 });
              summary = tailText((remerge.code === 0 ? remerge.stdout : `(remerge-diff unavailable: ${remerge.stderr.trim()})`).trim(), 6000);
              return { ok: problems.length === 0, problems, remergeDiffSummary: summary };
            },
            catch: (err: unknown) => new Error(`validate-merge failed: ${errText(err)}`),
          }),
        );
        if (!validation.ok) return yield* stop(`policy: sync merge rejected: ${validation.problems.join("; ")}`);

        // Renew the VM's reservation for the full verify (no new create); its budget caps the verify timeout.
        const renewed = yield* step("vm-ensure/sync-verify", { returns: VmStepResult }, ensureVm(vctx, "sync", 125, { create: false, keepAlive: true }));
        if (!renewed.ok || !renewed.lease) return yield* stop(vmStopReason(renewed, "Boat VM for the sync verify"));
        const verifyLease = renewed.lease;
        const verifyMs = Math.max(2 * 60_000, Math.min(120 * 60_000, renewed.budgetMinutes * 60_000));

        const verify = yield* step(
          "sync-full-verify",
          { returns: Schema.Struct({ ok: Schema.Boolean, detail: Schema.String }) },
          Effect.tryPromise({
            try: async () => {
              await writeFile(
                paths.verifierConfig,
                JSON.stringify({
                  runner: boatRunner(),
                  sandboxId: verifyLease.sandboxId,
                  workspacePath: verifyLease.workspacePath,
                  remote: "origin",
                  probeRef,
                  verify: info.verify,
                  affectedVerify: null,
                  prepare: info.prepare,
                  baseTest: null,
                }),
                "utf8",
              );
              const wt = path.join(paths.runRoot, "verify-wt");
              await rm(wt, { recursive: true, force: true });
              await git(paths.repoDir, ["worktree", "prune"]);
              await git(paths.repoDir, ["worktree", "add", "--detach", "--force", wt, mergeSha], 10 * 60_000);
              try {
                const r = await runProc(info.nodeBin, [paths.bridge, "full"], { timeoutMs: verifyMs, cwd: wt });
                if (r.code === 97 || r.code === 98 || `${r.stderr}${r.stdout}`.includes(INFRA_MARKER)) throw new Error(`Boat verifier infrastructure failure: ${tailText(r.stderr, 1500)}`);
                return { ok: r.code === 0, detail: r.code === 0 ? "" : tailText(`${r.stderr}\n${r.stdout}`.trim(), 3500) };
              } finally {
                await runProc("git", ["-C", paths.repoDir, "worktree", "remove", "--force", wt], { timeoutMs: 120_000 }).catch(() => undefined);
              }
            },
            catch: (err: unknown) => new Error(`sync-full-verify failed: ${errText(err)}`),
          }),
        );
        // The VM is no longer needed: QA runs locally at the exact merge SHA.
        const vmCleanup = yield* step(
          "vm-destroy/sync",
          { returns: Schema.Struct({ ok: Schema.Boolean, failures: Schema.Array(Schema.String) }) },
          destroyAllVms(vctx),
        );
        if (!verify.ok) return yield* stop(`blocked: sync full verify is red on ${mergeSha} (candidate kept on ${candidateShort}):\n${verify.detail}`);

        const qa = yield* agent("sync-qa", {
          project: info.project,
          title: `[${tag}] Regression QA (${info.qaModel.model})`,
          model: info.qaModel,
          workspace: { type: "worktree", baseRef: `origin/${trunk}`, startFromOrigin: true } as const,
          runtimeMode: "full-access",
          timeout: "45 minutes",
          returns: QaVerdict,
          brief: [
            `You are the regression QA for an upstream sync of ${input.repo}: lab \`${oldLabSha}\` merged with ${info.upstreamRepo}@\`${info.upstreamSha}\` into \`${mergeSha}\`.`,
            `1. \`git fetch origin ${candidateShort} && git checkout --detach ${mergeSha}\`; confirm HEAD equals \`${mergeSha}\`. Do NOT edit, commit or push.`,
            "2. Check that the lab's own features (lab-dirs and seams) still work end to end on the new upstream, and that the build and tests pass.",
            info.qaIsolation
              ? `3. Any app you start must be isolated: export ${info.qaIsolation} first, never touch ~/.t3 or the live app, and kill every process you started before ending.`
              : "3. Start any dev server on a free port and kill it before ending.",
            "",
            "Remerge diff (how conflicts were resolved):",
            "```",
            validation.remergeDiffSummary || "(none)",
            "```",
            "",
            info.qaIsolation
              ? "4. Browser QA is REQUIRED: drive the lab's UI in a real browser against the isolated app and set browserQaRan true. A result without browser QA cannot pass."
              : "4. Set browserQaRan true only if you actually drove the UI in a browser.",
            "",
            "`blocker`: broken build/tests, crash, data loss, or a lab feature that no longer works. `major`: a concrete reproducible regression from the merge. Polish goes to followUps. verdict \"pass\" only with zero blockers and zero majors.",
            `Return headSha = ${mergeSha} (exact 40 chars). Include this exact line in your final message before submitting: STATUS [${tag}] sync-qa: complete`,
          ].join("\n"),
        });
        // Strict QA gate: exact merge SHA, verdict pass, no blockers or majors, browser QA when required.
        const qaIssues = qaProblems(qa.value, { headSha: mergeSha, browserRequired: info.qaIsolation !== null });
        if (qaIssues.length > 0) {
          return yield* stop(`qa-failed: sync regression QA did not pass ${mergeSha} (lab untouched, candidate kept on ${candidateShort}): ${qaIssues.join("; ")}`);
        }

        // Publish: compare-and-swap the lab first, then fast-forward the mirror (never rolled back).
        const pub = yield* step(
          "publish",
          { returns: Schema.Struct({ verdict: Schema.String, remoteSha: Schema.NullOr(Schema.String), mirrorUpdated: Schema.Boolean }) },
          Effect.tryPromise({
            try: async () => {
              const labRef = `refs/heads/${trunk}`;
              let verdict = "published";
              let tip = await lsRemoteSha(paths.repoDir, "origin", labRef);
              if (tip === mergeSha) verdict = "already-published";
              else if (tip !== oldLabSha) return { verdict: "trunk-moved", remoteSha: tip, mirrorUpdated: false };
              else {
                const r = await runProc("git", ["-C", paths.repoDir, "push", "--porcelain", `--force-with-lease=${labRef}:${oldLabSha}`, "origin", `${mergeSha}:${labRef}`], {
                  timeoutMs: 10 * 60_000,
                });
                if (r.code !== 0) {
                  tip = await lsRemoteSha(paths.repoDir, "origin", labRef);
                  if (tip === mergeSha) verdict = "already-published";
                  else if (tip !== oldLabSha) return { verdict: "trunk-moved", remoteSha: tip, mirrorUpdated: false };
                  else throw new Error(`push to ${labRef} failed while it is still at ${oldLabSha}: ${tailText(r.stderr, 800)}`);
                }
              }
              const mirrorUpdated = await fastForwardMirror(paths.repoDir, info.mirrorBranch, info.oldMirrorSha, info.upstreamSha).catch(() => false);
              await runProc("git", ["-C", paths.repoDir, "push", "--quiet", "origin", `:${candidateRef}`, `:${probeRef}`], { timeoutMs: 120_000 }).catch(() => undefined);
              return { verdict, remoteSha: mergeSha, mirrorUpdated };
            },
            catch: (err: unknown) => new Error(`publish failed: ${errText(err)}`),
          }),
        );
        if (pub.verdict === "trunk-moved") {
          return yield* stop(`trunk-moved: origin/${trunk} is at ${pub.remoteSha ?? "?"}, not ${oldLabSha}; the verified merge stays on ${candidateShort} (${mergeSha})`);
        }

        const cleanup = yield* step(
          "cleanup",
          { returns: Schema.Struct({ ok: Schema.Boolean, failures: Schema.Array(Schema.String) }) },
          Effect.gen(function* () {
            const res: { ok: boolean; failures: string[] } = yield* destroyAllVms(vctx);
            yield* safePromise("remove sync clone", () => rm(paths.runRoot, { recursive: true, force: true }), () => undefined);
            return res;
          }),
        );

        return {
          ...base,
          outcome: "synced" as const,
          oldLabSha,
          publishedLabSha: mergeSha,
          mirrorUpdated: pub.mirrorUpdated,
          remergeDiffSummary: validation.remergeDiffSummary,
          qaPassed: true,
          cleanupOk: cleanup.ok && vmCleanup.ok,
        };
      }),
    );
  }),
);
