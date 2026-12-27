import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { test } from "node:test";
import { loadConfig, validateConfig, type VillagerConfig } from "../src/config.ts";
import { Store } from "../src/db.ts";
import { parseMove, parseReflection, TURN_SCHEMA, turnPrompt } from "../src/mind.ts";
import { Outside, parseFeed, plainText } from "../src/outside.ts";
import { anthropic } from "../src/providers/anthropic.ts";
import { gemini } from "../src/providers/gemini.ts";
import { openaiCompatible } from "../src/providers/openai.ts";
import { scripted } from "../src/providers/scripted.ts";
import { Declined } from "../src/providers/types.ts";
import { createVillageServer } from "../src/server.ts";
import { Simulation } from "../src/sim.ts";
import type { Move, Village } from "../src/world.ts";

const ROOT = resolve(import.meta.dirname, "..");
function seeded(seed: number) { return () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; }; }
const quietOutside = () => ({
  news: async () => ({ text: "1. A calm day (Test)", links: [{ title: "A calm day", url: "https://www.nasa.gov/x" }] }),
  lookUp: async (t: string) => ({ text: `About ${t}`, links: [] }), weather: async () => ({ text: "Dry", links: [] }), readPage: async () => ({ text: "Page", links: [] }),
}) as unknown as Outside;

function setup(think?: (c: VillagerConfig, v: Village) => any) {
  const { config, island } = loadConfig(ROOT, true);
  const store = new Store(":memory:");
  const random = seeded(7);
  const sim = new Simulation(config, island, store, quietOutside(), think ?? ((c, v) => scripted(v, c.name.toLowerCase(), random)));
  return { config, island, store, sim, village: sim.village };
}
const move = (m: Partial<Move>): Move => ({ thought: "", say: "", action: "wait", target: "", text: "", ...m });

test("a village lives through many days without breaking its own rules", async () => {
  const { sim, store, island, config, village } = setup();
  store.addBottle("a", "Ada", "Hello?");
  const n = config.villagers.length;
  for (let i = 0; i < n * (config.pace.roundsPerDay + 1) * 12; i++) await sim.step();
  assert.equal(village.state.day, 13);
  for (const v of village.state.villagers) {
    assert.ok(v.energy >= 0 && v.energy <= 100 && v.fullness >= 0 && v.fullness <= 100);
    assert.ok(village.carried(v) <= island.carryLimit);
    assert.ok(Object.values(v.inventory).every((x) => x > 0));
    assert.equal(store.snapshots(v.id).length, 12);
  }
  assert.ok(Object.values(village.state.stock).every((x) => x >= 0));
  assert.ok(village.state.buildings.some((b) => b.done));
  assert.ok(store.bottles()[0]!.reply);
  assert.equal(sim.problems.size, 0);
});

test("the village survives a restart, and villagers can leave and return", () => {
  const { config, island, store, village } = setup();
  village.villager("wren").mind.identity = "I keep the fire.";
  store.set("world", village.state);
  const fewer = { ...config, villagers: config.villagers.slice(1) };
  const without = new Simulation(fewer, island, store, quietOutside());
  assert.equal(without.village.villager("wren"), undefined);
  assert.equal(without.village.nameOf("wren"), "Wren");
  store.set("world", without.village.state);
  const back = new Simulation(config, island, store, quietOutside());
  assert.equal(back.village.villager("wren").mind.identity, "I keep the fire.");
});

test("speech stays in place, letters travel, building takes materials from several people", async () => {
  const { village, island } = setup();
  const [wren, moss, juno] = ["wren", "moss", "juno"].map((id) => village.villager(id)) as [any, any, any];
  juno.place = "harbour";
  await village.act(wren, move({ say: "Morning!" }));
  assert.match(moss.recent.at(-1).text, /Morning!/);
  assert.equal(juno.recent.length, 0);
  await village.act(wren, move({ action: "write_letter", target: "juno", text: "Come back soon" }));
  assert.match(juno.recent.at(-1).text, /private letter from Wren/);
  assert.doesNotMatch(moss.recent.at(-1).text, /Come back soon/);

  wren.inventory = { wood: 4 };
  moss.inventory = { clay: 3 };
  await village.act(wren, move({ action: "build", target: "hut", text: "Nest" }));
  assert.deepEqual(village.state.buildings[0]!.missing, { clay: 2 });
  await village.act(moss, move({ action: "build", target: "Nest" }));
  assert.equal(village.state.buildings[0]!.done, true);
  assert.deepEqual(village.state.buildings[0]!.builders, ["wren", "moss"]);
  assert.deepEqual(moss.inventory, { clay: 1 });
  assert.equal(island.buildings.hut!.needs.clay, 2);
});

test("a starving villager can still gather food, but nothing else", () => {
  const { village } = setup();
  const v = village.villager("wren");
  v.fullness = 0;
  const canGather = (place: string) => { v.place = place; return village.options(v).some((o) => o.action === "gather"); };
  assert.equal(canGather("harbour"), true);
  assert.equal(canGather("quarry"), false);
});

test("giving cannot create or destroy goods", async () => {
  const { village } = setup();
  const wren = village.villager("wren"), moss = village.villager("moss");
  wren.inventory = { fish: 5 };
  moss.inventory = { stone: 10 };
  await village.act(wren, move({ action: "give", target: "Moss", text: "99 fish" }));
  assert.deepEqual(wren.inventory, { fish: 3 });
  assert.deepEqual(moss.inventory, { stone: 10, fish: 2 });
  await village.act(wren, move({ action: "give", target: "Moss", text: "gold" }));
  assert.match(wren.recent.at(-1)!.text, /did not have/);
});

test("a custom needs more than half the village, and each villager counts once", async () => {
  const { village } = setup();
  await village.act(village.villager("wren"), move({ action: "propose_custom", text: "Share the catch" }));
  const c = village.state.customs[0]!;
  const back = move({ action: "support_custom", target: String(c.id) });
  await village.act(village.villager("wren"), back);
  assert.equal(c.supporters.length, 1);
  for (const id of ["moss", "juno"]) await village.act(village.villager(id), back);
  assert.equal(c.status, "proposed");
  await village.act(village.villager("pike"), back);
  assert.equal(c.status, "adopted");
});

test("impossible or invented actions change nothing but the villager's memory", async () => {
  const { village } = setup();
  const v = village.villager("wren");
  await village.act(v, move({ action: "gather" }));
  assert.match(v.recent.at(-1)!.text, /not possible here/);
  await village.act(v, move({ action: "go", target: "Paris" }));
  assert.equal(v.place, "square");
  await village.act(v, move({ action: "explode" }));
  assert.deepEqual(v.inventory, {});
});

test("answers from small models are read tolerantly", () => {
  const m = parseMove('Sure!\n```json\n{"thought":"hm","say":"hi","action":"go","target":"Harbour","text":""}\n```');
  assert.equal(m.action, "go");
  assert.throws(() => parseMove("I would like to walk"));
  const { village } = setup();
  const v = village.villager("wren");
  const mind = parseReflection('{"mood":"","identity":"","beliefs":"x","goals":null,"relationships":[{"name":"MOSS","trust":99,"note":"kind"},{"name":"Nobody","trust":1,"note":""}],"memories":[],"diary":"d"}', village, v);
  assert.equal(mind.identity, v.mind.identity);
  assert.deepEqual(mind.relationships, { moss: { trust: 5, note: "kind" } });
});

test("a failing model sits out without stopping the others", async () => {
  const { sim, village, store } = setup((c, v) => c.name === "Wren" ? async () => { throw new Error("boom"); }
    : c.name === "Moss" ? async () => { throw new Declined("no"); } : scripted(v, c.name.toLowerCase(), seeded(1)));
  for (let i = 0; i < village.state.villagers.length * 3; i++) await sim.step();
  assert.equal(sim.problems.get("wren")!.count, 1);
  assert.equal(sim.problems.has("moss"), false);
  assert.ok(store.events(200).some((e) => e.actor === "juno"));
});

test("the daily budget stops the village, and a new village starts paused", async () => {
  const { sim, config, village } = setup(() => async () => ({ text: '{"action":"wait"}', input: 1_000_000, output: 0 }));
  assert.equal(sim.status, "paused");
  sim.setPaused(false);
  sim.config.villagers = sim.config.villagers.map((v) => ({ ...v, price: { input: config.budget.dailyUsd, output: 0 } }));
  assert.equal(sim.status, "running");
  await sim.step();
  assert.equal(sim.status, "budget");
  assert.equal(village.state.next, 1);
});

test("the radio only opens for listed sites", async () => {
  const { config } = loadConfig(ROOT, true);
  const o = new Outside(config.outside);
  assert.ok(o.allowed("https://www.bbc.com/news/1"));
  for (const bad of ["http://www.bbc.com/", "https://bbc.com.evil.test/", "https://127.0.0.1/", "https://bbc.com:8080/", "https://a@bbc.com/", "file:///etc/passwd", "nope"]) assert.equal(o.allowed(bad), false, bad);
  await assert.rejects(o.readPage({ title: "x", url: "https://localhost/" }), /not on the list/);
});

test("feeds and pages are reduced to plain text", () => {
  const items = parseFeed(`<rss><item><title><![CDATA[Whales &amp; tides]]></title><description>&lt;b&gt;Big&lt;/b&gt; news</description><link>https://a.test/1</link></item></rss>`);
  assert.deepEqual(items, [{ title: "Whales & tides", summary: "Big news", url: "https://a.test/1" }]);
  assert.equal(parseFeed(`<feed><entry><title>T</title><link href="https://a.test/2"/><summary>s</summary></entry></feed>`)[0]!.url, "https://a.test/2");
  assert.equal(plainText("<script>x()</script><p>Hi&nbsp;there</p>"), "Hi there");
});

test("config mistakes are explained", () => {
  const { config } = loadConfig(ROOT, true);
  assert.throws(() => validateConfig({ ...config, villagers: [{ ...config.villagers[0]!, provider: "nowhere" }] }), /at least two villagers[\s\S]*unknown provider "nowhere"/);
});

test("each kind of provider sends the right request and reads the answer", async () => {
  const seen: { url: string; headers: any; body: any }[] = [];
  let reply: unknown;
  const server = createServer(async (req, res) => {
    let b = "";
    for await (const c of req) b += c;
    seen.push({ url: req.url!, headers: req.headers, body: JSON.parse(b) });
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(reply));
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.TEST_VILLAGE_KEY = "k";
  const req = { system: "S", prompt: "P", schemaName: "turn", schema: TURN_SCHEMA };
  const v = { name: "A", color: "#000000", provider: "p", model: "m", effort: "low" as const };
  try {
    reply = { id: "1", type: "message", role: "assistant", model: "m", stop_reason: "end_turn", content: [{ type: "thinking", thinking: "", signature: "x" }, { type: "text", text: "{}" }], usage: { input_tokens: 5, output_tokens: 7 } };
    assert.deepEqual(await anthropic({ type: "anthropic", baseUrl, apiKeyEnv: "TEST_VILLAGE_KEY" }, v)(req), { text: "{}", input: 5, output: 7 });
    assert.ok([seen[0]!.headers["x-api-key"], seen[0]!.headers.authorization].some((h) => h?.endsWith("k")));
    assert.deepEqual(seen[0]!.body.output_config, { format: { type: "json_schema", schema: TURN_SCHEMA }, effort: "low" });
    reply = { ...(reply as object), stop_reason: "refusal", content: [] };
    await assert.rejects(anthropic({ type: "anthropic", baseUrl, apiKeyEnv: "TEST_VILLAGE_KEY" }, v)(req), Declined);

    reply = { choices: [{ finish_reason: "stop", message: { content: "{}" } }], usage: { prompt_tokens: 3, completion_tokens: 4 } };
    assert.deepEqual(await openaiCompatible({ type: "openai-compatible", baseUrl: `${baseUrl}/v1/`, apiKeyEnv: "TEST_VILLAGE_KEY", maxTokensParam: "max_completion_tokens" }, v)(req), { text: "{}", input: 3, output: 4 });
    const o = seen.at(-1)!;
    assert.equal(o.url, "/v1/chat/completions");
    assert.equal(o.headers.authorization, "Bearer k");
    assert.equal(o.body.max_completion_tokens, 8000);
    assert.equal(o.body.response_format.json_schema.strict, true);
    await openaiCompatible({ type: "openai-compatible", baseUrl, jsonSchema: false }, v)(req);
    assert.equal(seen.at(-1)!.body.response_format, undefined);
    assert.match(seen.at(-1)!.body.messages[0].content, /JSON object/);

    reply = { candidates: [{ finishReason: "STOP", content: { parts: [{ text: "hm", thought: true }, { text: "{}" }] } }], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 2, thoughtsTokenCount: 3 } };
    assert.deepEqual(await gemini({ type: "gemini", baseUrl, apiKeyEnv: "TEST_VILLAGE_KEY" }, v)(req), { text: "{}", input: 1, output: 5 });
    assert.equal(seen.at(-1)!.url, "/models/m:generateContent");
    assert.equal(seen.at(-1)!.headers["x-goog-api-key"], "k");
  } finally { server.close(); }
});

test("only invited people get in, and only the keeper is in charge", async () => {
  const { sim, store, config, island } = setup();
  const keeperKey = "keeper-key-for-tests";
  const server = createVillageServer({ sim, store, config, island, keeperKey, publicUrl: "http://x", demo: true }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const as = (key?: string) => ({ ...(key ? { cookie: `village_key=${key}` } : {}), "content-type": "application/json" });
  const post = (path: string, body: unknown, key?: string) => fetch(base + path, { method: "POST", headers: as(key), body: JSON.stringify(body) });
  try {
    for (const p of ["/api/stream", "/api/events", "/api/bottles", "/api/island", "/api/villagers/wren"]) assert.equal((await fetch(base + p)).status, 401, p);
    assert.equal((await post("/api/join", { key: "wrong" })).status, 403);
    assert.match((await post("/api/join", { key: keeperKey })).headers.get("set-cookie")!, /HttpOnly; SameSite=Lax/);

    const invite = await (await post("/api/invites", { name: "Ada <b>" }, keeperKey)).json() as any;
    assert.equal((await fetch(`${base}/api/events`, { headers: as(invite.key) })).status, 200);
    for (const p of ["/api/control", "/api/invites", "/api/posts/status", "/api/bottles/remove"]) assert.equal((await post(p, {}, invite.key)).status, 403, p);
    assert.equal((await fetch(`${base}/api/invites`, { headers: as(invite.key) })).status, 403);

    for (let i = 0; i < config.bottles.maxPerVisitorPerDay; i++) assert.equal((await post("/api/bottles", { text: "hi" }, invite.key)).status, 201);
    assert.equal((await post("/api/bottles", { text: "hi" }, invite.key)).status, 429);
    assert.equal((await fetch(`${base}/api/bottles`, { method: "POST", headers: { cookie: `village_key=${keeperKey}`, "content-type": "text/plain" }, body: '{"text":"x"}' })).status, 415);
    assert.match(turnPrompt(sim.village, Object.assign(sim.village.villager("wren"), { place: "beach" }), store.afloat()), /from "Ada <b>": "hi"/);

    const p = store.addPost({ day: 1, author: "wren", title: "<script>alert(1)</script>", body: "Hello & bye", status: "public" });
    store.addPost({ day: 1, author: "wren", title: "Secret draft", body: "x", status: "held" });
    let page = await (await fetch(`${base}/feed`)).text();
    assert.ok(!page.includes("<script>") && page.includes("Hello &#38; bye") && !page.includes("Secret draft"));
    await post("/api/posts/status", { id: p.id, status: "hidden" }, keeperKey);
    page = await (await fetch(`${base}/feed.xml`)).text();
    assert.ok(!page.includes("Hello"));

    await post("/api/invites/remove", { key: invite.key }, keeperKey);
    assert.equal((await fetch(`${base}/api/events`, { headers: as(invite.key) })).status, 401);
    assert.equal((await fetch(`${base}/../village.config.json`)).status, 404);
  } finally { server.closeAllConnections(); server.close(); }
});
