// ---------- T3 project resolution ----------

interface T3ProjectRow {
  project_id: string;
  title: string;
  workspace_root: string;
}

function normalizeGitHubRepo(remoteUrl: string): string | null {
  const trimmed = remoteUrl.trim().replace(/\.git$/i, "").replace(/\/+$/, "");
  const httpsMatch = trimmed.match(/^https?:\/\/(?:[^@]+@)?github\.com\/([^/]+\/[^/]+)$/i);
  if (httpsMatch) return httpsMatch[1].toLowerCase();
  const sshMatch = trimmed.match(/^git@github\.com:([^/]+\/[^/]+)$/i);
  if (sshMatch) return sshMatch[1].toLowerCase();
  const sshUrlMatch = trimmed.match(/^ssh:\/\/git@github\.com\/([^/]+\/[^/]+)$/i);
  if (sshUrlMatch) return sshUrlMatch[1].toLowerCase();
  return null;
}

function slugifyProjectName(name: string): string {
  return name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

async function listT3Projects(): Promise<ReadonlyArray<T3ProjectRow>> {
  const dbPath = path.join(os.homedir(), ".t3", "userdata", "statev2.sqlite");
  const raw = await runCmd(
    "sqlite3",
    ["-readonly", "-json", "-cmd", ".timeout 3000", dbPath, "SELECT project_id, title, workspace_root FROM projection_projects WHERE deleted_at IS NULL;"],
    10_000,
  );
  if (!raw) return [];
  const parsed = JSON.parse(raw) as unknown;
  if (!Array.isArray(parsed)) return [];
  return parsed.filter(
    (row): row is T3ProjectRow =>
      !!row &&
      typeof row === "object" &&
      typeof (row as T3ProjectRow).project_id === "string" &&
      typeof (row as T3ProjectRow).title === "string" &&
      typeof (row as T3ProjectRow).workspace_root === "string",
  );
}

async function readOriginRepo(workspaceRoot: string): Promise<string | null> {
  try {
    return normalizeGitHubRepo(await runCmd("git", ["-C", workspaceRoot, "remote", "get-url", "origin"], 5_000));
  } catch {
    return null;
  }
}

async function resolveT3Project(rawProject: string, repo: string): Promise<{ project: string | null; error: string | null }> {
  const trimmed = rawProject.trim();
  const projects = await listT3Projects();
  if (projects.length === 0) {
    return trimmed ? { project: trimmed, error: null } : { project: null, error: "No T3 projects found and input.project was empty." };
  }
  const byId = projects.find((p) => p.project_id === trimmed);
  if (byId) return { project: byId.project_id, error: null };
  const normPathInput = trimmed.replace(/\/+$/, "");
  if (normPathInput.startsWith("/")) {
    const byPath = projects.find((p) => p.workspace_root.replace(/\/+$/, "") === normPathInput);
    if (byPath) return { project: byPath.project_id, error: null };
  }
  const targetRepo = repo.trim().toLowerCase();
  const repoName = targetRepo.includes("/") ? targetRepo.split("/")[1] : targetRepo;
  const inputLower = trimmed.toLowerCase();
  const inputSlug = slugifyProjectName(trimmed);
  const matchesHint = (p: T3ProjectRow): boolean => {
    if (!inputLower) return false;
    const base = path.basename(p.workspace_root.replace(/\/+$/, "")).toLowerCase();
    return (
      p.title.trim().toLowerCase() === inputLower ||
      (inputSlug.length > 0 && slugifyProjectName(p.title) === inputSlug) ||
      base === inputLower ||
      (inputSlug.length > 0 && slugifyProjectName(base) === inputSlug)
    );
  };
  if (targetRepo.includes("/")) {
    const withRemotes = await Promise.all(projects.map(async (p) => ({ project: p, originRepo: await readOriginRepo(p.workspace_root) })));
    const remoteMatches = withRemotes.filter((e) => e.originRepo === targetRepo).map((e) => e.project);
    if (remoteMatches.length === 1) return { project: remoteMatches[0].project_id, error: null };
    if (remoteMatches.length > 1) return { project: (remoteMatches.find(matchesHint) ?? remoteMatches[0]).project_id, error: null };
  }
  const hintMatches = projects.filter(matchesHint);
  if (hintMatches.length === 1) return { project: hintMatches[0].project_id, error: null };
  if (hintMatches.length > 1 && repoName) {
    const byRepoBase = hintMatches.find((p) => path.basename(p.workspace_root.replace(/\/+$/, "")).toLowerCase() === repoName);
    if (byRepoBase) return { project: byRepoBase.project_id, error: null };
  }
  const available = projects.map((p) => `${p.title} (${p.project_id} -> ${p.workspace_root})`).join("; ");
  return { project: null, error: `Project "${rawProject}" (repo "${repo}") did not match any registered T3 project. Registered: ${available}` };
}
