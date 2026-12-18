// Reject invalid authority before looking up a project, reading a brief or renting a VM.
// The child repeats SWARM preflight under the live policy before it can publish.
function cardProblem(c: Card, now: number): string | null {
  if (!validMissionId(c) || c.repo.split("/").includes(".")) return "Invalid repository or mission ID";
  if (!c.project.trim() || !c.goal.trim()) return "Mission needs a project and a goal";
  if (!/^[\w][\w./-]*$/.test(c.trunk) || c.trunk.includes("..") || c.trunk.endsWith("/") || c.trunk.includes("//"))
    return "Invalid mission trunk";
  if (!SHA_RE.test(c.briefSha) || c.briefPath.split("/").some(part => !part.trim() || part === "." || part === ".." || /[\\\x00-\x1f]/.test(part)))
    return "Expected a repository-relative brief path and a full commit SHA";

  // Date.parse accepts local times and normalizes impossible dates such as February 30.
  const stamp = /^(\d{4}-\d\d-\d\d)T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/.exec(c.deadlineAt);
  if (!stamp || !(Date.parse(c.deadlineAt) > now) || new Date(stamp[1]).toISOString().slice(0, 10) !== stamp[1])
    return "Expected a future ISO 8601 deadline with timezone";

  const limits: Array<[string, number, number, number]> = [
    ["maxWaves", c.maxWaves, 1, 32],
    ["maxWorkers", c.maxWorkers, 1, MAX_WORKERS_CAP],
    ["waveVmCreates", c.waveVmCreates, 1, MAX_VM_CREATES_CAP],
    ["waveVmMinutes", c.waveVmMinutes, MIN_VM_MINUTES_BUDGET, MAX_VM_MINUTES_CAP],
    ["maxVmCreates", c.maxVmCreates, c.waveVmCreates, Number.MAX_SAFE_INTEGER],
    ["maxVmMinutes", c.maxVmMinutes, c.waveVmMinutes, Number.MAX_SAFE_INTEGER],
  ];
  for (const [name, n, min, max] of limits) {
    if (!Number.isSafeInteger(n) || n < min || n > max) return `Invalid mission limit: ${name}`;
  }
  return goalProblems(c.acceptanceCriteria, c.maxStages)[0] ?? null;
}

async function missionTip(repo: string, trunk: string): Promise<{ tip: string; policy: string; isolation: string }> {
  const meta = JSON.parse(await runCmd("gh", ["api", `repos/${repo}`], 20_000));
  if (meta.full_name?.toLowerCase() !== repo.toLowerCase() || meta.default_branch !== trunk)
    throw new Error("Expected the approved repository and its default branch");

  // Qualify the branch to disambiguate a tag of the same name.
  const tip = await runCmd("gh", ["api", `repos/${repo}/git/ref/heads/${trunk}`, "--jq", ".object.sha"], 20_000);
  if (!SHA_RE.test(tip)) throw new Error("Cannot pin remote tip");
  const rules = extractMergeRulesBlock(await readAgentsMd(repo, tip));
  if (!rules.block || mergeRulesProblems(rules).length || rules.keys.who !== "swarm" || rules.keys["deploy-on-merge"] !== "no")
    throw new Error("Mission requires valid SWARM merge rules, pinned verify and deploy-on-merge: no");

  const isolation = rules.keys["qa-isolation"]?.trim() ?? "";
  const isT3 = /t3code/i.test([repo, meta.parent?.full_name, rules.keys["upstream-repo"]].join(" "));
  const homes = [...isolation.matchAll(/(?:^|\s)(?:T3CODE_HOME=|--base-dir[= ])(\S+)/g)];
  if (isT3 && (homes.length !== 1 || !/^\/[\w./-]+$/.test(homes[0][1]) ||
      homes[0][1].split("/").some(part => part === ".." || part === ".t3") || path.resolve(homes[0][1]) === "/"))
    throw new Error("T3 fork requires qa-isolation with a separate T3CODE_HOME or --base-dir");
  return { tip, policy: rules.block, isolation };
}

async function missionSetup(c: Card) {
  if (!missionEnabled()) throw new Error("Mission disabled on this host");
  const problem = cardProblem(c, Date.now());
  if (problem) throw new Error(problem);
  const { project } = await resolveT3Project(c.project, c.repo);
  const row = (await listT3Projects()).find(p => p.project_id === project);
  if (!project || !row || await readOriginRepo(row.workspace_root) !== c.repo.toLowerCase())
    throw new Error("Mission requires a registered T3 project whose origin matches the approved repository");

  const live = await missionTip(c.repo, c.trunk);
  const briefPath = c.briefPath.split("/").map(encodeURIComponent).join("/");
  const file = JSON.parse(await runCmd("gh", ["api", `repos/${c.repo}/contents/${briefPath}?ref=${c.briefSha}`], 20_000));
  if (file.type !== "file" || file.encoding !== "base64" || typeof file.content !== "string" || file.size > 32_000)
    throw new Error("Mission brief must be a file of at most 32000 bytes");
  const bytes = Buffer.from(file.content, "base64");
  const brief = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  if (bytes.length !== file.size || !brief.trim() || brief.includes("\0")) throw new Error("Invalid or empty mission brief");
  return { ...live, project, brief };
}
