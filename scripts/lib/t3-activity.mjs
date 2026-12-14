// Host-only T3 CLI discovery and activity checks. Paused runs can still resume.
import fs from "node:fs";
import path from "node:path";

export const ACTIVE_WORKFLOW_STATUSES = Object.freeze(["running", "waiting", "paused"]);

function t3Dirs(home) {
  return [path.join(home, ".t3/bin"), path.join(home, ".local/bin"), "/opt/homebrew/bin", "/usr/local/bin"];
}

// Companion installs prefer Homebrew and Bun over the inherited PATH.
export function toolPath(home) {
  return ["/opt/homebrew/bin", path.join(home, ".bun", "bin"), process.env.PATH ?? ""].filter(Boolean).join(path.delimiter);
}

export function toolEnv(home) {
  const dirs = [process.env.PATH, ...t3Dirs(home)];
  return { ...process.env, HOME: home, PATH: dirs.filter(Boolean).join(path.delimiter) };
}

export function findT3Binary(home) {
  const dirs = [...(process.env.PATH ?? "").split(path.delimiter), ...t3Dirs(home)];
  for (const dir of dirs) {
    if (!dir) continue;
    const candidate = path.join(dir, "t3");
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {}
  }
  return null;
}

export class WorkflowCommandError extends Error {}

// Callers supply their existing command runner (timeouts, buffers and stderr policy).
// Query lazily so health can stop at the first active status.
export function* listActiveWorkflowRuns({ command, binary = "t3", override, env, parse = JSON.parse }) {
  for (const status of ACTIVE_WORKFLOW_STATUSES) {
    let output;
    try {
      output = override
        ? command("sh", ["-c", `${override} --status ${status} --json`])
        : command(binary, ["workflow", "list", "--status", status, "--json"], env);
    } catch (err) {
      throw new WorkflowCommandError(`t3 workflow list --status ${status} failed: ${err.message}`);
    }
    const runs = parse(output);
    if (!Array.isArray(runs)) throw new Error("expected a JSON array");
    yield { status, runs };
  }
}
