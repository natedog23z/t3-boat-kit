import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { mergePolicy } from "./lib/allowlist.mjs";
import { prepareCheckout, workspace } from "./lib/mission-checkout.mjs";
import { collect, pruneCaptures } from "./lib/mission-evidence.mjs";
import { checkCeiling, landed, publish } from "./lib/mission-publish.mjs";
import { listActiveWorkflowRuns, projectRoot, toolEnv, workflowRepo } from "./lib/t3-activity.mjs";
import {
  Store, budget, check, claim, defaultModels, digest, held, live, missionModels, publishMode, transition, viaPr,
} from "./lib/thread-mission.mjs";

process.umask(0o077);
const home = homedir(),
  dir = join(home, ".local/state/t3-thread-missions");
const [op, id] = process.argv.slice(2);
const parent = process.env.T3CODE_THREAD_ID;
const usage =
  "usage: thread-mission.mjs COMMAND mission-id [--compact]\n" +
  "       thread-mission.mjs tick --all\n" +
  "commands: claim baseline reserve recover dispatch bind collect return integrate replay fail destroy confirm-gone " +
  "retry-destroy resolve pause resume blocked steer publish complete takeover stop abandon tick report";
const refineryTimeoutMs = 3600000;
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
    if (bin.endsWith("/run-mcp.sh")) {
      const checkout = /clone\/checkout|could not fetch|commit guard/i.test(String(e.stderr));
      throw new Error(
        "Boat " +
          args[0] +
          (checkout ? " checkout failed" : " failed") +
          " — inspect inventory and reconcile before retry",
      );
    }
    let verdict;
    try {
      verdict = JSON.parse(e.stdout).verdict;
    } catch {}
    // Refinery and gh explain a failure on stderr. Other tools can print private detail.
    const detail = [process.execPath, "gh"].includes(bin) ? String(e.stderr ?? "").trim().slice(-1500) : "";
    throw new Error(
      (verdict || (bin === "gh" ? `gh ${args[0]} ${args[1]} failed` : "external command failed")) +
        " — inspect current intent and reconcile before retry" +
        (detail && "\n" + detail),
    );
  }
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
const boat = (...args) => JSON.parse(command(join(home, "t3boat-run/run-mcp.sh"), args));
const t3 = (...args) => JSON.parse(command("t3", [...args, "--json"]));
const gh = (...args) => command("gh", args);
const thread = (p) => t3("thread", "show", p, "--messages", "0").thread;
function contains(ancestor, commit) {
  try {
    git("merge-base", "--is-ancestor", ancestor, commit);
    return true;
  } catch {
    return false;
  }
}
// The live trunk commit, present locally.
function trunk() {
  const sha = tip(card.branch);
  check(sha, `origin has no branch ${card.branch}`);
  fetch(card.branch);
  return sha;
}
// Always the live file on origin, never a worker's or a local copy.
function policy() {
  const sha = trunk();
  return mergePolicy(git("ls-tree", "--name-only", sha, "AGENTS.md") ? git("show", sha + ":AGENTS.md") : "");
}
function hostModels() {
  const file = process.env.T3_WORKFLOW_LOCAL_CONFIG || join(home, ".config/t3-workflow/local.json");
  const warn = (message) => console.error(message);
  if (!existsSync(file)) return missionModels();
  try {
    return missionModels(JSON.parse(readFileSync(file, "utf8")).missionModels, warn);
  } catch {
    warn("local.json is unreadable, using default Mission models");
    return missionModels();
  }
}
function verifyParent(p, c, models = defaultModels) {
  const t = thread(p),
    config = t3("thread", "configure", p);
  const [provider, model, key, value] = models.parent;
  check(
    t.projectId === c.projectId &&
      !t.archived &&
      config.instanceId === provider &&
      config.model === model &&
      (config.options?.[key] === value ||
        (Array.isArray(config.options) && config.options.some((o) => o.id === key && o.value === value))),
    `the parent thread must be in project ${c.projectId} on ${provider} ${model} with ${key} ${value}`,
  );
}
function guardWriters() {
  for (const { runs } of listActiveWorkflowRuns({ command }))
    for (const r of runs)
      check(
        !["run-epic", "run-swarm"].includes(r.workflow) ||
          // A run whose repo cannot be read counts as a conflict.
          ![undefined, card.repo.toLowerCase()].includes(workflowRepo(home, r.runId)?.toLowerCase()),
        "active writer workflow on " + card.repo,
      );
}
function guard(s, replay = false) {
  guardWriters();
  const dir = repoDir().replace(home, "~");
  const branch = git("branch", "--show-current"),
    head = git("rev-parse", "HEAD"),
    live = tip(card.branch);
  // Other PRs may merge while a PR Mission runs. GitHub then decides whether this one still applies.
  const at = (sha) => sha === card.start || (viaPr(card) && Boolean(sha) && contains(card.start, sha));
  if (viaPr(card) && live !== card.start) fetch(card.branch);
  check(
    branch === card.branch && at(head),
    `Local checkout is on ${branch || "detached HEAD"} at ${head}, expected ${card.branch} at ${card.start}. ` +
      `Preserve local work, then run git -C ${dir} switch ${card.branch} && git -C ${dir} pull --ff-only`,
  );
  check(!git("status", "--porcelain") && at(live), `checkout has local changes, or origin ${card.branch} moved`);
  if (!replay) check(tip(s.ref) === (s.verified ? s.candidate : ""), "candidate changed");
}
// A clean checkout that is only behind the card's start needs no person before an overnight launch.
function catchUp() {
  if (
    git("branch", "--show-current") !== card.branch ||
    git("rev-parse", "HEAD") === card.start ||
    git("status", "--porcelain") ||
    trunk() !== card.start ||
    !contains("HEAD", card.start)
  )
    return;
  git("merge", "--quiet", "--ff-only", card.start);
}
const usable = (a) => a.vm?.state === "ready" && Date.now() < a.vm.started + a.vm.ttl * 60000;
const verifyLocation = (rules) => rules.location ?? (viaPr(card) ? "boat" : "local");
// The owner's pinned verify command, or the usual npm scripts when AGENTS.md has none.
function verifyCommand(rules) {
  if (rules.verify) return rules.verify;
  const has = (file) => git("ls-tree", "--name-only", card.start, file);
  const scripts = has("package.json") && has("package-lock.json")
    ? (JSON.parse(git("show", card.start + ":package.json")).scripts ?? {})
    : {};
  const names = ["check", "test", "build"].filter((name) => scripts[name]);
  check(names.length, "add a `- verify: <command>` line to ## Merge rules in AGENTS.md");
  return ["npm ci --prefer-offline --no-audit --silent", ...names.map((name) => "npm run " + name)].join(" && ");
}
function verifier(s, a) {
  const rules = policy();
  const verify = verifyCommand(rules);
  if (verifyLocation(rules) === "local") return { verifyCmd: verify, verifyTimeoutMs: 900000 };
  const vm = [a, ...s.attempts].find(usable)?.vm;
  check(vm, "verify-location is boat, so integrate needs a live worker VM. Integrate before destroying it");
  const file = join(dir, id + "-verify.json");
  writeFileSync(
    file,
    JSON.stringify({
      runner: join(home, "t3boat-run/run-mcp.sh"),
      sandbox: vm.sandbox,
      workspace: workspace(card),
      scratch: "/tmp/t3-mission-verify",
      probe: `t3-thread/${id}/verify`,
      pollMs: Number(process.env.T3_MISSION_POLL_MS) || 15000,
      prepare: rules.prepare,
      verify,
    }),
  );
  const quote = (v) => "'" + v.replaceAll("'", "'\\''") + "'";
  return {
    verifyCmd: [process.execPath, join(import.meta.dirname, "lib/mission-verify.mjs"), file].map(quote).join(" "),
    verifyTimeoutMs: 1800000,
  };
}
function refinery(action, opts) {
  const path = join(dir, id + "-refinery.json");
  writeFileSync(path, JSON.stringify({ repoDir: repoDir(), ...opts }));
  return JSON.parse(
    command(process.execPath, [join(import.meta.dirname, "refinery-land.mjs"), action, "--input", path]),
  );
}
// Bounded private diagnostics, enough to repair or retry without rerunning Refinery.
function rejection(out) {
  const text = (v, n) => (v ? String(v).trim().slice(-n) : undefined);
  const violations = out.violations ?? [];
  const files = out.files ?? out.conflictedFiles;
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
    files: files?.slice(0, 20),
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
function baseline(s) {
  const c = s.card,
    sha = c.seed?.sha ?? c.start;
  guard(s, true);
  if (c.seed) {
    fetch(c.seed.ref);
    check(git("rev-parse", "FETCH_HEAD") === sha, "seed moved");
    git("merge-base", "--is-ancestor", c.start, sha);
    for (const p of git("diff", "--no-renames", "--name-only", "-z", c.start, sha)
      .split("\0")
      .filter(Boolean))
      check(
        c.scope.some((q) => p === q || p.startsWith(q + "/")),
        "seed outside scope",
      );
  }
  const rules = policy();
  const verifyCmd = verifyCommand(rules);
  // Under boat no VM exists yet. The first integration verifies the baseline together with its slice.
  if (verifyLocation(rules) === "local") {
    const out = refinery("verify-baseline", { sha, verifyCmd, verifyTimeoutMs: 900000 });
    if (!out.ok) throw new Error(describe(rejection(out)));
    guard(s, true);
  }
  check(Date.now() < Date.parse(c.deadline));
  const ref = "refs/heads/" + s.ref;
  if (!tip(s.ref)) git("push", "--force-with-lease=" + ref + ":", "origin", sha + ":" + ref);
  check(tip(s.ref) === sha, "candidate conflict");
}
function integrate(s, a) {
  guard(s, true);
  const out = refinery("integrate", {
    ...verifier(s, a),
    trunk: card.branch,
    startSha: s.card.start,
    expectedCandidateSha: a.expected,
    candidateRef: s.ref,
    workerRef: a.branch,
    workerSha: a.worker,
    workerBaseSha: a.base,
    waveSlug: s.card.id,
    runId: s.card.id,
    sliceSlug: a.id,
    sliceTitle: a.role,
    allowlist: a.paths,
    testContractChanges: a.testContractChanges,
  });
  if (out.ok) check(tip(s.ref) === out.candidateSha);
  return out;
}
// The remote candidate only when it is exactly this attempt's landing.
function landing(s, a) {
  if (!tip(s.ref)) return;
  fetch(s.ref);
  const sha = git("rev-parse", "FETCH_HEAD");
  const lines = git("log", "-1", "--format=%B", sha).split("\n");
  if (
    git("show", "-s", "--format=%P", sha) === a.expected &&
    ["Swarm-Run: " + id, "Swarm-Slice: " + a.id, "Swarm-Worker-Sha: " + a.worker].every((line) =>
      lines.includes(line),
    )
  )
    return sha;
}
function connected(env) {
  return t3("environment", "list").some((e) => (e.environmentId ?? e.id) === env);
}
function confirmGone(vm) {
  const list = boat("list");
  check(
    !list.sandboxes.some((b) => b.sandboxId === vm.sandbox) &&
      // Other machines own unrelated entries. Match the ID anywhere, whatever shape an entry has.
      Array.isArray(list.untracked) &&
      !JSON.stringify(list.untracked).includes(vm.sandbox) &&
      !connected(vm.environment),
    "cleanup pending",
  );
}
// A create without a receipt. Any untracked VM could be ours until its TTL has parked it,
// allowing 15 minutes for a slow create command.
function confirmNeverCreated(s, a) {
  const list = boat("list");
  const matches = list.sandboxes.filter(
    (b) =>
      b.ref === (a.vm.bootRef ?? s.ref) &&
      b.repo === s.card.repo &&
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
function idle(t) {
  return t.settled === true && !t.activeRunId && !t.pendingRequestCount && !t.archived && !t.snoozed;
}
const attempted = (what, fn) => {
  try {
    fn();
  } catch {
    console.error("cleanup skipped: " + what);
  }
};
// After the end only. Best effort, repeatable, and it never touches kept evidence.
function cleanup(s) {
  const remove = (path) => {
    if (lstatSync(path, { throwIfNoEntry: false })?.isDirectory()) rmSync(path, { recursive: true, force: true });
  };
  const own = join(dir, id);
  attempted("parent scratch", () => remove(join(own, "parent")));
  for (const a of s.attempts) attempted(a.id + " qa-temp", () => remove(join(own, a.id, "qa-temp")));
  const [owner, name] = card.repo.split("/");
  for (const run of [`${name}-${id}`, `${owner}-${name}-${id}`, `${owner}/${name}/${id}`])
    attempted("Refinery run", () => remove(join(home, "t3-refinery", run)));
  // Worker branches of a stopped Mission can hold work nobody integrated.
  if (["landed", "merged", "ready-for-owner"].includes(s.phase)) {
    // mission/<id> holds the exact commit of a pr-safe Mission.
    const done = new RegExp(`^refs/heads/t3-thread/${id}/(a\\d+|verify|candidate)$`);
    attempted("remote branches", () => {
      for (const row of git("ls-remote", "origin", `refs/heads/t3-thread/${id}/*`).split("\n")) {
        const [sha, ref] = row.split(/\s+/);
        if (!done.test(ref ?? "") || (ref === "refs/heads/" + s.ref && sha !== s.candidate)) continue;
        attempted(ref, () => git("push", "--quiet", `--force-with-lease=${ref}:${sha}`, "origin", ":" + ref));
      }
    });
    attempted("local candidate", () => {
      const ref = "refs/heads/" + s.ref;
      if (git("for-each-ref", "--format=%(refname)", ref)) git("update-ref", "-d", ref, s.candidate);
    });
  }
  attempted("git worktree prune", () => git("worktree", "prune"));
}
function tickAll() {
  const file = join(dir, "missions.db");
  const missions = existsSync(file) ? new Store(file, true).active() : [];
  return {
    missions: missions.map(({ card: { id } }) => {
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
function run() {
  if (op === "tick" && id === "--all") return tickAll();
  check(/^[a-z][a-z0-9-]{0,39}$/.test(id ?? ""), usage);
  if (op !== "report") mkdirSync(dir, { recursive: true, mode: 0o700 });
  const store = new Store(join(dir, "missions.db"), op === "report");
  let s = store.get(id);
  if (op === "report") {
    check(s, "unknown mission");
    return s;
  }
  const x = op === "tick" ? {} : JSON.parse(readFileSync(0, "utf8"));
  if (op === "claim") {
    check(x.card?.id === id && parent, "claim needs a card with this Mission id, from the parent thread");
    if (s) {
      check(s.parent === parent && digest(x.card) === s.digest, "duplicate launch");
      return s;
    }
    const initial = claim(x.card, parent, Date.now(), hostModels());
    card = x.card;
    verifyParent(parent, card, initial.models);
    catchUp();
    guard(initial);
    const rules = policy();
    checkCeiling(rules, publishMode(card));
    verifyCommand(rules);
    return store.write(id, parent, x, (prev) => {
      check(!prev);
      return initial;
    });
  }
  check(s, "unknown mission");
  card = s.card;
  // The owner's exit when the parent thread is dead. Never a shortcut for a live parent or a child.
  const operator = ["abandon", "takeover"].includes(op) && x.confirmedOperator === true;
  check(op !== "abandon" || operator, "abandon needs confirmedOperator=true and a reason");
  if (op !== "tick" && !operator)
    check(
      parent === s.parent && x.generation === s.generation && x.revision === s.revision,
      "stale owner or revision",
    );
  const apply = (action, data = x) => {
    s = store.write(id, s.parent, s, (current) => {
      transition(current, action, data);
      if (action === "integrate" && current.attempts.find((t) => t.id === data.id)?.testContractChanges?.length) {
        // Reject bare directories and unknown paths before committing the integration intent.
        const a = current.attempts.find((t) => t.id === data.id);
        const files = new Set(
          git("ls-tree", "-r", "-z", "--name-only", a.base, "--", ...a.testContractChanges).split("\0"),
        );
        check(
          a.testContractChanges.every((p) => files.has(p)),
          "testContractChanges must name exact files at the worker base",
        );
      }
      return current;
    });
  };
  const attempt = (which = x.id) => s.attempts.find((t) => t.id === which);
  const publication = {
    get s() {
      return s;
    },
    apply,
    gh,
    tip,
    policy,
    onTrunk: (sha) => contains(sha, trunk()),
    // Private paths never reach GitHub.
    redact: (value) => JSON.parse(JSON.stringify(value).replaceAll(JSON.stringify(home).slice(1, -1), "~")),
    pushBranch(branch, sha) {
      const at = tip(branch);
      if (at === sha) return;
      if (at) {
        fetch(branch);
        check(contains(at, sha), `${branch} has commits this Mission did not make`);
      }
      git("push", "--quiet", `--force-with-lease=refs/heads/${branch}:${at}`, "origin", `${sha}:refs/heads/${branch}`);
    },
    landTrunk: () =>
      refinery("publish", {
        trunk: card.branch,
        startSha: card.start,
        candidateSha: s.candidate,
        candidateRef: s.ref,
      }),
  };
  function land(waitMs) {
    guardWriters();
    publish(publication, { waitMs, pollMs: Number(process.env.T3_MISSION_POLL_MS) || 15000 });
    if (s.terminal) cleanup(s);
    return s;
  }
  // A publication can land just before its own record. Never report that as cancelled.
  function alreadyLanded() {
    const done = s.publication && landed(publication);
    if (!done) return false;
    apply("complete", done);
    cleanup(s);
    return true;
  }
  function destroy(a, confirmed = false) {
    if (!confirmed) {
      apply("destroy", { id: a.id });
      boat("destroy", a.vm.sandbox);
    }
    confirmGone(a.vm);
    apply("settle", { id: a.id });
  }
  // Operator only. Safe to repeat after any interruption.
  function retire(a) {
    if (held(a) && !a.vm.sandbox) {
      confirmNeverCreated(s, a);
      apply("resolve", { id: a.id, confirmedAbsent: true, reason: x.reason });
    } else if (held(a)) {
      if (a.vm.state !== "destroying") apply("destroy", { id: a.id });
      try {
        confirmGone(a.vm);
      } catch {
        boat("destroy", a.vm.sandbox);
        confirmGone(a.vm);
      }
      apply("settle", { id: a.id });
    }
    if (attempt(a.id).state === "integrating") {
      const sha = landing(s, a);
      if (sha) apply("landed", { id: a.id, sha });
    }
    if (live(attempt(a.id))) apply("fail", { id: a.id, reason: x.reason });
  }
  if (op === "abandon") {
    if (s.terminal || alreadyLanded()) return s;
    apply(op);
    for (const a of s.attempts.filter((t) => live(t) || held(t))) {
      try {
        retire(a);
      } catch (e) {
        console.error("cleanup unresolved", a.id, e.message);
      }
    }
    check(s.terminal, "stop recorded, cleanup pending. Resolve the attempts above, then repeat abandon");
    cleanup(s);
    return s;
  }
  if (op === "tick" || op === "stop") {
    if (s.terminal) return s;
    // The parent waits for CI only briefly. Tick finishes an unattended publication.
    if (op === "tick" && s.publication && !s.stop) {
      if (!["paused", "blocked"].includes(s.phase) && Date.now() - s.updated > 300000) land(0);
      if (s.terminal) return s;
    }
    // Publication spends nothing, so slow CI may outlast the deadline by up to two hours.
    const due = Math.max(Date.parse(card.deadline), s.publication ? s.publication.started + 7200000 : 0);
    if (op === "stop") {
      if (alreadyLanded()) return s;
      apply("stop");
    } else if (!s.stop && Date.now() >= due) apply("expire");
    if (s.stop) {
      for (const a of s.attempts) {
        if (a.vm?.sandbox && a.vm.state !== "gone") {
          try {
            destroy(a, a.vm.state === "destroying");
          } catch {
            console.error("cleanup unresolved", a.id);
          }
        }
        const { state, vm } = attempt(a.id);
        if (
          ["ready", "returned"].includes(state) ||
          (["dispatching", "working"].includes(state) && vm?.state === "gone")
        )
          apply("fail", { id: a.id, reason: "stopped" });
      }
      if (s.terminal) cleanup(s);
    } else if (
      s.wake === undefined &&
      !s.publication &&
      !s.attempts.some(live) &&
      !["paused", "blocked"].includes(s.phase) &&
      Date.now() - s.updated > 600000
    ) {
      const t = thread(s.parent);
      if (idle(t) && Date.now() - Date.parse(t.updatedAt) > 600000 && t.projectId === s.card.projectId) {
        apply("wake");
        if (idle(thread(s.parent)))
          command("t3", [
            "thread",
            "send",
            s.parent,
            "Reconcile Mission " + id + " from its local report. Follow mission-coordinator.",
          ]);
      }
    }
    return s;
  }
  if (["publish", "complete"].includes(op)) {
    check(op === "publish" || publishMode(card) === "candidate", "use publish for " + publishMode(card));
    if (s.terminal) {
      cleanup(s);
      return s;
    }
    verifyParent(parent, card, s.models);
    return land(Number(process.env.T3_MISSION_CI_WAIT_MS ?? 240000));
  }
  if (["reserve", "dispatch", "integrate", "replay"].includes(op)) {
    verifyParent(parent, card, s.models);
    guard(s, op === "replay");
  }
  if (op === "baseline") {
    check(!s.verified && !s.stop && s.phase === "deciding");
    baseline(s);
    apply(op);
  } else if (op === "reserve" || op === "recover") {
    if (op === "reserve") apply(op);
    const a = op === "reserve" ? s.attempts.at(-1) : attempt();
    if (!a.vm) return s;
    check(a.state === "allocating");
    // A trunk checkout isn't a unique Mission identity after a lost create reply.
    if (op === "recover" && a.vm.bootRef && !a.vm.sandbox)
      check(
        x.confirmedIdentity === true,
        "confirm the exact sandbox from the create receipt before recovery",
      );
    const b =
      op === "recover"
        ? boat("list").sandboxes.find((b) => b.sandboxId === x.sandbox)
        : boat(
            "create",
            "--repo",
            `https://github.com/${card.repo}.git`,
            "--ref",
            a.vm.bootRef,
            "--expected-sha",
            a.vm.bootSha,
            "--size",
            card.vmSize ?? "small",
            "--ttl",
            String(a.vm.ttl),
            "--max-ttl",
            String(a.vm.ttl),
            "--access",
            "full-access",
          );
    check(
      b &&
        b.repo === s.card.repo &&
        b.ref === (a.vm.bootRef ?? s.ref) &&
        b.expectedSha === (a.vm.bootSha ?? a.base) &&
        b.ttlMinutes === a.vm.ttl &&
        b.maxTtlMinutes === a.vm.ttl &&
        !s.attempts.some((t) => t.id !== a.id && t.vm?.sandbox === b.sandboxId) &&
        Date.parse(b.createdAt) >= a.vm.started - 1000,
      "reconcile exact provider identity",
    );
    apply("identify", { id: a.id, sandbox: b.sandboxId, environment: b.environmentId });
    check(
      b.phase === "ready" &&
        b.headSha === (a.vm.bootSha ?? a.base) &&
        Date.parse(b.expiresAt) <= Date.parse(s.card.deadline) &&
        connected(b.environmentId),
      "destroy or reconcile allocation",
    );
    if (a.vm.bootRef) {
      check(
        !s.stop && s.candidate === a.base && Date.now() < Date.parse(s.card.deadline),
        "stale allocation, destroy this VM",
      );
      prepareCheckout(
        s,
        s.attempts.find((t) => t.id === a.id),
        boat,
      );
    }
    apply("linked", { id: a.id, sandbox: b.sandboxId, environment: b.environmentId, project: b.projectId });
  } else if (op === "collect") {
    const receipt = collect(dir, s, attempt(), x, boat);
    apply("collected", { id: x.id, receipt });
    return { receipt, revision: s.revision, generation: s.generation };
  } else if (op === "integrate" || op === "replay") {
    if (op === "integrate") apply(op);
    const a = attempt();
    check(
      a.state === "integrating",
      `${a.id} is ${a.state}, nothing to replay` + (a.lastReject ? ". Last rejection: " + describe(a.lastReject) : ""),
    );
    if (s.stop || ["paused", "blocked"].includes(s.phase) || Date.now() >= Date.parse(s.card.deadline)) {
      const sha = landing(s, a);
      check(sha, "no matching remote landing");
      apply("landed", { id: a.id, sha });
      return s;
    }
    const out = integrate(s, a);
    if (!out.ok) {
      const reject = rejection(out);
      check(tip(s.ref) === a.expected, describe(reject) + "\nCandidate moved. Reconcile before retry.");
      apply("reject", { id: a.id, reject });
      throw new Error(
        describe(reject) +
          `\n${a.id} is returned and the candidate is unchanged. Read report for the new revision, then retry integrate, ` +
          "return a fixed commit from the live VM, or fail it.",
      );
    }
    apply("landed", { id: a.id, sha: out.candidateSha });
  } else if (op === "retry-destroy") {
    const a = attempt();
    check(
      boat("list").sandboxes.some((b) => b.sandboxId === a.vm.sandbox && b.ref === (a.vm.bootRef ?? s.ref)),
      "verify destroy before retry",
    );
    apply(op);
    boat("destroy", a.vm.sandbox);
    destroy(a, true);
  } else if (op === "destroy" || op === "confirm-gone") destroy(attempt(), op === "confirm-gone");
  else {
    check(
      [
        "dispatch",
        "bind",
        "return",
        "fail",
        "pause",
        "resume",
        "blocked",
        "steer",
        "takeover",
        "resolve",
      ].includes(op),
    );
    if (op === "takeover") verifyParent(x.parent, card, s.models);
    if (op === "dispatch" && attempt()?.vm) check(connected(attempt().vm.environment));
    if (op === "resolve") {
      const a = attempt();
      if (a.state === "integrating")
        check(
          tip(s.ref) === a.expected &&
            !git("show-ref", "--heads")
              .split("\n")
              .some((l) => l.endsWith(" refs/heads/" + s.ref) && !l.startsWith(a.expected)),
        );
      if (a.state === "allocating") confirmNeverCreated(s, a);
    }
    if (op === "return" && x.worker && attempt()?.branch) {
      const pushed = tip(attempt().branch);
      check(
        pushed === x.worker,
        `${attempt().branch} is at ${pushed || "no commit"} on origin, not ${x.worker}. Push it, then return again`,
      );
    }
    apply(op);
    if (op === "return" || op === "fail") {
      try {
        pruneCaptures(dir, s, attempt());
      } catch {
        console.error("Handback recorded. Check private scratch cleanup before deleting anything.");
      }
      if (s.terminal) cleanup(s);
    }
  }
  return s;
}
try {
  const s = run();
  if (op === "collect" || id === "--all") console.log(JSON.stringify(s));
  else if (process.argv[4] === "--compact") {
    const attempts = s.attempts
      .filter((t) => live(t) || held(t) || t === s.attempts.at(-1))
      .map((t) => ({
        id: t.id,
        state: t.state,
        role: t.role,
        base: t.base,
        branch: t.branch,
        provider: t.provider,
        model: t.model,
        key: t.key,
        effort: t.effort,
        request: t.request,
        task: t.task,
        child: t.child,
        vm: t.vm,
        receipt: t.receipts?.at(-1),
        lastReject: t.lastReject,
      }));
    console.log(
      JSON.stringify({
        generation: s.generation,
        revision: s.revision,
        phase: s.phase,
        ref: s.ref,
        candidate: s.candidate,
        budget: budget(s),
        publishMode: publishMode(s.card),
        reviews: s.reviews,
        qaRounds: s.qaRounds,
        qaGate: s.qaGate,
        publication: s.publication,
        publishFailure: s.publishFailure,
        prUrl: s.prUrl,
        attempts,
      }),
    );
  } else console.log(JSON.stringify({ ...s, budget: budget(s) }, null, 2));
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
}
