function normPath(p: unknown): string {
  let s = String(p ?? "").trim();
  while (s.startsWith("./")) s = s.slice(2);
  if (s.endsWith("/**")) s = s.slice(0, -2);
  return s;
}

function isUnder(p: string, entry: string): boolean {
  if (p === entry) return true;
  const dir = entry.endsWith("/") ? entry : `${entry}/`;
  return p.startsWith(dir);
}

function coveredBy(p: string, entries: ReadonlyArray<string>): boolean {
  const x = normPath(p).toLowerCase();
  if (!x) return false;
  return entries.some((e) => {
    const y = normPath(e).toLowerCase();
    return y !== "" && isUnder(x, y);
  });
}

const splitList = (v: string | undefined): string[] =>
  (v ?? "")
    .split(",")
    .map((s) => normPath(s))
    .filter(Boolean);
