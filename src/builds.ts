import { ID, idOfPart, type Spot } from "../public/land.js";
import * as blocks from "./blocks.ts";
import type { Island } from "./config.ts";
import type { Does } from "./gear.ts";
import { clip } from "./text.ts";
import { clamp, listItems, type Village, type Villager } from "./world.ts";

/** Something that stands on the island: a ready-made building, someone's own design, or a landmark that was always there. */
export interface Build extends blocks.Yard {
  id: number; name: string;
  /** Which ready-made building it is. Own designs have none. */
  type?: string;
  /** The north-west corner, just above the ground, and the size of the plot. */
  x: number; y: number; z: number; w: number; h: number; d: number;
  afloat?: boolean;
  /** Landmarks can be used, but not changed. */
  landmark?: boolean;
  by: string; builders: string[]; day: number;
  /** Materials still needed for a ready-made building. */
  missing: Record<string, number>;
  /** The day each berry plant was last picked. */
  picked: Record<string, number>;
}
export const boxGap = (b: Build, x: number, z: number) => Math.max(b.x - x, x - (b.x + b.w - 1), b.z - z, z - (b.z + b.d - 1), 0);
export const cellOf = (b: Build, at: string): Spot => { const [x, y, z] = at.split(",").map(Number) as Spot; return [b.x + x, b.y + y, b.z + z]; };
const total = (o: Record<string, number>) => Object.values(o).reduce((x, y) => x + y, 0);

type Cells = [string, blocks.Block][];
const drawn = new WeakMap<object, { cells: Cells; w: number; d: number }>();
/** The blocks of a ready-made design, from the ground up. */
export function blueprint(island: Island, design: string[]) {
  let known = drawn.get(design);
  if (!known) {
    const yard = blocks.newYard(), plenty = Object.fromEntries(Object.keys(island.resources).map((k) => [k, 1e6]));
    for (const line of design) { const r = blocks.build(yard, island.blocks, line, {}, plenty, true); if (r.problems.length) throw new Error(`island.json, "${line}": ${r.problems.join(" ")}`); }
    const height = (at: string) => Number(at.split(",")[1]);
    known = { cells: Object.entries(yard.blocks).sort((p, q) => height(p[0]) - height(q[0])), ...blocks.extent(yard.blocks) };
    drawn.set(design, known);
  }
  return known;
}

/** What each block is to someone walking by. */
function idOf(village: Village, b: Build) {
  const { kinds } = village.island.blocks, ajar = blocks.openDoors(b, village.island.blocks);
  return (block: blocks.Block, at: string) => { const id = idOfPart(kinds[block.k]?.part); return id === ID.DOOR && ajar.has(at) ? ID.AIR : id === ID.CROP && ripe(village, b, at) ? ID.RIPE : id; };
}
export const ripe = (village: Village, b: Build, at: string) => village.state.day - (b.picked[at] ?? -99) >= village.island.plants.crop!.daysBack;
export const lay = (village: Village, b: Build) => village.land.setBlocks(b, b.blocks, idOf(village, b));

export const rooms = (village: Village, b: Build) => blocks.closedRooms(b, village.island.blocks);
/** The level of the lowest ceiling, so the browser can lift the roof off. */
export const roofOf = (village: Village, b: Build) => { const r = rooms(village, b); return r.length ? Math.min(...r.map((x) => Math.max(...[...x.cells].map((c) => Number(c.split(",")[1]))) + 1)) : null; };
export function roomAt(village: Village, p: { x: number; y: number; z: number }) {
  const b = village.buildAt(p.x, p.z), room = b && rooms(village, b).find((r) => r.cells.has(`${p.x - b.x},${p.y - b.y},${p.z - b.z}`));
  return room ? { build: b!, room } : null;
}
export const inside = (village: Village, b: Build) => village.people.filter((v) => roomAt(village, v)?.build === b);
export const residents = (village: Village, b: Build) => village.everyone.filter((v) => v.home === b.id);
/** Beds are counted for adults; a child sleeps close to its parents. */
export const freeBeds = (village: Village, b: Build) => rooms(village, b).reduce((n, r) => n + r.beds.length, 0) - residents(village, b).filter((v) => !v.child).length;

// Finding room

const RADIUS = 34, PLOT = 9;
/** Free, fairly level ground for something this large, as close as possible. Nothing living is cleared away for it. */
export function findSite(village: Village, near: { x: number; z: number }, w: number, d: number, afloat = false): Spot | null {
  const { land, island } = village, { S, sea } = land, x0 = near.x - RADIUS - 2, z0 = near.z - RADIUS - 2, n = RADIUS * 2 + 20;
  // What each column offers: the height to stand at, or -1 where nothing can be built.
  const level = new Int16Array(n * n).fill(-1);
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    const x = x0 + i, z = z0 + j, key = x + S * z;
    if (x < 1 || z < 1 || x >= S - 1 || z >= S - 1 || land.siteAt.has(key)) continue;
    if (afloat) { if (land.get(x, sea, z) === ID.WATER && land.get(x, sea - 1, z) === ID.WATER) level[i + n * j] = sea; continue; }
    const g = land.ground(x, z), f = land.plantAt.get(key);
    if (g < 0 || (f && !(f.id in land.changes.gone)) || [ID.PATH, ID.PLANK].includes(land.get(x, g - 1, z)) || island.places.some((p) => Math.abs(p.x - x) < 4 && Math.abs(p.z - z) < 4)) continue;
    level[i + n * j] = g;
  }
  const edge = afloat ? 0 : 1, spots: [number, number, number][] = [];
  for (let i = 2; i + w + 2 < n; i++) for (let j = 2; j + d + 2 < n; j++) spots.push([i, j, Math.hypot(x0 + i + w / 2 - near.x, z0 + j + d / 2 - near.z)]);
  let found: Spot | null = null, price = Infinity;
  for (const [i, j, far] of spots.sort((p, q) => p[2] - q[2])) {
    if (far >= price || far > RADIUS) break;
    let low = Infinity, high = -1, ok = true;
    for (let p = i - edge; ok && p < i + w + edge; p++) for (let q = j - edge; q < j + d + edge; q++) { const g = level[p + n * q]!; if (g < 0) { ok = false; break; } if (g < low) low = g; if (g > high) high = g; }
    if (!ok || high - low > 3) continue;
    // Doors usually face south, so it must be easy to step in from there.
    let y = Infinity;
    if (!afloat) { let top = -1; for (let p = i; p < i + w; p++) { const g = level[p + n * (j + d)]!; y = Math.min(y, g); top = Math.max(top, g); } if (top - y > 1) continue; } else y = sea;
    const cost = far + (high - low) * 4;
    if (cost < price) { price = cost; found = [x0 + i, y, z0 + j]; }
  }
  return found;
}

// Making and changing

const plot = (b: Build) => ({ id: b.id, name: b.name, type: b.type, x: b.x, y: b.y, z: b.z, w: b.w, h: b.h, d: b.d, afloat: b.afloat });
function begin(village: Village, parts: Pick<Build, "name" | "x" | "y" | "z" | "w" | "d" | "by"> & Partial<Build>): Build {
  const b: Build = { ...blocks.newYard(), id: ++village.state.seq, h: village.island.blocks.size[1], builders: [], day: village.state.day, missing: {}, picked: {}, ...parts };
  village.state.builds.push(b);
  village.land.addSite(b);
  village.play("site", null, plot(b));
  village.changed();
  return b;
}
/** Things that were on the island before anyone came. */
const footing = (village: Village, m: { x: number; z: number; afloat?: boolean }, w: number, d: number) => // level with the ground in front, so that doors open
  m.afloat ? village.land.sea + 1 : Math.min(...Array.from({ length: w }, (_, i) => village.land.ground(m.x + i, m.z + d)).filter((y) => y > 0));
/** Worlds from before 0.3 have a radio hut that sits too low for anyone to get in. */
export function lift(village: Village) {
  for (const b of village.state.builds) { const m = b.landmark && village.island.landmarks.find((x) => x.name === b.name); if (m) b.y = footing(village, m, b.w, b.d); }
}
export function founding(village: Village) {
  const { island } = village;
  for (const m of island.landmarks) {
    const { cells, w, d } = blueprint(island, m.design);
    const b = begin(village, { name: m.name, landmark: true, afloat: m.afloat, by: "", x: m.x, y: footing(village, m, w, d), z: m.z, w, d });
    b.blocks = Object.fromEntries(cells);
    b.version++;
    lay(village, b);
  }
}
/** Walks up to a plot, and stops beside it. */
export function approach(village: Village, v: Villager, b: { x: number; z: number; w: number; d: number }, far = 2): boolean {
  const gap = (x: number, z: number) => boxGap(b as Build, x, z);
  if (gap(v.x, v.z) >= 1 && gap(v.x, v.z) <= far) return true;
  return village.walk(v, (x, _y, z) => { const g = gap(x, z); return g >= 1 && g <= far; }, { x: b.x + b.w / 2, z: b.z + b.d / 2 }, village.island.reach * 3);
}
const uniqueName = (village: Village, name: string) => { let n = name; for (let i = 2; village.state.builds.some((b) => b.name.toLowerCase() === n.toLowerCase()); i++) n = `${name} ${i}`; return n; };

/** Shows new blocks, and moves anyone who stands where they went. */
function settle(village: Village, b: Build, who: string, placed: Cells, removed: string[]) {
  b.version++;
  lay(village, b);
  village.play("place", who, b.id, Object.fromEntries(placed), removed, roofOf(village, b));
  village.changed();
  village.makeRoom();
}

/** Adds what someone carries to a ready-made building, or starts one. */
export function build(village: Village, v: Villager, target: string, name: string, does: Does): string {
  const { island } = village, same = (x: string, y: string) => x.trim().toLowerCase() === y.trim().toLowerCase();
  const open = village.nearBuilds(v).filter((x) => total(x.missing)), type = Object.keys(island.buildings).find((t) => same(t, target));
  let b = open.find((x) => same(x.name, target)) ?? open.find((x) => x.type === type) ?? (type ? undefined : open[0]);
  if (!b) {
    if (!type) return village.state.builds.some((x) => same(x.name, target)) ? `I wanted to help build "${target}", but it is already finished.` : `I wanted to build "${target}", but nobody here knows how.`;
    const recipe = island.buildings[type]!;
    if (!Object.keys(recipe.needs).some((k) => v.inventory[k])) return `I had nothing useful for a ${type}; it takes ${listItems(recipe.needs)}.`;
    const { w, d } = blueprint(island, recipe.design), at = findSite(village, v, w, d, recipe.afloat);
    if (!at) return `I looked for a place to build a ${type}, but there is no ${recipe.afloat ? "open water" : "free, level ground"} close by.`;
    approach(village, v, { x: at[0], z: at[2], w, d }, recipe.afloat ? 5 : 2);
    village.labor(v, "build", { x: at[0] + w / 2, z: at[2] + d / 2 });
    b = begin(village, { name: uniqueName(village, name || `${v.name}'s ${type}`), type, afloat: recipe.afloat, by: v.id, x: at[0], y: at[1], z: at[2], w, d, missing: { ...recipe.needs } });
    village.makeRoom();
    does("build", `started a ${type} called "${b.name}"`, { build: b.id });
  } else {
    if (!Object.keys(b.missing).some((k) => v.inventory[k])) return `I had nothing that "${b.name}" still needs: ${listItems(b.missing)}.`;
    approach(village, v, b, b.afloat ? 5 : 2);
    village.labor(v, "build", { x: b.x + b.w / 2, z: b.z + b.d / 2 });
  }
  const recipe = island.buildings[b.type!]!, added: Record<string, number> = {};
  for (const k of Object.keys(b.missing)) {
    const n = Math.min(v.inventory[k] ?? 0, b.missing[k]!);
    if (n < 1) continue;
    village.take(v, k, n);
    added[k] = n;
    b.missing[k]! -= n;
    if (!b.missing[k]) delete b.missing[k];
  }
  if (!total(added)) return `I had nothing that "${b.name}" still needs: ${listItems(b.missing)}.`;
  // The blocks go up in step with the materials.
  const { cells } = blueprint(island, recipe.design), needed = total(recipe.needs);
  const placed = cells.slice(0, Math.floor((cells.length * (needed - total(b.missing))) / needed)).filter(([at]) => !b.blocks[at]);
  for (const [at, x] of placed) { b.blocks[at] = { ...x }; if (island.blocks.kinds[x.k]?.part === "crop") b.picked[at] = village.state.day; }
  if (!b.builders.includes(v.id)) b.builders.push(v.id);
  v.energy = clamp(v.energy - 10, 0, 100);
  village.count(v, "built", total(added));
  settle(village, b, v.id, placed, []);
  does("build", `added ${listItems(added)} to "${b.name}"`, { build: b.id });
  if (total(b.missing)) return `I added ${listItems(added)} to the ${b.type} "${b.name}" ${village.whereIs(b)}. It still needs ${listItems(b.missing)}.`;
  const who = b.builders.map((id) => village.nameOf(id)).join(", ");
  village.emit({ kind: "built", actor: null, place: village.nearest(b).id, text: `The ${b.type} "${b.name}" is finished, built by ${who}.`, data: { build: b.id } });
  for (const o of village.state.villagers) if (o !== v) village.remember(o, `The ${b.type} "${b.name}" ${village.whereIs(b)} was finished by ${who}.`);
  return `With ${listItems(added)} I finished the ${b.type} "${b.name}" ${village.whereIs(b)}.`;
}

/** Carries out someone's own design: a new thing on free ground, or a change to something close by. */
export function placeBlocks(village: Village, v: Villager, name: string, design: string, does: Does): string {
  const { island } = village, rules = island.blocks, near = village.nearBuilds(v).filter((b) => !b.landmark && !b.afloat && !total(b.missing));
  const marks = village.state.builds.filter((b) => b.name.toLowerCase() === name.toLowerCase());
  if (marks.some((b) => b.landmark)) return `The ${name} has always been here, and I left it as it is.`;
  const onlyRemoves = /^\s*(remove|clear|delete)\b/i.test(design) && !design.split(/[;\n]/).some((l) => l.trim() && !/^\s*(remove|clear|delete)\b/i.test(l));
  let b = near.find((x) => x.name.toLowerCase() === name.toLowerCase()) ?? (onlyRemoves ? near[0] : undefined);
  if (!b && marks.length) return `I wanted to change "${name}", but it is ${total(marks[0]!.missing) ? "not finished yet" : `too far away, ${village.whereIs(marks[0]!)}`}.`;
  // Try it out first, so nothing is lost when there is no room.
  const hand = { ...(v.blocks ?? {}) }, goods = { ...v.inventory }, trial: blocks.Yard = b ? { ...b, blocks: { ...b.blocks }, memory: { ...b.memory } } : blocks.newYard();
  const r = blocks.build(trial, rules, design, hand, goods);
  const trouble = r.problems.length ? ` Problems: ${r.problems.slice(0, 6).join(" ")}${r.problems.length > 6 ? ` And ${r.problems.length - 6} more.` : ""}` : "";
  const placed = blocks.counts(r.placed), removed = blocks.counts(r.removed);
  if (!placed && !removed) return `I changed nothing${b ? ` on "${b.name}"` : ""}.${trouble || " The design held no new blocks."}`;
  const size = blocks.extent(trial.blocks), w = Math.max(size.w, b?.w ?? 1), d = Math.max(size.d, b?.d ?? 1);
  if (!b) {
    const at = findSite(village, v, w, d);
    if (!at) return `I looked for a place to build "${name}", but there is no free, level ground of ${w} by ${d} blocks close by.`;
    approach(village, v, { x: at[0], z: at[2], w, d });
    village.labor(v, "build", { x: at[0] + w / 2, z: at[2] + d / 2 });
    b = begin(village, { name: name || uniqueName(village, `${v.name}'s work`), by: v.id, x: at[0], y: at[1], z: at[2], w, d });
  } else {
    approach(village, v, b);
    village.labor(v, "build", { x: b.x + b.w / 2, z: b.z + b.d / 2 });
    const blocked = grow(village, b, w, d);
    if (blocked) return `I wanted to make "${b.name}" larger, but something is in the way ${blocked}.`;
  }
  const { new_, gone } = commit(village, v, b, trial, hand, goods);
  v.energy = clamp(v.energy - 10 - Math.floor((new_.length + gone.length) / island.blocksPerEnergy), 0, 100);
  village.count(v, "removed", total(r.removed));
  const what = [placed && `placed ${placed} for "${b.name}"`, removed && `removed ${removed}${placed ? "" : ` from "${b.name}"`}`].filter(Boolean).join(" and ");
  does("blocks", what, { build: b.id, design: clip(design.trim(), 3000), problems: r.problems.slice(0, 6) });
  for (const o of village.near(v)) if (o !== v) village.remember(o, `${v.name} ${what}.`);
  const where = village.whereIs(b);
  if (!Object.keys(b.blocks).length) removeBuild(village, b);
  return `I ${what}, ${where}.${trouble}`;
}
/** Makes room for a larger build to the east and south. Returns which side is blocked, or null. */
function grow(village: Village, b: Build, w: number, d: number): string | null {
  const { land } = village;
  if (w <= b.w && d <= b.d) return null;
  for (let x = b.x; x < b.x + w; x++) for (let z = b.z; z < b.z + d; z++) {
    if (x < b.x + b.w && z < b.z + b.d) continue;
    const f = land.plantAt.get(x + land.S * z), g = land.ground(x, z);
    if (land.siteAt.has(x + land.S * z) || g < 0 || Math.abs(g - b.y) > 3 || (f && !(f.id in land.changes.gone))) return x >= b.x + b.w ? "to the east" : "to the south";
  }
  Object.assign(b, { w, d });
  land.addSite(b);
  village.play("site", null, plot(b));
  village.changed();
  return null;
}
/** Puts a design that has been tried out in place. */
function commit(village: Village, v: Villager, b: Build, trial: blocks.Yard, hand: Record<string, number>, goods: Record<string, number>) {
  const rules = village.island.blocks;
  v.blocks = hand;
  v.inventory = goods;
  const before = b.blocks, new_: Cells = Object.entries(trial.blocks).filter(([at, x]) => before[at] !== x), gone = Object.keys(before).filter((at) => !trial.blocks[at]);
  b.blocks = trial.blocks;
  b.memory = trial.memory;
  for (const [at, x] of new_) if (rules.kinds[x.k]?.part === "crop") b.picked[at] = village.state.day;
  for (const at of gone) delete b.picked[at];
  if (!b.builders.includes(v.id)) b.builders.push(v.id);
  settle(village, b, v.id, new_, gone);
  village.count(v, "blocks", new_.length);
  return { new_, gone };
}
/** Changes a build in small steps, for someone who places blocks by hand. Returns what went wrong, or an empty string. */
export function changeBlocks(village: Village, v: Villager, b: Build, command: string): string {
  const hand = { ...(v.blocks ?? {}) }, goods = { ...v.inventory }, trial: blocks.Yard = { ...b, blocks: { ...b.blocks }, memory: { ...b.memory } };
  const r = blocks.build(trial, village.island.blocks, command, hand, goods);
  if (r.problems.length) return r.problems[0]!;
  if (!total(r.placed) && !total(r.removed)) return "There is nothing there to take away.";
  commit(village, v, b, trial, hand, goods);
  if (!Object.keys(b.blocks).length) removeBuild(village, b);
  return "";
}
/** Marks out a plot around a spot, as large as the free and fairly level ground allows. A plot next to a build of the same person grows instead. */
export function stake(village: Village, v: Villager, [x, y, z]: Spot, name: string): Build | string {
  const { land, state, island } = village, most = PLOT;
  for (const b of state.builds) {
    if (b.type || b.landmark || boxGap(b, x, z) !== 1 || x < b.x || z < b.z || Math.abs(y - b.y) > 2) continue;
    const w = Math.max(b.w, x - b.x + 1), d = Math.max(b.d, z - b.z + 1);
    if (w <= island.blocks.size[0]! && d <= island.blocks.size[2]! && !grow(village, b, w, d)) return b;
  }
  const level = land.ground(x, z);
  if (level < 0 || Math.abs(level - y) > 1) return "Start on the ground.";
  const free = (i: number, j: number) => {
    const g = land.ground(i, j), f = land.plantAt.get(i + land.S * j);
    return g >= 0 && Math.abs(g - level) <= 1 && !land.siteAt.has(i + land.S * j) && !(f && !(f.id in land.changes.gone)) && !island.places.some((p) => Math.abs(p.x - i) < 4 && Math.abs(p.z - j) < 4);
  };
  if (!free(x, z)) return "There is no room to build there.";
  let [x0, x1, z0, z1] = [x, x, z, z];
  const column = (i: number) => { for (let j = z0; j <= z1; j++) if (!free(i, j)) return false; return true; }, row = (j: number) => { for (let i = x0; i <= x1; i++) if (!free(i, j)) return false; return true; };
  for (let k = 0; k < most; k++) {
    if (x1 - x0 + 1 < most && column(x0 - 1)) x0--;
    if (x1 - x0 + 1 < most && column(x1 + 1)) x1++;
    if (z1 - z0 + 1 < most && row(z0 - 1)) z0--;
    if (z1 - z0 + 1 < most && row(z1 + 1)) z1++;
  }
  const b = begin(village, { name: uniqueName(village, name || `${v.name}'s build`), by: v.id, x: x0, y: level, z: z0, w: x1 - x0 + 1, d: z1 - z0 + 1 });
  village.emit({ kind: "build", actor: v.id, place: v.place, text: `began to build "${b.name}"`, data: { build: b.id } });
  for (const o of village.near(v)) if (o !== v) village.remember(o, `${v.name} began to build "${b.name}" ${village.whereIs(b)}.`);
  return b;
}
export function removeBuild(village: Village, b: Build) {
  village.state.builds.splice(village.state.builds.indexOf(b), 1);
  village.land.removeSite(b);
  for (const v of village.everyone) if (v.home === b.id) v.home = undefined;
  village.play("unsite", null, b.id);
  village.changed();
  village.makeRoom();
}
