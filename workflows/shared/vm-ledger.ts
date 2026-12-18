// ---------- Crash-safe VM leases (T3.store) ----------
//
// Every VM is a lease in T3.store. Spend admission (maxVmCreates, maxVmMinutes) is ONE atomic
// read-modify-write of the ledger that also records the activation and its minute reservation, so
// parallel workers can never collectively overshoot. Minutes count from acquisition (provisioning
// included); a running lease holds max(elapsed, reservation) until it is parked or destroyed. The
// sandbox id is persisted the moment `t3boat create` returns it, before anything else is checked.

const CREATE_TIMEOUT_MS = 40 * 60_000;
const RESUME_TIMEOUT_MS = 20 * 60_000;
/** The smallest activation the ledger admits; a smaller remainder of maxVmMinutes counts as exhausted. */
const MIN_VM_GRANT_MINUTES = 10;
/** A VM handed out with less usable budget than this (after provisioning) is parked and reported as vm-budget. */
const MIN_VM_USABLE_MINUTES = 5;
const SETUP_PHASES = new Set(["creating", "installing", "starting", "linking"]);

const VmLeaseSchema = Schema.Struct({
  slotId: Schema.String,
  sandboxId: Schema.NullOr(Schema.String),
  environmentId: Schema.NullOr(Schema.String),
  projectId: Schema.NullOr(Schema.String),
  workspacePath: Schema.NullOr(Schema.String),
  ownerRunId: Schema.String,
  leaseGeneration: Schema.Number,
  state: Schema.Literals(["creating", "ready", "parked", "destroyed", "delete-failed"]),
  repo: Schema.String,
  expectedSha: Schema.String,
  requestedAt: Schema.String,
  /** Start of the current activation (acquisition or resume request); null while parked or gone. */
  activeSince: Schema.NullOr(Schema.String),
  /** Minutes banked by settled activations. */
  activeMinutes: Schema.Number,
  /** Minutes reserved for the current activation (0 when settled). */
  reservedMinutes: Schema.Number,
  error: Schema.NullOr(Schema.String),
});

const VmLedgerSchema = Schema.Struct({ creates: Schema.Number, leases: Schema.Array(VmLeaseSchema) });

const VmStepResult = Schema.Struct({
  ok: Schema.Boolean,
  kind: Schema.String,
  message: Schema.String,
  lease: Schema.NullOr(VmLeaseSchema),
  /** Whole minutes the caller may still use this VM for (0 unless ok); recorded, so replay sees the same value. */
  budgetMinutes: Schema.Number,
});

type VmLease = typeof VmLeaseSchema.Type;
type VmLedger = typeof VmLedgerSchema.Type;
type VmStepOut = typeof VmStepResult.Type;

interface VmContext {
  runId: string;
  ledgerKey: string;
  spec: { repo: string; ref: string; expectedSha: string; size: string };
  limits: { maxVmCreates: number; maxVmMinutes: number };
  reserveVerifier?: boolean;
  deadline?: number;
  authorize?: () => any;
  onChange: (ledger: VmLedger) => any;
}

const EMPTY_LEDGER: VmLedger = { creates: 0, leases: [] };
const vmOk = (lease: VmLease | null, message = "ok", budgetMinutes = 0): VmStepOut => ({ ok: true, kind: "ok", message, lease, budgetMinutes });
const vmFail = (kind: string, message: string, lease: VmLease | null = null): VmStepOut => ({ ok: false, kind, message, lease, budgetMinutes: 0 });

/** The run's stop reason for a VM step that failed. */
function vmStopReason(out: VmStepOut, what: string): string {
  return out.kind === "vm-recovery-ambiguous" ? `vm-recovery-ambiguous: ${what}: ${out.message}` : `blocked: ${out.kind}; ${what}: ${out.message}`;
}

/** A T3 agent timeout that never outlives the VM minutes the lease was granted. */
function agentTimeout(budgetMinutes: number, capMinutes: number): string {
  return `${Math.max(1, Math.min(capMinutes, Math.floor(budgetMinutes) - 2))} minutes`;
}

function latestLease(ledger: VmLedger, slotId: string): VmLease | null {
  let best: VmLease | null = null;
  for (const l of ledger.leases) if (l.slotId === slotId && (!best || l.leaseGeneration > best.leaseGeneration)) best = l;
  return best;
}

function replaceLease(ledger: VmLedger, lease: VmLease): VmLedger {
  return {
    creates: ledger.creates,
    leases: ledger.leases.map((l) => (l.slotId === lease.slotId && l.leaseGeneration === lease.leaseGeneration ? lease : l)),
  };
}

function elapsedMinutes(since: string | null, nowMs: number): number {
  if (!since) return 0;
  const t = Date.parse(since);
  return Number.isFinite(t) ? Math.max(0, (nowMs - t) / 60_000) : 0;
}

/**
 * Minutes the run has used or holds: banked minutes plus, per running lease, max(elapsed, reservation).
 * "Running" covers creating, ready and delete-failed leases (a VM whose deletion failed may still run,
 * so its reservation is released only once it is confirmed parked or destroyed), plus a parked lease
 * whose resume was just admitted.
 */
function vmMinutesCommitted(ledger: VmLedger, nowMs: number): number {
  return ledger.leases.reduce(
    (sum, l) => sum + l.activeMinutes + (l.activeSince ? Math.max(elapsedMinutes(l.activeSince, nowMs), l.reservedMinutes) : 0),
    0,
  );
}

/** A lease that stopped running: its minutes are banked and its activation and reservation cleared. */
function settleMinutes(lease: VmLease, nowMs: number): VmLease {
  return { ...lease, activeMinutes: lease.activeMinutes + elapsedMinutes(lease.activeSince, nowMs), activeSince: null, reservedMinutes: 0 };
}

/** Minutes left of the lease's current reservation. */
function leaseBudget(lease: VmLease, nowMs: number): number {
  return lease.activeSince ? lease.reservedMinutes - elapsedMinutes(lease.activeSince, nowMs) : 0;
}

function ledgerEntry(key: string) {
  return store.entry(key, VmLedgerSchema);
}

function readLedger(ctx: VmContext) {
  return Effect.map(ledgerEntry(ctx.ledgerKey).get, (o: any) => (Option.isSome(o) ? (o.value as VmLedger) : EMPTY_LEDGER));
}

function updateLedger(ctx: VmContext, f: (l: VmLedger) => VmLedger) {
  return Effect.gen(function* () {
    const res = yield* ledgerEntry(ctx.ledgerKey).update((cur: any) => f(Option.isSome(cur) ? (cur.value as VmLedger) : EMPTY_LEDGER));
    const next: VmLedger = Option.isSome(res) ? (res.value as VmLedger) : EMPTY_LEDGER;
    yield* ctx.onChange(next);
    return next;
  });
}

type Admission = { ok: true; lease: VmLease; grant: number; remaining: number } | { ok: false; message: string };

/**
 * Spend admission in ONE atomic ledger update: checks maxVmCreates (create) and the minutes left of
 * maxVmMinutes after every running lease's commitment, then records the activation with its
 * reservation: a new "creating" intent (create) or the slot's latest lease re-activated (resume or
 * renew; it banks what it used so far first). Nothing is written when admission is refused.
 */
function admitVm(ctx: VmContext, slotId: string, desiredMinutes: number, create: boolean) {
  return Effect.gen(function* () {
    if (ctx.authorize && !(yield* ctx.authorize())) return { ok: false, message: "Mission stopped or expired" };
    // t3boat resume reuses the original --max-ttl. Never reactivate a parked
    // Mission sandbox under a shorter reservation than the provider can enforce.
    const ceiling = ctx.deadline === undefined ? null : store.entry(`mission-ttl/${ctx.runId}/${slotId}`, Schema.Number);
    const priorCap = ceiling && !create ? yield* ceiling.get : null;
    let decision = { ok: false, message: "the VM ledger update did not run" } as Admission;
    yield* updateLedger(ctx, (l) => {
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const current = latestLease(l, slotId);
      const reserveCreate = ctx.reserveVerifier === true && slotId !== "verifier" &&
        !l.leases.some((lease) => lease.slotId === "verifier" && (lease.state === "ready" || lease.state === "parked"));
      if (create && l.creates + Number(reserveCreate) >= ctx.limits.maxVmCreates) {
        const usage = IS_SWARM_WAVE ? `${l.creates} used, ${Number(reserveCreate)} reserved` : `${l.creates} VM creates this run`;
        decision = { ok: false, message: `maxVmCreates ${ctx.limits.maxVmCreates} reached (${usage})` };
        return l;
      }
      if (!create && !current) {
        decision = { ok: false, message: `no VM lease for slot ${slotId}` };
        return l;
      }
      const base = !create && current ? replaceLease(l, settleMinutes(current, nowMs)) : l;
      const remaining = ctx.limits.maxVmMinutes - vmMinutesCommitted(base, nowMs);
      // Hold back a verifier activation atomically, even during parallel worker admission.
      const reserve = ctx.reserveVerifier && slotId !== "verifier" ? MIN_VM_GRANT_MINUTES : 0;
      const clockLimit = ctx.deadline === undefined ? Infinity : (ctx.deadline - nowMs) / 60_000;
      const grant = Math.floor(Math.min(desiredMinutes, remaining - reserve, clockLimit));
      if (ceiling && !create && current?.state === "parked" &&
          (!priorCap || !Option.isSome(priorCap) || priorCap.value > grant)) {
        decision = { ok: false, message: "Original sandbox lifetime exceeds Mission grant. Resume refused." };
        return l;
      }
      if (grant < MIN_VM_GRANT_MINUTES) {
        decision = {
          ok: false,
          message: `maxVmMinutes ${ctx.limits.maxVmMinutes} exhausted (${Math.ceil(ctx.limits.maxVmMinutes - remaining)} committed, ${Math.max(0, Math.floor(remaining))} left; an activation needs >= ${MIN_VM_GRANT_MINUTES})`,
        };
        return l;
      }
      if (create) {
        const intent: VmLease = {
          slotId,
          sandboxId: null,
          environmentId: null,
          projectId: null,
          workspacePath: null,
          ownerRunId: ctx.runId,
          leaseGeneration: (current?.leaseGeneration ?? 0) + 1,
          state: "creating",
          repo: ctx.spec.repo,
          expectedSha: ctx.spec.expectedSha,
          requestedAt: nowIso,
          activeSince: nowIso,
          activeMinutes: 0,
          reservedMinutes: grant,
          error: null,
        };
        decision = { ok: true, lease: intent, grant, remaining };
        return { creates: l.creates + 1, leases: [...l.leases, intent] };
      }
      const activated: VmLease = { ...settleMinutes(current as VmLease, nowMs), activeSince: nowIso, reservedMinutes: grant };
      decision = { ok: true, lease: activated, grant, remaining };
      return replaceLease(l, activated);
    });
    if (ceiling && create && decision.ok) yield* ceiling.set(decision.grant);
    return decision;
  });
}

const normRepoName = (r: string): string =>
  r.trim().toLowerCase().replace(/^https?:\/\/github\.com\//, "").replace(/\.git$/, "").replace(/\/+$/, "");

async function boatList(requireTracked = false): Promise<BoatSandbox[]> {
  const r = await boatCli(["list"], 120_000);
  if (r.code !== 0 || !r.json || typeof r.json !== "object") throw new Error(`t3boat list failed: ${tailText(r.stderr || r.stdout, 800)}`);
  const { sandboxes: rows, untracked } = r.json as Record<string, unknown>;
  if (requireTracked && (!Array.isArray(untracked) || untracked.length)) {
    throw new Error("Cannot rule out untracked Boat sandboxes for an interrupted create");
  }
  // A malformed answer is never read as "no sandboxes": recovery and cleanup would then close leases blind.
  if (!Array.isArray(rows)) throw new Error(`t3boat list returned no sandboxes array: ${tailText(r.stdout, 800)}`);
  const parsed = rows.map(asSandbox);
  if (parsed.some((s) => s === null)) throw new Error(`t3boat list returned a sandbox row without a sandboxId: ${tailText(r.stdout, 800)}`);
  return parsed as BoatSandbox[];
}

/**
 * Sandboxes in `t3boat list` that could be the one an interrupted create made for `lease`: same repo
 * and pinned commit (or unknown), created since its intent (or unknown), and claimed by no lease of the
 * run. Ownership across parallel slots is never guessed from this list; it only names candidates.
 */
function unclaimedFor(rows: ReadonlyArray<BoatSandbox>, ledger: VmLedger, lease: VmLease): BoatSandbox[] {
  const claimed = new Set(ledger.leases.filter((l) => l.sandboxId).map((l) => l.sandboxId as string));
  const since = Date.parse(lease.requestedAt) - 120_000;
  return rows.filter(
    (s) =>
      (s.repo === null || normRepoName(s.repo) === normRepoName(lease.repo)) &&
      (s.expectedSha === null || s.expectedSha === lease.expectedSha) &&
      s.phase !== "destroying" &&
      !(Date.parse(s.createdAt) < since) &&
      !claimed.has(s.sandboxId),
  );
}

/**
 * `t3boat destroy`; only when t3boat says the sandbox is not one it manages does this fall back to
 * `boat delete`. A refusal (protected, unverifiable, transport error) is never bypassed.
 */
async function destroyOne(sandboxId: string): Promise<{ ok: boolean; message: string }> {
  const first = await boatCli(["destroy", sandboxId], 10 * 60_000);
  if (first.code === 0) return { ok: true, message: "destroyed" };
  const firstText = `${first.stderr}${first.stdout}`.trim();
  if (!(first.code > 0 && /no managed sandbox/i.test(firstText))) return { ok: false, message: tailText(`t3boat destroy refused or failed: ${firstText}`, 1500) };
  let second: ProcResult;
  try {
    second = await runProc("boat", ["delete", "--yes", "--no-update", sandboxId], { timeoutMs: 120_000 });
  } catch (e) {
    return { ok: false, message: tailText(`t3boat destroy: ${firstText} | boat delete error: ${errText(e)}`, 1500) };
  }
  if (second.code === 0) return { ok: true, message: "deleted with boat delete (not managed by t3boat)" };
  const secondText = `${second.stderr}${second.stdout}`.trim();
  // Only an explicit sandbox-specific not-found exit means the sandbox is gone; DNS, proxy, config and
  // transport errors ("no such host", "proxyconnect tcp: 404", "profile does not exist", ...), timeouts
  // and rejected calls fail cleanup (classifyBoatError("delete", ...)).
  if (classifyBoatError("delete", second) === "already-gone") return { ok: true, message: "already gone" };
  return { ok: false, message: tailText(`t3boat destroy: ${firstText} | boat delete: ${secondText}`, 1500) };
}

function createArgs(spec: VmContext["spec"], grant: number, remaining: number, keepAlive: boolean): string[] {
  const minutes = (n: number) => Math.min(24 * 60, Math.max(5, Math.floor(n)));
  // A keep-alive VM (verifier) renews its TTL even while idle, up to a ceiling of the run's remaining
  // budget; a worker VM is renewed only while its thread is busy, up to its own reservation.
  const maxTtl = minutes(keepAlive ? remaining : grant);
  const ttl = Math.min(maxTtl, minutes(keepAlive ? grant : Math.min(60, grant)));
  return [
    "create",
    "--repo",
    `https://github.com/${spec.repo}.git`,
    "--ref",
    spec.ref,
    "--expected-sha",
    spec.expectedSha,
    "--size",
    spec.size,
    "--ttl",
    String(ttl),
    "--max-ttl",
    String(maxTtl),
    "--no-snapshot",
    ...(keepAlive ? ["--keep-alive"] : []),
  ];
}

/** Hands a running lease to the caller with its remaining budget; too little left parks it as vm-budget. */
function handOut(ctx: VmContext, lease: VmLease, message: string) {
  return Effect.gen(function* () {
    const budget = Math.floor(leaseBudget(lease, Date.now()));
    if (budget >= MIN_VM_USABLE_MINUTES) return vmOk(lease, message, budget);
    yield* parkVm(ctx, lease.slotId);
    return vmFail("vm-budget", `only ${Math.max(0, budget)} of the VM's reserved minutes are left (maxVmMinutes ${ctx.limits.maxVmMinutes})`, lease);
  });
}

/** Destroys a VM the run cannot use and records the result on its lease. */
function discardVm(ctx: VmContext, lease: VmLease, kind: string, message: string) {
  return Effect.gen(function* () {
    const id = lease.sandboxId as string;
    const res: { ok: boolean; message: string } = yield* safePromise("destroy VM", () => destroyOne(id), (e) => ({ ok: false, message: errText(e) }));
    const settled = settleMinutes(lease, Date.now());
    yield* updateLedger(ctx, (l) =>
      replaceLease(l, res.ok ? { ...settled, state: "destroyed", error: message } : { ...lease, state: "delete-failed", error: `${message}; destroy failed: ${res.message}` }),
    );
    return vmFail(kind, res.ok ? message : `${message} (destroying ${id} failed: ${res.message})`, lease);
  });
}

// A workflow replay can interrupt the Effect while its detached CLI promise keeps running.
// Record only a definitive result inside that promise, before returning to the Effect.
// Never use a repo/SHA match alone to assign ownership across concurrent creates.
function receiptDir(ctx: VmContext): string {
  const run = createHash("sha256").update(ctx.ledgerKey).digest("hex");
  return path.join(os.homedir(), ".local", "state", "t3-workflow", "creates", run);
}

function receiptFile(ctx: VmContext, lease: VmLease): string {
  const key = [lease.ownerRunId, lease.slotId, lease.leaseGeneration, lease.requestedAt, lease.repo, lease.expectedSha];
  return path.join(receiptDir(ctx), createHash("sha256").update(JSON.stringify(key)).digest("hex") + ".json");
}

async function recordCreate(ctx: VmContext, lease: VmLease, result: ProcResult & { json: unknown }) {
  const sandbox = asSandbox(result.json);
  const deleted = !sandbox && BOAT_SETUP_DELETED_RE.test(result.stderr) && classifyBoatError("create", result) === "setup";
  if (!deleted && !(result.code === 0 && sandbox)) return;
  await mkdir(receiptDir(ctx), { recursive: true, mode: 0o700 });
  await writeFile(receiptFile(ctx, lease), JSON.stringify({ sandboxId: sandbox?.sandboxId ?? null, deleted }),
    { mode: 0o600, flag: "wx" });
}

function reconcileReceipt(ctx: VmContext, lease: VmLease) {
  return Effect.gen(function* () {
    if (lease.sandboxId || lease.state !== "creating" || lease.ownerRunId !== ctx.runId) return lease;
    const receipt = yield* safePromise("read create receipt", async () => {
      const data = JSON.parse(await readFile(receiptFile(ctx, lease), "utf8"));
      if (data.deleted === true && data.sandboxId === null) return { deleted: true, sandboxId: null };
      if (data.deleted === false && typeof data.sandboxId === "string" && data.sandboxId) return { deleted: false, sandboxId: data.sandboxId };
      return null;
    }, () => null);
    if (!receipt) return lease;
    const recovered: VmLease = receipt.deleted
      ? { ...settleMinutes(lease, Date.now()), state: "destroyed", error: "t3boat confirmed deletion after setup failed" }
      : { ...lease, sandboxId: receipt.sandboxId };
    yield* updateLedger(ctx, (l) => replaceLease(l, recovered));
    return recovered;
  });
}

/** Admits, creates and validates a new VM for the slot; the sandbox id is stored as soon as t3boat returns one. */
function createVm(ctx: VmContext, slotId: string, desiredMinutes: number, keepAlive: boolean) {
  return Effect.gen(function* () {
    const adm: Admission = yield* admitVm(ctx, slotId, desiredMinutes, true);
    if (!adm.ok) return vmFail("vm-budget", adm.message);
    const intent = adm.lease;
    const r = yield* safePromise(
      "t3boat create",
      async () => {
        const result = await boatCli(createArgs(ctx.spec, adm.grant, ctx.deadline ? adm.grant : adm.remaining, keepAlive), Math.min(CREATE_TIMEOUT_MS, adm.remaining * 60_000));
        // A disk error must not swallow the actual create result. The ledger remains authoritative.
        await recordCreate(ctx, intent, result).catch(() => undefined);
        return result;
      },
      (e) => ({ code: -1, stdout: "", stderr: errText(e), json: null }),
    );
    const sb = asSandbox(r.json);
    let lease: VmLease = intent;
    if (sb) {
      lease = { ...intent, sandboxId: sb.sandboxId, workspacePath: sb.workspacePath };
      const persisted = lease;
      yield* updateLedger(ctx, (l) => replaceLease(l, persisted));
    }
    const text = `${r.stderr}\n${r.stdout}`;
    if (r.code !== 0 || !sb) {
      // r.code -1 is a timeout or a rejected call: always ambiguous (classifyBoatError gates on code > 0).
      const kind = r.code !== 0 ? classifyBoatError("create", r) : "error";
      const message = r.code !== 0 ? tailText(text.trim(), 1500) : `t3boat create returned no sandbox: ${tailText(r.stdout, 800)}`;
      // With a sandbox id the VM is always destroyed here, whatever the classification said.
      if (sb) return yield* discardVm(ctx, lease, kind === "ambiguous" ? "error" : kind, message);
      if (kind === "capacity" || kind === "setup") {
        // t3boat refused before creating anything (start limit, size cap, credentials), or confirmed on
        // stderr that it deleted the sandbox of a failed setup; a retained or undeleted sandbox is "ambiguous".
        yield* updateLedger(ctx, (l) => replaceLease(l, { ...settleMinutes(intent, Date.now()), state: "destroyed", error: message }));
        // Retry only an explicit transient transport failure after confirmed deletion.
        if (IS_SWARM_WAVE && kind === "setup" && /^\[t3boat\] setup failed, sandbox deleted:.*\b(?:ECONNRESET|ETIMEDOUT|EAI_AGAIN)\b/m.test(r.stderr)) {
          return vmFail("transient-setup", message);
        }
        return vmFail(kind, message);
      }
      // Unknown whether a VM exists: the intent stays "creating" (no sandbox id) so cleanup reconciles it,
      // and the run stops as vm-recovery-ambiguous instead of treating it as an ordinary failure.
      const unresolved: VmLease = { ...intent, error: message };
      yield* updateLedger(ctx, (l) => replaceLease(l, unresolved));
      return vmFail(
        "vm-recovery-ambiguous",
        `slot ${slotId}: t3boat create ended without a sandbox id and its outcome is unknown (${message}). A VM may exist: inspect \`run-mcp.sh list\` and destroy orphans by hand.`,
        unresolved,
      );
    }
    if (!sb.environmentId || !sb.projectId) {
      return yield* discardVm(ctx, lease, "error", `t3boat create returned no environment/project for ${sb.sandboxId}: ${tailText(r.stdout, 800)}`);
    }
    if (sb.headSha && sb.headSha !== ctx.spec.expectedSha) {
      return yield* discardVm(ctx, lease, "error", `VM ${sb.sandboxId} checked out ${sb.headSha}, expected ${ctx.spec.expectedSha}`);
    }
    const ready: VmLease = { ...lease, environmentId: sb.environmentId, projectId: sb.projectId, workspacePath: sb.workspacePath, state: "ready", error: null };
    yield* updateLedger(ctx, (l) => replaceLease(l, ready));
    return yield* handOut(ctx, ready, "created");
  });
}

/** Parks the slot's ready VM (guarded by owner run and lease generation); a no-op otherwise. */
function parkVm(ctx: VmContext, slotId: string) {
  return Effect.gen(function* () {
    const ledger: VmLedger = yield* readLedger(ctx);
    const lease = latestLease(ledger, slotId);
    if (!lease || lease.ownerRunId !== ctx.runId || lease.state !== "ready" || !lease.sandboxId) return vmOk(lease, "nothing to park");
    const r = yield* promise("t3boat park", () => boatCli(["park", lease.sandboxId as string], 10 * 60_000));
    if (r.code !== 0) {
      const message = tailText(`${r.stderr}${r.stdout}`.trim(), 1000);
      yield* updateLedger(ctx, (l) => replaceLease(l, { ...lease, error: `park failed: ${message}` }));
      return vmFail("error", message, lease);
    }
    const parked: VmLease = { ...settleMinutes(lease, Date.now()), state: "parked", error: null };
    yield* updateLedger(ctx, (l) => replaceLease(l, parked));
    return vmOk(parked);
  });
}

/**
 * Re-activates the slot's VM with a fresh reservation (atomic admission first): a ready VM is renewed
 * in place, a parked one is resumed (boat hands back a NEW environmentId/projectId, recorded on the
 * lease). Resume keeps the create's keep-alive and per-activation --max-ttl.
 */
function resumeVm(ctx: VmContext, slotId: string, desiredMinutes: number) {
  return Effect.gen(function* () {
    const ledger: VmLedger = yield* readLedger(ctx);
    const lease = latestLease(ledger, slotId);
    if (!lease || lease.ownerRunId !== ctx.runId || !lease.sandboxId) return vmFail("error", `no VM lease for slot ${slotId}`);
    if (lease.state !== "ready" && lease.state !== "parked") return vmFail("error", `VM for slot ${slotId} is ${lease.state}`, lease);
    const adm: Admission = yield* admitVm(ctx, slotId, desiredMinutes, false);
    if (!adm.ok) return vmFail("vm-budget", adm.message, lease);
    if (lease.state === "ready") return yield* handOut(ctx, adm.lease, "renewed");
    const r = yield* promise("t3boat resume", () => boatCli(["resume", lease.sandboxId as string], Math.min(RESUME_TIMEOUT_MS, adm.remaining * 60_000)));
    const text = `${r.stderr}\n${r.stdout}`;
    const sb = r.code === 0 ? asSandbox(r.json) : null;
    if (!sb || !sb.environmentId || !sb.projectId) {
      const kind = r.code === 0 ? "error" : classifyBoatError("resume", r);
      const message = tailText(text.trim(), 1500);
      // The provisioning minutes are banked; the lease stays parked.
      yield* updateLedger(ctx, (l) => replaceLease(l, { ...settleMinutes(adm.lease, Date.now()), error: `resume failed: ${message}` }));
      return vmFail(kind, message, lease);
    }
    const ready: VmLease = {
      ...adm.lease,
      environmentId: sb.environmentId,
      projectId: sb.projectId,
      workspacePath: sb.workspacePath ?? lease.workspacePath,
      state: "ready",
      error: null,
    };
    yield* updateLedger(ctx, (l) => replaceLease(l, ready));
    return yield* handOut(ctx, ready, "resumed");
  });
}

/**
 * Replay of a lease left "creating". With a recorded sandbox id the VM is looked up by that id and
 * adopted or discarded. A missing local record alone cannot authorize a replacement. Never guess
 * which parallel slot owns an unclaimed sandbox. Name the candidates for manual cleanup.
 */
function recoverCreate(ctx: VmContext, ledger: VmLedger, intent: VmLease, desiredMinutes: number) {
  return Effect.gen(function* () {
    const initial: VmLease = yield* reconcileReceipt(ctx, intent);
    if (initial.state === "destroyed") return vmFail("setup", initial.error ?? "setup failed", initial);
    const rows: BoatSandbox[] = yield* promise("t3boat list", () => boatList());
    // A slow list may overlap the original command finishing.
    const prior: VmLease = yield* reconcileReceipt(ctx, initial);
    if (prior.state === "destroyed") return vmFail("setup", prior.error ?? "setup failed", prior);
    if (!prior.sandboxId) {
      const ids = unclaimedFor(rows, ledger, prior).map((s) => `${s.sandboxId} (${s.phase}, created ${s.createdAt || "?"})`);
      return vmFail(
        "vm-recovery-ambiguous",
        `slot ${prior.slotId}: a t3boat create started at ${prior.requestedAt} was interrupted before it returned a sandbox id. Unclaimed ${prior.repo}@${prior.expectedSha.slice(0, 12)} sandboxes: ${ids.join(", ") || "none listed yet (the create may still be running)"}. The run does not guess which slot owns one: inspect them with \`run-mcp.sh list\` and destroy orphans by hand.`,
        prior,
      );
    }
    const sb = rows.find((s) => s.sandboxId === prior.sandboxId);
    if (!sb) {
      return vmFail("vm-recovery-ambiguous", `slot ${prior.slotId}: recorded VM absent from local list, awaiting exact-ID cleanup`, prior);
    }
    if (SETUP_PHASES.has(sb.phase)) return vmFail("error", `VM ${sb.sandboxId} for slot ${prior.slotId} is still ${sb.phase} after an interrupted create`, prior);
    const usable =
      (sb.phase === "ready" || sb.phase === "parked") &&
      Boolean(sb.environmentId && sb.projectId) &&
      (!sb.headSha || sb.headSha === prior.expectedSha) &&
      (!sb.expectedSha || sb.expectedSha === prior.expectedSha);
    if (!usable) return yield* discardVm(ctx, prior, "error", `VM ${sb.sandboxId} (${sb.phase}) from an interrupted create is unusable`);
    const adopted: VmLease = {
      ...prior,
      environmentId: sb.environmentId,
      projectId: sb.projectId,
      workspacePath: sb.workspacePath ?? prior.workspacePath,
      state: sb.phase === "parked" ? "parked" : "ready",
      error: null,
    };
    const recorded = adopted.state === "parked" ? settleMinutes(adopted, Date.now()) : adopted;
    yield* updateLedger(ctx, (l) => replaceLease(l, recorded));
    return yield* resumeVm(ctx, prior.slotId, desiredMinutes);
  });
}

/**
 * Hands the slot a running VM with a fresh reservation of up to desiredMinutes: renews a ready lease,
 * resumes a parked one, recovers an interrupted create, or (when opts.create) creates a new VM.
 */
function ensureVm(ctx: VmContext, slotId: string, desiredMinutes: number, opts: { create: boolean; keepAlive: boolean }) {
  return Effect.gen(function* () {
    const ledger: VmLedger = yield* readLedger(ctx);
    const prior = latestLease(ledger, slotId);
    if (prior && prior.ownerRunId === ctx.runId && (prior.state === "ready" || prior.state === "parked")) {
      return (yield* resumeVm(ctx, slotId, desiredMinutes)) as VmStepOut;
    }
    if (prior && prior.ownerRunId === ctx.runId && prior.state === "creating") {
      return (yield* recoverCreate(ctx, ledger, prior, desiredMinutes)) as VmStepOut;
    }
    if (!opts.create) return vmFail("error", prior ? `VM for slot ${slotId} is ${prior.state}` : `no VM lease for slot ${slotId}`, prior);
    return (yield* createVm(ctx, slotId, desiredMinutes, opts.keepAlive)) as VmStepOut;
  });
}

/**
 * Destroys every live lease of the run. Failed deletions stay "delete-failed"; an interrupted create
 * without a sandbox id is only closed when a working `t3boat list` shows no unclaimed candidate and
 * the create has surely timed out. Anything unresolved is returned as a failure, never as destroyed.
 */
function destroyAllVms(ctx: VmContext) {
  return Effect.gen(function* () {
    const ledger: VmLedger = yield* readLedger(ctx);
    const failures: string[] = [];
    let rows: BoatSandbox[] | null = null;
    let listError: string | null = null;
    for (const entry of ledger.leases) {
      if (entry.state === "destroyed" || entry.ownerRunId !== ctx.runId) continue;
      const lease: VmLease = yield* reconcileReceipt(ctx, entry);
      if (lease.state === "destroyed") continue;
      if (!lease.sandboxId) {
        if (rows === null && listError === null) {
          const got: BoatSandbox[] | string = yield* safePromise<BoatSandbox[] | string>("t3boat list", () => boatList(true), (e) => errText(e));
          if (typeof got === "string") listError = got;
          else rows = got;
        }
        if (rows === null) {
          failures.push(`${lease.slotId}: t3boat list failed (${listError}); its interrupted create stays unresolved`);
          continue;
        }
        const current: VmLedger = yield* readLedger(ctx);
        const unclaimed = unclaimedFor(rows, current, lease);
        if (unclaimed.length > 0) {
          const message = `vm-recovery-ambiguous: unclaimed sandboxes ${unclaimed.map((s) => s.sandboxId).join(", ")} may come from the interrupted create of slot ${lease.slotId}; inspect them and destroy orphans by hand`;
          failures.push(message);
          yield* updateLedger(ctx, (l) => replaceLease(l, { ...lease, error: message }));
          continue;
        }
        const ageMs = Date.now() - Date.parse(lease.requestedAt);
        if (!(ageMs > CREATE_TIMEOUT_MS + 5 * 60_000)) {
          const deadline = Date.parse(lease.requestedAt) + CREATE_TIMEOUT_MS + 5 * 60_000;
          const when = Number.isFinite(deadline) ? new Date(deadline).toISOString() : "unknown";
          failures.push(`${lease.slotId}: create outcome unknown; waiting for a receipt or reconciliation after ${when}`);
          continue;
        }
        yield* updateLedger(ctx, (l) =>
          replaceLease(l, { ...settleMinutes(lease, Date.now()), state: "destroyed", error: lease.error ?? "never created: no unclaimed sandbox in t3boat list after the create timeout" }),
        );
        continue;
      }
      const id = lease.sandboxId;
      const res: { ok: boolean; message: string } = yield* safePromise("destroy VM", () => destroyOne(id), (e) => ({ ok: false, message: errText(e) }));
      const now = Date.now();
      if (res.ok) {
        yield* updateLedger(ctx, (l) => replaceLease(l, { ...settleMinutes(lease, now), state: "destroyed", error: null }));
      } else {
        failures.push(`${lease.slotId} (${id}): ${res.message}`);
        // The VM may still run: a delete-failed lease keeps its activation, so its minutes stay committed.
        yield* updateLedger(ctx, (l) => replaceLease(l, { ...lease, state: "delete-failed", error: res.message }));
      }
    }
    return { ok: failures.length === 0, failures };
  });
}
