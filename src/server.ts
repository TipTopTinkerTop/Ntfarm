import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, join, resolve } from "node:path";
import { loadConfig, type Config, type Island } from "./config.ts";
import { Store } from "./db.ts";
import { feedPage, feedXml } from "./feed.ts";
import { Outside } from "./outside.ts";
import { Simulation } from "./sim.ts";
import { clean, clip } from "./world.ts";

const ROOT = resolve(import.meta.dirname, "..");
const MIME: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".woff2": "font/woff2" };
const lib = (p: string) => join(ROOT, "node_modules", p);
const FILES: Record<string, string> = {
  ...Object.fromEntries(["app.js", "scene.js", "terrain.js", "style.css", "icon.svg"].map((f) => [`/${f}`, join(ROOT, "public", f)])),
  "/lib/three.module.js": lib("three/build/three.module.js"),
  "/lib/three.core.js": lib("three/build/three.core.js"),
  "/lib/OrbitControls.js": lib("three/examples/jsm/controls/OrbitControls.js"),
  "/lib/display.woff2": lib("@fontsource-variable/bricolage-grotesque/files/bricolage-grotesque-latin-wght-normal.woff2"),
  "/lib/text-400.woff2": lib("@fontsource/atkinson-hyperlegible-next/files/atkinson-hyperlegible-next-latin-400-normal.woff2"),
  "/lib/text-700.woff2": lib("@fontsource/atkinson-hyperlegible-next/files/atkinson-hyperlegible-next-latin-700-normal.woff2"),
};

type Role = { kind: "keeper"; id: string; name: string } | { kind: "visitor"; id: string; name: string };
class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}
const digest = (s: string) => createHash("sha256").update(s).digest();

export function createVillageServer(opts: { sim: Simulation; store: Store; config: Config; island: Island; keeperKey: string; publicUrl: string; demo: boolean }) {
  const { sim, store, config, island, keeperKey, publicUrl, demo } = opts;
  const streams = new Map<ServerResponse, Role>();
  sim.watchers = () => streams.size;

  const roleFor = (key: string): Role | null => {
    if (timingSafeEqual(digest(key), digest(keeperKey))) return { kind: "keeper", id: "keeper", name: "The keeper" };
    const invite = store.invites().find((i) => timingSafeEqual(digest(i.key), digest(key)));
    return invite ? { kind: "visitor", id: digest(invite.key).toString("hex").slice(0, 16), name: invite.name } : null;
  };
  const role = (req: IncomingMessage): Role | null => {
    const key = /(?:^|;\s*)village_key=([^;]+)/.exec(req.headers.cookie ?? "")?.[1];
    return key ? roleFor(decodeURIComponent(key)) : null;
  };

  const snapshot = (who: Role) => {
    const { state, hour } = sim.village;
    return {
      type: "state", villageName: config.villageName, demo, role: who.kind, status: sim.status, pace: sim.pace, thinking: sim.thinking,
      day: state.day, round: state.round, roundsPerDay: config.pace.roundsPerDay, hour,
      villagers: state.villagers.map(({ recent: _r, links: _l, ...v }) => v),
      away: state.away.map((v) => ({ id: v.id, name: v.name, color: v.color })),
      waiting: sim.waiting.map((w) => (who.kind === "keeper" ? w : { ...w, reason: "" })),
      buildings: state.buildings, customs: state.customs, stock: state.stock, bottlesAfloat: store.countAfloat(),
      ...(who.kind === "keeper" ? { usage: store.usageToday(), budget: config.budget, problems: Object.fromEntries(sim.problems) } : {}),
    };
  };
  const send = (res: ServerResponse, message: unknown) => res.write(`data: ${JSON.stringify(message)}\n\n`);
  const broadcast = (message: unknown) => { for (const res of streams.keys()) send(res, message); };
  sim.onMessage = (m) => {
    if (m.type === "state") for (const [res, who] of streams) send(res, snapshot(who));
    else broadcast(m);
  };
  const heartbeat = setInterval(() => { for (const res of streams.keys()) res.write(": still here\n\n"); }, 25_000);
  heartbeat.unref();

  const json = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
    res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers }).end(JSON.stringify(body));
  };
  const body = async (req: IncomingMessage): Promise<Record<string, unknown>> => {
    // Requiring JSON means other websites cannot post here through a visitor's browser.
    if (!req.headers["content-type"]?.startsWith("application/json")) throw new HttpError(415, "Send JSON.");
    let text = "";
    for await (const chunk of req) {
      text += chunk;
      if (text.length > 20_000) throw new HttpError(413, "That is too long.");
    }
    try {
      const value = JSON.parse(text);
      if (value && typeof value === "object") return value;
    } catch { /* handled below */ }
    throw new HttpError(400, "That was not valid JSON.");
  };

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? "/", "http://village");
    const path = url.pathname;
    const method = req.method === "HEAD" ? "GET" : req.method;
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("referrer-policy", "no-referrer");

    if (method === "GET" && path === "/") {
      const nonce = randomBytes(16).toString("base64");
      const html = readFileSync(join(ROOT, "public", "index.html"), "utf8").replaceAll("{{nonce}}", nonce);
      res.writeHead(200, {
        "content-type": MIME[".html"], "cache-control": "no-cache",
        "content-security-policy": `default-src 'self'; script-src 'self' 'nonce-${nonce}'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`,
      }).end(html);
      return;
    }
    if (method === "GET" && FILES[path]) {
      res.writeHead(200, { "content-type": MIME[extname(FILES[path])] ?? "application/octet-stream", "cache-control": path.startsWith("/lib/") ? "public, max-age=86400" : "no-cache" }).end(readFileSync(FILES[path]));
      return;
    }
    const nameOf = (id: string) => sim.village.nameOf(id);
    if (method === "GET" && path === "/feed") {
      res.writeHead(200, { "content-type": MIME[".html"], "content-security-policy": "default-src 'none'; style-src 'self'; font-src 'self'" }).end(feedPage(config.villageName, store.posts(50, true), nameOf));
      return;
    }
    if (method === "GET" && path === "/feed.xml") {
      res.writeHead(200, { "content-type": "application/rss+xml; charset=utf-8" }).end(feedXml(config.villageName, store.posts(50, true), nameOf, publicUrl));
      return;
    }
    if (method === "POST" && path === "/api/join") {
      const key = String((await body(req)).key ?? "").trim();
      if (!roleFor(key)) throw new HttpError(403, "That key does not open this village. Ask the keeper for a new invitation.");
      json(res, 200, { ok: true }, { "set-cookie": `village_key=${encodeURIComponent(key)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000${publicUrl.startsWith("https:") ? "; Secure" : ""}` });
      return;
    }
    if (!path.startsWith("/api/")) throw new HttpError(404, "Nothing here.");

    const who = role(req);
    if (!who) throw new HttpError(401, "You need an invitation to watch this village.");
    const route = `${method} ${path}`;

    if (route === "GET /api/stream") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", "x-accel-buffering": "no" });
      streams.set(res, who);
      send(res, snapshot(who));
      res.on("close", () => streams.delete(res));
      return;
    }
    if (route === "GET /api/island") return json(res, 200, island);
    if (route === "GET /api/events") {
      const before = Number(url.searchParams.get("before")) || undefined;
      return json(res, 200, store.events(120, before));
    }
    const one = /^\/api\/villagers\/([^/]+)$/.exec(path);
    if (method === "GET" && one) {
      const v = sim.village.villager(decodeURIComponent(one[1]!));
      if (!v) throw new HttpError(404, "Nobody here has that name.");
      return json(res, 200, { recent: v.recent, snapshots: store.snapshots(v.id) });
    }
    if (route === "GET /api/posts") return json(res, 200, store.posts(100, who.kind !== "keeper"));
    if (route === "GET /api/bottles") return json(res, 200, store.bottles());
    if (route === "POST /api/bottles") {
      const text = clip(String((await body(req)).text ?? "").trim(), config.bottles.maxLength);
      if (!text) throw new HttpError(400, "Write something first.");
      if (who.kind === "visitor" && store.bottlesFrom(who.id, Date.now() - 86_400_000) >= config.bottles.maxPerVisitorPerDay) {
        throw new HttpError(429, `You can send ${config.bottles.maxPerVisitorPerDay} bottles a day. Try again tomorrow.`);
      }
      const b = store.addBottle(who.id, who.name, text);
      broadcast({ type: "event", event: store.addEvent({ day: sim.village.state.day, hour: sim.village.hour, kind: "bottle", actor: null, place: "beach", text: `A bottle from ${who.name} washed ashore: ${text}`, data: { bottle: b.id } }) });
      sim.onMessage({ type: "state" });
      return json(res, 201, b);
    }

    if (who.kind !== "keeper") throw new HttpError(403, "Only the keeper can do that.");
    if (route === "POST /api/control") {
      const b = await body(req);
      if (typeof b.paused === "boolean") sim.setPaused(b.paused);
      if (b.pace !== undefined) {
        const pace = Number(b.pace);
        if (!(pace >= 1 && pace <= 86_400)) throw new HttpError(400, "The pace must be between 1 second and a day.");
        sim.setPace(pace);
      }
      if (b.step === true && sim.status === "paused") void sim.step();
      return json(res, 200, { ok: true });
    }
    if (route === "GET /api/usage") return json(res, 200, store.usageTotals());
    if (route === "GET /api/invites") return json(res, 200, store.invites());
    if (route === "POST /api/invites") {
      const name = clean((await body(req)).name, 40);
      if (!name) throw new HttpError(400, "Give the invitation a name, so the villagers know who is writing.");
      const invite = { key: randomBytes(16).toString("base64url"), name, ts: Date.now() };
      store.addInvite(invite);
      return json(res, 201, invite);
    }
    if (route === "POST /api/invites/remove") {
      store.removeInvite(String((await body(req)).key));
      for (const [stream, r] of streams) if (r.kind === "visitor" && !store.invites().some((i) => digest(i.key).toString("hex").slice(0, 16) === r.id)) stream.end();
      return json(res, 200, { ok: true });
    }
    if (route === "POST /api/posts/status") {
      const b = await body(req);
      if (b.status !== "public" && b.status !== "hidden") throw new HttpError(400, "Unknown status.");
      store.setPostStatus(Number(b.id), b.status);
      return json(res, 200, { ok: true });
    }
    if (route === "POST /api/bottles/remove") {
      store.deleteBottle(Number((await body(req)).id));
      sim.onMessage({ type: "state" });
      return json(res, 200, { ok: true });
    }
    throw new HttpError(404, "Nothing here.");
  }

  return createServer((req, res) => {
    handle(req, res).catch((e: unknown) => {
      const status = e instanceof HttpError ? e.status : 500;
      if (status === 500) console.error(e);
      if (res.headersSent) res.end();
      else json(res, status, { error: e instanceof HttpError ? e.message : "Something went wrong on the island." });
    });
  });
}

function findKeeperKey(dataDir: string): string {
  const fromEnv = process.env.KEEPER_KEY?.trim();
  if (fromEnv) {
    if (fromEnv.length < 16) throw new Error("KEEPER_KEY must be at least 16 characters.");
    return fromEnv;
  }
  const file = join(dataDir, "keeper.key");
  if (!existsSync(file)) {
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(file, randomBytes(24).toString("base64url"));
    chmodSync(file, 0o600);
  }
  return readFileSync(file, "utf8").trim();
}

function main() {
  const demo = process.argv.includes("--demo");
  const { config, island } = loadConfig(ROOT, demo);
  const dataDir = resolve(process.env.DATA_DIR || join(ROOT, "data"));
  const store = new Store(join(dataDir, demo ? "demo.db" : "village.db"));
  const sim = new Simulation(config, island, store, new Outside(config.outside));
  const host = process.env.HOST || "127.0.0.1";
  const port = Number(process.env.PORT || 4600);
  const publicUrl = (process.env.PUBLIC_URL || `http://localhost:${port}`).replace(/\/$/, "");
  const keeperKey = findKeeperKey(dataDir);
  const server = createVillageServer({ sim, store, config, island, keeperKey, publicUrl, demo });
  server.listen(port, host, () => {
    console.log(`\n${config.villageName} is ready.${demo ? " Demo mode: scripted villagers, no AI models." : ""}`);
    console.log(`Your private keeper link: ${publicUrl}/#key=${encodeURIComponent(keeperKey)}`);
    console.log(`The public village paper: ${publicUrl}/feed`);
    for (const w of sim.waiting) console.log(`${w.name} (${w.model}) has not arrived: ${w.reason}`);
  });
  void sim.run();
  const quit = () => {
    sim.stop();
    server.close();
    server.closeAllConnections();
    setTimeout(() => process.exit(0), 200);
  };
  process.on("SIGINT", quit);
  process.on("SIGTERM", quit);
}
if (import.meta.main ?? process.argv[1] === import.meta.filename) main();
