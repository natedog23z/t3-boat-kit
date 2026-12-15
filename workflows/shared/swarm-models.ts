// ---------- Models ----------

interface ModelSelection {
  instanceId: string;
  model: string;
  options: Array<{ id: string; value: string }>;
}

interface SwarmModelSet {
  planner: ModelSelection;
  worker: ModelSelection;
  workerEscalation: ModelSelection;
  qaUi: ModelSelection;
  qaSystems: ModelSelection;
  upstreamSync: ModelSelection;
}

type ModelProfile = "multi-model" | "claude-codex" | "claude-only";
type WorkerPreset = "default" | "persistent";

const neon = (level: "medium" | "high" = "medium", modelId = "gemini-4-neon"): ModelSelection => ({
  instanceId: "antigravity",
  model: modelId,
  options: [{ id: "thought_level", value: level }],
});

const claudeModel = (modelId: string, effort: "medium" | "high"): ModelSelection => ({
  instanceId: "claudeAgent",
  model: modelId,
  options: [{ id: "effort", value: effort }],
});

const codex = (modelId: string, effort: "medium" | "high" | "persistent" = "high"): ModelSelection => ({
  instanceId: "codex",
  model: modelId,
  options: [{ id: "reasoningEffort", value: effort }],
});

const SONNET = "claude-sonnet-5-5";
const OPUS = "claude-opus-5-5";
const ASTRA = "gpt-6.3-astra";
const PERSISTENT_WORKER = codex(ASTRA, "persistent");

function resolveQaOverride(modelId: string): ModelSelection {
  if (modelId.startsWith("gemini-")) return neon("medium", modelId);
  if (modelId.startsWith("claude-")) return claudeModel(modelId, "high");
  return codex(modelId, "high");
}

const MODEL_PROFILES: Record<ModelProfile, SwarmModelSet> = {
  "multi-model": {
    planner: neon("medium"),
    worker: claudeModel(SONNET, "high"),
    workerEscalation: claudeModel(OPUS, "high"),
    qaUi: neon("medium"),
    qaSystems: codex(ASTRA, "high"),
    upstreamSync: codex(ASTRA, "high"),
  },
  "claude-codex": {
    planner: claudeModel(OPUS, "medium"),
    worker: claudeModel(SONNET, "high"),
    workerEscalation: claudeModel(OPUS, "high"),
    qaUi: codex(ASTRA, "high"),
    qaSystems: codex(ASTRA, "high"),
    upstreamSync: codex(ASTRA, "high"),
  },
  "claude-only": {
    planner: claudeModel(OPUS, "medium"),
    worker: claudeModel(SONNET, "high"),
    workerEscalation: claudeModel(OPUS, "high"),
    qaUi: claudeModel(OPUS, "high"),
    qaSystems: claudeModel(OPUS, "high"),
    upstreamSync: claudeModel(OPUS, "high"),
  },
};

function asModelSelection(raw: unknown): ModelSelection | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.instanceId !== "string" || !r.instanceId.trim()) return null;
  if (typeof r.model !== "string" || !r.model.trim()) return null;
  const options: Array<{ id: string; value: string }> = [];
  if (r.options !== undefined) {
    if (!Array.isArray(r.options)) return null;
    for (const o of r.options) {
      if (!o || typeof o !== "object") return null;
      const { id, value } = o as Record<string, unknown>;
      if (typeof id !== "string" || typeof value !== "string") return null;
      options.push({ id, value });
    }
  }
  return { instanceId: r.instanceId.trim(), model: r.model.trim(), options };
}

/**
 * Reads ~/.config/t3-workflow/local.json (fail-open, same shape as run-epic):
 *   { "modelProfile": "multi-model" | "claude-codex" | "claude-only",
 *     "models": { "planner", "worker", "workerEscalation", "qa", "upstreamSync", "builder": {instanceId, model, options?} } }
 * "worker" falls back to "builder" when unset. Precedence: input.qaModel (QA only) / input.workerPreset
 * ("persistent" -> Astra 6.3 persistent for first-pass worker) -> models.<role> -> modelProfile -> multi-model.
 * Without an explicit qa model, UI waves on greenfield repos get the profile's UI QA model and every other wave
 * the systems QA model (Astra 6.3 in multi-model).
 */
async function resolveModels(qaModelOverride: string | undefined, workerPreset?: WorkerPreset) {
  let config: Record<string, unknown> = {};
  try {
    const raw = await readFile(path.join(os.homedir(), ".config", "t3-workflow", "local.json"), "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) config = parsed as Record<string, unknown>;
  } catch {
    config = {};
  }
  const isProfile = (v: unknown): v is ModelProfile => typeof v === "string" && v in MODEL_PROFILES;
  const profile: ModelProfile = isProfile(config.modelProfile)
    ? config.modelProfile
    : isProfile(config.models)
      ? config.models
      : "multi-model";
  const base = MODEL_PROFILES[profile];
  const overrides =
    config.models && typeof config.models === "object" && !Array.isArray(config.models)
      ? (config.models as Record<string, unknown>)
      : {};
  const plannerOverride = asModelSelection(overrides.planner);
  const qaOverride = qaModelOverride?.trim() ? resolveQaOverride(qaModelOverride.trim()) : asModelSelection(overrides.qa);
  const defaultWorker = asModelSelection(overrides.worker) ?? asModelSelection(overrides.builder) ?? base.worker;
  return {
    profile,
    plannerExplicit: plannerOverride !== null,
    planner: plannerOverride ?? base.planner,
    worker: workerPreset === "persistent" ? PERSISTENT_WORKER : defaultWorker,
    workerEscalation: asModelSelection(overrides.workerEscalation) ?? base.workerEscalation,
    qaExplicit: qaOverride !== null,
    qaUi: qaOverride ?? base.qaUi,
    qaSystems: qaOverride ?? base.qaSystems,
    upstreamSync: asModelSelection(overrides.upstreamSync) ?? base.upstreamSync,
  };
}
