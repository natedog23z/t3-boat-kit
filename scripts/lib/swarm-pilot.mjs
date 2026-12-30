// Pilot SWARM control state: a pure state machine and its SQLite store. Board transport lives in
// swarm-board.mjs and never writes the `swarms` table or bumps its revision.
import { DatabaseSync } from "node:sqlite";
import { budget, check, digest, held, repoOK, sha } from "./thread-mission.mjs";

export { budget, check, digest, held, repoOK, sha };

// [provider, model, option, value] for the parent and each child role.
export const defaultSwarmModels = {
  parent: ["antigravity", "gemini-4-neon", "thought_level", "high"],
  "worker-opus": ["claudeAgent", "claude-opus-5-6", "effort", "high"],
  "worker-astra": ["codex", "gpt-6.3-astra", "reasoningEffort", "high"],
  synthesis: ["claudeAgent", "claude-opus-5-6", "effort", "high"],
  review: ["codex", "gpt-6.3-astra", "reasoningEffort", "high"],
  "browser-qa": ["codex", "gpt-6.3-astra", "reasoningEffort", "high"],
};
export const boatRoles = ["worker-opus", "worker-astra", "synthesis"];
export const boatProviders = ["claudeAgent", "codex"];
const reviewers = ["review", "browser-qa"];
const prefix = { "worker-opus": "w", "worker-astra": "w", synthesis: "s", review: "r", "browser-qa": "b" };
export const maxQaRounds = 2;

// Host overrides from local.json, frozen at claim. Unlike a Mission, any bad entry fails the claim,
// so a typo can never quietly run a different model.
export function swarmModels(overrides) {
  const models = structuredClone(defaultSwarmModels);
  if (overrides === undefined) return models;
  check(overrides && typeof overrides === "object" && !Array.isArray(overrides), "swarmPilotModels must be an object");
  for (const [role, entry] of Object.entries(overrides)) {
    check(
      Object.hasOwn(models, role) &&
        Array.isArray(entry) &&
        entry.length === 4 &&
        entry.every((v) => typeof v === "string" && /^[\w.:-]{1,100}$/.test(v)),
      "invalid swarmPilotModels entry " + role,
    );
    check(
      !boatRoles.includes(role) || boatProviders.includes(entry[0]),
      `swarmPilotModels.${role} runs on Boat, which supports only ${boatProviders.join(" and ")}, not ${entry[0]}`,
    );
    models[role] = [...entry];
  }
  return models;
}

const slug = (v) => typeof v === "string" && /^[a-z][a-z0-9-]{0,39}$/.test(v);
const label = (v) => typeof v === "string" && /^[\w:%.~-]{1,500}$/.test(v);
const note = (v) => typeof v === "string" && Boolean(v.trim()) && v.length <= 4000;
const line = (v, n) => typeof v === "string" && Boolean(v.trim()) && v.length <= n && !/[\r\n]/.test(v);
const int = (n, min, max) => Number.isSafeInteger(n) && n >= min && n <= max;
const optional = (v, ok) => v === undefined || ok(v);
const bool = (v) => typeof v === "boolean";
const branchOK = (b) =>
  typeof b === "string" && /^\w[\w./-]{0,199}$/.test(b) && !/\.\.|\/\/|\/\.|[./]$|\.lock(\/|$)/.test(b);
const pathsOK = (list) =>
  Array.isArray(list) &&
  list.length > 0 &&
  list.every((p) => typeof p === "string" && p.split("/").every((part) => /^[a-zA-Z0-9_-][\w.-]*$/.test(part)));
const within = (p, q) => p === q || p.startsWith(q + "/");
// macOS checkouts fold case, so two spellings of one path overlap.
const overlaps = (a, b) =>
  a.some((p) => b.some((q) => within(p.toLowerCase(), q.toLowerCase()) || within(q.toLowerCase(), p.toLowerCase())));

export const onBoat = (a) => boatRoles.includes(a.role);
const isReview = (a) => reviewers.includes(a.role);
export const live = (a) => !["superseded", "closed", "integrated", "failed"].includes(a.state);
// A returned attempt whose VM is gone is only a pushed commit. It holds no slot.
const occupies = (a) => held(a) || (live(a) && a.state !== "returned");
export const requiredReviews = (card) => (card.touchesUi ? reviewers : ["review"]);
export const swarmRef = (id, name) => `t3-swarm-pilot/${id}/${name}`;

// ---------- multiplayer groups ----------
// Every pod is an ordinary Pilot on its own host. A group only names the Lead's Pilot, so
// `<lead>-<handle>` still fits t3-board's 40-character slug.
export const groupOK = (v) => typeof v === "string" && /^[a-z][a-z0-9-]{1,27}$/.test(v);
export const handleOK = (v) => typeof v === "string" && /^[a-z][a-z0-9]{0,9}$/.test(v);
export const guestPod = (group, handle) => `${group}-${handle}`;
// Never moves after the Lead's claim, so trunk can advance without breaking a later boot or join.
export const startRef = (group) => swarmRef(group, "start");
export const waveRef = (group, n) => swarmRef(group, "wave-" + n);
// Where a new Boat VM boots, and the exact commit that ref must still be at.
export const bootOf = (s) =>
  s.wave ? { ref: s.wave.ref, sha: s.wave.sha } : { ref: s.card.bootRef ?? s.card.branch, sha: s.card.start };
function groupProblem(c) {
  if (["groupId", "role", "bootRef", "checkoutDir", "waveRef"].every((k) => c[k] === undefined)) return;
  if (!groupOK(c.groupId)) return "groupId";
  if (!["lead", "guest"].includes(c.role)) return "role";
  const own = c.role === "lead" ? c.id === c.groupId : c.id.startsWith(c.groupId + "-") && handleOK(c.id.slice(c.groupId.length + 1));
  if (!own) return "id does not match its group and role";
  if (c.bootRef !== startRef(c.groupId)) return "bootRef";
  const wave = typeof c.waveRef === "string" && c.waveRef.match(/\/wave-([1-9]\d?)$/)?.[1];
  if (c.waveRef !== undefined && !(wave && c.waveRef === waveRef(c.groupId, wave))) return "waveRef";
  if (c.checkoutDir !== undefined && !(c.role === "guest" && line(c.checkoutDir, 1000) && c.checkoutDir.startsWith("/")))
    return "checkoutDir";
}

export const usable = (a, now = Date.now()) => a.vm?.state === "ready" && now < a.vm.started + a.vm.ttl * 60000;
export const stranded = (s) =>
  s.attempts.filter((a) => onBoat(a) && ["dispatching", "working"].includes(a.state) && a.vm?.state === "gone");

function objectiveOK(o) {
  return (
    slug(o?.slug) &&
    Number.isFinite(o.baseline) &&
    ["higher", "lower"].includes(o.direction) &&
    optional(o.unit, (v) => line(v, 40)) &&
    line(o.command, 1000) &&
    int(o.samples, 1, 50) &&
    ["median", "mean", "min", "max"].includes(o.aggregation) &&
    Number.isFinite(o.tolerance) &&
    o.tolerance >= 0
  );
}
export function validate(c) {
  const need = (ok, field) => check(ok, "invalid Pilot card: " + field);
  need(c && typeof c === "object", "not an object");
  // `memory` is the shared lessons directory beside every swarm's private scratch.
  need(slug(c.id) && c.id !== "memory", "id");
  need(repoOK(c.repo), "repo");
  need(branchOK(c.branch), "branch");
  need(sha(c.start), "start");
  need(typeof c.projectId === "string" && /^(?:mcp:)?[\w.-]{1,150}$/.test(c.projectId), "projectId");
  need(["partitioned", "competitive"].includes(c.topology), "topology");
  need(optional(c.touchesUi, bool), "touchesUi");
  need(optional(c.verifyLocation, (v) => ["boat", "local"].includes(v)), "verifyLocation");
  need(optional(c.verifyBaselineOnBoat, bool), "verifyBaselineOnBoat");
  need(pathsOK(c.scope), "scope");
  need(optional(c.allowHarnessEdits, bool), "allowHarnessEdits");
  need(note(c.goal), "goal");
  need(note(c.exclusions), "exclusions");
  need(Array.isArray(c.criteria) && c.criteria.length > 0 && c.criteria.every(note), "criteria");
  need(optional(c.objective, objectiveOK), "objective");
  need(int(c.parallel, 1, 4), "parallel");
  need(int(c.minutes, 10, 720), "minutes");
  need(int(c.creates, 1, 12), "creates");
  need(int(c.attempts, 1, 30), "attempts");
  need(optional(c.vmSize, (v) => ["small", "medium"].includes(v)), "vmSize");
  need(optional(c.maxPostsPerWorker, (v) => int(v, 5, 50)), "maxPostsPerWorker");
  need(optional(c.relayIntervalSec, (v) => int(v, 5, 60)), "relayIntervalSec");
  need(
    typeof c.deadline === "string" &&
      /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|\+00:00)$/.test(c.deadline) &&
      Number.isFinite(Date.parse(c.deadline)),
    "deadline",
  );
  const problem = groupProblem(c);
  need(!problem, problem);
}
// `scope` may also be written as {paths, allowHarnessEdits}. true frees the whole harness, and a list
// of exact files joins the scope, where naming one exact file is what permits editing it.
function normalize(c) {
  const { scope } = c ?? {};
  if (!scope || typeof scope !== "object" || Array.isArray(scope)) return c;
  const allow = scope.allowHarnessEdits;
  check(optional(allow, (v) => bool(v) || pathsOK(v)), "invalid Pilot card: scope.allowHarnessEdits");
  const files = Array.isArray(allow) ? allow : [];
  return {
    ...c,
    scope: Array.isArray(scope.paths) ? [...new Set([...scope.paths, ...files])] : scope.paths,
    ...(allow === true ? { allowHarnessEdits: true } : {}),
  };
}
const withDefaults = (c) => ({
  touchesUi: false,
  verifyLocation: "boat",
  verifyBaselineOnBoat: c.topology === "competitive",
  vmSize: "small",
  maxPostsPerWorker: c.topology === "competitive" ? 25 : 15,
  relayIntervalSec: 15,
  ...c,
});

// `group` holds what `claim --multiplayer` adds to the owner's card. The digest covers the card as approved.
export function claim(approved, parent, now, models = defaultSwarmModels, group = {}) {
  const card = { ...normalize(approved), ...group };
  validate(card);
  check(label(parent), "claim needs the parent thread ID");
  check(Date.parse(card.deadline) > now, "the deadline has passed");
  return {
    card: withDefaults(card),
    digest: digest(approved),
    models,
    parent,
    parents: [parent],
    generation: 1,
    revision: 0,
    steering: [],
    candidate: card.start,
    ref: swarmRef(card.id, "candidate"),
    // `verified` means the candidate ref is published. `baseline` says whether start itself passed.
    verified: false,
    baseline: "pending",
    attempts: [],
    selections: [],
    reviews: {},
    qaRounds: 0,
    phase: "deciding",
    terminal: false,
    claimed: now,
    updated: now,
  };
}

// A Lead may finish on a teammate's candidate it adopted as a wave. Its cold QA still judges that commit.
const integratedTip = (s) =>
  s.candidate !== s.card.start &&
  (s.attempts.some((a) => a.state === "integrated" && a.landed === s.candidate) ||
    (s.card.role === "lead" && s.wave?.sha === s.candidate));
// The candidate this pod may call its own on the board. A guest that adopted a wave has none until it lands again.
export const ownCandidate = (s) => s.candidate !== s.card.start && (!s.wave || integratedTip(s));

function finishStop(s) {
  if (!s.stop) return;
  const pending = s.attempts.some((a) => live(a) || held(a));
  s.phase = pending
    ? "cleanup-pending"
    : s.stop === "qa-failed"
      ? "qa-failed"
      : integratedTip(s)
        ? "stopped-with-progress"
        : s.stop;
  s.terminal = !pending;
}

// ---------- scoring ----------

export const improves = (o, score, bar) =>
  o.direction === "lower" ? score < bar - o.tolerance : score > bar + o.tolerance;
const best = (s) => s.best?.score ?? s.card.objective.baseline;
const mustScore = (s, a) => Boolean(s.card.objective) && (s.card.topology === "competitive" || a.role === "synthesis");
// Partitioned siblings measure from their own base. Everyone else must beat the current candidate.
const bar = (s, a) => (s.card.topology === "partitioned" && a.role !== "synthesis" ? a.bar : best(s));
function scoreGate(s, a) {
  if (!s.card.objective || (!a.score && !mustScore(s, a))) return;
  check(
    a.score?.sha === a.worker && improves(s.card.objective, a.score.score, bar(s, a)),
    `${a.id} has no strict improvement over ${bar(s, a)} with protected checks passing`,
  );
}
export function score(s, a, x) {
  const o = s.card.objective;
  if (x.score === undefined) {
    check(!x.worker || !mustScore(s, a), "this objective needs a score for the returned commit");
    delete a.score;
    return;
  }
  check(o, "the card has no objective to score");
  const v =
    x.score && typeof x.score === "object"
      ? x.score
      : { score: x.score, protectedPass: x.protectedPass, sha: x.worker, proof: x.proof };
  check(
    Number.isFinite(v.score) && v.protectedPass === true && sha(v.sha) && v.sha === x.worker && note(v.proof),
    "a score needs a number, protectedPass true, the pushed worker sha and proof",
  );
  const receipt = a.receipts?.findLast((r) => v.proof.includes(r));
  check(receipt, "score proof must name a collected receipt");
  check(!a.score || a.score.sha === v.sha || a.score.receipt !== receipt, "collect fresh evidence for the new commit");
  a.score = {
    score: v.score,
    protectedPass: true,
    sha: v.sha,
    proof: v.proof,
    receipt,
    improved: improves(o, v.score, bar(s, a)),
  };
}

// ---------- cold QA ----------

const findingsOK = (list) =>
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
  );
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
  s.reviews[a.role] = {
    id: a.id,
    sha: a.base,
    verdict: x.verdict,
    checks: x.checks,
    findings: findings.map(({ severity, title, repro, actual, expected, files }) => ({
      severity, title, repro, actual, expected, files,
    })),
  };
}
const settledReview = (s, role) => s.reviews[role]?.sha === s.candidate && s.reviews[role].verdict !== "missing";
export function gateOpen(s) {
  return (
    integratedTip(s) &&
    requiredReviews(s.card).every((role) => {
      const r = s.reviews[role];
      return (
        r?.sha === s.candidate &&
        r.verdict === "pass" &&
        r.checks.length === s.card.criteria.length &&
        r.checks.every(note) &&
        !r.findings.some((f) => ["blocker", "major"].includes(f.severity))
      );
    })
  );
}
// One candidate is one round, counted once every required reviewer has judged that exact SHA.
function settleQa(s) {
  if (s.qaGate?.sha === s.candidate || !requiredReviews(s.card).every((role) => settledReview(s, role))) return;
  s.qaRounds++;
  s.qaGate = { sha: s.candidate, passed: gateOpen(s), rounds: s.qaRounds };
  if (!s.qaGate.passed && s.qaRounds >= maxQaRounds) s.stop ??= "qa-failed";
}

// ---------- reserve and select ----------

// Consecutive Boat workers lost to a provider limit. A fresh VM on the same account cannot help.
export const quotaLimit = 2;
const quotaRe = /\b429\b|\bquota\b|rate[ -]?limit|(?:usage|weekly) limit/i;
export const quotaOpen = (s) => (s.quotaFails ?? 0) >= quotaLimit;

function reserve(s, x, now) {
  const c = s.card;
  const active = s.attempts.filter(live);
  check(x.role !== "parent" && Object.hasOwn(prefix, x.role ?? ""), "unknown role");
  check(s.verified, "run baseline first");
  check(s.attempts.length < c.attempts, "attempt limit reached");
  check(
    !s.attempts.some(
      (a) => ["creating", "destroying"].includes(a.vm?.state) || ["dispatching", "integrating"].includes(a.state),
    ),
    "resolve the unfinished create, destroy, dispatch or integrate first",
  );
  check(note(x.goal), "reserve needs a goal");
  const [provider, model, key, effort] = s.models[x.role];
  const letter = prefix[x.role];
  const id = letter + (s.attempts.filter((a) => a.id[0] === letter).length + 1);
  const a = {
    id,
    role: x.role,
    provider,
    model,
    key,
    effort,
    base: s.candidate,
    generation: s.generation,
    request: `swarm-${c.id}-${id}`,
    state: "ready",
    goal: x.goal,
  };
  if (isReview(a)) {
    check(requiredReviews(c).includes(a.role), "browser-qa needs touchesUi on the card");
    check(integratedTip(s), "integrate a candidate before QA");
    check(
      active.every((b) => isReview(b) && b.role !== a.role),
      "review one settled candidate, with at most one attempt per reviewer",
    );
    check(!settledReview(s, a.role), a.role + " already judged this candidate");
  } else {
    check(
      !quotaOpen(s) || x.confirmedQuota === true,
      `quota circuit-breaker: the last ${s.quotaFails} Boat workers hit a provider limit. ` +
        "Run stop with outcome quota-exhausted, or reserve with confirmedQuota true once the limit has reset",
    );
    if (quotaOpen(s)) delete s.quotaFails;
    check(s.attempts.filter(occupies).length < c.parallel, "every parallel slot is in use");
    check(s.qaRounds < maxQaRounds, "all QA rounds are used");
    check(
      s.qaGate?.sha === s.candidate || !reviewers.some((role) => settledReview(s, role)),
      "finish every required review of this candidate first",
    );
    check(!active.some(isReview), "wait for the active review");
    if (a.role === "synthesis") reserveSynthesis(s, a, x, active);
    else {
      a.paths = x.paths ?? (c.topology === "competitive" ? [...c.scope] : undefined);
      check(!x.inputs, "only synthesis takes inputs");
    }
    check(
      pathsOK(a.paths) && a.paths.every((p) => c.scope.some((q) => within(p, q))),
      "paths must be literal and inside the card scope",
    );
    const inputs = (a.inputs ?? []).map((i) => i.id);
    check(
      c.topology === "competitive" ||
        !active.some((b) => b.paths && !inputs.includes(b.id) && overlaps(a.paths, b.paths)),
      "partitioned attempts need disjoint paths",
    );
    if (c.objective) a.bar = best(s);
    const b = budget(s);
    const ttl = x.ttl ?? Math.min(60, b.left, Math.floor((Date.parse(c.deadline) - now) / 60000) - 1);
    check(b.creates < c.creates, "VM create limit reached");
    check(
      int(ttl, 5, 120) && ttl <= b.left && now + (ttl + 1) * 60000 <= Date.parse(c.deadline),
      "ttl must be 5 to 120 minutes and fit the remaining minutes and deadline",
    );
    a.branch = swarmRef(c.id, id);
    a.vm = { ttl, state: "creating", started: now, bootRef: bootOf(s).ref, bootSha: bootOf(s).sha };
    a.state = "allocating";
  }
  s.attempts.push(a);
  s.phase = isReview(a) ? "final-qa" : "running";
}
function reserveSynthesis(s, a, x, active) {
  check(s.selection?.mode === "synthesize", "run select with mode synthesize first");
  check(!active.some((b) => b.role === "synthesis"), "one synthesis attempt at a time");
  const frozen = [...s.selection.winners, ...s.selection.superseded];
  const inputs = x.inputs ?? s.selection.winners;
  const partialInput = (i) => {
    const t = s.attempts.find((b) => b.id === i?.id);
    return (
      t &&
      onBoat(t) &&
      t.state === "failed" &&
      t.generation === s.generation &&
      t.branch === i.branch &&
      sha(i.sha) &&
      i.sha !== t.base
    );
  };
  check(
    Array.isArray(inputs) &&
      inputs.length > 0 &&
      new Set(inputs.map((i) => i?.id)).size === inputs.length &&
      inputs.every(
        (i) => frozen.some((f) => f.id === i?.id && f.branch === i.branch && f.sha === i.sha) || partialInput(i),
      ),
    "synthesis inputs must be the exact frozen selection commits or pushed commits from failed peers",
  );
  a.inputs = inputs.map(({ id, branch, sha }) => ({ id, branch, sha }));
  const union = [...new Set(a.inputs.flatMap((i) => s.attempts.find((t) => t.id === i.id).paths))];
  a.paths = x.paths ?? union;
  check(
    pathsOK(a.paths) && a.paths.every((p) => union.some((q) => within(p, q))),
    "synthesis paths must stay inside the union of its inputs' paths",
  );
}
export function select(s, x, now) {
  check(["integrate", "synthesize"].includes(x.mode) && note(x.reason), "select needs a mode and reason");
  check(
    Array.isArray(x.winners) && x.winners.length > 0 && new Set(x.winners).size === x.winners.length,
    "select needs distinct winners",
  );
  check(
    !s.attempts.some((a) => a.state === "integrating" || (a.role === "synthesis" && live(a) && a.state !== "returned")),
    "settle the running synthesis or integration first",
  );
  const picked = x.winners.map((id) => s.attempts.find((a) => a.id === id));
  check(
    picked.every((a) => a && onBoat(a) && a.state === "returned" && a.generation === s.generation && sha(a.worker)),
    "every winner must be a returned attempt with a pushed commit",
  );
  if (x.mode === "integrate") {
    check(s.card.topology === "partitioned" || picked.length === 1, "a competitive integration has one winner");
    for (const a of picked) scoreGate(s, a);
  }
  for (const a of s.attempts) if (a.state === "returned" && onBoat(a) && !picked.includes(a)) a.state = "superseded";
  const freeze = (a) => ({ id: a.id, branch: a.branch, sha: a.worker, score: a.score?.score, proof: a.proof });
  if (s.selection) s.selections.push({ ...s.selection, replaced: true });
  s.selection = {
    mode: x.mode,
    reason: x.reason,
    at: now,
    candidate: s.candidate,
    winners: picked.map(freeze),
    superseded: s.attempts.filter((a) => a.state === "superseded").map(freeze),
  };
}
const winner = (s, a) => s.selection?.winners.find((w) => w.id === a.id);
function closeSelection(s, a) {
  if (!s.selection) return;
  if (a.role === "synthesis") {
    for (const t of s.attempts) if (t.state === "returned" && winner(s, t)) t.state = "superseded";
  } else if (s.attempts.some((t) => t.state === "returned" && winner(s, t))) return;
  s.selections.push(s.selection);
  delete s.selection;
}

function peerNotesOK(n) {
  const list = (v) => Array.isArray(v) && v.length <= 30 && v.every((t) => line(t, 300));
  return (
    n &&
    typeof n === "object" &&
    !Array.isArray(n) &&
    Object.keys(n).every((k) => ["inspected", "adopted", "deadEndsAvoided", "unresolved"].includes(k)) &&
    Object.values(n).every(list)
  );
}
const settledWork = (s) => s.attempts.every((a) => !live(a) && !held(a));
const busy = ["allocating", "dispatching", "working", "integrating"];

export function transition(s, op, x, now = Date.now()) {
  const a = s.attempts.find((t) => t.id === x.id);
  const vm = a?.vm;
  const timely = !s.stop && now < Date.parse(s.card.deadline);
  const open = timely && !["paused", "blocked"].includes(s.phase);
  const need = () => check(a, "unknown attempt " + x.id);
  // Lessons are written after the run too.
  check(!s.terminal || op === "distilled", "this Pilot SWARM has ended as " + s.phase);
  switch (op) {
    case "baseline":
      check(open && ["deferred", "verified"].includes(x.result), "not open for a baseline");
      check(!s.verified || (s.baseline === "deferred" && x.result === "verified"), "baseline already recorded");
      s.verified = true;
      s.baseline = x.result;
      break;
    case "reserve":
      check(open, "not open for new work");
      reserve(s, x, now);
      delete s.wake;
      break;
    case "identify":
      need();
      check(
        a.state === "allocating" &&
          vm.state === "creating" &&
          label(x.sandbox) &&
          (!vm.sandbox || vm.sandbox === x.sandbox) &&
          !s.attempts.some((t) => t !== a && t.vm?.sandbox === x.sandbox),
        "cannot record this sandbox",
      );
      vm.sandbox = x.sandbox;
      if (label(x.environment)) vm.environment = x.environment;
      break;
    case "linked":
      need();
      check(
        !s.stop &&
          a.state === "allocating" &&
          vm.state === "creating" &&
          vm.sandbox === x.sandbox &&
          label(x.environment) &&
          label(x.project),
        "cannot link this VM",
      );
      Object.assign(vm, { environment: x.environment, project: x.project, state: "ready" });
      a.state = "ready";
      break;
    case "resolve":
      need();
      check(
        ["allocating", "dispatching", "integrating"].includes(a.state) && x.confirmedAbsent === true && note(x.reason),
        "resolve needs an unfinished effect, confirmedAbsent and a reason",
      );
      if (a.state === "allocating") {
        check(!vm.sandbox, "this create has a sandbox, destroy it instead");
        vm.state = "gone";
        vm.charged = vm.ttl;
      }
      a.state = "failed";
      a.reason = x.reason;
      break;
    case "dispatch":
      need();
      check(
        open &&
          a.state === "ready" &&
          a.generation === s.generation &&
          a.base === s.candidate &&
          (!vm || usable(a, now)),
        "attempt is not ready to dispatch on the current candidate",
      );
      check(
        !vm || !s.card.verifyBaselineOnBoat || s.baseline === "verified",
        "run baseline again to verify the start commit on this VM before competing",
      );
      a.state = "dispatching";
      break;
    case "bind":
      need();
      check(
        a.state === "dispatching" &&
          x.request === a.request &&
          label(x.task) &&
          label(x.child) &&
          !s.parents.includes(x.child) &&
          !s.attempts.some((t) => t.task === x.task || t.child === x.child),
        "bind needs this attempt's request and a new task and child",
      );
      Object.assign(a, { task: x.task, child: x.child, state: "working" });
      break;
    case "collected":
      need();
      check(["working", "returned"].includes(a.state) && note(x.receipt), "nothing to collect");
      (a.receipts ??= []).push(x.receipt);
      break;
    case "return": {
      need();
      // Finished work can settle while paused. A live VM can also replace a rejected commit.
      check(
        timely &&
          a.generation === s.generation &&
          (a.state === "working" || (a.state === "returned" && held(a) && sha(x.worker))),
        "attempt cannot return now",
      );
      check(
        note(x.proof) && x.task === a.task && x.base === a.base && x.model === a.model && x.effort === a.effort,
        "missing evidence or stale handback",
      );
      check(
        optional(x.boardSeqRead, (n) => int(n, 0, 1e6)) && optional(x.peerNotes, peerNotesOK),
        "boardSeqRead must be a number, and peerNotes lists of inspected, adopted, deadEndsAvoided or unresolved",
      );
      const frozen = winner(s, a);
      check(!frozen || a.lastReject || x.worker === frozen.sha, "select froze this commit, only a rejection reopens it");
      if (isReview(a)) {
        check(x.worker === undefined && x.score === undefined, "reviewers change nothing");
        review(s, a, x);
        a.state = "closed";
      } else {
        check(optional(x.worker, (v) => sha(v) && v !== a.base), "worker must be a new commit");
        score(s, a, x);
        if (x.worker) a.worker = x.worker;
        a.state = x.worker ? "returned" : "closed";
        delete s.quotaFails;
        if (frozen) Object.assign(frozen, { sha: a.worker, score: a.score?.score, proof: x.proof });
      }
      a.proof = x.proof;
      if (x.boardSeqRead !== undefined) a.boardSeqRead = x.boardSeqRead;
      if (x.peerNotes) a.peerNotes = x.peerNotes;
      delete a.lastReject;
      delete s.wake;
      if (isReview(a)) settleQa(s);
      break;
    }
    case "select":
      check(open, "not open for a selection");
      select(s, x, now);
      delete s.wake;
      break;
    case "probe":
      need();
      check(open && usable(a, now), "needs a live VM");
      a.probeRef = swarmRef(s.card.id, "verify-" + a.id);
      break;
    case "integrate":
      need();
      check(
        open &&
          onBoat(a) &&
          a.state === "returned" &&
          a.generation === s.generation &&
          !s.attempts.some((b) => b.state === "integrating"),
        "attempt is not ready to integrate",
      );
      check(s.qaRounds < maxQaRounds, "all QA rounds are used");
      if (a.role !== "synthesis") {
        const chosen = winner(s, a);
        const picked = chosen && s.selection.mode === "integrate";
        check(
          picked || (!chosen && s.card.topology === "partitioned"),
          "select this attempt with mode integrate first",
        );
      }
      scoreGate(s, a);
      check(
        optional(
          x.testContractChanges,
          (list) =>
            Array.isArray(list) &&
            (!list.length || (pathsOK(list) && list.every((p) => a.paths.some((q) => within(p, q))))),
        ),
        "testContractChanges must name exact files within the attempt paths",
      );
      // Each integrate states its own exemptions. Replay uses this saved list.
      delete a.testContractChanges;
      if (x.testContractChanges?.length) a.testContractChanges = [...x.testContractChanges];
      a.expected = s.candidate;
      if (s.card.verifyLocation === "boat") a.probeRef = swarmRef(s.card.id, "verify-" + a.id);
      a.state = "integrating";
      delete s.wake;
      break;
    case "reject":
      need();
      check(a.state === "integrating" && a.expected === s.candidate && note(x.reject?.verdict), "nothing to reject");
      a.state = "returned";
      a.lastReject = x.reject;
      break;
    case "landed":
      need();
      check(a.state === "integrating" && a.expected === s.candidate && sha(x.sha), "nothing to land");
      a.state = "integrated";
      delete a.lastReject;
      s.candidate = a.landed = x.sha;
      if (a.score && (!s.best || improves({ ...s.card.objective, tolerance: 0 }, a.score.score, s.best.score)))
        s.best = { score: a.score.score, attempt: a.id, sha: x.sha };
      s.reviews = {};
      delete s.qaGate;
      closeSelection(s, a);
      break;
    case "fail": {
      need();
      const settled = x.settled === true && x.task === a.task;
      // After a stop, a Boat worker cannot act once its VM is gone. No parent has to confirm it.
      const orphaned = s.stop && vm?.state === "gone";
      check(
        live(a) &&
          note(x.reason) &&
          (["ready", "returned"].includes(a.state) ||
            (a.state === "working" && settled) ||
            (["dispatching", "working"].includes(a.state) && orphaned) ||
            (s.abandoned && !held(a))),
        "a working attempt needs its task and settled true to fail",
      );
      check(optional(x.quota, bool), "quota must be true or false");
      if (onBoat(a) && !s.stop) {
        if (x.quota ?? quotaRe.test(x.reason)) {
          a.quota = true;
          s.quotaFails = (s.quotaFails ?? 0) + 1;
        } else delete s.quotaFails;
      }
      a.state = "failed";
      a.reason = x.reason;
      break;
    }
    case "destroy":
      need();
      check(vm?.sandbox && !["gone", "destroying"].includes(vm.state), "no VM to destroy");
      check(
        s.stop || !busy.includes(a.state) || a.state === "allocating" || now >= vm.started + vm.ttl * 60000,
        "return or fail this attempt before destroying its VM",
      );
      vm.state = "destroying";
      a.teardown = { ...x.teardown, at: now, collected: Boolean(a.receipts?.length) };
      break;
    case "retry-destroy":
      need();
      check(vm?.state === "destroying" && x.confirmedIdle === true, "retry needs a failed destroy and confirmedIdle");
      break;
    case "settle":
      need();
      check(vm?.state === "destroying", "this VM is not being destroyed");
      vm.state = "gone";
      // The provider parks the VM at its TTL, however late cleanup is confirmed.
      vm.charged ??= Math.min(vm.ttl, Math.max(1, Math.ceil((now - vm.started) / 60000)));
      if (["ready", "allocating"].includes(a.state)) {
        a.state = "failed";
        a.reason ??= "destroyed before dispatch";
      }
      break;
    case "distilled":
      check(s.verified && /^[a-f0-9]{64}$/.test(x.sha256 ?? ""), "nothing to distill");
      s.memory = { sha256: x.sha256, bytes: x.bytes, candidate: s.candidate, at: now };
      break;
    case "pause":
    case "blocked":
      check(!s.stop, "already stopping");
      check(op === "pause" || note(x.reason), "blocked needs a reason");
      s.phase = op === "pause" ? "paused" : "blocked";
      if (op === "blocked") s.blockedReason = x.reason;
      break;
    case "resume":
      check(!s.stop && ["paused", "blocked"].includes(s.phase), "not paused or blocked");
      s.phase = "deciding";
      delete s.blockedReason;
      break;
    case "steer":
      check(!s.stop && note(x.text), "steer needs text");
      s.steering.push(x.text);
      break;
    case "stop":
      check(optional(x.outcome, (v) => ["cancelled", "no-improvement", "quota-exhausted"].includes(v)), "unknown stop outcome");
      check(
        x.outcome !== "no-improvement" || (s.card.objective && !s.attempts.some((t) => t.state === "integrated")),
        "no-improvement needs an objective and nothing integrated",
      );
      // Landed work still ends as stopped-with-progress. See finishStop.
      s.stop ??= x.outcome === "no-improvement" ? x.outcome : "cancelled";
      if (note(x.reason)) s.stopReason ??= x.reason;
      else if (x.outcome === "quota-exhausted") s.stopReason ??= "provider quota exhausted";
      break;
    case "wave":
      check(open && s.verified && s.card.groupId, "a wave needs an open multiplayer Pilot with its baseline recorded");
      check(s.card.topology === "competitive", "only a competitive swarm rebases into waves");
      check(
        sha(x.sha) && int(x.wave, 1, 99) && x.wave > (s.wave?.wave ?? 0),
        `a wave needs a commit and a number after ${s.wave?.wave ?? 0}`,
      );
      check(!s.attempts.some((t) => t.state === "integrating"), "settle the running integration first");
      if (x.sha !== s.candidate) {
        // Another pod's leader becomes this pod's base, so nothing here may still build on the old one.
        check(!s.attempts.some(live) && !s.selection, "settle every attempt before adopting another pod's commit");
        s.candidate = x.sha;
        s.reviews = {};
        delete s.qaGate;
        if (s.card.objective && Number.isFinite(x.score) && improves({ ...s.card.objective, tolerance: 0 }, x.score, best(s)))
          s.best = { score: x.score, sha: x.sha, wave: x.wave };
      }
      s.wave = { wave: x.wave, ref: waveRef(s.card.groupId, x.wave), sha: x.sha, at: now };
      s.card.waveRef = s.wave.ref;
      break;
    case "expire":
      check(now >= Date.parse(s.card.deadline), "the deadline has not passed");
      s.stop ??= "incomplete";
      break;
    case "abandon":
      check(x.confirmedOperator === true && note(x.reason), "abandon needs confirmedOperator=true and a reason");
      s.abandoned ??= { reason: x.reason, at: now, stop: s.stop };
      s.stop ??= "cancelled";
      break;
    case "complete":
      check(open, "not open to complete");
      check(gateOpen(s), "QA gate is not satisfied for this exact candidate");
      check(settledWork(s), "settle every attempt and confirm every VM gone first");
      s.phase = "complete";
      s.terminal = true;
      break;
    case "wake":
      check(
        open && s.wake === undefined && (!s.attempts.some((t) => busy.includes(t.state)) || stranded(s).length > 0),
        "no wake is due",
      );
      s.wake = now;
      break;
    case "takeover":
      // The new generation fences live attempts: the new parent can only settle them.
      check(
        !s.stop &&
          label(x.parent) &&
          !s.parents.includes(x.parent) &&
          (x.confirmedOperator === true || !s.attempts.some(live)),
        "takeover needs a new parent and no live attempts",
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
  if (s.terminal) s.ended ??= now;
}

// ---------- store ----------

// Short write transactions only. Never call a subprocess inside one.
export function tx(db, fn) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const out = fn();
    db.exec("COMMIT");
    return out;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

export class Store {
  constructor(file, readOnly = false) {
    this.db = new DatabaseSync(file, { readOnly });
    this.db.exec("PRAGMA busy_timeout = 5000");
    if (readOnly) return;
    if (this.db.prepare("PRAGMA journal_mode").get().journal_mode !== "wal") this.db.exec("PRAGMA journal_mode = WAL");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS swarms(
        id TEXT PRIMARY KEY, repo TEXT NOT NULL, branch TEXT NOT NULL, parent TEXT NOT NULL,
        generation INTEGER NOT NULL, revision INTEGER NOT NULL, terminal INTEGER NOT NULL,
        state_json TEXT NOT NULL, updated_at INTEGER NOT NULL);
      CREATE UNIQUE INDEX IF NOT EXISTS swarms_active ON swarms(repo, branch) WHERE terminal = 0;
    `);
  }
  get(id) {
    const row = this.db.prepare("SELECT state_json FROM swarms WHERE id = ?").get(id);
    return row && JSON.parse(row.state_json);
  }
  activeIds() {
    return this.db.prepare("SELECT id FROM swarms WHERE terminal = 0 ORDER BY id").all().map((row) => row.id);
  }
  // Ended group pods whose last state never reached t3-board. Every guest has passed its own deadline
  // a day after the Lead's, so the retries stop there.
  unpublishedIds(now = Date.now()) {
    if (!this.db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'board_publish'").get()) return [];
    return this.db
      .prepare(
        `SELECT s.id, json_extract(s.state_json, '$.card.deadline') deadline
         FROM swarms s LEFT JOIN board_publish p ON p.swarm_id = s.id
         WHERE s.terminal = 1 AND json_extract(s.state_json, '$.card.groupId') IS NOT NULL
           AND coalesce(p.published_rev, -1) < s.revision ORDER BY s.id`,
      )
      .all()
      .filter((row) => now < Date.parse(row.deadline) + 86400000)
      .map((row) => row.id);
  }
  insert(s) {
    // GitHub repo names are case-insensitive.
    const repo = s.card.repo.toLowerCase();
    return tx(this.db, () => {
      check(!this.get(s.card.id), "duplicate launch");
      const other = this.db
        .prepare("SELECT id FROM swarms WHERE repo = ? AND branch = ? AND terminal = 0")
        .get(repo, s.card.branch);
      check(!other, `Pilot SWARM ${other?.id} is already active on ${s.card.repo} ${s.card.branch}`);
      this.db
        .prepare("INSERT INTO swarms VALUES(?,?,?,?,?,?,?,?,?)")
        .run(s.card.id, repo, s.card.branch, s.parent, s.generation, s.revision, 0, JSON.stringify(s), s.updated);
      return s;
    });
  }
  // `expect.revision` guards a caller's decision. A commit that records an effect already made omits
  // it: the generation and the transition's own state checks then decide against the current record.
  update(id, expect, fn) {
    return tx(this.db, () => {
      const s = this.get(id);
      check(s, "unknown Pilot SWARM");
      check(
        s.generation === expect.generation &&
          (expect.revision === undefined || s.revision === expect.revision) &&
          (expect.parent === undefined || s.parent === expect.parent),
        "stale owner or revision",
      );
      const revision = s.revision;
      fn(s);
      s.revision = revision + 1;
      s.updated = Date.now();
      const { changes } = this.db
        .prepare(
          "UPDATE swarms SET parent=?, generation=?, revision=?, terminal=?, state_json=?, updated_at=? WHERE id=? AND revision=?",
        )
        .run(s.parent, s.generation, s.revision, s.terminal ? 1 : 0, JSON.stringify(s), s.updated, id, revision);
      check(Number(changes) === 1, "stale owner or revision");
      return s;
    });
  }
}
