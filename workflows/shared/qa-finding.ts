const QaFinding = Schema.Struct({
  severity: Schema.Literals(["blocker", "major", "minor", "nit"]),
  title: Schema.String,
  repro: Schema.String,
  actual: Schema.String,
  expected: Schema.String,
  files: Schema.Array(Schema.String),
});
