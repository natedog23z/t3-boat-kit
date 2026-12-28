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
