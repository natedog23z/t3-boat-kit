/** Vercel Function: MCP Streamable HTTP (stateless) at /api/mcp, rewritten from /mcp. */
import { handleMcpRequest, optionsFromEnv } from "../src/http.js";

const handle = (request: Request): Promise<Response> => handleMcpRequest(request, optionsFromEnv());

export const GET = handle;
export const POST = handle;
export const DELETE = handle;
export const OPTIONS = handle;
