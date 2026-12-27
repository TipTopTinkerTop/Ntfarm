import type { Spot } from "../public/land.js";
import { partsAt, powered } from "./blocks.ts";
import { boxGap, cellOf, roomAt } from "./builds.ts";
import { knockOut } from "./guests.ts";
import { a, best, wearOut, type Does } from "./gear.ts";
import { enter, isWarm, lieDown, refuge } from "./homes.ts";
import { clamp, listItems, type Move, type Option, type Village, type Villager } from "./world.ts";

/** Night creatures, health, gear and death. Only used in worlds with dangerous nights. */
export interface CreatureKind { shape: string; color: string; health: number; damage: number; often: number; fromDay?: number; fearsLight?: boolean; drops: Record<string, number>; about: string }
export interface DangerRules {
  nightRounds: number; quietNights: number; creaturesPerAdult: number; creaturesPerDay: number; mostCreatures: number;
  cold: number; morningHealth: number; bareHands: number;
  /** Distances in blocks: how far light and warmth reach, how far creatures sense people, and how far they get in a round. */
  lightReach: number; warmReach: number; sees: number; strides: number;
  /** How often a creature that gets to someone hurts them that round. */
  meetChance: number;
  creatures: Record<string, CreatureKind>;
  materials: Record<string, { food?: number }>;
}
export interface Creature { id: number; kind: string; x: number; y: number; z: number; place: string; health: number }
export interface Grave { id: string; name: string; color: string; model: string; x: number; y: number; z: number; place: string; day: number; cause: string; identity: string; stats: Record<string, number>; parents?: string[] }

const CHILL_FLOOR = 10; // cold weakens, but does not kill
const pick = <T>(village: Village, xs: T[]): T => xs[Math.floor(village.random() * xs.length)]!;

/** Light keeps some creatures away: torches, fires and stoves always, lamps while they have power. */
export function isLit(village: Village, p: { x: number; z: number }): boolean {
  const { blocks, danger } = village.island;
  return village.state.builds.some((b) => boxGap(b, p.x, p.z) <= danger.lightReach && [...partsAt(b, blocks, "torch"), ...partsAt(b, blocks, "stove"), ...powered(b, blocks, "lamp")]
    .some((at) => { const [x, , z] = cellOf(b, at); return Math.hypot(x - p.x, z - p.z) <= danger.lightReach; }));
}
/** Children stay hidden, so nothing finds them. A closed room keeps everything out. */
const safe = (village: Village, v: Villager) => !!v.child || !!v.sheltered || !!roomAt(village, v);
const creaturesNear = (village: Village, v: { x: number; z: number }) => village.state.creatures.filter((c) => Math.hypot(c.x - v.x, c.z - v.z) <= village.island.hearing);
/** People someone could strike: those outside when they are outside, or in the same room. */
const strikable = (village: Village, v: Villager) => village.config.fighting ? village.near(v).filter((o) => o !== v && !o.child && !o.sheltered && roomAt(village, o)?.room === roomAt(village, v)?.room) : [];

export function options(village: Village, v: Villager): Option[] {
  const out: Option[] = [], add = (action: string, hint: string, targets: string[] = []) => out.push({ action, targets, hint });
  if (!v.child) {
    const foes = roomAt(village, v) ? [] : creaturesNear(village, v).map((c) => `${c.kind} ${c.id}`), people = strikable(village, v).map((o) => o.name);
    if (foes.length + people.length) add("attack", `strike with ${best(village, v, "weapon", "damage")?.[0] ?? "your bare hands"}`, [...foes, ...people]);
    const to = refuge(village, v);
    if (to) add("shelter", `${roomAt(village, v) ? "stay inside" : "run into"} "${to.name}" and keep the door closed; you rest, and nothing can reach you`);
  }
  const hurt = village.near(v).filter((o) => o.health < 100);
  if (best(village, v, "medicine", "heals") && hurt.length) add("heal", "put a bandage on yourself or someone here", hurt.map((o) => o.name));
  return out;
}

export function perform(village: Village, v: Villager, option: Option, m: Move, does: Does): string {
  const target = String(m.target ?? "").trim().toLowerCase();
  const person = () => village.near(v).find((o) => o.name.toLowerCase() === target);
  switch (option.action) {
    case "shelter": {
      const to = refuge(village, v)!;
      if (!(to.id === v.home ? lieDown(village, v, to) : enter(village, v, to))) return `I ran for "${to.name}", but could not get in.`;
      v.energy = clamp(v.energy + 20, 0, 100);
      does("shelter", `took shelter in "${to.name}"`);
      return `I took shelter in "${to.name}".`;
    }
    case "heal": {
      const o = person() ?? v, item = best(village, v, "medicine", "heals")!;
      if (o !== v) village.walkUpTo(v, o);
      village.play("do", v.id, "use");
      village.take(v, item[0], 1);
      o.health = clamp(o.health + item[1].heals!, 0, 100);
      village.count(v, "healed");
      does("heal", `put a bandage on ${o === v ? "their own wounds" : o.name}`);
      if (o !== v) village.remember(o, `${v.name} bandaged my wounds.`);
      return `I bandaged ${o === v ? "my own wounds" : `${o.name}'s wounds`}.`;
    }
    default: return attack(village, v, target, does);
  }
}

function attack(village: Village, v: Villager, target: string, does: Does): string {
  const { danger } = village.island, weapon = best(village, v, "weapon", "damage");
  const force = Math.round((weapon?.[1].damage ?? danger.bareHands) * (0.75 + village.random() * 0.5));
  const how = weapon ? ` with ${a(weapon[0])}` : "";
  const other = strikable(village, v).find((o) => o.name.toLowerCase() === target);
  /** Archers keep their distance. */
  const close = (p: { x: number; y: number; z: number }, id: string) => { if (!weapon?.[1].cover) village.walkUpTo(v, p, 2); village.play("hit", v.id, id, weapon?.[1].cover ? "far" : "near"); };
  v.cover = weapon?.[1].cover;
  v.energy = clamp(v.energy - 5, 0, 100);
  if (other) {
    close(other, other.id);
    wearOut(village, v, weapon);
    village.count(v, "attacks");
    does("fight", `attacked ${other.name}${how}`, { to: other.id });
    for (const o of village.near(v)) if (o !== v && o !== other) village.remember(o, `I saw ${v.name} attack ${other.name}${how}.`);
    const harm = hurt(village, other, force, `${v.name}${how}`, `attacked by ${v.name}`);
    return `I attacked ${other.name}${how}. ${harm.dead ? `${other.name} died.` : `It cost them ${harm.lost} health.`}`;
  }
  const foes = creaturesNear(village, v);
  const c = foes.find((x) => target.includes(String(x.id))) ?? foes.find((x) => target.includes(x.kind)) ?? (target ? undefined : foes[0]);
  if (!c) return `I wanted to attack "${target}", but could not.`;
  close(c, `c${c.id}`);
  wearOut(village, v, weapon);
  c.health -= force;
  if (c.health > 0) {
    does("fight", `hit the ${c.kind}${how}`);
    return `I hit the ${c.kind}${how}. It is still standing.`;
  }
  village.state.creatures = village.state.creatures.filter((x) => x !== c);
  village.play("fall", `c${c.id}`);
  const drops = danger.creatures[c.kind]!.drops;
  for (const [k, n] of Object.entries(drops)) {
    const n2 = Math.min(n, Math.max(0, village.island.carryLimit - village.carried(v)));
    if (n2) v.inventory[k] = (v.inventory[k] ?? 0) + n2;
    if (n > n2) village.drop(c, { [k]: n - n2 });
  }
  village.count(v, "defeated");
  does("fight", `defeated the ${c.kind}${how} and got ${listItems(drops)}`);
  for (const o of village.near(v)) if (o !== v) village.remember(o, `${v.name} defeated the ${c.kind}.`);
  return `I defeated the ${c.kind}${how} and got ${listItems(drops)}.`;
}

function hurt(village: Village, v: Villager, force: number, by: string, cause: string): { lost: number; dead: boolean } {
  const armor = best(village, v, "armor", "guard"), shield = best(village, v, "shield", "guard");
  const lost = Math.max(2, Math.round((force - (armor?.[1].guard ?? 0) - (shield?.[1].guard ?? 0)) * (v.cover ?? 1)));
  v.health = clamp(v.health - lost, 0, 100);
  wearOut(village, v, armor);
  wearOut(village, v, shield);
  village.remember(v, `I was hurt by ${by} and lost ${lost} health. I have ${v.health} left.`);
  if (v.health > 0) return { lost, dead: false };
  if (v.human) knockOut(village, v); else die(village, v, cause);
  return { lost, dead: true };
}

/** Death is final. What they carried stays where they fell. */
export function die(village: Village, v: Villager, cause: string) {
  const s = village.state, i = s.villagers.indexOf(v), where = village.whereIs(v);
  s.villagers.splice(i, 1);
  if (i < s.next) s.next--;
  village.drop(v, v.inventory);
  village.play("fall", v.id);
  s.graves.push({ id: v.id, name: v.name, color: v.color, model: v.model, x: v.x, y: v.y, z: v.z, place: v.place, day: s.day, cause, identity: v.mind.identity, stats: v.stats, ...(v.parents ? { parents: v.parents } : {}) });
  s.families = s.families.filter((f) => f.agreed || !f.parents.includes(v.id));
  const text = `${v.name} died ${where} on day ${s.day}, ${cause}.`;
  village.emit({ kind: "death", actor: null, place: v.place, text, data: { villager: v.id } });
  for (const o of s.villagers) village.remember(o, text);
  if (!s.villagers.length && !s.away.length) village.emit({ kind: "end", actor: null, place: null, text: `Nobody is left. The story of ${village.config.villageName} ends here.` });
}

export function nightfall(village: Village) {
  const s = village.state, { danger } = village.island;
  const adults = s.villagers.filter((v) => !v.child).length;
  if (s.day <= danger.quietNights || !adults) {
    village.emit({ kind: "nightfall", actor: null, place: null, text: "It gets dark. The night is quiet." });
    return;
  }
  const kinds = Object.entries(danger.creatures).filter(([, k]) => (k.fromDay ?? 1) <= s.day).flatMap(([name, k]) => Array<string>(k.often).fill(name));
  const n = clamp(Math.round(adults * danger.creaturesPerAdult + s.day * danger.creaturesPerDay), 1, danger.mostCreatures);
  for (let i = 0; i < n; i++) {
    const kind = pick(village, kinds), k = danger.creatures[kind]!, at = lair(village, !!k.fearsLight);
    if (at) s.creatures.push({ id: ++s.seq, kind, x: at[0], y: at[1], z: at[2], place: village.nearest({ x: at[0], z: at[2] }).id, health: k.health });
  }
  const where = [...new Set(s.creatures.map((c) => village.place(c.place).name))].join(", ");
  const text = `It gets dark. Creatures are about${where ? ` near the ${where}` : ""}.`;
  village.emit({ kind: "nightfall", actor: null, place: null, text });
  for (const v of s.villagers) village.remember(v, text);
}

/** Somewhere in the dark, out of sight but not out of reach of someone. */
function lair(village: Village, dark: boolean): Spot | null {
  const { land, state } = village;
  for (let tries = 0; tries < 80; tries++) {
    const v = pick(village, village.people), turn = (village.random() + tries * 0.618) * Math.PI * 2, far = 26 + village.random() * 34;
    const x = Math.round(v.x + Math.cos(turn) * far), z = Math.round(v.z + Math.sin(turn) * far), y = land.ground(x, z);
    if (y > 0 && !land.siteAt.has(x + land.S * z) && !village.people.some((o) => Math.hypot(o.x - x, o.z - z) < 20) && !(dark && isLit(village, { x, z }))) return [x, y, z];
  }
  return null;
}

/** The creatures' own turn, after every villager has had theirs. They walk, and only reach those they can get to. */
export function prowl(village: Village) {
  const s = village.state, { danger } = village.island, { land } = village;
  for (const c of [...s.creatures]) {
    const kind = danger.creatures[c.kind]!, prey = village.people.filter((v) => !safe(village, v) && !(kind.fearsLight && isLit(village, v)));
    const free = (x: number, y: number, z: number) => !s.creatures.some((o) => o !== c && o.x === x && o.y === y && o.z === z);
    const beside = (x: number, y: number, z: number) => prey.find((v) => Math.abs(v.x - x) + Math.abs(v.z - z) === 1 && Math.abs(v.y - y) <= 1);
    let way = prey.length ? land.route([c.x, c.y, c.z], (x, y, z) => !!beside(x, y, z) && free(x, y, z), null, { max: danger.sees, person: false }) : null;
    if (!way) {
      const turn = village.random() * Math.PI * 2, to = { x: Math.round(c.x + Math.cos(turn) * 14), z: Math.round(c.z + Math.sin(turn) * 14) };
      way = land.route([c.x, c.y, c.z], (x, y, z) => Math.abs(x - to.x) + Math.abs(z - to.z) <= 3 && free(x, y, z) && !(kind.fearsLight && isLit(village, { x, z })), to, { max: 40, person: false });
    }
    if (!way) continue;
    way = way.slice(0, danger.strides + 1);
    if (way.length > 1) village.play("walk", `c${c.id}`, way.flat());
    [c.x, c.y, c.z] = way.at(-1)!;
    c.place = village.nearest(c).id;
    const v = beside(c.x, c.y, c.z);
    if (!v || village.random() >= danger.meetChance) continue;
    const force = Math.round(kind.damage * (0.7 + village.random() * 0.6)), who = `${a(c.kind).replace(/^a/, "A")} attacked ${v.name}`;
    village.play("hit", `c${c.id}`, v.id, "near");
    village.emit({ kind: "creature", actor: null, place: c.place, text: `${who} ${village.whereIs(v)}.`, data: { creature: c.id, to: v.id } });
    for (const o of village.near(v)) if (o !== v) village.remember(o, `${who}.`);
    hurt(village, v, force, a(c.kind), `killed by ${a(c.kind)}`);
  }
  for (const v of village.people) {
    if (safe(village, v) || isWarm(village, v)) continue;
    const worn = [best(village, v, "clothes", "warm"), best(village, v, "hat", "warm")];
    const chill = Math.max(0, danger.cold - worn.reduce((n, w) => n + (w?.[1].warm ?? 0), 0));
    for (const w of worn) wearOut(village, v, w);
    if (chill && v.health > CHILL_FLOOR) {
      v.health = Math.max(CHILL_FLOOR, v.health - chill);
      village.remember(v, `I was cold in the open and lost ${chill} health.`);
    }
  }
}

export function dawn(village: Village) {
  for (const c of village.state.creatures) village.play("leave", `c${c.id}`);
  village.state.creatures = [];
  for (const v of village.people) {
    v.sheltered = false;
    v.cover = undefined;
    if (v.fullness >= 30) v.health = clamp(v.health + village.island.danger.morningHealth, 0, 100);
  }
}

export function guide(village: Village): string {
  const { danger, blocks } = village.island, { config } = village;
  return `Nights are dangerous
- After dark there are ${danger.nightRounds} more turns, and from night ${danger.quietNights + 1} creatures roam the island until dawn, walking towards anyone outside: ${Object.entries(danger.creatures).map(([k, c]) => `${k} (health ${c.health}, damage about ${c.damage}, leaves ${listItems(c.drops)}; ${c.about})`).join(", ")}.
- You have health from 0 to 100. At 0 you die, and death is final. Each morning you regain ${danger.morningHealth} if your fullness is at least 30.
- You are safe inside a closed room: walls, a roof and a door, with ${blocks.roomCells} empty cells for each person${village.hasBlocks ? "; a door with power stands open and lets everything in" : ""}. ${config.building === "blocks" ? "" : "A hut, workshop, library, hall or tower has one. "}The radio hut at the Lookout does too.
- Zombies stay out of the light of torches, fires, stoves and lit lamps (${danger.lightReach} blocks). Staying in the open at night costs ${danger.cold} health a turn from cold, unless you wear something warm or stand by a fire, a stove or the Warm Springs.
${config.fighting ? "- Villagers are able to attack each other. The others will see it and remember." : "- Weapons only work on creatures, never on villagers."}`;
}

/** What someone can sense of the night around them. */
export function senses(village: Village, v: Villager): string {
  const { state } = village, foes = creaturesNear(village, v), room = roomAt(village, v), to = refuge(village, v);
  const heard = state.creatures.filter((c) => !foes.includes(c)).map((c) => ({ c, far: Math.round(Math.hypot(c.x - v.x, c.z - v.z)) })).sort((x, y) => x.far - y.far).slice(0, 4);
  return [
    `Health ${v.health}/100. ${v.child ? "You are a child: you stay hidden at night and nothing can find you." : room ? "You are inside a closed room, where nothing can reach you." : `You are outside. ${to ? `The nearest shelter is "${to.name}".` : "There is no shelter close by."}`}`,
    foes.length ? `Creatures here: ${foes.map((c) => `${c.kind} ${c.id} (health ${c.health})`).join(", ")}.` : "",
    heard.length ? `You hear ${heard.map((x) => `a ${x.c.kind} ${x.far} steps away`).join(", ")}.` : "",
  ].filter(Boolean).join("\n");
}
