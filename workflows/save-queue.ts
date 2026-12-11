import { spawn } from "node:child_process";
import * as os from "node:os";
import * as path from "node:path";

const { workflow, step, title, tags } = T3;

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
});

const SaveQueueResult = Schema.Struct({
  repo: Schema.String,
  branch: Schema.String,
  commitSha: Schema.String,
  createdBranch: Schema.Boolean,
  itemCount: Schema.Number,
  manager: Schema.NullOr(Schema.String),
});

export default workflow(
  "save-queue",
  {
    version: 1,
    payload: SaveQueueInput,
    returns: SaveQueueResult,
    concurrency: 1,
  },
  Effect.fn(function* (input) {
    const branch = (input.branch ?? "t3-state").trim();
    yield* title(`Save queue.json (${input.repo}@${branch})`);
    yield* tags(["queue", input.repo]);

    return yield* step(
      "commit-queue",
      { returns: SaveQueueResult, retry: { times: 2, schedule: Schedule.exponential("2 seconds") } },
      Effect.tryPromise({
        try: async () => {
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
          const message = input.message ?? `chore: update queue.json on ${branch}`;
          const manager = typeof parsed.manager === "string" ? parsed.manager : null;

          // Check whether the state branch already exists.
          let branchExists = false;
          try {
            await ghJson("GET", `repos/${input.repo}/git/ref/heads/${branch}`);
            branchExists = true;
          } catch {
            branchExists = false;
          }

          if (!branchExists) {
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
            await ghJson("POST", `repos/${input.repo}/git/refs`, {
              ref: `refs/heads/${branch}`,
              sha: commit.sha,
            });
            return {
              repo: input.repo,
              branch,
              commitSha: commit.sha,
              createdBranch: true,
              itemCount: parsed.items.length,
              manager,
            };
          }

          // Branch exists: read existing queue.json blob SHA (if any) and PUT cleanly.
          let existingSha: string | undefined;
          try {
            const cur = await ghJson<{ sha?: string }>(
              "GET",
              `repos/${input.repo}/contents/queue.json?ref=${encodeURIComponent(branch)}`,
            );
            existingSha = cur.sha;
          } catch {
            existingSha = undefined;
          }

          const putBody: Record<string, unknown> = {
            message,
            content: Buffer.from(pretty, "utf8").toString("base64"),
            branch,
            ...(existingSha ? { sha: existingSha } : {}),
          };
          const updated = await ghJson<{ commit?: { sha?: string } }>(
            "PUT",
            `repos/${input.repo}/contents/queue.json`,
            putBody,
          );
          const commitSha = updated.commit?.sha;
          if (!commitSha) {
            throw new Error("GitHub contents PUT returned no commit SHA");
          }
          return {
            repo: input.repo,
            branch,
            commitSha,
            createdBranch: false,
            itemCount: parsed.items.length,
            manager,
          };
        },
        catch: (err) => new Error(`save-queue failed: ${err instanceof Error ? err.message : String(err)}`),
      }),
    );
  }),
);
