// Opt-in, best-effort publisher that mirrors sanitized Pilot SWARM progress and redacted Swarm Board
// messages to t3-board's signed webhook (`POST /api/t3-relay`). Never blocks or fails a Pilot run.
// Multiplayer pods also read their group's feed from the same board (`GET /api/swarm-feed`).
import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { redact, redactDeep } from "./swarm-board.mjs";
import { budget, check, groupOK, handleOK, onBoat, ownCandidate } from "./swarm-pilot.mjs";

const secretCache = new Map();

function readKeychainSecret(service) {
  if (secretCache.has(service)) return secretCache.get(service);
  if (process.platform !== "darwin") return undefined;
  try {
    const value = execFileSync("security", ["find-generic-password", "-s", service, "-w"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 5000,
    }).trim();
    if (value) {
      secretCache.set(service, value);
      return value;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function findRelayBoardTarget(home, targetName = "board") {
  const routesFile = join(home, ".config/t3-relay/routes.json");
  if (!existsSync(routesFile)) return undefined;
  try {
    const routes = JSON.parse(readFileSync(routesFile, "utf8"));
    const list = Array.isArray(routes.targets) ? routes.targets : Object.values(routes.targets ?? {});
    return (
      list.find((t) => t?.name === targetName && typeof t.url === "string") ??
      list.find((t) => typeof t?.url === "string" && /\/api\/t3-relay\/?$/.test(t.url))
    );
  } catch {
    return undefined;
  }
}

const relayPath = /\/api\/t3-relay\/?$/;
const target = (url, secret, feedUrl) => ({
  url,
  secret,
  feedUrl: feedUrl ?? (relayPath.test(url) ? url.replace(relayPath, "/api/swarm-feed") : undefined),
});
export function resolveBoardTarget({ home, env = process.env } = {}) {
  if (env.T3_SWARM_BOARD_URL && env.T3_SWARM_BOARD_SECRET) {
    return target(env.T3_SWARM_BOARD_URL, env.T3_SWARM_BOARD_SECRET, env.T3_SWARM_BOARD_FEED_URL);
  }
  const configFile = env.T3_WORKFLOW_LOCAL_CONFIG || join(home, ".config/t3-workflow/local.json");
  let cfg;
  if (existsSync(configFile)) {
    try {
      cfg = JSON.parse(readFileSync(configFile, "utf8")).swarmPilotBoard;
    } catch {
      return null;
    }
  }
  if (!cfg || (typeof cfg === "object" && cfg.enabled === false)) return null;
  const opts = typeof cfg === "object" ? cfg : {};
  const route = !opts.url || !opts.keychainService ? findRelayBoardTarget(home, opts.targetName) : undefined;
  const url = opts.url ?? route?.url;
  const service = opts.keychainService ?? route?.keychainService;
  const secret = env.T3_SWARM_BOARD_SECRET ?? (service ? readKeychainSecret(service) : undefined);
  if (!url || !secret) return null;
  return target(url, secret, env.T3_SWARM_BOARD_FEED_URL ?? opts.feedUrl);
}

// ---------- group feed ----------

async function getFeed({ home, env = process.env, query = {}, timeoutMs = 15000 }) {
  const t = resolveBoardTarget({ home, env });
  check(t, "t3-board is not configured. Set swarmPilotBoard in local.json, or T3_SWARM_BOARD_URL and T3_SWARM_BOARD_SECRET");
  check(t.feedUrl, "cannot derive the swarm feed URL. Set swarmPilotBoard.feedUrl or T3_SWARM_BOARD_FEED_URL");
  const url = new URL(t.feedUrl);
  for (const [key, value] of Object.entries(query)) if (value != null) url.searchParams.set(key, String(value));
  let res;
  let body;
  try {
    res = await fetch(url, {
      headers: { accept: "application/json", authorization: `Bearer ${t.secret}` },
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
    body = await res.json().catch(() => undefined);
  } catch (e) {
    throw new Error("t3-board swarm feed is unreachable: " + redact(String(e?.cause?.message ?? e?.message ?? e), home).slice(0, 200));
  }
  if (!res.ok || body?.ok !== true) {
    const why = {
      401: "the board did not accept this token",
      403: "this board secret has no teammate handle. Multiplayer needs your own T3_SWARM_TEAM_TOKENS token, not the shared relay secret",
      404: query.group ? `no multiplayer swarm ${query.group} on this board` : "this board has no swarm feed yet",
    }[res.status];
    throw Object.assign(new Error(`t3-board swarm feed: HTTP ${res.status}${why ? ", " + why : ""}`), { status: res.status });
  }
  return body;
}
// The teammate handle this host's token resolves to.
export async function whoamiSwarmBoard(opts = {}) {
  const { self } = await getFeed(opts);
  check(handleOK(self), "this board secret has no teammate handle. Multiplayer needs your own T3_SWARM_TEAM_TOKENS token");
  return self;
}
// One page of a group's feed. Everything in it came from other hosts and is still untrusted.
export async function fetchSwarmFeed({ group, after, limit = 100, ...opts }) {
  check(groupOK(group), "invalid swarm ID");
  const f = await getFeed({ ...opts, query: { group, after, limit } });
  check(f.group === group && handleOK(f.self), "t3-board answered for another swarm");
  return {
    group,
    self: f.self,
    charter: f.charter && typeof f.charter === "object" ? f.charter : undefined,
    leadPhase: typeof f.leadPhase === "string" ? f.leadPhase : undefined,
    // Only an explicit true ever ends a guest.
    leadTerminal: f.leadTerminal === true,
    pods: Array.isArray(f.pods) ? f.pods : [],
    messages: Array.isArray(f.messages) ? f.messages : [],
    nextAfter: typeof f.nextAfter === "string" && f.nextAfter ? f.nextAfter : undefined,
  };
}

// ---------- publishing ----------

// The Lead card without anything that belongs to the Lead's own host, account or budget.
const charterKeys = [
  "id", "repo", "branch", "start", "bootRef", "topology", "goal", "criteria", "exclusions", "objective", "scope", "vmSize",
  "verifyLocation", "deadline",
];
export const charterOf = (card) => ({
  ...Object.fromEntries(charterKeys.filter((k) => card[k] !== undefined).map((k) => [k, card[k]])),
  ...(card.allowHarnessEdits ? { allowHarnessEdits: true } : {}),
});

function workflowStatusFor(s) {
  if (s.phase === "complete") return "completed";
  if (s.phase === "cancelled") return "cancelled";
  if (s.phase === "paused" || s.phase === "blocked") return "paused";
  if (s.terminal) return "stopped";
  return "running";
}

export function buildSwarmBoardEvents(s, board, { home, machine = hostname().replace(/\.local$/, ""), fromSeq = 0, includeSnapshot = true, first = false, opening = false } = {}) {
  const id = s.card.id;
  const runId = `swarm-pilot:${id}`;
  const group = s.card.groupId ? { swarmGroup: s.card.groupId } : {};
  const messages = [];
  const events = [];

  // Only this pod's own rows. An imported message must never go back to the board.
  for (const m of board.messages(id, { since: fromSeq, origin: "local" })) {
    messages.push({
      source: "swarm-pilot",
      machine,
      eventId: `sp-${id}-msg-${m.seq}`,
      type: "swarm.board_message",
      timestamp: m.at,
      data: redactDeep(
        {
          workflow: "swarm-pilot",
          workflowRunId: runId,
          projectId: s.card.projectId,
          repo: s.card.repo,
          pilotId: id,
          ...group,
          seq: m.seq,
          at: m.at,
          from: m.sender,
          to: m.recipient,
          kind: m.kind,
          files: JSON.parse(m.files_json),
          ...(m.branch ? { branch: m.branch } : {}),
          ...(m.sha ? { sha: m.sha } : {}),
          body: m.body,
        },
        home,
      ),
    });
  }

  if (includeSnapshot) {
    const spent = budget(s);
    const latestSeq = board.latestSeq(id, "local");
    const charter = s.card.role === "lead" && (first || s.revision === 0);
    const own = ownCandidate(s);
    const workers = s.attempts.filter(onBoat).map((a) => ({
      id: a.id,
      role: a.role,
      model: a.model,
      state: a.state,
      ...(a.score?.score !== undefined ? { score: a.score.score } : {}),
      ...(a.landed ?? a.worker ? { sha: a.landed ?? a.worker } : {}),
    }));
    const reviews = Object.fromEntries(
      Object.entries(s.reviews ?? {})
        .filter(([, r]) => r?.verdict)
        .map(([role, r]) => [role, r.verdict]),
    );
    const objective = s.card.objective
      ? {
          slug: s.card.objective.slug,
          baseline: s.card.objective.baseline,
          direction: s.card.objective.direction,
          ...(s.card.objective.unit ? { unit: s.card.objective.unit } : {}),
          ...(s.best?.score !== undefined && (!s.best.wave || own) ? { best: s.best.score } : {}),
        }
      : undefined;
    // The board creates a group only from a run_started, however late the first accepted publish is.
    const type = s.terminal
      ? "workflow.run_ended"
      : s.revision === 0 || (charter && opening)
        ? "workflow.run_started"
        : "workflow.state_synced";
    const compareUrl =
      own
        ? `https://github.com/${s.card.repo}/compare/${s.card.start}...${s.candidate}`
        : undefined;
    const reason = s.blockedReason ?? s.stopReason;
    events.push({
      source: "swarm-pilot",
      machine,
      eventId: `sp-${id}-rev-${s.revision}-m${latestSeq}` + (charter && s.revision ? "-charter" : ""),
      type,
      timestamp: new Date(s.updated || Date.now()).toISOString(),
      data: redactDeep(
        {
          workflow: "swarm-pilot",
          workflowRunId: runId,
          projectId: s.card.projectId,
          repo: s.card.repo,
          pilotId: id,
          ...group,
          ...(charter ? { swarmCharter: charterOf(s.card) } : {}),
          topology: s.card.topology,
          pilotPhase: s.phase,
          pilotRevision: s.revision,
          vmUsed: spent.used,
          vmLeft: spent.left,
          vmCreates: spent.creates,
          vmMaxCreates: s.card.creates,
          boardMessages: latestSeq,
          qaRounds: s.qaRounds ?? 0,
          ...(s.qaGate ? { qaPassed: s.qaGate.passed === true } : {}),
          ...(objective ? { objective } : {}),
          ...(workers.length ? { workers } : {}),
          ...(Object.keys(reviews).length ? { reviews } : {}),
          ...(own ? { candidateSha: s.candidate } : {}),
          ...(compareUrl ? { compareUrl } : {}),
          ...(s.terminal ? { outcome: s.phase } : {}),
          ...(reason ? { reason } : {}),
          workflowStatus: workflowStatusFor(s),
        },
        home,
      ),
    });
  }

  // The board has to know a pod, and a Lead's charter, before it can place that pod's messages.
  return first ? [...events, ...messages] : [...messages, ...events];
}

const chunkSize = 5;
// Small chunks, so one slow board write cannot time out a whole backlog. Each accepted chunk is
// recorded at once and the first refusal stops the pass, so a retry resumes exactly there.
// `beforeChunk` may return false to stop early. `opening` says the board has no charter for this Lead yet.
export async function publishSwarmBoard(
  s,
  board,
  { home, env = process.env, forceAll = false, opening = false, timeoutMs = 15000, beforeChunk = () => true } = {},
) {
  const t = resolveBoardTarget({ home, env });
  if (!t) return { skipped: true, reason: "not-configured" };
  const id = s.card.id;
  const cursor = board.publishCursor(id);
  const fromSeq = forceAll ? 0 : cursor.published_seq;
  const events = buildSwarmBoardEvents(s, board, {
    home,
    fromSeq,
    includeSnapshot: forceAll || s.revision > cursor.published_rev,
    first: forceAll || cursor.published_rev < 0,
    opening: opening || cursor.published_rev < 0,
  });
  const done = () => {
    const c = board.publishCursor(id);
    return { publishedSeq: c.published_seq, publishedRev: c.published_rev };
  };
  if (!events.length) return { skipped: true, reason: "up-to-date", ...done() };

  let sent = 0;
  for (let i = 0; i < events.length; i += chunkSize) {
    const chunk = events.slice(i, i + chunkSize);
    if (beforeChunk() === false) return { ok: false, error: "interrupted", sent, ...done() };
    const seqs = chunk.map((e) => e.data.seq).filter(Boolean);
    // A lone snapshot goes bare, as before. Messages always travel in a batch.
    const payload =
      chunk.length === 1 && !seqs.length
        ? chunk[0]
        : {
            source: "swarm-pilot",
            machine: chunk[0].machine,
            eventId: `sp-${id}-batch-${s.revision}-${seqs[0]}-${seqs.at(-1)}`,
            type: "relay.batch",
            timestamp: new Date().toISOString(),
            data: { events: chunk },
          };
    const rawBody = JSON.stringify(payload);
    const signature = `sha256=${createHmac("sha256", t.secret).update(rawBody, "utf8").digest("hex")}`;
    try {
      const res = await fetch(t.url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${t.secret}`,
          "x-relay-signature": signature,
        },
        body: rawBody,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) {
        const { error } = (await res.json().catch(() => undefined)) ?? {};
        const why = typeof error === "string" ? ": " + redact(error, home).slice(0, 200) : "";
        return { ok: false, status: res.status, error: `HTTP ${res.status}${why}`, sent, ...done() };
      }
      await res.body?.cancel();
    } catch (e) {
      return { ok: false, error: redact(String(e?.message ?? e), home).slice(0, 200), sent, ...done() };
    }
    sent += chunk.length;
    board.markPublished(id, {
      seq: seqs.at(-1) ?? 0,
      rev: chunk.length > seqs.length ? s.revision : -1,
    });
  }
  return { ok: true, sent, ...done() };
}
