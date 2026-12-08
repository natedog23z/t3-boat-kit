# Start Here (First-Time Setup)

Welcome! This short guide walks you through getting the **Grok Bot → T3 Code → Boat** workflow running on your Mac in three steps.

**Estimated time:** ~45–60 minutes total (about 25–35 min for Mac + T3 + Boat setup, 10–15 min for `t3-relay` + Grok Bot connection, and 10 min for Grok Bot sync + a tiny test epic).

---

## Prerequisites (Use Your Own Accounts)

Before you start, make sure you have:
- A Mac that can stay on (macOS with admin access if Homebrew or Xcode tools aren't installed yet).
- **Codex** (preferred, with computer-use enabled) or **Claude Code** on that Mac to run the setup runbook with you.
- Your own **GitHub** account.
- Your own **[boat.dev](https://boat.dev)** account (free trial or paid plan — renting cloud VMs costs money; your agent asks before spending). The kit assumes Boat's **$20 plan** and its limits: **100 concurrent sandboxes, 12 starts a minute, 60 an hour, 200 a day**. It does not check your plan; on a smaller plan (such as the free trial) expect more `blocked: capacity; retry-at <time>` waits.
- A **Claude** subscription or Anthropic API key for builders *(if using Boat's free trial or $20 plan without Boat's AI proxy, plan on a separate Anthropic API key with a monthly spending cap)*.
- Optional: **Google Antigravity** (Neon) if you want Neon as project lead/QA; Claude works fine for every role.
- Your own **Grok Bot** account (start with one chief-of-staff bot; you can add per-project manager bots later).

---

## Exact Order (3 Steps)

### 1. Run `SETUP.md` on your Mac (~35–45 min)

Open Codex (preferred) or Claude Code on the Mac where T3 Code runs and paste:

> Read `https://github.com/natedog23z/t3-boat-kit/blob/v2026.12.1/SETUP.md` and set this workflow up on my Mac. Stop and tell me in one clear line whenever a step needs me, and follow every LOOK-AWAY secret rule.

Your agent handles the installs, tests, and config files, and pauses whenever a step needs your hands. At Step 3 it prints the exact **40-character commit SHA** of `t3-boat-kit` — keep that SHA handy for Step 2 below.

### 2. Sync your Grok Bot (~5 min)

Once `SETUP.md` finishes, send this one line to your chief-of-staff Grok Bot (using the 40-char SHA from `SETUP.md` Step 3):

> Follow `GROKBOT_SYNC.md` from `natedog23z/t3-boat-kit` commit `<40-char-sha>`.

Review the short diff summary and approve it so Grok Bot imports the shared skills (`cloud-epic-workflow`, `cloud-epic-quirks`, `local-epic-workflow`), confirms its relay webhook routine matches `grokbot/relay-routine.md`, and records your installed version.

*(Optional but recommended during Step 11 of `SETUP.md`: also ask Grok Bot to create the weekly read-only update check from `grokbot/update-check-routine.md`, and add dedicated per-project manager bots later via `grokbot/manager-bot.md`.)*

### 3. Run one tiny test epic (~10 min)

Pick a small test repository you own (already added to Boat in `SETUP.md` Step 8) and ask your Grok Bot:

> Run a tiny test epic on `<your-github-user>/<test-repo>`: add one short note line to `README.md`. Merge rule: stop and ask before merging. Small VMs only.

Confirm the full loop works end to end:
1. Grok Bot launches a T3 Code parent thread on your Mac.
2. The parent rents one `small` Boat VM, a Claude builder opens a PR, CI runs, and fresh Mac QA checks the PR commit.
3. The parent destroys the Boat VM (`boat_sandbox_list` empty) and posts `ready-to-merge`.
4. `t3-relay` rings your Grok Bot's webhook routine, and Grok Bot pings you `READY TO MERGE`.

---

## Which Steps Need Your Hands

Your agent handles the terminal work; you only step in for sign-ins, spending decisions, and secrets (**never paste a secret key, token, or webhook secret into chat** — those happen under `LOOK-AWAY` in your own browser or Terminal):

- **Step 0 (Codex only):** Toggle Screen Recording & Accessibility in macOS Privacy & Security.
- **Step 1:** Click Install for Xcode Command Line Tools or type your Mac password if Homebrew isn't installed yet.
- **Step 2:** Sign in to GitHub (`gh auth login --web`).
- **Step 3:** Answer 3 quick questions (Boat trial vs paid, Neon optional?, default bot name).
- **Step 4:** Install/open T3 Code, sign in to your T3 account, turn on *Settings → Labs → Linked environments*, and sign in your AI provider(s).
- **Step 5 & 6 (`LOOK-AWAY`):** Create/choose your Boat plan, connect Boat's GitHub App, sign in AI (or enter a spending-capped Anthropic key), and paste your Boat CI API key into the hidden macOS Keychain prompt (`Cmd+K` afterward).
- **Step 8:** Say explicit "yes" before renting the 1 small smoke-test VM.
- **Step 9 (`LOOK-AWAY`):** Ask Grok Bot to create its relay webhook routine, then copy the sidebar URL + secret into `./scripts/add-target.sh` at the hidden prompt (`Cmd+K` afterward).
- **Step 10 (`LOOK-AWAY`):** Turn on T3 Connect (keeping per-device approval ON) and approve the Grok Bot → T3 OAuth connector screen after reviewing the scope notice.
- **Step 11:** Approve the `GROKBOT_SYNC.md` diff summary in Grok Bot.

---

## Pilot Feedback Checklist (Please Send Back)

After you finish (or if you hit a snag along the way), send back quick notes on these 5 points — **never include API keys, tokens, or webhook URLs**:

- [ ] **Where you got stuck or hesitated:** which step number and what happened?
- [ ] **Unclear steps or prompts:** anything confusing, wordy, or missing a click?
- [ ] **Errors seen:** exact non-secret error text or screenshot (redact any tokens/URLs).
- [ ] **Time per section:** roughly how many minutes for (a) Mac + T3 + Boat, (b) Relay + Grok Connect, and (c) Grok Sync + test epic?
- [ ] **`LOOK-AWAY` / OAuth comfort:** did any secret handoff or the T3 Connect OAuth screen feel unclear or surprise you?
