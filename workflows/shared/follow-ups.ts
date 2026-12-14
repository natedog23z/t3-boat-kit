// A retry can follow a partial batch.
async function fileFollowUps(repo: string, tag: string, items: readonly (typeof QaFinding.Type)[], intro: string, timeoutMs: number) {
  const raw = await runCmd("gh", [
    "issue", "list", "--repo", repo, "--state", "all", "--search", `"[${tag}]" in:title`,
    "--json", "title,url", "--limit", "200",
  ], 30_000);
  const existing = new Map<string, string>();
  const issues = JSON.parse(raw);
  if (!Array.isArray(issues)) throw new Error("Invalid gh issue list response");
  for (const issue of issues) {
    if (typeof issue?.title !== "string") throw new Error("Missing title in gh issue list");
    existing.set(issue.title, issue.url ?? "");
  }

  const created = new Set<string>();
  const seen = new Set<string>();
  for (const item of items) {
    const key = item.title.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const issueTitle = `[${tag}] follow-up (${item.severity}): ${item.title}`.slice(0, 200);
    if (existing.has(issueTitle)) {
      const url = existing.get(issueTitle);
      if (url) created.add(url);
      continue;
    }
    const body = [
      intro,
      "",
      `- **Severity:** \`${item.severity}\``,
      `- **Repro:** ${item.repro}`,
      `- **Actual:** ${item.actual}`,
      `- **Expected:** ${item.expected}`,
      `- **Files:** ${item.files.join(", ") || "n/a"}`,
    ].join("\n");
    const url = await runCmd("gh", ["issue", "create", "--repo", repo, "--title", issueTitle, "--body", body], timeoutMs);
    existing.set(issueTitle, url);
    if (url) created.add(url);
  }
  return [...created];
}
