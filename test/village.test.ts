import assert from "node:assert/strict";
import { once } from "node:events";
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { ID, Land, generate } from "../public/land.js";
import * as blocks from "../src/blocks.ts";
import { findSite, rooms, roomAt } from "../src/builds.ts";
import * as guests from "../src/guests.ts";
import { loadConfig, validateConfig, type VillagerConfig } from "../src/config.ts";
import { Ledger, Store } from "../src/db.ts";
import { stalk } from "../src/danger.ts";
import { parsePlan, parseReflection, planPrompt, planSchema, reactionPrompt, reactionSchema } from "../src/mind.ts";
import { Outside, parseFeed, plainText } from "../src/outside.ts";
import { listModels } from "../src/providers/index.ts";
import { anthropic } from "../src/providers/anthropic.ts";
import { gemini } from "../src/providers/gemini.ts";
import { openaiCompatible } from "../src/providers/openai.ts";
import { scripted } from "../src/providers/scripted.ts";
import { Declined } from "../src/providers/types.ts";
import { createVillageServer } from "../src/server.ts";
import { Simulation } from "../src/sim.ts";
import { DAY, type Act, type Move, type Step, type Village, type Villager } from "../src/world.ts";
import { Refused, Worlds } from "../src/worlds.ts";

const ROOT = resolve(import.meta.dirname, "..");
function seeded(seed: number) { return () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; }; }
const quietOutside = () => ({
  news: async () => ({ text: "1. A calm day (Test)", links: [{ title: "A calm day", url: "https://www.nasa.gov/x" }] }),
  lookUp: async (t: string) => ({ text: `About ${t}`, links: [] }), weather: async () => ({ text: "Dry", links: [] }), readPage: async () => ({ text: "Page", links: [] }),
}) as unknown as Outside;

function setup(think?: (c: VillagerConfig, v: Village) => any) {
  const { config, island } = loadConfig(ROOT, true);
  const store = new Store(":memory:");
  const ledger = new Ledger(":memory:");
  const random = seeded(7);
  const sim = new Simulation(config, island, store, quietOutside(), ledger, think ?? ((c, v) => scripted(v, c.name.toLowerCase(), random)));
  return { config, island, store, ledger, sim, village: sim.village };
}
const move = (m: Partial<Move>): Move => ({ thought: "", say: "", action: "wait", target: "", text: "", ...m });

/** Lets the world move on by itself: machines, hunger, night and creatures, while everyone stands still. */
function wait(village: Village, minutes: number) {
  const s = village.state, end = s.time + minutes;
  for (;;) {
    const c = s.creatures.reduce<any>((a, x) => (!a || x.free < a.free ? x : a), null), next = Math.min(s.beat, c?.free ?? Infinity);
    if (next > end) break;
    s.time = Math.max(s.time, next);
    if (s.beat <= next) village.tick(); else stalk(village, c);
  }
  s.time = end;
}
/** A mind that always gives the same plan, and keeps it whatever happens. It notes what it was asked. */
const planner = (steps: Partial<Step>[], asked: { who: string; kind: string; prompt: string }[] = [], more: Record<string, unknown> = {}) => (c: VillagerConfig) => async (req: any) => {
  asked.push({ who: c.name.toLowerCase(), kind: req.schemaName, prompt: req.prompt });
  return { text: JSON.stringify(req.schemaName === "plan" ? { goal: "Live", steps, ...more } : { keep_plan: true, ...more }), input: 0, output: 0 };
};
const step = (action: string, target = "", text = ""): Step => ({ action, target, text });

/** Puts someone down at a place, or right beside a spot. */
function put(village: Village, v: Villager, at: string | { x: number; z: number }) {
  const p = typeof at === "string" ? village.place(at) : at;
  v.x = v.z = -1;
  [v.x, v.y, v.z] = village.freeSpot(p);
  v.place = village.nearest(v).id;
  v.bed = undefined;
}
/** Has someone put up a whole ready-made building where they stand. */
async function raise(village: Village, v: Villager, type: string, name: string) {
  const had = v.inventory;
  v.inventory = { ...village.island.buildings[type]!.needs };
  v.energy = 100;
  await village.act(v, move({ action: "build", target: type, text: name }));
  v.inventory = had;
  const b = village.state.builds.find((x) => x.name === name)!;
  assert.ok(b && village.done(b), v.recent.at(-1)!.text);
  return b;
}

const temporary: string[] = [];
process.on("exit", () => temporary.forEach((d) => rmSync(d, { recursive: true, force: true })));
function worldsIn(dir = mkdtempSync(join(tmpdir(), "worlds-"))) {
  temporary.push(dir);
  const { config, island } = loadConfig(ROOT, true);
  config.providers.second = { type: "scripted" };
  config.providers.locked = { type: "gemini", apiKeyEnv: "TEST_KEY_THAT_IS_NEVER_SET" };
  config.models!.push({ provider: "second", model: "new-mind", effort: "high", price: { input: 1, output: 2 } });
  return { dir, config, island, worlds: new Worlds(dir, config, island, quietOutside()) };
}

test("worlds keep their own lives, and opening one pauses the other", async () => {
  const { dir, config, worlds } = worldsIn();
  const a = worlds.create("First", config.villagers), b = worlds.create("Second", config.villagers.slice(0, 2));
  worlds.switchTo(a.id);
  a.sim.setPaused(false);
  assert.equal(a.sim.status, "running");
  assert.equal(b.sim.status, "resting");
  await a.sim.pass(60);
  worlds.switchTo(b.id);
  await a.sim.idle();
  assert.equal(a.sim.status, "resting");
  assert.equal(b.sim.status, "paused");
  const { time } = a.sim.village.state;
  assert.ok(time >= 60);
  assert.equal(b.sim.village.state.time, 0);
  worlds.close();

  const again = worldsIn(dir).worlds;
  assert.equal(again.open!.meta.name, "Second");
  assert.equal(again.get(a.id)!.sim.village.state.time, time);
  assert.equal(again.get(b.id)!.sim.village.state.villagers.length, 2);
  again.switchTo(a.id);
  assert.equal(again.open!.sim.status, "paused");
  await again.remove(a.id);
  assert.equal(again.open, null);
  assert.deepEqual(readdirSync(join(dir, "worlds")).filter((f) => f.startsWith(a.id)), []);
  again.close();
});

test("a copy goes its own way, with other models if asked, and without the invitations", async () => {
  const { config, worlds } = worldsIn();
  const a = worlds.switchTo(worlds.create("First", config.villagers).id);
  await a.sim.pass(DAY * 1.5);
  a.store.addInvite({ key: "k", name: "Ada", ts: 1, play: 0 });
  const identity = a.sim.village.villager("wren").mind.identity;
  const c = await worlds.copy(a.id, "What if", { wren: { provider: "second", model: "new-mind" } });
  assert.equal(worlds.open!.id, a.id);
  assert.deepEqual(c.meta.copiedFrom, { name: "First", day: a.sim.village.state.day });
  assert.equal(c.sim.village.villager("wren").mind.identity, identity);
  assert.equal(c.sim.village.villager("wren").model, "new-mind");
  assert.deepEqual([c.config.villagers[0]!.effort, c.config.villagers[0]!.price], ["high", { input: 1, output: 2 }]);
  assert.equal(c.config.villagers[1]!.model, "scripted");
  assert.equal(a.sim.village.villager("wren").model, "scripted");
  assert.equal(c.config.villageName, "First");
  assert.deepEqual([c.store.invites(), c.store.usageTotals()], [[], []]);
  assert.match(c.store.events(1)[0]!.text, /copied from "First".*Wren now runs on new-mind/);
  const before = a.store.events(1)[0]!.id;
  await c.sim.pass(60);
  assert.equal(a.store.events(1)[0]!.id, before);
  await assert.rejects(worlds.copy(a.id, "Bad", { wren: { provider: "locked", model: "x" } }), /TEST_KEY_THAT_IS_NEVER_SET is not set/);
  worlds.close();
});

test("a line-up that cannot work is refused with a reason", () => {
  const { config, worlds } = worldsIn();
  const [x, y] = config.villagers as [VillagerConfig, VillagerConfig];
  assert.throws(() => worlds.create(" ", [x, y]), Refused);
  assert.throws(() => worlds.create("A", [x]), /at least two/);
  assert.throws(() => worlds.create("A", [x, { ...y, name: "WREN" }]), /two villagers are called WREN/i);
  assert.throws(() => worlds.create("A", [x, { ...y, name: "!!" }]), /needs a name/);
  assert.throws(() => worlds.create("A", [x, { ...y, provider: "nowhere" }]), /unknown provider/);
  assert.equal(worlds.list().length, 0);
});

test("the village from the first version becomes the first world", () => {
  const { dir, worlds } = worldsIn();
  worlds.close();
  const { village } = setup();
  village.state.day = 9;
  const old = new Store(join(dir, "village.db"));
  old.set("world", village.state);
  old.addUsage("wren", "m", 10, 5, 0.5);
  old.close();
  const moved = worldsIn(dir).worlds;
  assert.equal(moved.open!.sim.village.state.day, 9);
  assert.equal(moved.ledger.today().usd, 0.5);
  moved.close();
  const twice = worldsIn(dir).worlds;
  assert.equal(twice.list().length, 1);
  assert.equal(twice.ledger.today().usd, 0.5);
  twice.close();
});

test("worlds from the old island are kept, but can only be removed", async () => {
  const { dir, config, worlds } = worldsIn();
  const w = worlds.create("Before", config.villagers), state = JSON.parse(JSON.stringify(w.sim.village.state));
  worlds.switchTo(w.id);
  worlds.close();
  delete state.land;
  const store = new Store(join(dir, "worlds", `${w.id}.db`));
  store.set("world", { ...state, day: 12, stock: { fish: 3 } });
  store.close();
  const again = worldsIn(dir).worlds;
  assert.deepEqual([again.open, again.list().length], [null, 0]);
  assert.deepEqual(again.oldWorlds().map((o) => [o.name, o.day, o.old]), [["Before", 12, true]]);
  assert.throws(() => again.switchTo(w.id), /old island/);
  await assert.rejects(again.copy(w.id, "Copy", {}), /old island/);
  assert.equal(readdirSync(join(dir, "worlds")).length > 0, true);
  await again.remove(w.id);
  assert.deepEqual([again.oldWorlds(), readdirSync(join(dir, "worlds")).filter((f) => f.startsWith(w.id))], [[], []]);
  again.close();
});

test("the daily budget is shared by all worlds", () => {
  const { config, worlds } = worldsIn();
  const a = worlds.switchTo(worlds.create("First", config.villagers).id);
  a.sim.setPaused(false);
  worlds.ledger.add({ usd: config.budget.dailyUsd, tokens: 1, calls: 1 });
  assert.equal(a.sim.status, "budget");
  worlds.close();
});

test("a village lives through many days without breaking its own rules", async () => {
  const { sim, store, island, config, village } = setup();
  store.addBottle("a", "Ada", "Hello?");
  await sim.pass(DAY * 5);
  assert.deepEqual([village.state.day, village.hour, config.planning], [6, 6, "day"]);
  for (const v of village.state.villagers) {
    assert.ok(v.energy >= 0 && v.energy <= 100 && v.fullness >= 0 && v.fullness <= 100);
    assert.ok(village.carried(v) <= island.carryLimit);
    assert.ok(Object.values(v.inventory).every((x) => x > 0));
    assert.equal(store.snapshots(v.id).length, 5);
  }
  assert.ok(village.state.fish >= 0 && village.state.fish <= island.resources.fish!.max!);
  assert.ok(village.state.builds.some((b) => b.type && village.done(b)));
  assert.ok(village.state.villagers.some((v) => v.home !== undefined));
  assert.ok(Object.keys(village.state.land.gone).length > 0, "trees have been felled");
  for (const v of village.state.villagers) assert.ok(village.land.stand(v.x, v.y, v.z), `${v.name} has ground under their feet`);
  assert.ok(store.bottles()[0]!.reply);
  assert.equal(sim.problems.size, 0);
});

test("the village survives a restart, and villagers can leave and return", () => {
  const { config, island, store, ledger, village } = setup();
  village.villager("wren").mind.identity = "I keep the fire.";
  store.set("world", village.state);
  const fewer = { ...config, villagers: config.villagers.slice(1) };
  const without = new Simulation(fewer, island, store, quietOutside(), ledger);
  assert.equal(without.village.villager("wren"), undefined);
  assert.equal(without.village.nameOf("wren"), "Wren");
  store.set("world", without.village.state);
  const back = new Simulation(config, island, store, quietOutside(), ledger);
  assert.equal(back.village.villager("wren").mind.identity, "I keep the fire.");
});

test("speech stays in place, letters travel, building takes materials from several people", async () => {
  const { village, island } = setup();
  const [wren, moss, juno] = ["wren", "moss", "juno"].map((id) => village.villager(id)) as [any, any, any];
  put(village, juno, "harbour");
  await village.act(wren, move({ say: "Morning!" }));
  assert.match(moss.recent.at(-1).text, /Morning!/);
  assert.equal(juno.recent.length, 0);
  await village.act(wren, move({ action: "write_letter", target: "juno", text: "Come back soon" }));
  assert.match(juno.recent.at(-1).text, /private letter from Wren/);
  assert.doesNotMatch(moss.recent.at(-1).text, /Come back soon/);

  wren.inventory = { wood: 8 };
  moss.inventory = { clay: 3, stone: 3 };
  await village.act(wren, move({ action: "build", target: "hut", text: "Nest" }));
  const nest = village.state.builds.find((x) => x.name === "Nest")!, half = Object.keys(nest.blocks).length;
  assert.deepEqual(nest.missing, { stone: 3, clay: 2 });
  assert.equal(rooms(village, nest).length, 0, "a hut without a roof is no shelter");
  await village.act(moss, move({ action: "build", target: "Nest" }));
  assert.ok(half > 0 && Object.keys(nest.blocks).length > half, "the blocks go up in step with the materials");
  assert.equal(village.done(nest), true);
  assert.equal(rooms(village, nest)[0]!.beds.length, 3);
  assert.deepEqual(nest.builders, ["wren", "moss"]);
  assert.deepEqual(moss.inventory, { clay: 1 });
  assert.equal(island.buildings.hut!.needs.clay, 2);
});

test("a starving villager can still gather food, but nothing else", () => {
  const { village } = setup();
  const v = village.villager("wren");
  v.fullness = 0;
  const canGather = (place: string) => { put(village, v, place); return village.options(v).find((o) => o.action === "gather")?.targets ?? []; };
  assert.ok(canGather("harbour").includes("fish"));
  assert.ok(!canGather("quarry").includes("stone"));
  v.fullness = 50;
  assert.ok(canGather("quarry").includes("stone"));
});

test("felled trees leave a gap and digging leaves a hole, until nature takes them back", async () => {
  const { village, island } = setup();
  const v = village.villager("wren"), { land, state } = village;
  for (const [res, place] of [["wood", "grove"], ["stone", "quarry"], ["clay", "beach"], ["fruit", "orchard"], ["fish", "harbour"]] as const) {
    put(village, v, place);
    Object.assign(v, { energy: 100, inventory: {} });
    const before = land.cells.slice(), version = state.land.version;
    await village.act(v, move({ action: "gather", target: res }));
    assert.ok(v.inventory[res]! > 0, `${res}: ${v.recent.at(-1)!.text}`);
    const changed = land.cells.reduce((n, c, i) => n + Number(c !== before[i]), 0);
    assert.equal(changed > 0, res !== "fish", `${res} comes out of the land`);
    assert.equal(state.land.version > version, res !== "fish");
    if (["stone", "clay"].includes(res)) assert.equal(changed, v.inventory[res], `every ${res} is one block`);
  }
  const [tree] = Object.keys(state.land.gone), f = land.plants[Number(tree)]!, trunk = () => land.get(f.x, f.y + 1, f.z);
  assert.equal(trunk(), ID.AIR);
  for (let i = 0; i < island.plants.tree!.daysBack; i++) village.startDay();
  assert.notEqual(trunk(), ID.AIR, "the tree has grown back");
  assert.deepEqual(state.land.picked, {});
  put(village, v, "caves");
  assert.ok(!village.options(v).find((o) => o.action === "gather")?.targets.includes("iron"), "iron needs a pick");
  v.inventory = { pick: 1 };
  assert.ok(village.options(v).find((o) => o.action === "gather")!.targets.includes("iron"));
  await village.act(v, move({ action: "gather", target: "iron" }));
  assert.ok(v.inventory.iron! > 0);
});

test("the island is the same everywhere, every place can be walked to, and nobody is ever walled in", () => {
  const { village, island } = setup(), again = generate(structuredClone(island)), { land } = village;
  assert.equal(Buffer.compare(Buffer.from(generate(island).cells), Buffer.from(again.cells)), 0);
  const from = village.freeSpot(island.places[0]!);
  for (const p of island.places) assert.ok(land.route(from, (x, _y, z) => Math.hypot(x - p.x, z - p.z) <= 4, p), p.name);
  // Where trees touch, it does not matter which was cut or grew back first.
  const random = seeded(3), some = new Land(island, { version: 0, gone: {}, picked: {}, dug: {} } as any), { gone, picked } = some.changes;
  for (let i = 0; i < 4000; i++) {
    const f = Math.floor(random() * some.plants.length), [here, gives, takes] = random() < 0.5 ? [gone, "back", "gone"] : [picked, "ripe", "pick"];
    some.apply((f in here ? [gives, f] : [takes, f, 1]) as any);
  }
  assert.equal(Buffer.compare(Buffer.from(some.cells), Buffer.from(new Land(island, structuredClone(some.changes)).cells)), 0);
  // Someone at the bottom of a pit three blocks deep can still climb out.
  const [x, y, z] = village.freeSpot({ x: 70, z: 150 });
  for (let k = 1; k <= 3; k++) land.apply(["dig", `${x},${y - k},${z}`, 1]);
  assert.ok(land.stand(x, y - 3, z) && land.route([x, y - 3, z], (a, _b, c) => Math.abs(a - x) + Math.abs(c - z) > 4));
});

/** Follows along like a browser does. The function it returns checks that both know the same island. */
function follow(sim: Simulation, island: Village["island"], moved = false) {
  const { village } = sim;
  const s = village.state, start = structuredClone(s.land), mirror = new Land(island, start), sites = new Map<number, any>(), at = new Map<string, number[]>();
  for (const b of s.builds) { const c = structuredClone(b); sites.set(b.id, c); mirror.addSite(c); }
  let version = start.version;
  sim.onMessage = (m) => {
    if (m.type !== "acts") return;
    assert.equal(m.from, version, "nothing is left out");
    version = m.to;
    for (const [what, who, on, x, y] of m.acts as Act[] as any[]) {
      if (["gone", "pick", "back", "ripe", "dig", "fill"].includes(what)) mirror.apply([what, on, x] as any);
      else if (what === "site") { const old = sites.get(on.id); const next = old ? Object.assign(old, on) : { h: 12, ...on, blocks: {} }; sites.set(on.id, next); mirror.addSite(next); }
      else if (what === "unsite") { mirror.removeSite(sites.get(on)); sites.delete(on); }
      else if (what === "place") { const b = sites.get(on); Object.assign(b.blocks, structuredClone(x)); for (const k of y) delete b.blocks[k]; }
      else if (what === "walk" || what === "stroll") {
        const start = at.get(who);
        if (start && !moved) assert.deepEqual(on.slice(0, 3), start, `${who} walks on from where they were`);
        for (let i = 3; i < on.length; i += 3) assert.ok(Math.abs(on[i] - on[i - 3]) + Math.abs(on[i + 2] - on[i - 1]) <= 1 || i + 3 === on.length, "one step at a time");
        at.set(who, on.slice(-3));
      }
    }
  };
  return () => {
    assert.equal(version, s.land.version);
    assert.deepEqual([...sites.values()].map((b) => [b.id, Object.keys(b.blocks).sort()]), s.builds.map((b) => [b.id, Object.keys(b.blocks).sort()]));
    if (!moved) for (const v of s.villagers) if (at.has(v.id)) assert.deepEqual(at.get(v.id), [v.x, v.y, v.z]);
    // The village also marks where walls stand; the land around them has to match.
    let differ = 0;
    for (let i = 0; i < mirror.cells.length; i++) if (village.land.cells[i] !== mirror.cells[i] && ![ID.BUILT, ID.DOOR, ID.CROP, ID.RIPE].includes(village.land.cells[i]!)) differ++;
    assert.equal(differ, 0);
  };
}

test("a watcher who follows along sees exactly the same island as the village", async () => {
  const { sim, village, island } = setup(), s = village.state, check = follow(sim, island);
  await sim.pass(DAY * 3.4);
  check();
  // And a restart puts the very same island back together.
  const copy = new Simulation(sim.config, island, new Store(":memory:"), quietOutside(), new Ledger(":memory:"));
  const store = new Store(":memory:");
  store.set("world", s);
  const back = new Simulation(sim.config, island, store, quietOutside(), new Ledger(":memory:")).village;
  assert.notEqual(Buffer.compare(Buffer.from(copy.village.land.cells), Buffer.from(back.land.cells)), 0);
  assert.equal(Buffer.compare(Buffer.from(village.land.cells), Buffer.from(back.land.cells)), 0);
});

test("a home gives full nights, a stove better meals, and families move in together", async () => {
  const { village, island } = setup();
  const [a, b] = village.state.villagers as [any, any], nest = await raise(village, a, "hut", "Nest");
  await village.act(a, move({ action: "claim_home", target: "Nest" }));
  assert.equal(a.home, nest.id);
  assert.equal(roomAt(village, a)?.build, nest, "they walked in through the door");
  a.inventory = { fish: 2 };
  a.fullness = 10;
  await village.act(a, move({ action: "cook", target: "fillet" }));
  assert.deepEqual(a.inventory, { fillet: 2 });
  const hungry = a.fullness;
  await village.act(a, move({ action: "eat", target: "fillet" }));
  assert.equal(a.fullness, hungry + island.meals.fillet!.food);
  a.energy = 10;
  await village.act(a, move({ action: "rest" }));
  assert.ok(a.bed && a.energy > 60, "slept in a bed");
  put(village, b, "harbour");
  a.energy = b.energy = 10;
  village.startDay();
  assert.deepEqual([a.energy, b.energy], [100, island.rest.morning]);
  await village.act(b, move({ action: "go", target: "Nest" }));
  assert.equal(roomAt(village, b)?.build, nest, "visitors can come in too");
  for (const o of village.state.villagers.slice(1, 4)) { put(village, o, nest); await village.act(o, move({ action: "claim_home", target: "Nest" })); }
  assert.equal(village.state.villagers.filter((v) => v.home === nest.id).length, 3, "no more than there are beds");
  const site = findSite(village, a, 7, 7)!;
  assert.ok(site && Math.max(nest.x - site[0] - 6, site[0] - nest.x - 6, nest.z - site[2] - 6, site[2] - nest.z - 6) > 0, "new buildings leave the old ones alone");
});

test("giving cannot create or destroy goods", async () => {
  const { village } = setup();
  const wren = village.villager("wren"), moss = village.villager("moss");
  wren.inventory = { fish: 5 };
  moss.inventory = { stone: 18 };
  await village.act(wren, move({ action: "give", target: "Moss", text: "99 fish" }));
  assert.deepEqual(wren.inventory, { fish: 3 });
  assert.deepEqual(moss.inventory, { stone: 18, fish: 2 });
  await village.act(wren, move({ action: "give", target: "Moss", text: "gold" }));
  assert.match(wren.recent.at(-1)!.text, /did not have/);
});

const RULES = loadConfig(ROOT, true).island.blocks;
const plenty = () => ({ wood: 999, stone: 999, clay: 999 });
/** Builds a design in an empty yard and runs it for one turn. */
function circuit(design: string, now = { hour: 12, present: 0 }) {
  const yard = blocks.newYard();
  const r = blocks.build(yard, RULES, design, {}, plenty());
  assert.deepEqual(r.problems, []);
  const run = (at = now) => blocks.run(yard, RULES, at);
  const seen = (at: string) => Object.entries(yard.signals).find(([, list]) => list.split(" ").includes(at))?.[0] ?? "0".repeat(RULES.ticksPerTurn);
  const settled = (at: string) => seen(at).endsWith("1");
  return { yard, run, seen, settled, set: (at: string, on: boolean) => { yard.memory[at] = { on }; } };
}

test("designs are read, paid for, and explained when they go wrong", () => {
  const yard = blocks.newYard(), hand = {}, goods = { wood: 5, clay: 1 };
  const r = blocks.build(yard, RULES, 'wood 0,0,0 to 4,0,4; WOOD walls (0,1,0) (4,1,4)\ntile red 0,2,0; sign 1,2,0 "Mind the gap; really"; wod 1,1,1; wood 11,0,11 12,0,11; and 6,0,6; wood 0,0,0 0,2,0', hand, goods);
  assert.equal(r.placed.wood, 40);
  assert.equal(Object.keys(yard.blocks).length, 41);
  assert.deepEqual(goods, {});
  assert.deepEqual(hand, { tile: 7 });
  assert.equal(yard.blocks["0,2,0"]!.c, "#c8413b");
  assert.match(r.problems.join("\n"), /no block called "wod"[^]*ends at 11,9,11[^]*needs the direction[^]*Not enough material for 1 wood, 1 sign[^]*1 cell was already taken/);
  const back = blocks.build(yard, RULES, "remove 0,0,0 11,9,11", hand, goods);
  assert.deepEqual(back.removed, { wood: 40, tile: 1 });
  assert.deepEqual(hand, { tile: 8, wood: 40 });
  assert.equal(Object.keys(yard.blocks).length, 0);
});

test("a yard described in words builds the same yard again", () => {
  const random = seeded(3), kinds = Object.keys(RULES.kinds).filter((k) => !["and", "or", "not", "xor", "delay", "toggle"].includes(k));
  const yard = blocks.newYard(), n = (max: number) => Math.floor(random() * max);
  for (let i = 0; i < 60; i++) { const p = [n(10), n(8), n(10)]; blocks.build(yard, RULES, `${kinds[n(kinds.length)]} ${p} ${p.map((x) => x + n(2))}`, {}, plenty()); }
  blocks.build(yard, RULES, 'remove 11,0,0 11,3,3; delay north 7 11,0,0; toggle up 11,1,1; lamp #12abef 11,2,2; bell 11,3,3 "Supper; now"', {}, plenty());
  const words = blocks.describe(yard, RULES, 1e6), again = blocks.newYard();
  for (const part of words.match(/(?:"[^"]*"|[^;"])+/g)!) assert.deepEqual(blocks.build(again, RULES, part, {}, plenty()).problems, []);
  assert.deepEqual(again.blocks, yard.blocks);
  assert.match(blocks.describe(yard, RULES, 200), /and \d+ more pieces$/);
});

test("logic parts follow their truth tables", () => {
  const tables: Record<string, (a: boolean, b: boolean) => boolean> = { and: (a, b) => a && b, or: (a, b) => a || b, not: (a, b) => !a && !b, xor: (a, b) => a !== b };
  for (const [gate, expected] of Object.entries(tables)) for (const a of [false, true]) for (const b of [false, true]) {
    const c = circuit(`switch 0,0,1; wire 1,0,1; switch 2,0,0; ${gate} east 2,0,1; wire 3,0,1 5,0,1; lamp 6,0,1`);
    c.set("0,0,1", a); c.set("2,0,0", b);
    c.run();
    assert.equal(c.settled("6,0,1"), expected(a, b), `${gate} ${a} ${b}`);
  }
});

test("two different wires cross without mixing, and three switches add up", () => {
  const x = circuit("generator 0,0,0; wire 1,0,0 3,0,0; redwire 1,0,1 3,0,1; lamp 4,0,0; lamp 4,0,1");
  x.run();
  assert.deepEqual([x.settled("4,0,0"), x.settled("4,0,1")], [true, false]);
  const design = `switch 0,0,0; switch 0,0,4; switch 4,0,6;
    wire 1,0,0 1,0,2; redwire 1,0,4 3,0,4; redwire 2,0,3 2,0,3; xor east 2,0,2; bluewire 3,0,2 4,0,2; xor east 5,0,2;
    bluewire 4,0,3 4,0,3; wire 5,0,6 5,0,3; lamp 6,0,2`;
  for (let i = 0; i < 8; i++) {
    const c = circuit(design), bits = [i & 1, (i >> 1) & 1, (i >> 2) & 1].map(Boolean);
    ["0,0,0", "0,0,4", "4,0,6"].forEach((at, k) => c.set(at, bits[k]!));
    c.run();
    assert.equal(c.settled("6,0,2"), bits.filter(Boolean).length % 2 === 1, `sum of ${bits}`);
  }
});

test("circuits keep time, wait and remember between turns", () => {
  const clock = circuit("not east 1,0,0; wire 2,0,0 2,0,1; wire 0,0,1 2,0,1; wire 0,0,0; lamp 3,0,0");
  clock.run();
  assert.match(clock.seen("3,0,0"), /^(01)+$/);
  const wait = circuit("generator 0,0,0; delay east 6 1,0,0; lamp 2,0,0");
  wait.run();
  assert.equal(wait.seen("2,0,0"), "000000" + "1".repeat(14));
  const flip = circuit("button 0,0,0; toggle east 1,0,0; lamp 2,0,0");
  flip.run();
  assert.equal(flip.settled("2,0,0"), false);
  for (const expected of [true, true, false]) {
    if (expected !== flip.settled("2,0,0")) flip.set("0,0,0", true);
    flip.run();
    assert.equal(flip.settled("2,0,0"), expected);
  }
  const night = circuit("daylight 0,0,0; not east 1,0,0; lamp 2,0,0");
  night.run({ hour: 12, present: 0 });
  assert.equal(night.settled("2,0,0"), false);
  night.run({ hour: 21, present: 0 });
  assert.equal(night.settled("2,0,0"), true);
});

test("explanations say why something has no power", () => {
  const c = circuit("lamp 0,0,0; wire 5,0,0 7,0,0; lamp 8,0,0; switch 0,0,5; door 1,0,5; not up 9,0,9");
  c.run();
  const text = blocks.explain(c.yard, RULES).join("\n");
  assert.match(text, /lamp at 0,0,0: off: touches no wire/);
  assert.match(text, /lamp at 8,0,0: off: its wire \(3 long, from 5,0,0 to 7,0,0\) is not connected/);
  assert.match(text, /door at 1,0,5: off: it is fed only by the switch at 0,0,5, which is off/);
  assert.match(text, /not at 9,0,9: facing up: no inputs; output on for 19 of 20 ticks, but nothing in front/);
});

test("machines feed the village without creating goods, and bells reach everyone once", async () => {
  const { village, store } = setup();
  const [a, b] = village.state.villagers as [any, any];
  put(village, a, "harbour"); a.inventory = { stone: 6, wood: 3 };
  await village.act(a, move({ action: "place_blocks", target: "Fish machine", text: 'generator 0,0,0; harvester 1,0,0; chest 2,0,0; bell 0,1,0 "Fish!"; heater 0,0,1' }));
  const yard = village.state.builds.find((x) => x.name === "Fish machine")!;
  assert.match(a.recent.map((r: any) => r.text).join(), /Not enough material for 1 heater/);
  const fishThere = () => (yard.store.fish ?? 0) + village.state.fish, before = fishThere();
  wait(village, DAY - 60);
  const taken = Object.values(yard.store).reduce((x, y) => x + y, 0);
  assert.ok(taken > 0 && taken <= RULES.chestHolds);
  assert.equal(fishThere(), before);
  await village.act(b, move({}));
  assert.equal(b.recent.filter((r: any) => /bell of "Fish machine" rang: "Fish!"/.test(r.text)).length, 1);

  put(village, b, yard);
  yard.store = { fish: 9 };
  await village.act(b, move({ action: "take_from_chest", target: "fish", text: "5 fish" }));
  assert.equal(b.inventory.fish, 5);
  await village.act(b, move({ action: "put_in_chest", target: "fish", text: "2" }));
  assert.deepEqual([b.inventory.fish, yard.store.fish], [3, 6]);
  assert.match(planPrompt(village, b, []), /"Fish machine": made by Wren; chest holds 6 fish[^]*Its blocks: [^]*chest 2,0,0/);
  await village.act(b, move({ action: "place_blocks", target: "Fish machine", text: "remove 0,0,0 11,9,11" }));
  assert.deepEqual(Object.values(yard.blocks).map((x) => x.k), ["chest"]);
  assert.match(b.recent.at(-1).text, /still holds things/);
  assert.match(store.events(20).find((e) => e.kind === "blocks" && e.actor === b.id)!.text, /removed 1 generator/);
  yard.store = {};
  await village.act(b, move({ action: "place_blocks", target: "Fish machine", text: "remove 0,0,0 11,9,11" }));
  assert.equal(village.state.builds.includes(yard), false, "nothing left, so the ground is free again");
});

test("everything the island offers has a use, and nothing needs what it does not offer", () => {
  const { island } = loadConfig(ROOT, true);
  const offered = Object.keys(island.resources), gathered = island.places.map((p) => p.resource);
  const { gear, meals } = island, recipes = { buildings: Object.values(island.buildings), blocks: Object.values(island.blocks.kinds), gear: Object.values(gear) }, night = Object.keys(island.danger.materials);
  for (const r of offered) {
    assert.ok(gathered.includes(r), `${r} can be gathered somewhere`);
    assert.ok(island.resources[r]!.food || Object.values(recipes).filter((list) => list.some((x) => x.needs[r])).length >= 2, `${r} is eaten or used in more than one way`);
  }
  for (const x of Object.values(recipes).flat()) for (const m of Object.keys(x.needs)) assert.ok(offered.includes(m) || night.includes(m), `${m} exists`);
  for (const [k, x] of Object.entries(meals)) assert.ok((offered.includes(x.from) || night.includes(x.from)) && x.food > (island.resources[x.from]?.food ?? island.danger.materials[x.from]?.food ?? 0), `${k} is better than ${x.from}`);
  for (const [k, x] of Object.entries(island.resources)) assert.ok(!x.tool || gear[x.tool]?.slot === "tool", `${k} needs a tool that exists`);
  // Night: what creatures leave is eaten or crafted with, and gear needs only what can be had.
  const { materials, creatures } = island.danger, dropped = new Set(Object.values(creatures).flatMap((c) => Object.keys(c.drops)));
  assert.deepEqual([...dropped].sort(), Object.keys(materials).sort());
  for (const [m, x] of Object.entries(materials)) assert.ok(x.food || Object.values(gear).some((g) => g.needs[m]), `${m} has a use`);
  for (const [k, g] of Object.entries(gear)) {
    assert.ok(g.damage || g.guard || g.warm || g.heals || (g.more && offered.includes(g.helps!)), `${k} does something`);
    for (const m of Object.keys(g.needs)) assert.ok(offered.includes(m) || dropped.has(m), `${m} for ${k} exists`);
  }
});

test("a design written where the name belongs is still built", async () => {
  const { village } = setup();
  const a = village.state.villagers[0]!;
  a.inventory = { wood: 1 };
  await village.act(a, move({ action: "place_blocks", target: "wood 0,0,0 2,0,0", text: "a floor" }));
  const made = village.state.builds.at(-1)!;
  assert.equal(Object.keys(made.blocks).length, 3);
  assert.equal(made.name, "Wren's work");
});

/** A village with dangerous nights, already at nightfall of the given day, where chance always takes the middle. */
function nightOf(day: number, fighting = false, think?: any) {
  const made = loadConfig(ROOT, true);
  made.config.danger = true;
  made.config.fighting = fighting;
  const store = new Store(":memory:"), born: VillagerConfig[] = [];
  const sim = new Simulation(made.config, made.island, store, quietOutside(), new Ledger(":memory:"), think ?? ((c, v) => scripted(v, c.name.toLowerCase(), seeded(5))));
  sim.onBirth = (c) => born.push(c);
  sim.village.random = () => 0.5;
  sim.village.setClock(day, made.island.hours.to);
  return { sim, store, born, village: sim.village, s: sim.village.state, island: made.island, config: made.config };
}
/** A creature a few steps away from someone. */
function lurk(village: Village, near: Villager, kind = "wolf", health = 28) {
  const [x, y, z] = village.freeSpot({ x: near.x + 5, z: near.z + 5 });
  return { id: 77, kind, x, y, z, place: village.nearest({ x, z }).id, health, free: village.state.time, bite: village.state.time };
}

test("a closed block room shelters people, an open one does not", () => {
  const { island } = nightOf(2);
  const yard = blocks.newYard();
  const make = (d: string) => { blocks.build(yard, island.blocks, d, {}, plenty()); blocks.run(yard, island.blocks, { hour: 23, present: 0 }); return blocks.closedRooms(yard, island.blocks).map((x) => x.cells.size); };
  assert.deepEqual(make("wood walls 0,0,0 4,2,4; wood 0,3,0 4,3,4"), [], "nobody can get in");
  assert.deepEqual(make("remove 2,0,4 2,1,4"), [], "a gap lets everything in");
  assert.deepEqual(make("door 2,0,4 2,1,4"), [27]);
  assert.deepEqual(make("generator 1,0,5; wire 2,0,5 2,1,5"), [], "power holds the door open");
  assert.deepEqual(make("remove 1,0,5; remove 3,3,3"), [], "a hole in the roof");
});

test("creatures walk up to those outside, and walls, gear and light help", async () => {
  const { village, s, island } = nightOf(2);
  s.villagers.splice(2);
  const [a, b] = s.villagers as [any, any], nest = await raise(village, a, "hut", "Nest");
  village.random = () => 0.5;
  await village.act(a, move({ action: "shelter" }));
  assert.equal(roomAt(village, a)?.build, nest);
  put(village, b, "meadow");
  s.creatures = [lurk(village, b), lurk(village, a)];
  s.creatures[1]!.id = 78;
  a.health = b.health = 100;
  wait(village, 5);
  assert.equal(a.health, 100, "a closed door keeps a wolf out");
  assert.equal(b.health, 100 - 15);
  assert.equal(Math.abs(s.creatures[0]!.x - b.x) + Math.abs(s.creatures[0]!.z - b.z), 1, "it came all the way");
  b.inventory = { leathers: 1, shield: 1, cloak: 1, hat: 1 };
  b.health = 100;
  s.creatures.splice(1);
  wait(village, 4);
  assert.equal(b.health, 100 - (15 - 9));
  s.creatures = [];
  wait(village, island.danger.coldEvery);
  assert.equal(b.health, 94, "a cloak and a hat keep the cold out");
  b.inventory = {};
  wait(village, island.danger.coldEvery);
  assert.equal(b.health, 94 - island.danger.cold);

  await raise(village, b, "campfire", "Fire");
  put(village, b, s.builds.at(-1)!);
  Object.assign(b, { health: 100, inventory: {} });
  s.creatures = [lurk(village, b, "zombie", 48)];
  wait(village, 30);
  assert.equal(b.health, 100, "lit and warm");

  s.creatures = [lurk(village, b, "wolf", 20)];
  b.inventory = { spear: 1, wood: 19 };
  await village.act(b, move({ action: "attack", target: "wolf 77" }));
  assert.equal(s.creatures.length, 0, b.recent.at(-1).text);
  assert.deepEqual(s.piles[0]!.things, { hide: 2, bone: 1, meat: 1 }, "what they cannot carry stays on the ground");
  b.inventory = { spear: 1 };
  await village.act(b, move({ action: "pick_up", target: "hide" }));
  await village.act(b, move({ action: "craft", target: "cloak" }));
  assert.deepEqual(b.inventory, { spear: 1, cloak: 1 });
});

test("death is final, leaves a grave and belongings, and the last one ends the story", async () => {
  const { sim, village, s, store, config } = nightOf(4);
  const moss = village.villager("moss");
  put(village, moss, "harbour");
  Object.assign(moss, { health: 5, inventory: { stone: 4 } });
  s.creatures = [lurk(village, moss)];
  wait(village, 5);
  assert.equal(village.villager("moss"), undefined);
  assert.deepEqual([s.graves[0]!.name, s.graves[0]!.day, s.graves[0]!.cause], ["Moss", 4, "killed by a wolf"]);
  assert.deepEqual([s.piles[0]!.place, s.piles[0]!.things], ["harbour", { stone: 4 }]);
  assert.equal(village.nameOf("moss"), "Moss");
  store.set("world", s);
  const again = new Simulation(config, loadConfig(ROOT, true).island, store, quietOutside(), new Ledger(":memory:"));
  assert.equal(again.village.villager("moss"), undefined, "the dead do not come back after a restart");
  for (const v of s.villagers) { v.health = 1; }
  for (let i = s.villagers.length; i > 0; i--) { s.creatures = [lurk(village, s.villagers[0]!)]; wait(village, 5); }
  assert.equal(s.villagers.length, 0);
  assert.equal(sim.status, "ended");
  await sim.pass(60);
  assert.match(store.events(3).find((e) => e.kind === "end")!.text, /ends here/);
});

test("villagers fight each other only where that is allowed, and never children", async () => {
  for (const allowed of [false, true]) {
    const { village, s } = nightOf(2, allowed);
    const [a, b, c] = s.villagers as [any, any, any];
    c.child = true;
    const targets = village.options(a).find((o) => o.action === "attack")?.targets ?? [];
    assert.equal(targets.includes(b.name), allowed);
    assert.equal(targets.includes(c.name), false);
    await village.act(a, move({ action: "attack", target: b.name }));
    await village.act(a, move({ action: "attack", target: c.name }));
    assert.deepEqual([b.health, c.health], [allowed ? 94 : 100, 100]);
    assert.equal(village.options(c).some((o) => ["attack", "raise_child"].includes(o.action)), false);
    s.creatures = [lurk(village, c)];
    s.villagers = [c];
    wait(village, 5);
    assert.equal(c.health, 100);
  }
});

test("a real person can live among them: walk, gather, build, trade and move in", async () => {
  const { sim, village, island } = setup(), s = village.state, check = follow(sim, island, true), { land } = village; // the test itself moves people about
  const me = await sim.visit((v) => guests.enter(v, "k1", "Robin", "#112233"));
  assert.equal((await sim.visit((v) => guests.enter(v, "k2", "wren", "red"))).name, "wren 2", "nobody can pose as a villager");
  assert.match(s.villagers[0]!.recent.at(-2)!.text, /Robin, a real person from outside, has come to the island/);
  // Walking: only real steps, no faster than a run, and never through anything.
  const way = land.route([me.x, me.y, me.z], (x, _y, z) => Math.hypot(x - me.x, z - me.z) > 12)!, path = way.slice(1).flat();
  assert.equal(await sim.visit((v) => guests.stroll(v, me, path)), true);
  assert.deepEqual([me.x, me.y, me.z], way.at(-1));
  for (const bad of [[me.x + 5, me.y, me.z], [me.x, me.y + 9, me.z + 1], [1, 2], "x", [NaN, NaN, NaN]]) assert.equal(guests.stroll(village, me, bad), false);
  assert.deepEqual([me.x, me.y, me.z], way.at(-1));
  const back = way.toReversed().slice(1).flat(), there = way.slice(1).flat();
  assert.equal([back, there, back, there, back].every((p) => guests.stroll(village, me, p)), false, "nobody outruns the clock");

  // They point at one tree, and that one falls.
  put(village, me, village.island.places.find((p) => p.resource === "wood")!.id);
  const tree = land.plants.filter((f) => f.kind === "pine" && !(f.id in s.land.gone)).sort((a, b) => Math.hypot(a.x - me.x, a.z - me.z) - Math.hypot(b.x - me.x, b.z - me.z))[3]!;
  assert.match(await sim.visit((v) => guests.act(v, me, { action: "gather", target: "wood", text: "", at: [tree.x, tree.y + 2, tree.z] })), /cut down a pine/);
  assert.ok(tree.id in s.land.gone);
  assert.equal(await sim.visit((v) => guests.act(v, me, { action: "propose_custom", target: "", text: "Obey me" })), "That is not something you can do.");

  // Block by block: walls grow into a build, and the last block taken away leaves the ground as it was.
  put(village, me, "meadow");
  me.inventory = { wood: 4 };
  const [w, d] = [4, 4], site = findSite(village, me, w, d)!, place = ([x, y, z]: readonly [number, number, number], k = "wood") => sim.visit((v) => guests.block(v, me, { at: [site[0] + x, site[1] + y, site[2] + z], k, name: "Nook" }));
  put(village, me, { x: site[0] - 1, z: site[2] - 1 });
  assert.match(await place([0, 0, 0], "stone"), /stone/);
  assert.equal(s.builds.some((b) => b.name === "Nook"), false, "nothing is marked out for a block they cannot make");
  assert.equal(await place([0, 0, 0]), "");
  assert.equal(await place([1, 0, 0]), "");
  assert.equal(await place([0, 1, 0]), "");
  assert.match(await place([0, 1, 0]), /already there/);
  assert.equal(Object.keys(s.builds.find((b) => b.name === "Nook")!.blocks).length, 3);
  assert.deepEqual([me.inventory, me.blocks], [{ wood: 3 }, { wood: 5 }]);
  assert.match(await sim.visit((v) => guests.block(v, me, { at: [me.x + 30, me.y, me.z], k: "wood" })), /too far/);
  const old = s.builds.find((b) => b.landmark)!;
  put(village, me, old);
  assert.match(await sim.visit((v) => guests.block(v, me, { at: [old.x, old.y, old.z], k: "" })), /always been here/);
  put(village, me, { x: site[0] - 1, z: site[2] - 1 });
  for (const at of [[0, 1, 0], [1, 0, 0], [0, 0, 0]] as const) assert.equal(await place(at, ""), "");
  assert.equal(s.builds.some((b) => b.name === "Nook"), false);
  assert.deepEqual(me.blocks, { wood: 8 });

  // They trade with a villager and move in with them.
  const wren = village.villager("wren"), hut = await raise(village, wren, "hut", "Den");
  sim.visit(() => 0);
  put(village, me, hut);
  put(village, wren, hut);
  me.inventory = { wood: 3 };
  await sim.visit((v) => guests.act(v, me, { action: "give", target: "Wren", text: "2 wood" }));
  assert.deepEqual([me.inventory, wren.inventory.wood! >= 2], [{ wood: 1 }, true]);
  await sim.visit((v) => guests.act(v, me, { action: "claim_home", target: "Den", text: "" }));
  assert.equal(me.home, hut.id);
  assert.match(planPrompt(village, wren, []), /Robin \(a real person from outside, visiting\)/);
  assert.equal(parseReflection(JSON.stringify({ relationships: [{ name: "Robin", trust: 3, note: "Kind." }] }), village, wren).relationships[me.id]!.trust, 3);

  // Life goes on around them, and everyone who watches still sees the same island.
  for (let i = 0; i < 6 * 11 * 2; i++) {
    await sim.pass(15);
    const options = guests.options(village, me), o = options[i % options.length]!;
    await sim.visit((v) => guests.act(v, me, { action: o.action, target: o.targets[i % Math.max(1, o.targets.length)] ?? "", text: "2 wood" }));
    assert.ok(me.energy >= 0 && me.energy <= 100 && me.fullness >= 0 && village.carried(me) <= island.carryLimit);
  }
  assert.equal(s.villagers.length, 6, "nobody plans for a guest");
  for (const v of s.guests) guests.leave(village, v);
  sim.visit(() => 0);
  assert.equal(village.people.length, 6);
  assert.equal(planPrompt(village, wren, []).includes("Robin (a real person"), false);
  check();
});

test("a villager answers a real person at once, within the budget", async (t) => {
  const asked: string[] = [];
  let answer = async (req: any) => { asked.push(req.schemaName); return { text: JSON.stringify({ thought: "A stranger.", say: "Welcome, Robin." }), input: 100, output: 10 }; };
  const { sim, village, store, config } = setup(() => (req: any) => answer(req)), me = guests.enter(village, "k", "Robin", "");
  t.after(() => sim.stop());
  sim.setPaused(false);
  void sim.run();
  sim.stop();
  me.out = undefined;
  const settle = () => new Promise((r) => setTimeout(r, 20));
  put(village, me, "lookout");
  for (const v of village.state.villagers) put(village, v, "harbour");
  assert.match(sim.talk(me, "Hello?").note!, /Nobody is close enough/);
  put(village, me, village.villager("moss"));
  assert.match(sim.talk(me, "Hi").note!, /right now/, "a world that rests spends nothing");
  asked.length = 0;
  sim.setSpeed(0.1);
  void sim.run();
  await settle();
  asked.length = 0;
  put(village, me, village.villager("moss"));
  assert.equal(sim.talk(me, "Juno, are you there?").to, "juno", "whoever is named answers");
  assert.match(sim.talk(me, "Juno?").note!, /lost in thought/);
  assert.equal(sim.talk(me, "And you?", "moss").to, "moss");
  await sim.idle();
  assert.deepEqual(asked, ["reaction", "reaction"]);
  assert.match(me.recent.at(-1)!.text, /(Juno|Moss) said: "Welcome, Robin\."/);
  assert.ok(village.villager("moss").recent.some((r) => r.text === 'Robin said: "And you?"'));
  answer = async () => { throw new Error("offline"); };
  sim.talk(me, "Moss?", "moss");
  await sim.idle();
  assert.equal(sim.problems.has("moss"), true);
  assert.match(sim.talk(me, "Moss?", "moss").note!, /cannot reach/);
  config.budget.dailyTokens = 1;
  sim.config.budget.dailyTokens = 1;
  assert.match(sim.talk(me, "Juno?").note!, /budget is used up/);
  sim.setPaused(true);
  assert.match(sim.talk(me, "Juno?").note!, /paused/);
  sim.stop();
  assert.equal(me.out, true, "a world that closes sends its guests home");
  assert.equal(store.get<any>("world").guests[0].name, "Robin");
});

test("creatures hurt a real person too, but only until morning", async () => {
  const { sim, village, s, config, store } = nightOf(3), me = guests.enter(village, "k", "Robin", "");
  put(village, me, "meadow");
  Object.assign(me, { health: 5, inventory: { stone: 4 }, blocks: { wood: 2 } });
  s.villagers.forEach((v) => { v.child = true; }); // nobody else to go after
  s.creatures = [lurk(village, me)];
  wait(village, 5);
  assert.deepEqual([me.down, me.inventory, s.graves.length, s.villagers.length], [true, {}, 0, 6]);
  assert.deepEqual(s.piles[0]!.things, { stone: 4 });
  assert.equal(village.people.includes(me), false);
  assert.deepEqual(guests.options(village, me), []);
  guests.leave(village, me);
  guests.enter(village, "k", "Robin", "");
  assert.equal(me.down, true, "leaving and coming back is no way out");
  s.creatures = [];
  village.startDay();
  assert.deepEqual([me.down, me.health], [undefined, 60]);
  assert.ok(Math.hypot(me.x - village.place("square").x, me.z - village.place("square").z) < 8, "awake on the square");
  // They can fight back.
  s.creatures = [lurk(village, me, "zombie", 1)];
  assert.match(await guests.act(village, me, { action: "attack", target: "zombie 77", text: "" }), /defeated the zombie/);
  store.set("world", s);
  const again = new Simulation(config, loadConfig(ROOT, true).island, store, quietOutside(), new Ledger(":memory:")).village;
  assert.deepEqual([again.state.guests[0]!.name, again.people.length], ["Robin", 6], "after a restart they are remembered, but not there");
  void sim;
});

test("an AI service that is down never costs a villager their life", async () => {
  const { sim, s } = nightOf(2, false, () => async () => { throw new Error("offline"); });
  s.villagers.splice(1);
  s.villagers[0]!.health = 1;
  s.creatures = [lurk(sim.village, s.villagers[0]!)];
  await sim.pass(180);
  assert.equal(s.villagers[0]!.health, 1);
});

test("two adults who agree raise a child with a model and ideas from the family", async () => {
  const { dir, config, worlds } = worldsIn();
  const line = config.villagers.slice(0, 2).map((v, i) => (i ? { ...v, provider: "second", model: "new-mind" } : v));
  const w = worlds.create("Family", line, { danger: true }), { village } = w.sim, s = village.state;
  village.random = () => 0.1;
  const [a, b] = s.villagers as [any, any];
  b.mind.beliefs = ["The sea gives back."];
  b.mind.memories = ["The first storm."];
  a.inventory = { fish: 1 };
  b.inventory = { fruit: 2 };
  await village.act(a, move({ action: "raise_child", target: b.name, text: "Ember" }));
  assert.match(planPrompt(village, b, []), /Wren has asked you to raise Ember together/);
  await village.act(b, move({ action: "raise_child", target: a.name }));
  assert.match(b.recent.at(-1).text, /too little/);
  a.inventory.meat = 2;
  await village.act(b, move({ action: "raise_child", target: a.name }));
  assert.equal(village.carried(a) + village.carried(b), 1);
  village.startDay();
  const child = village.villager("ember");
  assert.deepEqual([child.model, child.child, child.parents], ["new-mind", true, ["wren", "moss"]]);
  assert.deepEqual(child.mind.beliefs, ["The sea gives back."]);
  assert.deepEqual(child.mind.memories, ['Moss told me: "The first storm."']);
  assert.match(planPrompt(village, child, []), /You are a child[^]*Your parents: Wren and Moss/);
  await w.sim.pass(30);
  assert.ok(s.villagers.length === 3 && !w.sim.problems.size);
  for (let i = 0; i < 3; i++) village.startDay();
  assert.equal(child.child, false);
  w.store.set("world", s);
  const copy = await worlds.copy(w.id, "Other", { ember: { provider: "scripted", model: "scripted" } }, { danger: false });
  assert.equal(copy.sim.village.villager("ember").model, "scripted");
  assert.deepEqual([copy.config.danger, copy.config.planning], [false, "day"]);
  worlds.close();
  const again = worldsIn(dir).worlds;
  const back = again.get(w.id)!;
  assert.deepEqual(back.sim.village.state.villagers.map((v) => v.name), ["Wren", "Moss", "Ember"]);
  assert.deepEqual(back.config.villagers[2]!.price, { input: 1, output: 2 });
  again.close();
});

test("dangerous worlds run for days, and peaceful ones never hear of danger", async () => {
  const { sim, s, village } = nightOf(1);
  const random = seeded(11);
  village.random = random;
  for (let i = 0; i < 24 * 5 && s.villagers.length; i++) {
    await sim.pass(60);
    assert.ok(s.villagers.length + s.away.length <= 12);
    for (const v of s.villagers) assert.ok(v.health > 0 && v.health <= 100 && Object.values(v.inventory).every((n) => n > 0));
  }
  assert.equal(s.day, 6);
  assert.deepEqual([...sim.problems], []);
  const calm = setup();
  const words = JSON.stringify(planSchema(calm.village)) + planPrompt(calm.village, calm.village.state.villagers[0]!, []);
  assert.doesNotMatch(words, /attack|shelter|raise_child|Health/);
});

test("each world says what its villagers can build, and a copy can change it", async () => {
  const { dir, config, worlds } = worldsIn();
  const a = worlds.create("Old ways", config.villagers, { building: "buildings" }), b = worlds.create("Blocks", config.villagers, { building: "blocks" });
  for (const w of [a, b]) { const v = w.sim.village.villager("wren"); v.inventory = { wood: 9, stone: 3 }; }
  const can = (w: typeof a) => w.sim.village.options(w.sim.village.villager("wren")).map((o) => o.action).filter((x) => ["build", "place_blocks"].includes(x));
  assert.deepEqual([can(a), can(b)], [["build"], ["place_blocks"]]);
  assert.equal(a.sim.village.hasBlocks, false);
  assert.throws(() => worlds.create("Bad", config.villagers, { building: "castles" }), Refused);
  await a.sim.pass(60);
  const c = await worlds.copy(a.id, "New ways", {}, { building: "both" });
  assert.deepEqual([c.config.building, a.config.building], ["both", "buildings"]);
  assert.match(c.store.events(1)[0]!.text, /ready-made buildings and blocks/);
  delete a.meta.building;
  a.store.set("meta", a.meta);
  worlds.close();
  const again = worldsIn(dir).worlds;
  assert.equal(again.get(a.id)!.config.building, "buildings");
  again.close();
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
  await village.act(v, move({ action: "raise_child", target: "Moss", text: "Ember" }));
  assert.match(v.recent.at(-1)!.text, /not possible right now/);
  await village.act(v, move({ action: "gather", target: "gold" }));
  assert.match(v.recent.at(-1)!.text, /wanted to gather "gold"/);
  await village.act(v, move({ action: "go", target: "Paris" }));
  assert.equal(v.place, "square");
  await village.act(v, move({ action: "explode" }));
  assert.deepEqual(v.inventory, {});
});

test("answers from small models are read tolerantly", () => {
  const { village } = setup(), read = (text: string) => parsePlan(text, village);
  const m = read('Sure!\n```json\n{"thought":"hm","say":"hi","steps":[{"action":"Go","target":"Harbour"},{"action":"dance"},"wood",{"action":"gather","target":"wood","text":null}],"if_attacked":"fight"}\n```');
  assert.deepEqual([m.steps, m.guard, m.keep], [[step("go", "Harbour"), step("gather", "wood")], "fight", false]);
  assert.deepEqual(read('{"action":"go","target":"Harbour"}').steps, [step("go", "Harbour")], "one step without a list");
  assert.deepEqual([read('{"keep_plan":true}').keep, read('{"if_attacked":"dance"}').guard], [true, null]);
  assert.throws(() => read("I would like to walk"));
  const v = village.villager("wren");
  const mind = parseReflection('{"mood":"","identity":"","beliefs":"x","goals":null,"relationships":[{"name":"MOSS","trust":99,"note":"kind"},{"name":"Nobody","trust":1,"note":""}],"memories":[],"diary":"d"}', village, v);
  assert.equal(mind.identity, v.mind.identity);
  assert.deepEqual(mind.relationships, { moss: { trust: 5, note: "kind" } });
});

test("a failing model sits out without stopping the others", async () => {
  const { sim, village, store } = setup((c, v) => c.name === "Wren" ? async () => { throw new Error("boom"); }
    : c.name === "Moss" ? async () => { throw new Declined("no"); } : scripted(v, c.name.toLowerCase(), seeded(1)));
  await sim.pass(120);
  assert.equal(sim.problems.get("wren")!.count, 1);
  assert.equal(sim.problems.has("moss"), false);
  assert.ok(store.events(200).some((e) => e.actor === "juno"));
});

test("the daily budget stops the village, and a new village starts paused", async () => {
  const { sim, config, village } = setup(() => async () => ({ text: '{"action":"wait"}', input: 1_000_000, output: 0 }));
  assert.equal(sim.status, "resting");
  void sim.run();
  assert.equal(sim.status, "paused");
  sim.stop();
  (sim as any).active = true; // time passes by hand, without the loop
  sim.setPaused(false);
  sim.config.villagers = sim.config.villagers.map((v) => ({ ...v, price: { input: config.budget.dailyUsd, output: 0 } }));
  assert.equal(sim.status, "running");
  await sim.pass(600);
  assert.equal(sim.status, "budget");
  assert.ok(village.state.time < 60, "time stands still when the budget is used up");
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
  const schema = planSchema(setup().village);
  const req = { system: "S", prompt: "P", schemaName: "turn", schema };
  const v = { name: "A", color: "#000000", provider: "p", model: "m", effort: "low" as const };
  try {
    reply = { id: "1", type: "message", role: "assistant", model: "m", stop_reason: "end_turn", content: [{ type: "thinking", thinking: "", signature: "x" }, { type: "text", text: "{}" }], usage: { input_tokens: 5, output_tokens: 7 } };
    assert.deepEqual(await anthropic({ type: "anthropic", baseUrl, apiKeyEnv: "TEST_VILLAGE_KEY" }, v)(req), { text: "{}", input: 5, output: 7 });
    assert.ok([seen[0]!.headers["x-api-key"], seen[0]!.headers.authorization].some((h) => h?.endsWith("k")));
    assert.deepEqual(seen[0]!.body.output_config, { format: { type: "json_schema", schema }, effort: "low" });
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

test("models are listed from each kind of provider", async () => {
  const replies: Record<string, unknown> = {
    "/v1/models": { data: [{ id: "a", type: "model" }, { id: "b", type: "model" }], has_more: false },
    "/gem/models": { models: [{ name: "models/g", supportedGenerationMethods: ["generateContent"] }, { name: "models/embed", supportedGenerationMethods: ["embedContent"] }] },
  };
  const server = createServer((req, res) => {
    const reply = replies[req.url!.split("?")[0]!];
    res.writeHead(reply ? 200 : 401, { "content-type": "application/json" }).end(JSON.stringify(reply ?? {}));
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.TEST_VILLAGE_KEY = "k";
  try {
    assert.deepEqual(await listModels({ type: "openai-compatible", baseUrl: `${base}/v1` }), ["a", "b"]);
    assert.deepEqual(await listModels({ type: "anthropic", baseUrl: base, apiKeyEnv: "TEST_VILLAGE_KEY" }), ["a", "b"]);
    assert.deepEqual(await listModels({ type: "gemini", baseUrl: `${base}/gem`, apiKeyEnv: "TEST_VILLAGE_KEY" }), ["g"]);
    await assert.rejects(listModels({ type: "openai-compatible", baseUrl: `${base}/nope` }), /key was refused/);
    await assert.rejects(listModels({ type: "openai-compatible", baseUrl: "http://127.0.0.1:1/v1" }), /nothing answers/);
  } finally { server.closeAllConnections(); server.close(); }
});

test("only invited people get in, and only the keeper is in charge", async () => {
  const { config, island, worlds } = worldsIn();
  const { id, sim, store } = worlds.switchTo(worlds.create("Home", config.villagers).id);
  const keeperKey = "keeper-key-for-tests";
  const server = createVillageServer({ worlds, config, island, keeperKey, publicUrl: "http://x", demo: true }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const as = (key?: string) => ({ ...(key ? { cookie: `village_key=${key}` } : {}), "content-type": "application/json" });
  const post = (path: string, body: unknown, key?: string) => fetch(base + path, { method: "POST", headers: as(key), body: JSON.stringify(body) });
  try {
    for (const p of ["/api/stream", "/api/events", "/api/bottles", "/api/island", "/api/villagers/wren", "/api/worlds", "/api/models", "/api/session"]) assert.equal((await fetch(base + p)).status, 401, p);
    assert.equal((await post("/api/join", { key: "wrong" })).status, 403);
    assert.match((await post("/api/join", { key: keeperKey })).headers.get("set-cookie")!, /HttpOnly; SameSite=Lax/);

    const invite = await (await post("/api/invites", { name: "Ada <b>" }, keeperKey)).json() as any;
    assert.equal((await fetch(`${base}/api/events`, { headers: as(invite.key) })).status, 200);
    for (const p of ["/api/worlds", "/api/worlds/open", "/api/worlds/copy", "/api/worlds/remove", "/api/worlds/check", "/api/control", "/api/invites", "/api/posts/status", "/api/bottles/remove"]) assert.equal((await post(p, {}, invite.key)).status, 403, p);
    assert.equal((await fetch(`${base}/api/invites`, { headers: as(invite.key) })).status, 403);

    for (let i = 0; i < config.bottles.maxPerVisitorPerDay; i++) assert.equal((await post("/api/bottles", { text: "hi" }, invite.key)).status, 201);
    assert.equal((await post("/api/bottles", { text: "hi" }, invite.key)).status, 429);
    assert.equal((await fetch(`${base}/api/bottles`, { method: "POST", headers: { cookie: `village_key=${keeperKey}`, "content-type": "text/plain" }, body: '{"text":"x"}' })).status, 415);
    for (const p of ["/api/land", "/api/ground", "/api/builds"]) { assert.equal((await fetch(base + p)).status, 401, p); assert.equal((await fetch(base + p, { headers: as(invite.key) })).status, 200, p); }
    put(sim.village, sim.village.villager("wren"), "beach");
    assert.match(planPrompt(sim.village, sim.village.villager("wren"), store.afloat()), /from "Ada <b>": "hi"/);

    // Jumping in is for those the keeper allows.
    for (const p of ["enter", "leave", "walk", "act", "block", "say"]) assert.equal((await post(`/api/play/${p}`, {}, invite.key)).status, 403, p);
    const guest = await (await post("/api/invites", { name: "Bo", play: true }, keeperKey)).json() as any;
    assert.equal((await post("/api/play/act", { action: "rest" }, guest.key)).status, 409);
    const body = await (await post("/api/play/enter", { name: "", color: "#123456" }, guest.key)).json() as any;
    assert.deepEqual([sim.village.villager(body.id).name, body.options.some((o: any) => o.action === "gather")], ["Bo", true]);
    assert.equal((await (await post("/api/play/act", { action: "rest" }, guest.key)).json() as any).note.startsWith("I rested"), true);
    assert.equal((await post("/api/play/block", { at: ["a", 1, 2], k: "wood" }, guest.key)).status, 400);
    assert.equal((await post("/api/play/say", { text: " " }, guest.key)).status, 400);
    assert.match((await (await post("/api/play/say", { text: "Hi" }, guest.key)).json() as any).note, /paused|close enough/);
    assert.equal((await post("/api/invites/play", { key: guest.key, play: false }, guest.key)).status, 403);
    await post("/api/invites/play", { key: guest.key, play: false }, keeperKey);
    assert.deepEqual([sim.village.villager(body.id).out, (await post("/api/play/enter", {}, guest.key)).status], [true, 403]);

    const p = store.addPost({ day: 1, author: "wren", title: "<script>alert(1)</script>", body: "Hello & bye", status: "public" });
    store.addPost({ day: 1, author: "wren", title: "Secret draft", body: "x", status: "held" });
    let page = await (await fetch(`${base}/paper/${id}`)).text();
    assert.ok(!page.includes("<script>") && page.includes("Hello &#38; bye") && !page.includes("Secret draft"));
    await post("/api/posts/status", { id: p.id, status: "hidden" }, keeperKey);
    page = await (await fetch(`${base}/paper/${id}.xml`)).text();
    assert.ok(!page.includes("Hello"));

    // Another world: the visitor stays with theirs, and cannot reach the new one.
    const other = await (await post("/api/worlds", { name: "Elsewhere", villagers: config.villagers }, keeperKey)).json() as any;
    assert.ok(worlds.isOpen(other.id));
    const session = async (key: string) => (await fetch(`${base}/api/session`, { headers: as(key) })).json() as any;
    assert.equal((await session(keeperKey)).world, other.id);
    assert.equal((await session(invite.key)).world, id);
    assert.equal(((await (await fetch(`${base}/api/bottles`, { headers: as(invite.key) })).json()) as any[]).length, config.bottles.maxPerVisitorPerDay);
    assert.equal(((await (await fetch(`${base}/api/bottles`, { headers: as(keeperKey) })).json()) as any[]).length, 0);
    assert.equal((await post("/api/worlds", { name: "Bad", villagers: [] }, keeperKey)).status, 400);
    assert.equal((await post("/api/worlds/open", { id: "../../x" }, keeperKey)).status, 400);
    await post("/api/worlds/open", { id }, keeperKey);

    await post("/api/invites/remove", { key: invite.key }, keeperKey);
    assert.equal((await fetch(`${base}/api/events`, { headers: as(invite.key) })).status, 401);
    assert.equal((await fetch(`${base}/../village.config.json`)).status, 404);
    await post("/api/worlds/remove", { id }, keeperKey);
    assert.equal((await fetch(`${base}/paper/${id}`)).status, 404);
    assert.equal((await fetch(`${base}/api/events`, { headers: as(keeperKey) })).status, 409);
  } finally { server.closeAllConnections(); server.close(); worlds.close(); }
});

test("the installed launcher saves keys, starts the island and hands over to one already running", async () => {
  const dir = mkdtempSync(join(tmpdir(), "village-launcher-")), home = join(dir, "home"), launcher = join(dir, "launcher.mjs"), given = join(dir, "keys.txt");
  copyFileSync(join(ROOT, "installer", "launcher.mjs"), launcher);
  symlinkSync(ROOT, join(dir, "app"), "dir");
  const env = { PATH: process.env.PATH, HOME: dir, AI_VILLAGE_HOME: home, PORT: "4811" };
  const save = (lines: string) => { writeFileSync(given, lines); assert.equal(spawnSync(process.execPath, [launcher, "--save-keys", given], { env }).status, 0); };
  save(' "sk-one" \n\nAIza+two\n');
  save("\nsk-$&\n\n");
  const saved = readFileSync(join(home, ".env"), "utf8");
  assert.match(saved, /^ANTHROPIC_API_KEY=sk-one\r?$/m, "an empty field keeps the old key");
  assert.match(saved, /^OPENAI_API_KEY="sk-\$&"\r?$/m);
  assert.match(saved, /^GEMINI_API_KEY="AIza\+two"\r?$/m);
  assert.equal(existsSync(given), false, "the wizard's note with the keys is gone");

  const args = ["--disable-warning=ExperimentalWarning", launcher, "--demo", "--no-browser"];
  const first = spawn(process.execPath, args, { env });
  let said = "";
  await new Promise<void>((done) => first.stdout.on("data", (d) => { said += d; if (/Keep this window open/.test(said)) done(); }));
  const { port } = JSON.parse(readFileSync(join(home, "running-demo.json"), "utf8"));
  assert.equal((await fetch(`http://127.0.0.1:${port}/`)).status, 200);
  const second = spawnSync(process.execPath, args, { env: { ...env, PATH: "" }, encoding: "utf8", timeout: 20_000 });
  assert.match(second.stdout, /already running/);
  first.kill("SIGHUP");
  await once(first, "exit");
  assert.equal(existsSync(join(home, "running-demo.json")), false);
  rmSync(dir, { recursive: true, force: true });
});

test("a plan is carried out over time, without asking again on the way", async () => {
  const asked: any[] = [], { sim, village } = setup(planner([step("gather", "wood"), step("gather", "stone"), step("go", "Harbour")], asked)), acts = { seen: [] as any[] };
  sim.onMessage = (m: any) => { if (m.type === "acts") acts.seen.push(m); };
  village.state.villagers.splice(1);
  const wren = village.villager("wren")!;
  await sim.pass(15);
  assert.equal(asked.length, 1);
  assert.deepEqual([wren.plan!.done, wren.inventory], [0, {}], "nothing is done yet");
  await sim.pass(240);
  assert.equal(asked.filter((a) => a.kind === "plan").length >= 1, true);
  assert.ok(wren.inventory.wood! > 0 && wren.inventory.stone! > 0);
  const first = acts.seen.flatMap((m) => m.acts.map((x: any) => x[0]));
  assert.ok(first.indexOf("walk") < first.indexOf("work") && first.includes("work"));
  for (const m of acts.seen) assert.ok(m.to >= m.from);
  // Six people live at the same time, so a morning is no longer than for one.
  const all = setup(planner([step("gather", "wood"), step("gather", "fruit")]));
  await all.sim.pass(150);
  assert.equal(all.village.state.villagers.filter((v) => village.carried(v) > 0).length, 6);
  assert.equal(all.village.state.time, 150);
});

test("they think again when spoken to or when a step fails, but not without end", async () => {
  const asked: any[] = [], { sim, village, island } = setup(planner([step("gather", "gold"), step("gather", "gold"), step("gather", "gold"), step("wait", "", "600")], asked)), s = village.state;
  s.villagers.splice(2);
  const [wren, moss] = s.villagers as [Villager, Villager];
  await sim.pass(30);
  const { spoken, failed } = island.planning.day;
  assert.equal(asked.filter((a) => a.who === "wren" && a.kind === "reaction").length, failed);
  assert.match(asked.find((a) => a.kind === "reaction").prompt, /Your plan: Live\. Still to do: [^]*Just now: I wanted to gather "gold"/);
  asked.length = 0;
  for (let i = 0; i < spoken + 3; i++) { put(village, moss, wren); village.speak(wren, "Moss, are you awake?"); await sim.pass(5); }
  assert.equal(asked.filter((a) => a.who === "moss" && a.kind === "reaction").length, spoken);
  assert.equal(asked.filter((a) => a.who === "wren").length, 0, "nobody answers themselves");
});

test("a reaction can change the plan, or keep it", async () => {
  let keep = true;
  const { sim, village, store } = setup(() => async (req: any) => ({ text: JSON.stringify(req.schemaName === "plan" ? { goal: "Sit", steps: [step("wait", "", "600")] } : { say: "Yes!", keep_plan: keep, goal: "Help", steps: [step("go", "Harbour")] }), input: 0, output: 0 })), s = village.state;
  s.villagers.splice(2);
  const [wren, moss] = s.villagers as [Villager, Villager];
  await sim.pass(5);
  put(village, moss, wren);
  village.speak(wren, "Moss, come along?");
  await sim.pass(1);
  assert.equal(moss.plan!.goal, "Sit");
  assert.ok(wren.recent.some((r) => /Moss said[^]*"Yes!"/.test(r.text)));
  keep = false;
  moss.reacted = undefined; // as on another day
  village.speak(wren, "Moss, please?");
  await sim.pass(40);
  assert.equal(moss.place, "harbour");
  assert.equal(store.events(200).filter((e) => e.kind === "plan" && (e.data as any).changed).length >= 1, true);
});

test("the body reacts to a creature at once, the way its owner decided", async () => {
  for (const guard of ["fight", "flee", "shelter"]) {
    const asked: any[] = [], { sim, village, s } = nightOf(3, false, planner([step("wait", "", "600")], asked, { if_attacked: guard })), v = s.villagers[0]!;
    s.villagers.splice(1);
    village.setClock(3, 18);
    put(village, v, "meadow");
    v.inventory = { club: 1 };
    await sim.pass(2);
    assert.equal(v.guard, guard);
    const at = [v.x, v.z];
    s.creatures = [lurk(village, v)];
    asked.length = 0;
    v.asked = village.state.time - 200; // they made their plan a while ago
    await sim.pass(guard === "shelter" ? 60 : 25);
    if (guard === "fight") assert.equal(s.creatures.length, 0);
    else assert.ok(Math.hypot(v.x - at[0]!, v.z - at[1]!) > 8, `${guard} leads away`);
    if (guard === "shelter") assert.ok(village.state.builds.length > 0 && roomAt(village, v), "it ends in a room");
    assert.equal(asked.some((a) => a.kind === "reaction" && /A creature came close, and you/.test(a.prompt)), true, `${guard} is thought about afterwards`);
  }
});

test("time runs at the chosen speed, and slows down while someone waits for a slow mind", async (t) => {
  let answer: (() => void)[] = [];
  const slow = () => (req: any) => new Promise((r) => answer.push(() => r({ text: JSON.stringify(req.schemaName === "plan" ? { steps: [step("wait", "", "600")] } : {}), input: 0, output: 0 })));
  const { sim, village, store } = setup(slow as any), s = village.state;
  t.after(() => sim.stop());
  sim.setPaused(false);
  sim.setSpeed(20);
  assert.equal(store.get("speed"), 20);
  void sim.run();
  assert.equal(sim.clock.rate, 20);
  await new Promise((r) => setTimeout(r, 450));
  assert.ok(s.time > 4 && s.time < 14, `${s.time}`);
  s.time = 200; // much later, and still no answer
  assert.ok(sim.clock.rate <= 1.01, "nearly standing still");
  assert.equal(sim.clock.slowFor.length, 6);
  while (answer.length) { for (const go of answer.splice(0)) go(); await new Promise((r) => setTimeout(r, 5)); }
  assert.equal(sim.clock.rate, 20);
  for (const v of s.villagers) v.asleep = true;
  assert.equal(sim.clock.rate, 20 * sim.config.pace.asleep, "nights pass quickly");
  sim.setPaused(true);
  assert.equal(sim.clock.rate, 0);
});

test("a villager can change model while the world lives, and stays who they are", async () => {
  const { dir, config, worlds } = worldsIn(), w = worlds.create("Swap", config.villagers), { sim, store } = w, wren = sim.village.villager("wren")!;
  await sim.pass(DAY);
  wren.mind.beliefs = ["The sea gives back."];
  wren.inventory = { wood: 3 };
  assert.throws(() => worlds.setModel(w.id, "nobody", { provider: "second", model: "new-mind" }), Refused);
  assert.throws(() => worlds.setModel(w.id, "wren", { provider: "nowhere", model: "new-mind" }), Refused);
  worlds.setModel(w.id, "wren", { provider: "second", model: "new-mind" });
  assert.equal(sim.village.villager("wren"), wren);
  assert.deepEqual([wren.model, wren.mind.beliefs, wren.inventory], ["new-mind", ["The sea gives back."], { wood: 3 }]);
  assert.deepEqual([wren.past!.length, wren.past![0]!.model, wren.since], [1, "scripted", 2], "Compare can tell them apart");
  assert.match(store.events(1)[0]!.text, /Wren now runs on new-mind instead of scripted/);
  assert.equal(wren.recent.some((r) => /new-mind/.test(r.text)), false, "they do not know");
  assert.equal(store.snapshots("wren")[0]!.model, "scripted");
  await sim.idle();
  worlds.close();
  const again = worldsIn(dir).worlds, back = again.get(w.id)!.sim.village.villager("wren")!;
  assert.deepEqual([back.model, back.past!.length, again.get(w.id)!.config.villagers[0]!.model], ["new-mind", 1, "new-mind"]);
  again.close();
});

test("an answer from the model someone had before no longer counts", async () => {
  let late = () => {};
  const { sim, village, config } = setup((c: VillagerConfig) => (c.model === "slow" ? () => new Promise((r) => { late = () => r({ text: JSON.stringify({ goal: "Old", steps: [step("wait")] }), input: 0, output: 0 }); }) : planner([step("wait", "", "600")])(c))), s = village.state;
  s.villagers.splice(1);
  sim.setModel({ ...config.villagers[0]!, model: "slow" });
  const passing = sim.pass(20);
  await new Promise((r) => setTimeout(r, 5));
  sim.setModel({ ...config.villagers[0]!, model: "quick" });
  late();
  await passing;
  assert.deepEqual([s.villagers[0]!.model, s.villagers[0]!.plan?.goal], ["quick", "Live"]);
});

test("each world chooses how far ahead its villagers plan", async () => {
  const { dir, config, worlds } = worldsIn(), a = worlds.create("Long", config.villagers), b = worlds.create("Short", config.villagers, { planning: "short" });
  const most = (w: typeof a) => /at most (\d+) steps/.exec(JSON.stringify(planSchema(w.sim.village)))![1];
  assert.deepEqual([most(a), most(b)], ["16", "4"]);
  assert.throws(() => worlds.create("Bad", config.villagers, { planning: "never" }), Refused);
  worlds.setPlanning(a.id, "short");
  assert.equal(most(a), "4");
  assert.match(a.store.events(1)[0]!.text, /a few steps at a time/);
  const c = await worlds.copy(b.id, "Copy", {}, { planning: "day" });
  assert.equal(most(c), "16");
  worlds.close();
  const again = worldsIn(dir).worlds;
  assert.deepEqual([a, b, c].map((w) => again.get(w.id)!.config.planning), ["short", "short", "day"]);
  again.close();
});

test("a server of your own gets one question at a time", async () => {
  let now = 0, most = 0;
  const think = () => async () => { most = Math.max(most, ++now); await new Promise((r) => setTimeout(r, 2)); now--; return { text: JSON.stringify({ steps: [step("wait", "", "600")] }), input: 0, output: 0 }; };
  for (const [atOnce, want] of [[undefined, 1], [3, 3]] as const) {
    const { config, island } = loadConfig(ROOT, true);
    most = 0;
    config.providers.scripted = { ...config.providers.scripted!, type: "openai", atOnce } as any;
    const sim = new Simulation(config, island, new Store(":memory:"), quietOutside(), new Ledger(":memory:"), think as any);
    await sim.pass(5);
    assert.equal(most, want);
  }
});

test("a world from before the shared clock carries on where it was", async () => {
  const { config, island, store, sim } = setup(), s = JSON.parse(JSON.stringify(sim.village.state));
  for (const k of ["time", "beat"]) delete s[k];
  Object.assign(s, { day: 4, round: 5, next: 2 });
  for (const v of s.villagers) { for (const k of ["free", "lookedBack"]) delete v[k]; v.inventory = { wood: 2 }; }
  store.set("world", s);
  const again = new Simulation(config, island, store, quietOutside(), new Ledger(":memory:"), planner([step("wait")]) as any), { village } = again;
  assert.equal(village.state.day, 4);
  assert.ok(village.hour > 9 && village.hour < 20, `${village.hour}`);
  assert.equal("round" in village.state, false);
  await again.pass(DAY);
  assert.equal(village.state.day, 5);
  assert.equal(village.villager("wren")!.inventory.wood, 2);
});
