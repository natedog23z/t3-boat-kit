// Host-only T3 CLI discovery and activity checks. Paused runs can still resume.
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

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

function readState(home, sql, ...params) {
  const base = process.env.T3CODE_HOME || path.join(home, ".t3");
  const db = new DatabaseSync(path.join(base, "userdata/statev2.sqlite"), { readOnly: true });
  try {
    return db.prepare(sql).all(...params);
  } finally {
    db.close();
  }
}

// The local checkout of one T3 project. T3 CLIs without `project list` fall back to the
// server's own projection, read-only.
export function projectRoot({ command, home, projectId }) {
  let list;
  try {
    const out = JSON.parse(command("t3", ["project", "list", "--json"]));
    list = Array.isArray(out) ? out : out.projects;
  } catch {}
  if (!Array.isArray(list))
    list = readState(home, "SELECT project_id id, workspace_root workspaceRoot FROM projection_projects WHERE deleted_at IS NULL");
  const found = list.find((p) => (p.id ?? p.projectId) === projectId);
  const root = found?.workspaceRoot ?? found?.path;
  if (typeof root !== "string" || !path.isAbsolute(root)) throw new Error(`no local checkout for T3 project ${projectId}`);
  return root;
}

// The repo a workflow run was started for. The CLI does not report run input.
// Undefined when it cannot be read, and callers must then assume a conflict.
export function workflowRepo(home, runId) {
  try {
    const [row] = readState(home, "SELECT json_extract(input_json, '$.repo') repo FROM workflow_runs WHERE run_id = ?", runId);
    return typeof row?.repo === "string" ? row.repo : undefined;
  } catch {}
}
