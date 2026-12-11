/** Vercel Function: health JSON at /api/health, rewritten from /health and /. */
import { handleHealthRequest, optionsFromEnv } from "../src/http.js";

const handle = (request: Request): Promise<Response> => handleHealthRequest(request, optionsFromEnv());

export const GET = handle;
export const HEAD = handle;
export const OPTIONS = handle;
