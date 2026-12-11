/**
 * Local dev server on node:http that routes to the same Web Standard handlers
 * as the Vercel functions:
 *   POST /mcp, /api/mcp          MCP Streamable HTTP (stateless)
 *   GET  /health, /api/health    health JSON
 *
 *   PORT=8787 KIT_LOCAL_ROOT=.. npm run dev
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { pathToFileURL } from "node:url";
import { handleHealthRequest, handleMcpRequest, optionsFromEnv, type HandlerOptions } from "./http.js";

async function toRequest(req: IncomingMessage, origin: string): Promise<Request> {
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (Array.isArray(value)) for (const v of value) headers.append(key, v);
    else if (value !== undefined) headers.set(key, value);
  }
  const method = req.method ?? "GET";
  let body: Buffer | undefined;
  if (method !== "GET" && method !== "HEAD") {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    body = Buffer.concat(chunks);
  }
  return new Request(new URL(req.url ?? "/", origin), {
    method,
    headers,
    ...(body ? { body: new Uint8Array(body) } : {}),
  });
}

async function sendResponse(res: ServerResponse, response: Response): Promise<void> {
  res.statusCode = response.status;
  response.headers.forEach((value, key) => res.setHeader(key, value));
  if (response.body) {
    for await (const chunk of response.body) res.write(chunk);
  }
  res.end();
}

export function route(pathname: string): "mcp" | "health" | null {
  const p = pathname.replace(/\/+$/, "") || "/";
  if (p === "/mcp" || p === "/api/mcp") return "mcp";
  if (p === "/health" || p === "/api/health" || p === "/") return "health";
  return null;
}

/** Starts the dev server. Port 0 picks a free port; the bound URL is returned. */
export async function startDevServer(
  options: HandlerOptions,
  port = 0,
  host = "127.0.0.1",
): Promise<{ server: Server; url: string; close: () => Promise<void> }> {
  const server = createServer((req, res) => {
    const origin = `http://${req.headers.host ?? `${host}:${port}`}`;
    void (async () => {
      try {
        const request = await toRequest(req, origin);
        const target = route(new URL(request.url).pathname);
        const response =
          target === "mcp"
            ? await handleMcpRequest(request, options)
            : target === "health"
              ? await handleHealthRequest(request, options)
              : new Response(JSON.stringify({ ok: false, error: "Not found" }), {
                  status: 404,
                  headers: { "Content-Type": "application/json" },
                });
        await sendResponse(res, response);
      } catch (err) {
        console.error("[t3-kit-mcp] dev server error:", err);
        if (!res.headersSent) res.statusCode = 500;
        res.end();
      }
    })();
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve());
  });
  const address = server.address() as AddressInfo;
  return {
    server,
    url: `http://${host}:${address.port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const port = Number.parseInt(process.env.PORT ?? "8787", 10);
  const options = optionsFromEnv();
  const { url } = await startDevServer(options, port, process.env.HOST ?? "127.0.0.1");
  console.log(`t3-kit-mcp listening on ${url}`);
  console.log(`  MCP:    ${url}/mcp  (stable)   ${url}/mcp?channel=main  (main)`);
  console.log(`  Health: ${url}/health`);
  console.log(`  Source: ${options.source.kind === "local" ? "local checkout (KIT_LOCAL_ROOT)" : options.source.repo}`);
  console.log(`  Auth:   ${options.token ? "bearer token required (KIT_MCP_TOKEN)" : "public read-only"}`);
}
