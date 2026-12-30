// Shared by the offline Pilot SWARM suites: one fake host with a local bare origin and fake t3 and Boat
// commands. Every fake sandbox has its own filesystem, clone and T3 environment link.
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../../lib/swarm-pilot.mjs";

export const hex = (c) => c.repeat(40);
export const start = hex("a");
export const card = {
  id: "pilot", projectId: "game", repo: "example/game-lab", branch: "main", start, topology: "partitioned",
  goal: "goal", criteria: ["works"], exclusions: "none", scope: ["src"], deadline: "2030-01-01T00:00:00.000Z",
  parallel: 2, minutes: 300, creates: 8, attempts: 20,
};
export const objective = {
  slug: "frame-ms", baseline: 20, direction: "lower", unit: "ms", command: "bench", samples: 3, aggregation: "median", tolerance: 0.5,
};

export const scripts = join(import.meta.dirname, "../..");
export const exec = (bin, args, { env, cwd, input } = {}) =>
  new Promise((resolve, reject) => {
    const child = execFile(bin, args, { env, cwd, encoding: "utf8", maxBuffer: 1 << 26 }, (e, stdout, stderr) =>
      e ? reject(Object.assign(e, { stdout, stderr })) : resolve(stdout),
    );
    child.stdin.on("error", () => {});
    child.stdin.end(input ?? "");
  });
export const failure = async (promise) => {
  try {
    await promise;
  } catch (e) {
    if (e.stderr !== undefined) return e.stderr;
    throw e;
  }
  assert.fail("command should fail");
};
export const verify = `- verify: ! grep -rq BAD src && test "$(cat src/a/v)" = "$(cat src/b/v)" && test "$(cat src/a/x.test.js)" = "$(cat src/a/v)"`;
export const simpleVerify = "- verify: ! grep -rq BAD src";
export const rules = (...extra) =>
  ["# Guide", "", "## Merge rules", "- who: owner-only", "- conditions: green CI", "- deploy-on-merge: no", ...extra, ""].join("\n");
export const localRules = rules(simpleVerify, "- verify-location: local");

const fakeBoat = `import fs from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
const home = process.env.HOME, [op, id, script] = process.argv.slice(2), args = process.argv.slice(2);
const opt = (name) => args[args.indexOf(name) + 1];
const faults = fs.existsSync(home + "/faults.json") ? JSON.parse(fs.readFileSync(home + "/faults.json")) : {};
const vm = (id) => home + "/vms/" + id, record = (id) => home + "/boat/" + id + ".json";
const fault = faults[id];
if (op === "create") {
  let n = 1;
  for (;; n++) try { fs.mkdirSync(home + "/ids/" + n); break; } catch {} // Never reused.
  const sandboxId = "sbx" + n, repo = opt("--repo").slice(19, -4), dir = vm(sandboxId);
  for (const d of ["/tmp", "/home"]) fs.mkdirSync(dir + d, { recursive: true });
  execFileSync("git", ["clone", "-q", "-b", opt("--ref"), home + "/origin.git", dir + "/home/" + repo.split("/")[1]]);
  fs.writeFileSync(dir + "/home/" + repo.split("/")[1] + "/.url", "https://github.com/" + repo + ".git\\n");
  const ttl = Number(opt("--ttl")), sha = opt("--expected-sha");
  const head = execFileSync("git", ["-C", dir + "/home/" + repo.split("/")[1], "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  if (head !== sha) process.exit(1);
  const b = { sandboxId, environmentId: "env-" + sandboxId, projectId: "p-" + sandboxId, repo, ref: opt("--ref"), expectedSha: sha,
    headSha: sha, size: opt("--size"), phase: "ready", ttlMinutes: ttl, maxTtlMinutes: ttl,
    createdAt: new Date(), expiresAt: new Date(Date.now() + ttl * 60000) };
  fs.writeFileSync(record(sandboxId), JSON.stringify(b));
  fs.writeFileSync(home + "/links/" + b.environmentId, "");
  if (faults.create === "lost") process.exit(1);
  console.log(JSON.stringify(b));
} else if (op === "doctor") {
  console.log(JSON.stringify({ ok: !faults.doctor, warnings: 0, checks: [], settings: { allowedOwners: ["example"] } }));
} else if (op === "snapshots") {
  console.log(JSON.stringify({ snapshots: [] }));
} else if (op === "list") {
  console.log(JSON.stringify({ untracked: [], sandboxes: fs.readdirSync(home + "/boat").map((f) => JSON.parse(fs.readFileSync(home + "/boat/" + f))) }));
} else if (op === "destroy") {
  fs.appendFileSync(home + "/destroyed", id + "\\n");
  if (fault === "stuck") process.exit(1);
  fs.rmSync(record(id), { force: true });
  fs.rmSync(vm(id), { recursive: true, force: true });
  if (fault !== "keep-link") fs.rmSync(home + "/links/env-" + id, { force: true });
  console.log("{}");
} else if (op === "exec") {
  if (fault === "hang") Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60000);
  if (fault === "down" || !fs.existsSync(record(id))) process.exit(1);
  // Move the VM's fixed paths under its own root in one pass (vm(id) itself starts with /tmp/ on Linux).
  const local = (text) => text
    .replace(/printf %s ('?)([\\w+/=]+)\\1 \\| base64 -d(?! >> \\$t)/g, (_, q, b) =>
      "printf %s " + Buffer.from(local(Buffer.from(b, "base64").toString())).toString("base64") + " | base64 -d")
    .replace(/(?<![\\w./-])(?:\\/home\\/user\\/|\\/tmp\\/)/g, (m) => (m === "/home/user/" ? vm(id) + "/home/" : vm(id) + "/tmp/"));
  const r = spawnSync("sh", ["-c", local(script)], { encoding: "utf8", cwd: vm(id), maxBuffer: 1 << 26 });
  console.log(JSON.stringify({ exitCode: r.status, stdout: r.stdout, stderr: r.stderr }));
} else process.exit(9);
`;

// `pod` is the Pilot that f.cmd drives. `peer` is another lab whose origin and history this host shares,
// `files` go into the start commit, and `settings` into every command's environment.
export async function lab(t, { agents = localRules, pod = "pilot", peer, files = {}, settings = {} } = {}) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "swarm-cli-")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const repo = join(home, "Projects/game-lab");
  const env = {
    ...settings,
    HOME: home,
    PATH: home + "/bin:" + process.env.PATH,
    T3CODE_HOME: join(home, ".t3"),
    T3_WORKFLOW_LOCAL_CONFIG: join(home, "local.json"),
    T3_SWARM_POLL_MS: "20",
    T3_SWARM_RELAY_MS: "100",
    T3CODE_THREAD_ID: "parent",
    GIT_AUTHOR_NAME: "Fixture", GIT_AUTHOR_EMAIL: "test@example.com",
    GIT_COMMITTER_NAME: "Fixture", GIT_COMMITTER_EMAIL: "test@example.com",
  };
  for (const d of ["bin", "ids", "vms", "boat", "links", "t3boat-run", "Projects/game-lab/src/a", "Projects/game-lab/src/b"])
    mkdirSync(join(home, d), { recursive: true });
  const write = (p, text) => writeFileSync(join(home, p), text, { mode: 0o700 });
  const realGit = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
  // Checkouts report the GitHub URL while the real remote stays a local path.
  write("bin/git", `#!/bin/sh
if [ "$1 $2" = "remote get-url" ]; then cat .url; exit; fi
if [ "$3 $4" = "remote get-url" ]; then cat "$2/.url" 2>/dev/null || echo https://github.com/example/game-lab.git; exit; fi
exec "${realGit}" "$@"
`);
  // The tick LaunchAgent counts as loaded while this file exists.
  write("bin/launchctl", `#!/bin/sh\ntest -f "$HOME/tick-loaded"\n`);
  write("bin/gh", `#!/bin/sh\necho "$@" >> "$HOME/gh.log"\n`);
  write("bin/t3", `#!/bin/sh
case "$1 $2" in
"thread show") cat "$HOME/thread.json";;
"thread configure") if [ -f "$HOME/configure.json" ]; then cat "$HOME/configure.json"; else echo '{"instanceId":"antigravity","model":"gemini-4-neon","options":[{"id":"thought_level","value":"high"}]}'; fi;;
"thread send") echo "$3" >> "$HOME/woken"; echo '{}';;
"project list") echo '[{"id":"game","workspaceRoot":"'"$HOME"'/Projects/game-lab"}]';;
"environment list") printf '['; s=; for f in $(ls "$HOME/links"); do printf '%s{"environmentId":"%s"}' "$s" "$f"; s=,; done; echo ']';;
"workflow list") if [ "$4" = running ] && [ -f "$HOME/runs.json" ]; then cat "$HOME/runs.json"; else echo '[]'; fi;;
*) exit 1;;
esac
`);
  write("thread.json", '{"thread":{"projectId":"game"}}');
  write("t3boat-run/boat.mjs", fakeBoat);
  write("t3boat-run/run-mcp.sh", `#!/bin/sh\nexec "${process.execPath}" "$HOME/t3boat-run/boat.mjs" "$@"\n`);
  const git = async (...args) => (await exec("git", args, { env, cwd: repo })).trim();
  if (peer) {
    symlinkSync(realpathSync(join(peer.home, "origin.git")), join(home, "origin.git"));
    rmSync(repo, { recursive: true });
    await exec("git", ["clone", "-q", join(home, "origin.git"), repo], { env });
    writeFileSync(join(repo, ".url"), "https://github.com/example/game-lab.git\n");
  } else {
    for (const [p, text] of Object.entries({
      ".gitignore": ".url\n", ".url": "https://github.com/example/game-lab.git\n", "AGENTS.md": agents,
      "src/a/v": "1\n", "src/b/v": "1\n", "src/a/x.test.js": "1\n", ...files,
    }))
      mkdirSync(join(repo, p, ".."), { recursive: true }), writeFileSync(join(repo, p), text);
    await git("init", "-q", "-b", "main");
    await git("init", "-q", "--bare", "-b", "main", join(home, "origin.git"));
    await git("remote", "add", "origin", join(home, "origin.git"));
    await git("add", ".");
    await git("commit", "-qm", "start");
    await git("push", "-q", "-u", "origin", "main");
  }
  const first = await git("rev-parse", "HEAD");
  const full = {
    ...card, id: pod, start: first, verifyLocation: agents === localRules ? "local" : "boat",
    deadline: new Date(Date.now() + 3 * 3600000).toISOString(),
  };
  const dir = join(home, ".local/state/t3-swarm-pilots");
  const f = {
    home, repo, env, git, dir, start: first, card: full, s: undefined,
    // The latest known revision and generation go with every mutation.
    async cmd(op, fields = {}, { flags = [], extra = {}, id = pod } = {}) {
      const input = JSON.stringify({ generation: f.s?.generation, revision: f.s?.revision, ...fields });
      const out = JSON.parse(await exec(process.execPath, [join(scripts, "swarm-pilot.mjs"), op, id, ...flags], { env: { ...env, ...extra }, cwd: repo, input }));
      if (out.card && id === pod) f.s = out;
      else if (out.revision && f.s && id === pod) Object.assign(f.s, { revision: out.revision, generation: out.generation });
      return out;
    },
    fail: (...args) => failure(f.cmd(...args)),
    async open(extra = {}) {
      await f.cmd("claim", { card: { ...full, ...extra } });
      return f.cmd("baseline");
    },
    at: (id) => f.s.attempts.find((a) => a.id === id),
    vm: (id, ...path) => join(home, "vms", f.at(id).vm.sandbox, ...path),
    async work(role, fields = {}) {
      const boat = !["review", "browser-qa"].includes(role);
      await f.cmd("reserve", { role, goal: "goal", ...(boat ? { ttl: 30 } : {}), ...fields });
      const { id } = f.s.attempts.at(-1);
      await f.launch(id);
      return id;
    },
    async launch(id) {
      await f.cmd("dispatch", { id });
      await f.cmd("bind", { id, request: f.at(id).request, task: "task-" + id, child: "child-" + id });
    },
    // Commit and push from the worker's own clone.
    async commit(id, files) {
      const cwd = f.vm(id, "home/game-lab");
      const vmGit = (...args) => exec("git", args, { env, cwd });
      for (const [p, text] of Object.entries(files)) writeFileSync(join(cwd, p), text);
      await vmGit("add", "-A");
      await vmGit("commit", "-qm", id);
      await vmGit("push", "-q", "origin", "HEAD:refs/heads/" + f.at(id).branch);
      return (await vmGit("rev-parse", "HEAD")).trim();
    },
    async give(id, worker, extra = {}) {
      const { task, base, model, effort } = f.at(id);
      return f.cmd("return", { id, task, base, model, effort, proof: "proof", worker, ...extra });
    },
    async build(id, files, extra) {
      const sha = await f.commit(id, files);
      await f.give(id, sha, extra);
      return sha;
    },
    async judge(role, verdict = "pass", findings) {
      return f.give(await f.work(role), undefined, { verdict, checks: f.s.card.criteria.map(() => "seen"), findings });
    },
    board: (id, ...args) => exec(process.execPath, [f.vm(id, "tmp/swarm-board/board.mjs"), ...args], { env }),
    async read(id, ...args) {
      return (await f.board(id, "read", ...args)).trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
    },
    faults: (v) => writeFileSync(join(home, "faults.json"), JSON.stringify(v)),
    async refs() {
      return (await git("ls-remote", "origin", "refs/heads/t3-swarm-pilot/*")).split("\n").filter(Boolean).map((l) => l.split("refs/heads/t3-swarm-pilot/")[1]);
    },
    tip: async (ref) => (await git("ls-remote", "origin", "refs/heads/" + ref)).split(/\s/)[0],
    db(fn) {
      const store = new Store(join(dir, "swarms.db"));
      try {
        return fn(store.db, store);
      } finally {
        store.db.close();
      }
    },
    // Rewrites the stored record, to simulate a crash or elapsed time.
    rewind: (fn) =>
      f.db((db, store) => {
        const s = store.get(pod);
        const next = fn(s) ?? s;
        db.prepare("UPDATE swarms SET state_json = ?, revision = ?, terminal = ? WHERE id = ?").run(JSON.stringify(next), next.revision, next.terminal ? 1 : 0, pod);
      }),
  };
  return f;
}
