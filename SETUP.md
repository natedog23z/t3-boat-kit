# Claude Projects + T3 Workflows + Boat.dev + Vercel Board Setup Runbook

*Single-source-of-truth setup guide for `natedog23z/t3-boat-kit`. Written for a coding agent (Claude Code, or Codex with computer-use) working alongside a human on macOS. Every path, flag and tool name here matches the kit at this commit and the companion repos pinned in [versions.json](./versions.json).*

See [START-HERE.md](./START-HERE.md) for prerequisites, the setup order and the steps that need your hands.

## Part 1: Ground Rules for the Coding Agent

Follow these rules for the entire setup without exception:

1. **Human's own accounts only.** Every login, API key, Keychain item, OAuth grant, Vercel project and GitHub grant belongs to the subscriber.
2. **Strict `LOOK-AWAY` secret protocol:**
   - **Never** ask the human to paste an API key, token, password, routine fire token, or secret-bearing URL into chat.
   - **Never** print, log, `cat`, or echo `.env`, any macOS Keychain value, or any Vercel secret. (`~/.config/t3-relay/routes.json` holds no secrets, but still never paste it into chat or a PR.)
   - Whenever a step is marked **`LOOK-AWAY`**, give the human the exact command to run in their own Terminal (or the exact page to click in their browser), pause while they type or paste into the hidden prompt, remind them to clear Terminal (`Cmd+K`), and run `pbcopy < /dev/null` once done.
   - Verify secrets with presence checks only (for example `security find-generic-password -s "$SVC" >/dev/null && echo stored`).
3. **Human-only steps:** sign-ins, choosing or paying for plans, approving GitHub App, OAuth and connector grants, creating API keys or routines, and macOS privacy dialogs are always done by the human. Stop and state in one line what to click or run, then verify non-destructively.
4. **Merge before write.** Back up any existing config file before editing (`cp <file> <file>.bak`); never overwrite unrelated entries.
5. **No unapproved spend.** Never create a Boat VM or start `run-epic` with `builderMode: "boat"` without the human's explicit **"yes"** (including the single `small` VM in Rung 4).
6. **Report honestly.** At the end, fill out the Final Checklist marking each item `done`, `skipped`, or `failed` with non-secret proof.

---

## Part 2: Setup Pillars

### Pillar 1: Mac Tools, GitHub, `t3-boat-kit`, `local.json`, T3 Code & Workflows Sync

**1a. Computer-use permissions** *(Codex only; skip for Claude Code)*: ask the human to enable **Screen Recording** and **Accessibility** for Codex in **System Settings → Privacy & Security**.

**1b. Mac tools.** Check macOS, Xcode Command Line Tools and Homebrew:

```bash
sw_vers -productVersion
xcode-select -p || xcode-select --install      # Human clicks Install if prompted
which brew || echo "Homebrew missing — install from https://brew.sh"
```

If Homebrew is missing, stop so the human can install it (`LOOK-AWAY` for the Mac password). Then install and verify:

```bash
brew install node gh git oven-sh/bun/bun
/opt/homebrew/bin/node --version               # MUST be >= 23.6.0
gh --version
git --version
bun --version                                  # MUST be >= 1.1.0
command -v vercel || echo "vercel CLI optional until Pillar 5 (npm i -g vercel)"
```

> **Important:** always use `/opt/homebrew/bin/node` (≥ 23.6.0) for `scripts/sync.mjs` and the `t3boat` launcher, even if `which node` points to an older `nvm` version.

**1c. GitHub sign-in** *(human)*:

```bash
gh auth login --web
gh auth status                                 # exactly ONE active account
GITHUB_USER="$(gh api user -q .login)"; echo "GitHub owner: $GITHUB_USER"
```

If several accounts appear, confirm with the human which one is active before continuing.

**1d. Clone `t3-boat-kit`** at the release tag (or announced 40-char SHA):

```bash
mkdir -p ~/t3-workflow/repos
git clone https://github.com/natedog23z/t3-boat-kit.git ~/t3-workflow/repos/t3-boat-kit
cd ~/t3-workflow/repos/t3-boat-kit
git fetch --tags origin
git checkout --detach "<RELEASE_TAG_OR_40_CHAR_SHA>"
git rev-parse HEAD                             # record this 40-char SHA
```

**1e. Create `~/.config/t3-workflow/local.json` (`0600`).** Ask the human three quick questions:
1. Boat **free trial** (`true`) or **paid plan** (`false`)?
2. Which model profile? **`multi-model`** (default: Antigravity Neon planner & bookend QA + Claude Opus 5.5 reviewer/builder), **`claude-codex`** (Claude planner/builder + Codex QA), or **`claude-only`** (Claude for every role).
3. Your timezone (for example `America/Chicago`), used later in the Claude Project instructions.

Write the non-secret config, **backing up and merging** so existing non-empty values are preserved:

```bash
mkdir -p ~/.config/t3-workflow
[ -f ~/.config/t3-workflow/local.json ] && cp ~/.config/t3-workflow/local.json ~/.config/t3-workflow/local.json.bak
GITHUB_USER="<GITHUB_USER>" BOAT_TRIAL="true" MODEL_PROFILE="multi-model" /opt/homebrew/bin/node - <<'NODE'
const fs = require("node:fs");
const p = process.env.HOME + "/.config/t3-workflow/local.json";
const existing = fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, "utf8")) : {};
const defaults = {
  githubOwner: process.env.GITHUB_USER,
  boatEnv: "default",
  boatKeychainService: "boat-t3boat",
  boatTrial: process.env.BOAT_TRIAL === "true",
  modelProfile: process.env.MODEL_PROFILE || "multi-model",
  boatKeyIssuedAt: "",
  t3TokenIssuedAt: "",
  t3ConnectGrantedAt: "",
};
const merged = { ...defaults, ...existing };
if (!merged.githubOwner) merged.githubOwner = defaults.githubOwner;
fs.writeFileSync(p, JSON.stringify(merged, null, 2) + "\n", { mode: 0o600 });
NODE
chmod 600 ~/.config/t3-workflow/local.json
```

`run-epic` reads `modelProfile` (and optional per-role `models` overrides) from this file and falls back to `multi-model` if the file is missing or unreadable; see `modelConfig` in [workflows/manifest.json](./workflows/manifest.json). All runbooks read `boatKeychainService` from here and check the three expiry dates during updates.

[Missions](./THREAD-MISSION.md) have their own optional roster, `missionModels`, in the same file. Leave it out to use the defaults. [THREAD-MISSION.md](./THREAD-MISSION.md) lists the roles and format.

**1f. T3 Code (≥ 0.1.15) and providers** *(human for sign-ins)*:
1. Human installs **T3 Code** from https://t3.codes, opens it once, approves Gatekeeper, and signs in to their T3 account (T3 Code `0.1.16+` offers T3 Connect sign-in during initial setup).
2. Verify the CLI:
   ```bash
   T3_BIN="$(command -v t3 || echo "$HOME/.t3/bin/t3")"
   "$T3_BIN" --version                         # MUST be >= 0.1.15
   ```
3. Human enables **Settings → Labs → Workflows**. *(Linked environments graduated out of Labs in T3 Code `0.1.16` and works out of the box; on `0.1.15`, also enable **Settings → Labs → Linked environments**. Optional on `0.1.16+`: enable **Settings → Labs → Background compaction** (beta) to prepare context compaction ahead of time for long Claude and Codex builder/worker turns.)*
4. Human signs in the providers in **Settings → Providers**: **Claude** and **Antigravity** for `multi-model` (Claude + Codex for `claude-codex`; Claude only for `claude-only`).
5. **T3 Connect:** if not already enabled during initial setup, confirm zero active T3 threads first (enabling Connect may restart T3 and stop running agent turns). Then run `"$T3_BIN" connect` in Terminal (equivalent to `t3 up --connect`; on a headless Mac mini, `"$T3_BIN" connect --for you@example.com` lets a signed-in device approve access without storing your main sign-in on the mini), or turn on **T3 Connect** in **Settings → Sharing & access**. Direct pairing through T3 Connect (`0.1.16+`) survives relay outages; either way, keep **per-device approval ON**.

**1g. Sync the kit's workflows and skills:**

```bash
/opt/homebrew/bin/node ~/t3-workflow/repos/t3-boat-kit/scripts/sync.mjs --dry-run   # preview
/opt/homebrew/bin/node ~/t3-workflow/repos/t3-boat-kit/scripts/sync.mjs
```

`sync.mjs` checks for active work first (Boat sandboxes, running, waiting or paused T3 workflow runs and unfinished thread-native Missions), copies all three [manifest workflows](./workflows/manifest.json) into `~/.t3/workflows/` (T3 hot-reloads that folder; your own workflows there are never touched), symlinks each `skills/<name>` into `~/.agents/skills`, `~/.claude/skills` and `~/.codex/skills` (an existing non-symlink is reported `skipped`, never replaced), and reports drift for `t3boat`, `t3-relay` and `t3-board` (all `missing` until Pillars 2, 4 and 5). Verify:

```bash
ls -l "${T3CODE_WORKFLOWS:-$HOME/.t3/workflows}"/{run-epic,run-swarm,save-queue}.ts   # all three, mode 644
"$T3_BIN" workflow list --status running --json                     # lists RUNS (not definitions); expect none yet
```

`t3 workflow list` lists workflow **runs**, so it stays empty until the first run. The dry run exercises `save-queue` in Rung 2 and `run-epic` in Rung 4. It checks installation only for `run-swarm`.

**1h. Stay in sync automatically:**

- **Notification:** the Chief of Staff's 07:00 daily routine (Pillar 4) calls `kit_check_updates` and, only when a new `v*` tag, companion repo pin or workflow version ships, posts a 3-line **Kit update available** note with what changed and the one-line update command:
  ```bash
  /opt/homebrew/bin/node ~/t3-workflow/repos/t3-boat-kit/scripts/sync.mjs --channel stable --all
  ```
  `--all` also moves `t3boat`, `t3-relay` and `t3-board` to their `versions.json` pins once Pillars 2, 4 and 5 have cloned them (tests run first, a failure rolls back, a dirty checkout is skipped). `--check-only --json` shows what is installed without changing anything.
- **Optional hands-off sync:** ask the human first, then install a LaunchAgent that runs `sync.mjs --channel stable --all --if-idle` daily at 05:00 and quietly skips any day an epic or Boat VM is active (logs: `~/Library/Logs/t3-kit-sync.log`):
  ```bash
  ~/t3-workflow/repos/t3-boat-kit/scripts/install-sync-agent.sh --dry-run   # preview the plist
  ~/t3-workflow/repos/t3-boat-kit/scripts/install-sync-agent.sh             # install (--uninstall removes it)
  ```

**Optional zero-token health check (T3 Code `0.1.16+`).** On the always-on Mac, create a recurring scheduled task in the kit project. Choose a cadence such as hourly. Paste this into **Gate script**.

```sh
/opt/homebrew/bin/node ~/t3-workflow/repos/t3-boat-kit/scripts/health-check.mjs --gate
```

Findings return `0` and wake the agent. A healthy check returns `1` and skips the turn with zero tokens. T3 skips any nonzero exit and does not forward gate output, so test the command without `--gate` once and paste this into **Prompt**.

```text
Run /opt/homebrew/bin/node ~/t3-workflow/repos/t3-boat-kit/scripts/health-check.mjs --json
Exit 1 means the report contains findings. Summarize each finding and suggest a next action. If it cleared, say so. Stay read-only. Never change files, restart services, delete sandboxes or print secrets, config contents or dead-letter payloads.
```

Keep the Claude Chief of Staff routine in Pillar 4. It can detect when the Mac mini itself is offline and the local gate cannot run.

#### Optional Mission tick

Install this once on the always-on Mac before running [Missions](./THREAD-MISSION.md) unattended. Every three minutes `tick --all` finishes CI waits and publications, wakes a quiet parent once, expires overdue work and requests cleanup of its VMs. It never launches a Mission or rents a VM.

```bash
PLIST=~/Library/LaunchAgents/com.t3workflow.mission-tick.plist
cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.t3workflow.mission-tick</string>
  <key>ProgramArguments</key><array>
    <string>/opt/homebrew/bin/node</string>
    <string>$HOME/t3-workflow/repos/t3-boat-kit/scripts/thread-mission.mjs</string>
    <string>tick</string><string>--all</string>
  </array>
  <key>EnvironmentVariables</key><dict>
    <key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:$HOME/.t3/bin:$HOME/.local/bin</string>
  </dict>
  <key>StartInterval</key><integer>180</integer>
  <key>StandardOutPath</key><string>$HOME/Library/Logs/t3-mission-tick.log</string>
  <key>StandardErrorPath</key><string>$HOME/Library/Logs/t3-mission-tick.log</string>
</dict></plist>
EOF
plutil -lint "$PLIST" && launchctl bootstrap "gui/$(id -u)" "$PLIST"
```

Remove it with `launchctl bootout "gui/$(id -u)/com.t3workflow.mission-tick"` and delete the plist. Disable it before a kit downgrade.

**Disk cleanup.** Missions leave scratch checkouts and evidence under `~/.local/state/t3-thread-missions`. Add `--prune` to `install-sync-agent.sh` to remove ended ones older than 24 hours along with finished worktrees and Refinery runs. Preview the first cleanup with `node scripts/prune-host.mjs --dry-run`. See [UPDATE.md](./UPDATE.md#optional-host-cleanup).

**1i. Optional (recommended): Background browser & native macOS computer use (`browse` + `cua-driver`):**

For logged-in Chrome work (Vercel/GitHub/1Password/Passkeys) and native macOS apps without stealing window focus, follow [skills/mac-browser-computer-use/SKILL.md](./skills/mac-browser-computer-use/SKILL.md) (already symlinked into `~/.agents/skills`, `~/.claude/skills` and `~/.codex/skills` by 1g, and served live by `t3-kit-mcp` via `kit_get_skill("mac-browser-computer-use")`):
1. Install OpenCode `browse` (`curl -fsSL https://opencode.ai/browse/install | bash && ~/.local/bin/browse install -y`), have the human pair the Chrome Web Store extension (`mfnicocicmmlkpjnaffgihfjhdgjkdjg`) once over ECDH, confirm `~/.local/bin/browse status --json` shows `"connected": true`, and register `browse` centrally in T3 Code (`t3_mcp_server_update` with `command: <expanded $HOME>/.local/bin/browse`, `args: ["mcp"]`). Remind the human to turn Chrome remote debugging OFF if it was previously enabled.
2. Install `cua-driver` (`/bin/bash -c "$(curl -fsSL https://cua.ai/driver/install.sh)"`) and start it in embedded background mode (`--embedded --no-permissions-gate --no-overlay`) so it inherits Accessibility and Screen Recording grants with zero overlay.
3. Run the zero-focus-steal verification in [skills/mac-browser-computer-use/SKILL.md](./skills/mac-browser-computer-use/SKILL.md) (background HN tab via `browse execute` + read-only `cua-driver call get_window_state`, confirming System Events frontmost app never changes).

---

### Pillar 2: Boat.dev & `t3boat` MCP

**2a. Boat account and CLI** *(human, `LOOK-AWAY`)*:
1. Human creates or signs in to their own account at https://boat.dev and chooses the free trial or a paid plan (**human decides spending**).
2. Install the `boat` CLI per boat.dev's instructions, then the human runs `boat onboard`.

> **Both Boat credentials are required.** `boat onboard` leaves the `boat` CLI signed in as you; `run-epic`'s `onEnd` uses that login (`boat delete --yes --no-update <id>`) to delete every VM it recorded, whatever the outcome. Separately, the `t3boat` MCP server uses a scoped CI API key from the Keychain (2d). Confirm the CLI login works non-interactively with `boat env list`.

3. **GitHub App:** during `boat onboard` or in the Boat dashboard, the human installs Boat's GitHub App and grants repository access (with *Only select repositories*, each new project repo must be added there too). `t3boat` never handles GitHub credentials; Boat's pre-clone provides them.
4. **AI logins for builders:** in the Boat dashboard (**Agents & Proxying**), the human signs in Claude (and optionally Codex).
5. **AI credentials proxy:**
   ```bash
   boat ai proxy
   ```
   - If your plan includes the proxy (legacy accounts or $500+ plans), turn it on (`boat ai proxy on`) so real keys never sit on VMs. **Never turn it off once enabled.**
   - On the free trial or $20 plan the proxy is unavailable: give Boat a **separate Anthropic API key with a monthly spending cap** set in the Anthropic console, and restrict repos with `T3BOAT_ALLOWED_OWNERS` (2e).
6. Record the Boat environment name in `"boatEnv"` in `~/.config/t3-workflow/local.json`:
   ```bash
   boat env list
   ```

**2b. Boat CI API key → macOS Keychain** *(human, `LOOK-AWAY`)*. Ask the human to run, **personally in their own Terminal**:

```bash
SVC="$(/opt/homebrew/bin/node -e 'console.log(JSON.parse(require("fs").readFileSync(process.env.HOME+"/.config/t3-workflow/local.json","utf8")).boatKeychainService)')"
boat api-key create t3boat --preset ci --ttl 365d
# Boat prints the key ONCE. Copy it without pasting into chat.
security add-generic-password -U -a "$USER" -s "$SVC" -w
# Paste the key twice at the hidden prompt, then press Cmd+K to clear scrollback.
```

Then clear the clipboard and verify presence only:

```bash
pbcopy < /dev/null
SVC="$(/opt/homebrew/bin/node -e 'console.log(JSON.parse(require("fs").readFileSync(process.env.HOME+"/.config/t3-workflow/local.json","utf8")).boatKeychainService)')"
security find-generic-password -s "$SVC" >/dev/null && echo "stored"
```

Record today's `YYYY-MM-DD` as `"boatKeyIssuedAt"` in `local.json`.

**2c. Clone and test `t3boat` at the pinned SHA:**

```bash
T3BOAT_SHA="$(/opt/homebrew/bin/node -e 'console.log(JSON.parse(require("fs").readFileSync(process.env.HOME+"/t3-workflow/repos/t3-boat-kit/versions.json","utf8")).repos.t3boat.sha)')"
git clone https://github.com/natedog23z/t3boat.git ~/t3-workflow/repos/t3boat
cd ~/t3-workflow/repos/t3boat
git checkout --detach "$T3BOAT_SHA"
PATH="/opt/homebrew/bin:$PATH" npm ci
PATH="/opt/homebrew/bin:$PATH" npm test       # mock Boat API only; zero spend
```

**2d/2e. Launcher `~/t3boat-run/run-mcp.sh`.** Replace `<GITHUB_USER>` with the verified owner (comma-separate extra allowed owners). If `"boatTrial": true`, uncomment the three `T3BOAT_STARTS_PER_*` lines; leave them commented on paid plans:

```bash
mkdir -p ~/t3boat-run/state
cat > ~/t3boat-run/run-mcp.sh <<'EOF'
#!/bin/sh
# t3boat launcher: reads the Boat API key from the macOS Keychain at start; never prints it.
SVC="$(/opt/homebrew/bin/node -e 'console.log(JSON.parse(require("fs").readFileSync(process.env.HOME+"/.config/t3-workflow/local.json","utf8")).boatKeychainService)')" || exit 1
BOAT_API_KEY="$(security find-generic-password -s "$SVC" -w)" || { echo "keychain read failed" >&2; exit 1; }
export BOAT_API_KEY
export T3BOAT_STATE_DIR="$HOME/t3boat-run/state"
# Only repos owned by these GitHub owners may get a VM (comma-separated).
export T3BOAT_ALLOWED_OWNERS="<GITHUB_USER>"
export T3BOAT_MAX_SIZE=small
export T3BOAT_TTL_HARD_CEILING_MINUTES=120
# Boat free-trial launcher caps (5 starts/min, 25/h, 75/day). Uncomment these three lines ONLY on the trial:
# export T3BOAT_STARTS_PER_MINUTE=5
# export T3BOAT_STARTS_PER_HOUR=25
# export T3BOAT_STARTS_PER_DAY=75
exec /opt/homebrew/bin/node "$HOME/t3-workflow/repos/t3boat/bin/t3boat.mjs" "$@"
EOF
chmod +x ~/t3boat-run/run-mcp.sh
~/t3boat-run/run-mcp.sh doctor
```

A scoped `--preset ci` key gives one expected warning (`aiProxy: unknown`, a `403` on `/ai-proxy`); every other check must be `ok: true`.

**2f. Register `t3boat` centrally in T3 Code** (one registration serves every provider):
- **Option A (UI):** **Settings → Tools** → Add → name `t3boat`, command `<expanded $HOME>/t3boat-run/run-mcp.sh`, empty args, enabled.
- **Option B (T3 thread):** in any Full-access T3 thread, paste:
  > Call `t3_mcp_server_update` to add MCP server `t3boat` with command `<expanded $HOME>/t3boat-run/run-mcp.sh`, `args: []`, `enabled: true`.

**2g. Attach the test repo to Boat** (a small repo you own, used for the dry run):

```bash
boat env add-repo <boatEnv> <GITHUB_USER>/<test-repo>
boat env info <boatEnv>
```

*(Optional, $100+ Boat plans only: ask first, then bake a base snapshot with `~/t3boat-run/run-mcp.sh bake --repo none` to cut 1–4 minutes off each VM boot.)*

---

### Pillar 3: Claude → T3 Code MCP Connector (+ `t3-kit-mcp` Skills Connector)

**3a. Pick your topology first.**

| Topology | T3 Connect connectors in Claude | How you work |
|---|---|---|
| **1 always-on Mac (Recommended)** | **1**, at `https://<env-host>/mcp` copied from T3 **Settings → Environments / Sharing & access** on that Mac | Control everything from desktop, laptop or iPhone through Claude.ai, T3 web and the `t3-board` PWA. |
| **2 Macs, hub-and-spoke** (Mac mini + daily MacBook) | Still **1**, pointed at the always-on Mac mini | Use T3 web/desktop on the MacBook, or `t3 environment link` from the MacBook so its agents can work on the Mac mini. Sleeping the laptop never kills an overnight run. Install `t3boat`, `t3-relay` and the workflows on the Mac mini only. |
| **2 independent T3 hosts** *(advanced; avoid on day 1)* | **1 per machine** (each T3 host has its own MCP URL) | Enable only the matching connector in each Claude Project, run `sync.mjs` on both, and **never** run `t3-relay` for the same repo on both machines (duplicate wakes and double launches). |

**3b. Add the T3 Connect connector** *(human, `LOOK-AWAY`)*:
1. In Claude.ai, **Settings → Connectors → Add custom connector**, name it (for example `T3 Code`), and paste the always-on Mac's MCP URL (`https://<env-host>/mcp`).
2. Complete the OAuth sign-in and approve the device in T3 (per-device approval stays ON).
   > **Plain scope disclosure:** T3's OAuth grant can include `settings:write` and `source-control:write` alongside `orchestration:read` and `orchestration:operate`, meaning Claude can start threads and workflows and act on repositories on your Mac. If the consent screen offers a narrower orchestration-only scope, choose it. OAuth sessions last **30 days** and can be revoked any time in T3 **Settings → Sharing & access**.
3. Set tool permissions on the connector:
   - **Always allow:** the read-only tools (including `t3_thread_list`), plus **`Launch a T3 thread`** (`t3_thread_launch`), **`Read a T3 thread`** (`t3_thread_read`), **`Workflow runs`**, **`T3 pending request`** (and optionally **`Respond on pull request`**).
     Overnight Missions need `t3_thread_launch` and **`Workflow runs`** on **Always allow**. On **Needs approval**, a routine stops at a prompt nobody sees and the next slice never starts. This lets Claude start `full-access` threads on this Mac. The manager skill limits it to slices your **Launch** covered.
   - Keep **`Interrupt a T3 thread`** and **`Force stop a T3 thread`** (`t3_thread_force_stop`, T3 Code `0.1.16+`) on **Needs approval**. A routine must never stop a live agent without your confirmation.
   - **`Merge pull request`:** keep on **Needs approval** (or blocked). Claude never merges.
4. Record today's `YYYY-MM-DD` as `"t3ConnectGrantedAt"` in `local.json`.

**3c. Add the `t3-kit-mcp` connector** (hosted, read-only; served from this repo's [`mcp/`](./mcp/README.md)):
1. Use the public hosted server at **`https://t3-kit-mcp.vercel.app/mcp`** (read-only, no auth required). *(Prefer self-hosting? Deploy your own in about 2 minutes: import this repo into Vercel with **Root Directory** `mcp`, framework **Other**, set `GITHUB_TOKEN` — a fine-grained, read-only **Contents** token for the kit repo to lift GitHub's 60-calls-an-hour limit — deploy, and check `curl https://<your-host>/health`. Full steps: [mcp/README.md](./mcp/README.md).)*
2. In Claude.ai, **Settings → Connectors → Add custom connector**:
   - `https://t3-kit-mcp.vercel.app/mcp` serves the **`stable`** channel (latest `v*` release tag): **recommended for subscribers**.
   - `https://t3-kit-mcp.vercel.app/mcp?channel=main` serves live `main` (kit maintainers testing unreleased changes).
3. Set all 5 read-only tools to **Always allow**: `kit_catalog`, `kit_get_skill`, `kit_get_prompt`, `kit_get_workflow_contract`, `kit_check_updates`.
4. *(Optional)* Register it centrally in T3 Code too, so local agents can read skills and contracts on demand: **Settings → Tools** → add a remote (Streamable HTTP) MCP server named `t3-kit` with the same URL.

---

### Pillar 4: Claude Projects, Custom Skills, Scheduled Routines & `t3-relay`

**4a. Clone and test `t3-relay` at the pinned SHA:**

```bash
T3RELAY_SHA="$(/opt/homebrew/bin/node -e 'console.log(JSON.parse(require("fs").readFileSync(process.env.HOME+"/t3-workflow/repos/t3-boat-kit/versions.json","utf8")).repos.t3Relay.sha)')"
git clone https://github.com/natedog23z/t3-relay.git ~/t3-workflow/repos/t3-relay
cd ~/t3-workflow/repos/t3-relay
git checkout --detach "$T3RELAY_SHA"
bun install --frozen-lockfile
bun test                                       # mock server only; no real secrets
```

**4b. Mint the read-only T3 MCP token into a `0600` `.env` (never printed).** The relay uses it to read threads and workflow runs for board enrichment:

```bash
cd ~/t3-workflow/repos/t3-relay
cp .env.example .env && chmod 600 .env
T3_BIN="$(command -v t3 || echo "$HOME/.t3/bin/t3")"
TOK="$("$T3_BIN" auth session issue --subject mcp-client --scope orchestration:read --ttl 365d --label t3-relay --token-only)" \
  && { grep -v '^T3_MCP_TOKEN=' .env; printf 'T3_MCP_TOKEN=%s\n' "$TOK"; } > .env.tmp \
  && mv .env.tmp .env && chmod 600 .env && unset TOK
grep -q '^T3_MCP_TOKEN=.' .env && echo "T3 token set"
```

Record today's `YYYY-MM-DD` as `"t3TokenIssuedAt"` in `local.json`.

**4c. Find the test repo's T3 project ID.** Register the repo in T3 Code if it is not there yet (**Add project** in the sidebar, or `"$T3_BIN" project add <path-to-local-clone>`), then read its id with the `t3_project_list` tool (in any T3 thread, or from Claude through the T3 Connect connector). You need it for the project instructions (`<T3_PROJECT_ID>`), `routes.json` and `T3_BOARD_PROJECT_MAP`.

**4d. Human click checklist in Claude.ai** *(human; the agent prepares the filled-in text)*:

1. **Chief of Staff project:** create a project named `Chief of Staff`. Paste the **Chief of Staff variant** from [claude/project-instructions.md](./claude/project-instructions.md) (watch-only fallback for unrouted events and cross-repo questions). Enable the T3 Connect, GitHub and `t3-kit-mcp` connectors. Inside a project thread, create a **scheduled** routine from the **Chief of Staff scheduled health check** block in [claude/routine-prompt.md](./claude/routine-prompt.md), running every 6 hours and at 07:00 your timezone (the dead-man's switch for a sleeping Mac or stopped relay), with the model pinned to **Sonnet**.
2. **First per-repo manager project** (for the test repo): create a project named after the repo and paste the **Slim MCP Bootstrap** block from [claude/project-instructions.md](./claude/project-instructions.md), filling `<PROJECT_NAME>`, `<GITHUB_OWNER>/<REPO_NAME>`, `<T3_PROJECT_ID>`, `<TIMEZONE>` and `<MANAGER_ID>` (for example `claude`). Enable **T3 Connect**, **GitHub** and **`t3-kit-mcp`** (or follow the **Standalone** note to substitute the uploaded [custom skill](./claude/skill/SKILL.md) for the kit connector), and turn **Project Coordinator ON**.
3. **API-triggered routine:** **from inside a thread of that project**, create an API-triggered scheduled routine whose prompt is the main block of [claude/routine-prompt.md](./claude/routine-prompt.md), with the model pinned to **Sonnet**. Claude shows the routine's **fire URL** and a **one-time token**: keep that page open for 4e and never paste either into chat.

**4e. Wire the routine into `t3-relay`** *(human, `LOOK-AWAY`)*. Ask the human to run this in their own Terminal, replacing `<repo-slug>` with a short lowercase name for the repo and `<FIRE_URL>` with the routine's fire URL, then pasting the one-time token at the hidden prompt:

```bash
cd ~/t3-workflow/repos/t3-relay && ./scripts/add-target.sh --adapter claude-routine --filter workflow claude-<repo-slug> '<FIRE_URL>' t3-relay-claude-<repo-slug> && pbcopy < /dev/null
```

Remind the human to press `Cmd+K` once it prints `Stored secret in Keychain service: t3-relay-claude-<repo-slug>`. Verify presence only:

```bash
security find-generic-password -s t3-relay-claude-<repo-slug> >/dev/null && echo "routine token ok"
```

`--filter workflow` keeps only workflow transitions, PR wakes and relay health events reaching Claude (dropping standalone thread noise). Now route the test repo's project to that target in `routes.json` (no secrets in it; back it up first):

```bash
cp ~/.config/t3-relay/routes.json ~/.config/t3-relay/routes.json.bak
TARGET="claude-<repo-slug>" PROJECT_ID="<T3_PROJECT_ID>" /opt/homebrew/bin/node - <<'NODE'
const fs = require("node:fs");
const p = process.env.HOME + "/.config/t3-relay/routes.json";
const r = JSON.parse(fs.readFileSync(p, "utf8"));
const t = r.targets.find((x) => x.name === process.env.TARGET);
if (!t) throw new Error(`target ${process.env.TARGET} not found`);
t.filter = "workflow";
r.routes = r.routes || {};
const route = new Set(r.routes[process.env.PROJECT_ID] || []);
route.add(process.env.TARGET);
r.routes[process.env.PROJECT_ID] = [...route];
fs.writeFileSync(p + ".tmp", JSON.stringify(r, null, 2) + "\n", { mode: 0o600 });
fs.renameSync(p + ".tmp", p);
console.log(`filter=workflow on ${t.name}; routes[${process.env.PROJECT_ID}] = ${JSON.stringify(r.routes[process.env.PROJECT_ID])}`);
NODE
```

> On first run `add-target.sh` also makes this routine the `"default"` target (the default must name at least one target). Pillar 5 replaces it with `"board"`, so other projects never fire this repo's routine.

**4f. Dry-run and install the LaunchAgent:**

```bash
cd ~/t3-workflow/repos/t3-relay && bun run dry-run   # send a message in any T3 thread, see events stream, then Ctrl-C
./scripts/install-launchagent.sh com.t3workflow.t3-relay
launchctl print "gui/$(id -u)/com.t3workflow.t3-relay" | grep -E "state ="
```

The installer refuses to double-install if another `t3-relay` LaunchAgent is loaded; if it is already installed, restart it with `launchctl kickstart -k "gui/$(id -u)/com.t3workflow.t3-relay"` after any `routes.json` change.

**4g. Target repo readiness checklist** (for the test repo now, and for every real repo later):
- [ ] Registered as a project in T3 Code (4c).
- [ ] Attached to Boat: `boat env add-repo <boatEnv> <owner>/<repo>` (and visible to Boat's GitHub App).
- [ ] `AGENTS.md` on the default branch has one `## Merge rules` section (template: [README.md](./README.md) Appendix, pasted without a code fence): `who: parent` for **YOLO** or `who: owner-only` for **SAFE**. This is also the ceiling for how a [Mission](./THREAD-MISSION.md) may land.
- [ ] GitHub branch protection on the default branch: require a pull request and the required CI checks; on SAFE repos also require owner approval. **Leave `t3-state` unprotected** (it holds only `queue.json` and a `vercel.json` that disables deploys on that branch).
- [ ] Routed in `routes.json` to its Claude routine target (and to `"board"` after Pillar 5).

---

### Pillar 5: Vercel Board (`t3-board` — Mission Control PWA)

**5a. Clone and test `t3-board` at the pinned SHA:**

```bash
T3BOARD_SHA="$(/opt/homebrew/bin/node -e 'console.log(JSON.parse(require("fs").readFileSync(process.env.HOME+"/t3-workflow/repos/t3-boat-kit/versions.json","utf8")).repos.t3Board.sha)')"
git clone https://github.com/natedog23z/t3-board.git ~/t3-workflow/repos/t3-board
cd ~/t3-workflow/repos/t3-board
git checkout --detach "$T3BOARD_SHA"
PATH="/opt/homebrew/bin:$PATH" npm ci
PATH="/opt/homebrew/bin:$PATH" npm run typecheck
PATH="/opt/homebrew/bin:$PATH" npm test
```

**5b. Deploy to Vercel** *(human for `vercel login`; secrets `LOOK-AWAY`)*:

```bash
cd ~/t3-workflow/repos/t3-board
npm i -g vercel        # if not installed
vercel login           # human
vercel link            # create or link a "t3-board" project on your team
```

Set the **Production** environment variables:
1. **`T3_RELAY_WEBHOOK_SECRET`** *(`LOOK-AWAY`; the human runs this in their own Terminal so the secret goes straight to the clipboard and Vercel, never to the screen)*:
   ```bash
   openssl rand -hex 32 | tr -d '\n' | pbcopy && pbpaste | vercel env add T3_RELAY_WEBHOOK_SECRET production
   ```
   Keep the clipboard as is until 5c pastes the same value into `t3-relay`.
2. **`T3_BOARD_PROJECT_MAP`**: JSON mapping each T3 project id (from `t3_project_list`, see 4c) to a board channel, for example `{"<T3_PROJECT_ID>":"<repo-slug>"}`:
   ```bash
   vercel env add T3_BOARD_PROJECT_MAP production   # paste the JSON at the prompt
   ```
3. **`T3_BOARD_PASSCODE`** *(recommended for a public URL; human types it at the prompt)*: `vercel env add T3_BOARD_PASSCODE production`.
4. Optional: `T3_BOARD_DEFAULT_CHANNEL` (default `general`) and `BOARD_NAME` (a named board instead of the team default). **Never** set `BOARD_LOCAL` on Vercel.

Deploy and verify:

```bash
vercel deploy --prod
curl -s https://<your-board-domain>/api/health    # {"ok":true,"mode":"hosted","webhookConfigured":true,...}
curl -s https://<your-board-domain>/api/epics     # {"ok":true,...}; a 502 usually means a missing board grant
```

The deployment reaches your team's Vercel Board as the **project** through its OIDC token (no keys, no database). OIDC Federation is on by default for new projects (**Project → Settings → Security**). If `/api/epics` returns `502` because the board is locked down, a team member with `manage` grants it: `npx vb grants create --project t3-board --environment production --can '*=read,post,react,label'`.

**5c. Wire `t3-relay` to the board** *(human, `LOOK-AWAY`)*: paste the clipboard value from 5b at the hidden prompt:

```bash
cd ~/t3-workflow/repos/t3-relay && ./scripts/add-target.sh --enrich board https://<your-board-domain>/api/t3-relay t3-relay-board && pbcopy < /dev/null
security find-generic-password -s t3-relay-board >/dev/null && echo "board keychain ok"
```

Press `Cmd+K` afterward. `--enrich` writes `"enrich": true` on the `board` target, which makes the relay attach workflow step, model and Boat runtime metadata and sync active workflow runs to the board every 5 seconds. Now append `"board"` to every project route and make `"board"` the fallback default:

```bash
cp ~/.config/t3-relay/routes.json ~/.config/t3-relay/routes.json.bak
/opt/homebrew/bin/node - <<'NODE'
const fs = require("node:fs");
const p = process.env.HOME + "/.config/t3-relay/routes.json";
const r = JSON.parse(fs.readFileSync(p, "utf8"));
const board = r.targets.find((x) => x.name === "board");
if (!board) throw new Error("board target not found");
board.enrich = true;
for (const [id, names] of Object.entries(r.routes || {})) {
  if (!names.includes("board")) r.routes[id] = [...names, "board"];
}
// Per-repo Claude routines belong only on their own project route; the board (plus an optional
// Chief of Staff target) is the fallback for everything else.
const routineNames = new Set(r.targets.filter((x) => x.adapter === "claude-routine").map((x) => x.name));
const kept = (r.default || []).filter((n) => !routineNames.has(n));
r.default = kept.includes("board") ? kept : [...kept, "board"];
fs.writeFileSync(p + ".tmp", JSON.stringify(r, null, 2) + "\n", { mode: 0o600 });
fs.renameSync(p + ".tmp", p);
console.log("routes:", JSON.stringify(r.routes), "default:", JSON.stringify(r.default));
NODE
launchctl kickstart -k "gui/$(id -u)/com.t3workflow.t3-relay"
```

**5d. Install the PWA** *(human)*: open `https://<your-board-domain>` in **Safari** on iPhone (unlock with the passcode), tap **Share → Add to Home Screen → Add**, and launch **Mission**. On Android Chrome use **⋮ → Add to Home screen** (or **Install app**).

---

### Pillar 6: 4-Rung Dry Run (Staged Verification Ladder)

Climb in order; stop and fix at the first failing rung.

**Rung 1 ($0, local health):**

```bash
~/t3boat-run/run-mcp.sh doctor                                     # all ok except the expected aiProxy: unknown
ls -l "${T3CODE_WORKFLOWS:-$HOME/.t3/workflows}"/{run-epic,run-swarm,save-queue}.ts   # all three installed
/opt/homebrew/bin/node ~/t3-workflow/repos/t3-boat-kit/scripts/sync.mjs --dry-run   # drift: t3boat, t3-relay, t3-board all ok
launchctl print "gui/$(id -u)/com.t3workflow.t3-relay" | grep -E "state ="        # state = running
curl -s https://<your-board-domain>/api/health                     # "ok":true
```

**Rung 2 ($0, Claude → `save-queue` on `t3-state`):** in the test repo's Claude Project:
1. If `t3-kit-mcp` is connected, ask Claude to call `kit_catalog` and report the `release`, `ref` and `t3-claude-manager` `skillRev`.
2. Ask Claude to save a 1-item test queue through **Workflow runs** (`start`, `workflow: "save-queue"`), for example `queueJson`:
   `{"version":1,"repo":"<owner>/<test-repo>","manager":"claude","items":[{"id":"readme-note","title":"Add a short note to README.md","depends_on":[],"migration":false,"allowlist":["README.md"],"needs_human":false,"status":"queued"}]}`
3. Verify the orphan branch exists with zero PRs and zero CI runs:
   ```bash
   gh api 'repos/<owner>/<test-repo>/contents/queue.json?ref=t3-state' -q .path   # queue.json
   gh pr list --repo <owner>/<test-repo> --state all --head t3-state             # empty
   gh run list --repo <owner>/<test-repo> --branch t3-state                       # empty
   ```

**Rung 3 ($0, `t3-relay` → Board + Claude routine).** Two checks, because workflow runs carry no project id of their own (a `save-queue` run routes to `"default"`, which is the board) and the relay silences completed `save-queue` runs for routine targets:

1. **Relay → Board (signed delivery):** start a `save-queue` run that is refused before any write (`save-queue` refuses `main`), then check delivery:
   ```bash
   T3_BIN="$(command -v t3 || echo "$HOME/.t3/bin/t3")"
   "$T3_BIN" workflow start save-queue --key "rung3-$(date +%Y%m%d%H%M)" \
     --input '{"repo":"<owner>/<test-repo>","queueJson":"{\"items\":[]}","branch":"main"}'
   sleep 30
   grep '"forwarded event"' ~/Library/Logs/t3-relay.log | tail -5                    # "status":200 to board
   ls ~/.local/state/t3-relay/dead-letter.*.ndjson 2>/dev/null || echo "no dead letters"
   ```
   Pass: `"status":200`, no dead letters, nothing written to `main`, and a card for the failed run shows on the Vercel Board (in `T3_BOARD_DEFAULT_CHANNEL`, `general` by default, since the run has no project).
2. **Routine fire → fresh Claude thread:** fire the routine once exactly as the relay does (same headers, an IDs-only `relay.gap` payload), reading the URL from `routes.json` and the token from the Keychain without printing either (`printf` is a shell builtin, so the token never appears in `ps`):
   ```bash
   T="claude-<repo-slug>"
   URL="$(/opt/homebrew/bin/node -e 'const r=JSON.parse(require("fs").readFileSync(process.env.HOME+"/.config/t3-relay/routes.json","utf8"));console.log(r.targets.find((t)=>t.name===process.argv[1]).url)' "$T")"
   curl -sS -o /dev/null -w '%{http_code}\n' -X POST "$URL" \
     -H @<(printf 'Authorization: Bearer %s\n' "$(security find-generic-password -s "t3-relay-$T" -w)") \
     -H 'anthropic-version: 2023-06-01' -H 'anthropic-beta: experimental-cc-routine-2026-04-01' \
     -H 'content-type: application/json' \
     --data "{\"text\":\"{\\\"source\\\":\\\"t3-relay\\\",\\\"eventId\\\":\\\"rung3-test\\\",\\\"type\\\":\\\"relay.gap\\\",\\\"timestamp\\\":\\\"$(date -u +%Y-%m-%dT%H:%M:%SZ)\\\",\\\"data\\\":{}}\"}"
   unset URL
   ```
   Pass: `200`, and a fresh thread appears in the test repo's Claude Project that re-reads `queue.json` on `t3-state` and reports the queued test item without launching anything (the Rung 2 queue has no `run` authorization). The relay's own delivery to this routine is proven in Rung 4, where `run-epic`'s threads give its events the test repo's project.

**Rung 4 (1 `small` VM — ask for an explicit human "yes" first):** in the test repo's Claude Project, ask:

> Start `run-epic` for a tiny test epic on `<owner>/<test-repo>`: add one short note line to `README.md`. Use `mode: "safe"` and `builderMode: "boat"`.

Claude proposes a pre-filled Launch Card. The human confirms the test scope and replies **Launch**. Verify, in order:
1. Plan v1 → plan review → Plan v2 → build on one `small` Boat VM → Draft PR → QA → CI green.
2. The run ends `ready-for-owner` (SAFE): nothing merges.
3. The VM is gone: `~/t3boat-run/run-mcp.sh list` shows `"sandboxes": []` (or `boat_sandbox_list` is empty).
4. Claude wakes in a fresh thread with the PR summary card (PR link, head SHA, CI, QA) and posts the `<!-- orchestrator:card ... -->` marker comment.
5. The Board card walks through every stage of the run (plan, review, build, PR, QA, CI/handoff).

Then the human merges (or closes) the test PR on GitHub.

---

## Part 3: Running Real Work & Final Checklist

### Starting a Mission or roadmap

In a repo's Claude manager project, say for example *"build the command palette"* or *"start the roadmap in `<feature>`"*. Claude checks live state and proposes a [Launch Card](./claude/skill/SKILL.md#thread-native-mission) with the slices, landing mode, budget and any **Needs you** items. Edit any field within repo policy or reply **Launch**. One reply covers every listed slice, and they chain overnight without further prompts. On a repo's first direct-to-trunk run, confirm the trunk and deployment goal. Ask for `run-epic` or `run-swarm` by name to use the older workflows.

### Final Checklist (Agent Fills In Honestly)

- [ ] **Pillar 1:** Xcode CLT, Homebrew, `/opt/homebrew/bin/node` ≥ 23.6, `gh` (one active account), `git`, `bun` ≥ 1.1.0; `t3-boat-kit` at the recorded 40-char SHA; `local.json` (`0600`) with `modelProfile`; T3 Code ≥ 0.1.15 with Labs → Workflows ON (and Labs → Linked environments ON if still on `0.1.15`; built-in on `0.1.16+`), Claude/Codex/Antigravity signed in as the profile needs, T3 Connect ON with per-device approval; `sync.mjs` linked the skills and installed all three [manifest workflows](./workflows/manifest.json) (`run-epic`, `run-swarm`, `save-queue`). Verify each reports `current` with `node scripts/sync.mjs --check-only` from the kit checkout.
- [ ] **Pillar 2:** Boat account, `boat onboard` (CLI login works: `boat env list`), GitHub App connected, AI login (proxy or spending-capped key); Boat CI key in Keychain (`boatKeychainService`, never shown), `boatKeyIssuedAt` recorded; `t3boat` at pinned SHA with `npm test` passing; `run-mcp.sh doctor` OK; `t3boat` registered centrally; test repo attached with `boat env add-repo`.
- [ ] **Pillar 3:** topology chosen; one T3 Connect connector per always-on T3 host with Interrupt and Force stop (0.1.16+) on **Needs approval** and `Merge pull request` on **Needs approval** or blocked, `t3ConnectGrantedAt` recorded; `t3-kit-mcp` connector on `stable` (or `main`) with all 5 `kit_*` tools on Always allow. For overnight Missions, `t3_thread_launch` and `Workflow runs` on Always allow and the [Mission tick](#optional-mission-tick) installed.
- [ ] **Pillar 4:** `t3-relay` at pinned SHA with `bun test` passing, `.env` (`0600`) has `T3_MCP_TOKEN`, `t3TokenIssuedAt` recorded; Chief of Staff project + Sonnet health-check routine; per-repo manager project (Slim MCP Bootstrap or Standalone + skill), connectors on, Project Coordinator ON; API-triggered Sonnet routine wired as `claude-<repo-slug>` with `filter: "workflow"` and its project route; LaunchAgent `com.t3workflow.t3-relay` running; test repo passes the readiness checklist.
- [ ] **Pillar 5:** `t3-board` at pinned SHA with typecheck and tests passing; deployed with `T3_RELAY_WEBHOOK_SECRET`, `T3_BOARD_PROJECT_MAP` and `T3_BOARD_PASSCODE`; `/api/health` and `/api/epics` OK; `board` target with `enrich: true` on every route and in `default`; PWA on the phone's Home Screen.
- [ ] **Pillar 6:** Rung 1 health OK; Rung 2 `t3-state` written with zero PRs and zero CI; Rung 3 signed delivery `status: 200`, zero dead letters, routine thread fired, board card shown; Rung 4 (after explicit "yes") `run-epic` reached `ready-for-owner`, VM destroyed, Claude PR card posted, board showed every stage.
