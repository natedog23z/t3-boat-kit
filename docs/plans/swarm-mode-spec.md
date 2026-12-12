# SWARM Mode Specification (v2 — Post-Review)

> **Workflow v2 update** — The original design below describes workflow v1. The [manifest](../../workflows/manifest.json) governs v2. Claude freezes each requested outcome and the appropriate evidence method before launch. T3 plans consecutive stages of independent slices, reuses worker slots under a shared budget and verifies each candidate before continuing. Changes to tests inherited from earlier stages are guarded. Independent QA checks the entire request at the final SHA. Evidence gaps trigger another check. Implementation findings can trigger a corrective stage. A dropped slice, missing outcome or exhausted limit blocks publication. Only a fully verified wave can land. Legacy partial publication and single-stage limits below apply only to v1.

**Status:** Spec v2 (revised after independent engineering reviews by Astra 6.3 and Fable)  
**Target repo:** `t3-boat-kit` (+ companion slices in `t3boat`, `t3-relay`, `t3-board`)  
**Goal:** Add a third, high-velocity direct-to-trunk coding mode (**SWARM**) alongside **SAFE** and **YOLO** for solo greenfield projects and solo forks of large open-source repositories—eliminating PRs and blocking GitHub CI while preserving atomic trunk publication, deterministic verification, Claude Project outer-layer orchestration, and live `t3-board` visibility.

---

## 0. Major Changes From v1 → v2 (Review Synthesis)

Both Astra 6.3 and Fable validated the core architecture (isolated parallel workers + single-writer deterministic Refinery + zero PRs) and caught critical durability, security, and companion-contract gaps. Spec v2 incorporates every critical and major fix:

1. **Wave as the atomic transaction boundary:** Eliminated `pushCadence` and per-slice trunk pushes. Slices integrate onto a run-scoped candidate ref (`startSha → candidateSha`); trunk advances **once** via compare-and-swap (`publishedSha`) only after full verify + Wave Bookend QA both pass.
2. **Owner enrollment & immutable policy ceiling:** Removed agent-authored `AGENTS.md` / `verifyCommand`. Owner enrolls the repo once; on OSS forks `lab` is the fork's GitHub default branch (fixing both `AGENTS.md` authority and Boat's boot-ref rule). Refinery rejects any change to `## Merge rules` or protected paths.
3. **Split Git Controller vs. Verifier execution:** Mac mini runs pure git + deterministic policy guards; untrusted/fork/dep-changing verification runs on a Boat verifier VM (`boat_sandbox_exec`). Local Mac verification is an explicit opt-in for trusted greenfield repos with no dependency changes.
4. **Hard Electron/T3 fork QA isolation:** Preflight blocks local browser/Electron QA on forks of T3 Code unless isolated `T3CODE_HOME` (`--base-dir`), ports, and app ID are declared.
5. **v1 Simplifications for T3 durability & real `t3boat` contracts:**
   - Bounded parallel workers (`slices.length <= maxWorkers`) + deterministic integration order in v1 (durable streaming deferred to v1.1 after a T3 replay spike).
   - Fixed Boat size enum (`small | medium | large`, where `medium` = Boat 4 vCPU / 8 GB `default`), aligned with `t3boat`'s 24h parked GC and `sync.mjs` active-work gate; **deferred cross-wave VM pooling to v1.1**.
   - Split **`sync-upstream.ts`** into its own dedicated workflow (genuine two-parent merge onto green upstream CI SHA, never squash).
   - Cut `greenfield-spine` (use `run-epic` SAFE or owner enrollment for foundation) and cut the intra-wave text-conflict Arbiter (disjoint allowlists make intra-wave text conflicts an invariant violation; semantic failures bounce to the slice's worker).
   - Replaced fragile assertion-count fingerprinting with **Base-Test Replay** against the new candidate code.
6. **Hardened outer-layer & visibility contracts:** Added `expectedQueueBlobSha` CAS to `save-queue` v2, attempt-scoped idempotency keys, mutual exclusion between `run-epic` and `run-swarm` (`within` pool `limit: 1`), explicit `t3-board` outcome mappings, and step-snapshot-driven Wave Cards.

---

## 1. Mode Ladder & Graduation

| Stage | Mode | Workflow | Container | Verification | Writer to Trunk |
|---|---|---|---|---|---|
| **0→1 Greenfield / Solo OSS Fork** | **SWARM** | `run-swarm` (+ `sync-upstream`) | Ephemeral refs + candidate branch (zero PRs) | Worker scoped tests → Deterministic Refinery Gate → Wave Full Verify + Bookend QA | Single-writer Refinery CAS push (once per wave) |
| **1→10 Active App / Live Users** | **YOLO** | `run-epic` | GitHub PR per epic | Per-PR QA + blocking GitHub CI | `run-epic` pinned squash-merge |
| **10→100 Prod Critical / Team** | **SAFE** | `run-epic` | GitHub PR per epic | Per-PR QA + blocking GitHub CI + human review | Owner on GitHub |

**Graduation rule:** When a repo gains real users, enables `deploy-on-merge: yes`, or adds another human contributor, change `AGENTS.md` from `who: swarm` to `who: parent` (YOLO) or `who: owner-only` (SAFE).

**v1 Downgrade rule:** On a `who: swarm` repo, the owner can always tighten a risky item (auth, payments, foundation scaffold) to **`SAFE` (`run-epic` with `mode: "safe"`)**. *(Because `run-epic` v3 safely maps any `who` other than `parent` to `owner-only`, `SWARM → YOLO` is intentionally not offered in v1.)*

---

## 2. Two First-Class Use Cases & Owner Enrollment

SWARM never lets an agent authorize its own direct trunk pushes. Both topologies start with a **2-minute owner enrollment** committed directly by the owner:

### Use Case A: Greenfield Project From Zero (`topology: "greenfield"`)
- **Deployment / Trunk Goal (confirmed with owner before enrolling or first SWARM launch):**
  - **Direct on `main`:** SWARM publishes verified waves straight to `main` (zero GitHub clicks; hosts watching `main` auto-deploy straight to Production).
  - **Staging/playtest trunk (for example `swarm-trunk` set as GitHub default branch):** SWARM publishes verified waves to `swarm-trunk` for zero-click Preview deployments; Production stays on `main` until the owner merges one promotion PR.
- **Enrollment (owner-committed baseline on the chosen trunk):**
  1. Create repo + initial scaffold (or run foundation setup as a single `run-epic` SAFE PR so the owner reviews the skeleton).
  2. Commit `AGENTS.md` with `## Merge rules` (`who: swarm`, `deploy-on-merge: no`, `verify: <cmd>`, optional `affected-verify: <cmd>`), `tsconfig.json` (`forceConsistentCasingInFileNames: true`), and `queue.json` on `t3-state` (`manager: "claude"`).
  3. Register the repo in T3 Code and attach it to Boat on its trunk (`boat env add-repo <env> <owner>/<repo> --branch <trunk>`; on a shared env, prefer a dedicated one, see section 4, Preflight Guards).
- **Execution:** Waves run `run-swarm` targeting the chosen trunk (`main` or staging trunk), building disjoint feature slices in parallel and publishing atomically once per wave.

### Use Case B: Big Open-Source Repo Fork (`topology: "oss-fork"`, e.g., T3 Code)
- **Branch topology (resolves both policy authority and Boat boot-ref quirks):**
  - **`lab` is set as the fork's GitHub default branch.** It holds the fork's `AGENTS.md` (`who: swarm`), Boat pre-clones it cleanly on VM boot, and `run-epic` SAFE fallback targets `lab` instead of the mirror.
  - **`main` (the mirror branch) remains an untouched fast-forward mirror of `upstream/main`.** Only `sync-upstream` may fast-forward `main`.
- **Enrollment (owner-committed on `lab`):**
  1. Fork upstream, create branch `lab` from `main`, set `lab` as GitHub default branch.
  2. Commit `AGENTS.md` `## Merge rules` on `lab` including `upstream-repo: <owner/repo>`, `upstream-branch: main`, `mirror-branch: main`, `lab-dirs: src/lab/,packages/lab-*`, `verify: <cmd>`, and `affected-verify: <cmd>`.
  3. For forks of T3 Code / Electron apps running on the same Mac mini as the live control plane, also declare **`qa-isolation:`** (`T3CODE_HOME` / `--base-dir`, distinct ports, distinct app ID) so Wave QA can never corrupt `~/.t3` or hit Electron's single-instance lock.
- **Additive-First / Thin-Seam Rule:**
  - Wave plans place fork features inside `lab-dirs` connected to upstream files via minimal 1–5 line seams.
  - Slice allowlists forbid reformatting, renaming, or refactoring untouched upstream files.
  - Lab-specific dependencies live in lab-owned workspace packages rather than mutating upstream `package.json` files.
- **Upstream Sync:** Handled by the dedicated sibling workflow **`workflows/sync-upstream.ts`** (§6B), recommended every 2–4 days.

---

## 3. Policy Ceiling & Protected-Path Enforcement

`AGENTS.md` on `origin/<default>` remains the immutable ceiling (parsed strictly from the last section of `AGENTS.md`, updated in `scripts/preflight.mjs` alongside `run-swarm`):

```markdown
## Merge rules
- who: swarm
- conditions: deterministic refinery gate + wave bookend QA (atomic trunk push)
- deploy-on-merge: no
- docs-only-qa-exemption: none
- verify: pnpm run check
- affected-verify: pnpm turbo run typecheck test --filter=...[HEAD^]
- verify-location: boat
- prepare: pnpm install --frozen-lockfile
- upstream-repo: pingdotgg/t3code
- upstream-branch: main
- mirror-branch: main
- lab-dirs: src/lab/
- qa-isolation: T3CODE_HOME=/tmp/t3-lab-qa PORT=3999 APP_ID=dev.t3.lab
```
*(Greenfield repos omit the `upstream-*`, `mirror-branch`, `lab-dirs`, and `qa-isolation` keys and may set `verify-location: local`. `prepare:` is optional: an owner-pinned prep command (for example a frozen-lockfile install) that the Boat verifier runs in the clean checkout before `verify` / `affected-verify`; like `verify`, it comes only from `AGENTS.md` at `startSha`. Under `verify-location: local`, `verify:`, `affected-verify:` and any custom Base-Test Replay command (`baseTestCmd`) run on the Mac mini in a fresh detached worktree of the exact SHA with **no `node_modules/`** and no Boat-only `prepare:` step (that runs only on the Boat verifier VM, never on the credentials Mac), so each command must be self-contained, for example `npm ci --prefer-offline --no-audit --silent && npm test`. Never symlink or copy a `node_modules/` into the worktree.)*

**Hard Preflight & Refinery Invariants:**
1. **Strictness order:** `owner-only` > `manager-bot` > `parent` > `swarm`. Missing/malformed section → `owner-only`. Malformed includes more than one `## Merge rules` heading, a heading inside a code fence, an unknown key, a missing required key (`who`, `conditions`, `deploy-on-merge`), a line that is not `- key: value`, and a **repeated key**: the first value is kept and the section is invalid, so `who: owner-only` followed by `who: swarm` never authorizes SWARM (`scripts/preflight.mjs` warns `merge-rules-duplicate-key`).
2. **Zero prod auto-deploy:** `deploy-on-merge` MUST equal `no`, otherwise `run-swarm` stops immediately.
3. **Immutable policy & verification command:** `verify` and `affected-verify` come *exclusively* from `AGENTS.md` at `startSha` (never from workflow input or planner output). The Refinery rejects any candidate diff where the parsed `## Merge rules` block is not normalized-identical (LF line endings, trailing whitespace trimmed) to `startSha`.
4. **Protected paths:** Workers and stabilization fixes may NEVER modify `AGENTS.md`, `.github/**`, root toolchain/test/lint configs (`tsconfig*.json`, `vitest.config.*`, `eslint*`, `biome.json`), or `package.json` `scripts` unless the owner explicitly sets `allowProtectedPaths` on that single run.
5. **Mutual exclusion:** `run-epic`, `run-swarm` and `sync-upstream` acquire the same per-canonical-repo+trunk T3 `within` pool (`limit: 1`) so an epic and a wave can never race on the same repo/trunk. T3 releases `within` capacity while a run is paused, so a resumed run re-checks trunk and policy inside the lock: `run-epic` re-pins `origin/<base>` and `## Merge rules` in a `pin-base` step as soon as it holds the lock (tightening, never loosening, its merge mode) and re-reads `who:` right before a YOLO merge, stopping if the owner tightened it while the epic ran.
6. **Optional GitHub trunk ruleset:** Where the GitHub plan supports rulesets, restrict direct pushes on `<trunk>` to a Refinery-only deploy key / identity so workers' Boat GitHub tokens physically cannot push to `<trunk>` (even if prompted or bugged).

---

## 4. Compute, Isolation & VM Lifecycle (1 Mac mini + $20 Boat Plan)

### Clean Role Split
| Role | Host | Notes |
|---|---|---|
| **T3 Workflow Engine & State** | **Mac mini** | Deterministic `run-swarm.ts` / `sync-upstream.ts`, `T3.store`, `t3-relay`, `t3-board`. |
| **Wave Planner Agent** | **Mac mini** | 1 fast pass outputting disjoint slices + `testContractChanges` exemptions. |
| **Parallel Workers (2–4 slices)** | **Boat VMs (1 VM / slice)** | `small` (2 vCPU / 4 GB) for greenfield; **`medium`** (Boat `default`, 4 vCPU / 8 GB) for big forks. Solves `.git/index.lock`, port `3000`, DB collisions, and Linux case-sensitivity. |
| **Refinery Git Controller** | **Mac mini** | Standalone clone `~/t3-refinery/<owner>/<repo>/<runId>` (never shared across owners or runs). Pure git + deterministic diff/policy guards ONLY. |
| **Refinery Verifier (`verify-location`)** | **Boat VM (`boat`)** *(default for forks & dep changes)* or **Mac mini (`local`)** *(opt-in greenfield, no dep changes)* | Runs pinned `verify` on exact immutable `candidateSha` in a clean checkout with `CI=1` and bounded runner concurrency (`TURBO_CONCURRENCY=2`). Keeps untrusted/AI test code and `postinstall` off the credentials Mac. |
| **Wave Bookend QA** | **Mac mini (1 at a time, wave end)** | Clean checkout of immutable `candidateSha`. Uses isolated `qa-isolation` env for Electron/T3 forks. |

### Boat Contract Alignment & Budget Ceilings (v1)
- **Exact `t3boat` size mapping:** `small` (2 vCPU / 4 GB, $0.018/hr), `medium` (Boat `default`, 4 vCPU / 8 GB, $0.036/hr), `large` (8 vCPU / 16 GB, $0.072/hr). Preflight checks `T3BOAT_MAX_SIZE` before launch and stops fast with a clear setup fix if a fork requests `medium` while the launcher is capped at `small`.
- **v1 VM lifecycle (fresh per wave, park during QA, destroy on end):**
  - Cross-wave VM pooling is **deferred to v1.1** (avoids fighting `t3boat`'s 24h `T3BOAT_PARKED_GC_HOURS`, `sync.mjs`'s active-work gate, TTL-from-creation ceiling, and `git clean -fdx` cache wipes).
  - Within a wave: create up to `maxWorkers` VMs (`small` or `medium`) → **park** each VM after it pushes its slice ref (frees concurrency slot & pauses billing to $0/hr) → **resume** only if that slice needs a repair/stabilization pass (refreshing `environmentId` + `projectId` from `boat_sandbox_resume`!) → **destroy** all wave VMs in the workflow body before returning.
- **Crash-safe VM ownership & cleanup:**
  1. Write deterministic acquisition intent `{ slotId, ownerRunId, leaseGeneration, state: "creating" }` to `T3.store` **before** calling `boat_sandbox_create`.
  2. On replay after crash, reconcile against `boat list` by tag/name (`swarm-<runId>-<slotId>`) before creating another VM.
  3. Match `(ownerRunId, leaseGeneration)` before park, resume, or destroy.
  4. `onEnd` serves strictly as an idempotent fallback destroyer and **preserves failed deletion records** in `T3.store` for recovery (never silently deletes tracking records on error).
- **Explicit spend ceilings:** Every wave Launch Card freezes `maxWorkers` (default 3 greenfield / 2–3 big fork), `vmSize`, `maxVmCreates` (e.g. 6), and `maxVmMinutes` (e.g. 180) so spend is explicitly bounded rather than relying on concurrency alone.


### Preflight Guards (pilot hardening)
Both `run-swarm` and `sync-upstream` run these before any VM is created. Each one stops cleanly with a `setup:`, `policy:` or `capacity:` reason that names the fix; none of them mutates shared state.
- **Boat env branch (read-only):** the pinned `t3boat` CLI `create` takes no environment flag, so every VM clones from the account's default Boat environment, `base` (set `T3_SWARM_BOAT_ENV` only if the default env has another name; `local.json` `boatEnv` is the MCP `boatEnvironment` and is not what the CLI uses). Preflight runs `boat env info <env> --json` and requires `environment.selectedRepositories` to list the repo (`owner/repo`, case-insensitive) with `baseBranch` exactly equal to trunk. Otherwise it stops with `setup:` and the exact fix, `boat env add-repo <env> <owner>/<repo> --branch <trunk>`. That command mints a new env version and changes the branch for **every** user of the env, so on a shared env prefer a dedicated one. The workflows never run `add-repo` themselves, and an unknown response shape fails closed without echoing the env (it can hold variables, secret files and setup scripts).
- **Ref namespace `t3-swarm/`:** working refs live under `refs/heads/t3-swarm/<waveSlug>/<runId>/...` (`candidate`, `probe`, `<slice>/a<n>`, `stabilize/a1`) and `refs/heads/t3-swarm/sync/<runId>/...` (`candidate`, `probe`). T3.store keys stay `run-swarm/...` and `sync-upstream/...`. Git cannot hold a branch and a namespace of the same name, so preflight lists origin's branches (`git ls-remote --heads`) and stops with `setup:` if any branch equals a namespace ancestor of the run refs (`t3-swarm`, `t3-swarm/<waveSlug>`, `t3-swarm/sync`, `t3-swarm/<…>/<runId>`), sits under a planned ref, or already exists inside the run namespace. `mirror-branch` must lie outside `t3-swarm/` (`policy:`). Every generated ref also passes `git check-ref-format`, and the wave slug is a letter or digit followed by up to 63 of `[A-Za-z0-9._-]`, with no `..`, no trailing `.` or `.lock`, and never `sync`.
- **Stale remote-tracking refs (manual, targeted):** a clone that still tracks a deleted `origin/t3-swarm` (or an old `origin/swarm`, from before the rename) cannot fetch `t3-swarm/...` branches (`cannot lock ref ... exists`). The run itself is unaffected (preflight reads the remote, and the Refinery clone is fresh per run). In your own clone, fix it with `git remote prune origin`, or delete just that ref with `git update-ref -d refs/remotes/origin/t3-swarm`. The workflows never delete local branches or remote-tracking refs.
- **Disk gate (20 GB):** preflight stops with `capacity:` below 20 GB free in the home volume, naming the measured free GB, the 20 GB floor and an inspection command (`du -sh ~/t3-refinery/*/*/* ~/.t3/worktrees/* 2>/dev/null | sort -h | tail -20`). Per-run clones under `~/t3-refinery/` belong to their runs (a finished run removes its own) and `~/.t3/worktrees/` holds T3 thread worktrees: remove only what you have confirmed is finished. The workflows never delete other runs' directories or worktrees.
- **t3boat failure classification:** only a real non-zero exit is read. On `create`, a timeout or rejected call is always ambiguous (a VM may exist; the run stops `vm-recovery-ambiguous`), and an exit is `setup` (no VM left) only for a pre-create refusal or t3boat's stderr line `[t3boat] setup failed, sandbox deleted:`; `commit guard:` alone is not enough, and any deleting-failed, keeping, retained or orphan text overrides every setup match back to ambiguous. A returned `sandboxId` is always destroyed. On `delete`, only an exit with a sandbox-specific not-found (and no transport error) counts as already gone; a timeout or rejection is a failed cleanup.

### Model Allocation (default `multi-model` profile)
Cross-family by design: the model that writes a slice never grades it, and the deterministic gate spends no tokens.

| Role | Default model (instance, option) | Notes |
|---|---|---|
| **Wave Planner** | Neon `gemini-4-neon` (antigravity, `thought_level` `medium`; `high` for big forks) | One pass: disjoint slices + `testContractChanges`. |
| **Workers, pass 1** | Sonnet 5.5 `claude-sonnet-5-5` (claudeAgent, `effort` `high`) | One per slice on its Boat VM. |
| **Workers, bounce (`a2`)** | Opus 5.5 `claude-opus-5-5` (claudeAgent, `effort` `high`) | Escalation for a slice the Refinery bounced (`verify-fail` / `test-integrity-reject`). |
| **Refinery** | none (zero-LLM) | Deterministic `scripts/refinery-land.mjs`: git, policy guards, pinned `verify`. |
| **Wave Bookend QA** | Neon `gemini-4-neon` for UI / Electron waves; Astra 6.3 `gpt-6.3-astra` (codex, `reasoningEffort` `high`) for systems work and forks | Always a different family from the workers; `qaModel` on the Launch Card overrides. |
| **Stabilization fixer** | Opus 5.5 `claude-opus-5-5` (`effort` `high`) | The single post-QA repair round. |
| **`sync-upstream` resolver** | Astra 6.3 `gpt-6.3-astra` (`reasoningEffort` `high`), or Opus 5.5 `claude-opus-5-5` (`effort` `high`) | Mechanical merge conflicts and thin-seam repair on the Boat VM. |

**Local overrides** live in `~/.config/t3-workflow/local.json` (fail-open, same `{ instanceId, model, options?: [{ id, value }] }` shape as `run-epic`). Besides `modelProfile` and the existing `models.planner` / `models.qa`, SWARM reads three new `models` keys: `worker` (pass-1 workers), `workerEscalation` (bounced-slice retries and the stabilization fixer) and `upstreamSync` (the `sync-upstream` resolver). Precedence: `input.qaModel` (QA only) → `local.json` `models.<role>` → `local.json` `modelProfile` → `multi-model`.

---

## 5. The Deterministic Refinery (`scripts/refinery-land.mjs`)

Resolved from the kit checkout at preflight (with kit SHA recorded in preflight output so resumed runs stay pinned). Invoked by `T3.step()`—never by an LLM self-reporting test results.

### Stdout Verdict Contract (Zero Exit-Code Ambiguity)
- **`process.exit(0)`** for **every** structured business verdict emitted as JSON on stdout:
  `{ verdict: "integrated" | "verify-fail" | "conflict" | "policy-reject" | "test-integrity-reject" | "already-integrated" | "trunk-moved", ... }`
- **Non-zero exit** is reserved exclusively for unexpected script/infrastructure crashes (causing T3 to pause/retry the step rather than falsely bouncing a Node stack trace to a worker).

### Per-Slice Integration Pipeline (Target = `candidateSha`, NOT `origin/<trunk>`)
Workers push to `refs/heads/t3-swarm/<waveSlug>/<runId>/<sliceSlug>/a<attempt>` and return exact 40-char `headSha`. For each slice in deterministic order:

1. **Idempotency check:** Inspect `candidateSha` ancestry for a wave commit whose `Swarm-Run`, `Swarm-Slice` **and** `Swarm-Worker-Sha` trailers all match this slice. If present (crash-after-commit replay), return `already-integrated` with the existing commit SHA. With `--expected-candidate-sha` (the candidate the workflow last journaled), the tip must be exactly that SHA, or one squash commit whose parent is that SHA and whose three trailers match (`already-integrated`); any other tip returns `candidate-moved` (`expectedCandidateSha`, `actualCandidateSha`) and changes nothing.
2. **Fetch & Pin:** Fetch exact ref and assert `rev-parse FETCH_HEAD === headSha` (guards against a worker's dangling background process pushing after turn end). Compute `diffBase = git merge-base <workerBaseSha> <headSha>`.
3. **Stage 1 — Allowlist, Protected-Path & Dependency Guard (`policy-reject`):**
   - Check `git diff --name-status -M <diffBase>..<headSha>` (validating **both** old and new paths on renames, **case-folded** to catch `Button.tsx`/`button.tsx` collisions on macOS, rejecting glob characters, allowing **subset or equality** with the slice's allowlist) plus `git diff --check`. Outside-lab seams on forks go in `--exact-allowlist`, whose entries match single files only (never anything below a directory).
   - Reject any edit to `## Merge rules` or protected paths (§3.4).
   - Reject lockfile / dependency manifest edits unless the slice is the single authorized `deps` slice (and forces `verify-location: boat`).
4. **Stage 2 — Base-Test Replay Guard (`test-integrity-reject`):**
   - `testContractChanges` entries must be exact files that exist at `startSha`; a directory (`tests/`), glob or unknown path is `policy-reject` (`invalid-test-contract-change`).
   - Hard-reject deletion of any pre-existing test file not listed in the frozen plan's `testContractChanges`.
   - For every **modified** pre-existing test file not in `testContractChanges`, check out its `startSha` revision on top of the candidate code and execute it (with `CI=1`) using `--base-test-cmd`, or the pinned verify command when no base-test command is set. Replay is never skipped: with neither command the slice is rejected (`base-test-replay-unavailable`). If the base test fails against the new code, reject the slice (`test-integrity-reject`)—catching expectation edits, `it.skipIf(true)`, `@ts-expect-error`, and snapshot rewrites without false positives on legitimate `it.each` refactors!
5. **Stage 3 — Candidate Squash Commit (`conflict`):**
   - Apply slice diff onto current `candidateSha` and create an **immutable candidate commit** `[wave-<waveSlug>/<sliceSlug>] <title>` with trailers (`Swarm-Wave`, `Swarm-Run`, `Swarm-Slice`, `Swarm-Worker-Sha`).
   - Because intra-wave allowlists are mechanically disjoint, a text conflict here is flagged as `conflict` (invariant violation) and bounced rather than invoking an ad-hoc Arbiter.
6. **Stage 4 — Verify Exact Candidate Commit (`verify-fail` / `integrated`):**
   - Push `candidateSha` to staging ref `refs/heads/t3-swarm/<waveSlug>/<runId>/candidate`.
   - Run pinned `affected-verify` (or `verify` on greenfield) against that **exact committed SHA** in a clean checkout (on the Boat verifier VM if `verify-location: boat`, or in a clean local checkout with process-group `kill -PGID` timeout if `local`), with `CI=1`. A local checkout is a fresh detached worktree with no `node_modules/` and no `prepare:` run, so local `verify` / `affected-verify` / `baseTestCmd` must install what they need themselves (see section 3).
   - On pass → advance `candidateSha`, return `integrated`.
   - On fail → reset candidate ref to previous `candidateSha`, return `verify-fail` + stderr tail so the workflow can bounce the slice to its parked worker VM (rebased on the latest `candidateSha` via the staging ref, max 1–2 attempts).

### Atomic Wave Publication (Once Per Wave)
After all slices settle onto `candidateSha`:
1. **Wave Full Verify (cache disabled):** Run pinned `verify` (full suite + build, task caching off) on immutable `candidateSha`.
   - If full verify fails after slices individually passed affected checks, **binary-bisect** the wave's squash commits on the candidate branch, drop the offending slice(s) to `bouncedSlices`, and re-verify the remaining clean stack.
2. **Amortized Wave Bookend QA (max 2 rounds):** Independent cross-model QA (Neon or Astra 6.3) checks out immutable `candidateSha` on the Mac mini (under `qa-isolation` for Electron/T3 forks) and verifies integrated end-to-end user flows.
   - Any blocker triggers 1 targeted stabilization fix landed through the **same Refinery guards**, which invalidates and re-runs Full Verify + QA on the new `candidateSha`.
3. **CAS Trunk Publication:**
   - Assert `git merge-base --is-ancestor <startSha> <candidateSha>`.
   - Push atomically: `git push --atomic --force-with-lease=refs/heads/<trunk>:<startSha> <candidateSha>:refs/heads/<trunk>`.
   - On ambiguous push failure (crash/network drop), inspect remote `<trunk>` first—if already at `candidateSha`, treat as success!
   - If `<trunk>` moved externally (human push), rebuild/re-verify once against the new remote tip; on a second move, stop cleanly as `trunk-moved` (candidate ref preserved for recovery).
   - Delete ephemeral worker refs (only if still pointing at expected `headSha`) and delete the candidate staging ref on success.

---

## 6. T3 Workflow Contracts

### 6A. `workflows/run-swarm.ts` (v1)

**Input (`RunSwarmInput`):**
```ts
{
  project: string;                     // Resolved via same T3 project resolver as run-epic
  repo: string;                        // "owner/repo"
  itemId: string;                      // queue.json item id (used in idempotencyKey)
  attempt: number;                     // 1, 2, ... (makes retries distinct runs)
  waveSlug: string;                    // Bare slug
  title: string;
  goal: string;
  maxWorkers?: number;                 // Default 3 (greenfield) / 2–3 (oss-fork); slices capped at maxWorkers
  vmSize?: "small" | "medium";         // Checked against T3BOAT_MAX_SIZE in preflight
  maxVmCreates?: number;               // Spend guardrail (default 6)
  maxVmMinutes?: number;               // Spend guardrail (default 180)
  qaModel?: string;                    // "gemini-4-neon" | "gpt-6.3-astra"
  allowProtectedPaths?: boolean;       // Default false; owner-explicit only
}
```
*(Note: `trunk`, `topology`, `verify`, `affected-verify`, `verify-location`, and `qa-isolation` are read exclusively from `AGENTS.md` on `origin/<default>`—never duplicated in input.)*

**Output (`RunSwarmResult`):**
*(Returns only `landed` or `partial-land`; hard blocks/failures use `T3.stop()` just like `run-epic`, preventing `t3-board` from misclassifying blocked runs as shipped.)*
```ts
{
  outcome: "landed" | "partial-land";
  runId: string;
  itemId: string;
  attempt: number;
  repo: string;
  waveSlug: string;
  trunk: string;
  startSha: string;
  candidateSha: string;
  publishedSha: string | null;         // 40-char SHA confirmed on origin/<trunk>
  compareUrl: string | null;           // Only set for remotely reachable commits
  landedSlices: Array<{ slug: string; commitSha: string; attempts: number }>;
  bouncedSlices: Array<{ slug: string; reason: string; verdict: string; ref: string | null }>;
  testContractChanges: string[];       // Surfaced from frozen wave plan for owner visibility
  qaSha: string | null;
  qaPassed: boolean;
  qaRounds: number;
  followUpIssues: string[];
  cleanupOk: boolean;                  // False if any VM delete failed & needs recovery
}
```

**Durable Execution Flow (`run-swarm.ts`):**
1. **`preflight`:** Acquire per-repo+trunk `within` lock (`limit: 1`), resolve T3 project & models, read `AGENTS.md` from `origin/<default>` (enforce `who: swarm`, `deploy-on-merge: no`, `verify`, `qa-isolation`), verify `T3BOAT_MAX_SIZE`, check Mac mini disk (>= 20 GB), run the read-only Boat env branch check and the `t3-swarm/` ref namespace check (section 4, Preflight Guards), record kit + `refinery-land.mjs` SHA, and run **baseline health check** on `startSha` (cached by SHA; stop as `baseline-red` if trunk is already broken).
2. **`plan-wave`:** Single planner turn outputs `slices[]` (capped at `maxWorkers`, no intra-wave `dependsOn` in v1, max 1 migration slice, dependency adds hoisted into a single dedicated slice if any), `testContractChanges`, `touchesUi`. **Cross-slice export contract:** whenever parallel slices share an interface (one slice imports, calls or tests a file another slice creates or edits), both slice goals spell out the same exact file path, exported symbol names and signatures; work that needs another slice's implementation (not just its contract) moves to a later wave. Deterministic post-check validates non-empty allowlists, no globs, case-folded disjointness (inlined pure overlap check, since T3 workflows only import `node:*`), and `lab-dirs` compliance for forks.
3. **`work` (bounded parallel workers):** Launch `Effect.forEach` (`concurrency: maxWorkers`) with stable step names `work/<slice>/a1`, targeting each slice's Boat VM with a hard timeout (e.g., 45 min) and `blocked: quota` detection. On completion, verify remote ref exists at returned `headSha` and **park** the VM.
4. **`land` (deterministic sequential Refinery loop):** Integrate completed slices in fixed plan order (`land/<slice>/a1`). Any `verify-fail` / `test-integrity-reject` bounces once (`work/<slice>/a2` on resumed VM rebased on staging ref → `land/<slice>/a2`); the repair brief carries the slice goal **and** its `acceptanceCriteria`.
5. **`full-verify` + `wave-qa`:** Run uncached `verify` on `candidateSha` (bisect & drop offender if red) → run Bookend QA (`qa-r1`, max 1 stabilization round + re-verify) → atomic CAS push to `origin/<trunk>` → destroy VMs → emit terminal `STATUS [wave-<waveSlug>] done: ...`.

### 6B. `workflows/sync-upstream.ts` (v1 — Dedicated OSS Fork Sync)
Separate workflow so upstream sync never contorts `run-swarm`:
1. **Preflight:** Read `upstream-repo`, `upstream-branch`, `mirror-branch`, and `lab` (`default`) from `AGENTS.md`. Select the **newest upstream commit with green CI** (never blindly `HEAD`). Verify `mirror-branch` is a strict ancestor of `upstreamSha` (refuse diverged/force-pushed mirror). `mirror-branch` must lie outside `t3-swarm/`; the same Boat env branch check, `t3-swarm/sync/<runId>` ref namespace check and 20 GB disk gate as `run-swarm` run before any VM (section 4, Preflight Guards).
2. **Isolated Merge on Boat VM:** Because upstream sync routinely updates lockfiles and dependencies, run `git merge --no-ff <upstreamSha>` inside a Boat `medium` VM:
   - Detect conflicts via `git diff --name-only --diff-filter=U` (unmerged index).
   - Take upstream's lockfile and regenerate (never hand-merge lockfiles).
   - Invoke an **Upstream-Sync Resolver Agent** on the VM to resolve mechanical conflicts and repair thin seams in `lab-dirs`.
   - Escalate (`T3.stop()`) on incompatible DB migrations, deleted upstream features that `lab` depends on, or ambiguous removals.
3. **Refinery Validation:** Assert genuine two-parent merge commit (`parents === [oldLabSha, upstreamSha]`), assert `## Merge rules` unchanged, assert seam invariant (files outside `lab-dirs` and pre-merge seam set equal upstream's), run full uncached `verify` + regression QA.
4. **Publish:** CAS-push `lab` first, then fast-forward `mirror-branch` (requires `workflow` token scope if upstream touched `.github/workflows/`), recording `lastSyncedUpstreamSha` and `git show --remerge-diff` summary. *(Mirror only advances once `lab` succeeds, so `git diff main..lab` never includes unintegrated upstream commits.)*

---

## 7. Outer-Layer Orchestration: Claude Project & `save-queue` v2

### `save-queue` v2 (Eliminates Lost Queue Updates)
Add `expectedQueueBlobSha` (nullable only when creating `t3-state` for the first time) to `workflows/save-queue.ts`. SWARM callers always pass it; the workflow schema keeps it optional so v1 callers that omit it get the legacy, unguarded write:
- Before updating `queue.json` via the GitHub Contents API, `save-queue` checks that the live blob SHA matches `expectedQueueBlobSha`.
- On mismatch (or a GitHub 409 / 422 conflict on the write), it **rejects immediately** by stopping the run with `stale-queue-blob: expected <expected>, live <actual>` (never retries stale JSON against a newly fetched SHA), forcing the Claude manager to reread live `queue.json` and recompute.
- Every write tags its commit message `[save-queue-op:<operationId>]` (`operationId` defaults to the run id, stable across the step's retries). A retry after a lost response counts as its own success only when the branch tip commit carries that tag **and** `queue.json` read at that same commit is byte-identical to the JSON it sent; an identical blob written by another operation is still `stale-queue-blob`.
- The manager starts every `save-queue` run with a deterministic idempotency key, `<repo>:save-queue:<expectedQueueBlobSha or init>:<first 16 hex of sha256(queueJson)>`, so resending a write returns the same run.
- On success it returns the new `queueBlobSha`, which the manager passes as the next call's `expectedQueueBlobSha`.

### Discriminated `queue.json` Schema (`t3-state`)
Backwards-compatible with `run-epic`; preserves `migration`, `needs_human`, and `independent`:
```json
{
  "manager": "claude",
  "run": {
    "authorizedAt": "2026-12-12T12:00:00Z",
    "scope": "queue",
    "mode": "swarm",
    "maxWorkers": 3,
    "vmSize": "medium",
    "maxVmCreates": 6,
    "maxVmMinutes": 180,
    "qaModel": "gemini-4-neon",
    "authorizedItemIds": ["w1", "sync-1"]
  },
  "items": [
    {
      "id": "w1",
      "type": "wave",
      "slug": "command-palette-v2",
      "title": "Lab command palette + fuzzy jump",
      "goal": "...",
      "attempt": 1,
      "migration": false,
      "needs_human": false,
      "independent": false,
      "status": "running",
      "runId": "wf_..."
    },
    {
      "id": "sync-1",
      "type": "upstream-sync",
      "slug": "sync-2026-12-14",
      "title": "Sync upstream/main into lab",
      "attempt": 1,
      "status": "queued"
    }
  ]
}
```
*(Launch intent protocol: Claude saves `status: "launching"` with `expectedQueueBlobSha` first, starts the workflow with `idempotencyKey: "<repo>:<type>:<itemId>:a<attempt>"` (epics keep `"<repo>:<bare-slug>"`), then records `runId` + `status: "running"`. Every payload is built only from the frozen `run` block and the item. On routine recovery after a gap, an orphaned `"launching"` item reissues the T3 **Workflow runs** `start` with the identical workflow name, payload and idempotency key (T3 deduplicates by key and returns the existing `runId`), then calls `read` on that `runId` and records it. The Workflow runs tool's actions are `list`, `read` and `start`.)*

### Launch Card & Event Chaining
- **Launch Card (4 questions):** Scope (frozen `authorizedItemIds`) · Mode (`SWARM` from `AGENTS.md`, or tighten to `SAFE`) · Budget & Workers (`maxWorkers`, `vmSize`, `maxVmCreates`, `maxVmMinutes`) · QA model (`neon` / `astra`).
- **Dispatch:** `type: "epic"` (or Mode = `SAFE`) → `run-epic`; `type: "wave"` → `run-swarm`; `type: "upstream-sync"` → `sync-upstream` (forwarding `run.vmSize` when set).
  - `run-epic` accepts only `mode: "auto"` or `"safe"`: on a SWARM repo (`run.mode: "swarm"`) every epic item starts with `mode: "safe"`; `"swarm"` is never forwarded to `run-epic`.
  - A wave tightened to SAFE runs as an epic with its own `goal`. An upstream sync tightened to SAFE without a `goal` gets a templated one written into the item with the `launching` save: merge the newest green commit of `upstream-repo`/`upstream-branch` (or the pinned `upstreamSha`) into the trunk as one two-parent merge commit, keep `lab-dirs` and `## Merge rules` unchanged, never touch `mirror-branch`, and leave the PR for the owner to merge with a merge commit (never squash).
- **On `workflow.run_ended` (`run-swarm` / `sync-upstream`):**
  - Inspect live workflow status **and** returned `outcome` (never treat a stopped/cancelled run as landed!).
  - Exit silently if `queue.json` already records `status: "landed"` + matching `publishedSha` (the PR-free equivalent of the existing `merged` guard).
  - `outcome === "landed"` → save `queue.json` (`landed`, `publishedSha`, `compareUrl`, mark next authorized item `launching`) and dispatch next run. Echo `compareUrl`, landed slices, any `testContractChanges`, and `followUpIssues`.
  - `outcome === "partial-land"` → record `publishedSha` + `bouncedSlices`, pause queue, and offer 1-reply retry (which bumps `attempt: N+1` so the new idempotency key launches cleanly).
  - Stopped/failed (`baseline-red`, `trunk-moved`, `qa-blocker`, `capacity`, `quota`) → mark `blocked` with exact reason, pause queue (unless next authorized item has `independent: true`), wake owner.

---

## 8. Live Visibility: `t3-relay` & `t3-board`

Do **not** rely on deterministic `T3.step()` blocks printing `STATUS` lines (they don't have chat output) and do **not** let unknown workflow outcomes fall through to `completed` on `t3-board`.

1. **Versioned Wave Snapshot (Workflow → `t3-relay` → `t3-board`):**
   - `run-swarm` writes a compact, monotonically revised `WaveSnapshot` (`version: 1, revision, runId, phase, trunk, startSha, candidateSha, publishedSha, slices: [{ slug, state, attempts, commitSha }], qa: { round, passed }, vms: { active, parked }`) into `T3.store` and uses deterministic step names (`preflight`, `plan-wave`, `work/<slice>/a<n>`, `land/<slice>/a<n>`, `full-verify`, `wave-qa-r<n>`, `publish`).
   - `t3-relay`'s workflow enricher includes `waveSnapshot` in its workflow payload and change signature (preserving the existing restricted scalar payload sent to Claude routines).
2. **Explicit `t3-board` Outcome Mapping & Wave Card:**
   - Update `t3-board`'s `src/lib/steps.ts` so `landed` → shipped, `partial-land` → warning/needs-attention, and stopped/failed runs → blocked (never falling through to `completed`).
   - Set workflow `subject()` once to the branch-form Compare URL (`https://github.com/<repo>/compare/<trunk>...t3-swarm/<waveSlug>/<runId>/candidate` while running; `compareUrl` in result once published).
   - `t3-board` renders a **Wave Card** showing: `Preflight → Plan → Workers → Refinery → Full Verify → Wave QA → Published`, per-slice status pills driven by `waveSnapshot`, active/parked VM count, and the 1-tap Compare Diff button.
3. **Human-Readable `STATUS` Lines:** Agent turns (`plan-wave`, `wave-qa`, final summary) emit standard `STATUS [wave-<slug>] <phase>: ...` ending with a terminal `STATUS [wave-<slug>] done: ...` so existing relay phase checks never flag finished waves as idle.

---

## 9. Phased Implementation Plan & Required Failure-Injection Suite

### Delivery Slices
0. **Slice S0 — T3 Runtime Spike (go/no-go before coding `run-swarm`):**
   - Verify on T3 Code v0.1.15+: (a) parallel `Effect.forEach` with `agent()`, (b) remote Boat VM targeting via `agent({ environment, project })`, and (c) clean replay after killing T3 server mid-wave.
1. **Slice S1 — Deterministic Refinery Core (`scripts/refinery-land.mjs` + shared path overlap module + fixtures):**
   - Extract `entriesOverlap` into a shared pure module (case-folded, no globs, rename-aware); implement `refinery-land.mjs` with JSON stdout verdicts, Base-Test Replay guard, protected-path guard, candidate staging ref, and CAS push.
2. **Slice S2 — Policy, Preflight & `save-queue` v2:**
   - Update `AGENTS.md` template & `scripts/preflight.mjs` for `who: swarm`, `verify:`, `qa-isolation:`, and fork keys.
   - Ship `save-queue` v2 with `expectedQueueBlobSha` CAS.
3. **Slice S3 — `workflows/run-swarm.ts` + `workflows/sync-upstream.ts` + `workflows/manifest.json` + `scripts/sync.mjs`:**
   - Wire `within` per-repo+trunk lock into both `run-epic` and `run-swarm`; add crash-safe VM ownership tracking; update `sync.mjs` to record/verify kit script compatibility.
4. **Slice S4 — Companion Observability (`t3-relay` + `t3-board` + `t3boat` pins):**
   - `t3-relay` wave snapshot enricher; `t3-board` explicit outcome mappings & Wave Card UI; pin SHAs in `versions.json`.
5. **Slice S5 — Claude Outer Layer (`claude/skill/SKILL.md`, `claude/routine-prompt.md`, `claude/project-instructions.md`):**
   - Launch Card, discriminated `queue.json`, `run-swarm` & `sync-upstream` dispatch/chaining; live via `t3-kit-mcp`.
6. **Slice S6 (v1.1) — Cross-Wave VM Pooling & True Streaming:**
   - Add `t3boat` per-prefix parked GC + TTL reset on resume + `sync.mjs` parked-pool exemption + VM health-check reset + durable worker readiness queue (only once measured cold-start times justify it).

### Mandatory Failure-Injection Fixtures (Before Enabling Direct Trunk Writes)
1. Crash after remote CAS push succeeds but before workflow journals `publishedSha` (re-run confirms remote tip & succeeds idempotently).
2. Crash after `boat_sandbox_create` succeeds but before `T3.store` records `sandboxId` (reconciles via `boat list`, zero duplicate VMs).
3. Pause, cancellation, and late `onEnd` cleanup after VM release/reassignment (generation guard blocks wrong-owner destroy; failed delete stays tracked).
4. Human pushes to `<trunk>` during Wave QA (CAS rejects; rebuilds once or stops cleanly as `trunk-moved`).
5. Two simultaneous Claude routine fires attempt to advance the same `queue.json` revision (`save-queue` v2 rejects stale `expectedQueueBlobSha`).
6. Full verify fails after 3 slices passed individual affected checks (bisect ejects only the guilty slice to `bouncedSlices`).
7. Worker modifies a pre-existing test file to weaken an assertion or adds `it.skipIf(true)` (Base-Test Replay rejects as `test-integrity-reject`).
8. Upstream sync fails verification on `lab` (mirror branch does NOT advance; retry uses the same pinned green upstream SHA).
9. `t3-relay` drops the terminal event; `relay.gap` reconciles finished wave state on both `t3-board` and `queue.json` without double-launching.
