// Tiny static server for local runs and screenshots. No dependencies.
// Serves an allowlist of public files only — never dotfiles, secrets,
// node_modules, tests or anything else that happens to sit in the folder.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT || 4173);
const host = process.env.HOST || "127.0.0.1";
const PUBLIC_FILES = new Map([
  ["/", ["index.html", "text/html; charset=utf-8"]],
  ["/index.html", ["index.html", "text/html; charset=utf-8"]],
  ["/styles.css", ["styles.css", "text/css; charset=utf-8"]],
  ["/app.js", ["app.js", "text/javascript; charset=utf-8"]],
  ["/verify.mjs", ["verify.mjs", "text/javascript; charset=utf-8"]],
  ["/qr.mjs", ["qr.mjs", "text/javascript; charset=utf-8"]],
  ["/qr-vendor.mjs", ["qr-vendor.mjs", "text/javascript; charset=utf-8"]],
  ["/logo.svg", ["logo.svg", "image/svg+xml"]],
  ["/logo.png", ["logo.png", "image/png"]],
  ["/demo.json", ["demo.json", "application/json; charset=utf-8"]],
]);

createServer(async (req, res) => {
  const headers = {
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "referrer-policy": "no-referrer",
    "content-security-policy":
      "default-src 'self'; connect-src 'self' https://horizon-testnet.stellar.org https://horizon.stellar.org; " +
      "img-src 'self' data:; style-src 'self'; script-src 'self'; base-uri 'none'; frame-ancestors 'none'",
  };
  try {
    const path = decodeURIComponent(new URL(req.url, "http://x").pathname);
    if (path === "/healthz" && (req.method === "GET" || req.method === "HEAD")) {
      res.writeHead(200, { ...headers, "content-type": "application/json; charset=utf-8" });
      res.end(req.method === "HEAD" ? undefined : JSON.stringify({ ok: true, service: "quaymark" }));
      return;
    }
    const entry = PUBLIC_FILES.get(path);
    if (!entry || (req.method !== "GET" && req.method !== "HEAD")) {
      res.writeHead(404, { ...headers, "content-type": "text/plain; charset=utf-8" });
      res.end("Not found");
      return;
    }
    const body = await readFile(join(root, entry[0]));
    res.writeHead(200, { ...headers, "content-type": entry[1] });
    res.end(req.method === "HEAD" ? undefined : body);
  } catch {
    res.writeHead(404, { ...headers, "content-type": "text/plain; charset=utf-8" });
    res.end("Not found");
  }
}).listen(port, host, () => console.log(`Quaymark at http://${host}:${port}`));
