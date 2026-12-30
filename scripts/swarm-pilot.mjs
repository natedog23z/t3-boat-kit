// Pilot SWARM: an opt-in peer pod of 2 to 4 Boat VMs that share a host-relayed board. Lands only on
// t3-swarm-pilot/<id>/candidate. See skills/swarm-pilot/SKILL.md. Mission Mode is a separate command.
import { execFile, execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { mergePolicy } from "./lib/allowlist.mjs";
import {
  Board, collectSwarmEvidence, drainVm, kinds, prepareSwarmCheckout, readMemory, redact, redactDeep, syncPass,
  workspace, writeMemory,
} from "./lib/swarm-board.mjs";
import { publishSwarmBoard } from "./lib/swarm-board-publish.mjs";
import {
  Store, budget, check, claim, digest, held, live, onBoat, stranded, swarmModels, swarmRef, transition, usable,
} from "./lib/swarm-pilot.mjs";
import { listActiveWorkflowRuns, projectRoot, toolEnv, workflowRepo } from "./lib/t3-activity.mjs";

process.umask(0o077);
const home = homedir();
const dir = join(home, ".local/state/t3-swarm-pilots");
const [op, id, ...flags] = process.argv.slice(2);
const parent = process.env.T3CODE_THREAD_ID;
const usage =
  "usage: swarm-pilot.mjs COMMAND pilot-id [--compact]\n" +
  "       swarm-pilot.mjs board-read pilot-id [--alerts] [--since SEQ] [--kind KIND] [--stdin]\n" +
  "       swarm-pilot.mjs publish-board pilot-id [--all]\n" +
  "       swarm-pilot.mjs relay pilot-id [--max-seconds N]\n" +
  "       swarm-pilot.mjs tick --all\n" +
  "commands: claim baseline reserve recover dispatch bind board-post board-read ack-alerts sync-board relay publish-board collect " +
  "return select integrate replay fail destroy confirm-gone retry-destroy resolve distill-memory complete pause " +
  "resume blocked steer stop takeover abandon tick report";
const refineryTimeoutMs = 3600000;
const infraMarker = "T3-SWARM-INFRA:";
const runner = join(home, "t3boat-run/run-mcp.sh");
const flag = (name) => (flags.includes(name) ? flags[flags.indexOf(name) + 1] : undefined);
const setting = (name, fallback) => Number(process.env[name]) || fallback;

// ---------- commands ----------

function command(bin, args) {
  try {
    return execFileSync(bin, args, {
      encoding: "utf8",
      env: toolEnv(home),
      timeout: bin === process.execPath ? refineryTimeoutMs : 900000,
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 8000000,
    }).trim();
  } catch (e) {
    // Refinery explains a failure on stderr. Other tools can print private detail.
    const detail = bin === process.execPath ? String(e.stderr ?? "").trim().slice(-1500) : "";
    throw new Error("external command failed — inspect current intent and reconcile before retry" + (detail && "\n" + detail));
  }
}
// Async, so one VM never waits for another. Settles at its timeout even if a child of the command
// still holds the pipes open.
function boat(args, { timeoutMs = 900000 } = {}) {
  return new Promise((resolve, reject) => {
    const fail = (code, message) => reject(Object.assign(new Error(message), { code }));
    const child = execFile(
      runner,
      args,
      { encoding: "utf8", env: toolEnv(home), maxBuffer: 32000000 },
      (e, stdout, stderr) => {
        clearTimeout(timer);
        if (e) {
          const checkout = /clone\/checkout|could not fetch|commit guard/i.test(String(stderr));
          return fail(
            "exec-failed",
            `Boat ${args[0]}${checkout ? " checkout" : ""} failed — inspect inventory and reconcile before retry`,
          );
        }
        try {
          resolve(JSON.parse(stdout));
        } catch {
          fail("exec-failed", `Boat ${args[0]} printed no JSON`);
        }
      },
    );
    const timer = setTimeout(() => {
      fail("timeout", `Boat ${args[0]} timed out after ${Math.round(timeoutMs / 1000)}s`);
      child.kill("SIGKILL");
      child.stdout.destroy();
      child.stderr.destroy();
      child.unref();
    }, timeoutMs);
  });
}
let card, root;
// The card's own checkout, from T3's project registry. Its origin must be the card's GitHub repo.
function repoDir() {
  if (root) return root;
  const dir = projectRoot({ command, home, projectId: card.projectId });
  const want = "https://github.com/" + card.repo.toLowerCase();
  for (const push of [[], ["--push"]]) {
    const url = command("git", ["-C", dir, "remote", "get-url", ...push, "origin"]);
    check(
      url.toLowerCase().replace(/\.git$/, "") === want,
      `T3 project ${card.projectId} has an origin that is not https://github.com/${card.repo}.git`,
    );
  }
  return (root = dir);
}
const git = (...args) => command("git", ["-C", repoDir(), ...args]);
const tip = (ref) => git("ls-remote", "origin", "refs/heads/" + ref).split(/\s/)[0];
const fetch = (ref) => git("fetch", "--quiet", "--no-tags", "origin", "refs/heads/" + ref);
const t3 = (...args) => JSON.parse(command("t3", [...args, "--json"]));
const thread = (p) => t3("thread", "show", p, "--messages", "0").thread;
function contains(ancestor, commit) {
  try {
    git("merge-base", "--is-ancestor", ancestor, commit);
    return true;
  } catch {
    return false;
  }
}

// ---------- policy and guards ----------

// Always the live file on origin, never a worker's or a local copy.
function policy() {
  const sha = tip(card.branch);
  check(sha, `origin has no branch ${card.branch}`);
  fetch(card.branch);
  return mergePolicy(git("ls-tree", "--name-only", sha, "AGENTS.md") ? git("show", sha + ":AGENTS.md") : "");
}
// Candidate code runs on this Mac only when the card and the owner's live rules both say so.
function onHost(rules) {
  if (card.verifyLocation !== "local") return false;
  check(rules.location === "local", "verifyLocation local also needs `- verify-location: local` in AGENTS.md ## Merge rules");
  return true;
}
// The owner's pinned verify command, or the usual npm scripts when AGENTS.md has none.
function verifyCommand(rules) {
  if (rules.verify) return rules.verify;
  const has = (file) => git("ls-tree", "--name-only", card.start, file);
  const scripts =
    has("package.json") && has("package-lock.json")
      ? (JSON.parse(git("show", card.start + ":package.json")).scripts ?? {})
      : {};
  const names = ["check", "test", "build"].filter((name) => scripts[name]);
  check(names.length, "add a `- verify: <command>` line to ## Merge rules in AGENTS.md");
  return ["npm ci --prefer-offline --no-audit --silent", ...names.map((name) => "npm run " + name)].join(" && ");
}
function hostModels() {
  const file = process.env.T3_WORKFLOW_LOCAL_CONFIG || join(home, ".config/t3-workflow/local.json");
  if (!existsSync(file)) return swarmModels();
  let config;
  try {
    config = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    throw new Error("local.json is unreadable, so the Pilot roster cannot be frozen");
  }
  return swarmModels(config.swarmPilotModels);
}
// Provider/model defaults when T3 omits an unchanged option on UI/mobile-created threads.
const defaultModelOptions = {
  "antigravity:gemini-4-neon": { thought_level: "high" },
  "codex:gpt-6.3-astra": { reasoningEffort: "medium" },
  "claudeAgent:claude-opus-5-6": { effort: "medium" },
};
function optionValue(options, key) {
  if (Array.isArray(options)) return options.find((o) => o?.id === key)?.value;
  if (options && typeof options === "object") return options[key];
}
function verifyParent(p, models) {
  const t = thread(p);
  const config = t3("thread", "configure", p);
  const [provider, model, key, value] = models.parent;
  const actual = optionValue(config.options, key);
  const okOption = actual === value || (actual === undefined && defaultModelOptions[`${provider}:${model}`]?.[key] === value);
  check(
    t.projectId === card.projectId &&
      !t.archived &&
      config.instanceId === provider &&
      config.model === model &&
      okOption,
    `the parent thread must be in project ${card.projectId} on ${provider} ${model} with ${key} ${value}` +
      ` (call t3_thread_configure if ${key} is unset)`,
  );
}
// One-way conflict detection. Missions and workflows do not know about Pilots, so this only stops
// the Pilot. Anything unreadable counts as a conflict.
function guardWriters() {
  const file = join(home, ".local/state/t3-thread-missions/missions.db");
  if (statSync(file, { throwIfNoEntry: false })) {
    let rows;
    try {
      const db = new DatabaseSync(file, { readOnly: true });
      try {
        db.exec("PRAGMA busy_timeout = 5000");
        rows = db.prepare("SELECT id, record FROM missions WHERE coalesce(json_extract(record,'$.terminal'),0)=0").all();
      } finally {
        db.close();
      }
    } catch {
      throw new Error("missions.db is unreadable, so an active Mission cannot be ruled out");
    }
    for (const row of rows) {
      const other = JSON.parse(row.record).card;
      check(
        typeof other?.repo === "string" &&
          (other.repo.toLowerCase() !== card.repo.toLowerCase() || other.branch !== card.branch),
        `Mission ${row.id} is active on ${card.repo} ${card.branch}`,
      );
    }
  }
  for (const { runs } of listActiveWorkflowRuns({ command }))
    for (const r of runs)
      check(
        !["run-epic", "run-swarm"].includes(r.workflow) ||
          // The run's branch is not known, so any same-repo writer conflicts.
          ![undefined, card.repo.toLowerCase()].includes(workflowRepo(home, r.runId)?.toLowerCase()),
        "active writer workflow on " + card.repo,
      );
}
// Boat boots at the live trunk, so `boot` needs trunk still at start. Everything later works on the
// private candidate, and trunk may move on.
function guard(s, { replay = false, boot = false } = {}) {
  guardWriters();
  const where = repoDir().replace(home, "~");
  const branch = git("branch", "--show-current");
  const head = git("rev-parse", "HEAD");
  const trunk = tip(card.branch);
  if (!boot && trunk && trunk !== card.start) fetch(card.branch);
  const at = (sha) => sha === card.start || (!boot && Boolean(sha) && contains(card.start, sha));
  check(
    branch === card.branch && at(head),
    `Local checkout is on ${branch || "detached HEAD"} at ${head}, expected ${card.branch} at ${card.start}. ` +
      `Preserve local work, then run git -C ${where} switch ${card.branch} && git -C ${where} pull --ff-only`,
  );
  check(!git("status", "--porcelain"), "the local checkout has uncommitted changes");
  check(
    at(trunk),
    `origin ${card.branch} moved from ${card.start}` + (boot ? ", so no new Boat VM can boot at the pinned commit" : ""),
  );
  if (!replay) check(tip(s.ref) === (s.verified ? s.candidate : ""), "candidate changed");
}

// ---------- Refinery ----------

const own = join(dir, id ?? "");
const quote = (v) => "'" + v.replaceAll("'", "'\\''") + "'";
// The integrating VM first, then idle ones, then a peer that is still working.
function verifierVm(s, a) {
  const rank = (t) => (t.id === a?.id ? 0 : t.state === "working" ? 2 : 1);
  return s.attempts.filter((t) => usable(t)).sort((p, q) => rank(p) - rank(q))[0]?.vm;
}
function verifier(s, a) {
  const rules = policy();
  const verify = verifyCommand(rules);
  if (onHost(rules)) return { verifyCmd: verify, verifyTimeoutMs: 900000 };
  const vm = verifierVm(s, a);
  check(vm, "verification runs on Boat, so this needs a live VM. Integrate before destroying the last one");
  const file = join(own, "verify.json");
  writeFileSync(
    file,
    JSON.stringify({
      runner,
      sandbox: vm.sandbox,
      workspace: workspace(card),
      scratch: "/tmp/t3-swarm-verify",
      probe: a.probeRef,
      pollMs: setting("T3_SWARM_POLL_MS", 15000),
      prepare: rules.prepare,
      verify,
    }),
  );
  return {
    verifyCmd: [process.execPath, join(import.meta.dirname, "lib/mission-verify.mjs"), file].map(quote).join(" "),
    verifyTimeoutMs: 1800000,
  };
}
function refinery(action, opts) {
  const path = join(own, "refinery.json");
  writeFileSync(path, JSON.stringify({ repoDir: repoDir(), ...opts }));
  const out = JSON.parse(command(process.execPath, [join(import.meta.dirname, "refinery-land.mjs"), action, "--input", path]));
  // Refinery reports a VM failure during a base-test replay as a rejection. It is never the worker's fault.
  const infra =
    !out.ok &&
    ([97, 98].includes(out.exitCode) || [out.stderrTail, out.stdoutTail, out.detail].some((t) => t?.includes(infraMarker)));
  if (infra)
    throw new Error(
      `verifier infrastructure failure, not a verdict. Fix the VM, then ${action === "integrate" ? "replay" : "run baseline again"}\n` +
        redact(String(out.stderrTail || out.stdoutTail || out.detail).trim().slice(-1500)),
    );
  return out;
}
// Bounded private diagnostics, enough to repair or retry without rerunning Refinery.
function rejection(out) {
  const text = (v, n) => (v ? redact(String(v)).trim().slice(-n) : undefined);
  const violations = out.violations ?? [];
  return {
    verdict: out.verdict,
    reason: text(out.reason, 200),
    violations: violations.slice(0, 8).map((v) => ({
      code: v.code,
      path: text(v.path, 300),
      message: text(v.message, 300),
      detail: text(v.detail, 600),
    })),
    omitted: violations.length > 8 ? violations.length - 8 : undefined,
    files: (out.files ?? out.conflictedFiles)?.slice(0, 20),
    failingCommand: text(out.failingCommand, 300),
    detail: text(out.detail || out.stderrTail || out.stdoutTail, 1500),
  };
}
const describe = (r) =>
  [
    r.verdict + (r.reason && r.reason !== r.verdict ? ` (${r.reason})` : ""),
    ...r.violations.map((v) => [v.message ?? v.code, v.detail].filter(Boolean).join("\n")),
    r.omitted && `${r.omitted} more violations`,
    r.files?.length && "files: " + r.files.join(", "),
    r.failingCommand && "failing command: " + r.failingCommand,
    r.detail,
  ]
    .filter(Boolean)
    .join("\n");
function integrate(s, a) {
  return refinery("integrate", {
    ...verifier(s, a),
    trunk: card.branch,
    startSha: card.start,
    expectedCandidateSha: a.expected,
    candidateRef: s.ref,
    workerRef: a.branch,
    workerSha: a.worker,
    workerBaseSha: a.base,
    waveSlug: card.id,
    runId: card.id,
    sliceSlug: a.id,
    sliceTitle: a.role,
    allowlist: a.paths,
    testContractChanges: a.testContractChanges,
  });
}
// The remote candidate only when it is exactly this attempt's landing.
function landing(s, a) {
  const at = tip(s.ref);
  if (!at || at === a.expected) return;
  fetch(s.ref);
  const lines = git("log", "-1", "--format=%B", at).split("\n");
  if (
    git("show", "-s", "--format=%P", at) === a.expected &&
    ["Swarm-Run: " + id, "Swarm-Slice: " + a.id, "Swarm-Worker-Sha: " + a.worker].every((l) => lines.includes(l))
  )
    return at;
}
const attempted = (what, fn) => {
  try {
    fn();
  } catch {
    console.error("cleanup skipped: " + what);
  }
};
// Deletes this Pilot's own refs that match, each only at the commit just read.
function dropRefs(pattern) {
  attempted("remote refs", () => {
    for (const row of git("ls-remote", "origin", `refs/heads/${swarmRef(id, "*")}`).split("\n")) {
      const [sha, ref] = row.split(/\s+/);
      if (!pattern.test(ref?.slice(("refs/heads/" + swarmRef(id, "")).length) ?? "")) continue;
      attempted(ref, () => git("push", "--quiet", `--force-with-lease=${ref}:${sha}`, "origin", ":" + ref));
    }
  });
}
const probes = /^verify-[ws]\d+$/;

// ---------- VM lifecycle ----------

const connected = (env) => t3("environment", "list").some((e) => (e.environmentId ?? e.id) === env);
async function confirmGone(vm) {
  const list = await boat(["list"]);
  check(
    !list.sandboxes.some((b) => b.sandboxId === vm.sandbox) &&
      // Other machines own unrelated entries. Match the ID anywhere, whatever shape an entry has.
      Array.isArray(list.untracked) &&
      !JSON.stringify(list.untracked).includes(vm.sandbox) &&
      !(vm.environment && connected(vm.environment)),
    `cleanup pending: sandbox ${vm.sandbox} or its T3 environment is still there`,
  );
}
// A create without a receipt. Any untracked VM could be ours until its TTL has parked it, allowing
// 15 minutes for a slow create command.
async function confirmNeverCreated(s, a) {
  const list = await boat(["list"]);
  const matches = list.sandboxes.filter(
    (b) =>
      b.ref === a.vm.bootRef &&
      b.repo === card.repo &&
      Date.parse(b.createdAt) >= a.vm.started - 1000 &&
      !s.attempts.some((t) => t.vm?.sandbox === b.sandboxId),
  );
  check(
    !a.vm.sandbox &&
      !matches.length &&
      (!list.untracked.length || Date.now() >= a.vm.started + (a.vm.ttl + 15) * 60000),
    "possible orphan VM, inspect and destroy it first: " +
      JSON.stringify([...matches.map((b) => b.sandboxId), ...list.untracked]),
  );
}
const wakeable = (t) => !t.activeRunId && !t.pendingRequestCount && !t.archived && !t.snoozed;
const idle = (t) => t.settled === true && wakeable(t);

// After the end only. Best effort, repeatable, and it never touches kept evidence or the candidate.
function cleanup(s) {
  const remove = (path) => {
    if (lstatSync(path, { throwIfNoEntry: false })?.isDirectory()) rmSync(path, { recursive: true, force: true });
  };
  attempted("parent scratch", () => remove(join(own, "parent")));
  for (const a of s.attempts) attempted(a.id + " qa-temp", () => remove(join(own, a.id, "qa-temp")));
  for (const name of ["verify.json", "refinery.json"]) attempted(name, () => rmSync(join(own, name), { force: true }));
  // Worker branches of a stopped Pilot can hold work nobody integrated.
  dropRefs(s.phase === "complete" ? /^(?:[ws]\d+|verify-[ws]\d+)$/ : probes);
  attempted("git worktree prune", () => git("worktree", "prune"));
}

// ---------- reports ----------

function metrics(s, board) {
  const counts = board.counts(id);
  const notes = (key) => s.attempts.reduce((n, a) => n + (a.peerNotes?.[key]?.length ?? 0), 0);
  return {
    boardMessages: Object.entries(counts)
      .filter(([k]) => k !== "status")
      .reduce((n, [, v]) => n + v, 0),
    deadEndsPosted: counts["dead-end"] ?? 0,
    checkpointsPosted: counts.checkpoint ?? 0,
    warningsPosted: counts.warning ?? 0,
    peerCheckpointsInspected: notes("inspected"),
    warningsAdopted: notes("adopted"),
    synthesisUsed: s.attempts.some((a) => a.role === "synthesis" && a.state === "integrated"),
    vmMinutesUsed: budget(s).used,
    wallClockMs: (s.ended ?? Date.now()) - s.claimed,
  };
}
const boardSummary = (board) => ({
  latestSeq: board.latestSeq(id),
  unackedAlerts: board.alerts(id).length,
  cursors: board.cursors(id).map((c) => ({
    attemptId: c.attempt_id,
    sandbox: c.sandbox_id,
    inboxSeq: c.inbox_seq,
    acceptedPosts: c.accepted_posts,
    rejectedLines: c.rejected_lines,
    fenced: c.fenced === 1,
    lastError: c.last_error ?? undefined,
  })),
});
function compact(s) {
  const fields = [
    "id", "state", "role", "base", "branch", "worker", "provider", "model", "key", "effort", "request", "task", "child",
    "vm", "paths", "inputs", "score", "lastReject", "teardown",
  ];
  return {
    generation: s.generation,
    revision: s.revision,
    phase: s.phase,
    terminal: s.terminal,
    ref: s.ref,
    candidate: s.candidate,
    baseline: s.baseline,
    budget: budget(s),
    best: s.best,
    selection: s.selection,
    reviews: s.reviews,
    qaRounds: s.qaRounds,
    qaGate: s.qaGate,
    blockedReason: s.blockedReason,
    attempts: s.attempts
      .filter((a) => live(a) || held(a) || a === s.attempts.at(-1))
      .map((a) => ({ ...Object.fromEntries(fields.map((k) => [k, a[k]])), receipt: a.receipts?.at(-1) })),
  };
}
const messageView = (m) => ({
  seq: m.seq, at: m.at, from: m.sender, to: m.recipient, kind: m.kind, files: JSON.parse(m.files_json),
  branch: m.branch, sha: m.sha, body: m.body,
});
const alertView = ({ seq, kind, sender, recipient, summary }) => ({ seq, kind, from: sender, to: recipient, summary });

// ---------- relay ----------

async function relay(store, board, once) {
  const start = store.get(id);
  check(start, "unknown Pilot SWARM");
  const interval = setting("T3_SWARM_RELAY_MS", start.card.relayIntervalSec * 1000);
  const ttlMs = Math.max(30000, 2 * interval);
  const token = randomBytes(16).toString("hex");
  const limit = flag("--max-seconds");
  check(limit === undefined || /^[1-9]\d{0,5}$/.test(limit), "--max-seconds needs a positive number");
  const end = limit ? Date.now() + Number(limit) * 1000 : Infinity;
  const lease = (s) => board.acquire(id, { token, ttlMs, generation: s.generation });
  if (!lease(start)) return { skipped: true, reason: "lease-held" };
  let interrupted = false;
  let wakeUp = () => {};
  for (const signal of ["SIGINT", "SIGTERM"])
    process.once(signal, () => {
      interrupted = true;
      wakeUp();
    });
  const total = { passes: 0, syncedVms: 0, ingested: 0, rejected: 0, pushed: 0, errors: [] };
  let reason;
  let consecutiveExecFails = 0;
  try {
    for (;;) {
      const s = store.get(id);
      const hasUnexpired = s.attempts.some((a) => ["creating", "destroying"].includes(a.vm?.state) || usable(a));
      reason = interrupted
        ? "interrupted"
        : s.terminal || s.stop
          ? "stopped"
          : Date.now() >= Date.parse(s.card.deadline)
            ? "deadline"
            : !s.attempts.some(held)
              ? "no-live-vms"
              : !hasUnexpired
                ? "vms-expired"
                : undefined;
      if (reason) break;
      // A pass is shorter than the lease, so a renewed lease always outlives it.
      if (!lease(s)) {
        reason = "lease-lost";
        break;
      }
      const pass = await syncPass(board, s, boat, { timeoutMs: setting("T3_SWARM_VM_TIMEOUT_MS", undefined) });
      total.passes++;
      total.syncedVms = pass.syncedVms;
      for (const key of ["ingested", "rejected", "pushed"]) total[key] += pass[key];
      total.errors = [...total.errors, ...pass.errors].slice(-20);
      if (pass.ingested > 0) await publishSwarmBoard(store.get(id), board, { home }).catch(() => {});
      if (once) break;
      if (pass.syncedVms === 0 && pass.errors.length > 0 && pass.errors.every((e) => e.code === "exec-failed")) {
        consecutiveExecFails++;
        if (consecutiveExecFails >= 2) {
          try {
            const list = await boat(["list"], { timeoutMs: setting("T3_SWARM_VM_TIMEOUT_MS", 20000) });
            const readyIds = new Set(
              (list.sandboxes ?? []).filter((b) => b.phase === "ready").map((b) => b.sandboxId),
            );
            const stillCreating = s.attempts.some((a) => a.vm?.state === "creating");
            const anyReady = s.attempts.some((a) => usable(a) && readyIds.has(a.vm.sandbox));
            if (!stillCreating && !anyReady) {
              reason = "vms-parked";
              break;
            }
          } catch {
            // Transient Boat API error — keep relaying on the next interval.
          }
        }
      } else {
        consecutiveExecFails = 0;
      }
      if (Date.now() + interval > end) {
        reason = "max-seconds";
        break;
      }
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, interval);
        wakeUp = () => {
          clearTimeout(timer);
          resolve();
        };
      });
    }
  } finally {
    board.release(id, token);
  }
  const { passes, ...counts } = total;
  return {
    ...(once ? {} : { passes }),
    ...counts,
    latestSeq: board.latestSeq(id),
    alerts: board.alerts(id).map(alertView),
    ...(reason ? { reason } : {}),
  };
}
function tickAll() {
  const file = join(dir, "swarms.db");
  const swarms = existsSync(file) ? new Store(file, true).activeIds() : [];
  return {
    swarms: swarms.map((id) => {
      try {
        const out = execFileSync(process.execPath, [import.meta.filename, "tick", id], {
          encoding: "utf8",
          env: process.env,
          timeout: refineryTimeoutMs,
          maxBuffer: 16000000,
          stdio: ["ignore", "pipe", "pipe"],
        });
        const s = JSON.parse(out);
        return { id, ok: true, phase: s.phase, terminal: s.terminal === true };
      } catch (e) {
        return { id, ok: false, error: String(e.stderr || e.message).trim().slice(-500) };
      }
    }),
  };
}

// ---------- main ----------

async function run() {
  if (op === "tick" && id === "--all") return tickAll();
  check(/^[a-z][a-z0-9-]{0,39}$/.test(id ?? ""), usage);
  const readOnly = ["report", "board-read"].includes(op);
  const file = join(dir, "swarms.db");
  if (readOnly) check(existsSync(file), "unknown Pilot SWARM");
  else mkdirSync(dir, { recursive: true, mode: 0o700 });
  const store = new Store(file, readOnly);
  const board = new Board(store.db, readOnly);
  let s = store.get(id);
  if (op === "report") {
    check(s, "unknown Pilot SWARM");
    const extra = { board: boardSummary(board), metrics: metrics(s, board) };
    return flags.includes("--compact") ? { ...compact(s), ...extra } : { ...s, budget: budget(s), ...extra };
  }
  if (["sync-board", "relay"].includes(op)) return relay(store, board, op === "sync-board");
  if (op === "publish-board") {
    check(s, "unknown Pilot SWARM");
    const res = await publishSwarmBoard(s, board, { home, forceAll: flags.includes("--all") });
    if (res.skipped && res.reason === "not-configured") {
      throw new Error("t3-board publishing is not configured (set swarmPilotBoard: true in local.json or T3_SWARM_BOARD_URL + T3_SWARM_BOARD_SECRET)");
    }
    if (res.ok === false) throw new Error(`t3-board publish failed: ${res.error}`);
    return res;
  }
  if (op === "board-read") {
    check(s, "unknown Pilot SWARM");
    const x = flags.includes("--stdin")
      ? JSON.parse(readFileSync(0, "utf8").trim() || "{}")
      : { since: flag("--since"), kind: flag("--kind"), alertsOnly: flags.includes("--alerts") };
    const since = Number(x.since ?? 0);
    check(Number.isSafeInteger(since) && since >= 0 && (!x.kind || kinds.includes(x.kind)), "invalid since or kind");
    return {
      messages: x.alertsOnly ? [] : board.messages(id, { since, kind: x.kind }).map(messageView),
      alerts: board.alerts(id).map(alertView),
      latestSeq: board.latestSeq(id),
    };
  }
  const input = op === "tick" ? {} : JSON.parse(readFileSync(0, "utf8"));
  if (op === "claim") {
    check(input.card?.id === id && parent, "claim needs a card with this Pilot ID, from the parent thread");
    if (s) {
      check(s.parent === parent && digest(input.card) === s.digest, "duplicate launch");
      return s;
    }
    const initial = claim(input.card, parent, Date.now(), hostModels());
    card = initial.card;
    verifyParent(parent, initial.models);
    guard(initial, { boot: true });
    const rules = policy();
    onHost(rules);
    verifyCommand(rules);
    const saved = store.insert(initial);
    await publishSwarmBoard(saved, board, { home }).catch(() => {});
    return saved;
  }
  check(s, "unknown Pilot SWARM");
  card = s.card;
  mkdirSync(own, { recursive: true, mode: 0o700 });
  const x = redactDeep(input, home);
  // The owner's exit when the parent thread is dead. Never a shortcut for a live parent or a child.
  const operator = ["abandon", "takeover"].includes(op) && x.confirmedOperator === true;
  check(op !== "abandon" || operator, "abandon needs confirmedOperator=true and a reason");
  const owned = op !== "tick" && !operator;
  const fresh = (current) =>
    check(
      parent === current.parent && x.generation === current.generation && x.revision === current.revision,
      "stale owner or revision",
    );
  if (owned) fresh(s);
  // The caller's revision guards only its first write, the decision. Later writes record effects
  // that already happened, so they revalidate against the current record instead.
  let expect = owned ? { parent, revision: x.revision } : {};
  const apply = (action, data = x, extra) => {
    s = store.update(id, { ...expect, generation: s.generation }, (current) => {
      transition(current, action, data);
      extra?.(current);
    });
    expect = {};
  };
  const attempt = (which = x.id) => {
    const a = s.attempts.find((t) => t.id === which);
    check(a, "unknown attempt " + which);
    return a;
  };

  // Destroys one VM and settles it once it is confirmed gone. The board is fenced in the same write
  // that starts the destroy, so nothing is pulled from or pushed to it afterwards.
  async function teardown(a, reason, { drain = false, again = false } = {}) {
    if (a.vm.state !== "destroying") {
      const pulled = drain && usable(a) ? await drainVm(board, s, a, boat, setting("T3_SWARM_DRAIN_TIMEOUT_MS", undefined)) : { drained: false };
      const undelivered = board.undelivered(id, a);
      apply("destroy", { id: a.id, teardown: { reason, ...pulled, undelivered } }, () => board.fence(id, a));
      await boat(["destroy", a.vm.sandbox]);
    } else if (again) {
      try {
        await confirmGone(a.vm);
      } catch {
        await boat(["destroy", a.vm.sandbox]);
      }
    }
    await confirmGone(a.vm);
    apply("settle", { id: a.id });
  }
  // Every held VM at once. One that cannot be confirmed gone leaves the Pilot in cleanup-pending.
  async function teardownAll(reason) {
    await Promise.all(
      s.attempts
        .filter((a) => held(a) && a.vm.sandbox)
        .map((a) =>
          teardown(a, reason, { again: true }).catch((e) => console.error("cleanup unresolved", a.id, redact(e.message))),
        ),
    );
  }
  async function halt(reason) {
    await teardownAll(reason);
    for (const { id: which, state, vm } of s.attempts)
      if (
        !s.terminal &&
        (["ready", "returned"].includes(state) || (["dispatching", "working"].includes(state) && vm?.state === "gone"))
      )
        apply("fail", { id: which, reason });
    if (s.terminal) cleanup(s);
  }
  function settleLanding(a) {
    const sha = landing(s, a);
    if (sha) apply("landed", { id: a.id, sha });
    return Boolean(sha);
  }

  switch (op) {
    case "board-post": {
      const seq = board.post(id, x, () => {
        const current = store.get(id);
        fresh(current);
        check(!current.terminal && !current.stop, "this Pilot SWARM is stopping");
        return current;
      });
      await publishSwarmBoard(store.get(id), board, { home }).catch(() => {});
      return { seq, generation: s.generation, revision: s.revision };
    }
    case "ack-alerts":
      check(Number.isSafeInteger(x.upToSeq) && x.upToSeq >= 0, "ack-alerts needs upToSeq");
      return { acked: board.ackAlerts(id, x.upToSeq), alerts: board.alerts(id).map(alertView) };

    case "abandon":
      if (s.terminal) return s;
      apply(op);
      await teardownAll("abandoned");
      for (const { id: which } of s.attempts.filter((t) => live(t) || held(t))) {
        try {
          const a = attempt(which);
          if (held(a) && !a.vm.sandbox) {
            await confirmNeverCreated(s, a);
            apply("resolve", { id: which, confirmedAbsent: true, reason: x.reason });
          }
          if (attempt(which).state === "integrating") settleLanding(a);
          if (live(attempt(which))) apply("fail", { id: which, reason: x.reason });
        } catch (e) {
          console.error("cleanup unresolved", which, redact(e.message));
        }
      }
      check(s.terminal, "stop recorded, cleanup pending. Resolve the attempts above, then repeat abandon");
      cleanup(s);
      return s;

    case "stop":
      if (s.terminal) return s;
      apply(op);
      await halt("stopped");
      return s;

    case "tick": {
      if (s.terminal) return s;
      if (!s.stop && Date.now() >= Date.parse(card.deadline)) apply("expire");
      if (s.stop) {
        await halt(s.stop === "incomplete" ? "deadline" : "stopped");
        return s;
      }
      // Boat parks a VM at its TTL. Free its slot once the parent has had time to notice.
      const grace = setting("T3_SWARM_EXPIRY_GRACE_MS", 600000);
      for (const a of s.attempts.filter((t) => held(t) && t.vm.sandbox)) {
        if (Date.now() < a.vm.started + a.vm.ttl * 60000 + grace || a.state === "integrating") continue;
        await teardown(a, "ttl-expired", { again: true }).catch((e) =>
          console.error("cleanup unresolved", a.id, redact(e.message)),
        );
      }
      const stuck = stranded(s);
      if (s.wake === undefined && !["paused", "blocked"].includes(s.phase)) {
        const parentThread = thread(s.parent);
        if (stuck.length > 0 && wakeable(parentThread) && parentThread.projectId === card.projectId) {
          apply("wake", {});
          if (wakeable(thread(s.parent)))
            command("t3", [
              "thread",
              "send",
              s.parent,
              `Pilot SWARM ${id} has TTL-expired Boat worker(s) (${stuck.map((a) => a.id).join(", ")}) whose VM(s) are gone. ` +
                `Cancel their stuck delegate task(s) with task_cancel, inspect any pushed branches/board checkpoints, ` +
                `call fail with settled=true, and continue via select/synthesize or stop. Follow swarm-pilot.`,
            ]);
        } else if (
          !s.attempts.some((a) => ["allocating", "dispatching", "working", "integrating"].includes(a.state)) &&
          Date.now() - s.updated > 600000 &&
          idle(parentThread) &&
          Date.now() - Date.parse(parentThread.updatedAt) > 600000 &&
          parentThread.projectId === card.projectId
        ) {
          apply("wake", {});
          if (idle(thread(s.parent)))
            command("t3", ["thread", "send", s.parent, `Reconcile Pilot SWARM ${id} from its local report. Follow swarm-pilot.`]);
        }
      }
      return s;
    }

    case "baseline": {
      check(!s.stop && (!s.verified || s.baseline === "deferred"), "baseline already recorded");
      guard(s, { replay: !s.verified });
      if (s.verified) {
        // A Boat baseline runs on the first ready VM, before anyone competes on it.
        const a = s.attempts.find((t) => usable(t) && t.state === "ready") ?? s.attempts.find((t) => usable(t));
        check(a, "reserve a worker first. Its VM verifies the baseline");
        apply("probe", { id: a.id });
        const out = refinery("verify-baseline", { ...verifier(s, attempt(a.id)), sha: card.start });
        dropRefs(probes);
        if (!out.ok) throw new Error("the baseline is red\n" + describe(rejection(out)));
        apply("baseline", { result: "verified" });
        return s;
      }
      const rules = policy();
      const verifyCmd = verifyCommand(rules);
      const local = onHost(rules);
      if (local) {
        const out = refinery("verify-baseline", { sha: card.start, verifyCmd, verifyTimeoutMs: 900000 });
        if (!out.ok) throw new Error("the baseline is red\n" + describe(rejection(out)));
        guard(s, { replay: true });
      }
      check(Date.now() < Date.parse(card.deadline), "the deadline has passed");
      const ref = "refs/heads/" + s.ref;
      if (!tip(s.ref)) git("push", "--quiet", `--force-with-lease=${ref}:`, "origin", card.start + ":" + ref);
      check(tip(s.ref) === card.start, "candidate conflict");
      apply(op, { result: local ? "verified" : "deferred" });
      return s;
    }

    case "reserve":
    case "recover": {
      if (op === "reserve") {
        verifyParent(parent, s.models);
        guard(s, { boot: ["worker-opus", "worker-astra", "synthesis"].includes(x.role) });
        if (x.role === "synthesis" && Array.isArray(x.inputs)) {
          for (const item of x.inputs) {
            const peer = s.attempts.find((t) => t.id === item?.id);
            if (!peer || peer.state !== "failed") continue;
            check(peer.branch && peer.branch === item.branch, `synthesis input ${item.id} branch mismatch`);
            const head = tip(peer.branch);
            check(head, `${item.id} has no pushed branch on origin`);
            fetch(peer.branch);
            check(
              contains(peer.base, item.sha) && contains(item.sha, head),
              `${item.id} commit ${item.sha} is not a pushed commit on ${peer.branch} descending from its base`,
            );
          }
        }
        apply(op);
      }
      const a = op === "reserve" ? s.attempts.at(-1) : attempt();
      if (!a.vm) return s;
      check(a.state === "allocating", `${a.id} is ${a.state}, nothing to recover`);
      // A trunk checkout is not a unique identity after a lost create reply.
      check(
        op === "reserve" || a.vm.sandbox || x.confirmedIdentity === true,
        "confirm the exact sandbox from the create receipt before recovery",
      );
      const b =
        op === "recover"
          ? (await boat(["list"])).sandboxes.find((b) => b.sandboxId === x.sandbox)
          : await boat([
              "create", "--repo", `https://github.com/${card.repo}.git`, "--ref", a.vm.bootRef,
              "--expected-sha", a.vm.bootSha, "--size", card.vmSize, "--ttl", String(a.vm.ttl),
              "--max-ttl", String(a.vm.ttl), "--access", "full-access",
            ]);
      check(
        b &&
          b.repo === card.repo &&
          b.ref === a.vm.bootRef &&
          b.expectedSha === a.vm.bootSha &&
          b.ttlMinutes === a.vm.ttl &&
          b.maxTtlMinutes === a.vm.ttl &&
          !s.attempts.some((t) => t.id !== a.id && t.vm?.sandbox === b.sandboxId) &&
          Date.parse(b.createdAt) >= a.vm.started - 1000,
        "reconcile exact provider identity",
      );
      apply("identify", { id: a.id, sandbox: b.sandboxId, environment: b.environmentId });
      check(
        b.phase === "ready" &&
          b.headSha === a.vm.bootSha &&
          Date.parse(b.expiresAt) <= Date.parse(card.deadline) &&
          connected(b.environmentId),
        "destroy or reconcile allocation",
      );
      check(!s.stop && s.candidate === a.base && Date.now() < Date.parse(card.deadline), "stale allocation, destroy this VM");
      const inboxSeq = await prepareSwarmCheckout(s, attempt(a.id), boat, {
        memory: readMemory(dir, card.repo),
        snapshot: board.snapshot(id, a.id, s.attempts),
      });
      apply(
        "linked",
        { id: a.id, sandbox: b.sandboxId, environment: b.environmentId, project: b.projectId },
        (current) => board.initCursor(id, current.attempts.find((t) => t.id === a.id), inboxSeq),
      );
      return s;
    }

    case "collect": {
      const manifest = await collectSwarmEvidence(dir, s, attempt(), x, boat);
      expect = {};
      const receipt = manifest.replace(home, "~");
      apply("collected", { id: x.id, receipt });
      return { receipt, revision: s.revision, generation: s.generation };
    }

    case "select":
      for (const which of Array.isArray(x.winners) ? x.winners : []) {
        const a = attempt(which);
        check(a.branch && a.worker && tip(a.branch) === a.worker, `${which} has no pushed commit at its returned SHA`);
      }
      apply(op);
      return s;

    case "integrate":
    case "replay": {
      verifyParent(parent, s.models);
      guard(s, { replay: op === "replay" });
      if (op === "integrate") {
        const a = attempt();
        // Reject bare directories and unknown paths before committing the intent.
        if (Array.isArray(x.testContractChanges) && x.testContractChanges.length) {
          const files = new Set(git("ls-tree", "-r", "-z", "--name-only", a.base).split("\0"));
          check(
            x.testContractChanges.every((p) => files.has(p)),
            "testContractChanges must name exact files at the worker base",
          );
        }
        if (card.verifyLocation === "boat") check(verifierVm(s, a), "integrate needs a live VM. Integrate before destroying it");
        apply(op);
      }
      const a = attempt();
      check(
        a.state === "integrating",
        `${a.id} is ${a.state}, nothing to replay` + (a.lastReject ? ". Last rejection: " + describe(a.lastReject) : ""),
      );
      if (op === "replay") {
        dropRefs(probes);
        if (settleLanding(a)) return s;
        check(tip(s.ref) === a.expected, "the candidate moved to an unrelated commit. Reconcile it by hand, nothing was recorded");
        check(
          !s.stop && !["paused", "blocked"].includes(s.phase) && Date.now() < Date.parse(card.deadline),
          "no matching remote landing",
        );
      }
      const out = integrate(s, a);
      dropRefs(probes);
      if (!out.ok) {
        const reject = rejection(out);
        check(
          out.verdict !== "candidate-moved" && tip(s.ref) === a.expected,
          describe(reject) + "\nCandidate moved. Reconcile before retry.",
        );
        apply("reject", { id: a.id, reject });
        throw new Error(
          describe(reject) +
            `\n${a.id} is returned and the candidate is unchanged. Read report for the new revision, then retry integrate, ` +
            "return a fixed commit from the live VM, or fail it.",
        );
      }
      check(tip(s.ref) === out.candidateSha, "candidate conflict, replay to reconcile");
      apply("landed", { id: a.id, sha: out.candidateSha });
      return s;
    }

    case "destroy": {
      const a = attempt();
      check(a.vm?.sandbox && !["gone", "destroying"].includes(a.vm.state), "no VM to destroy, or use confirm-gone");
      // Refuse before the drain, not after it.
      transition(structuredClone(s), "destroy", { id: a.id });
      await teardown(a, "settled", { drain: a.vm.state === "ready" });
      if (s.stop) await halt("stopped");
      return s;
    }
    case "confirm-gone": {
      const a = attempt();
      check(a.vm?.state === "destroying", "confirm-gone needs a VM that is being destroyed");
      await teardown(a, "settled");
      if (s.stop) await halt("stopped");
      return s;
    }
    case "retry-destroy": {
      const a = attempt();
      check(
        (await boat(["list"])).sandboxes.some((b) => b.sandboxId === a.vm?.sandbox && b.ref === a.vm.bootRef) ||
          connected(a.vm?.environment),
        "nothing is left to destroy, use confirm-gone",
      );
      apply(op);
      await boat(["destroy", a.vm.sandbox]);
      await teardown(attempt(), "settled");
      if (s.stop) await halt("stopped");
      return s;
    }

    case "distill-memory": {
      check(s.verified, "nothing to distill");
      const saved = writeMemory(dir, { repo: card.repo, id, candidate: s.candidate, markdown: x.markdown });
      apply("distilled", { sha256: saved.sha256, bytes: saved.bytes });
      return { file: saved.file, bytes: saved.bytes, revision: s.revision, generation: s.generation };
    }

    case "complete":
      if (s.phase !== "complete") {
        verifyParent(parent, s.models);
        check(tip(s.ref) === s.candidate, "candidate changed");
        apply(op);
      }
      cleanup(s);
      return s;

    case "dispatch":
      verifyParent(parent, s.models);
      guard(s);
      if (attempt().vm) check(connected(attempt().vm.environment), "this VM is not linked to T3");
      apply(op);
      return s;

    case "resolve": {
      const a = attempt();
      if (a.state === "integrating") {
        const local = git("for-each-ref", "--format=%(objectname)", "refs/heads/" + s.ref);
        check(tip(s.ref) === a.expected && (!local || local === a.expected), "a landing may exist, use replay");
      }
      if (a.state === "allocating") await confirmNeverCreated(s, a);
      apply(op);
      if (s.terminal) cleanup(s);
      return s;
    }

    case "return": {
      const a = attempt();
      if (x.worker && a.branch) {
        const pushed = tip(a.branch);
        check(
          pushed === x.worker,
          `${a.branch} is at ${pushed || "no commit"} on origin, not ${x.worker}. Push it, then return again`,
        );
      }
      check(!(x.boardSeqRead > board.latestSeq(id)), "boardSeqRead is ahead of the board");
      apply(op);
      const updated = attempt();
      if (onBoat(updated) && s.attempts.some((t) => t.id !== updated.id && onBoat(t) && t.state === "working")) {
        const detail = [
          `${updated.id} returned`,
          updated.worker ? `@ ${updated.worker.slice(0, 8)}` : "(no commit)",
          updated.score ? `(score ${updated.score.score})` : "",
        ]
          .filter(Boolean)
          .join(" ");
        board.postStatus(id, detail, { branch: updated.branch, sha: updated.worker ?? null });
      }
      if (s.terminal) cleanup(s);
      return s;
    }

    case "takeover":
      verifyParent(x.parent, s.models);
      apply(op);
      return s;

    case "fail": {
      apply(op);
      const updated = attempt();
      if (onBoat(updated) && s.attempts.some((t) => t.id !== updated.id && onBoat(t) && t.state === "working")) {
        board.postStatus(id, `${updated.id} failed (${String(updated.reason ?? "").slice(0, 120)})`, {
          branch: updated.branch,
        });
      }
      if (s.terminal) cleanup(s);
      return s;
    }

    case "bind":
    case "pause":
    case "resume":
    case "blocked":
    case "steer":
      apply(op);
      if (s.terminal) cleanup(s);
      return s;
  }
  throw new Error("unknown command " + op + "\n" + usage);
}

function opHints(opName, s) {
  if (!s?.card) return [];
  const hints = [];
  if (opName === "return" && s.card.verifyLocation === "local") {
    const idleReturned = s.attempts.filter((a) => onBoat(a) && a.state === "returned" && a.vm?.state === "ready");
    if (idleReturned.length)
      hints.push(
        `verifyLocation=local: destroy returned VM(s) (${idleReturned.map((a) => a.id).join(", ")}) now unless you need an in-place repair, to stop VM-minute billing.`,
      );
  }
  if (opName === "select") {
    const supersededReady = s.attempts.filter((a) => onBoat(a) && a.state === "superseded" && a.vm?.state === "ready");
    if (supersededReady.length)
      hints.push(
        `Destroy superseded VM(s) (${supersededReady.map((a) => a.id).join(", ")}) now to free parallel slots and stop VM-minute billing.`,
      );
  }
  if (opName === "tick") {
    const stuck = stranded(s);
    if (stuck.length)
      hints.push(
        `TTL-expired Boat attempt(s) (${stuck.map((a) => a.id).join(", ")}) are still working/dispatching with VM gone: cancel their delegate task(s) with task_cancel, inspect any pushed branch/board checkpoints, then call fail with {id, task, settled: true, reason}.`,
      );
  }
  return hints;
}

const publishOnOp = new Set([
  "baseline", "reserve", "recover", "bind", "return", "select", "integrate", "replay", "fail",
  "destroy", "confirm-gone", "retry-destroy", "resolve", "complete", "pause", "resume", "blocked", "stop", "abandon", "tick",
]);

async function runAndMirror() {
  const out = await run();
  if (out?.card && publishOnOp.has(op)) {
    const file = join(dir, "swarms.db");
    if (existsSync(file)) {
      const store = new Store(file);
      try {
        const board = new Board(store.db);
        await publishSwarmBoard(out, board, { home }).catch(() => {});
      } finally {
        store.db.close();
      }
    }
  }
  return out;
}

try {
  const out = await runAndMirror();
  // The full record goes out through one redactor, whatever command produced it.
  const base = out.card && op !== "report" ? (flags.includes("--compact") ? compact(out) : { ...out, budget: budget(out) }) : out;
  const hints = opHints(op, out);
  const view = hints.length ? { ...base, hints } : base;
  console.log(JSON.stringify(redactDeep(view, home)));
} catch (e) {
  console.error(redact(e.message, home));
  process.exitCode = 1;
}
