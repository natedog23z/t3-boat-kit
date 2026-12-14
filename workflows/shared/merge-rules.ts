const FENCE_RE = /^\s{0,3}(`{3,}|~{3,})(.*)$/;
const MERGE_HEADING_RE = /^\s{0,3}##\s+Merge rules\s*#*\s*$/i;
const SECTION_END_RE = /^\s{0,3}#{1,2}\s/;
const KEY_LINE_RE = /^\s*[-*]\s+([A-Za-z][A-Za-z0-9-]*)\s*:\s*(.*)$/;

interface MergeRules {
  found: boolean;
  block: string | null;
  keys: Record<string, string>;
  duplicateKeys: string[];
  headingLines: number[];
  fencedHeadingLines: number[];
  malformedLines: number[];
}

/** Same contract as scripts/lib/allowlist.mjs: a repeated key keeps its FIRST value and is listed in duplicateKeys. */
function extractMergeRulesBlock(agentsMdText: string | null): MergeRules {
  const empty: MergeRules = { found: false, block: null, keys: {}, duplicateKeys: [], headingLines: [], fencedHeadingLines: [], malformedLines: [] };
  if (typeof agentsMdText !== "string") return empty;
  const lines = agentsMdText.replace(/\r\n?/g, "\n").split("\n");
  let fence: string | null = null;
  const sections: Array<{ start: number; lines: string[] }> = [];
  const fencedHeadingLines: number[] = [];
  let current: { start: number; lines: string[] } | null = null;
  lines.forEach((line, idx) => {
    const f = line.match(FENCE_RE);
    let fenceLine = false;
    if (f && !fence) {
      fence = f[1];
      fenceLine = true;
    } else if (f && fence && f[1][0] === fence[0] && f[1].length >= fence.length && f[2].trim() === "") {
      fence = null;
      fenceLine = true;
    }
    if (!fenceLine && !fence && MERGE_HEADING_RE.test(line)) {
      current = { start: idx, lines: [line] };
      sections.push(current);
      return;
    }
    if (!fenceLine && fence === null && SECTION_END_RE.test(line)) {
      current = null;
      return;
    }
    if (!fenceLine && fence && MERGE_HEADING_RE.test(line)) fencedHeadingLines.push(idx + 1);
    if (current) current.lines.push(line);
  });
  if (sections.length === 0) return { ...empty, fencedHeadingLines };
  const normalize = (ls: string[]) => {
    const out = ls.map((l) => l.replace(/[ \t]+$/, ""));
    while (out.length > 0 && out[out.length - 1] === "") out.pop();
    return out.join("\n");
  };
  const keys: Record<string, string> = {};
  const duplicateKeys: string[] = [];
  const malformedLines: number[] = [];
  const first = sections[0];
  first.lines.slice(1).forEach((line, i) => {
    if (line.trim() === "") return;
    const m = line.match(KEY_LINE_RE);
    if (!m) {
      malformedLines.push(first.start + i + 2);
      return;
    }
    const key = m[1].toLowerCase();
    if (Object.hasOwn(keys, key)) {
      if (!duplicateKeys.includes(key)) duplicateKeys.push(key);
      return;
    }
    keys[key] = m[2].trim();
  });
  return {
    found: true,
    block: sections.map((s) => normalize(s.lines)).join("\n\n"),
    keys,
    duplicateKeys,
    headingLines: sections.map((s) => s.start + 1),
    fencedHeadingLines,
    malformedLines,
  };
}

// Accept older subscriber keys. SWARM also requires a pinned verify command.
const MERGE_RULE_KEYS = [
  "who",
  "conditions",
  "deploy-on-merge",
  "docs-only-qa-exemption",
  "status-only-qa-exemption",
  "verify",
  "affected-verify",
  "verify-location",
  "prepare",
  "upstream-repo",
  "upstream-branch",
  "mirror-branch",
  "lab-dirs",
  "qa-isolation",
];
const MERGE_RULE_REQUIRED = ["who", "conditions", "deploy-on-merge"];

/** Structural problems fail closed. Each workflow applies its own who and deploy policy. */
function mergeRulesProblems(rules: MergeRules, mode: "epic" | "swarm" = "swarm"): string[] {
  const p: string[] = [];
  if (rules.headingLines.length > 1) p.push(`${rules.headingLines.length} "## Merge rules" headings (lines ${rules.headingLines.join(", ")})`);
  if (rules.fencedHeadingLines.length > 0) p.push(`a "## Merge rules" heading inside a code fence (line ${rules.fencedHeadingLines.join(", ")})`);
  if (rules.malformedLines.length > 0) p.push(`lines that are not "- key: value" (line ${rules.malformedLines.join(", ")})`);
  if (rules.duplicateKeys.length > 0) p.push(`duplicate keys: ${rules.duplicateKeys.join(", ")}`);
  const unknown = Object.keys(rules.keys).filter((k) => !MERGE_RULE_KEYS.includes(k));
  if (unknown.length > 0) p.push(`unknown keys: ${unknown.join(", ")}`);
  const required = mode === "swarm" ? [...MERGE_RULE_REQUIRED, "verify"] : MERGE_RULE_REQUIRED;
  const missing = required.filter((k) => !(rules.keys[k] ?? "").trim());
  if (missing.length > 0) p.push(`missing required keys: ${missing.join(", ")}`);
  const location = rules.keys["verify-location"];
  if (location !== undefined && location !== "boat" && location !== "local") {
    p.push("verify-location must be boat or local");
  }
  return p;
}
