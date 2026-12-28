import * as blocks from "./blocks.ts";
import { boxGap, cellOf, freeBeds, inside, residents, roomAt, rooms, type Build } from "./builds.ts";
import type { Does } from "./gear.ts";
import { clamp, type Option, type Step, type Village, type Villager } from "./world.ts";

/** Life indoors: rooms, beds, cooking and warmth. */
export const homeOf = (village: Village, v: Villager) => village.state.builds.find((b) => b.id === v.home);
const roomLeft = (village: Village, b: Build, v: Villager) => rooms(village, b).reduce((n, r) => n + r.holds, 0) - inside(village, b).filter((o) => o !== v && !o.child).length;

/** Walks in through the door. Returns false when there is no closed room, or no way in. */
export function enter(village: Village, v: Villager, b: Build): boolean {
  const cells = rooms(village, b);
  if (!cells.length) return false;
  return village.walk(v, (x, y, z) => cells.some((r) => r.cells.has(`${x - b.x},${y - b.y},${z - b.z}`)), { x: b.x + b.w / 2, z: b.z + b.d / 2 });
}
/** Every build with a closed room that has space for one more. */
export const withRoom = (village: Village, v: Villager) => village.state.builds.filter((b) => roomLeft(village, b, v) > 0);
/** A closed room to wait out the night in, their own home first. */
export function refuge(village: Village, v: Villager): Build | null {
  const now = roomAt(village, v)?.build;
  if (now) return now;
  const reach = village.island.reach, all = village.state.builds.filter((b) => boxGap(b, v.x, v.z) <= reach && roomLeft(village, b, v) > 0);
  return all.sort((a, b) => Number(b.id === v.home) - Number(a.id === v.home) || boxGap(a, v.x, v.z) - boxGap(b, v.x, v.z))[0] ?? null;
}

const stoves = (village: Village, v: Villager) => village.nearBuilds(v).flatMap((b) => blocks.partsAt(b, village.island.blocks, "stove").map((at) => village.spotOf(b, at)));
/** Somewhere warm to stand: by a stove, a fire, a heater with power, or the springs. */
export function isWarm(village: Village, v: { x: number; z: number }): boolean {
  const { island } = village, near = (x: number, z: number, r: number) => Math.hypot(x - v.x, z - v.z) <= r;
  return island.places.some((p) => p.has?.includes("warm") && near(p.x, p.z, 14)) || village.nearBuilds(v).some((b) =>
    [...blocks.partsAt(b, island.blocks, "stove"), ...blocks.powered(b, island.blocks, "heat")].some((at) => { const [x, , z] = cellOf(b, at); return near(x, z, island.danger.warmReach); }));
}
/** A bed someone may use: their own, or one nobody has claimed. */
function bedFor(village: Village, v: Villager): Build | null {
  const home = homeOf(village, v), reach = village.island.reach;
  if (home && boxGap(home, v.x, v.z) <= reach) return home;
  return village.state.builds.filter((b) => boxGap(b, v.x, v.z) <= reach && freeBeds(village, b) - inside(village, b).filter((o) => o.bed && o.home !== b.id).length > 0)[0] ?? null;
}
export function lieDown(village: Village, v: Villager, b: Build): boolean {
  if (v.bed && roomAt(village, v)?.build === b) return true;
  if (!enter(village, v, b)) return false;
  const free = rooms(village, b).flatMap((r) => r.beds).map((at) => cellOf(b, at)).find((c) => !village.people.some((o) => o !== v && o.bed?.join() === c.join()));
  if (free) {
    village.walk(v, (x, y, z) => Math.abs(x - free[0]) + Math.abs(z - free[2]) <= 2 && y === free[1], null, 40);
    v.bed = free;
    village.play("sleep", v.id, free);
  }
  return true;
}
/** Those who end the day in a room with a bed wake up fully rested. */
export const sleptWell = (village: Village, v: Villager) => { const at = roomAt(village, v); return !!at?.room.beds.length && (at.build.id === v.home || !!v.bed); };

export function options(village: Village, v: Villager): Option[] {
  const out: Option[] = [], add = (action: string, hint: string, targets: string[] = []) => out.push({ action, targets, hint });
  const { meals, rest } = village.island, raw = Object.entries(meals).filter(([, x]) => v.inventory[x.from]).map(([k]) => k), bed = bedFor(village, v);
  if (raw.length && stoves(village, v).length) add("cook", `cook what you carry at the ${stoves(village, v).length > 1 ? "nearest " : ""}stove or fire here; it fills you more`, raw);
  add("rest", bed ? `sleep in a bed in "${bed.name}" (energy +${rest.bed})` : isWarm(village, v) ? `rest in the warmth here (energy +${rest.warm})` : `rest on the ground (energy +${rest.open}; a bed or a warm spot is better)`);
  const free = village.nearBuilds(v).filter((b) => b.id !== v.home && village.done(b) && freeBeds(village, b) > 0);
  if (!v.child && free.length) add("claim_home", `make a building here your home${v.home !== undefined ? " instead of the one you have" : ""}; you sleep there every night and wake up fully rested`, free.map((b) => b.name));
  return out;
}

export function perform(village: Village, v: Villager, option: Option, m: Step, does: Does): string {
  const { island } = village, target = String(m.target ?? "").trim().toLowerCase(), pick = option.targets.find((t) => t.toLowerCase() === target);
  if (option.action === "cook") {
    const meal = pick ?? option.targets.find((t) => `${target} ${m.text}`.toLowerCase().includes(island.meals[t]!.from)) ?? option.targets[0]!, { from } = island.meals[meal]!;
    const near = stoves(village, v).sort((a, b) => Math.hypot(a.x - v.x, a.z - v.z) - Math.hypot(b.x - v.x, b.z - v.z))[0]!, n = Math.min(4, v.inventory[from]!);
    village.walkUpTo(v, near, 2);
    village.labor(v, "cook", near);
    village.take(v, from, n);
    v.inventory[meal] = (v.inventory[meal] ?? 0) + n;
    v.energy = clamp(v.energy - 5, 0, 100);
    village.count(v, "cooked", n);
    does("cook", `cooked ${n} ${meal}`);
    return `I cooked ${n} ${from} into ${n} ${meal}.`;
  }
  if (option.action === "claim_home") {
    const b = village.nearBuilds(v).find((x) => x.name === (pick ?? option.targets[0]))!, before = homeOf(village, v);
    if (target && !pick && option.targets.length > 1) return `I wanted to live in "${m.target}", but it has no free bed here.`;
    enter(village, v, b);
    v.home = b.id;
    // Children follow, unless they still have a parent where they are.
    for (const c of village.state.villagers) if (c.child && c.parents?.includes(v.id) && !village.state.villagers.some((p) => p !== v && c.parents!.includes(p.id) && p.home !== undefined)) c.home = b.id;
    const others = residents(village, b).filter((o) => o !== v).map((o) => o.name);
    does("home", `moved into "${b.name}"${others.length ? `, with ${others.join(" and ")}` : ""}`, { build: b.id });
    for (const o of village.people) if (o !== v && (o.home === b.id || village.near(v).includes(o))) village.remember(o, `${v.name} moved into "${b.name}".`);
    return `I moved ${before ? `from "${before.name}" ` : ""}into "${b.name}". It is my home now.`;
  }
  const bed = (village.isEvening ? homeOf(village, v) : null) ?? bedFor(village, v), slept = !!bed && lieDown(village, v, bed), gain = slept ? island.rest.bed : isWarm(village, v) ? island.rest.warm : island.rest.open;
  if (!village.isEvening || v.human) village.labor(v, slept ? "nap" : "rest");
  v.energy = clamp(v.energy + gain + 2, 0, 100);
  does("rest", slept ? `slept in "${bed!.name}"` : "rested a while");
  return slept ? `I slept in a bed in "${bed!.name}".` : `I rested ${village.whereIs(v)}.`;
}

export function guide(village: Village): string {
  const { meals, rest } = village.island;
  return `Homes and food
- A building with a door, a roof and beds can be your home. Claim it, and you sleep there every night and start each day with full energy; without a bed you start with ${rest.morning}. Beds are for one adult each. Children live with their parents.
- Chests keep things for later. Anyone can open them.
- At a stove or fire you can cook: ${Object.entries(meals).map(([k, x]) => `${x.from} into ${k} (fills ${x.food} instead of ${village.foodValue(x.from)})`).join(", ")}.`;
}
