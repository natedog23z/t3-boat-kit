// The files that decide a Pilot SWARM's score: the objective's own script and the tests that were there
// at the start commit. A worker may not move its own goalposts. Pure: callers supply the Git reads.
//
// This follows the objective command itself, not everything that script imports.
import { posix } from "node:path";

// Refinery's own list. A fixture keeps the two in step.
export const TEST_PATTERNS = [/(^|\/)(?:test_[^/]+\.py|[^/]+_test\.(?:go|py|rb)|[^/]+_spec\.rb)$/i, /(^|\/)tests?\//i, /(^|\/)[^/]+\.(test|spec)\.[^/]+$/i, /(^|\/)__tests__\//, /^scripts\/fixtures\//];
export const isTestPath = (p) => TEST_PATTERNS.some((re) => re.test(p));

const interpreters = new Set(["node", "bun", "deno", "tsx", "ts-node", "python", "python3", "ruby", "perl", "sh", "bash", "zsh"]);
const testRunners = new Set(["vitest", "jest", "mocha", "ava", "tap", "playwright", "c8", "pytest", "hyperfine"]);
const wrappers = new Set(["time", "env", "nice", "exec", "command", "npx", "bunx", "xvfb-run", "caffeinate"]);
const managers = new Set(["npm", "pnpm", "yarn", "bun"]);
const preloads = new Set(["-r", "--require", "--import", "--loader", "--config", "-c"]);
const extensions = ["", ".js", ".mjs", ".cjs", ".ts", ".mts", ".sh", ".py", "/index.js", "/index.mjs", "/index.ts"];

// Simple commands as word lists. Quotes group words, and nothing is expanded.
function commands(text) {
  const out = [[]];
  let word;
  let quote;
  const end = () => {
    if (word !== undefined) out.at(-1).push(word);
    word = undefined;
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) quote = undefined;
      else word += ch;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      word ??= "";
    } else if (/\s/.test(ch)) end();
    else if (/[;&|()]/.test(ch)) {
      end();
      if (out.at(-1).length) out.push([]);
    } else word = (word ?? "") + ch;
  }
  end();
  return out.filter((words) => words.length);
}

/**
 * What the objective command runs: `files` that must stay byte-identical, and `scripts` entries of
 * package.json that must stay the same. `has(path)` and `read(path)` look at the start commit.
 */
export function objectiveHarness(command, { has, read }) {
  const files = new Set();
  const scripts = new Set();
  let table;
  const packageScripts = () => {
    if (table) return table;
    try {
      table = (has("package.json") && JSON.parse(read("package.json")).scripts) || {};
    } catch {
      table = {};
    }
    return table;
  };
  const add = (word) => {
    const path = posix.normalize(word);
    const found = extensions.map((ext) => path + ext).find((p) => has(p));
    if (found) files.add(found);
    return Boolean(found);
  };
  function script(name, depth) {
    if (!name || scripts.has(name)) return;
    // The pre and post hooks run too, including ones that did not exist at the start.
    for (const key of ["pre" + name, name, "post" + name]) {
      scripts.add(key);
      if (typeof packageScripts()[key] === "string") scan(packageScripts()[key], depth + 1);
    }
  }
  function simple(words, depth) {
    let rest = [...words];
    const skip = () => {
      while (rest.length && /^\w+=/.test(rest[0])) rest.shift();
    };
    skip();
    while (rest.length && wrappers.has(posix.basename(rest[0]))) {
      rest.shift();
      while (rest[0]?.startsWith("-")) rest.shift();
      skip();
    }
    if (!rest.length) return;
    const name = posix.basename(rest[0]);
    const args = rest.slice(1);
    // A quoted command inside a command, as in sh -c "node bench.js".
    for (const word of args) if (/\s/.test(word)) scan(word, depth + 1);
    if (managers.has(name)) {
      const at = args.findIndex((w) => !w.startsWith("-"));
      const verb = args[at];
      if (["run", "run-script"].includes(verb)) return script(args.slice(at + 1).find((w) => !w.startsWith("-")), depth);
      if (["exec", "dlx", "x"].includes(verb)) return simple(args.slice(at + 1).filter((w) => w !== "--"), depth);
      if (["test", "t", "start"].includes(verb)) return script(verb === "t" ? "test" : verb, depth);
      if (verb && Object.hasOwn(packageScripts(), verb)) return script(verb, depth);
    }
    if (name === "make") return void ["Makefile", "makefile", "GNUmakefile"].forEach(add);
    if (testRunners.has(name)) return args.forEach((w) => add(w.replace(/^--?[\w-]+=/, "")));
    if (!interpreters.has(name)) return void add(rest[0]);
    for (let i = 0; i < args.length; i++) {
      const w = args[i];
      const [flag, value] = w.split(/=(.*)/s);
      if (flag === "--run") return script(value ?? args[i + 1], depth);
      if (w === "-m" && name.startsWith("python")) return void add((args[i + 1] ?? "").replaceAll(".", "/"));
      if (preloads.has(flag)) add(value ?? args[++i] ?? "");
      // Later words are the script's own arguments. They are often the very files being improved.
      else if (!w.startsWith("-") && add(w)) return;
    }
  }
  function scan(text, depth = 0) {
    if (depth > 5) return;
    for (const words of commands(text)) simple(words, depth);
  }
  scan(command);
  return { files: [...files], scripts: [...scripts] };
}

/**
 * Violations of the frozen harness, as readable lines. `changed` lists the paths an attempt touched,
 * `has` and `read` see the start commit, and `readNew` the attempt's own commit.
 * `tests` also freezes every test that existed at the start.
 */
export function harnessViolations({ card, changed, has, read, readNew, tests }) {
  if (card.allowHarnessEdits) return [];
  // Scope that names one exact file is an explicit permission to edit it.
  const open = new Set(card.scope);
  const out = [];
  const harness = card.objective ? objectiveHarness(card.objective.command, { has, read }) : { files: [], scripts: [] };
  for (const path of changed) {
    if (open.has(path) || !has(path)) continue;
    if (harness.files.includes(path)) out.push(`${path} is run by the objective command`);
    else if (tests && isTestPath(path)) out.push(`${path} is a test that existed at the start commit`);
  }
  if (harness.scripts.length && changed.includes("package.json") && !open.has("package.json")) {
    const table = (text) => {
      try {
        return JSON.parse(text).scripts ?? {};
      } catch {
        return {};
      }
    };
    const before = table(read("package.json"));
    const after = table(readNew("package.json"));
    for (const name of harness.scripts)
      if (before[name] !== after[name]) out.push(`package.json script "${name}" is run by the objective command`);
  }
  return out;
}
