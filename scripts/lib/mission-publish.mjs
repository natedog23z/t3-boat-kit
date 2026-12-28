// Deterministic landing for a Mission whose QA gate passed. No model decides anything here.
// Every step reads GitHub or origin first, so a repeat after any interruption continues safely.
import { check, followUps, missionBranch, publishMode } from "./thread-mission.mjs";
import { allowedPublishModes } from "./allowlist.mjs";

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const ciGraceMs = 180000;

export function checkCeiling(policy, mode) {
  check(
    allowedPublishModes(policy).includes(mode),
    `AGENTS.md allows ${allowedPublishModes(policy).join(", ")}, not ${mode} (who: ${policy.who}` +
      (policy.problem ? `, ${policy.problem})` : ")"),
  );
}

// Same titles and dedupe as workflows/shared/follow-ups.ts. A retry can follow a partial batch.
export function fileFollowUps(gh, repo, tag, items, intro) {
  const issues = JSON.parse(
    gh("issue", "list", "--repo", repo, "--state", "all", "--search", `"[${tag}]" in:title`, "--json", "title,url", "--limit", "200"),
  );
  check(Array.isArray(issues) && issues.every((i) => typeof i?.title === "string"), "invalid gh issue list response");
  const existing = new Map(issues.map((i) => [i.title, i.url ?? ""]));
  const urls = new Set();
  const seen = new Set();
  for (const item of items) {
    const key = item.title.trim().toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const title = `[${tag}] follow-up (${item.severity}): ${item.title}`.slice(0, 200);
    if (!existing.has(title)) {
      const body = [
        intro,
        "",
        `- **Severity:** \`${item.severity}\``,
        `- **Repro:** ${item.repro}`,
        `- **Actual:** ${item.actual}`,
        `- **Expected:** ${item.expected}`,
        `- **Files:** ${item.files.join(", ") || "n/a"}`,
      ].join("\n");
      existing.set(title, gh("issue", "create", "--repo", repo, "--title", title, "--body", body));
    }
    if (existing.get(title)) urls.add(existing.get(title));
  }
  return [...urls];
}

export function pullRequestText(s) {
  const { card, qaGate, reviews } = s;
  const short = (text) => text.replace(/\s+/g, " ").trim().slice(0, 500);
  const left = followUps(s).length;
  const names = { review: "Code review", "browser-qa": "Browser QA" };
  return {
    title: `[${card.id}] ${short(card.goal)}`.slice(0, 120),
    body: [
      card.goal.slice(0, 4000),
      "",
      "## QA",
      `- Result: ${qaGate.capped ? "capped after 3 rounds with no blockers" : "pass"} (round ${qaGate.rounds} of 3)`,
      `- Verified commit: \`${s.candidate}\``,
      `- Open findings: ${left}`,
      "",
      "## Criteria",
      ...card.criteria.flatMap((criterion, i) => [
        `- ${short(criterion)}`,
        ...Object.entries(reviews)
          .filter(([, r]) => r.checks?.[i])
          .map(([role, r]) => `  - ${names[role]}: ${short(r.checks[i])}`),
      ]),
      "",
      "## Follow-up issues",
      ...(s.followUpIssues?.length ? s.followUpIssues.map((url) => `- ${url}`) : ["None"]),
    ]
      .join("\n")
      .slice(0, 60000),
  };
}

// Every reported check must pass, required or not. Only the latest run of each check counts.
export function ciState(rollup) {
  const latest = new Map();
  for (const c of rollup ?? []) {
    const key = c.context ?? `${c.workflowName ?? ""}/${c.name}`;
    const seen = latest.get(key);
    if (!seen || (c.startedAt ?? "") >= (seen.startedAt ?? "")) latest.set(key, c);
  }
  const states = [...latest].map(([key, c]) => {
    const pending = c.state ? ["PENDING", "EXPECTED"].includes(c.state) : c.status !== "COMPLETED";
    const ok = ["SUCCESS", "NEUTRAL", "SKIPPED"].includes(c.state ?? c.conclusion);
    return { key, state: pending ? "pending" : ok ? "passing" : "failing" };
  });
  const failing = states.filter((c) => c.state === "failing").map((c) => c.key);
  if (failing.length) return { state: "failing", failing };
  if (!states.length) return { state: "none" };
  return { state: states.some((c) => c.state === "pending") ? "pending" : "passing" };
}

function readPr(ctx) {
  const { card, prNumber } = ctx.s;
  const pr = JSON.parse(
    ctx.gh("pr", "view", String(prNumber), "--repo", card.repo, "--json", "state,headRefOid,mergeStateStatus,mergeCommit,statusCheckRollup"),
  );
  check(typeof pr.state === "string" && typeof pr.headRefOid === "string", "invalid gh pr view response");
  return pr;
}

// What already landed, whoever finished it. Also used before a stop is recorded.
export function landed(ctx) {
  const { card, candidate, prNumber, publication } = ctx.s;
  if (!publication) return;
  if (publishMode(card) === "trunk") return ctx.onTrunk(candidate) ? { publishedSha: candidate } : undefined;
  if (!prNumber) return;
  const pr = readPr(ctx);
  if (pr.state === "MERGED" && pr.headRefOid === candidate) return { mergeSha: pr.mergeCommit?.oid };
}

function openPr(ctx) {
  const { s } = ctx;
  const { repo, branch } = s.card;
  const head = missionBranch(s.card);
  ctx.pushBranch(head, s.candidate);
  const list = JSON.parse(
    ctx.gh("pr", "list", "--repo", repo, "--head", head, "--base", branch, "--state", "all", "--json", "number,state,headRefOid,isCrossRepository", "--limit", "20"),
  ).filter((pr) => !pr.isCrossRepository);
  const { title, body } = pullRequestText(ctx.redact(s));
  const open = list.find((pr) => pr.state === "OPEN");
  const own = open ?? list.find((pr) => pr.headRefOid === s.candidate);
  if (open)
    ctx.gh("api", "--method", "PATCH", `repos/${repo}/pulls/${open.number}`, "-f", "title=" + title, "-f", "body=" + body);
  let number = own?.number;
  if (!own) {
    const url = ctx.gh("pr", "create", "--repo", repo, "--base", branch, "--head", head, "--title", title, "--body", body);
    number = Number(url.match(/\/pull\/(\d+)\s*$/)?.[1]);
  }
  ctx.apply("opened", { number });
}

// One look at the PR. Returns true when the Mission reached its end or handed back.
function settlePr(ctx) {
  const { s } = ctx;
  const { card, candidate, prNumber } = s;
  const pr = readPr(ctx);
  const halt = (reason) => (ctx.apply("halt", { reason }), true);
  if (pr.headRefOid !== candidate) return halt(`PR #${prNumber} head moved to ${pr.headRefOid} after QA of ${candidate}`);
  if (pr.state === "MERGED") return ctx.apply("complete", { mergeSha: pr.mergeCommit?.oid }), true;
  if (pr.state !== "OPEN") return halt(`PR #${prNumber} was closed without merging`);
  if (pr.mergeStateStatus === "DIRTY") return halt(`trunk-moved: PR #${prNumber} conflicts with ${card.branch}`);
  const ci = ciState(pr.statusCheckRollup);
  const auto = publishMode(card) === "pr-auto";
  if (ci.state === "failing" || (ci.state === "none" && auto && Date.now() - s.publication.opened > ciGraceMs)) {
    const reason =
      ci.state === "none"
        ? `PR #${prNumber} reports no CI checks, and pr-auto never merges without them`
        : `CI failed on PR #${prNumber} at ${candidate}: ${ci.failing.join(", ").slice(0, 1000)}`;
    ctx.apply("unpublished", { reason });
    throw new Error(reason);
  }
  const settled = ci.state === "passing" || (ci.state === "none" && Date.now() - s.publication.opened > ciGraceMs);
  // GitHub computes conflicts lazily. UNKNOWN is not an answer yet.
  if (!settled || pr.mergeStateStatus === "UNKNOWN") return false;
  // Read the policy again right before the merge. A tightened one leaves the green PR to the owner.
  if (!auto || !allowedPublishModes(ctx.policy()).includes("pr-auto")) return ctx.apply("complete", { ready: true }), true;
  if (pr.mergeStateStatus === "BEHIND")
    return halt(`trunk-moved: PR #${prNumber} is behind ${card.branch}, and updating it would change the QA-verified commit`);
  let failure;
  try {
    ctx.gh("pr", "merge", String(prNumber), "--repo", card.repo, "--squash", "--match-head-commit", candidate, "--delete-branch");
  } catch (e) {
    failure = e;
  }
  const done = landed(ctx);
  if (!done) throw failure ?? new Error(`PR #${prNumber} is not merged yet, repeat publish`);
  ctx.apply("complete", done);
  return true;
}

/**
 * ctx: { s (live getter), apply, gh, redact, policy, tip, onTrunk, pushBranch, landTrunk }
 * Returns once terminal, or in awaiting-ci after `waitMs`. Repeat it, or let tick continue it.
 */
export function publish(ctx, { waitMs, pollMs }) {
  const { card } = ctx.s;
  const mode = publishMode(card);
  check(!["paused", "blocked"].includes(ctx.s.phase), "resume the Mission before publishing");
  const done = landed(ctx);
  if (done) return ctx.apply("complete", done);
  // Once a PR is open, settlePr re-reads the policy right before any merge instead.
  if (!(ctx.s.publication && ctx.s.prNumber)) checkCeiling(ctx.policy(), mode);
  if (!ctx.s.publication) {
    check(ctx.tip(ctx.s.ref) === ctx.s.candidate, "candidate changed");
    ctx.apply("publish", {});
  }
  if (mode === "trunk" && ctx.tip(card.branch) !== card.start)
    return ctx.apply("halt", { reason: `trunk-moved: ${card.branch} is no longer at ${card.start}` });
  if (!ctx.s.publication.filed) {
    const s = ctx.redact(ctx.s);
    const items = followUps(s);
    const intro = `Follow-up filed automatically from Mission ${card.id} at \`${s.candidate}\` (after ${s.qaGate.rounds} QA round(s)).`;
    ctx.apply("filed", { urls: items.length ? fileFollowUps(ctx.gh, card.repo, card.id, items, intro) : [] });
  }
  if (mode === "candidate") return ctx.apply("complete", {});
  if (mode === "trunk") {
    const out = ctx.landTrunk();
    if (out.ok) return ctx.apply("complete", { publishedSha: out.publishedSha });
    return ctx.apply("halt", { reason: `${out.verdict}: ${out.reason ?? out.message ?? card.branch + " moved"}` });
  }
  if (ctx.s.phase !== "awaiting-ci") openPr(ctx);
  for (const end = Date.now() + waitMs; !settlePr(ctx) && Date.now() < end; ) sleep(pollMs);
}
