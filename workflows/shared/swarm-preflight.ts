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
