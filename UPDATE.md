# Update Runbook (`t3-boat-kit`)

Run this on the Mac where T3 Code runs when the human asks:
> *"Follow `~/t3-workflow/repos/t3-boat-kit/UPDATE.md` to update to `<40-char-sha>`."*

Require an explicit **40-character lowercase hex commit SHA** (`^[0-9a-f]{40}$`). Refuse floating branch names or unverified tags.

## 1. Active-work gate (MUST PASS)

Refuse to update while any Boat sandbox or active epic thread is running:

```bash
~/t3boat-run/run-mcp.sh list       # must show "sandboxes": [] (zero running or parked VMs)
t3 thread list                     # confirm zero active epic threads
```

If any VM or active epic thread is present, stop and report it. Do not proceed.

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

```bash
cd ~/t3-workflow/repos/t3-boat-kit
git checkout --detach "<40-char-sha>"
```

Read `versions.json` at `<40-char-sha>` and verify both `repos.t3boat.sha` and `repos.t3Relay.sha` are 40-char lowercase hex SHAs:

- **`t3boat`:** in `~/t3-workflow/repos/t3boat`, fetch origin and `git checkout --detach <t3boat-sha>`. Run `npm ci` ONLY if `package-lock.json` changed between the old and new SHA.
- **`t3-relay`:** in `~/t3-workflow/repos/t3-relay`, fetch origin and `git checkout --detach <t3Relay-sha>`. Run `bun install --frozen-lockfile` ONLY if `bun.lock` changed between the old and new SHA.

**Never overwrite or print:** `~/t3boat-run/run-mcp.sh`, `~/.config/t3-workflow/local.json`, `~/.config/t3-relay/routes.json`, `~/t3-workflow/repos/t3-relay/.env`, or any macOS Keychain secret.

## 5. Restart (only if needed) and verify health & expiry dates

1. **If `t3-relay` SHA changed**, restart its LaunchAgent (detect the installed label first):
   ```bash
   LABEL="$(basename "$(ls ~/Library/LaunchAgents/*t3-relay*.plist | head -n 1)" .plist)"
   launchctl kickstart -k "gui/$(id -u)/$LABEL"
   launchctl print "gui/$(id -u)/$LABEL" | grep -E "state ="
   ```
2. **Health checks (zero secrets printed):**
   ```bash
   ~/t3boat-run/run-mcp.sh doctor
   SVC="$(/opt/homebrew/bin/node -e 'console.log(JSON.parse(require("fs").readFileSync(process.env.HOME+"/.config/t3-workflow/local.json","utf8")).boatKeychainService)')"
   security find-generic-password -s "$SVC" >/dev/null && echo "boat keychain ok"
   ls ~/.local/state/t3-relay/dead-letter.*.ndjson 2>/dev/null || echo "no dead letters"
   ```
3. **Check expiry dates in `~/.config/t3-workflow/local.json`:**
   - Warn if `boatKeyIssuedAt` or `t3TokenIssuedAt` (365-day keys) has **≤ 30 days** remaining.
   - Warn if `t3ConnectGrantedAt` (30-day T3 Connect OAuth session) has **≤ 7 days** remaining.

## 6. Grok Bot sync handoff

Check `git -C ~/t3-workflow/repos/t3-boat-kit diff --name-only "$OLD_SHA..<40-char-sha>" -- skills/ grokbot/`.
If **any** file under `skills/` or `grokbot/` changed, print this exact one-line prompt for the human to send to their chief-of-staff Grok Bot (and to every per-project manager bot if `grokbot/relay-routine.md` or shared skills changed):

> `Follow GROKBOT_SYNC.md from natedog23z/t3-boat-kit commit <40-char-sha>.`
