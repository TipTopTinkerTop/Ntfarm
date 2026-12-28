import { villagerId, type VillagerConfig } from "./config.ts";
import { enter } from "./homes.ts";
import { clean } from "./text.ts";
import { listItems, type Option, type Step, type Village, type Villager } from "./world.ts";

/** Two adults can agree to raise a child, who arrives the next morning. */
export interface FamilyRules { food: number; grownAfterDays: number; daysBetween: number; mostVillagers: number }
export interface Family { parents: [string, string]; name: string; day: number; /** Set once both agree. */ agreed?: VillagerConfig }

const OFFER_LASTS = 2; // days
const foods = (village: Village, v: Villager) => Object.keys(v.inventory).filter((k) => village.foodValue(k));
const foodOf = (village: Village, v: Villager) => foods(village, v).reduce((n, k) => n + v.inventory[k]!, 0);

function couldRaise(village: Village, v: Villager): boolean {
  const s = village.state, { family } = village.island;
  const last = Math.max(-Infinity, ...s.villagers.filter((c) => c.parents?.includes(v.id)).map((c) => c.born ?? 0));
  return !v.child && !v.human && s.day - last >= family.daysBetween && !s.families.some((f) => f.agreed && f.parents.includes(v.id));
}

export function options(village: Village, v: Villager): Option[] {
  const s = village.state, { family } = village.island;
  if (s.villagers.length + s.away.length + s.families.filter((f) => f.agreed).length >= family.mostVillagers || !couldRaise(village, v)) return [];
  const partners = village.near(v).filter((o) => o !== v && couldRaise(village, o));
  if (!partners.length) return [];
  const asked = s.families.filter((f) => !f.agreed && f.parents[1] === v.id && partners.some((p) => p.id === f.parents[0])).map((f) => `${village.nameOf(f.parents[0])} has asked you to raise ${f.name} together`);
  return [{ action: "raise_child", targets: partners.map((o) => o.name), hint: `ask another adult here to raise a child with you, or agree if they asked; it takes ${family.food} food between you; target = who, text = the child's name${asked.length ? `. ${asked.join(". ")}` : ""}` }];
}

export function perform(village: Village, v: Villager, option: Option, m: Step, does: (kind: string, text: string, data?: Record<string, unknown>) => void): string {
  const s = village.state, { family } = village.island, name = clean(m.text, 20);
  const other = village.near(v).find((o) => option.targets.includes(o.name) && o.name.toLowerCase() === clean(m.target, 40).toLowerCase());
  if (!other) return `I wanted to raise a child with "${clean(m.target, 40)}", but they are not here.`;
  const offer = s.families.find((f) => !f.agreed && f.parents[0] === other.id && f.parents[1] === v.id);
  if (!offer) {
    if (!/[\p{L}\p{N}]/u.test(name)) return "I wanted to raise a child, but had not thought of a name.";
    const taken = [...s.villagers, ...s.away, ...s.graves, ...s.guests, ...s.families.map((f) => ({ id: villagerId(f.name) }))].some((x) => x.id === villagerId(name) || ("human" in x && (x as Villager).name.toLowerCase() === name.toLowerCase()));
    if (taken) return `I wanted to name a child ${name}, but someone already has or had that name.`;
    s.families = s.families.filter((f) => f.agreed || f.parents[0] !== v.id);
    s.families.push({ parents: [v.id, other.id], name, day: s.day });
    village.stir(other, { kind: "spoken", text: `${v.name} asks you to raise a child together, called ${name}. You can agree with raise_child.`, from: v });
    village.remember(other, `${v.name} asked me to raise a child with them, called ${name}. I can agree with raise_child while we are near each other.`);
    does("family", `asked ${other.name} to raise a child together, called ${name}`, { to: other.id });
    return `I asked ${other.name} to raise a child with me, called ${name}. They can agree until day ${s.day + OFFER_LASTS}.`;
  }
  if (foodOf(village, v) + foodOf(village, other) < family.food) return `${other.name} and I need ${family.food} food between us to raise a child. We have too little.`;
  const used: Record<string, number> = {};
  for (let left = family.food; left > 0; left--) {
    const from = foodOf(village, v) >= foodOf(village, other) ? v : other, k = foods(village, from)[0]!;
    village.take(from, k, 1);
    used[k] = (used[k] ?? 0) + 1;
  }
  const model = village.random() < 0.5 ? v : other, c = village.config.villagers.find((x) => villagerId(x.name) === model.id)!;
  const { startingIdentity: _s, ...settings } = c;
  offer.agreed = { ...settings, name: offer.name, color: blend(v.color, other.color, village.random()) };
  s.families = s.families.filter((f) => f === offer || f.agreed || !f.parents.some((p) => offer.parents.includes(p)));
  does("family", `agreed to raise ${offer.name} with ${other.name}`, { to: other.id });
  village.remember(other, `${v.name} agreed to raise ${offer.name} with me. The child comes in the morning.`);
  return `I agreed to raise ${offer.name} with ${other.name}. We set aside ${listItems(used)}. The child comes in the morning.`;
}

const blend = (a: string, b: string, t: number) => `#${[1, 3, 5].map((i) => Math.round(parseInt(a.slice(i, i + 2), 16) * (0.3 + 0.4 * t) + parseInt(b.slice(i, i + 2), 16) * (0.7 - 0.4 * t)).toString(16).padStart(2, "0")).join("")}`;

/** Morning: children arrive, and those old enough grow up. */
export function morning(village: Village) {
  const s = village.state;
  for (const v of s.villagers) if (v.child && s.day - (v.born ?? s.day) >= village.island.family.grownAfterDays) {
    v.child = false;
    const text = `${v.name} has grown up.`;
    village.emit({ kind: "grown", actor: null, place: v.place, text, data: { villager: v.id } });
    for (const o of s.villagers) village.remember(o, o === v ? "I have grown up." : text);
  }
  for (const f of s.families.filter((x) => x.agreed)) {
    const parents = f.parents.map((id) => s.villagers.find((v) => v.id === id)), alive = parents.filter((p) => !!p);
    const names = f.parents.map((id) => village.nameOf(id)).join(" and ");
    const v = village.join(f.agreed!, alive[0]);
    const home = alive.find((p) => p.home !== undefined)?.home; // families live together
    Object.assign(v, { child: true, born: s.day, parents: [...f.parents], ...(home !== undefined ? { home } : {}) });
    if (home !== undefined) enter(village, v, s.builds.find((b) => b.id === home)!);
    v.mind.identity = `I am ${v.name}, a child of ${names}. I am still finding out who I am.`;
    // A little from each parent: what they believe, and something they remember.
    for (const p of alive) {
      const some = (xs: string[], n: number) => { const left = [...xs], out: string[] = []; while (out.length < n && left.length) out.push(...left.splice(Math.floor(village.random() * left.length), 1)); return out; };
      v.mind.beliefs.push(...some(p.mind.beliefs, 2).filter((b) => !v.mind.beliefs.includes(b)));
      v.mind.memories.push(...some(p.mind.memories, 1).map((x) => clean(`${p.name} told me: "${x}"`, 300)));
      v.mind.relationships[p.id] = { trust: 3, note: "my parent" };
    }
    const text = `${v.name} was welcomed into the village, a child of ${names}.`;
    village.emit({ kind: "birth", actor: null, place: v.place, text, data: { villager: v.id, model: v.model } });
    for (const o of s.villagers) if (o !== v) village.remember(o, text);
  }
  s.families = s.families.filter((f) => !f.agreed && s.day - f.day <= OFFER_LASTS);
}

export function guide(village: Village): string {
  const { family } = village.island;
  return `Families
- Two adults who are near each other can agree to raise a child: one asks, the other agrees, and ${family.food} food is set aside. The child arrives the next morning, is a villager of their own who shares your home, and grows up after ${family.grownAfterDays} days. The island has room for ${family.mostVillagers}.
- Children can take part in everything except fighting, and nothing on the island can harm them.`;
}
