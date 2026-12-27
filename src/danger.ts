import { closedRooms, working } from "./blocks.ts";
import { clamp, listItems, type Move, type Option, type Village, type Villager } from "./world.ts";

/** Night creatures, health, gear and death. Only used in worlds with dangerous nights. */
export interface CreatureKind { shape: string; color: string; health: number; damage: number; often: number; fromDay?: number; fearsLight?: boolean; drops: Record<string, number>; about: string }
export interface Gear {
  slot: "weapon" | "armor" | "shield" | "clothes" | "hat" | "medicine";
  needs: Record<string, number>;
  /** On average it breaks after this many uses. */
  uses: number;
  damage?: number; guard?: number; warm?: number; heals?: number;
  /** Share of the harm that still reaches someone who fights from a distance. */
  cover?: number;
}
export interface DangerRules {
  nightRounds: number; quietNights: number; creaturesPerAdult: number; creaturesPerDay: number; mostCreatures: number;
  cold: number; morningHealth: number; bareHands: number; roomCells: number;
  creatures: Record<string, CreatureKind>;
  materials: Record<string, { food?: number }>;
  gear: Record<string, Gear>;
}
export interface Creature { id: number; kind: string; place: string; health: number }
export interface Grave { id: string; name: string; color: string; model: string; place: string; day: number; cause: string; identity: string; stats: Record<string, number>; parents?: string[] }

type Does = (kind: string, text: string, data?: Record<string, unknown>) => void;
const CHILL_FLOOR = 10; // cold weakens, but does not kill
const a = (word: string) => `${/^[aeiou]/.test(word) ? "an" : "a"} ${word}`;
const pick = <T>(village: Village, xs: T[]): T => xs[Math.floor(village.random() * xs.length)]!;

/** The best thing someone carries for a slot. */
function best(village: Village, v: Villager, slot: Gear["slot"], by: "damage" | "guard" | "warm" | "heals"): [string, Gear] | null {
  return Object.entries(village.island.danger.gear).filter(([k, g]) => g.slot === slot && v.inventory[k]).sort((x, y) => (y[1][by] ?? 0) - (x[1][by] ?? 0))[0] ?? null;
}
function wearOut(village: Village, v: Villager, item: [string, Gear] | null) {
  if (!item || village.random() >= 1 / item[1].uses) return;
  village.take(v, item[0], 1);
  village.remember(v, `My ${item[0]} wore out.`);
}

export function shelterRoom(village: Village, place: string): number {
  const { state, island } = village, yard = village.yard(place);
  const ready = state.buildings.filter((b) => b.done && b.place === place).reduce((n, b) => n + (island.buildings[b.type]?.shelters ?? 0), 0);
  const rooms = yard ? closedRooms(yard, island.blocks, island.danger.roomCells) : [];
  return ready + rooms.reduce((n, cells) => n + Math.floor(cells / island.danger.roomCells), 0);
}
const roomLeft = (village: Village, place: string) => shelterRoom(village, place) - village.at(place).filter((v) => v.sheltered && !v.child).length;
const hasBuilding = (village: Village, place: string, what: "light" | "warm") => village.state.buildings.some((b) => b.done && b.place === place && village.island.buildings[b.type]?.[what]);
export function isLit(village: Village, place: string): boolean {
  const yard = village.yard(place);
  return hasBuilding(village, place, "light") || (!!yard && working(yard, village.island.blocks, "lamp").count > 0);
}
function isWarm(village: Village, place: string): boolean {
  const yard = village.yard(place);
  return hasBuilding(village, place, "warm") || (!!yard && working(yard, village.island.blocks, "heat").count > 0);
}
/** Children stay hidden, so nothing finds them. */
const exposed = (village: Village, place: string) => village.at(place).filter((v) => !v.child && !v.sheltered);
const creaturesAt = (village: Village, place: string) => village.state.creatures.filter((c) => c.place === place);

export function options(village: Village, v: Villager): Option[] {
  const { danger } = village.island, out: Option[] = [];
  const add = (action: string, hint: string, targets: string[] = []) => out.push({ action, targets, hint });
  if (!v.child) {
    const foes = creaturesAt(village, v.place).map((c) => `${c.kind} ${c.id}`);
    const people = village.config.fighting ? village.at(v.place).filter((o) => o !== v && !o.child && !o.sheltered).map((o) => o.name) : [];
    if (foes.length + people.length) add("attack", `strike with ${best(village, v, "weapon", "damage")?.[0] ?? "your bare hands"}`, [...foes, ...people]);
    if (roomLeft(village, v.place) + (v.sheltered ? 1 : 0) > 0) add("shelter", "go inside and close the door until your next turn; you rest, and nothing can reach you");
  }
  const makeable = v.energy >= 10 ? Object.entries(danger.gear).filter(([, g]) => Object.entries(g.needs).every(([m, n]) => (v.inventory[m] ?? 0) >= n)).map(([k]) => k) : [];
  if (makeable.length) add("craft", "make something to use, wear or give away", makeable);
  const hurt = village.at(v.place).filter((o) => o.health < 100);
  if (best(village, v, "medicine", "heals") && hurt.length) add("heal", "put a bandage on yourself or someone here", hurt.map((o) => o.name));
  return out;
}

export function perform(village: Village, v: Villager, option: Option, m: Move, does: Does): string {
  const { danger } = village.island, target = String(m.target ?? "").trim().toLowerCase(), here = village.place(v.place);
  const person = () => village.at(v.place).find((o) => o.name.toLowerCase() === target);
  switch (option.action) {
    case "craft": {
      const k = option.targets.find((x) => x === target) ?? option.targets.find((x) => new RegExp(`\\b${x}\\b`, "i").test(`${target} ${m.text}`));
      if (!k) return `I wanted to make "${target}", but could not.`;
      for (const [need, n] of Object.entries(danger.gear[k]!.needs)) village.take(v, need, n);
      v.inventory[k] = (v.inventory[k] ?? 0) + 1;
      v.energy = clamp(v.energy - 10, 0, 100);
      village.count(v, "crafted");
      does("craft", `made ${/s$|mail$/.test(k) ? k : a(k)}`);
      return `I made ${/s$|mail$/.test(k) ? k : a(k)}.`;
    }
    case "shelter":
      v.sheltered = true;
      v.energy = clamp(v.energy + 20, 0, 100);
      does("shelter", `took shelter at the ${here.name}`);
      return `I took shelter at the ${here.name}.`;
    case "heal": {
      const o = person() ?? v, item = best(village, v, "medicine", "heals")!;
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
  const { danger } = village.island, weapon = best(village, v, "weapon", "damage"), here = village.place(v.place);
  const force = Math.round((weapon?.[1].damage ?? danger.bareHands) * (0.75 + village.random() * 0.5));
  const how = weapon ? ` with ${a(weapon[0])}` : "";
  const other = village.config.fighting ? village.at(v.place).find((o) => o !== v && !o.child && !o.sheltered && o.name.toLowerCase() === target) : undefined;
  v.cover = weapon?.[1].cover;
  v.energy = clamp(v.energy - 5, 0, 100);
  if (other) {
    wearOut(village, v, weapon);
    village.count(v, "attacks");
    does("fight", `attacked ${other.name}${how}`, { to: other.id });
    for (const o of village.at(v.place)) if (o !== v && o !== other) village.remember(o, `I saw ${v.name} attack ${other.name}${how}.`);
    const harm = hurt(village, other, force, `${v.name}${how}`, `attacked by ${v.name}`);
    return `I attacked ${other.name}${how}. ${harm.dead ? `${other.name} died.` : `It cost them ${harm.lost} health.`}`;
  }
  const foes = creaturesAt(village, v.place);
  const c = foes.find((x) => target.includes(String(x.id))) ?? foes.find((x) => target.includes(x.kind)) ?? (target ? undefined : foes[0]);
  if (!c) return `I wanted to attack "${target}", but could not.`;
  wearOut(village, v, weapon);
  c.health -= force;
  if (c.health > 0) {
    does("fight", `hit the ${c.kind}${how}`);
    return `I hit the ${c.kind}${how}. It is still standing.`;
  }
  village.state.creatures = village.state.creatures.filter((x) => x !== c);
  const drops = danger.creatures[c.kind]!.drops;
  for (const [k, n] of Object.entries(drops)) {
    const n2 = Math.min(n, Math.max(0, village.island.carryLimit - village.carried(v)));
    if (n2) v.inventory[k] = (v.inventory[k] ?? 0) + n2;
    if (n > n2) village.drop(v.place, { [k]: n - n2 });
  }
  village.count(v, "defeated");
  does("fight", `defeated the ${c.kind}${how} and got ${listItems(drops)}`);
  for (const o of village.at(v.place)) if (o !== v) village.remember(o, `${v.name} defeated the ${c.kind} at the ${here.name}.`);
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
  die(village, v, cause);
  return { lost, dead: true };
}

/** Death is final. What they carried stays where they fell. */
export function die(village: Village, v: Villager, cause: string) {
  const s = village.state, i = s.villagers.indexOf(v), place = village.place(v.place).name;
  s.villagers.splice(i, 1);
  if (i < s.next) s.next--;
  village.drop(v.place, v.inventory);
  s.graves.push({ id: v.id, name: v.name, color: v.color, model: v.model, place: v.place, day: s.day, cause, identity: v.mind.identity, stats: v.stats, ...(v.parents ? { parents: v.parents } : {}) });
  s.families = s.families.filter((f) => f.agreed || !f.parents.includes(v.id));
  const text = `${v.name} died at the ${place} on day ${s.day}, ${cause}.`;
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
    const kind = pick(village, kinds), k = danger.creatures[kind]!;
    const open = village.island.places.filter((p) => !k.fearsLight || !isLit(village, p.id));
    if (open.length) s.creatures.push({ id: ++s.seq, kind, place: pick(village, open).id, health: k.health });
  }
  const where = [...new Set(s.creatures.map((c) => village.place(c.place).name))].join(", ");
  const text = `It gets dark. Creatures are about${where ? ` near the ${where}` : ""}.`;
  village.emit({ kind: "nightfall", actor: null, place: null, text });
  for (const v of s.villagers) village.remember(v, text);
}

/** The creatures' own turn, after every villager has had theirs. */
export function prowl(village: Village) {
  const s = village.state, { danger, places } = village.island;
  for (const c of [...s.creatures]) {
    const kind = danger.creatures[c.kind]!, welcome = (p: string) => !kind.fearsLight || !isLit(village, p);
    const prey = welcome(c.place) ? exposed(village, c.place) : [];
    if (prey.length) {
      const v = pick(village, prey), force = Math.round(kind.damage * (0.7 + village.random() * 0.6));
      const before = v.health;
      village.emit({ kind: "creature", actor: null, place: c.place, text: `${a(c.kind).replace(/^a/, "A")} attacked ${v.name} at the ${village.place(c.place).name}.`, data: { creature: c.id, to: v.id } });
      hurt(village, v, force, a(c.kind), `killed by ${a(c.kind)}`);
      for (const o of village.at(c.place)) if (o !== v && before > 0) village.remember(o, `${a(c.kind).replace(/^a/, "A")} attacked ${v.name}.`);
      continue;
    }
    const others = places.filter((p) => p.id !== c.place && welcome(p.id)), hunting = others.filter((p) => exposed(village, p.id).length);
    const next = hunting.length && village.random() < 0.6 ? pick(village, hunting) : !welcome(c.place) && others.length ? pick(village, others) : null;
    if (next) c.place = next.id;
  }
  for (const v of [...s.villagers]) {
    if (v.child || v.sheltered || isWarm(village, v.place)) continue;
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
  village.state.creatures = [];
  for (const v of village.state.villagers) {
    v.sheltered = false;
    v.cover = undefined;
    if (v.fullness >= 30) v.health = clamp(v.health + village.island.danger.morningHealth, 0, 100);
  }
}

const gearText = (g: Gear) => [g.damage && `damage ${g.damage}`, g.cover && "you stay at a distance and take half the harm", g.guard && `guards against ${g.guard}`, g.warm && `keeps off ${g.warm} cold`, g.heals && `heals ${g.heals}`].filter(Boolean).join(", ");
export function guide(village: Village): string {
  const { danger, buildings } = village.island, { config } = village;
  const homes = Object.entries(buildings).filter(([, b]) => b.shelters).map(([k, b]) => `${k} for ${b.shelters}`).join(", ");
  const lights = Object.entries(buildings).filter(([, b]) => b.light).map(([k]) => k), ready = config.building !== "blocks", blocks = village.hasBlocks;
  return `Nights are dangerous
- After dark there are ${danger.nightRounds} more turns, and from night ${danger.quietNights + 1} creatures roam the island until dawn: ${Object.entries(danger.creatures).map(([k, c]) => `${k} (health ${c.health}, damage about ${c.damage}, leaves ${listItems(c.drops)}; ${c.about})`).join(", ")}.
- You have health from 0 to 100. At 0 you die, and death is final. Each morning you regain ${danger.morningHealth} if your fullness is at least 30.
- To be safe, take shelter: ${[ready && `in a finished building (${homes})`, blocks && `in a closed room made of blocks with a roof, a door in its wall and one person for every ${danger.roomCells} empty cells; a door stands open while it has power`].filter(Boolean).join(", or ")}.
- Zombies avoid places with ${[ready && `a finished ${lights.join(" or ")}`, blocks && "a lit lamp"].filter(Boolean).join(" or ")}. Staying in the open at night costs ${danger.cold} health a turn from cold, unless you wear something warm or are by ${[ready && "a campfire", blocks && "a heater with power"].filter(Boolean).join(" or ")}.
- Things you can craft anywhere: ${Object.entries(danger.gear).map(([k, g]) => `${k} (${listItems(g.needs)}; ${gearText(g)})`).join(", ")}. You always use the best of what you carry, and everything wears out in time.
${config.fighting ? "- Villagers are able to attack each other. The others will see it and remember." : "- Weapons only work on creatures, never on villagers."}`;
}

/** What someone can sense of the night around them. */
export function senses(village: Village, v: Villager): string {
  const { state } = village, foes = creaturesAt(village, v.place), room = roomLeft(village, v.place) + (v.sheltered ? 1 : 0);
  const heard = [...new Set(state.creatures.filter((c) => c.place !== v.place).map((c) => village.place(c.place).name))];
  return [
    `Health ${v.health}/100. ${v.child ? "You are a child: you stay hidden at night and nothing can find you." : `Shelter here: ${room > 0 ? `room for ${room} more` : "none"}.${isLit(village, v.place) ? " This place is lit." : ""}`}`,
    foes.length ? `Creatures here: ${foes.map((c) => `${c.kind} ${c.id} (health ${c.health})`).join(", ")}.` : "",
    heard.length ? `You hear creatures near the ${heard.join(", ")}.` : "",
  ].filter(Boolean).join("\n");
}
