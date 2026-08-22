import { Router, type Request, type Response } from "express";
import { scrapePage } from "../scraper/index.js";

/**
 * Knowledge API — server-side helpers for the frontend Knowledge base UI. The browser cannot fetch
 * arbitrary third-party URLs (CORS), so URL-sourced knowledge is fetched here using the built-in,
 * keyless scraper and returned as clean Markdown (plus metadata) for the user to review and save as
 * a knowledge file.
 *
 * POST /api/knowledge/fetch
 *   Body: { url?, method?, headers?, api_key?, api_key_header?, curl?, format? }
 *   - Provide either `url` (with optional method/headers/api_key) OR a full `curl` command string,
 *     which is parsed to extract the URL, method, and headers.
 *   Returns: { ok, url, status, content, format, title?, description?, content_type, chars }
 */
export function buildKnowledgeRouter(): Router {
  const router = Router();

  router.post("/fetch", async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as FetchBody;

    let request: ParsedRequest | null = null;
    if (typeof body.curl === "string" && body.curl.trim().length > 0) {
      const parsed = parseCurl(body.curl);
      if (!parsed) {
        res.status(400).json({ error: "Could not parse a URL out of the provided curl command." });
        return;
      }
      request = parsed;
    } else if (typeof body.url === "string" && body.url.trim().length > 0) {
      request = {
        url: body.url.trim(),
        method: normalizeMethod(body.method),
        headers: sanitizeHeaders(body.headers),
      };
    }

    if (!request) {
      res.status(400).json({ error: "Provide a `url` or a full `curl` command to fetch." });
      return;
    }

    // Optional API key → Authorization header (or a custom header name).
    const apiKey = typeof body.api_key === "string" ? body.api_key.trim() : "";
    if (apiKey) {
      const headerName =
        typeof body.api_key_header === "string" && body.api_key_header.trim().length > 0
          ? body.api_key_header.trim()
          : "Authorization";
      const value =
        headerName.toLowerCase() === "authorization" && !/^bearer\s/i.test(apiKey)
          ? `Bearer ${apiKey}`
          : apiKey;
      request.headers[headerName] = value;
    }

    if (!isHttpUrl(request.url)) {
      res.status(400).json({ error: "Only http:// and https:// URLs can be fetched." });
      return;
    }

    // Only GET is supported by the built-in scraper's fetcher; other methods are accepted in the
    // request shape (e.g. parsed from curl) but the fetch itself is a GET.
    const format = normalizeFormat(body.format);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 60_000);
    try {
      const result = await scrapePage({
        url: request.url,
        headers: request.headers,
        format,
        signal: controller.signal,
      });
      res.json({
        ok: result.status >= 200 && result.status < 400,
        url: result.url,
        status: result.status,
        method: request.method,
        content: result.content,
        format: result.format,
        title: result.title ?? null,
        description: result.description ?? null,
        content_type: result.contentType,
        chars: result.content.length,
      });
    } catch (error) {
      res.status(502).json({
        error: `Failed to fetch the URL: ${error instanceof Error ? error.message : String(error)}`,
      });
    } finally {
      clearTimeout(timeout);
    }
  });

  return router;
}

interface FetchBody {
  url?: unknown;
  method?: unknown;
  headers?: unknown;
  api_key?: unknown;
  api_key_header?: unknown;
  curl?: unknown;
  format?: unknown;
}

interface ParsedRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
}

function isHttpUrl(value: string): boolean {
  try {
    const u = new URL(value);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

function normalizeMethod(raw: unknown): string {
  const method = typeof raw === "string" ? raw.trim().toUpperCase() : "";
  return method || "GET";
}

function normalizeFormat(raw: unknown): "markdown" | "text" | "json" | "autodetect" {
  const value = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (value === "text" || value === "json" || value === "autodetect") return value;
  return "markdown";
}

/** Coerce an untrusted headers value into a clean string→string record. */
function sanitizeHeaders(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
      const name = key.trim();
      if (!name) continue;
      if (typeof value === "string" || typeof value === "number") out[name] = String(value);
    }
  } else if (Array.isArray(raw)) {
    // Also accept [{ key, value }] pairs from the UI.
    for (const item of raw) {
      if (!item || typeof item !== "object") continue;
      const record = item as Record<string, unknown>;
      const name = typeof record.key === "string" ? record.key.trim() : "";
      if (!name) continue;
      if (typeof record.value === "string") out[name] = record.value;
    }
  }
  return out;
}

/**
 * Best-effort parser for a `curl` command line. Extracts the URL, method (-X/--request), and
 * headers (-H/--header, -A/--user-agent). Data flags (-d/--data) imply POST but are not sent by the
 * GET-only scraper. Tolerates single/double quotes and a leading "curl".
 */
export function parseCurl(command: string): ParsedRequest | null {
  const tokens = tokenizeShell(command);
  if (tokens.length === 0) return null;

  let url = "";
  let method = "";
  const headers: Record<string, string> = {};
  let sawData = false;

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]!;
    if (token === "curl") continue;

    if (token === "-X" || token === "--request") {
      method = (tokens[++i] ?? "").toUpperCase();
    } else if (token === "-H" || token === "--header") {
      const raw = tokens[++i] ?? "";
      const idx = raw.indexOf(":");
      if (idx > 0) {
        const name = raw.slice(0, idx).trim();
        const value = raw.slice(idx + 1).trim();
        if (name) headers[name] = value;
      }
    } else if (token === "-A" || token === "--user-agent") {
      const value = tokens[++i] ?? "";
      if (value) headers["User-Agent"] = value;
    } else if (token === "-d" || token === "--data" || token === "--data-raw" || token === "--data-binary") {
      sawData = true;
      i += 1; // skip the data payload
    } else if (token === "-b" || token === "--cookie") {
      const value = tokens[++i] ?? "";
      if (value) headers["Cookie"] = value;
    } else if (token.startsWith("-")) {
      // Unknown flag — skip it (and skip an attached value if it clearly takes one).
      continue;
    } else if (!url) {
      url = token;
    }
  }

  if (!url) return null;
  if (!method) method = sawData ? "POST" : "GET";
  return { url, method, headers };
}

/** Minimal shell tokenizer handling single quotes, double quotes, and backslash escapes. */
function tokenizeShell(input: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  let hasToken = false;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i]!;
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else if (ch === "\\" && quote === '"' && i + 1 < input.length) {
        current += input[++i];
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      hasToken = true;
      continue;
    }
    if (ch === "\\" && i + 1 < input.length) {
      current += input[++i];
      hasToken = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (hasToken) {
        tokens.push(current);
        current = "";
        hasToken = false;
      }
      continue;
    }
    current += ch;
    hasToken = true;
  }
  if (hasToken) tokens.push(current);
  return tokens;
}
