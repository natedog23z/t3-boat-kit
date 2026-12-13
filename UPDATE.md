# Update Runbook (`t3-boat-kit`)

**The one command:** on the always-on Mac, with no epic or Boat VM running:

```bash
/opt/homebrew/bin/node ~/t3-workflow/repos/t3-boat-kit/scripts/sync.mjs --channel stable --all
# or pin an exact commit: ... sync.mjs --ref <40-char-sha> --all
```

It moves the kit to the newest `v*` release tag, installs workflows and skills, and moves each drifted companion repo (`t3boat`, `t3-relay`, `t3-board`) to its `versions.json` pin: install when the lockfile changed, run its tests, roll back to the old SHA if they fail, restart the `t3-relay` LaunchAgent (`--no-restart` to skip), and print next actions for `t3boat` (toggle it in T3 **Settings → Tools**) and `t3-board` (`vercel deploy --prod`). A companion checkout with uncommitted changes is skipped, never overwritten. Add `--dry-run` to preview, or run `sync.mjs --check-only --json` to see the installed kit SHA/tag, workflow versions and repo drift without changing anything.

**You hear about updates automatically:** the Chief of Staff's 07:00 daily check calls `kit_check_updates` and posts a 3-line **Kit update available** note (what changed + the command above) only when something new ships. **Optional hands-off updates:** `scripts/install-sync-agent.sh` installs a LaunchAgent that runs `sync.mjs --channel stable --all --if-idle` daily at 05:00 (`--hour`/`--minute` to change it, `--uninstall` to remove it; log: `~/Library/Logs/t3-kit-sync.log`); a day with active work is skipped and retried the next day.

The rest of this runbook is the careful, step-by-step version.

The kit has three update surfaces. Only the second and third need you.

| Surface | How it updates | You do |
|---|---|---|
| **Claude skill and prompts** (`t3-claude-manager`, project instructions, routine prompt, workflow contracts) | Live from **`t3-kit-mcp`**: `https://<kit-mcp-host>/mcp` serves the `stable` channel (newest `v*` release tag); `?channel=main` serves `main` on every push. | Nothing. No re-uploads. (Standalone projects without `t3-kit-mcp`: re-upload [claude/skill/SKILL.md](./claude/skill/SKILL.md) and re-paste [claude/project-instructions.md](./claude/project-instructions.md) when `skill-rev` changes.) |
| **Local workflows and skills** (`~/.t3/workflows/*.ts`; `~/.agents/skills`, `~/.claude/skills`, `~/.codex/skills`) | One command: `scripts/sync.mjs`. | Steps 1–3 below. |
| **Companion repos** (`t3boat`, `t3-relay`, `t3-board`) | Pinned SHAs in [versions.json](./versions.json). | `sync.mjs --all`, or step 4 by hand when `sync.mjs` reports drift. |

Run this on the always-on Mac where T3 Code runs when the human asks:
> *"Follow `~/t3-workflow/repos/t3-boat-kit/UPDATE.md` to update to `<40-char-sha>`."*

Prefer an explicit **40-character lowercase hex commit SHA** (`^[0-9a-f]{40}$`) or a dated release tag; `--channel stable` (newest `v*` tag) is fine too. Never update to a floating branch on a subscriber machine.

To see whether you are behind, ask any Claude Project with `t3-kit-mcp` to call `kit_check_updates` with what `sync.mjs --check-only --json` reports: `installedRef` (the kit tag or SHA), `installedRelease`, `workflowVersions` (`{ "run-epic": 3, "save-queue": 1 }`) and `installedRepos` (`{ "t3boat": "<sha>", "t3Relay": "<sha>", "t3Board": "<sha>" }`). It returns `upToDate`, `latestRef`, `latestRelease`, `latestRepos`, `outdatedRepos`, `outdatedWorkflows`, `newWorkflows`, `changedAreas` and a one-line `syncCommand`.

## 1. Clean tree and preview

```bash
for d in ~/t3-workflow/repos/t3-boat-kit ~/t3-workflow/repos/t3boat ~/t3-workflow/repos/t3-relay ~/t3-workflow/repos/t3-board; do
  [ -d "$d" ] && git -C "$d" status --porcelain
done
```

If any command prints output, stop and show the dirty files to the human before doing anything else (`sync.mjs` also refuses a dirty kit checkout).

```bash
cd ~/t3-workflow/repos/t3-boat-kit
OLD_SHA="$(git rev-parse HEAD)"
git fetch --tags origin
git cat-file -e "<40-char-sha>^{commit}"
git diff "$OLD_SHA..<40-char-sha>" -- CHANGELOG.md versions.json workflows/ skills/ claude/
```

Show the human the `CHANGELOG.md` entry and the diff of `workflows/`, `skills/` and `claude/`. Ask **"Apply this update?"** and wait for an explicit **yes**.

## 2. Sync workflows and skills (`scripts/sync.mjs`)

```bash
cd ~/t3-workflow/repos/t3-boat-kit
/opt/homebrew/bin/node scripts/sync.mjs --ref "<40-char-sha>" --dry-run   # preview
/opt/homebrew/bin/node scripts/sync.mjs --ref "<40-char-sha>"
# or follow the newest release tag: /opt/homebrew/bin/node scripts/sync.mjs --channel stable
```

What it does, in order:
1. **Active-work gate (automatic).** It refuses (exit `1`) while any Boat sandbox exists (`~/t3boat-run/run-mcp.sh list`) or any T3 workflow run is `running`, `waiting` or `paused` (`t3 workflow list --status <s> --json`), and a check that errors fails closed. `--force` skips the gate: manual emergencies only.
2. **Git.** Refuses a dirty checkout, fetches `origin`, and detaches at the given SHA or tag (or the newest `v*` tag / `origin/main` with `--channel`).
3. **Workflows.** Copies `workflows/*.ts` into `~/.t3/workflows/` (atomic temp file + rename, mode `0644`). If T3 uses a custom directory, set `T3CODE_WORKFLOWS` to the same path for sync and `--check-only`. T3 Code hot-reloads that folder without a restart. Your own workflows there are never touched.
4. **Skills.** Symlinks each `skills/<name>` into `~/.agents/skills`, `~/.claude/skills` and `~/.codex/skills`; an existing non-symlink is reported `skipped`, never replaced.
5. **Drift report.** Compares `~/t3-workflow/repos/{t3boat,t3-relay,t3-board}` `HEAD` with `versions.json`. Report only, unless `--all`, which does step 4 for you.

Add `--json` for a machine-readable summary. Workflow runs already in flight keep the version they started with.

**Optional daily idle auto-sync.** `--if-idle` exits `0` instead of `1` when active work blocks the sync, so a scheduled job can retry quietly the next day. `scripts/install-sync-agent.sh` installs exactly that as a LaunchAgent (`--dry-run` prints the plist first):

```bash
/opt/homebrew/bin/node ~/t3-workflow/repos/t3-boat-kit/scripts/sync.mjs --channel stable --all --if-idle
```

Only opt in if you are comfortable taking each new release tag (and its companion repo pins) automatically. Exit code `3` means a companion repo's tests failed and it was rolled back; the log names it.

### Optional host cleanup

Preview #40 on the T3 host with `node scripts/prune-host.mjs --dry-run --json`. Omit `--dry-run` to delete eligible items. The default age is 24 hours (`--min-age-hours N`). Byte counts use logical file sizes excluding shared hardlinks. Actual free space may differ.

- Under `~/.t3/worktrees/<repo>/`, Git removes clean worktrees with no commits ahead of their upstream. Without an upstream, HEAD must be reachable from a remote-tracking ref, main or master. Ignored files go with the worktree. An orphan must contain only a Git pointer to a missing worktree registration.
- Under `~/t3-refinery/<owner>/<repo>/`, the script skips active run IDs and live locks. It skips any candidate containing symlinks. Use `--worktrees-dir` and `--refinery-dir` only for dedicated roots.
- The script checks `t3 workflow list` and reads T3's local v2 SQLite state across projects. Unsettled or busy threads protect their paths. Any running, waiting or paused workflow holds all worktrees because the CLI omits their paths. Failed inspection stops cleanup. Only an explicit standalone `--include-caches` also removes old temporary files in `~/.npm/_cacache/tmp`.

For daily cleanup, preview the plist with `scripts/install-sync-agent.sh --prune --dry-run`, then reinstall with `--prune` and your usual schedule and channel. Reinstall without `--prune` to disable cleanup. `sync.mjs --prune` requires both Boat and workflow checks to confirm idle before pruning, honors `--dry-run` and rejects `--force`. Workflow preflight never runs cleanup.

## 3. Verify

```bash
ls -l "${T3CODE_WORKFLOWS:-$HOME/.t3/workflows}"/{run-epic,save-queue}.ts
/opt/homebrew/bin/node -e 'const m=require(process.env.HOME+"/t3-workflow/repos/t3-boat-kit/workflows/manifest.json");console.log(m.workflows.map(w=>w.name+" v"+w.version).join(", "), "| minT3Version", m.minT3Version)'
T3_BIN="$(command -v t3 || echo "$HOME/.t3/bin/t3")"; "$T3_BIN" --version   # >= manifest minT3Version and versions.json minVersions.t3
```

## 4. Companion repos (only those `sync.mjs` reported as drifted)

`sync.mjs --all` runs these steps for you. Use them by hand when it skipped a dirty checkout or a repo failed and was rolled back.

Read the new pins, then update each repo whose `HEAD` differs:

```bash
cd ~/t3-workflow/repos/t3-boat-kit
pin() { /opt/homebrew/bin/node -e 'console.log(JSON.parse(require("fs").readFileSync("versions.json","utf8")).repos[process.argv[1]].sha)' "$1"; }
NEW_T3BOAT_SHA="$(pin t3boat)"; NEW_T3RELAY_SHA="$(pin t3Relay)"; NEW_T3BOARD_SHA="$(pin t3Board)"
```

Verify each matches `^[0-9a-f]{40}$`, then:

- **`t3boat`**, then restart its MCP server (toggle `t3boat` off and on in T3 **Settings → Tools**, or restart T3 Code; safe because the gate found no active work):
  ```bash
  cd ~/t3-workflow/repos/t3boat && OLD="$(git rev-parse HEAD)"
  git fetch origin && git checkout --detach "$NEW_T3BOAT_SHA"
  git diff --quiet "$OLD..$NEW_T3BOAT_SHA" -- package-lock.json || PATH="/opt/homebrew/bin:$PATH" npm ci
  PATH="/opt/homebrew/bin:$PATH" npm test
  ```
- **`t3-relay`**, then restart its LaunchAgent:
  ```bash
  cd ~/t3-workflow/repos/t3-relay && OLD="$(git rev-parse HEAD)"
  git fetch origin && git checkout --detach "$NEW_T3RELAY_SHA"
  git diff --quiet "$OLD..$NEW_T3RELAY_SHA" -- bun.lock || bun install --frozen-lockfile
  bun test
  LABEL="$(basename "$(ls ~/Library/LaunchAgents/*t3-relay*.plist | head -n 1)" .plist)"
  launchctl kickstart -k "gui/$(id -u)/$LABEL"
  launchctl print "gui/$(id -u)/$LABEL" | grep -E "state ="
  ```
  Check the `CHANGELOG.md` entry for new `routes.json` fields (such as `filter` or `enrich`); `routes.json` is never rewritten by an update.
- **`t3-board`**, then redeploy:
  ```bash
  cd ~/t3-workflow/repos/t3-board && OLD="$(git rev-parse HEAD)"
  git fetch origin && git checkout --detach "$NEW_T3BOARD_SHA"
  git diff --quiet "$OLD..$NEW_T3BOARD_SHA" -- package-lock.json || PATH="/opt/homebrew/bin:$PATH" npm ci
  PATH="/opt/homebrew/bin:$PATH" npm run typecheck && PATH="/opt/homebrew/bin:$PATH" npm test
  vercel deploy --prod
  curl -s https://<your-board-domain>/api/health
  ```

**Never overwrite or print:** `~/t3boat-run/run-mcp.sh`, `~/.config/t3-workflow/local.json`, `~/.config/t3-relay/routes.json`, `~/t3-workflow/repos/t3-relay/.env`, Vercel environment variables, or any macOS Keychain secret.

## 5. Health and expiry dates

From the kit checkout, run `node scripts/health-check.mjs` for a read-only check of free disk space (25 GB minimum by default), relay dead letters and service state, credential dates, workflow and companion drift, and Boat sandboxes when T3 workflows are idle. Exit `0` means healthy and `1` means findings. Add `--json` for a structured report or `--skip-boat` to omit workflow activity and sandbox queries. For T3 Code `0.1.16+` scheduled tasks, `--gate` reverses those exits so healthy runs cost zero tokens (see [SETUP.md](./SETUP.md), Pillar 1h).

For manual diagnostics, run the following commands.

```bash
~/t3boat-run/run-mcp.sh doctor
SVC="$(/opt/homebrew/bin/node -e 'console.log(JSON.parse(require("fs").readFileSync(process.env.HOME+"/.config/t3-workflow/local.json","utf8")).boatKeychainService)')"
security find-generic-password -s "$SVC" >/dev/null && echo "boat keychain ok"
ls ~/.local/state/t3-relay/dead-letter.*.ndjson 2>/dev/null || echo "no dead letters"
```

Check the three dates in `~/.config/t3-workflow/local.json`:
- Warn if `boatKeyIssuedAt` or `t3TokenIssuedAt` (365-day keys) has **≤ 30 days** left.
- Warn if `t3ConnectGrantedAt` (30-day T3 Connect OAuth session used by every Claude Project) has **≤ 7 days** left; re-authorize the connector in Claude.ai and record the new date.

### T3 workflow triage

1. Find paused runs with `t3 workflow list --status paused`. Inspect the failing step with `t3 workflow show <run> --json`. If you see `"retired": true`, restore the run's workflow version before resuming.
2. After fixing the cause, use `t3 workflow resume <run>`. To abandon the run and trigger cleanup, use `t3 workflow cancel <run>`.
3. If `onEnd` exhausts its retries, inspect `t3 workflow store list run-epic/vms/` or `t3 workflow store list run-swarm/vms/`. Match the exact run ID, verify which recorded sandboxes still exist and remove only those belonging to the run. Keep the record until you confirm cleanup.

## 6. Grok Bot sync (only if you still run the legacy Grok Bot orchestrator)

If `git diff --name-only "$OLD_SHA..<40-char-sha>" -- skills/ grokbot/` lists any file, print this one-line prompt for the human to send to their chief-of-staff Grok Bot (and to each per-project manager bot when `grokbot/relay-routine.md` or shared skills changed):

> `Follow GROKBOT_SYNC.md from natedog23z/t3-boat-kit commit <40-char-sha>.`
