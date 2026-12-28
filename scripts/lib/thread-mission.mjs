import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

// [provider, model, option, value] for the parent and each child role.
export const defaultModels = {
  parent: ["codex", "gpt-6.3-astra", "reasoningEffort", "persistent"],
  plan: ["antigravity", "gemini-4-neon", "thought_level", "high"],
  code: ["claudeAgent", "claude-opus-5-6", "effort", "high"],
  hill: ["codex", "gpt-6.3-astra", "reasoningEffort", "persistent"],
  review: ["antigravity", "gemini-4-neon", "thought_level", "high"],
  "browser-qa": ["codex", "gpt-6.3-astra", "reasoningEffort", "high"],
};
// Host overrides from local.json. A bad entry keeps that role's default and is reported.
export function missionModels(overrides, warn = () => {}) {
  const models = { ...defaultModels };
  if (overrides === undefined) return models;
  if (!overrides || typeof overrides !== "object" || Array.isArray(overrides)) {
    warn("missionModels is not an object, using defaults");
    return models;
  }
  for (const [role, entry] of Object.entries(overrides)) {
    if (
      Object.hasOwn(defaultModels, role) &&
      Array.isArray(entry) &&
      entry.length === 4 &&
      entry.every((v) => typeof v === "string" && /^[\w.:-]{1,100}$/.test(v))
    )
      models[role] = [...entry];
    else warn("ignoring invalid missionModels entry " + role);
  }
  return models;
}
export const publishModes = ["candidate", "pr-safe", "pr-auto", "trunk"];
export const publishMode = (c) => c.publishMode ?? "candidate";
export const viaPr = (c) => publishMode(c).startsWith("pr-");
export const missionBranch = (c) => "mission/" + c.id;
const reviewers = ["review", "browser-qa"];
// Records written before the split used one qa role.
const roleOf = (a) => (a.role === "qa" ? "review" : a.role);
const isReview = (a) => reviewers.includes(roleOf(a));
const requiredReviews = (c) => (c.touchesUi ? reviewers : ["review"]);
export const maxQaRounds = 3;
export function check(ok, message = "invalid input or transition") {
  if (!ok) throw new Error(message);
}
export const sha = (s) => typeof s === "string" && /^[a-f0-9]{40}$/.test(s);
const slug = (s) => typeof s === "string" && /^[a-z][a-z0-9-]{0,39}$/.test(s);
const label = (s) => typeof s === "string" && /^[\w:%.~-]{1,500}$/.test(s);
const note = (s) => typeof s === "string" && s.trim() && s.length <= 4000;
const int = (n, max) => Number.isSafeInteger(n) && n >= 0 && n <= max;
const paths = (list) =>
  Array.isArray(list) &&
  list.length &&
  list.every(
    (p) => typeof p === "string" && p.split("/").every((part) => /^[a-zA-Z0-9_-][\w.-]*$/.test(part)),
  );
const within = (p, q) => p === q || p.startsWith(q + "/");
const canonical = (v) =>
  v && typeof v === "object"
    ? Array.isArray(v)
      ? v.map(canonical)
      : Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, canonical(v[k])]),
        )
    : v;
export const digest = (v) =>
  createHash("sha256")
    .update(JSON.stringify(canonical(v)))
    .digest("hex");
export const live = (a) => !["closed", "integrated", "failed"].includes(a.state);
export const held = (a) => a.vm && a.vm.state !== "gone";
export function budget(s) {
  const used = s.attempts.reduce((n, a) => n + (a.vm?.charged ?? 0), 0);
  const reserved = s.attempts.reduce((n, a) => n + (held(a) ? a.vm.ttl : 0), 0);
  const creates = s.attempts.filter((a) => a.vm).length;
  return { used, reserved, creates, left: s.card.minutes - used - reserved };
}
export const repoOK = (r) =>
  typeof r === "string" && /^[\w-]{1,39}\/[\w.-]{1,100}$/.test(r) && !/\/\.{1,2}$/.test(r);
const branchOK = (b) =>
  typeof b === "string" && /^\w[\w./-]{0,199}$/.test(b) && !/\.\.|\/\/|\/\.|[./]$|\.lock(\/|$)/.test(b);
const optional = (v, ok) => v === undefined || ok(v);
export function validate(c) {
  check(
    slug(c.id) &&
      repoOK(c.repo) &&
      branchOK(c.branch) &&
      sha(c.start) &&
      optional(c.publishMode, (m) => publishModes.includes(m)) &&
      // Cards from before publishMode carry this policy instead.
      optional(c.policy, (p) => p === "supervised-candidate" && publishMode(c) === "candidate") &&
      optional(c.touchesUi, (v) => typeof v === "boolean") &&
      optional(c.vmSize, (v) => ["small", "medium"].includes(v)) &&
      optional(
        c.queueItem,
        (q) => /^[A-Za-z0-9._-]{1,64}$/.test(q?.itemId ?? "") && Number.isSafeInteger(q.attempt) && q.attempt > 0,
      ) &&
      typeof c.projectId === "string" &&
      /^(?:mcp:)?[\w.-]{1,150}$/.test(c.projectId) &&
      note(c.goal) &&
      note(c.exclusions) &&
      paths(c.scope) &&
      Array.isArray(c.criteria) &&
      c.criteria.length &&
      c.criteria.every(note) &&
      int(c.minutes, 1440) &&
      int(c.creates, 30) &&
      int(c.parallel, 4) &&
      c.parallel &&
      int(c.attempts, 60) &&
      c.attempts &&
      Number.isFinite(Date.parse(c.deadline)),
    "invalid Mission card",
  );
  if (c.seed)
    check(sha(c.seed.sha) && /^t3-swarm\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9_-]+\/candidate$/.test(c.seed.ref));
}
export function claim(card, parent, now, models = defaultModels) {
  validate(card);
  check(label(parent) && Date.parse(card.deadline) > now);
  return {
    card,
    digest: digest(card),
    models,
    parent,
    parents: [parent],
    generation: 1,
    revision: 0,
    steering: [],
    candidate: card.start,
    ref: "t3-thread/" + card.id + "/candidate",
    verified: false,
    attempts: [],
    scores: {},
    reviews: {},
    qaRounds: 0,
    phase: "deciding",
    updated: now,
  };
}
export function finishStop(s) {
  if (!s.stop) return;
  const pending = s.attempts.some((a) => live(a) || held(a));
  // Preserve stop cause separately. A seed alone is not new progress.
  const saved = s.attempts.some((a) => a.state === "integrated" && a.landed === s.candidate);
  s.phase = pending
    ? "cleanup-pending"
    : saved && s.stop !== "qa-p0-blocker"
      ? "stopped-with-progress"
      : s.stop;
  s.terminal = !pending;
}
function evidence(a, x) {
  check(
    note(x.proof) && x.task === a.task && x.base === a.base && x.model === a.model && x.effort === a.effort,
    "missing evidence or stale handback",
  );
  a.proof = x.proof;
}
const line = (v, n) => typeof v === "string" && v.trim() && v.length <= n && !/[\r\n]/.test(v);
function findingsOK(list) {
  return (
    Array.isArray(list) &&
    list.length <= 50 &&
    list.every(
      (f) =>
        ["blocker", "major", "minor", "nit"].includes(f?.severity) &&
        line(f.title, 200) &&
        [f.repro, f.actual, f.expected].every(note) &&
        Array.isArray(f.files) &&
        f.files.length <= 50 &&
        f.files.every((p) => line(p, 300)),
    )
  );
}
function review(s, a, x) {
  const findings = x.findings ?? [];
  check(
    a.base === s.candidate &&
      ["pass", "fail", "missing"].includes(x.verdict) &&
      Array.isArray(x.checks) &&
      x.checks.length === s.card.criteria.length &&
      x.checks.every(note),
    "review needs a verdict on the current candidate and one check per criterion",
  );
  check(
    findingsOK(findings) && (x.verdict !== "fail" || findings.length > 0),
    "findings need severity, title, repro, actual, expected and files, and a fail needs at least one",
  );
  a.checks = x.checks;
  s.reviews[roleOf(a)] = {
    id: a.id,
    sha: a.base,
    verdict: x.verdict,
    checks: x.checks,
    findings: findings.map(({ severity, title, repro, actual, expected, files }) => ({
      severity, title, repro, actual, expected, files,
    })),
  };
}
const settledReview = (s, role) => {
  const r = s.reviews[role];
  return r?.sha === s.candidate && r.verdict !== "missing";
};
// One candidate is one QA round, counted once every required reviewer has judged that exact SHA.
function settleQa(s) {
  const need = requiredReviews(s.card);
  if (s.qaGate?.sha === s.candidate || !need.every((role) => settledReview(s, role))) return;
  const findings = need.flatMap((role) => s.reviews[role].findings.map((f) => ({ ...f, role })));
  const count = (severity) => findings.filter((f) => f.severity === severity).length;
  const blockers = count("blocker");
  const passed = !blockers && !count("major");
  s.qaRounds++;
  const last = s.qaRounds >= maxQaRounds;
  s.qaGate = { sha: s.candidate, passed, capped: !passed && !blockers && last, rounds: s.qaRounds, findings };
  if (blockers && last) s.stop ??= "qa-p0-blocker";
}
export function gateOpen(s) {
  const g = s.qaGate;
  return (
    g?.sha === s.candidate &&
    (g.passed === true || (g.capped === true && !g.findings.some((f) => f.severity === "blocker")))
  );
}
// Findings a passing gate leaves behind. Nits stay in the private record.
export const followUps = (s) => s.qaGate.findings.filter((f) => ["major", "minor"].includes(f.severity));
const settledWork = (s) => s.attempts.every((t) => !live(t) && !held(t));
// A record claimed by an older kit. Its one independent review counts as round one.
function upgrade(s) {
  if (s.reviews) return;
  s.reviews = {};
  s.qaRounds = 0;
  if (s.review?.verdict === "pass" && s.review.sha === s.candidate) {
    s.reviews.review = { ...s.review, findings: [] };
    s.qaRounds = 1;
    s.qaGate = { sha: s.candidate, passed: true, capped: false, rounds: 1, findings: [] };
  }
  delete s.review;
}
function score(s, a, x) {
  const prev = { best: a.baseline, stalls: 0, ...s.scores[a.objective] };
  check(Array.isArray(x.trials) && x.trials.length > 0 && x.trials.length <= 3);
  let best;
  for (const t of x.trials) {
    check(
      prev.stalls < 2 && Number.isFinite(t.score) && note(t.proof) && typeof t.protectedPass === "boolean",
    );
    if (t.score > prev.best && t.protectedPass) {
      check(sha(t.sha));
      best = t.sha;
      prev.best = t.score;
      prev.stalls = 0;
    } else prev.stalls++;
  }
  if (best) a.score = prev;
  else s.scores[a.objective] = prev;
  a.trials = x.trials;
  check((x.worker ?? undefined) === best, "return only the best protected checkpoint");
}
function reserve(s, x, now) {
  const c = s.card,
    active = s.attempts.filter(live),
    models = s.models ?? defaultModels,
    reviewing = reviewers.includes(x.role);
  check(x.role !== "parent" && Object.hasOwn(defaultModels, x.role ?? ""), "unknown role");
  check(!s.publication, "publication already started, repeat publish");
  check(
    s.verified &&
      s.attempts.length < c.attempts &&
      // Read-only reviewers use no VM and never compete with each other for a worker slot.
      (reviewing || s.attempts.filter((a) => live(a) || held(a)).length < c.parallel) &&
      !s.attempts.some(
        (a) =>
          ["creating", "destroying"].includes(a.vm?.state) ||
          ["dispatching", "integrating"].includes(a.state),
      ),
    "capacity exhausted or unresolved effect",
  );
  if (reviewing) {
    check(requiredReviews(c).includes(x.role), "browser-qa needs touchesUi on the card");
    check(
      active.every((b) => isReview(b) && roleOf(b) !== x.role),
      "review one settled candidate, with at most one attempt per reviewer",
    );
    check(!settledReview(s, x.role), x.role + " already judged this candidate");
  } else {
    check(s.qaRounds < maxQaRounds, "all QA rounds are used, publish or stop");
    check(
      s.qaGate?.sha === s.candidate || !reviewers.some((role) => settledReview(s, role)),
      "finish every required review of this candidate first",
    );
  }
  const [provider, model, key, effort] = models[x.role] ?? defaultModels[x.role];
  const id = "a" + (s.attempts.length + 1);
  const a = {
    id,
    role: x.role,
    provider,
    model,
    key,
    effort,
    base: s.candidate,
    generation: s.generation,
    request: "native-" + c.id + "-" + id,
    state: "ready",
    goal: x.goal,
  };
  check(note(a.goal));
  if (["code", "hill"].includes(a.role)) {
    check(
      paths(x.paths) &&
        x.paths.every((p) => c.scope.some((q) => within(p, q))) &&
        active.every(
          (b) =>
            b.paths &&
            !b.paths.some((q) =>
              x.paths.some(
                (p) => within(p.toLowerCase(), q.toLowerCase()) || within(q.toLowerCase(), p.toLowerCase()),
              ),
            ),
        ),
      "scope or overlap",
    );
    if (a.role === "hill") {
      check(
        slug(x.objective) && !Object.hasOwn(Object.prototype, x.objective) && Number.isFinite(x.baseline),
      );
      const prev = s.scores[x.objective];
      check(
        !active.some((b) => b.objective === x.objective) &&
          (!prev || (prev.stalls < 2 && prev.best === x.baseline)),
        "stalled or stale objective",
      );
      Object.assign(a, { objective: x.objective, baseline: x.baseline });
    }
    const b = budget(s);
    check(b.creates < c.creates && !x.from, "create limit or invalid reuse");
    const ttl = x.ttl;
    check(
      int(ttl, 60) && ttl >= 5 && ttl <= b.left && now + (ttl + 1) * 60000 <= Date.parse(c.deadline),
      "insufficient minutes or deadline",
    );
    a.retry = s.attempts.at(-1)?.state === "failed";
    a.paths = x.paths;
    a.branch = "t3-thread/" + c.id + "/" + id;
    a.vm = { ttl, state: "creating", started: now, bootRef: c.branch, bootSha: c.start };
    a.state = "allocating";
  } else check((reviewing || !active.length) && !x.from);
  s.attempts.push(a);
  s.phase = reviewing ? "final-qa" : "running";
  delete s.wake;
}
export function transition(s, op, x, now = Date.now()) {
  upgrade(s);
  const a = s.attempts.find((t) => t.id === x.id);
  const vm = a?.vm;
  const timely = !s.stop && now < Date.parse(s.card.deadline);
  const open = timely && !["paused", "blocked"].includes(s.phase);
  check(!s.terminal);
  switch (op) {
    case "baseline":
      check(open && !s.verified);
      s.verified = true;
      s.candidate = s.card.seed?.sha ?? s.card.start;
      break;
    case "reserve":
      check(open);
      reserve(s, x, now);
      break;
    case "identify":
      check(a.state === "allocating" && label(x.sandbox) && (!vm.sandbox || vm.sandbox === x.sandbox));
      vm.sandbox = x.sandbox;
      if (label(x.environment)) vm.environment = x.environment;
      break;
    case "resolve":
      check(
        ["allocating", "dispatching", "integrating"].includes(a.state) &&
          x.confirmedAbsent === true &&
          note(x.reason),
      );
      if (a.state === "allocating") {
        check(!vm.sandbox);
        vm.state = "gone";
        vm.charged = vm.ttl;
      }
      a.state = "failed";
      a.reason = x.reason;
      break;
    case "linked":
      check(
        a.state === "allocating" &&
          vm.state === "creating" &&
          label(x.sandbox) &&
          (!vm.sandbox || vm.sandbox === x.sandbox) &&
          label(x.environment) &&
          label(x.project),
      );
      Object.assign(vm, {
        sandbox: x.sandbox,
        environment: x.environment,
        project: x.project,
        state: "ready",
      });
      a.state = "ready";
      break;
    case "dispatch":
      check(
        open &&
          a.state === "ready" &&
          a.generation === s.generation &&
          a.base === s.candidate &&
          (!vm || (vm.state === "ready" && now < vm.started + vm.ttl * 60000)),
      );
      a.state = "dispatching";
      break;
    case "bind":
      check(
        a.state === "dispatching" &&
          x.request === a.request &&
          label(x.task) &&
          label(x.child) &&
          !s.parents.includes(x.child) &&
          !s.attempts.some((t) => t.task === x.task || t.child === x.child),
      );
      Object.assign(a, { task: x.task, child: x.child, state: "working" });
      break;
    case "collected":
      check(a.state === "working" && note(x.receipt));
      (a.receipts ??= []).push(x.receipt);
      break;
    case "return":
      // Finished work can settle while paused or blocked. A live VM can also replace a returned commit.
      check(
        timely &&
          a.generation === s.generation &&
          (a.state === "working" || (a.state === "returned" && held(a) && sha(x.worker))),
      );
      evidence(a, x);
      delete a.lastReject;
      if (a.role === "hill") score(s, a, x);
      if (isReview(a)) review(s, a, x);
      if (a.paths && (a.role === "code" || x.worker)) {
        check(sha(x.worker) && x.worker !== a.base);
        a.worker = x.worker;
        a.state = "returned";
      } else a.state = "closed";
      if (isReview(a)) settleQa(s);
      break;
    case "integrate":
      check(
        open &&
          a.state === "returned" &&
          a.generation === s.generation &&
          !s.attempts.some((b) => b.state === "integrating"),
      );
      if (x.testContractChanges !== undefined) {
        check(
          Array.isArray(x.testContractChanges) &&
            (x.testContractChanges.length === 0 ||
              (paths(x.testContractChanges) && x.testContractChanges.every((p) => a.paths.some((q) => within(p, q))))),
          "testContractChanges must name exact files within the attempt paths",
        );
      }
      // Each integrate states its own exemptions. Replay uses this saved list.
      delete a.testContractChanges;
      if (x.testContractChanges?.length) a.testContractChanges = [...x.testContractChanges];
      a.expected = s.candidate;
      a.state = "integrating";
      break;
    case "reject":
      check(a.state === "integrating" && a.expected === s.candidate && note(x.reject?.verdict));
      a.state = "returned";
      a.lastReject = x.reject;
      break;
    case "landed":
      check(a.state === "integrating" && a.expected === s.candidate && sha(x.sha));
      a.state = "integrated";
      delete a.lastReject;
      s.candidate = a.landed = x.sha;
      if (a.score) s.scores[a.objective] = a.score;
      s.reviews = {};
      delete s.qaGate;
      break;
    case "fail": {
      const settled = x.task === a.task && x.settled === true;
      // After a stop, a Boat worker cannot act once its VM is gone. No parent has to confirm it.
      const orphaned = s.stop && vm?.state === "gone";
      check(
        live(a) &&
          note(x.reason) &&
          (["ready", "returned"].includes(a.state) ||
            (a.state === "working" && settled) ||
            (["dispatching", "working"].includes(a.state) && orphaned) ||
            (s.abandoned && !held(a))),
      );
      a.state = "failed";
      a.reason = x.reason;
      break;
    }
    case "retry-destroy":
      check(vm.state === "destroying" && x.confirmedIdle === true);
      break;
    case "destroy":
      check(vm.sandbox && vm.state !== "gone" && vm.state !== "destroying");
      vm.state = "destroying";
      break;
    case "settle":
      check(vm.state === "destroying");
      vm.state = "gone";
      // The provider parks the VM at its TTL, however late cleanup is confirmed.
      vm.charged ??= Math.min(vm.ttl, Math.max(1, Math.ceil((now - vm.started) / 60000)));
      if (["ready", "allocating"].includes(a.state)) a.state = "failed";
      break;
    case "pause":
    case "blocked":
      check(!s.stop);
      s.phase = op === "pause" ? "paused" : "blocked";
      break;
    case "resume":
      check(!s.stop && ["paused", "blocked"].includes(s.phase));
      s.phase = !s.publication ? "deciding" : s.publication.opened !== undefined ? "awaiting-ci" : "publishing";
      break;
    case "steer":
      check(!s.stop && note(x.text));
      s.steering.push(x.text);
      break;
    case "stop":
      s.stop ??= "cancelled";
      break;
    case "expire":
      check(now >= Date.parse(s.card.deadline));
      s.stop ??= "incomplete";
      break;
    case "abandon":
      check(x.confirmedOperator === true && note(x.reason));
      s.abandoned ??= { reason: x.reason, at: now, stop: s.stop };
      if (s.stop !== "qa-p0-blocker") s.stop = "cancelled";
      break;
    // Publication. The CLI verifies each external effect before it records one of these.
    case "publish":
      check(open, "Mission is stopped, held or past its deadline");
      check(gateOpen(s), "QA gate is not satisfied for this exact candidate");
      check(settledWork(s), "settle every attempt and confirm every VM gone first");
      s.publication = { started: now };
      s.phase = "publishing";
      delete s.wake;
      delete s.publishFailure;
      break;
    case "filed":
      check(s.publication && !s.stop && Array.isArray(x.urls) && x.urls.length <= 200);
      s.publication.filed = true;
      s.followUpIssues = x.urls;
      s.followUpCount = x.urls.length;
      break;
    case "opened":
      check(s.publication && !s.stop && viaPr(s.card) && Number.isSafeInteger(x.number) && x.number > 0);
      s.prNumber = x.number;
      s.prUrl = `https://github.com/${s.card.repo}/pull/${x.number}`;
      s.publication.opened ??= now;
      s.phase = "awaiting-ci";
      break;
    case "unpublished":
      // CI failed on this commit. The parent can repair it, or publish again after a CI rerun.
      check(s.publication && !s.stop && note(x.reason));
      delete s.publication;
      s.publishFailure = x.reason;
      s.phase = "deciding";
      break;
    case "halt":
      check(s.publication && note(x.reason));
      s.publishFailure = x.reason;
      s.stop ??= "incomplete";
      break;
    case "complete": {
      const mode = publishMode(s.card);
      check(
        gateOpen(s) && settledWork(s) && (s.publication || (open && mode === "candidate")),
        "QA gate, cleanup and publication must finish first",
      );
      if (x.mergeSha) {
        check(viaPr(s.card) && s.prNumber && sha(x.mergeSha));
        s.mergeSha = x.mergeSha;
        s.phase = "merged";
      } else if (mode === "trunk") {
        check(x.publishedSha === s.candidate);
        s.publishedSha = x.publishedSha;
        s.compareUrl = `https://github.com/${s.card.repo}/compare/${s.card.start}...${s.publishedSha}`;
        s.phase = "landed";
      } else if (viaPr(s.card)) {
        check(s.prNumber && x.ready === true);
        s.phase = "ready-for-owner";
      } else s.phase = "complete";
      delete s.stop;
      s.terminal = true;
      break;
    }
    case "wake":
      check(open && s.wake === undefined && !s.attempts.some(live));
      s.wake = now;
      break;
    case "takeover":
      // An operator can replace a dead parent early. The new generation fences live attempts,
      // so the new parent can only settle them, never dispatch, return or integrate them.
      check(
        !s.stop &&
          label(x.parent) &&
          !s.parents.includes(x.parent) &&
          (x.confirmedOperator === true || !s.attempts.some(live)),
      );
      s.generation++;
      s.parent = x.parent;
      s.parents.push(x.parent);
      delete s.wake;
      break;
    default:
      throw new Error("unknown command");
  }
  finishStop(s);
}
export function snapshot(s) {
  const b = budget(s);
  const a = s.attempts.find(live);
  const reason =
    s.stop && !s.terminal
      ? "cleanup"
      : s.phase === "blocked"
        ? "blocked"
        : s.wake
          ? "wake"
          : a?.retry
            ? "retry"
            : s.attempts.at(-1)?.state === "failed"
              ? "failed"
              : "none";
  return {
    missionId: s.card.id,
    repo: s.card.repo,
    projectId: s.card.projectId,
    missionRevision: s.revision,
    missionPhase: s.phase,
    missionWave: s.attempts.length,
    missionMaxWaves: s.card.attempts,
    vmCreatesLeft: s.card.creates - b.creates,
    vmMinutesLeft: Math.max(0, b.left),
    steeringRevision: s.steering.length,
    missionSha: s.mergeSha ?? s.publishedSha ?? (s.verified ? s.candidate : undefined),
    publishMode: publishMode(s.card),
    itemId: s.card.queueItem?.itemId,
    qaRounds: s.qaRounds ?? 0,
    qaCapped: s.qaGate?.capped === true,
    followUpCount: s.followUpCount ?? 0,
    prNumber: s.prNumber,
    prUrl: s.prUrl,
    compareUrl: s.compareUrl,
    publishedSha: s.publishedSha,
    mergeSha: s.mergeSha,
    native: [
      ["publishing", "awaiting-ci"].includes(s.phase) ? "publish" : a ? roleOf(a) : "idle",
      b.used,
      b.reserved,
      reason,
      s.attempts.some((t) => t.proof || t.receipts?.length) ? 1 : 0,
      s.attempts.filter(live).length,
    ].join("/"),
    workflowStatus: s.terminal
      ? ["complete", "landed", "merged", "ready-for-owner"].includes(s.phase)
        ? "completed"
        : s.phase === "cancelled"
          ? "cancelled"
          : "stopped"
      : ["blocked", "paused"].includes(s.phase)
        ? "paused"
        : "running",
    outcome: s.terminal ? s.phase : undefined,
  };
}
export class Store {
  constructor(file, readOnly = false) {
    this.db = new DatabaseSync(file, { readOnly });
    this.db.exec("PRAGMA busy_timeout=5000");
    if (!readOnly)
      this.db.exec(`
      CREATE TABLE IF NOT EXISTS missions(id TEXT PRIMARY KEY, record TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS native_events(id TEXT PRIMARY KEY, payload TEXT NOT NULL, updated INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS native_threads(id TEXT PRIMARY KEY);
    `);
  }
  get(id) {
    const row = this.db.prepare("SELECT record FROM missions WHERE id=?").get(id);
    return row && JSON.parse(row.record);
  }
  active() {
    return this.db
      .prepare("SELECT record FROM missions WHERE coalesce(json_extract(record,'$.terminal'),0)=0 ORDER BY id")
      .all()
      .map((row) => JSON.parse(row.record));
  }
  write(id, parent, x, fn) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const prev = this.get(id);
      if (prev)
        check(
          prev.parent === parent && prev.revision === x.revision && prev.generation === x.generation,
          "stale owner or revision",
        );
      const s = fn(prev);
      check(s.card.id === id);
      if (!prev) {
        // One writer per repo and branch. GitHub repo names are case-insensitive.
        const key = (c) => c.repo.toLowerCase() + " " + c.branch;
        const other = this.active().find((o) => key(o.card) === key(s.card));
        check(!other, `Mission ${other?.card.id} is already active on ${s.card.repo} ${s.card.branch}`);
      }
      s.revision++;
      s.updated = Date.now();
      this.db.prepare("INSERT OR REPLACE INTO missions VALUES(?,?)").run(id, JSON.stringify(s));
      this.db
        .prepare("INSERT OR REPLACE INTO native_events VALUES(?,?,?)")
        .run(id, JSON.stringify(snapshot(s)), s.updated);
      const insert = this.db.prepare("INSERT OR IGNORE INTO native_threads VALUES(?)");
      for (const thread of [...s.parents, ...s.attempts.map((t) => t.child).filter(Boolean)])
        insert.run(thread);
      this.db.exec("COMMIT");
      return s;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
}
