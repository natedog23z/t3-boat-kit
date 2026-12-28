#!/usr/bin/env node
// Refinery's verify command under `verify-location: boat`:
//   node mission-verify.mjs <config.json>   (cwd: Refinery's clean worktree at the commit)
// Pushes that exact tree to a probe ref and runs the owner's pinned command in a separate worktree
// on the Mission's VM, so repo code never runs on the host. Exits 0 or 1 for the commit's verdict.
// A VM, network or setup problem prints T3-SWARM-INFRA and exits 97, which Refinery never reads
// as a verdict.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

const cfg = JSON.parse(readFileSync(process.argv[2], "utf8"));
function infra(message) {
  console.error("T3-SWARM-INFRA: " + message);
  process.exit(97);
}
function run(bin, args) {
  const r = spawnSync(bin, args, { encoding: "utf8", timeout: 720000, maxBuffer: 16000000 });
  if (r.status !== 0) infra(`${args[0]} failed: ${(r.stderr || r.stdout || r.error?.message || "").trim().slice(-800)}`);
  return r.stdout.trim();
}
const git = (...args) => run("git", args);
const encode = (text) => Buffer.from(text).toString("base64");
function exec(script) {
  const r = JSON.parse(run(cfg.runner, ["exec", cfg.sandbox, `printf %s ${encode(script)} | base64 -d | sh`]));
  if (r.exitCodeInvalid || r.exitCode !== 0) infra(`VM setup exited ${r.exitCode}: ${(r.stderr || r.stdout || "").slice(-800)}`);
  return r.stdout.trim();
}

let sha = git("rev-parse", "HEAD");
if (git("status", "--porcelain", "--untracked-files=all")) {
  // Refinery replays older tests as local changes. Verify those exact files too.
  git("add", "-A");
  sha = git(
    "-c", "user.name=T3 Refinery", "-c", "user.email=refinery@localhost",
    "commit-tree", git("write-tree"), "-p", sha, "-m", "t3 mission verify probe",
  );
}
git("push", "--quiet", "--force", "--no-verify", "origin", `${sha}:refs/heads/${cfg.probe}`);

const { workspace, scratch } = cfg;
const install = `if [ -f pnpm-lock.yaml ]; then pnpm install --frozen-lockfile
elif [ -f package-lock.json ]; then npm ci
elif [ -f bun.lock ]; then bun install --frozen-lockfile
elif [ -f yarn.lock ]; then yarn install --frozen-lockfile
fi`;
const job = `cd ${scratch}/tree || exit 1
unset GITHUB_TOKEN GH_TOKEN
export CI=1
( ${cfg.prepare || install}
) || { echo "dependency preparation failed"; exit 1; }
( ${cfg.verify}
)`;
exec(`set -eu
mkdir -p ${scratch}
if [ -f ${scratch}/pid ]; then kill -TERM -- -$(cat ${scratch}/pid) 2>/dev/null || true; fi
rm -rf ${scratch}/tree ${scratch}/code ${scratch}/pid
cd ${workspace}
git worktree prune
git fetch --quiet --no-tags origin +refs/heads/${cfg.probe}:refs/t3-mission/verify
git worktree add --quiet --force --detach ${scratch}/tree ${sha}
printf %s ${encode(job)} | base64 -d > ${scratch}/job
printf %s ${encode(`echo $$ > ${scratch}/pid
sh ${scratch}/job > ${scratch}/log 2>&1
echo $? > ${scratch}/code.tmp && mv ${scratch}/code.tmp ${scratch}/code`)} | base64 -d > ${scratch}/run
if command -v setsid >/dev/null 2>&1; then s=setsid; else s=nohup; fi
$s sh ${scratch}/run </dev/null >/dev/null 2>&1 &`);

let code = "";
for (let dead = 0; !code; ) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, cfg.pollMs);
  const state = exec(`if [ -f ${scratch}/code ]; then cat ${scratch}/code
elif [ -f ${scratch}/pid ] && kill -0 $(cat ${scratch}/pid) 2>/dev/null; then echo running
else echo dead; fi`);
  if (/^\d+$/.test(state)) code = state;
  // The first poll can beat the job's own start.
  else if (state === "dead" && ++dead > 1) infra("the verify job ended without an exit code");
}
process.stderr.write(exec(`tail -c 6000 ${scratch}/log; cd ${workspace}; git worktree remove --force ${scratch}/tree || true`));
spawnSync("git", ["push", "--quiet", "origin", "--delete", "refs/heads/" + cfg.probe]);
process.exit(code === "0" ? 0 : 1);
