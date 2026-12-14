const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const tailText = (s: string, n = 3000): string => (s.length > n ? s.slice(-n) : s);

// ---------- Commands ----------

function commandEnv(): NodeJS.ProcessEnv {
  const home = os.homedir();
  const extra = [path.join(home, ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin"];
  const current = process.env.PATH ?? "/usr/bin:/bin";
  return { ...process.env, PATH: [...extra, current].join(":"), BOAT_NO_UPDATE: "1", GIT_TERMINAL_PROMPT: "0" };
}

async function runCmd(cmd: string, args: ReadonlyArray<string>, timeoutMs = 120_000, cwd?: string): Promise<string> {
  const { stdout } = await execFileAsync(cmd, [...args], {
    env: commandEnv(),
    timeout: timeoutMs,
    maxBuffer: 32 * 1024 * 1024,
    ...(cwd ? { cwd } : {}),
  });
  return stdout.trim();
}

interface ProcResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** Runs a command to completion and reports its exit code (never throws on a non-zero exit). */
function runProc(cmd: string, args: ReadonlyArray<string>, opts: { timeoutMs: number; cwd?: string }): Promise<ProcResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, [...args], {
      env: commandEnv(),
      cwd: opts.cwd,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const cap = (buf: string, chunk: string) => {
      const s = buf + chunk;
      return s.length > 16 * 1024 * 1024 ? s.slice(-8 * 1024 * 1024) : s;
    };
    child.stdout.setEncoding("utf8").on("data", (c: string) => (stdout = cap(stdout, c)));
    child.stderr.setEncoding("utf8").on("data", (c: string) => (stderr = cap(stderr, c)));
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-(child.pid ?? 0), "SIGTERM");
      } catch {}
      setTimeout(() => {
        try {
          process.kill(-(child.pid ?? 0), "SIGKILL");
        } catch {}
      }, 5_000).unref();
    }, opts.timeoutMs);
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (timedOut) {
        reject(new Error(`${path.basename(cmd)} ${args[0] ?? ""} timed out after ${opts.timeoutMs}ms: ${tailText(stderr, 800)}`));
        return;
      }
      resolve({ code: code ?? -1, stdout, stderr });
    });
  });
}

function promise<A>(label: string, f: () => Promise<A>) {
  return Effect.tryPromise({ try: f, catch: (e: unknown) => new Error(`${label}: ${errText(e)}`) });
}

/** Like promise(), but never fails: a rejection becomes fallback(error). */
function safePromise<A>(label: string, f: () => Promise<A>, fallback: (e: unknown) => A) {
  return promise(label, async () => {
    try {
      return await f();
    } catch (e) {
      return fallback(e);
    }
  });
}
