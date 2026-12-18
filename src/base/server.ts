/**
 * pnpm start: the base station's local web server. Serves the built handheld page (dist/web)
 * and POST /api/ask, which answers a question with an OpenUI program for the radio to send.
 * Binds to 127.0.0.1 only. The model key stays here and is never sent to the page.
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { answer, MAX_QUESTION } from "./answer";

const here = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_STATIC = path.resolve(here, "../../dist/web");
const MAX_BODY = 2048;
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
};
const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "content-security-policy": "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'",
  "referrer-policy": "no-referrer",
};

export interface ServerOptions {
  port: number;
  host?: string;
  env: Record<string, string | undefined>;
  staticDir?: string;
}

const ascii = (s: string) => s.replace(/[^\x20-\x7e]/g, "?").slice(0, 200);

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error("body too large"));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

async function handleAsk(req: http.IncomingMessage, res: http.ServerResponse, env: ServerOptions["env"]) {
  let question: unknown;
  try {
    question = (JSON.parse(await readBody(req)) as { question?: unknown }).question;
  } catch {
    question = undefined;
  }
  if (typeof question !== "string" || !question.trim() || question.length > MAX_QUESTION) {
    res.writeHead(400, { "content-type": "text/plain; charset=utf-8", ...SECURITY_HEADERS });
    res.end(`question must be 1-${MAX_QUESTION} characters`);
    return;
  }
  const r = await answer(question, { env });
  res.writeHead(200, {
    "content-type": "text/plain; charset=utf-8",
    "cache-control": "no-store",
    "x-mode": r.mode,
    "x-topic": r.topic,
    ...(r.reason ? { "x-reason": ascii(r.reason) } : {}),
    ...SECURITY_HEADERS,
  });
  res.end(r.program);
}

function serveStatic(url: string, res: http.ServerResponse, root: string) {
  const name = decodeURIComponent(url.split("?")[0]) === "/" ? "/index.html" : decodeURIComponent(url.split("?")[0]);
  const file = path.resolve(root, `.${name}`);
  if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8", ...SECURITY_HEADERS });
    res.end(fs.existsSync(root) ? "not found" : "not found (run pnpm build first)");
    return;
  }
  res.writeHead(200, { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream", ...SECURITY_HEADERS });
  fs.createReadStream(file).pipe(res);
}

export function startServer(o: ServerOptions): Promise<http.Server> {
  const root = path.resolve(o.staticDir ?? DEFAULT_STATIC);
  const server = http.createServer((req, res) => {
    const url = req.url ?? "/";
    if (req.method === "POST" && url === "/api/ask") {
      handleAsk(req, res, o.env).catch((e: unknown) => {
        console.error("ask failed:", (e as Error).message);
        if (!res.headersSent) res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
        res.end("internal error");
      });
      return;
    }
    if (req.method === "GET") return serveStatic(url, res, root);
    res.writeHead(405, SECURITY_HEADERS);
    res.end();
  });
  return new Promise((resolve) => server.listen(o.port, o.host ?? "127.0.0.1", () => resolve(server)));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT ?? 8787);
  const server = await startServer({ port, env: process.env });
  const mode = process.env.GENERATION_MODE === "live" && process.env.THESYS_API_KEY && process.env.MODEL_NAME ? "live" : "replay";
  console.log(`Longwave base station on http://127.0.0.1:${port} (${mode} mode)`);
  process.on("SIGINT", () => server.close(() => process.exit(0)));
}
