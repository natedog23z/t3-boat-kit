# Update Runbook (`t3-boat-kit`)

Run this on the Mac where T3 Code runs when the human asks:
> *"Follow `~/t3-workflow/repos/t3-boat-kit/UPDATE.md` to update to `<40-char-sha>`."*

Require an explicit **40-character lowercase hex commit SHA** (`^[0-9a-f]{40}$`). Refuse floating branch names or unverified tags.

## 1. Active-work gate (MUST PASS)

Refuse to update while any Boat sandbox or active T3 epic thread is running:

1. **Boat sandboxes:**
   ```bash
   ~/t3boat-run/run-mcp.sh list       # must show "sandboxes": [] (zero running or parked VMs)
   ```
2. **Active T3 threads across ALL projects** *(never rely on bare `t3 thread list` from a random directory — it inspects only the current directory's project and prints `No T3 Code project matches '.'` with exit 0)*:
   - **If running inside a T3 Code thread (recommended):** call `t3_thread_list` with `{ allProjects: true, statuses: ["preparing", "queued", "starting", "running", "waiting"], includeSubagents: true }` (paging through `cursor` if returned) and confirm zero active threads other than this update thread itself.
   - **If running from a standalone shell (Codex / Claude Code outside T3):**
     ```bash
     T3_BIN="$(command -v t3 || echo "$HOME/.t3/bin/t3")"
     "$T3_BIN" workflow list --status running --json
     "$T3_BIN" workflow list --status waiting --json
     ```
     Then check every T3 project directory explicitly with `"$T3_BIN" thread list --project "<project-path-or-id>" --json` (treat any non-zero exit or `No T3 Code project matches` message as a **failed** check — never assume empty), and have the human confirm in the T3 Code sidebar that zero threads are active in any other project.

If any VM, workflow, or active thread is present (or any check fails), stop and report it. Do not proceed.

## 2. Clean-tree check

Check that none of the subscriber repos were hand-edited:

```bash
for d in ~/t3-workflow/repos/t3-boat-kit ~/t3-workflow/repos/t3boat ~/t3-workflow/repos/t3-relay; do
  git -C "$d" status --porcelain
done
```

If any command prints output, stop and show the dirty files to the human before doing anything else.

## 3. Fetch, preview diff, and get explicit approval

```bash
cd ~/t3-workflow/repos/t3-boat-kit
OLD_SHA="$(git rev-parse HEAD)"
git fetch --tags origin
git cat-file -e "<40-char-sha>^{commit}"
git diff "$OLD_SHA..<40-char-sha>" -- CHANGELOG.md skills/ grokbot/
```

Show the human the `CHANGELOG.md` entry and the full diff of `skills/` and `grokbot/`. Ask: **"Apply this update?"** and wait for an explicit **yes**.

## 4. Apply pinned SHAs (never overwrite local config or secrets)

Save each runtime repo's current `HEAD` first so lockfile changes, test runs, and service restarts are exact:

```bash
OLD_T3BOAT_SHA="$(git -C ~/t3-workflow/repos/t3boat rev-parse HEAD)"
OLD_T3RELAY_SHA="$(git -C ~/t3-workflow/repos/t3-relay rev-parse HEAD)"

cd ~/t3-workflow/repos/t3-boat-kit
git checkout --detach "<40-char-sha>"

NEW_T3BOAT_SHA="$(/opt/homebrew/bin/node -e 'console.log(JSON.parse(require("fs").readFileSync("versions.json","utf8")).repos.t3boat.sha)')"
NEW_T3RELAY_SHA="$(/opt/homebrew/bin/node -e 'console.log(JSON.parse(require("fs").readFileSync("versions.json","utf8")).repos.t3Relay.sha)')"
```

Verify both `NEW_T3BOAT_SHA` and `NEW_T3RELAY_SHA` match `^[0-9a-f]{40}$`, then update each repo that changed:

- **`t3boat`** (if `OLD_T3BOAT_SHA != NEW_T3BOAT_SHA`):
  ```bash
  cd ~/t3-workflow/repos/t3boat
  git fetch origin
  git checkout --detach "$NEW_T3BOAT_SHA"
  git diff --quiet "$OLD_T3BOAT_SHA..$NEW_T3BOAT_SHA" -- package-lock.json || PATH="/opt/homebrew/bin:$PATH" npm ci
  PATH="/opt/homebrew/bin:$PATH" npm test
  ```
- **`t3-relay`** (if `OLD_T3RELAY_SHA != NEW_T3RELAY_SHA`):
  ```bash
  cd ~/t3-workflow/repos/t3-relay
  git fetch origin
  git checkout --detach "$NEW_T3RELAY_SHA"
  git diff --quiet "$OLD_T3RELAY_SHA..$NEW_T3RELAY_SHA" -- bun.lock || bun install --frozen-lockfile
  bun test
  ```

**Never overwrite or print:** `~/t3boat-run/run-mcp.sh`, `~/.config/t3-workflow/local.json`, `~/.config/t3-relay/routes.json`, `~/t3-workflow/repos/t3-relay/.env`, or any macOS Keychain secret.

## 5. Restart changed services and verify health & expiry dates

1. **If `t3boat` SHA changed**, restart the `t3boat` MCP server so T3 Code does not keep running the old Node process: toggle `t3boat` off and back on in T3 **Settings → Tools** (or restart T3 Code — safe because Step 1 confirmed zero active threads or VMs).
2. **If `t3-relay` SHA changed**, restart its LaunchAgent (detect the installed label first):
   ```bash
   LABEL="$(basename "$(ls ~/Library/LaunchAgents/*t3-relay*.plist | head -n 1)" .plist)"
   launchctl kickstart -k "gui/$(id -u)/$LABEL"
   launchctl print "gui/$(id -u)/$LABEL" | grep -E "state ="
   ```
3. **Health checks (zero secrets printed):**
   ```bash
   ~/t3boat-run/run-mcp.sh doctor
   SVC="$(/opt/homebrew/bin/node -e 'console.log(JSON.parse(require("fs").readFileSync(process.env.HOME+"/.config/t3-workflow/local.json","utf8")).boatKeychainService)')"
   security find-generic-password -s "$SVC" >/dev/null && echo "boat keychain ok"
   ls ~/.local/state/t3-relay/dead-letter.*.ndjson 2>/dev/null || echo "no dead letters"
   ```
4. **Check expiry dates in `~/.config/t3-workflow/local.json`:**
   - Warn if `boatKeyIssuedAt` or `t3TokenIssuedAt` (365-day keys) has **≤ 30 days** remaining.
   - Warn if `t3ConnectGrantedAt` (30-day T3 Connect OAuth session) has **≤ 7 days** remaining.

## 6. Grok Bot sync handoff

Check `git -C ~/t3-workflow/repos/t3-boat-kit diff --name-only "$OLD_SHA..<40-char-sha>" -- skills/ grokbot/`.
If **any** file under `skills/` or `grokbot/` changed, print this exact one-line prompt for the human to send to their chief-of-staff Grok Bot (and to every per-project manager bot if `grokbot/relay-routine.md` or shared skills changed):

> `Follow GROKBOT_SYNC.md from natedog23z/t3-boat-kit commit <40-char-sha>.`
