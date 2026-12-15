# Director Mode Repo Setup Runbook

Agent-runnable guide for enrolling a repository in **Director Mode + Persistent SWARM (`run-swarm` v4, `skill-rev: 16`)** on a Mac that already completed [SETUP.md](./SETUP.md).

Paste this into **Claude Code** or **Codex** on your always-on Mac:

> Read `https://github.com/natedog23z/t3-boat-kit/blob/main/DIRECTOR-SETUP.md` and set up `<owner>/<repo>` for Director Mode on my Mac. Stop and tell me in one clear line whenever a step needs me, and follow every LOOK-AWAY secret rule.

---

## Agent Rules (Follow Without Exception)

1. **Strict `LOOK-AWAY` secret protocol:** Never print, log, echo, or ask the human to paste any secret, token, routine fire URL, or Boat env variable into chat. Hand the human the exact Terminal command for hidden prompts and include `&& pbcopy < /dev/null`.
2. **No unapproved spend or shared-env mutations:** Never rent a Boat VM, start a workflow wave, or run `boat env add-repo` without the human's explicit confirmation.
3. **Back up before editing:** Back up `~/.config/t3-relay/routes.json` before modifying it. Never overwrite unrelated routes or projects.
4. **Stop clearly on human-only steps:** Sign-ins, GitHub App repository grants, Claude.ai connector/routine clicks, and secret prompts belong to the human. Stop and state in one clear line what to click or run.

---

## Step 0: Sync Kit (`>= v2026.12.10`) and Check Host Readiness

Confirm the Mac has `run-swarm` v4 and `save-queue` v2 installed and no active Boat sandboxes or T3 workflow runs:

```bash
/opt/homebrew/bin/node ~/t3-workflow/repos/t3-boat-kit/scripts/sync.mjs --channel stable --all
```

Verify `result: ok` and confirm `workflows/manifest.json` reports `run-swarm` v4 and `claude/skill/SKILL.md` reports `skill-rev: 16` (or newer). If a run is active, wait until idle before continuing.

---

## Step 1: Confirm Trunk, Deployment Goal & Cadence *(Ask Human First)*

Before editing the target repository, confirm these three choices with the human in one concise message:

1. **Trunk & deployment goal:**
   - **(a) Staging/playtest trunk (recommended for web apps & games):** Set a branch such as `swarm-trunk` as the repo's GitHub default branch so a host (e.g., Vercel) auto-deploys a live **Preview URL** after every landed wave while keeping `deploy-on-merge: no` honest and Production untouched. Ask for the Preview URL if already configured so Claude can include it in every wave debrief.
   - **(b) Private R&D repo on `main`:** `main` is the default trunk with `deploy-on-merge: no` (no auto-deploy; test locally or deploy manually).
2. **Director cadence default:** `continuous` (default — runs approved wave slots back-to-back until done or stopped) vs. `pause-each` (pauses after each landed wave for human playtest/feedback before starting the next slot).
3. **Persistent Mode eligibility:** Whether to allow `workerPreset: "persistent"` (Codex `gpt-6.3-astra` with `reasoningEffort: "persistent"`, 1 worker per wave, paired with a non-Codex `qaModel` such as `gemini-4-neon` or `claude-opus-5-5`).

---

## Step 2: Enroll the Target Repository (On Its Default Trunk)

Ensure the target repo is cloned locally, clean, and checked out on its chosen default trunk (`<trunk>`).

### 2a. `AGENTS.md` (`## Merge rules` last, no code fence)

Add or update `AGENTS.md` on `<trunk>` so `## Merge rules` is the final section with one `- key: value` per line:

```markdown
## Merge rules
- who: swarm
- conditions: deterministic refinery gate + wave bookend QA (atomic trunk push)
- deploy-on-merge: no
- docs-only-qa-exemption: none
- verify: npm ci --prefer-offline --no-audit --silent && npm run check && npm run build
- verify-location: local
```

- Replace `verify:` with the repo's exact fast, self-contained check + build command.
- Keep `verify-location: local` only for trusted greenfield repos where `verify:` works in a fresh detached worktree with **no `node_modules/`** and no `prepare:` step. For untrusted repos or open-source forks, omit `verify-location` (defaults to `boat`) and add `prepare:` if needed.
- If the repo uses TypeScript, verify `tsconfig.json` sets `"forceConsistentCasingInFileNames": true`.

### 2b. Pin a Short Campaign Brief (`CAMPAIGN.md`)

Create a concise (~200–350 word) brief file in the repo (for example `CAMPAIGN.md`, or `games/<slug>/CAMPAIGN.md` in a multi-project lab repo) covering:

- **North Star:** The concrete experience we want to build.
- **Target user / player:** Who will use or play it, what delights them, and what frustrates them.
- **What makes a change worthwhile:** The 2–3 highest-leverage quality pillars (responsiveness, readability, feel, reliability).
- **Keep simple & out of bounds:** Exact folder boundaries, forbidden additions (no extra dependencies, accounts, backends, or settings bloat), and when the Director should finish early.

### 2c. Verify Baseline & Push

Run the exact `verify:` command from `AGENTS.md` locally (confirm exit 0), commit `AGENTS.md` and `CAMPAIGN.md` to `<trunk>`, push to `origin/<trunk>`, and record the exact 40-character commit SHA (`<BRIEF_SHA>`):

```bash
git rev-parse HEAD
```

---

## Step 3: Register in T3 Code & Attach to Boat (`base`)

1. **Register the repo in T3 Code** (if not already registered):
   ```bash
   t3 project add /path/to/<repo>
   ```
   Read the resulting `<T3_PROJECT_ID>` via `t3_project_list` (never guess it).

2. **Check Boat environment (`base`) without printing secrets:**
   `run-swarm` creates VMs through the `t3boat` CLI, which always clones from the account's default Boat environment (`base`, unless `T3_SWARM_BOAT_ENV` overrides it). Check whether `<owner>/<repo>` is already listed on exact `baseBranch: "<trunk>"`:
   ```bash
   boat env info base --json | node -e 'const d = JSON.parse(require("fs").readFileSync(0,"utf8")); console.log((d.environment?.selectedRepositories ?? []).map(r => `${r.fullName}@${r.baseBranch}`));'
   ```
   - If `<owner>/<repo>@<trunk>` is missing, ask the human to confirm Boat's GitHub App has access to `<owner>/<repo>` and get explicit confirmation before running:
     ```bash
     boat env add-repo base <owner>/<repo> --branch <trunk>
     ```
   - *(Note: `add-repo` mints a new `base` env version; if `<owner>/<repo>` is already attached on a different branch, stop and warn the human before changing it.)*

3. **If using `workerPreset: "persistent"`:** Confirm the human's Boat Codex login has access to `gpt-6.3-astra` Persistent. Remember `run-swarm` v4 preflight enforces `maxWorkers: 1` and an explicit non-Codex `qaModel` (such as `gemini-4-neon` or `claude-opus-5-5`) on every Persistent wave before renting any VM.

---

## Step 4: Create the Claude Project & Opus Director Routine *(Human / `LOOK-AWAY`)*

Guide the human in Claude.ai (or assist carefully where safe, pausing for any login/token `LOOK-AWAY` step):

1. Create a new Claude Project named `<PROJECT_NAME>` and turn **Project Coordinator ON**.
2. Enable connectors:
   - **GitHub** (access to `<owner>/<repo>`)
   - **T3 Connect** (pointed at the always-on Mac; permissions per [SETUP.md](./SETUP.md) Pillar 3b: read-only + `Read a T3 thread` + `Workflow runs` + `T3 pending request` on Always allow; `Interrupt` / `Force stop` / `Merge pull request` on Needs approval or blocked)
   - **`t3-kit-mcp`** at `https://t3-kit-mcp.vercel.app/mcp` (all 5 read-only tools on Always allow; serves `skill-rev: 16` on `stable`)
3. Paste the **Slim MCP Bootstrap** from [claude/project-instructions.md](./claude/project-instructions.md) into Project Instructions, filling in `<PROJECT_NAME>`, `<owner>/<repo>`, `<TIMEZONE>`, `<T3_PROJECT_ID>`, and `<MANAGER_ID>` (`claude`).
4. **Inside a thread of that project**, create an **API-triggered routine** using the `## Manager routine` block from [claude/routine-prompt.md](./claude/routine-prompt.md). **Pin this routine to Opus** (not Sonnet) so Director wave-selection decisions have strong creative and architectural judgment.
5. Keep the routine's **fire URL** and **one-time token** page open for Step 5 (`LOOK-AWAY` — never paste either into chat).

---

## Step 5: Wire `t3-relay` & Optional `t3-board` Tab *(Human / `LOOK-AWAY`)*

1. **Human runs in their own Terminal** (`LOOK-AWAY`, replacing `<repo-slug>` and `<FIRE_URL>`, then pasting the one-time token at the hidden prompt):
   ```bash
   cd ~/t3-workflow/repos/t3-relay && ./scripts/add-target.sh --adapter claude-routine --filter workflow claude-<repo-slug> '<FIRE_URL>' t3-relay-claude-<repo-slug> && pbcopy < /dev/null
   ```
2. **Route the project in `~/.config/t3-relay/routes.json`:**
   - Back up `~/.config/t3-relay/routes.json` first (`cp ~/.config/t3-relay/routes.json ~/.config/t3-relay/routes.json.bak`).
   - Add a route mapping `<T3_PROJECT_ID>` to both `claude-<repo-slug>` and the existing `t3-board` target (never print secrets or unrelated routes).
   - Restart `t3-relay` and confirm it is running cleanly.
3. **Optional `t3-board` channel tab:** Give the human the exact entry to add to `T3_BOARD_PROJECT_MAP` in Vercel:
   ```text
   <T3_PROJECT_ID>=<repo-slug>
   ```

---

## Step 6: $0 Readiness Check & First Director Launch Prompt

Verify all four checks (zero Boat VMs rented):
- [ ] `run-swarm` v4 and `save-queue` v2 installed in `~/.t3/workflows/`
- [ ] `<owner>/<repo>@<trunk>` attached in Boat `base` env; `AGENTS.md` and `CAMPAIGN.md` pushed at `<BRIEF_SHA>`
- [ ] `t3-relay` running and routing `<T3_PROJECT_ID>` to `claude-<repo-slug>` + board
- [ ] Zero live Boat sandboxes

Then output this **filled-in Starter Launch Prompt** for the human to paste into their new Claude Project:

```text
Propose my first Director Mode campaign for <PROJECT_NAME> using SWARM v4.

Load t3-claude-manager from t3-kit-mcp and confirm skill-rev 16 or newer.

Repository: <owner>/<repo>
T3 project: <T3_PROJECT_ID>
Manager: claude
Trunk: <trunk>
Campaign ID: <campaign-slug>
Brief: <path/to/CAMPAIGN.md>
Brief SHA: <BRIEF_SHA>
Preview URL: <PREVIEW_URL_OR_NONE>

Read the pinned brief and live AGENTS.md. Check GitHub, Workflow runs, and queue state. If queue.json does not exist on t3-state yet, initialize an empty queue with manager "claude" through save-queue v2 using expectedQueueBlobSha: null (or confirm first if you prefer). Never overwrite existing state.

Propose a Director Launch Card with these boundaries:
- mode: swarm
- scope: director
- cadence: <continuous | pause-each>
- Exactly three authorized empty wave slots: <slug>-01, <slug>-02, <slug>-03.
- Scope boundaries: <EXACT_ALLOWED_DIRS_AND_NON_GOALS>.
- Wave 1 (parallel workers, maxWorkers: 3): establish the core experience with a real browser/runtime verification criterion.
- Wave 2 (Astra 6.3 Persistent: workerPreset: "persistent", maxWorkers: 1): deep coupled feel/polish pass driven by Wave 1's playtest debrief.
- Wave 3: Director's choice (parallel wave, Persistent wave, or finish early) based on Wave 2's playtest debrief and any steering I drop in.
- allowPersistent: <true | false>
- QA: <gemini-4-neon | claude-opus-5-5> (non-Codex) on every wave.
- vmSize: small
- maxVmMinutes: 120 per wave (360 max cumulative)
- maxVmCreates: 6 per wave
- maxStages: 4 per wave
- Propose an explicit campaign deadline in <TIMEZONE>.
- Stop immediately on the first blocked wave (no auto-retries or pivots around blocks).

Materialize only slot 1 now. Wait for my explicit "Launch" before starting any wave or Boat VM.
```

Remind the human: once launched, they can drop a 1-sentence steering note into the Claude Project chat anytime—Claude immediately persists it to `t3-state` via `save-queue` v2 and folds it into the next uncommitted wave.
