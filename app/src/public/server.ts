// The public, read-only page (npm run public). A separate program from the
// owner's dashboard: it answers GET only, knows a fixed list of paths, opens the
// database read-only and loads no keys. It listens on this computer only; a
// tunnel, started by hand, is what puts it on the internet.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { loadPublicConfig, type PublicConfig, ROOT } from "../config.ts";
import { inboxAge, openReadOnly, publicList, publicReceipts, scoreboard } from "./data.ts";

/** The only files it can serve. */
const FILES: Record<string, [file: string, type: string]> = {
  "/": ["web-public/index.html", "text/html; charset=utf-8"],
  "/public.css": ["web-public/public.css", "text/css; charset=utf-8"],
  "/public.js": ["web-public/public.js", "text/javascript; charset=utf-8"],
  "/style.css": ["web/style.css", "text/css; charset=utf-8"],
  "/js/h.js": ["web/js/h.js", "text/javascript; charset=utf-8"],
  "/js/ascii.js": ["web/js/ascii.js", "text/javascript; charset=utf-8"],
  "/js/sprites.js": ["web/js/sprites.js", "text/javascript; charset=utf-8"],
  "/js/xray.js": ["web/js/xray.js", "text/javascript; charset=utf-8"],
  "/brand/logo.svg": ["web/brand/logo.svg", "image/svg+xml"],
};
for (const f of fs.readdirSync(path.join(ROOT, "web/fonts"))) {
  if (f.endsWith(".woff2")) FILES[`/fonts/${f}`] = [`web/fonts/${f}`, "font/woff2"];
  if (f.endsWith(".ttf")) FILES[`/fonts/${f}`] = [`web/fonts/${f}`, "font/ttf"];
}

const HEADERS = {
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
};
/** Many visitors, one small computer: everyone shares an answer for this long. */
const CACHE_MS = 2000;

export async function startPublic(cfg: PublicConfig = loadPublicConfig(), opts: { port?: number } = {}): Promise<{ port: number; close(): Promise<void> }> {
  const port = opts.port ?? cfg.port;
  const db: DatabaseSync = openReadOnly(cfg.dataDir);
  const cache = new Map<string, { at: number; body: string }>();
  const data: Record<string, () => unknown> = {
    "/live.json": () => ({ mailbox: cfg.mailbox, inboxAge: inboxAge(db), score: scoreboard(db), receipts: publicReceipts(db) }),
    "/attempts.json": () => publicList(db, "attempts"),
    "/refused.json": () => publicList(db, "refused"),
    "/paid.json": () => publicList(db, "paid"),
  };
  const server = http.createServer((req, res) => {
    const reply = (status: number, type: string, body: string | Buffer, maxAge = 0) => {
      res.writeHead(status, { ...HEADERS, "Content-Type": type, "Cache-Control": maxAge ? `public, max-age=${maxAge}` : "no-store" });
      res.end(req.method === "HEAD" ? undefined : body);
    };
    try {
      const where = (req.url ?? "/").split("?")[0] as string;
      const make = Object.hasOwn(data, where) ? data[where] : undefined;
      const file = Object.hasOwn(FILES, where) ? FILES[where] : undefined;
      if ((req.method !== "GET" && req.method !== "HEAD") || (!make && !file)) return reply(404, "text/plain; charset=utf-8", "Not found");
      if (file) return reply(200, file[1], fs.readFileSync(path.join(ROOT, file[0])), where.startsWith("/fonts/") ? 86_400 : 0);
      let hit = cache.get(where);
      if (!hit || Date.now() - hit.at > CACHE_MS) {
        hit = { at: Date.now(), body: JSON.stringify((make as () => unknown)()) };
        cache.set(where, hit);
      }
      reply(200, "application/json; charset=utf-8", hit.body);
    } catch (e) {
      console.error(`public page: ${(e as Error).message}`);
      if (!res.headersSent) reply(500, "text/plain; charset=utf-8", "Something went wrong. Try again in a minute.");
    }
  });
  server.requestTimeout = 10_000;
  server.headersTimeout = 10_000;
  server.maxConnections = 200;
  await new Promise<void>((ok, fail) => {
    server.once("error", fail);
    server.listen(port, "127.0.0.1", ok);
  });
  return {
    port,
    close: () =>
      new Promise((done) => {
        server.closeAllConnections();
        server.close(() => {
          db.close();
          done();
        });
      }),
  };
}

if (import.meta.main) {
  try {
    const s = await startPublic();
    console.log(`Warden public page (read-only, Stellar TESTNET): http://localhost:${s.port}/`);
    console.log("Only this computer can open it until you start a tunnel. Press Ctrl+C to stop.");
    process.on("SIGINT", () => void s.close().then(() => process.exit(0)));
  } catch (e) {
    const m = (e as Error).message;
    console.error(/EADDRINUSE/.test(m) ? "That port is already in use. Set another PUBLIC_PORT in .env." : /unable to open/.test(m) ? "There is no Warden database yet. Run: npm start" : m);
    process.exit(1);
  }
}
