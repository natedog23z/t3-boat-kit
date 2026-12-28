// Shared, pure path-allowlist and merge-rules helpers for t3-boat-kit scripts.
// Zero dependencies; Node >= 23.6. No I/O: every function takes strings and returns values.
//
// scripts/refinery-land.mjs uses these helpers to read allowlists and the "## Merge rules" section.
// scripts/thread-mission.mjs uses mergePolicy and allowedPublishModes for its landing ceiling.
//
// Allowlist entries are repo-relative paths. An entry names a file or a directory: it covers
// itself and everything under it. A trailing "/" only makes the directory intent explicit, and
// "dir/**" means the same as "dir/". Any other glob character (* ? [ ]) is rejected.

// Rules for touched files. A plan may also name a directory.
export const PROTECTED_PATHS = [
  { re: /^agents\.md$/i, label: "AGENTS.md" },
  { re: /^\.github\//i, label: ".github/**" },
  { re: /^tsconfig[^/]*\.json$/i, label: "root tsconfig*.json" },
  { re: /^vitest\.config\.[^/]+$/i, label: "root vitest.config.*" },
  { re: /^\.?eslint[^/]*$/i, label: "root eslint*" },
  { re: /^biome\.jsonc?$/i, label: "root biome.json" },
];

const GLOB_RE = /[*?[\]]/;

/** Normalizes one allowlist entry or touched path: trims, drops a leading "./", turns a trailing "/**" into "/". */
export function normPath(p) {
  let s = String(p ?? "").trim();
  while (s.startsWith("./")) s = s.slice(2);
  if (s.endsWith("/**")) s = s.slice(0, -2);
  return s;
}

/** True when the (already normalized) path still holds a glob character. */
export function hasGlobChars(p) {
  return GLOB_RE.test(String(p ?? ""));
}

const fold = (s, caseInsensitive) => (caseInsensitive ? s.toLowerCase() : s);

// `under` is true when `p` equals `entry` or sits below it as a directory.
function isUnder(p, entry) {
  if (p === entry) return true;
  const dir = entry.endsWith("/") ? entry : `${entry}/`;
  return p.startsWith(dir);
}

/**
 * Two allowlist entries overlap when they are equal or one sits under the other.
 * This is a string rule on the entries themselves, so a file that does not exist yet under an
 * allowlisted directory still overlaps. Case-folded by default so `Button.tsx` and
 * `button.tsx` collide, as they do on macOS and Windows file systems.
 */
export function entriesOverlap(a, b, { caseInsensitive = true } = {}) {
  const x = fold(normPath(a), caseInsensitive);
  const y = fold(normPath(b), caseInsensitive);
  if (!x || !y) return false;
  return isUnder(x, y) || isUnder(y, x);
}

/**
 * True when `p` equals, or sits under, any entry in `entries` (subset or equality).
 */
export function coveredBy(p, entries, { caseInsensitive = true } = {}) {
  const x = fold(normPath(p), caseInsensitive);
  if (!x) return false;
  return (entries ?? []).some((e) => {
    const y = fold(normPath(e), caseInsensitive);
    return y !== "" && isUnder(x, y);
  });
}

/**
 * True when `p` names exactly the same file as an entry in `exactEntries`. Directory prefixes never
 * match: `["src"]` and `["src/"]` do not cover `src/foo.ts`. Entries ending in "/" (or "/**" before normalizing) never match.
 */
export function coveredByExact(p, exactEntries, { caseInsensitive = true } = {}) {
  const x = fold(normPath(p), caseInsensitive);
  if (!x || x.endsWith("/")) return false;
  return (exactEntries ?? []).some((e) => {
    const y = fold(normPath(e), caseInsensitive);
    return y !== "" && !y.endsWith("/") && x === y;
  });
}

/**
 * Validates a wave plan's slices: every slice needs a slug and a non-empty allowlist without
 * globs (a trailing "/**" is allowed and normalized), and allowlists must be pairwise disjoint
 * (case-folded). Returns a list of violations; an empty list means the plan is sound.
 *
 *   findDisjointViolations([{ slug: "a", allowlist: ["src/a/"] }, ...])
 *   -> [{ code, message, slugs?, entries? }]
 */
export function findDisjointViolations(slices) {
  const violations = [];
  const list = Array.isArray(slices) ? slices : [];
  const seen = new Set();
  const clean = [];
  list.forEach((s, idx) => {
    const slug = typeof s?.slug === "string" && s.slug.trim() ? s.slug.trim() : null;
    if (!slug) {
      violations.push({ code: "missing-slug", message: `slice #${idx + 1} has no slug` });
    } else if (seen.has(slug)) {
      violations.push({ code: "duplicate-slug", message: `slug "${slug}" is used by more than one slice`, slugs: [slug] });
    }
    if (slug) seen.add(slug);
    const label = slug ?? `#${idx + 1}`;
    const raw = Array.isArray(s?.allowlist) ? s.allowlist : [];
    const entries = raw.map(normPath).filter(Boolean);
    if (entries.length === 0) {
      violations.push({ code: "empty-allowlist", message: `slice ${label} has an empty allowlist`, slugs: [label] });
    }
    for (const e of entries) {
      if (hasGlobChars(e)) {
        violations.push({ code: "allowlist-glob", message: `slice ${label} allowlist entry "${e}" uses a glob; name files or directories`, slugs: [label], entries: [e] });
      }
    }
    clean.push({ slug: label, entries: entries.filter((e) => !hasGlobChars(e)) });
  });
  for (let i = 0; i < clean.length; i++) {
    for (let j = i + 1; j < clean.length; j++) {
      for (const a of clean[i].entries) {
        for (const b of clean[j].entries) {
          if (entriesOverlap(a, b)) {
            violations.push({
              code: "allowlist-overlap",
              message: `slices ${clean[i].slug} and ${clean[j].slug} overlap: ${a === b ? a : `${a} ~ ${b}`}`,
              slugs: [clean[i].slug, clean[j].slug],
              entries: [a, b],
            });
          }
        }
      }
    }
  }
  return violations;
}

// CommonMark fences: open with 3+ backticks or tildes; close with the same character, at least
// as many, and nothing else on the line.
const FENCE_RE = /^\s{0,3}(`{3,}|~{3,})(.*)$/;
const MERGE_HEADING_RE = /^\s{0,3}##\s+Merge rules\s*#*\s*$/i;
const SECTION_END_RE = /^\s{0,3}#{1,2}\s/;
const KEY_LINE_RE = /^\s*[-*]\s+([A-Za-z][A-Za-z0-9-]*)\s*:\s*(.*)$/;

/**
 * Finds every "## Merge rules" section of an AGENTS.md outside code fences.
 *
 * Returns {
 *   found:        at least one section outside a fence,
 *   block:        the normalized text of every such section (heading included, LF line ends,
 *                 trailing whitespace and trailing blank lines dropped), joined by a blank line;
 *                 compare two blocks with === for the immutability check, null when not found,
 *   keys:         { key: value } from "- key: value" lines of the first section (keys lowercased);
 *                 when a key repeats, the FIRST value is kept and the key is listed in duplicateKeys
 *                 (a later, looser line never overwrites an earlier one; callers treat any
 *                 duplicate as invalid and apply the strictest reading),
 *   duplicateKeys: lowercased keys that appear more than once in the first section,
 *   headingLines: 1-based line numbers of the outside headings,
 *   fencedHeadingLines: 1-based line numbers of headings inside fences,
 *   malformedLines: 1-based line numbers in the first section that are not "- key: value",
 * }
 */
export function extractMergeRulesBlock(agentsMdText) {
  const empty = { found: false, block: null, keys: {}, duplicateKeys: [], headingLines: [], fencedHeadingLines: [], malformedLines: [] };
  if (typeof agentsMdText !== "string") return empty;
  const lines = agentsMdText.replace(/\r\n?/g, "\n").split("\n");
  let fence = null;
  const sections = [];
  const fencedHeadingLines = [];
  let current = null;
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

  const normalize = (ls) => {
    const out = ls.map((l) => l.replace(/[ \t]+$/, ""));
    while (out.length > 0 && out[out.length - 1] === "") out.pop();
    return out.join("\n");
  };
  const keys = {};
  const duplicateKeys = [];
  const malformedLines = [];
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

// The same keys and structural rules as workflows/shared/merge-rules.ts.
export const MERGE_RULE_KEYS = [
  "who",
  "conditions",
  "deploy-on-merge",
  "docs-only-qa-exemption",
  "status-only-qa-exemption",
  "verify",
  "affected-verify",
  "verify-location",
  "prepare",
];

/**
 * The live merge policy of an AGENTS.md. A missing or structurally invalid section reads as
 * owner-only with `problem` set, and none of its other keys are trusted.
 */
export function mergePolicy(agentsMdText) {
  const r = extractMergeRulesBlock(agentsMdText);
  const k = r.keys;
  const unknown = Object.keys(k).filter((key) => !MERGE_RULE_KEYS.includes(key));
  const missing = ["who", "conditions", "deploy-on-merge"].filter((key) => !k[key]);
  const problem = !r.found
    ? "no ## Merge rules section"
    : r.headingLines.length > 1
      ? "more than one ## Merge rules heading"
      : r.fencedHeadingLines.length > 0
        ? "a ## Merge rules heading inside a code fence"
        : r.malformedLines.length > 0
          ? `lines that are not "- key: value" (${r.malformedLines.join(", ")})`
          : r.duplicateKeys.length > 0
            ? `duplicate keys: ${r.duplicateKeys.join(", ")}`
            : unknown.length > 0
              ? `unknown keys: ${unknown.join(", ")}`
              : missing.length > 0
                ? `missing keys: ${missing.join(", ")}`
                : !["yes", "no"].includes(k["deploy-on-merge"])
                  ? "deploy-on-merge must be yes or no"
                  : k["verify-location"] !== undefined && !["boat", "local"].includes(k["verify-location"])
                    ? "verify-location must be boat or local"
                    : undefined;
  if (problem) return { who: "owner-only", deploy: "yes", problem };
  return {
    who: ["parent", "swarm"].includes(k.who) ? k.who : "owner-only",
    deploy: k["deploy-on-merge"],
    verify: k.verify || undefined,
    location: k["verify-location"],
    prepare: k.prepare || undefined,
  };
}

/** Landing modes a policy permits. Each looser `who` keeps the stricter modes below it. */
export function allowedPublishModes(policy) {
  const trunk = policy.who === "swarm" && policy.deploy === "no" && Boolean(policy.verify);
  return [
    "candidate",
    "pr-safe",
    ...(policy.who === "parent" || trunk ? ["pr-auto"] : []),
    ...(trunk ? ["trunk"] : []),
  ];
}
