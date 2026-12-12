import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import * as os from "node:os";
import * as path from "node:path";

const { workflow, step, title, tags, stop } = T3;

function commandEnv(): NodeJS.ProcessEnv {
  const home = os.homedir();
  const extra = [
    path.join(home, ".local", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ];
  const current = process.env.PATH ?? "/usr/bin:/bin";
  return { ...process.env, PATH: [...extra, current].join(":") };
}

function runGh(args: ReadonlyArray<string>, stdinText?: string, timeoutMs = 30_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn("gh", [...args], {
      env: commandEnv(),
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`gh ${args.join(" ")} timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) {
        resolve(stdout.trim());
      } else {
        reject(new Error(`gh exited ${code}: ${(stderr || stdout).trim().slice(0, 400)}`));
      }
    });

    if (stdinText !== undefined) {
      child.stdin.write(stdinText, "utf8");
    }
    child.stdin.end();
  });
}

async function ghJson<T>(
  method: "GET" | "POST" | "PUT",
  endpoint: string,
  body?: Record<string, unknown>,
): Promise<T> {
  const args = ["api", endpoint];
  if (method !== "GET") args.push("--method", method);
  if (body !== undefined) args.push("--input", "-");
  const raw = await runGh(args, body !== undefined ? JSON.stringify(body) : undefined);
  return JSON.parse(raw) as T;
}

const SaveQueueInput = Schema.Struct({
  /** GitHub owner/repo, for example "owner/repo". */
  repo: Schema.String,
  /** Full JSON text of queue.json (must parse as an object containing items[]). */
  queueJson: Schema.String,
  /** Optional commit message. */
  message: Schema.optional(Schema.String),
  /** Optional state branch override (defaults to "t3-state"; refuses default branch / main / master). */
  branch: Schema.optional(Schema.String),
  /**
   * Compare-and-swap guard (v2). The queue.json blob SHA the caller read before computing queueJson:
   * - a 40-char lowercase hex SHA: the live queue.json on the state branch must have exactly this blob SHA;
   * - null: queue.json must not exist yet on the state branch (first write / branch creation);
   * - omitted: legacy v1 behavior (no CAS; overwrites whatever is live).
   * A mismatch stops the run with "stale-queue-blob: ..." and is never retried: reread queue.json and recompute.
   */
  expectedQueueBlobSha: Schema.optional(Schema.NullOr(Schema.String)),
  /**
   * Optional write-operation id (defaults to this run's id). It is embedded in the commit message as
   * "[save-queue-op:<operationId>]", and a lost-response retry counts as success only when the branch
   * tip carries this exact tag AND holds a byte-identical queue.json. Letters, digits and . _ : / - only.
   */
  operationId: Schema.optional(Schema.String),
});

const SaveQueueResult = Schema.Struct({
  repo: Schema.String,
  branch: Schema.String,
  commitSha: Schema.String,
  /** Blob SHA of the queue.json just written: pass it as the next call's expectedQueueBlobSha. */
  queueBlobSha: Schema.String,
  createdBranch: Schema.Boolean,
  itemCount: Schema.Number,
  manager: Schema.NullOr(Schema.String),
});

// The journaled step result: either a saved queue or a CAS conflict that ends the run as stopped.
const CommitQueueOutcome = Schema.Struct({
  conflict: Schema.NullOr(Schema.String),
  saved: Schema.NullOr(SaveQueueResult),
});

type SaveQueueInputT = typeof SaveQueueInput.Type;
type SaveQueueResultT = typeof SaveQueueResult.Type;

const BLOB_SHA_RE = /^[0-9a-f]{40}$/;
const OP_ID_RE = /^[A-Za-z0-9._:/-]{1,200}$/;

/** The commit-message tag that marks one save-queue write operation. */
const opTag = (opId: string): string => `[save-queue-op:${opId}]`;

/** Thrown inside the step for a compare-and-swap conflict; turned into a journaled outcome, never retried. */
class StaleQueueBlob extends Error {}

const staleQueueBlob = (expected: string | null, live: string | null): StaleQueueBlob =>
  new StaleQueueBlob(`stale-queue-blob: expected ${expected ?? "none"}, live ${live ?? "none"}`);

const isHttpStatus = (err: unknown, status: number): boolean =>
  err instanceof Error && err.message.includes(`(HTTP ${status})`);

/** Git blob SHA of `text` (what GitHub reports as the contents/blob sha). */
const gitBlobSha = (text: string): string => {
  const body = Buffer.from(text, "utf8");
  return createHash("sha1").update(`blob ${body.length}\0`).update(body).digest("hex");
};

// Legacy history, epics and upstream syncs keep their existing status conventions.
// A v2 wave stores a compact receipt. Full QA evidence stays on the T3 run.
function waveQueueProblem(items: readonly unknown[]): string | null {
  for (const raw of items) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    if (item.type !== "wave" || item.workflow === "run-epic" || !("acceptanceCriteria" in item)) continue;
    const criteria = item.acceptanceCriteria;
    const problem = `wave ${item.id}: `;
    if (!Array.isArray(criteria) || !criteria.length || criteria.some((c) =>
      typeof c?.id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(c.id) || typeof c.text !== "string" || !c.text.trim() ||
      !["browser", "runtime", "check", "inspection"].includes(c.proof)) ||
      new Set(criteria.map((c) => c.id)).size !== criteria.length) return problem + "invalid frozen criteria";
    if (["queued", "launching", "running", "blocked"].includes(String(item.status))) continue;
    if (item.status !== "landed") return problem + "v2 waves can finish only as landed";
    const verified = item.verifiedCriteria;
    if (typeof item.runId !== "string" || !item.runId.trim() ||
        typeof item.publishedSha !== "string" || !BLOB_SHA_RE.test(item.publishedSha) || item.qaSha !== item.publishedSha ||
        !Array.isArray(verified) || verified.length !== criteria.length ||
        !criteria.every((c) => verified.some((r) => r?.id === c.id && r.proof === c.proof))) {
      return problem + "missing matching QA and publication receipt";
    }
  }
  return null;
}

/**
 * Writes queue.json once. Throws StaleQueueBlob on a CAS conflict and a plain Error on anything
 * else (bad input, network, gh). `cas`: undefined = legacy v1, null = must not exist, string = exact blob SHA.
 * `opId` identifies this write operation (stable across step retries) and is tagged into the commit message.
 */
async function commitQueue(input: SaveQueueInputT, branch: string, opId: string): Promise<SaveQueueResultT> {
  const cas = input.expectedQueueBlobSha;
  const casMode = cas !== undefined;
  const expected = cas ?? null;

  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(input.repo)) {
    throw new Error(`Invalid repo "${input.repo}"`);
  }
  if (!/^[A-Za-z0-9_./-]+$/.test(branch) || branch === "main" || branch === "master") {
    throw new Error(`Refusing unsafe state branch "${branch}"`);
  }

  let parsed: Record<string, unknown>;
  try {
    const val = JSON.parse(input.queueJson) as unknown;
    if (!val || typeof val !== "object" || Array.isArray(val)) {
      throw new Error("queueJson must be a JSON object");
    }
    parsed = val as Record<string, unknown>;
  } catch (err) {
    throw new Error(`Invalid queueJson: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!Array.isArray(parsed.items)) {
    throw new Error("queueJson must contain an items array");
  }
  if (
    "manager" in parsed &&
    (typeof parsed.manager !== "string" || parsed.manager.trim() === "")
  ) {
    throw new Error("queueJson manager must be a non-empty string when present");
  }

  const repoMeta = await ghJson<{ default_branch?: string }>("GET", `repos/${input.repo}`);
  const defaultBranch = repoMeta.default_branch ?? "main";
  if (branch === defaultBranch) {
    throw new Error(`Refusing to write queue.json directly to default branch "${defaultBranch}"`);
  }

  const pretty = `${JSON.stringify(parsed, null, 2)}\n`;
  const ownBlobSha = gitBlobSha(pretty);
  const message = `${(input.message ?? `chore: update queue.json on ${branch}`).trimEnd()}\n\n${opTag(opId)}\n`;
  const manager = typeof parsed.manager === "string" ? parsed.manager : null;
  const itemCount = parsed.items.length;
  const result = (commitSha: string, queueBlobSha: string, createdBranch: boolean): SaveQueueResultT => ({
    repo: input.repo,
    branch,
    commitSha,
    queueBlobSha,
    createdBranch,
    itemCount,
    manager,
  });

  // Branch head SHA, or null when the branch does not exist. In CAS mode only a 404 means
  // "absent"; any other error is transient and retries.
  const readBranchHead = async (): Promise<string | null> => {
    try {
      const ref = await ghJson<{ object?: { sha?: string } }>("GET", `repos/${input.repo}/git/ref/heads/${branch}`);
      return ref.object?.sha ?? "unknown";
    } catch (err) {
      if (casMode && !isHttpStatus(err, 404)) throw err;
      return null;
    }
  };
  // Live queue.json blob SHA on the branch, or null when it does not exist.
  const readLiveSha = async (): Promise<string | null> => {
    try {
      const cur = await ghJson<{ sha?: string }>(
        "GET",
        `repos/${input.repo}/contents/queue.json?ref=${encodeURIComponent(branch)}`,
      );
      return typeof cur.sha === "string" ? cur.sha : null;
    } catch (err) {
      if (casMode && !isHttpStatus(err, 404)) throw err;
      return null;
    }
  };
  // After a refused write (or on a retry after a lost response): the write already happened only
  // when the branch tip commit is OUR operation (its message carries opTag(opId)) and queue.json AT
  // THAT SAME COMMIT is byte-identical to ours. Reading both from one commit avoids split-read skew;
  // a matching blob alone is not enough (another writer may have saved identical JSON). Otherwise
  // the caller's revision is stale.
  const settleConflict = async (fallbackLive: string | null): Promise<SaveQueueResultT> => {
    let tip: { sha?: string; commit?: { message?: string } };
    try {
      tip = await ghJson<{ sha?: string; commit?: { message?: string } }>(
        "GET",
        `repos/${input.repo}/commits/${encodeURIComponent(branch)}`,
      );
    } catch (err) {
      if (isHttpStatus(err, 404) || isHttpStatus(err, 422)) throw staleQueueBlob(expected, fallbackLive);
      throw err;
    }
    const tipSha = typeof tip.sha === "string" ? tip.sha : null;
    if (tipSha === null) throw staleQueueBlob(expected, fallbackLive);
    let liveAtTip: string | null = null;
    try {
      const cur = await ghJson<{ sha?: string }>("GET", `repos/${input.repo}/contents/queue.json?ref=${tipSha}`);
      liveAtTip = typeof cur.sha === "string" ? cur.sha : null;
    } catch (err) {
      if (!isHttpStatus(err, 404)) throw err;
    }
    const ours = (tip.commit?.message ?? "").includes(opTag(opId));
    if (liveAtTip === ownBlobSha && ours) return result(tipSha, liveAtTip, false);
    throw staleQueueBlob(expected, liveAtTip ?? fallbackLive);
  };

  const branchHead = await readBranchHead();

  if (branchHead === null) {
    // No branch means no queue.json: a CAS caller expecting a blob is stale.
    if (typeof cas === "string") throw staleQueueBlob(cas, null);
    // Create a clean orphan commit containing queue.json + vercel.json (disabling Vercel preview deploys on the state branch).
    const vercelConfig = `${JSON.stringify({ git: { deploymentEnabled: { [branch]: false } } }, null, 2)}\n`;
    const queueBlob = await ghJson<{ sha: string }>("POST", `repos/${input.repo}/git/blobs`, {
      content: pretty,
      encoding: "utf-8",
    });
    const vercelBlob = await ghJson<{ sha: string }>("POST", `repos/${input.repo}/git/blobs`, {
      content: vercelConfig,
      encoding: "utf-8",
    });
    const tree = await ghJson<{ sha: string }>("POST", `repos/${input.repo}/git/trees`, {
      tree: [
        { path: "queue.json", mode: "100644", type: "blob", sha: queueBlob.sha },
        { path: "vercel.json", mode: "100644", type: "blob", sha: vercelBlob.sha },
      ],
    });
    const commit = await ghJson<{ sha: string }>("POST", `repos/${input.repo}/git/commits`, {
      message,
      tree: tree.sha,
      parents: [],
    });
    try {
      await ghJson("POST", `repos/${input.repo}/git/refs`, {
        ref: `refs/heads/${branch}`,
        sha: commit.sha,
      });
    } catch (err) {
      // 422: the state branch was created between our check and this write.
      if (casMode && isHttpStatus(err, 422)) return settleConflict("unknown");
      throw err;
    }
    return result(commit.sha, queueBlob.sha, true);
  }

  // Branch exists: read the live queue.json blob SHA (if any).
  const liveSha = await readLiveSha();

  if (casMode && liveSha !== expected) {
    // A retry after a lost PUT response finds its own write here (same op tag, same blob at the tip).
    return settleConflict(liveSha);
  }
  // CAS pins the caller's SHA (equal to liveSha here), so a write landing between the read above
  // and this PUT makes GitHub refuse instead of clobbering. Legacy v1 pins whatever is live.
  const putSha = casMode ? expected : liveSha;

  const putBody: Record<string, unknown> = {
    message,
    content: Buffer.from(pretty, "utf8").toString("base64"),
    branch,
    ...(putSha ? { sha: putSha } : {}),
  };
  let updated: { commit?: { sha?: string }; content?: { sha?: string } };
  try {
    updated = await ghJson<{ commit?: { sha?: string }; content?: { sha?: string } }>(
      "PUT",
      `repos/${input.repo}/contents/queue.json`,
      putBody,
    );
  } catch (err) {
    // 409: sha no longer matches; 422: the file appeared although we expected none (sha not supplied).
    if (casMode && (isHttpStatus(err, 409) || isHttpStatus(err, 422))) return settleConflict("unknown");
    throw err;
  }
  const commitSha = updated.commit?.sha;
  if (!commitSha) {
    throw new Error("GitHub contents PUT returned no commit SHA");
  }
  return result(commitSha, updated.content?.sha ?? ownBlobSha, false);
}

export default workflow(
  "save-queue",
  {
    version: 2,
    payload: SaveQueueInput,
    returns: SaveQueueResult,
    concurrency: 1,
  },
  Effect.fn(function* (input, run) {
    const branch = (input.branch ?? "t3-state").trim();
    yield* title(`Save queue.json (${input.repo}@${branch})`);
    yield* tags(["queue", input.repo]);

    let items: unknown;
    try {
      items = JSON.parse(input.queueJson)?.items;
    } catch {
      return yield* stop("Invalid queue JSON");
    }
    if (!Array.isArray(items)) return yield* stop("queueJson must contain an items array");
    const problem = waveQueueProblem(items);
    if (problem) return yield* stop(problem);

    const cas = input.expectedQueueBlobSha;
    if (typeof cas === "string" && !BLOB_SHA_RE.test(cas)) {
      return yield* stop(`Invalid expectedQueueBlobSha "${cas}": must be a 40-char lowercase hex blob SHA or null`);
    }
    // One id per write operation, stable across this step's retries: the caller's, or this run's.
    const opId = (input.operationId ?? run.id).trim();
    if (!OP_ID_RE.test(opId)) {
      return yield* stop(`Invalid operationId "${opId}": 1-200 chars of letters, digits and . _ : / -`);
    }

    // Transient errors (network, gh timeouts, 5xx) throw and retry. A CAS conflict (stale
    // expectedQueueBlobSha, GitHub 409) is returned as `conflict` instead, journaled once and never
    // retried, so stale JSON can never overwrite a newer queue revision. Retries stay CAS-safe:
    // every attempt compares against the caller's expectedQueueBlobSha, never a freshly fetched SHA.
    const outcome = yield* step(
      "commit-queue",
      { returns: CommitQueueOutcome, retry: { times: 2, schedule: Schedule.exponential("2 seconds") } },
      Effect.tryPromise({
        try: async () => {
          try {
            return { conflict: null, saved: await commitQueue(input, branch, opId) };
          } catch (err) {
            if (err instanceof StaleQueueBlob) return { conflict: err.message, saved: null };
            throw err;
          }
        },
        catch: (err) => new Error(`save-queue failed: ${err instanceof Error ? err.message : String(err)}`),
      }),
    );

    // A CAS conflict ends the run as stopped (no retries, no paused run): reread queue.json and recompute.
    if (outcome.conflict !== null || outcome.saved === null) {
      return yield* stop(outcome.conflict ?? "save-queue returned no result");
    }
    return outcome.saved;
  }),
);
