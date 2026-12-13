# Start Here (First-Time Setup)

Welcome! This 2-minute guide gets the **Claude Projects → T3 Code Workflows → Boat.dev** workflow running on your Mac, with **Vercel Board (`t3-board`)** as your phone dashboard and **`t3-kit-mcp`** keeping Claude's skills current.

**Estimated time:** ~45–60 minutes total (about 25–30 min for Mac tools, T3 Code, Boat and `t3boat`; 10–15 min for Claude Projects, `t3-kit-mcp`, `t3-relay` and `t3-board`; 10–15 min for the 4-rung dry run).

---

## Prerequisites (Use Your Own Accounts)

- **A Mac that stays on**: an always-on Mac mini (recommended) or your primary Mac kept awake, with macOS admin access if Homebrew or Xcode tools are not installed yet. Overnight runs live here.
- **Claude Code or Codex** on that Mac to drive the setup runbook with you (Codex needs computer-use for app dialogs).
- Your own **GitHub** account.
- Your own **[boat.dev](https://boat.dev)** account (free trial or paid plan; renting cloud VMs costs money and your agent asks before any spend). The kit assumes Boat's **$20 plan** and its limits: **100 concurrent sandboxes, 12 starts a minute, 60 an hour, 200 a day**. On a smaller plan (such as the free trial) expect more `blocked: capacity; retry-at <time>` waits.
- **Claude Max** (for Claude Projects, Project Coordinator and API-triggered scheduled routines).
- **AI providers signed in inside T3 Code**: **Claude + Antigravity** for the default `multi-model` profile (Neon plans and runs bookend review/QA; Opus 5.5 reviews the plan and builds). Prefer Codex for QA or have no Antigravity? Set `"modelProfile": "claude-codex"` (or `"claude-only"`) in `~/.config/t3-workflow/local.json`.
- A **Vercel** account (free Hobby works) to host your `t3-board` Mission Control PWA, and optionally your own `t3-kit-mcp`.
- **T3 Code ≥ 0.1.15** (installed during setup).

---

## Exact Order (3 Steps)

### 1. Run `SETUP.md` on your Mac (~30 min)

Clone or open this repo on the always-on Mac, start Claude Code (or Codex) there, and paste:

> Read `https://github.com/natedog23z/t3-boat-kit/blob/<RELEASE_TAG>/SETUP.md` and set this workflow up on my Mac. Stop and tell me in one clear line whenever a step needs me, and follow every LOOK-AWAY secret rule.

Use the latest release tag from [CHANGELOG.md](./CHANGELOG.md) (for example `v2026.12.4`). Your agent installs the tools, writes `~/.config/t3-workflow/local.json`, installs the `run-epic` and `save-queue` workflows with `scripts/sync.mjs`, and sets up Boat and `t3boat` (SETUP pillars 1–2).

### 2. Set up Claude Projects, `t3-kit-mcp` and Vercel Board (~15 min)

Your agent continues with SETUP pillars 3–5 and hands you a short click checklist for Claude.ai:
- Add the **T3 Connect** connector (one per always-on T3 host) and the **`t3-kit-mcp`** connector, and set their tool permissions.
- Create the **Chief of Staff** project and your first **per-repo manager project**, plus its API-triggered scheduled routine (pinned to **Sonnet**).
- Wire `t3-relay` to the routine and to your **`t3-board`** deployment, then add the board to your phone's Home Screen.

### 3. Run the 4-Rung Dry Run (~10–15 min)

SETUP pillar 6 climbs a staged ladder so nothing costs money until the last rung:
1. **$0** local health (`run-mcp.sh doctor`, workflows installed, `t3-relay` running, board `/api/health`).
2. **$0** Claude → `save-queue` writes a test `queue.json` to `t3-state` (zero PRs, zero CI).
3. **$0** `t3-relay` → Claude routine fire + a test card on the board.
4. **1 `small` VM, only after your explicit "yes"**: one tiny `run-epic` (`mode: "safe"`) on a test repo, from plan to Draft PR, QA, CI, VM destroyed and Claude waking with the PR card.

---

## Which Steps Need Your Hands (`LOOK-AWAY`)

Your agent does the terminal work. You step in for sign-ins, spending, OAuth grants and secrets (**never paste a key, token, fire URL or webhook secret into chat**; those go into hidden prompts in your own Terminal or browser):

- **Pillar 1:** Xcode Command Line Tools / Homebrew password; `gh auth login --web`; install T3 Code, sign in to T3 Connect during initial setup (or run `t3 connect`), enable **Settings → Labs → Workflows** (Linked environments is built-in on T3 Code `0.1.16+`; on `0.1.15`, also enable **Linked environments** in Labs), and sign in Claude and Antigravity (plus Codex if using `claude-codex`).
- **Pillar 2 (`LOOK-AWAY`):** choose your Boat plan, run `boat onboard`, install Boat's GitHub App, sign in AI (or enter a spending-capped Anthropic key), and paste the Boat CI API key into the hidden Keychain prompt.
- **Pillar 3 (`LOOK-AWAY`):** add the T3 Connect and `t3-kit-mcp` connectors in Claude.ai, approve the OAuth screen and set tool permissions.
- **Pillar 4 (`LOOK-AWAY`):** create the Claude Projects and scheduled routine, then paste the routine's fire URL and one-time token into `t3-relay`'s hidden prompt.
- **Pillar 5 (`LOOK-AWAY`):** `vercel login`, set the board's secret and passcode, and add the board to your Home Screen.
- **Pillar 6:** say an explicit **"yes"** before the single `small` VM in Rung 4.

---

## Pilot Feedback Checklist (Please Send Back)

After you finish (or when you hit a snag), send quick notes on these 5 points. **Never include API keys, tokens, fire URLs or webhook URLs.**

- [ ] **Where you got stuck or hesitated:** which pillar or rung, and what happened?
- [ ] **Unclear steps or prompts:** anything confusing, wordy, or missing a click (especially in the Claude.ai checklist)?
- [ ] **Errors seen:** exact non-secret error text or a redacted screenshot.
- [ ] **Time per section:** roughly how many minutes for (a) Mac + T3 + Boat, (b) Claude Projects + `t3-kit-mcp` + Board, and (c) the 4-rung dry run?
- [ ] **`LOOK-AWAY` / OAuth comfort:** did any secret handoff, connector permission or OAuth screen feel unclear or surprising?

*Already running the Grok Bot orchestrator? It still works: see [GROKBOT_SYNC.md](./GROKBOT_SYNC.md) and `grokbot/`. It is now the legacy, optional path.*
