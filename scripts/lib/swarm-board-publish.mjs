// Opt-in, best-effort publisher that mirrors sanitized Pilot SWARM progress and redacted Swarm Board
// messages to t3-board's signed webhook (`POST /api/t3-relay`). Never blocks or fails a Pilot run.
import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { redact, redactDeep } from "./swarm-board.mjs";
import { budget, onBoat } from "./swarm-pilot.mjs";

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

export function resolveBoardTarget({ home, env = process.env } = {}) {
  if (env.T3_SWARM_BOARD_URL && env.T3_SWARM_BOARD_SECRET) {
    return { url: env.T3_SWARM_BOARD_URL, secret: env.T3_SWARM_BOARD_SECRET };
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
  return { url, secret };
}

function workflowStatusFor(s) {
  if (s.phase === "complete") return "completed";
  if (s.phase === "cancelled") return "cancelled";
  if (s.phase === "paused" || s.phase === "blocked") return "paused";
  if (s.terminal) return "stopped";
  return "running";
}

export function buildSwarmBoardEvents(s, board, { home, machine = hostname().replace(/\.local$/, ""), fromSeq = 0, includeSnapshot = true } = {}) {
  const id = s.card.id;
  const runId = `swarm-pilot:${id}`;
  const events = [];

  for (const m of board.messages(id, { since: fromSeq })) {
    events.push({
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
    const latestSeq = board.latestSeq(id);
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
          ...(s.best?.score !== undefined ? { best: s.best.score } : {}),
        }
      : undefined;
    const type = s.terminal ? "workflow.run_ended" : s.revision === 0 ? "workflow.run_started" : "workflow.state_synced";
    const compareUrl =
      s.candidate && s.candidate !== s.card.start
        ? `https://github.com/${s.card.repo}/compare/${s.card.start}...${s.candidate}`
        : undefined;
    const reason = s.blockedReason ?? s.stopReason;
    events.push({
      source: "swarm-pilot",
      machine,
      eventId: `sp-${id}-rev-${s.revision}-m${latestSeq}`,
      type,
      timestamp: new Date(s.updated || Date.now()).toISOString(),
      data: redactDeep(
        {
          workflow: "swarm-pilot",
          workflowRunId: runId,
          projectId: s.card.projectId,
          repo: s.card.repo,
          pilotId: id,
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
          ...(s.candidate !== s.card.start ? { candidateSha: s.candidate } : {}),
          ...(compareUrl ? { compareUrl } : {}),
          ...(s.terminal ? { outcome: s.phase } : {}),
          ...(reason ? { reason } : {}),
          workflowStatus: workflowStatusFor(s),
        },
        home,
      ),
    });
  }

  return events;
}

export async function publishSwarmBoard(s, board, { home, env = process.env, forceAll = false, timeoutMs = 5000 } = {}) {
  const target = resolveBoardTarget({ home, env });
  if (!target) return { skipped: true, reason: "not-configured" };
  const id = s.card.id;
  const cursor = board.publishCursor(id);
  const fromSeq = forceAll ? 0 : cursor.published_seq;
  const latestSeq = board.latestSeq(id);
  const includeSnapshot = forceAll || s.revision > cursor.published_rev || latestSeq > fromSeq;
  const events = buildSwarmBoardEvents(s, board, { home, fromSeq, includeSnapshot });
  if (!events.length) return { skipped: true, reason: "up-to-date", publishedSeq: cursor.published_seq, publishedRev: cursor.published_rev };

  const payload =
    events.length === 1
      ? events[0]
      : {
          source: "swarm-pilot",
          machine: events[0].machine,
          eventId: `sp-${id}-batch-${s.revision}-${latestSeq}`,
          type: "relay.batch",
          timestamp: new Date().toISOString(),
          data: { events },
        };
  const rawBody = JSON.stringify(payload);
  const signature = `sha256=${createHmac("sha256", target.secret).update(rawBody, "utf8").digest("hex")}`;
  try {
    const res = await fetch(target.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${target.secret}`,
        "x-relay-signature": signature,
      },
      body: rawBody,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      return { ok: false, status: res.status, error: `HTTP ${res.status}` };
    }
    board.markPublished(id, { seq: latestSeq, rev: s.revision });
    return { ok: true, sent: events.length, publishedSeq: latestSeq, publishedRev: s.revision };
  } catch (e) {
    return { ok: false, error: redact(String(e?.message ?? e), home).slice(0, 200) };
  }
}
