// Static preview server for dist/. When BOT_API_URL is set (see `npm run dev`)
// it proxies /spawn/api and /api to a local bot, including SSE streams.
import http from "node:http";
import { gzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(fileURLToPath(new URL("../dist/", import.meta.url)));
const port = Number(process.env.PORT) || 4173;
const apiTarget = process.env.BOT_API_URL ? new URL(process.env.BOT_API_URL) : null;
const securityHeaders = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  "Content-Security-Policy":
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; worker-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
};
const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ttf": "font/ttf",
  ".woff2": "font/woff2",
  ".ico": "image/x-icon",
  ".md": "text/plain; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
};
const compressible = /^(text\/|application\/(json|javascript|manifest\+json)|image\/svg\+xml)/;

function proxy(request, response, url) {
  if (!apiTarget) {
    response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    response.end("API proxy is not configured (set BOT_API_URL or run `npm run dev`).");
    return;
  }
  const upstream = http.request(
    {
      hostname: apiTarget.hostname,
      port: apiTarget.port || 80,
      path: `${url.pathname}${url.search}`,
      method: request.method,
      headers: {
        ...request.headers,
        host: apiTarget.host,
        "accept-encoding": "identity",
      },
    },
    (upstreamResponse) => {
      const headers = { ...upstreamResponse.headers };
      const lowerSecurity = new Set(Object.keys(securityHeaders).map((key) => key.toLowerCase()));
      for (const name of Object.keys(headers)) {
        if (lowerSecurity.has(name.toLowerCase())) delete headers[name];
      }
      response.writeHead(upstreamResponse.statusCode || 502, { ...headers, ...securityHeaders });
      upstreamResponse.pipe(response);
    },
  );
  upstream.on("error", (error) => {
    if (response.headersSent) {
      response.destroy(error);
      return;
    }
    response.writeHead(502, { "Content-Type": "text/plain; charset=utf-8", ...securityHeaders });
    response.end(`API unavailable: ${error.message}`);
  });
  request.pipe(upstream);
}

function resolvePath(raw) {
  let decoded;
  try {
    decoded = decodeURIComponent(raw.split("?")[0]);
  } catch {
    return null;
  }
  if (decoded.includes("\0") || decoded.includes("\\")) return null;
  const parts = decoded.split("/").filter((part) => part && part !== ".");
  if (parts.some((part) => part === ".." || part.startsWith(".") || part.startsWith("_"))) return null;
  const target = path.join(root, ...parts);
  if (target !== root && !target.startsWith(root + path.sep)) return null;
  return target;
}

const server = http.createServer(async (request, response) => {
  try {
    const url = new URL(request.url, `http://${request.headers.host || "localhost"}`);
    if (url.pathname === "/spawn/api" || url.pathname.startsWith("/spawn/api/") ||
        url.pathname === "/api" || url.pathname.startsWith("/api/")) {
      proxy(request, response, url);
      return;
    }
    if (url.pathname === "/assembler" || url.pathname === "/spawn") {
      response.writeHead(301, { Location: `${url.pathname}/${url.search}`, ...securityHeaders });
      response.end();
      return;
    }
    let target = url.pathname === "/" ? path.join(root, "index.html") : resolvePath(request.url);
    if (!target) {
      response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8", ...securityHeaders });
      response.end("Not found");
      return;
    }
    let info = await stat(target).catch(() => null);
    if (info?.isDirectory()) {
      target = path.join(target, "index.html");
      info = await stat(target).catch(() => null);
    }
    if (!info?.isFile()) {
      const fallback = path.join(root, "404.html");
      const body = await readFile(fallback).catch(() => Buffer.from("Not found"));
      response.writeHead(404, { "Content-Type": "text/html; charset=utf-8", ...securityHeaders });
      response.end(body);
      return;
    }
    let body = await readFile(target);
    const ext = path.extname(target).toLowerCase();
    const contentType = types[ext] || "application/octet-stream";
    const headers = {
      "Content-Type": contentType,
      "Cache-Control": /[.-][0-9a-f]{12}\./.test(target)
        ? "public, max-age=31536000, immutable"
        : "no-cache",
      ...securityHeaders,
    };
    if (compressible.test(contentType) && /\bgzip\b/.test(request.headers["accept-encoding"] || "")) {
      body = gzipSync(body);
      headers["Content-Encoding"] = "gzip";
      headers.Vary = "Accept-Encoding";
    }
    const etag = `"${createHash("sha1").update(body).digest("base64url")}"`;
    headers.ETag = etag;
    if (request.headers["if-none-match"] === etag) {
      response.writeHead(304, headers);
      response.end();
      return;
    }
    response.writeHead(200, { ...headers, "Content-Length": body.length });
    response.end(body);
  } catch (error) {
    response.writeHead(500, { "Content-Type": "text/plain; charset=utf-8", ...securityHeaders });
    response.end(`Server error: ${error.message}`);
  }
});

server.listen(port, "127.0.0.1", () => {
  console.log(`Preview: http://127.0.0.1:${port}/`);
  console.log(
    apiTarget
      ? `API proxy → ${apiTarget.href}`
      : "For live spawn data run `npm run dev` or: python bot/main.py --local",
  );
});
