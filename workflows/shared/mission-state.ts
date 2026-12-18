const missionEnrollment = path.join(os.homedir(), ".config/t3-workflow/mission.enabled");
const missionEnabled = () => existsSync(missionEnrollment);
const MissionCard = Schema.Struct({
  repo: Schema.String, project: Schema.String, missionId: Schema.String, trunk: Schema.String,
  briefPath: Schema.String, briefSha: Schema.String, goal: Schema.String,
  acceptanceCriteria: Schema.Array(Criterion), deadlineAt: Schema.String,
  maxWaves: Schema.Number, maxStages: Schema.Number, maxWorkers: Schema.Number,
  maxVmCreates: Schema.Number, maxVmMinutes: Schema.Number,
  waveVmCreates: Schema.Number, waveVmMinutes: Schema.Number,
  vmSize: Schema.Literals(["small", "medium"]),
});
const MissionDecision = Schema.Struct({
  action: Schema.Literals(["wave", "final-qa", "stop"]),
  reason: Schema.String, objective: Schema.String, criterionIds: Schema.Array(Schema.String),
});
const MissionCommand = Schema.Struct({
  repo: Schema.String, missionId: Schema.String, requestId: Schema.String,
  expectedRevision: Schema.Number, text: Schema.optional(Schema.String),
  action: Schema.Literals(["pause", "resume", "stop", "steer"]),
});
const MissionSlot = Schema.Struct({
  repo: Schema.String, missionId: Schema.String, slot: Schema.Number, token: Schema.String,
});
type Card = typeof MissionCard.Type;
type Slot = typeof MissionSlot.Type;
type Decision = typeof MissionDecision.Type;
type MissionBinding = { context: string; key: string; trunk: string; tip: string; policy: string; deadline: number };
type MissionState = {
  owner: string; brief: string; card: Card; policy: string; tip: string; revision: number;
  phase: string; waitName: string; paused: boolean; stopping: boolean; steering: string; steeringRevision: number;
  vmCreatesLeft: number; vmMinutesLeft: number; reason: string;
  active: null | { slot: number; token: string; steeringRevision: number; input: typeof RunSwarmInput.Type;
    child: string | null; candidate: string | null; publishingUntil: number; cleaned: boolean };
  history: Array<typeof RunSwarmResult.Type & { objective: string; steeringRevision: number }>;
  finalQa: QaVerdictT | null; requests: Array<{ id: string; digest: string; revision: number; message: string; waitName: string }>;
};
const missionKey = (c: {repo:string;missionId:string}) => `mission/v1/${c.repo.toLowerCase()}/${c.missionId}`;
const missionLock = (c: Card) => store.entry(`mission-owner/${c.repo.toLowerCase()}/${c.trunk}`, Schema.String);
const missionEntry = (key: string) => store.entry(key, Schema.String);
const validMissionId = (c: {repo:string;missionId:string}) =>
  REPO_RE.test(c.repo) && !c.repo.includes("..") && /^[a-z][a-z0-9-]{0,39}$/.test(c.missionId);
const expired = (s: MissionState) => Date.now() >= Date.parse(s.card.deadlineAt);
const terminal = (s: MissionState) => ["complete","blocked","incomplete","cancelled"].includes(s.phase);

function missionModels() {
  return { ...MODEL_PROFILES["multi-model"], profile: "multi-model" as const,
    planner: neon("high"), plannerExplicit: true, worker: claudeModel(OPUS, "high"),
    workerEscalation: claudeModel(OPUS, "high"), qaExplicit: true, qaUi: codex(ASTRA), qaSystems: codex(ASTRA) };
}

// Keep store transactions free of network calls. v1 records are scoped to one host.
function loadMission(key: string) {
  return Effect.map(missionEntry(key).get, (v: any): MissionState | null =>
    Option.isSome(v) ? JSON.parse(v.value) : null);
}
function changeMission<A>(key: string, f: (s: MissionState) => A) {
  return store.transaction(Effect.gen(function* () {
    const s: MissionState | null = yield* loadMission(key);
    if (!s) return null;
    const result = f(s);
    yield* missionEntry(key).set(JSON.stringify(s));
    return result;
  }));
}
function missionPermit(m: MissionBinding, child: string, candidate?: string) {
  return changeMission(m.key, s => {
    if (!missionEnabled() || s.active?.child !== child || terminal(s) || expired(s) || s.stopping) return false;
    if (candidate) {
      if (s.active.publishingUntil > Date.now() || (s.active.candidate && s.active.candidate !== candidate)) return false;
      s.active.candidate = candidate;
      // Refinery has a 20 minute process timeout. Keep the claim for the
      // full window after interruption, even if the remote still shows the base.
      s.active.publishingUntil = Date.now() + 21 * 60_000;
    }
    return true;
  });
}
function progress(s: MissionState) {
  return ["mission",s.revision,s.phase,s.active?.slot ?? s.history.length,s.card.maxWaves,
    s.vmCreatesLeft,s.vmMinutesLeft,s.history.at(-1)?.publishedSha ?? "none",s.steeringRevision].join("/");
}
function canReserve(s: MissionState) {
  return s.history.length < s.card.maxWaves && s.vmCreatesLeft >= s.card.waveVmCreates &&
    s.vmMinutesLeft >= s.card.waveVmMinutes && Date.parse(s.card.deadlineAt)-Date.now() >= MIN_VM_MINUTES_BUDGET*60000;
}

function claimMission(card: Card, owner: string, policy: string, tip: string, brief: string) {
  const key = missionKey(card);
  return store.transaction(Effect.gen(function* () {
    const existing = yield* loadMission(key);
    if (existing) return existing.owner === owner;
    const lock = missionLock(card);
    if (Option.isSome(yield* lock.get) || cardProblem(card, Date.now()) || !missionEnabled()) return false;
    const state: MissionState = {
      card, owner, tip, policy, brief, revision: 1, phase: "deciding", reason: "",
      waitName: "", paused: false, stopping: false, steering: "", steeringRevision: 0,
      vmCreatesLeft: card.maxVmCreates, vmMinutesLeft: card.maxVmMinutes,
      active: null, history: [], requests: [], finalQa: null,
    };
    yield* lock.set(owner);
    yield* missionEntry(key).set(JSON.stringify(state));
    return true;
  }));
}

function reserveWave(s: MissionState, revision: number, d: Decision) {
  const c = s.card;
  // A crash after committing the reservation but before journalling the step must reuse it.
  if (s.active) return s.active;
  if (revision !== s.revision || s.paused || s.stopping || terminal(s) || !canReserve(s) || !missionEnabled()) return null;
  const criteria = c.acceptanceCriteria.filter(x => d.criterionIds.includes(x.id));
  if (d.action !== "wave" || !d.objective.trim() || !criteria.length || criteria.length !== d.criterionIds.length) return null;
  const slot = s.history.length + 1;
  const slug = `mission-${c.missionId}-${slot}`;
  s.vmCreatesLeft -= c.waveVmCreates;
  s.vmMinutesLeft -= c.waveVmMinutes;
  s.phase = "running";
  s.revision++;
  s.active = {
    slot, steeringRevision: s.steeringRevision, token: randomBytes(24).toString("hex"), child: null, cleaned: false, candidate: null, publishingUntil: 0,
    input: {
      project: c.project, repo: c.repo, itemId: slug, waveSlug: slug, attempt: 1,
      title: slug, goal: [d.objective, s.steering].join("\n"), acceptanceCriteria: criteria,
      vmSize: c.vmSize, maxStages: c.maxStages, maxWorkers: c.maxWorkers,
      maxVmCreates: c.waveVmCreates, maxVmMinutes: c.waveVmMinutes,
    },
  };
  return s.active;
}

function applyControl(s: MissionState, cmd: typeof MissionCommand.Type) {
  const prior = s.requests.find(x => x.id === cmd.requestId);
  const digest = createHash("sha256").update(JSON.stringify([cmd.action,cmd.expectedRevision,cmd.text ?? ""])).digest("hex");
  if (prior) return prior.digest === digest
    ? { accepted: true, revision: prior.revision, message: prior.message, waitName: prior.waitName }
    : { accepted: false, revision: s.revision, message: "Conflicting request ID" };
  const reject = (message: string) => ({ accepted: false, revision: s.revision, message });
  if (terminal(s) || s.stopping || s.revision !== cmd.expectedRevision) return reject("Closed or stale revision");
  if (cmd.action !== "stop" && (expired(s) || !missionEnabled())) return reject("Expired or disabled");
  let message = "";
  switch (cmd.action) {
    case "stop":
      s.phase = "stopping"; s.stopping = true; message = "Cancellation requested, check cleanup"; break;
    case "pause":
      s.paused = true; message = s.active ? "Pause after current wave" : "Pause at next decision"; break;
    case "resume":
      if (!s.paused) return reject("No pause requested");
      s.paused = false; message = "Resume approved"; break;
    case "steer": {
      const next = s.history.length + (s.active ? 2 : 1);
      if (!cmd.text?.trim() || cmd.text.length > 2000 || next > s.card.maxWaves || !canReserve(s))
        return reject("No available slot or invalid steering");
      s.steering = cmd.text.trim();
      s.steeringRevision++;
      message = `Steering revision ${s.steeringRevision} applies from wave ${next} if needed`;
      break;
    }
  }
  s.revision++;
  const waitName = s.waitName;
  s.requests.push({ id: cmd.requestId, digest, revision: s.revision, message, waitName });
  return { accepted: true, revision: s.revision, message, waitName };
}
