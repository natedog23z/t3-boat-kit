# T3 Code + Boat + Grok Bot Setup Runbook

*Single-source-of-truth setup guide for `natedog23z/t3-boat-kit`. Written for a coding agent (Codex with computer-use or Claude Code) working alongside a human on macOS.*

---

## Part 0: For the Human (2-Minute Overview)

This runbook sets up an automated coding workflow on your Mac:

1. You ask your **Grok Bot** (or start a thread in **T3 Code** directly) to build a feature.
2. A **project-lead** thread in T3 Code on your Mac plans small slices, rents a throwaway cloud computer on [boat.dev](https://boat.dev) through `t3boat`, and delegates coding to a **builder** there.
3. Once CI is green, a **fresh QA thread** on your Mac tests the exact PR commit using your Mac's real browser, GPU, and tools.
4. `t3-relay` forwards important T3 milestones to your Grok Bot's webhook routine, which filters out noise and pings you only when something needs a decision, is ready to merge, is blocked, failed, or finished.

**How to start:** Open Codex (preferred, with computer-use enabled) or Claude Code on the Mac where T3 Code runs and paste:

> Read `https://github.com/natedog23z/t3-boat-kit/blob/<RELEASE_TAG>/SETUP.md` and set this workflow up on my Mac. Stop and tell me in one clear line whenever a step needs me, and follow every LOOK-AWAY secret rule.

**What you need (your own accounts only — never share credentials):**
- A Mac that can stay on, running macOS with T3 Code (≥ 0.1.14).
- A GitHub account.
- A [boat.dev](https://boat.dev) account (free trial or paid plan — renting cloud VMs costs money; you approve every paid choice).
- A Claude subscription or API key for builders (and optionally Google Antigravity for Neon).
- Your Grok Bot account (minimum: one chief-of-staff bot; recommended as you grow: one per-project manager bot per main repo plus the chief-of-staff fallback).

---

## Part 1: Ground Rules for the Coding Agent

Follow these rules for the entire setup without exception:

1. **Human's own accounts only.** Every login, API key, Keychain item, and GitHub grant belongs to the subscriber.
2. **Strict `LOOK-AWAY` secret protocol:**
   - **Never** ask the human to paste an API key, token, password, or secret-bearing webhook URL into chat.
   - **Never** print, log, `cat`, or echo `.env`, `~/.config/t3-relay/routes.json`, or any macOS Keychain value.
   - Whenever a step is marked **`LOOK-AWAY`**, give the human the exact command to run in their own Terminal (or browser), pause while they type/paste into the hidden prompt, remind them to clear Terminal (`Cmd+K`), and run `pbcopy < /dev/null` once done.
   - Verify secrets using presence checks only (for example `security find-generic-password -s "$SVC" >/dev/null && echo stored`).
3. **Human-only steps:** Sign-ins, choosing/paying for plans, approving GitHub App or OAuth grants, creating API keys, and macOS privacy dialogs are always performed by the human. Stop and state in one line what to click or run, then verify non-destructively.
4. **Merge before write.** Back up any existing config file before editing; never overwrite unrelated entries.
5. **No unapproved spend.** Do not create Boat VMs without explicit human approval (including the single `small` smoke-test VM in Step 8).
6. **Report honestly.** At the end, fill out the Final Checklist marking each step `done`, `skipped`, or `failed` with non-secret proof.

---

## Part 2: Setup Steps

### Step 0: Computer-Use Permissions *(Codex only; skip for Claude Code)*

Open **System Settings → Privacy & Security** and ask the human to enable **Screen Recording** and **Accessibility** for Codex if computer-use will assist with app dialogs.

---

### Step 1: Check Mac Tools

Check macOS, Xcode Command Line Tools, Homebrew, Node (Homebrew, **≥ 23.6** — never an older `nvm` shim), `gh`, `git`, and `bun` (**≥ 1.1.0**):

```bash
sw_vers -productVersion
xcode-select -p || xcode-select --install      # Human clicks Install if prompted
which brew || echo "Homebrew missing — install from https://brew.sh"
```

If Homebrew is missing, stop so the human can install it (`LOOK-AWAY` for the Mac password). Then install and verify the required tools:

```bash
brew install node gh git oven-sh/bun/bun
/opt/homebrew/bin/node --version               # MUST be >= 23.6.0
gh --version
git --version
bun --version                                  # MUST be >= 1.1.0
```

> **Important:** Always use `/opt/homebrew/bin/node` (≥ 23.6.0) in the `t3boat` launcher, even if `which node` points to an older `nvm` version.

---

### Step 2: GitHub Sign-In *(Human `LOOK-AWAY`, Agent Verifies)*

Ask the human to sign in to their own GitHub account:

```bash
gh auth login --web
```

Verify exactly **one** active account and record `<GITHUB_USER>`:

```bash
gh auth status
GITHUB_USER="$(gh api user -q .login)"
echo "GitHub owner: $GITHUB_USER"
```

If multiple accounts appear, confirm with the human which one is active before continuing.

---

### Step 3: Clone `t3-boat-kit` & Create `~/.config/t3-workflow/local.json`

Clone the kit into `~/t3-workflow/repos/t3-boat-kit` at the pinned release tag (or announced 40-char commit SHA) and verify `HEAD`:

```bash
mkdir -p ~/t3-workflow/repos
git clone https://github.com/natedog23z/t3-boat-kit.git ~/t3-workflow/repos/t3-boat-kit
cd ~/t3-workflow/repos/t3-boat-kit
git fetch --tags origin
git checkout --detach "<RELEASE_TAG_OR_40_CHAR_SHA>"
git rev-parse HEAD                             # Confirm this matches the announced 40-char SHA
```

Ask the human three quick questions:
1. Are you starting on Boat's **free trial** (`true`) or a **paid plan** (`false`)?
2. Do you want to enable **Antigravity / Neon** in T3 Code (optional; Claude can fill every role)?
3. What short lowercase name do you want for your default chief-of-staff Grok Bot in `t3-relay` (for example `chief`)?

Write the 7-field non-secret local config (`0600`) at `~/.config/t3-workflow/local.json`, **backing up and merging** if the file already exists so existing non-empty values (such as a custom `boatKeychainService`) are preserved:

```bash
mkdir -p ~/.config/t3-workflow
[ -f ~/.config/t3-workflow/local.json ] && cp ~/.config/t3-workflow/local.json ~/.config/t3-workflow/local.json.bak
GITHUB_USER="<GITHUB_USER>" BOAT_TRIAL="true" /opt/homebrew/bin/node - <<'NODE'
const fs = require("node:fs");
const p = process.env.HOME + "/.config/t3-workflow/local.json";
const existing = fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, "utf8")) : {};
const defaults = {
  githubOwner: process.env.GITHUB_USER,
  boatEnv: "default",
  boatKeychainService: "boat-t3boat",
  boatTrial: process.env.BOAT_TRIAL === "true",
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

All runbooks read `boatKeychainService` from `local.json` (never hardcoding a single name) and check the three expiry dates during updates.

---

### Step 4: T3 Code & Providers *(Human `LOOK-AWAY` for Sign-Ins)*

1. Human installs **T3 Code** from https://t3.codes (≥ 0.1.14), opens it once, approves Gatekeeper, and signs in to their T3 account (required for T3 Connect in Step 10).
2. Verify CLI version:
   ```bash
   t3 --version || ~/.t3/bin/t3 --version       # Must be >= 0.1.14
   ```
3. Human enables **Linked environments** in T3 Code: **Settings → Labs → Linked environments**.
4. Human configures **Claude** in **Settings → Providers** (and optionally **Antigravity / Neon** if desired).
5. Check Claude Code CLI availability:
   ```bash
   which claude || echo "Install Claude Code from https://claude.com/claude-code"
   ```

---

### Step 5: Boat.dev Account, GitHub App & AI Logins *(Human `LOOK-AWAY`)*

1. Human creates or signs in to their own account at https://boat.dev and chooses the free trial or a paid plan (**human decides spending**).
2. Install the `boat` CLI per boat.dev's instructions, then have the human run:
   ```bash
   boat onboard
   ```
3. **Connect GitHub to Boat:** During `boat onboard` or in the Boat dashboard, human installs Boat's GitHub App and grants repository access (if choosing *Only select repositories*, each new project repo must also be added there later). `t3boat` never handles GitHub credentials—Boat's pre-clone provides them.
4. **AI logins for builders:** In the Boat dashboard (**Agents & Proxying**), human signs in Claude (and optionally Codex).
5. **AI credentials proxy check:**
   ```bash
   boat ai proxy
   ```
   - If your plan includes the proxy (legacy accounts or $500+ plans), turn it on (`boat ai proxy on`) so real keys never sit on VMs. **Never turn it off once enabled.**
   - On the free trial or $20 plan, the proxy is unavailable: give Boat a **separate Anthropic API key with a monthly spending cap** set in the Anthropic console rather than your main account, and restrict repos via `T3BOAT_ALLOWED_OWNERS` (Step 7).
6. Check the default Boat environment name and update `"boatEnv"` in `~/.config/t3-workflow/local.json`:
   ```bash
   boat env list
   ```

---

### Step 6: Boat API Key → macOS Keychain *(Human `LOOK-AWAY`)*

Read `boatKeychainService` from `~/.config/t3-workflow/local.json` (default `boat-t3boat`). Ask the human to run these commands **personally in their own Terminal** (`LOOK-AWAY`):

```bash
SVC="$(/opt/homebrew/bin/node -e 'console.log(JSON.parse(require("fs").readFileSync(process.env.HOME+"/.config/t3-workflow/local.json","utf8")).boatKeychainService)')"
boat api-key create t3boat --preset ci --ttl 365d
# Boat prints the key ONCE. Copy it without pasting into chat.

security add-generic-password -U -a "$USER" -s "$SVC" -w
# Paste the key twice at the hidden prompt, then press Cmd+K to clear scrollback.
```

Clear clipboard and verify presence without printing the key:

```bash
pbcopy < /dev/null
SVC="$(/opt/homebrew/bin/node -e 'console.log(JSON.parse(require("fs").readFileSync(process.env.HOME+"/.config/t3-workflow/local.json","utf8")).boatKeychainService)')"
security find-generic-password -s "$SVC" >/dev/null && echo "stored"
```

Record today's `YYYY-MM-DD` date as `"boatKeyIssuedAt"` in `~/.config/t3-workflow/local.json`.

---

### Step 7: Install `t3boat` (Pinned SHA), Launcher, Doctor & T3 MCP Registration

**7a. Clone and test `t3boat` at the pinned SHA**

Read `repos.t3boat.sha` from `~/t3-workflow/repos/t3-boat-kit/versions.json` and check out that exact 40-char commit SHA:

```bash
T3BOAT_SHA="$(/opt/homebrew/bin/node -e 'console.log(JSON.parse(require("fs").readFileSync(process.env.HOME+"/t3-workflow/repos/t3-boat-kit/versions.json","utf8")).repos.t3boat.sha)')"
git clone https://github.com/natedog23z/t3boat.git ~/t3-workflow/repos/t3boat
cd ~/t3-workflow/repos/t3boat
git checkout --detach "$T3BOAT_SHA"
PATH="/opt/homebrew/bin:$PATH" npm ci
PATH="/opt/homebrew/bin:$PATH" npm test       # Mock Boat API only; zero spend
```

**7b. Create the launcher script (`~/t3boat-run/run-mcp.sh`)**

Create `~/t3boat-run/run-mcp.sh` reading `boatKeychainService` from `~/.config/t3-workflow/local.json`. Replace `<GITHUB_USER>` with the verified GitHub owner (comma-separate additional allowed owners if needed). If `"boatTrial": true`, uncomment the three `T3BOAT_STARTS_PER_*` lines; leave them commented out on paid plans:

```bash
mkdir -p ~/t3boat-run/state
cat > ~/t3boat-run/run-mcp.sh <<'EOF'
#!/bin/sh
# t3boat launcher: reads Boat API key from macOS Keychain at start; never prints it.
SVC="$(/opt/homebrew/bin/node -e 'console.log(JSON.parse(require("fs").readFileSync(process.env.HOME+"/.config/t3-workflow/local.json","utf8")).boatKeychainService)')" || exit 1
BOAT_API_KEY="$(security find-generic-password -s "$SVC" -w)" || { echo "keychain read failed" >&2; exit 1; }
export BOAT_API_KEY
export T3BOAT_STATE_DIR="$HOME/t3boat-run/state"
export T3BOAT_ALLOWED_OWNERS="<GITHUB_USER>"
export T3BOAT_MAX_SIZE=small
export T3BOAT_TTL_HARD_CEILING_MINUTES=120
# Uncomment these three lines ONLY while on the Boat free trial:
# export T3BOAT_STARTS_PER_MINUTE=5
# export T3BOAT_STARTS_PER_HOUR=25
# export T3BOAT_STARTS_PER_DAY=75
exec /opt/homebrew/bin/node "$HOME/t3-workflow/repos/t3boat/bin/t3boat.mjs" "$@"
EOF
chmod +x ~/t3boat-run/run-mcp.sh
```

**7c. Run the health check**

```bash
~/t3boat-run/run-mcp.sh doctor
```

A scoped `--preset ci` key produces one expected warning (`aiProxy: unknown` due to `403` on `/ai-proxy`); every other check must pass with `ok: true`. Fix any failure before continuing.

**7d. Register `t3boat` centrally in T3 Code** *(verified for both Claude and Neon)*

- **Option A (T3 UI):** In T3 Code, open **Settings → Tools** (MCP servers), click Add, name it `t3boat`, set command to `$HOME/t3boat-run/run-mcp.sh` (expanded full path), empty args, and enable it.
- **Option B (1-line T3 thread prompt):** In any Full-access T3 thread, paste:
  > Call `t3_mcp_server_update` to add MCP server `t3boat` with command `<expanded $HOME>/t3boat-run/run-mcp.sh`, `args: []`, `enabled: true`.
- *(Per-provider fallback only if central registration is unavailable: run `claude mcp add t3boat --scope user -- "$HOME/t3boat-run/run-mcp.sh"` for Claude, or merge `"t3boat": { "command": "<expanded $HOME>/t3boat-run/run-mcp.sh", "args": [] }` into `~/.gemini/config/mcp_config.json` for Antigravity after backing up the file. Never register `t3boat` in both places at once.)*

---

### Step 8: Smoke Test *(Ask Explicit "Yes" First — Rents 1 `small` VM)*

1. Attach one small test repository owned by `<GITHUB_USER>` to the Boat environment (and confirm Boat's GitHub App can see it):
   ```bash
   boat env add-repo <boatEnv> <GITHUB_USER>/<test-repo>
   boat env info <boatEnv>
   ```
2. Ask the human for explicit approval to rent one `small` VM for a few minutes. Once approved, start a new **Full access** thread in T3 Code on `<test-repo>` and paste:
   > Read `~/t3-workflow/repos/t3-boat-kit/skills/boat-project-lead/SKILL.md`. Smoke test only: run `boat_doctor`, then `boat_sandbox_create` for this repo (size `small`). Call `orchestrator_capabilities` with that `environmentId` and pick a Claude model the VM offers. Delegate one task to the VM with `delegate_task`, naming `target = { environmentId, projectId, driverKind: "claudeAgent", model: <that Claude model> }`: "print `git rev-parse HEAD` and say DONE". End your turn and wait to be woken. When woken, report the HEAD, call `boat_sandbox_destroy`, and confirm `boat_sandbox_list` is empty.
3. Pass criteria: VM boots, child runs, parent wakes automatically without polling, `HEAD` matches the repo, and `boat_sandbox_list` returns zero sandboxes.
4. **Optional ($100+ Boat plans only; skip on free trial and $20 plan):** Ask first before baking a reusable base snapshot (`~/t3boat-run/run-mcp.sh bake --repo none`) to cut 1–4 minutes off future VM boots.

---

### Step 9: Grok Bot Webhook Routine & `t3-relay` Doorbell *(Minimum Setup: Chief-of-Staff Fallback)*

Start with a single chief-of-staff bot catching all projects via `default`. You can add dedicated per-project manager bots in Step 11c.

**9a. Create the webhook routine in Grok Bot first**
Ask the human to tell their chief-of-staff Grok Bot:
> Create a webhook routine using the exact prompt at `https://raw.githubusercontent.com/natedog23z/t3-boat-kit/<40-char-sha>/grokbot/relay-routine.md` (Chief-of-staff fallback mode).

Grok Bot creates the routine and displays its **webhook URL** and **webhook secret** in the routine's sidebar. Keep that sidebar open for Step 9d (`LOOK-AWAY`).

**9b. Clone and test `t3-relay` at the pinned SHA**
```bash
T3RELAY_SHA="$(/opt/homebrew/bin/node -e 'console.log(JSON.parse(require("fs").readFileSync(process.env.HOME+"/t3-workflow/repos/t3-boat-kit/versions.json","utf8")).repos.t3Relay.sha)')"
git clone https://github.com/natedog23z/t3-relay.git ~/t3-workflow/repos/t3-relay
cd ~/t3-workflow/repos/t3-relay
git checkout --detach "$T3RELAY_SHA"
bun install --frozen-lockfile
bun test                                       # Mock server only; no real secrets
```

**9c. Mint the read-only T3 MCP token into `0600` `.env` (never printed)**
```bash
cd ~/t3-workflow/repos/t3-relay
cp .env.example .env && chmod 600 .env
T3_BIN="$(command -v t3 || echo "$HOME/.t3/bin/t3")"
TOK="$("$T3_BIN" auth session issue --subject mcp-client --scope orchestration:read --ttl 365d --label t3-relay --token-only)" \
  && { grep -v '^T3_MCP_TOKEN=' .env; printf 'T3_MCP_TOKEN=%s\n' "$TOK"; } > .env.tmp \
  && mv .env.tmp .env && chmod 600 .env && unset TOK
grep -q '^T3_MCP_TOKEN=.' .env && echo "T3 token set"
```
Record today's `YYYY-MM-DD` date as `"t3TokenIssuedAt"` in `~/.config/t3-workflow/local.json`. Leave `GROKBOT_WEBHOOK_URL` and `GROKBOT_WEBHOOK_SECRET` unset in `.env` (`routes.json` + Keychain replace them).

**9d. Store the Grok Bot webhook secret in Keychain & initialize `routes.json` (`LOOK-AWAY`)**
Ask the human to run this in their own Terminal, replacing `<WEBHOOK_URL>` with the URL from Grok Bot's sidebar and `<bot-name>` with their chosen short name (e.g., `chief`), then pasting the secret from Grok Bot's sidebar at the hidden prompt:
```bash
cd ~/t3-workflow/repos/t3-relay && ./scripts/add-target.sh <bot-name> '<WEBHOOK_URL>' t3-relay-<bot-name> && pbcopy < /dev/null
```
Remind the human to press `Cmd+K` once it prints `Stored secret in Keychain service: t3-relay-<bot-name>`. `add-target.sh` initializes `~/.config/t3-relay/routes.json` (`0600`, zero secrets) automatically with `<bot-name>` as `"default"`. Verify Keychain presence without printing:
```bash
security find-generic-password -s t3-relay-<bot-name> >/dev/null && echo "relay keychain ok"
```

**9e. Dry-run and install the LaunchAgent**
1. Run `cd ~/t3-workflow/repos/t3-relay && bun run dry-run`, send a short message in any T3 thread to confirm events stream, then press `Ctrl-C`.
2. Install the parameterized LaunchAgent (refuses to double-install if another `t3-relay` LaunchAgent is already loaded):
   ```bash
   cd ~/t3-workflow/repos/t3-relay
   ./scripts/install-launchagent.sh com.t3workflow.t3-relay
   launchctl print "gui/$(id -u)/com.t3workflow.t3-relay" | grep -E "state ="
   ```
3. Finish a short T3 thread and verify a signed POST delivered cleanly (`"status":200`, zero dead letters):
   ```bash
   grep '"forwarded event"' ~/Library/Logs/t3-relay.log | tail -3
   ls ~/.local/state/t3-relay/dead-letter.*.ndjson 2>/dev/null || echo "no dead letters"
   ```

---

### Step 10: Connect Grok Bot → T3 Code *(T3 Connect + OAuth, Human `LOOK-AWAY`)*

1. Confirm zero active T3 threads across all projects before toggling T3 Connect (enabling Connect may restart T3): check in the T3 Code sidebar, or if running inside a T3 thread call `t3_thread_list` with `{ allProjects: true, statuses: ["preparing", "queued", "starting", "running", "waiting"], includeSubagents: true }`.
2. In T3 Code (**Settings → Sharing & access**), human turns on **T3 Connect** and leaves **per-device approval ON**.
3. In Grok Bot, human adds/authorizes the custom **T3** MCP connector pointing at `app.t3.codes` and completes the OAuth sign-in (`LOOK-AWAY`).
   > **Plain scope disclosure:** T3's current OAuth grant includes `settings:write` and `source-control:write` alongside `orchestration:read` and `orchestration:operate` (meaning the cloud bot can launch threads and perform repository actions on your Mac). If the consent screen offers a narrower orchestration-only scope, select it. OAuth sessions last **30 days** and can be revoked anytime in T3 Code under **Settings → Sharing & access**.
4. Record today's `YYYY-MM-DD` date as `"t3ConnectGrantedAt"` in `~/.config/t3-workflow/local.json`.
5. Give the chief-of-staff Grok Bot these non-secret preferences to save in its memory:
   - Role: **Chief-of-staff fallback mode**
   - Mac playbook path: `~/t3-workflow/repos/t3-boat-kit/skills/boat-project-lead/SKILL.md`
   - Owner time zone (for example `America/Chicago`)
   - List of main T3 project IDs and repo names (Grok Bot can read them directly using its newly connected `t3_project_list` MCP tool)
6. **Verify launch (not just read):** Ask Grok Bot to launch one tiny, non-destructive read-only thread in T3 Code (for example: *"Run `git rev-parse --short HEAD` and reply with the SHA only; edit nothing"*) and confirm the thread starts and completes.

---

### Step 11: Sync Grok Bot Skills, Optional Weekly Update Check & Optional Manager Bots

**11a. Sync shared skills on your chief-of-staff Grok Bot**
Send this one-line prompt to your chief-of-staff Grok Bot (using the exact 40-char commit SHA from Step 3):
> Follow `GROKBOT_SYNC.md` from `natedog23z/t3-boat-kit` commit `<40-char-sha>`.

Approve the diff summary so Grok Bot imports `cloud-epic-workflow`, `cloud-epic-quirks`, and `local-epic-workflow`, verifies its relay routine matches `grokbot/relay-routine.md`, and records the installed release tag and 40-char SHA.

**11b. Optional (recommended): Weekly read-only update-check routine**
Ask your chief-of-staff Grok Bot:
> Create a weekly scheduled routine using the exact prompt at `https://raw.githubusercontent.com/natedog23z/t3-boat-kit/<40-char-sha>/grokbot/update-check-routine.md`.

It runs read-only once a week, stays silent when you are up to date, and messages you a plain-English summary plus the exact `UPDATE.md` paste prompt whenever a new `t3-boat-kit` release tag ships. It never applies updates itself.

**11c. Optional (recommended for active repos): Add a per-project manager bot**
Recommended topology: **one manager bot per main project/repo, plus your chief-of-staff bot as fallback** for unmatched projects and scratch threads. Repeat these steps for any main repo:

1. Create a new Grok Bot using `~/t3-workflow/repos/t3-boat-kit/grokbot/manager-bot.md`, filling in its repo name, T3 `projectId`, and merge/deploy ceiling.
2. Connect the T3 MCP connector on that bot, sync shared skills via `GROKBOT_SYNC.md` at `<40-char-sha>`, and tell it to create its own webhook routine from `grokbot/relay-routine.md` (**Manager bot mode** for its `projectId`).
3. Under `LOOK-AWAY`, run in your own Terminal using the new routine's sidebar URL and secret:
   ```bash
   cd ~/t3-workflow/repos/t3-relay && ./scripts/add-target.sh <manager> '<MANAGER_WEBHOOK_URL>' t3-relay-<manager> && pbcopy < /dev/null
   ```
   Press `Cmd+K` afterward.
4. Route that project in `~/.config/t3-relay/routes.json`: start with dual delivery `"<projectId>": ["<chief>", "<manager>"]`, restart the relay (`launchctl kickstart -k gui/$(id -u)/com.t3workflow.t3-relay`), verify delivery in `~/Library/Logs/t3-relay.log`, then switch the route to `["<manager>"]` and restart again.
5. Tell your chief-of-staff bot that `<projectId>` is now owned by `<manager>` so the chief skips events for that project.

---

## Part 3: Running a Real Feature & Final Checklist

### Starting an Epic

Ask your project's manager bot (or chief-of-staff fallback) to start a feature, or paste directly into a new **Full access** T3 Code thread in the project folder:

> Read `~/t3-workflow/repos/t3-boat-kit/skills/boat-project-lead/SKILL.md` and follow it. Epic: **\<what to build\>**. Repo: `<owner>/<repo>`. Merge rule: **\<"stop and ask before merging" OR your explicit merge authorization\>**. Max QA rounds: 3. Spending: `small` VMs only; ask before anything else.

Remember: repo `AGENTS.md` and manager-bot merge policies act strictly as **ceilings**, and a bot may pass merge permission only when you explicitly granted it in that conversation (quoting your grant).

### Final Checklist (Agent Fills In Honestly)

- [ ] Step 1: macOS, Xcode CLT, Homebrew, `/opt/homebrew/bin/node` ≥ 23.6, `gh`, `git`, `bun` ≥ 1.1.0
- [ ] Step 2: `gh auth status` shows exactly one active account (the human's)
- [ ] Step 3: `~/t3-workflow/repos/t3-boat-kit` checked out at pinned 40-char SHA; `~/.config/t3-workflow/local.json` (`0600`) written
- [ ] Step 4: T3 Code ≥ 0.1.14, Linked environments ON, Claude provider working (+ optional Antigravity/Neon)
- [ ] Step 5: Boat account, `boat onboard`, GitHub App connected, AI login configured (proxy or spending-capped API key)
- [ ] Step 6: Boat CI API key stored in Keychain (`boatKeychainService`), never shown; `boatKeyIssuedAt` recorded
- [ ] Step 7: `t3boat` at pinned SHA, `npm test` passing, `~/t3boat-run/run-mcp.sh doctor` OK, registered centrally in T3 Code
- [ ] Step 8: `boat env add-repo` verified, smoke test passed with auto-wake + exact HEAD, VM destroyed (`boat_sandbox_list` empty)
- [ ] Step 9: Chief-of-staff webhook routine created, `t3-relay` at pinned SHA (`bun test` passing), `.env` (`0600`) has T3 token, Keychain secret stored, `com.t3workflow.t3-relay` running with `status: 200` and zero dead letters
- [ ] Step 10: T3 Connect enabled (per-device approval ON), Grok Bot T3 connector authorized with scope disclosed, `t3ConnectGrantedAt` recorded, test thread launch succeeded
- [ ] Step 11: Shared skills synced via `GROKBOT_SYNC.md` at pinned SHA (+ optional weekly update-check routine & optional per-project manager bots)
