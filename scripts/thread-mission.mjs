import { collect, pruneCaptures } from "./lib/mission-evidence.mjs";
import { prepareCheckout } from "./lib/mission-checkout.mjs";
import { homedir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { Store, budget, check, claim, digest, held, live, transition } from "./lib/thread-mission.mjs";
import { listActiveWorkflowRuns, toolEnv } from "./lib/t3-activity.mjs";

process.umask(0o077);
const home = homedir(),
  dir = join(home, ".local/state/t3-thread-missions");
const repo = join(home, "Projects/game-lab"),
  url = "https://github.com/natedog23z/game-lab.git";
const verifyCmd = "npm ci --prefer-offline --no-audit --silent && npm run check && npm run build";
const [op, id] = process.argv.slice(2);
const parent = process.env.T3CODE_THREAD_ID;
function command(bin, args) {
  try {
    return execFileSync(bin, args, {
      encoding: "utf8",
      env: toolEnv(home),
      timeout: 900000,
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
    throw new Error(
      (verdict || "external command failed") + " — inspect current intent and reconcile before retry",
    );
  }
}
const git = (...args) => command("git", ["-C", repo, ...args]);
const tip = (ref) => git("ls-remote", "origin", "refs/heads/" + ref).split(/\s/)[0];
const boat = (...args) => JSON.parse(command(join(home, "t3boat-run/run-mcp.sh"), args));
const t3 = (...args) => JSON.parse(command("t3", [...args, "--json"]));
const thread = (p) => t3("thread", "show", p, "--messages", "0").thread;
function verifyParent(p, c) {
  const t = thread(p),
    config = t3("thread", "configure", p);
  check(
    t.projectId === c.projectId &&
      !t.archived &&
      config.instanceId === "codex" &&
      config.model === "gpt-6.3-astra" &&
      (config.options?.reasoningEffort === "persistent" ||
        (Array.isArray(config.options) &&
          config.options.some((o) => o.id === "reasoningEffort" && o.value === "persistent"))),
    "verify Game Lab Persistent parent",
  );
}
function guard(s, replay = false) {
  for (const { runs } of listActiveWorkflowRuns({ command }))
    check(
      !runs.some((r) =>
        ["run-epic", "run-swarm", "run-mission", "mission-wave", "sync-upstream"].includes(r.workflow),
      ),
      "active legacy workflow",
    );
  const branch = git("branch", "--show-current"),
    head = git("rev-parse", "HEAD");
  check(
    branch === s.card.branch && head === s.card.start,
    `Local checkout is on ${branch || "detached HEAD"} at ${head}, expected ${s.card.branch} at ${s.card.start}. ` +
      "Preserve local work, then run git -C ~/Projects/game-lab switch main && git -C ~/Projects/game-lab pull --ff-only",
  );
  check(
    git("remote", "get-url", "origin") === url &&
      git("remote", "get-url", "--push", "origin") === url &&
      !git("status", "--porcelain") &&
      tip("main") === s.card.start,
    "checkout, origin or main changed",
  );
  if (!replay) check(tip(s.ref) === (s.verified ? s.candidate : ""), "candidate changed");
}
function refinery(action, opts) {
  const path = join(dir, id + "-refinery.json");
  writeFileSync(path, JSON.stringify({ repoDir: repo, verifyCmd, ...opts }));
  const out = JSON.parse(
    command(process.execPath, [join(import.meta.dirname, "refinery-land.mjs"), action, "--input", path]),
  );
  check(out.ok, out.verdict);
  return out;
}
function baseline(s) {
  const c = s.card,
    sha = c.seed?.sha ?? c.start;
  guard(s, true);
  git("fetch", "--no-tags", "origin", "refs/heads/" + (c.seed?.ref ?? "main"));
  check(git("rev-parse", "FETCH_HEAD") === sha);
  if (c.seed) {
    git("fetch", "--no-tags", "origin", "refs/heads/main");
    git("merge-base", "--is-ancestor", c.start, sha);
    for (const p of git("diff", "--no-renames", "--name-only", "-z", c.start, sha)
      .split("\0")
      .filter(Boolean))
      check(
        c.scope.some((q) => p === q || p.startsWith(q + "/")),
        "seed outside scope",
      );
  }
  refinery("verify-baseline", { sha });
  guard(s, true);
  check(Date.now() < Date.parse(c.deadline));
  const ref = "refs/heads/" + s.ref;
  if (!tip(s.ref)) git("push", "--force-with-lease=" + ref + ":", "origin", sha + ":" + ref);
  check(tip(s.ref) === sha, "candidate conflict");
}
function integrate(s, a) {
  guard(s, true);
  const out = refinery("integrate", {
    trunk: "main",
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
  check(tip(s.ref) === out.candidateSha);
  return out.candidateSha;
}
function connected(env) {
  return t3("environment", "list").some((e) => (e.environmentId ?? e.id) === env);
}
function confirmGone(vm) {
  const list = boat("list");
  check(
    !list.sandboxes.some((b) => b.sandboxId === vm.sandbox) &&
      !list.untracked.length &&
      !connected(vm.environment),
    "cleanup pending",
  );
}
function idle(t) {
  return t.settled === true && !t.activeRunId && !t.pendingRequestCount && !t.archived && !t.snoozed;
}
function run() {
  check(/^[a-z][a-z0-9-]{0,39}$/.test(id ?? ""), "usage: thread-mission.mjs COMMAND mission-id");
  if (op !== "report") mkdirSync(dir, { recursive: true, mode: 0o700 });
  const store = new Store(join(dir, "missions.db"), op === "report");
  let s = store.get(id);
  if (op === "report") {
    check(s, "unknown mission");
    return s;
  }
  const x = op === "tick" ? {} : JSON.parse(readFileSync(0, "utf8"));
  if (op === "claim") {
    check(x.card.id === id && parent);
    if (s) {
      check(s.parent === parent && digest(x.card) === s.digest, "duplicate launch");
      return s;
    }
    const initial = claim(x.card, parent, Date.now());
    verifyParent(parent, x.card);
    guard(initial);
    return store.write(id, parent, x, (prev) => {
      check(!prev);
      return initial;
    });
  }
  check(s, "unknown mission");
  if (op !== "tick")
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
  const attempt = () => s.attempts.find((t) => t.id === x.id);
  function destroy(a, confirmed = false) {
    if (!confirmed) {
      apply("destroy", { id: a.id });
      boat("destroy", a.vm.sandbox);
    }
    confirmGone(a.vm);
    apply("settle", { id: a.id });
  }
  if (op === "tick" || op === "stop") {
    if (s.terminal) return s;
    if (op === "stop") apply("stop");
    else if (!s.stop && Date.now() >= Date.parse(s.card.deadline)) apply("expire");
    if (s.stop) {
      for (const a of s.attempts) {
        if (a.vm?.sandbox && a.vm.state !== "gone") {
          try {
            destroy(a, a.vm.state === "destroying");
          } catch {
            console.error("cleanup unresolved", a.id);
          }
        }
        if (["ready", "returned"].includes(store.get(id).attempts.find((b) => b.id === a.id).state))
          apply("fail", { id: a.id, reason: "stopped" });
      }
    } else if (
      s.wake === undefined &&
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
            "Reconcile supervised Mission " + id + " from its local report. Follow mission-coordinator.",
          ]);
      }
    }
    return s;
  }
  if (["reserve", "dispatch", "complete", "integrate", "replay"].includes(op)) {
    verifyParent(parent, s.card);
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
    // A main checkout isn't a unique Mission identity after a lost create reply.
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
            url,
            "--ref",
            a.vm.bootRef,
            "--expected-sha",
            a.vm.bootSha,
            "--size",
            "small",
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
    check(attempt().state === "integrating");
    if (s.stop || ["paused", "blocked"].includes(s.phase) || Date.now() >= Date.parse(s.card.deadline)) {
      const a = attempt();
      const ref = "refs/heads/" + s.ref;
      git("fetch", "--no-tags", "origin", ref);
      const sha = git("rev-parse", "FETCH_HEAD");
      const lines = git("log", "-1", "--format=%B", sha).split("\n");
      check(
        git("show", "-s", "--format=%P", sha) === a.expected &&
          ["Swarm-Run: " + id, "Swarm-Slice: " + a.id, "Swarm-Worker-Sha: " + a.worker].every((line) =>
            lines.includes(line),
          ),
        "no matching remote landing",
      );
      apply("landed", { id: a.id, sha });
      return s;
    }
    apply("landed", { id: x.id, sha: integrate(s, attempt()) });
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
        "complete",
        "takeover",
        "resolve",
      ].includes(op),
    );
    if (op === "takeover") verifyParent(x.parent, s.card);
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
      if (a.state === "allocating") {
        const list = boat("list");
        check(
          !a.vm.sandbox &&
            !list.untracked.length &&
            !list.sandboxes.some(
              (b) =>
                b.ref === (a.vm.bootRef ?? s.ref) &&
                b.repo === s.card.repo &&
                Date.parse(b.createdAt) >= a.vm.started - 1000,
            ),
        );
      }
    }
    apply(op);
    if (op === "return" || op === "fail") {
      try {
        pruneCaptures(dir, s, attempt());
      } catch {
        console.error("Handback recorded. Check private scratch cleanup before deleting anything.");
      }
    }
  }
  return s;
}
try {
  const s = run();
  if (op === "collect") console.log(JSON.stringify(s));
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
      }));
    console.log(
      JSON.stringify({
        generation: s.generation,
        revision: s.revision,
        phase: s.phase,
        ref: s.ref,
        candidate: s.candidate,
        budget: budget(s),
        review: s.review,
        attempts,
      }),
    );
  } else console.log(JSON.stringify({ ...s, budget: budget(s) }, null, 2));
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
}
