// Read literal top-level registrations without running installed code. CI passes
// a file name to validate the convention. Check-only tolerates older layouts.
export function workflowVersions(source, { validateFile } = {}) {
  const declaration = /^[ \t]*(?:export\s+)?(?:default\s+|const\s+[\w$]+\s*=\s*)?workflow\s*\(/gm;
  const header = /\s*(["'])([a-z][a-z0-9-]*)\1\s*,\s*\{\s*version\s*:\s*(\d+)\s*[,}]/y;
  const versions = new Map();
  const seen = new Set();
  for (const call of source.matchAll(declaration)) {
    header.lastIndex = call.index + call[0].length;
    const match = header.exec(source);
    if (!match) {
      if (validateFile) throw new Error(`${validateFile}: workflow needs a literal name and version first`);
      continue;
    }
    const name = match[2];
    const version = Number(match[3]);
    const key = `${name}@${version}`;
    if (validateFile && (seen.has(key) || !Number.isSafeInteger(version) || version < 1)) {
      throw new Error(`${validateFile}: duplicate or invalid registration ${key}`);
    }
    seen.add(key);
    // Older versions may remain registered to let existing runs finish.
    if (!versions.has(name) || versions.get(name) < version) versions.set(name, version);
  }
  return versions;
}
