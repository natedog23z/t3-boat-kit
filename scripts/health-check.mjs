#!/usr/bin/env node
// Read-only host checks for T3 Code's scheduled task gate. Node >= 23.6, no dependencies.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";

const usage = `Usage: node scripts/health-check.mjs [options]
  --gate             wake T3 on findings (exit 0), skip when healthy (exit 1)
  --json             print one JSON report
  --min-disk-gb N    minimum free space in GB (default 25)
  --home PATH        home directory to inspect (default your home)
  --kit-dir PATH     kit checkout to compare (default this script's repo)
  --now ISO          check expiry at this time (default now)
  --skip-boat        skip workflow and Boat sandbox queries
  --help             show this help

Without --gate, exit 0 when healthy or 1 on findings. Invalid arguments exit 2.`;

// Date.parse alone accepts non-ISO dates and silently rolls Feb 30 into March.
function isoTime(value) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\d(?:T\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)?)?$/.test(value)) return NaN;
  const date = value.slice(0, 10);
  const day = new Date(date);
  if (!Number.isFinite(+day) || day.toISOString().slice(0, 10) !== date) return NaN;
  return Date.parse(value);
}

function options() {
  const { values: v } = parseArgs({ options: {
    gate: { type: "boolean" }, json: { type: "boolean" }, help: { type: "boolean" },
    "min-disk-gb": { type: "string", default: "25" }, "skip-boat": { type: "boolean" },
    home: { type: "string", default: os.homedir() },
    "kit-dir": { type: "string", default: path.resolve(import.meta.dirname, "..") },
    now: { type: "string", default: new Date().toISOString() },
  } });
  const minDiskGb = Number(v["min-disk-gb"]);
  const now = isoTime(v.now);
  if (!v["min-disk-gb"].trim() || !Number.isFinite(minDiskGb) || minDiskGb < 0 ||
      !Number.isFinite(now) || !v.home.trim() || !v["kit-dir"].trim()) throw new Error();
  return {
    gate: v.gate, json: v.json, help: v.help, skipBoat: v["skip-boat"], now, minDiskGb,
    home: path.resolve(v.home), kitDir: path.resolve(v["kit-dir"]),
  };
}

// Bound all commands together even with multiple LaunchAgents. Never forward diagnostics.
const deadline = performance.now() + 40_000;
function remainingMs() {
  const ms = Math.floor(deadline - performance.now());
  if (ms < 1) throw new Error();
  return ms;
}

const CMD_TIMEOUT_MS = 10_000;

function command(bin, args, env = process.env) {
  const result = spawnSync(bin, args, {
    env, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
    timeout: Math.min(CMD_TIMEOUT_MS, remainingMs()), killSignal: "SIGKILL",
  });
  if (result.error || result.status !== 0) throw new Error();
  return result.stdout;
}

function toolEnv(home) {
  const dirs = [process.env.PATH, path.join(home, ".t3/bin"), path.join(home, ".local/bin"), "/opt/homebrew/bin", "/usr/local/bin"];
  return { ...process.env, HOME: home, PATH: dirs.filter(Boolean).join(path.delimiter) };
}

function disk({ home, minDiskGb }, findings) {
  const override = process.env.T3_KIT_HEALTH_FREE_GB;
  let freeGb;
  if (override === undefined) {
    const { bavail, bsize } = fs.statfsSync(home);
    // Match the kit's SWARM disk check (df -kP divided by 1024²).
    freeGb = (bavail * bsize) / 1024 ** 3;
  } else {
    freeGb = Number(override);
    if (!override.trim() || !Number.isFinite(freeGb) || freeGb < 0) throw new Error();
  }
  if (freeGb < minDiskGb) findings.push({ code: "low-disk", freeGb, minDiskGb });
  return { freeGb, minDiskGb };
}

function matchingFiles(dir, pattern) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && pattern.test(entry.name))
      .map((entry) => entry.name).sort();
  } catch (err) {
    if (err.code === "ENOENT") return [];
    throw err;
  }
}

// Count newline bytes and a possible unterminated last record. Never decode payloads.
function lineCount(file) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  const buffer = Buffer.alloc(64 * 1024);
  let lines = 0;
  let partial = false;
  try {
    while (true) {
      remainingMs();
      const n = fs.readSync(fd, buffer, 0, buffer.length);
      if (!n) return lines + Number(partial);
      for (let i = 0; i < n; i++) if (buffer[i] === 10) lines++;
      partial = buffer[n - 1] !== 10;
    }
  } finally {
    fs.closeSync(fd);
  }
}

function deadLetters({ home }, findings) {
  const dir = path.join(home, ".local/state/t3-relay");
  const files = matchingFiles(dir, /^dead-letter\..*\.ndjson$/)
    .map((name) => ({ name, lines: lineCount(path.join(dir, name)) }))
    .filter((file) => file.lines > 0);
  if (files.length) findings.push({ code: "relay-dead-letters", files });
  return { count: files.length };
}

function relayService({ home }, findings) {
  const dir = path.join(home, "Library/LaunchAgents");
  const plists = matchingFiles(dir, /t3-relay.*\.plist$/);
  if (!plists.length) return { status: "skipped" };
  const override = process.env.T3_KIT_HEALTH_RELAY_CMD;
  for (const plist of plists) {
    const label = path.basename(plist, ".plist");
    try {
      const output = override
        ? command("sh", ["-c", override, "sh", label])
        : command("launchctl", ["print", `gui/${process.getuid()}/${label}`]);
      // launchctl can also print states for nested resources after the service state.
      if (output.match(/^[ \t]*state\s*=\s*(.+)$/m)?.[1].trim() === "running") continue;
    } catch {}
    findings.push({ code: "relay-not-running", label });
  }
  return { count: plists.length };
}

const expiryRules = [
  ["boatKeyIssuedAt", 365, 30],
  ["t3TokenIssuedAt", 365, 30],
  ["t3ConnectGrantedAt", 30, 7],
];

function expiry({ home, now }, findings) {
  const file = path.join(home, ".config/t3-workflow/local.json");
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  if (!stat) return { status: "skipped" };
  if (!stat.isFile()) throw new Error();
  const config = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!config || typeof config !== "object" || Array.isArray(config)) throw new Error();
  let count = 0;
  for (const [key, lifetime, warning] of expiryRules) {
    const value = config[key];
    if (value == null || (typeof value === "string" && !value.trim())) continue;
    count++;
    const issued = isoTime(value);
    if (!Number.isFinite(issued)) {
      findings.push({ code: "expiry-invalid-date", key });
      continue;
    }
    const expiresAt = issued + lifetime * 86_400_000;
    const daysRemaining = Math.ceil((expiresAt - now) / 86_400_000);
    if (daysRemaining <= warning) {
      const code = daysRemaining <= 0 ? "credential-expired" : "credential-expiring";
      findings.push({ code, key, daysRemaining });
    }
  }
  return count ? { count } : { status: "skipped" };
}

function syncDrift({ home, kitDir }, findings) {
  const override = process.env.T3_KIT_HEALTH_SYNC_CMD;
  const report = JSON.parse(override ? command("sh", ["-c", override]) : command(process.execPath, [
    path.join(import.meta.dirname, "sync.mjs"), "--check-only", "--json", "--kit-dir", kitDir, "--home", home,
  ]));
  if (report.exitCode || report.result === "error" || !Array.isArray(report.workflows) || !Array.isArray(report.drift)) {
    throw new Error();
  }
  // sync reports an empty array with exit 0 even when the checkout has disappeared.
  if (report.checkOnly && !report.workflows.length) throw new Error();
  for (const row of report.workflows) {
    if (row.status === "current") continue;
    if (!["differs", "missing", "outdated"].includes(row.status)) throw new Error();
    const file = row.file ?? row.name;
    if (typeof file !== "string" || !/^[\w.-]+$/.test(file)) throw new Error();
    findings.push({ code: "workflow-drift", file, status: row.status });
  }
  for (const { repo, status } of report.drift) {
    if (!["t3boat", "t3-relay", "t3-board"].includes(repo)) continue;
    if (status === "needs-update") findings.push({ code: "companion-drift", repo });
    else if (status === "error") findings.push({ code: "companion-check-failed", repo });
  }
  return { workflows: report.workflows.length, companions: report.drift.length };
}

function activeWorkflow(home) {
  const override = process.env.T3_KIT_HEALTH_WORKFLOW_CMD;
  const env = toolEnv(home);
  for (const status of ["running", "waiting", "paused"]) {
    const output = override
      ? command("sh", ["-c", `${override} --status ${status} --json`])
      : command("t3", ["workflow", "list", "--status", status, "--json"], env);
    const runs = JSON.parse(output);
    if (!Array.isArray(runs)) throw new Error();
    if (runs.length) return true;
  }
  return false;
}

function boatSandboxes({ home, skipBoat }, findings) {
  const override = process.env.T3_KIT_HEALTH_BOAT_CMD;
  const launcher = path.join(home, "t3boat-run/run-mcp.sh");
  if (skipBoat || (!override && !fs.existsSync(launcher))) return { status: "skipped" };
  try {
    if (activeWorkflow(home)) return { status: "skipped-active-workflow" };
  } catch {
    findings.push({ code: "workflow-check-failed" });
    return {};
  }
  const output = override ? command("sh", ["-c", override]) : command(launcher, ["list"], toolEnv(home));
  const { sandboxes } = JSON.parse(output);
  if (!Array.isArray(sandboxes)) throw new Error();
  const count = sandboxes.length;
  if (count) {
    const ids = sandboxes.map((s) => typeof s === "string" ? s : s?.id ?? s?.sandboxId)
      .filter((id) => typeof id === "string" && /^[\w.-]+$/.test(id));
    findings.push({ code: "stray-boat-sandboxes", count, ids });
  }
  return { count };
}

function main() {
  let opts;
  try {
    opts = options();
  } catch {
    console.error("Invalid arguments.\n" + usage);
    return 2;
  }
  if (opts.help) {
    console.log(usage);
    return 0;
  }

  const findings = [];
  const checks = {};
  function check(name, inspect, failure) {
    const before = findings.length;
    let details;
    try {
      details = inspect(opts, findings);
    } catch {
      findings.push({ code: failure });
    }
    checks[name] = { status: findings.length === before ? "ok" : "attention", ...details };
  }
  check("disk", disk, "disk-check-failed");
  check("deadLetters", deadLetters, "dead-letter-check-failed");
  check("relayService", relayService, "relay-not-running");
  check("expiry", expiry, "local-config-invalid");
  check("syncDrift", syncDrift, "sync-check-failed");
  check("boatSandboxes", boatSandboxes, "boat-check-failed");

  const ok = findings.length === 0;
  if (opts.json) {
    const mode = opts.gate ? "gate" : "cli";
    console.log(JSON.stringify({ ok, mode, checkedAt: new Date(opts.now).toISOString(), findings, checks }));
  } else {
    console.log(ok ? "T3 health check OK" : `${findings.length} health finding(s)`);
    for (const { code, ...details } of findings) console.log(code, JSON.stringify(details));
  }
  return opts.gate ? Number(ok) : Number(!ok);
}

process.exitCode = main();
