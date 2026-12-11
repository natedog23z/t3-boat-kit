/**
 * Web Standard (Request → Response) handlers shared by the Vercel functions and the
 * local dev server. MCP runs in stateless Streamable HTTP mode: every POST gets a
 * fresh server and transport, so any instance can answer any request.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { createKitServer, SERVER_NAME, SERVER_VERSION } from "./server.js";
import {
  InvalidRefError,
  createSourceFromEnv,
  parseChannel,
  validateRef,
  type KitSource,
  type RefSelector,
} from "./source.js";

export interface HandlerOptions {
  source: KitSource;
  /** When set, requests must send `Authorization: Bearer <token>`. */
  token?: string | undefined;
}

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, Mcp-Session-Id, Mcp-Protocol-Version, Last-Event-ID",
  "Access-Control-Expose-Headers": "Mcp-Session-Id",
  "Access-Control-Max-Age": "86400",
};

function withCors(res: Response): Response {
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(CORS_HEADERS)) headers.set(k, v);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

function jsonResponse(status: number, body: unknown, extra: Record<string, string> = {}): Response {
  return withCors(
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...extra },
    }),
  );
}

function jsonRpcError(status: number, code: number, message: string, extra: Record<string, string> = {}): Response {
  return jsonResponse(status, { jsonrpc: "2.0", error: { code, message }, id: null }, extra);
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

/** Constant-time bearer check: compares SHA-256 digests so length differences leak nothing. */
export function isAuthorized(request: Request, token: string | undefined): boolean {
  if (!token) return true;
  const header = request.headers.get("authorization") ?? "";
  const match = header.match(/^Bearer[ \t]+(.+)$/i);
  const presented = match?.[1]?.trim() ?? "";
  const ok = timingSafeEqual(digest(presented), digest(token));
  return ok && presented.length > 0;
}

/** Reads the default channel/ref from `?channel=` and `?ref=`. Throws InvalidRefError when invalid. */
export function selectorFromUrl(url: URL): RefSelector {
  const channel = parseChannel(url.searchParams.get("channel"));
  const rawRef = url.searchParams.get("ref");
  const ref = rawRef === null || rawRef === "" ? undefined : validateRef(rawRef);
  return { channel, ref };
}

export async function handleMcpRequest(request: Request, options: HandlerOptions): Promise<Response> {
  if (request.method === "OPTIONS") return withCors(new Response(null, { status: 204 }));

  if (!isAuthorized(request, options.token)) {
    return jsonRpcError(401, -32001, "Unauthorized: send Authorization: Bearer <KIT_MCP_TOKEN>.", {
      "WWW-Authenticate": 'Bearer realm="t3-kit-mcp"',
    });
  }

  if (request.method !== "POST") {
    // Stateless server: no standalone SSE stream (GET) and no sessions to end (DELETE).
    return jsonRpcError(405, -32000, "Method not allowed: this stateless MCP server accepts POST only.", {
      Allow: "POST, OPTIONS",
    });
  }

  let defaults: RefSelector;
  try {
    defaults = selectorFromUrl(new URL(request.url));
  } catch (err) {
    if (err instanceof InvalidRefError) return jsonRpcError(400, -32602, err.message);
    throw err;
  }

  const server = createKitServer({ source: options.source, defaults });
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  try {
    await server.connect(transport);
    const response = await transport.handleRequest(request);
    return withCors(response);
  } catch (err) {
    console.error("[t3-kit-mcp] request failed:", err);
    return jsonRpcError(500, -32603, "Internal server error");
  } finally {
    // JSON response mode: the body is complete once handleRequest resolves.
    void transport.close().catch(() => {});
    void server.close().catch(() => {});
  }
}

export async function handleHealthRequest(request: Request, options: HandlerOptions): Promise<Response> {
  if (request.method === "OPTIONS") return withCors(new Response(null, { status: 204 }));
  if (request.method !== "GET" && request.method !== "HEAD") {
    return jsonResponse(405, { ok: false, error: "Method not allowed" }, { Allow: "GET, HEAD, OPTIONS" });
  }
  return jsonResponse(200, {
    ok: true,
    server: SERVER_NAME,
    version: SERVER_VERSION,
    repo: options.source.repo,
    source: options.source.kind,
    defaultChannel: options.source.defaultChannel,
    authRequired: Boolean(options.token),
  });
}

let envOptions: HandlerOptions | undefined;

/**
 * Handler options from environment variables, created once per process so the
 * source's in-memory TTL cache survives across warm serverless invocations.
 */
export function optionsFromEnv(env: NodeJS.ProcessEnv = process.env): HandlerOptions {
  envOptions ??= { source: createSourceFromEnv(env), token: env.KIT_MCP_TOKEN || undefined };
  return envOptions;
}
