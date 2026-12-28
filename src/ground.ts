import { ID, PLANTS, SIDES, plantCells, type Plant, type Spot } from "../public/land.js";
import * as blocks from "./blocks.ts";
import { boxGap, cellOf, lay, ripe, type Build } from "./builds.ts";
import { best, wearOut, type Does } from "./gear.ts";
import { clamp, type Village, type Villager } from "./world.ts";

/** Gathering: everything comes out of the land itself, except fish, which are counted. */
const DIG: Record<string, number> = { stone: ID.STONE, clay: ID.CLAY, iron: ID.IRON };
const PLURAL: Record<string, string> = { pine: "pines", oak: "oaks", birch: "birches", palm: "palms" };
const CLEAR = 5; // nobody digs up the middle of a place

const standing = (village: Village, f: Plant | undefined): f is Plant => !!f && !(f.id in village.land.changes.gone);
const hasFruit = (village: Village, f: Plant) => !PLANTS[f.kind]!.tree && !(f.id in village.land.changes.picked);
/** Plants within arm's reach that have what someone wants. */
function plantsBeside(village: Village, x: number, y: number, z: number, want: (f: Plant) => boolean): Plant[] {
  const { land } = village;
  return SIDES.map(([dx, dz]) => land.plantAt.get(x + dx + land.S * (z + dz))).filter((f): f is Plant => standing(village, f) && Math.abs(f.y + 1 - y) <= 1 && want(f));
}
function cropsBeside(village: Village, x: number, y: number, z: number): [Build, string][] {
  const out: [Build, string][] = [];
  for (const [dx, dz] of [[0, 0], ...SIDES] as [number, number][]) for (const dy of [0, -1, 1]) if (village.land.get(x + dx, y + dy, z + dz) === ID.RIPE) {
    const b = village.buildAt(x + dx, z + dz)!;
    out.push([b, `${x + dx - b.x},${y + dy - b.y},${z + dz - b.z}`]);
  }
  return out;
}
function diggable(village: Village, x: number, y: number, z: number, id: number): Spot[] {
  const { land, island } = village, out: Spot[] = [];
  for (const [dx, dz] of SIDES) for (const dy of [1, 0, -1]) {
    const nx = x + dx, nz = z + dz, ny = y + dy;
    if (ny <= land.sea || land.get(nx, ny, nz) !== id) continue;
    if (dy < 0 && !land.open(nx, y, nz, false)) continue; // something lies on top of it
    const f = land.plantAt.get(nx + land.S * nz);
    if (standing(village, f) && f.y >= ny) continue;
    if ([[0, 0], ...SIDES].some(([a, b]) => land.siteAt.has(nx + a! + land.S * (nz + b!)))) continue;
    if (island.places.some((p) => Math.abs(p.x - nx) < CLEAR && Math.abs(p.z - nz) < CLEAR) || village.people.some((o) => o.x === nx && o.z === nz)) continue;
    out.push([nx, ny, nz]);
  }
  return out;
}
/** Water deep enough for fish, right in front of someone. */
function waterBeside(village: Village, x: number, y: number, z: number): Spot | null {
  const { land } = village;
  for (const [dx, dz] of SIDES) for (let k = 1; k <= 3; k++) if (land.get(x + dx * k, land.sea, z + dz * k) === ID.WATER && land.get(x + dx * k, land.sea - 1, z + dz * k) === ID.WATER && y - land.sea <= 3) {
    return land.open(x + dx, y, z + dz, false) || land.get(x + dx, y, z + dz) === ID.WATER ? [x + dx * k, land.sea, z + dz * k] : null;
  }
  return null;
}
const warmPool = (village: Village, x: number, z: number) => village.island.places.some((p) => p.has?.includes("warm") && Math.hypot(p.x - x, p.z - z) < 14);

/** Whether someone standing here could gather this right away. */
function offers(village: Village, res: string, x: number, y: number, z: number): boolean {
  if (res === "wood") return plantsBeside(village, x, y, z, (f) => !!PLANTS[f.kind]!.tree).length > 0;
  if (res === "fruit") return plantsBeside(village, x, y, z, (f) => hasFruit(village, f)).length > 0 || cropsBeside(village, x, y, z).length > 0;
  if (res === "fish") return !!waterBeside(village, x, y, z) && !warmPool(village, x, z);
  return diggable(village, x, y, z, DIG[res]!).length > 0;
}
const seen = new WeakMap<Villager, { key: string; found: Record<string, Spot> }>();
/** The nearest spot for each thing that can be gathered within walking reach. */
export function survey(village: Village, v: Villager): Record<string, Spot> {
  const key = `${v.x},${v.y},${v.z} ${village.state.land.version} ${village.state.day}`, cached = seen.get(v);
  if (cached?.key === key) return cached.found;
  const found: Record<string, Spot> = {}, left = new Set(Object.keys(village.island.resources));
  village.land.route([v.x, v.y, v.z], (x, y, z) => {
    if (village.taken(x, y, z, v)) return false;
    for (const res of left) if (offers(village, res, x, y, z)) { found[res] = [x, y, z]; left.delete(res); }
    return !left.size;
  }, null, { max: village.island.reach });
  seen.set(v, { key, found });
  return found;
}

const toolFor = (village: Village, res: string) => village.island.resources[res]?.tool;
/** What can be gathered from here, and what is close but cannot be, with the reason. */
export function gatherable(village: Village, v: Villager): { can: string[]; cannot: string[] } {
  const found = survey(village, v), can: string[] = [], cannot: string[] = [];
  for (const res of Object.keys(village.island.resources)) {
    if (!found[res]) continue;
    const tool = toolFor(village, res);
    if (res === "fish" && village.state.fish < 1) cannot.push("fish (none left until tomorrow)");
    else if (tool && !v.inventory[tool]) cannot.push(`${res} (you need a ${tool})`);
    else if (v.fullness > 0 || village.island.resources[res]!.food) can.push(res);
  }
  return { can, cannot };
}

export function gather(village: Village, v: Villager, res: string, does: Does, at?: Spot): string {
  const { island, state, land } = village, tool = best(village, v, "tool", "more", res), more = tool?.[1].more ?? 0;
  const room = () => island.carryLimit - village.carried(v), day = state.day;
  // Someone who points at a tree or a block wants that one first.
  const wantedPlant = at && land.plants.find((f) => standing(village, f) && Math.abs(f.x - at[0]) < 4 && Math.abs(f.z - at[2]) < 4 && !!PLANTS[f.kind]!.tree === (res === "wood") && plantCells(f).some(([x, y, z]) => x === at[0] && y === at[1] && z === at[2]));
  const first = <T>(list: T[], is: (x: T) => boolean) => [...list.filter(is), ...list.filter((x) => !is(x))];
  const pointed = (x: number, y: number, z: number) => (wantedPlant ? plantsBeside(village, x, y, z, (f) => f === wantedPlant).length > 0 : !!at && res in DIG && diggable(village, x, y, z, DIG[res]!).some((c) => c.join() === at.join()));
  if (at) village.walk(v, pointed, { x: at[0], z: at[2] }, island.reach);
  const reach = (max: number) => offers(village, res, v.x, v.y, v.z) || village.walk(v, (x, y, z) => offers(village, res, x, y, z), null, max);
  if (!reach(island.reach)) return `I looked for ${res}, but found none close by.`;
  const near = res === "wood" ? plantsBeside(village, v.x, v.y, v.z, (x) => !!PLANTS[x.kind]!.tree)[0] : null, water = res === "fish" ? waterBeside(village, v.x, v.y, v.z) : null, cell = DIG[res] ? diggable(village, v.x, v.y, v.z, DIG[res]!)[0] : null, face = water ?? cell;
  village.labor(v, { wood: "chop", fish: "fish", fruit: "pick" }[res] ?? "dig", (wantedPlant || near) ?? (face ? { x: face[0], z: face[2] } : null));
  const gives = (kind: string) => { const n = island.plants[PLANTS[kind]!.tree ? "tree" : kind]!.gives!; return v.child ? Math.ceil(n / 2) : n; };
  const keep = (n: number) => { n = Math.min(n, room()); v.inventory[res] = (v.inventory[res] ?? 0) + n; got += n; };
  let got = 0, how = "";
  const wanted = Math.min(room(), (v.child ? 1 : island.gatherAmount) + more);
  if (res === "wood") {
    const f = first(plantsBeside(village, v.x, v.y, v.z, (x) => !!PLANTS[x.kind]!.tree), (x) => x === wantedPlant)[0]!;
    village.change(["gone", f.id, day], v.id);
    keep(gives(f.kind) + more);
    how = `cut down ${f.kind === "oak" ? "an oak" : `a ${f.kind}`} and got`;
  } else if (res === "fish") {
    const at = waterBeside(village, v.x, v.y, v.z)!, n = Math.min(wanted, state.fish);
    state.fish -= n;
    village.play("fish", v.id, at);
    keep(n);
    how = "caught";
  } else if (res === "fruit") {
    do {
      const f = first(plantsBeside(village, v.x, v.y, v.z, (x) => hasFruit(village, x)), (x) => x === wantedPlant)[0], crop = cropsBeside(village, v.x, v.y, v.z)[0];
      if (f) { village.change(["pick", f.id, day], v.id); keep(gives(f.kind)); } else if (crop) { reap(village, crop[0], crop[1], v.id); keep(1); }
    } while (got < wanted && reach(10));
    how = "picked";
  } else {
    do {
      for (const cell of first(diggable(village, v.x, v.y, v.z, DIG[res]!), (c) => c.join() === at?.join())) if (got < wanted) { village.change(["dig", cell.join(","), day], v.id); keep(1); }
    } while (got < wanted && reach(10));
    how = res === "iron" ? "mined" : "dug out";
  }
  wearOut(village, v, tool);
  if (toolFor(village, res)) wearOut(village, v, [toolFor(village, res)!, island.gear[toolFor(village, res)!]!]);
  village.makeRoom();
  v.energy = clamp(v.energy - 10, 0, 100);
  village.count(v, "gathered", got);
  if (res === "wood") village.count(v, "felled");
  does("gather", `${how} ${got} ${res}`);
  return `I ${how} ${got} ${res} ${village.whereIs(v)}.`;
}
function reap(village: Village, b: Build, at: string, who: string | null) {
  b.picked[at] = village.state.day;
  lay(village, b);
  village.play("reap", who, b.id, at, village.state.day);
  village.changed();
}
export const treeName = (village: Village, at: Spot) => { const f = plantsBeside(village, ...at, (x) => !!PLANTS[x.kind]!.tree)[0]; return f ? PLURAL[f.kind] ?? "trees" : "trees"; };

const MACHINE_REACH = 10;
/** A harvester takes from whatever is closest to it: ripe fruit, fish or a tree. */
export function harvest(village: Village, b: Build) {
  const { island, state, land } = village, rules = island.blocks, kind = Object.values(rules.kinds).find((k) => k.part === "harvest")!;
  for (const at of blocks.powered(b, rules, "harvest").slice(0, kind.atMost)) {
    const [x, , z] = cellOf(b, at), room = blocks.chestRoom(b, rules) - blocks.held(b);
    if (room < 1) return;
    const near: { far: number; take: () => [string, number] }[] = [];
    for (const f of land.plants) {
      const far = Math.hypot(f.x - x, f.z - z), tree = PLANTS[f.kind]!.tree;
      if (far > MACHINE_REACH || !standing(village, f) || (!tree && !hasFruit(village, f))) continue;
      const n = island.plants[tree ? "tree" : f.kind]!.gives!;
      if (n <= room) near.push({ far, take: () => { village.change([tree ? "gone" : "pick", f.id, state.day], null); return [tree ? "wood" : "fruit", n]; } });
    }
    for (const o of state.builds) if (boxGap(o, x, z) <= MACHINE_REACH) for (const c of blocks.partsAt(o, rules, "crop")) {
      const p = cellOf(o, c), far = Math.hypot(p[0] - x, p[2] - z);
      if (far <= MACHINE_REACH && ripe(village, o, c)) near.push({ far, take: () => { reap(village, o, c, null); return ["fruit", 1]; } });
    }
    if (state.fish >= 1 && !warmPool(village, x, z)) {
      let far = Infinity;
      for (let i = -MACHINE_REACH; i <= MACHINE_REACH; i++) for (let j = -MACHINE_REACH; j <= MACHINE_REACH; j++) if (Math.hypot(i, j) < far && land.get(x + i, land.sea - 1, z + j) === ID.WATER) far = Math.hypot(i, j);
      if (far <= MACHINE_REACH) near.push({ far, take: () => { state.fish--; return ["fish", 1]; } });
    }
    const [what, n] = near.sort((p, q) => p.far - q.far)[0]?.take() ?? ["", 0];
    if (!n) continue;
    b.store[what] = (b.store[what] ?? 0) + n;
    b.made[what] = (b.made[what] ?? 0) + n;
  }
}

/** Overnight, plants come back and clay settles. */
export function regrow(village: Village) {
  const { state, island, land } = village, { gone, picked, dug } = state.land, day = state.day;
  const wet = state.builds.filter((b) => blocks.powered(b, island.blocks, "grow").length);
  const watered = (x: number, z: number) => wet.some((b) => boxGap(b, x, z) <= MACHINE_REACH);
  const blocked = (x: number, z: number) => land.siteAt.has(x + land.S * z) || village.people.some((v) => v.x === x && v.z === z);
  for (const [list, back] of [[gone, "back"], [picked, "ripe"]] as const) for (const id of Object.keys(list)) {
    const f = land.plants[Number(id)]!;
    if (watered(f.x, f.z)) list[id]!--;
    if (day - list[id]! >= island.plants[PLANTS[f.kind]!.tree ? "tree" : f.kind]!.daysBack && !(back === "back" && blocked(f.x, f.z))) village.change([back, f.id], null);
  }
  for (const [at, since] of Object.entries(dug)) {
    const [x, y, z] = at.split(",").map(Number) as Spot;
    if (day - since >= island.plants.clay!.daysBack && land.base[x + land.S * (z + land.S * y)] === ID.CLAY && !blocked(x, z)) village.change(["fill", at], null);
  }
  for (const b of state.builds) if (blocks.partsAt(b, island.blocks, "crop").length) {
    if (watered(b.x, b.z)) for (const at of Object.keys(b.picked)) b.picked[at]!--;
    lay(village, b); // berries may have ripened
    village.play("crops", null, b.id, { ...b.picked });
    village.changed();
  }
}
