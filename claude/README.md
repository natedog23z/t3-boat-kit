# Claude orchestrator

Each Claude Project manages one repo. T3 Code on the always-on Mac runs the workflows, Boat supplies disposable VMs, and `t3-relay` wakes Claude and sends progress to [t3-board](https://github.com/natedog23z/t3-board). See [setup pillars 3–6](../SETUP.md) for initial setup, or [DIRECTOR-SETUP.md](../DIRECTOR-SETUP.md) to enroll a repo in opt-in Director Mode + Persistent SWARM.

The [manager skill](./skill/SKILL.md) governs launch, queue ownership, event dispatch, retries and recovery. Check the [workflow contracts](../workflows/manifest.json) for current inputs and outcomes. The [SWARM v1 design](../docs/archive/swarm-mode-spec-v1.md) is historical.

## Mission mode

For an owner-requested SWARM Mission, follow [the Mission runbook](../MISSION-SETUP.md) and manager skill revision 19. The coordinator prepares the card, submits it to `run-mission` and reports the result. T3 manages each wave. The owner’s Launch in Claude authorizes the exact card. Only the owner answers T3 control prompts, even if the connector can answer pending requests. Director and queue rules still apply to their own runs.

## Topology

- **Per repo** — Fill in the [bootstrap](./project-instructions.md), enable Project Coordinator and create a Sonnet [API-triggered routine](./routine-prompt.md) inside the project. Match the manager ID in [queue.json](../queue.json).
- **Relay** — In `routes.json`, route each T3 project to its `claude-routine` target with `filter: "workflow"` and to the board with `enrich: true`. Map board channels with `T3_BOARD_PROJECT_MAP`. Keep only the board and optional Chief of Staff in `default`.
- **Chief of Staff** — Use the watch-only variant for unrouted events and cross-repo questions. Schedule the Sonnet health check every six hours and at 07:00 local time for the daily summary and update check.

## Connectors and permissions

Enable GitHub, T3 Connect and [t3-kit-mcp](../mcp/README.md) on each project. The public read-only kit connector serves releases at `https://t3-kit-mcp.vercel.app/mcp` and live main at `?channel=main` (or self-host your own). Without it, follow the Standalone note in the bootstrap. See [UPDATE.md](../UPDATE.md) for local sync.

- **Always allow:** read-only tools, **`Read a T3 thread`**, **`Workflow runs`** (optionally **`Respond on pull request`**).
- On Mission hosts keep **`T3 pending request`** under human control. Other installations can keep the existing pending-request permissions.
- Keep **`Interrupt a T3 thread`** and **`Force stop a T3 thread`** (T3 Code `0.1.16+`) on **Needs approval**.
- **Needs approval (or blocked):** **`Merge pull request`**.
- One T3 Connect connector per always-on T3 host; with a Mac mini plus a laptop, point the single connector at the Mac mini ([SETUP.md](../SETUP.md) pillar 3).

## Verification checklist

Record each result with the date and the 40-char head SHA involved ([SETUP.md](../SETUP.md) pillar 6 has the full 4-rung ladder).

- [ ] **`save-queue` on `t3-state`:** Claude writes `queue.json` via `save-queue` without opening a PR, triggering CI or triggering a Vercel deploy.
- [ ] **YOLO end to end (`who: parent`):** `run-epic` plans, reviews, builds on Boat, runs QA, merges Epic 1 pinned to the exact SHA, and `workflow.run_ended` wakes Claude to update `t3-state` and launch Epic 2 unattended.
- [ ] **SAFE end to end (`who: owner-only`):** `run-epic` ends `ready-for-owner`, Claude posts the PR card (zero merge attempt), the owner merges on GitHub, and Claude's next fire updates `t3-state` and launches Epic 2.
- [ ] **SWARM end to end (`who: swarm`):** `run-swarm` lands a wave with one trunk push, `workflow.run_ended` (`landed`) wakes Claude to record `runId`, `qaSha`, `publishedSha`, `verifiedCriteria` and `compareUrl` and launch the next item; a stale `save-queue` write stops with `stale-queue-blob` and Claude rereads instead of resending.
- [ ] **Mission (opt-in):** Check a supervised launch, verify the approved card starts without another T3 launch prompt, verify no Claude routine advances a wave and reopen the parent report through T3 Connect. Record each landed SHA and the final independent QA evidence.
- [ ] **Watch-only:** while `manager` names another manager, Claude makes no `save-queue` call, workflow launch or GitHub comment.
- [ ] **Quota:** over at least one real epic, record total routine fires and the share of the 5-hour and weekly Max quota used (routine pinned to Sonnet).

For the optional supervised [Game Lab thread pilot](../THREAD-MISSION.md), use revision 22 and refresh the project bootstrap and routine together. Launch approves a `full-access` parent without per-command prompts. Supervision limits work to a candidate within the budget and deadline. Human review is required before publication. Never push to main or production. Choose one execution mode per Launch.
