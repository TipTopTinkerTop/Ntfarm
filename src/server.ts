import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { generate } from "../public/land.js";
import { explain } from "./blocks.ts";
import { residents, roofOf, roomAt } from "./builds.ts";
import { loadConfig, SPEED, villagerId, type Config, type Island } from "./config.ts";
import { feedPage, feedXml } from "./feed.ts";
import * as guests from "./guests.ts";
import { Outside } from "./outside.ts";
import { clean, clip } from "./text.ts";
import { type Villager } from "./world.ts";
import { Refused, Worlds, type ModelChoice, type World } from "./worlds.ts";

const ROOT = resolve(import.meta.dirname, "..");
const MIME: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".woff2": "font/woff2" };
const lib = (p: string) => join(ROOT, "node_modules", p);
const FILES: Record<string, string> = {
  ...Object.fromEntries(["app.js", "ui.js", "worlds.js", "land.js", "blocks.js", "ground.js", "people.js", "playback.js", "pace.js", "play.js", "scene.js", "style.css", "icon.svg"].map((f) => [`/${f}`, join(ROOT, "public", f)])),
  "/lib/three.module.js": lib("three/build/three.module.js"),
  "/lib/three.core.js": lib("three/build/three.core.js"),
  "/lib/OrbitControls.js": lib("three/examples/jsm/controls/OrbitControls.js"),
  "/lib/display.woff2": lib("@fontsource-variable/bricolage-grotesque/files/bricolage-grotesque-latin-wght-normal.woff2"),
  "/lib/text-400.woff2": lib("@fontsource/atkinson-hyperlegible-next/files/atkinson-hyperlegible-next-latin-400-normal.woff2"),
  "/lib/text-700.woff2": lib("@fontsource/atkinson-hyperlegible-next/files/atkinson-hyperlegible-next-latin-700-normal.woff2"),
};

/** The keeper follows whichever world is open. A visitor belongs to the world they were invited to. */
type Role = { id: string; name: string; /** May walk the island in person. */ play: boolean } & ({ kind: "keeper" } | { kind: "visitor"; world: string });
type Stream = { who: Role; world: string };
const AWAY_AFTER = 20_000; // milliseconds without a connection before someone counts as gone
class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}
const digest = (s: string) => createHash("sha256").update(s).digest();

export function createVillageServer(opts: { worlds: Worlds; config: Config; island: Island; keeperKey: string; publicUrl: string; demo: boolean }) {
  const { worlds, config, island, keeperKey, publicUrl, demo } = opts;
  const streams = new Map<ServerResponse, Stream>();
  let ground: Buffer | undefined;
  worlds.watchers = (id) => [...streams.values()].filter((s) => s.world === id).length;

  const visitorId = (key: string) => digest(key).toString("hex").slice(0, 16);
  const roleFor = (key: string): Role | null => {
    if (timingSafeEqual(digest(key), digest(keeperKey))) return { kind: "keeper", id: "keeper", name: "The keeper", play: true };
    for (const w of worlds.list()) {
      const invite = w.store.invites().find((i) => timingSafeEqual(digest(i.key), digest(key)));
      if (invite) return { kind: "visitor", id: visitorId(invite.key), name: invite.name, play: !!invite.play, world: w.id };
    }
    return null;
  };
  const role = (req: IncomingMessage): Role | null => {
    const key = /(?:^|;\s*)village_key=([^;]+)/.exec(req.headers.cookie ?? "")?.[1];
    return key ? roleFor(decodeURIComponent(key)) : null;
  };

  const rules = (b: Record<string, unknown>) => ({ building: b.building, danger: b.danger, fighting: b.fighting, planning: b.planning });
  const snapshot = ({ id, meta, store, sim }: World, who: Role) => {
    const { state, hour, isNight } = sim.village;
    return {
      type: "state", worldName: who.kind === "keeper" ? meta.name : meta.island, paper: `/paper/${id}`, demo, role: who.kind, status: sim.status, speed: sim.speed, asleep: sim.config.pace.asleep, planning: sim.config.planning, clock: sim.clock, thinking: sim.thinking, me: guests.guestId(who.id), mayPlay: who.play,
      day: state.day, hour, night: isNight, danger: sim.village.config.danger, creatures: state.creatures, graves: state.graves, piles: state.piles,
      villagers: state.villagers.map(({ recent: _r, links: _l, ...v }, i) => ({ ...v, inside: roomAt(sim.village, state.villagers[i]!)?.build.id ?? null })),
      guests: state.guests.map(({ recent: _r, links: _l, mind: _m, blocks: _b, ...v }, i) => ({ ...v, inside: v.out || v.down ? null : roomAt(sim.village, state.guests[i]!)?.build.id ?? null })),
      away: state.away.map((v) => ({ id: v.id, name: v.name, color: v.color })),
      waiting: sim.waiting.map((w) => (who.kind === "keeper" ? w : { ...w, reason: "" })),
      customs: state.customs, bottlesAfloat: store.countAfloat(),
      land: state.land.version, builds: state.builds.filter((b) => Object.keys(b.signals).length).map((b) => ({ id: b.id, signals: b.signals })),
      ...(who.kind === "keeper" ? { usage: worlds.ledger.today(), callsPerDay: sim.callsPerDay, budget: config.budget, problems: Object.fromEntries(sim.problems) } : {}),
    };
  };
  const send = (res: ServerResponse, message: unknown) => { if (!res.writableEnded) res.write(`data: ${JSON.stringify(message)}\n\n`); };
  worlds.onMessage = (id, m) => {
    const world = worlds.get(id);
    for (const [res, s] of streams) {
      if (s.world === id && world) send(res, m.type === "state" ? snapshot(world, s.who) : m);
    }
  };
  /** What someone who has jumped in can see and do from where they stand. */
  const mine = (world: World, v: Villager, note = "") => {
    const { village } = world.sim;
    return { id: v.id, at: [v.x, v.y, v.z], down: !!v.down, health: v.health, energy: Math.round(v.energy), fullness: v.fullness, inventory: v.inventory, blocks: v.blocks ?? {}, home: v.home ?? null, placing: village.config.building !== "buildings", note, options: guests.options(village, v), recent: v.recent.slice(-30) };
  };
  const sendHome = (world: World, id: string) => { const v = world.sim.village.state.guests.find((g) => g.id === guests.guestId(id)); if (v) void world.sim.visit((village) => guests.leave(village, v)); };
  /** Whoever closes the page leaves the island, unless they are soon back. */
  const checkGone = (world: World, who: Role) => {
    const v = world.sim.village.state.guests.find((g) => g.id === guests.guestId(who.id));
    if (!v || v.out || [...streams.values()].some((s) => s.world === world.id && s.who.id === who.id)) return;
    void world.sim.visit((village) => guests.leave(village, v));
  };
  /** Tells the keeper's other tabs that a different world is open now. */
  const keeperMoved = () => { for (const [res, s] of streams) if (s.who.kind === "keeper" && !worlds.isOpen(s.world)) { send(res, { type: "moved" }); res.end(); } };
  const heartbeat = setInterval(() => { for (const res of streams.keys()) if (!res.writableEnded) res.write(": still here\n\n"); }, 25_000);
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
    const paper = /^\/paper\/([\w-]+)(\.xml)?$/.exec(path);
    if (method === "GET" && paper) {
      const w = worlds.get(paper[1]!);
      if (!w) throw new HttpError(404, "There is no paper at this address.");
      const nameOf = (id: string) => w.sim.village.nameOf(id), posts = w.store.posts(50, true), at = `/paper/${w.id}`;
      if (paper[2]) res.writeHead(200, { "content-type": "application/rss+xml; charset=utf-8" }).end(feedXml(w.meta.island, posts, nameOf, publicUrl + at));
      else res.writeHead(200, { "content-type": MIME[".html"], "content-security-policy": "default-src 'none'; style-src 'self'; font-src 'self'" }).end(feedPage(w.meta.island, posts, nameOf, at));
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

    if (path === "/api/session" || path === "/api/models" || path.startsWith("/api/worlds")) {
      if (route === "GET /api/session") return json(res, 200, { role: who.kind, name: who.name, demo, world: who.kind === "visitor" ? who.world : worlds.open?.id ?? null });
      if (who.kind !== "keeper") throw new HttpError(403, "Only the keeper can do that.");
      if (route === "GET /api/models") return json(res, 200, { providers: await worlds.models(), lineup: config.villagers.map(({ name, color, provider, model }) => ({ name, color, provider, model })), rules: { building: config.building, danger: config.danger, fighting: config.fighting, planning: config.planning } });
      if (route === "GET /api/worlds") return json(res, 200, [...worlds.list().map((w) => worlds.summary(w)), ...worlds.oldWorlds()].sort((a, b) => b.played - a.played));
      if (method !== "POST") throw new HttpError(404, "Nothing here.");
      const b = await body(req);
      const id = String(b.id ?? "");
      if (route === "POST /api/worlds") {
        const w = worlds.create(b.name, asList(b.villagers).map((v) => ({ name: clean(v.name, 20), color: String(v.color ?? ""), ...choice(v) })), rules(b));
        worlds.switchTo(w.id);
        keeperMoved();
        return json(res, 201, worlds.summary(w));
      }
      if (route === "POST /api/worlds/check") return json(res, 200, await worlds.check(asList(b.models).map(choice)));
      if (route === "POST /api/worlds/open") { worlds.switchTo(id); keeperMoved(); return json(res, 200, { ok: true }); }
      if (route === "POST /api/worlds/rename") { worlds.rename(id, b.name); return json(res, 200, { ok: true }); }
      if (route === "POST /api/worlds/copy") {
        const swaps = Object.fromEntries(asList(b.models).map((m) => [villagerId(String(m.villager ?? "")), choice(m)]));
        return json(res, 201, worlds.summary(await worlds.copy(id, b.name, swaps, rules(b))));
      }
      if (route === "POST /api/worlds/remove") {
        await worlds.remove(id);
        for (const [stream, s] of streams) if (s.world === id) { send(stream, { type: "moved" }); stream.end(); }
        return json(res, 200, { ok: true });
      }
      throw new HttpError(404, "Nothing here.");
    }
    const world = who.kind === "visitor" ? worlds.get(who.world) : worlds.open;
    if (!world) throw new HttpError(409, "No world is open. Open or create one first.");
    const { store, sim } = world;
    const tell = (event: unknown) => { for (const [stream, s] of streams) if (s.world === world.id) send(stream, { type: "event", event }); };

    if (route === "GET /api/island") return json(res, 200, { ...island, designs: sim.village.hasBlocks });
    if (route === "GET /api/ground") {
      // The island as it was in the beginning, one byte for each block.
      res.writeHead(200, { "content-type": "application/octet-stream", "content-encoding": "gzip", "cache-control": "no-store" }).end((ground ??= gzipSync(generate(island).cells)));
      return;
    }
    if (route === "GET /api/land") {
      const { S, H, sea, plants } = generate(island), { land, builds } = sim.village.state;
      return json(res, 200, { S, H, sea, plants, changes: land, builds: builds.map((b) => ({ ...b, roof: roofOf(sim.village, b) })) });
    }
    if (route === "GET /api/builds") {
      return json(res, 200, sim.village.state.builds.filter((b) => !b.landmark).map((b) => ({
        id: b.id, name: b.name, type: b.type ?? null, by: b.by, builders: b.builders, day: b.day, where: sim.village.whereIs(b), count: Object.keys(b.blocks).length, missing: b.missing, store: b.store,
        homeOf: residents(sim.village, b).map((v) => v.id), signs: Object.values(b.blocks).flatMap((x) => (x.s ? [x.s] : [])), report: explain(b, island.blocks, 40),
      })));
    }
    if (route === "GET /api/stream") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", "x-accel-buffering": "no" });
      streams.set(res, { who, world: world.id });
      send(res, snapshot(world, who));
      res.on("close", () => { streams.delete(res); if (who.play) setTimeout(() => { if (worlds.get(world.id) === world) checkGone(world, who); }, AWAY_AFTER).unref(); });
      return;
    }
    if (route === "GET /api/events") {
      const before = Number(url.searchParams.get("before")) || undefined;
      return json(res, 200, store.events(120, before));
    }
    if (path.startsWith("/api/play")) {
      if (!who.play) throw new HttpError(403, "Your invitation is for watching. Ask the keeper if you want to jump in.");
      if (!worlds.isOpen(world.id)) throw new HttpError(409, "This world is resting. The keeper has another one open.");
      const b = method === "POST" ? await body(req) : {}, me = sim.village.state.guests.find((g) => g.id === guests.guestId(who.id));
      if (route === "POST /api/play/enter") return json(res, 200, mine(world, await sim.visit((village) => guests.enter(village, who.id, b.name || who.name, b.color))));
      if (!me || me.out) throw new HttpError(409, "You are not on the island. Jump in first.");
      if (route === "GET /api/play") return json(res, 200, mine(world, me));
      if (route === "POST /api/play/leave") { await sim.visit((village) => guests.leave(village, me)); return json(res, 200, { ok: true }); }
      if (me.down) return json(res, 200, mine(world, me, "You are knocked out until morning."));
      if (route === "POST /api/play/walk") { const ok = await sim.visit((village) => guests.stroll(village, me, b.path), true); return json(res, 200, { ok, at: [me.x, me.y, me.z] }); }
      if (route === "POST /api/play/act") {
        const at = spot(b.at), note = await sim.visit((village) => guests.act(village, me, { action: String(b.action ?? ""), target: String(b.target ?? "").slice(0, 200), text: String(b.text ?? "").slice(0, 2000), ...(at ? { at } : {}) }));
        return json(res, 200, mine(world, me, note));
      }
      if (route === "POST /api/play/block") {
        const at = spot(b.at);
        if (!at) throw new HttpError(400, "Say where.");
        const text = (x: unknown) => (typeof x === "string" ? x : "");
        return json(res, 200, mine(world, me, await sim.visit((village) => guests.block(village, me, { at, k: text(b.k), c: text(b.c), d: text(b.d), n: Number(b.n) || 0, s: text(b.s), name: text(b.name) }))));
      }
      if (route === "POST /api/play/say") {
        const words = clean(b.text, 400);
        if (!words) throw new HttpError(400, "Say something first.");
        return json(res, 200, await sim.visit(() => sim.talk(me, words, String(b.to ?? ""))));
      }
      throw new HttpError(404, "Nothing here.");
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
      tell(store.addEvent({ day: sim.village.state.day, hour: sim.village.hour, kind: "bottle", actor: null, place: "beach", text: `A bottle from ${who.name} washed ashore: ${text}`, data: { bottle: b.id } }));
      sim.onMessage({ type: "state" });
      return json(res, 201, b);
    }

    if (who.kind !== "keeper") throw new HttpError(403, "Only the keeper can do that.");
    if (route === "POST /api/control") {
      const b = await body(req);
      if (typeof b.paused === "boolean") sim.setPaused(b.paused);
      if (b.speed !== undefined) {
        const speed = Number(b.speed);
        if (!(speed >= SPEED.least && speed <= SPEED.most)) throw new HttpError(400, `The speed must be from ${SPEED.least} to ${SPEED.most} minutes a second.`);
        sim.setSpeed(speed);
      }
      if (b.planning !== undefined) worlds.setPlanning(world.id, b.planning);
      if (b.hour === true && sim.status === "paused") void sim.pass(60);
      return json(res, 200, { ok: true });
    }
    if (route === "POST /api/villagers/model") {
      const b = await body(req);
      worlds.setModel(world.id, String(b.villager ?? ""), choice(b));
      return json(res, 200, { ok: true });
    }
    if (route === "GET /api/usage") return json(res, 200, store.usageTotals());
    if (route === "GET /api/invites") return json(res, 200, store.invites());
    if (route === "POST /api/invites") {
      const b = await body(req), name = clean(b.name, 40);
      if (!name) throw new HttpError(400, "Give the invitation a name, so the villagers know who is writing.");
      const invite = { key: randomBytes(16).toString("base64url"), name, ts: Date.now(), play: b.play === true ? 1 : 0 };
      store.addInvite(invite);
      return json(res, 201, invite);
    }
    if (route === "POST /api/invites/play") {
      const b = await body(req);
      store.setInvitePlay(String(b.key), b.play === true);
      // Their page reconnects by itself and learns what has changed.
      for (const [stream, s] of streams) if (s.who.id === visitorId(String(b.key))) stream.end();
      if (b.play !== true) sendHome(world, visitorId(String(b.key)));
      return json(res, 200, { ok: true });
    }
    if (route === "POST /api/invites/remove") {
      const { key } = await body(req);
      store.removeInvite(String(key));
      sendHome(world, visitorId(String(key)));
      for (const [stream, s] of streams) if (s.world === world.id && s.who.kind === "visitor" && !store.invites().some((i) => visitorId(i.key) === s.who.id)) stream.end();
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
      const status = e instanceof HttpError ? e.status : e instanceof Refused ? 400 : 500;
      if (status === 500) console.error(e);
      if (res.headersSent) res.end();
      else json(res, status, { error: status !== 500 ? (e as Error).message : "Something went wrong on the island." });
    });
  });
}

/** Reads a position in whole blocks, or nothing. */
const spot = (x: unknown) => (Array.isArray(x) && x.length === 3 && x.every(Number.isInteger) ? (x as [number, number, number]) : null);
const asList = (x: unknown): Record<string, unknown>[] => (Array.isArray(x) ? x.filter((i) => i && typeof i === "object").slice(0, 20) : []);
function choice(x: Record<string, unknown>): ModelChoice {
  const p = x.price as { input?: unknown; output?: unknown } | null | undefined;
  const input = Number(p?.input), output = Number(p?.output);
  return { provider: String(x.provider ?? ""), model: clean(x.model, 200), ...(p && input >= 0 && output >= 0 ? { price: { input, output } } : {}) };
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

/** Starts the village with the settings in the environment. The Windows launcher calls this too. */
export function main(demo = process.argv.includes("--demo")) {
  const { config, island } = loadConfig(ROOT, demo);
  const dataDir = resolve(process.env.DATA_DIR || join(ROOT, "data"));
  const worlds = new Worlds(demo ? join(dataDir, "demo") : dataDir, config, island, new Outside(config.outside));
  if (demo && !worlds.list().length) worlds.switchTo(worlds.create("Demo island", config.villagers).id);
  const host = process.env.HOST || "127.0.0.1";
  const port = Number(process.env.PORT || 4600);
  const publicUrl = (process.env.PUBLIC_URL || `http://localhost:${port}`).replace(/\/$/, "");
  const keeperKey = findKeeperKey(dataDir);
  const server = createVillageServer({ worlds, config, island, keeperKey, publicUrl, demo });
  server.listen(port, host, () => {
    console.log(`\nThe island is ready.${demo ? " Demo mode: scripted villagers, no AI models." : ""}`);
    console.log(`Your private keeper link: ${publicUrl}/#key=${encodeURIComponent(keeperKey)}`);
    console.log(worlds.open ? `Open world: ${worlds.open.meta.name}` : "No world yet. Open the link to create your first one.");
    for (const w of worlds.open?.sim.waiting ?? []) console.log(`${w.name} (${w.model}) has not arrived: ${w.reason}`);
  });
  const quit = () => {
    worlds.close();
    server.close();
    server.closeAllConnections();
    setTimeout(() => process.exit(0), 200);
  };
  process.on("SIGINT", quit);
  process.on("SIGTERM", quit);
  process.on("SIGHUP", quit); // the window was closed
  return server;
}
if (import.meta.main ?? process.argv[1] === import.meta.filename) main();
