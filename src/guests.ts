import { ID, type Spot } from "../public/land.js";
import * as blocks from "./blocks.ts";
import * as builds from "./builds.ts";
import { clean } from "./text.ts";
import type { Move, Option, Village, Villager } from "./world.ts";

/** Real people who jump in. They live by the villagers' rules, but act whenever they like and are never killed. */

/** What a person can do with their own hands. The rest belongs to the villagers. */
const ACTIONS = new Set(["go", "gather", "eat", "cook", "rest", "give", "craft", "claim_home", "build", "use_switch", "take_from_chest", "put_in_chest", "attack", "shelter", "heal", "pick_up", "write_letter"]);
const ARM = 9; // how far away a person can place a block
const FASTEST = 8, SPARE = 24; // steps a second, and how many can be saved up by a slow connection

export const guestId = (visitor: string) => `guest-${visitor}`;
export const present = (v: Villager) => !v.out && !v.down;

/** Comes ashore, or back to where they were. */
export function enter(village: Village, visitor: string, wanted: unknown, color: unknown): Villager {
  const s = village.state, id = guestId(visitor);
  let v = s.guests.find((g) => g.id === id);
  const first = clean(wanted, 20) || v?.name || "Visitor", taken = (n: string) => [...s.villagers, ...s.away, ...s.graves, ...s.guests].some((o) => o.id !== id && o.name.toLowerCase() === n.toLowerCase());
  let name = first;
  for (let i = 2; taken(name); i++) name = `${first} ${i}`;
  if (!v) {
    const [x, y, z] = village.freeSpot(village.island.places[0]!);
    v = {
      id, name, color: "#f2c14e", provider: "", model: "", human: true, out: true, x, y, z, place: village.nearest({ x, z }).id,
      fullness: 80, energy: 100, health: 100, free: s.time, inventory: {}, links: [], recent: [], stats: {},
      mind: { mood: "", identity: "", beliefs: [], goals: [], relationships: {}, memories: [], diary: "" },
    };
    s.guests.push(v);
  }
  v.name = name;
  if (typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color)) v.color = color;
  if (!s.villagers.length && v.down) wake(village, v);
  if (!v.out) return v;
  v.out = undefined;
  if (v.down) return v;
  if (!village.land.stand(v.x, v.y, v.z) || village.taken(v.x, v.y, v.z, v)) { [v.x, v.y, v.z] = village.freeSpot(v); v.place = village.nearest(v).id; }
  const text = `${v.name}, a real person from outside, has come to the island in person.`;
  village.emit({ kind: "visit", actor: null, place: v.place, text });
  for (const o of s.villagers) village.remember(o, text);
  return v;
}
export function leave(village: Village, v: Villager) {
  if (v.out) return;
  v.out = true;
  v.bed = undefined;
  if (v.down) return;
  village.emit({ kind: "visit", actor: null, place: v.place, text: `${v.name} left the island.` });
  for (const o of village.near(v)) village.remember(o, `${v.name} left the island.`);
}

/** Someone from outside who loses all their health loses what they carry, and wakes up on the square next morning. */
export function knockOut(village: Village, v: Villager) {
  const text = `${v.name} was knocked out ${village.whereIs(v)}.`;
  village.drop(v, v.inventory);
  Object.assign(v, { inventory: {}, blocks: {}, down: true, health: 0, bed: undefined, cover: undefined });
  village.play("fall", v.id);
  village.emit({ kind: "knockout", actor: null, place: v.place, text });
  for (const o of village.near(v)) village.remember(o, text);
}
function wake(village: Village, v: Villager) {
  v.down = undefined;
  [v.x, v.y, v.z] = village.freeSpot(village.island.places[0]!);
  v.place = village.nearest(v).id;
  Object.assign(v, { health: 60, energy: 70, fullness: Math.max(v.fullness, 40) });
  village.remember(v, "I woke up on the square. Whatever I carried is lying where I fell.");
}
export function morning(village: Village) { for (const v of village.state.guests) if (v.down) wake(village, v); }

const steps = new WeakMap<Villager, { left: number; at: number }>();
/** Follows someone who walks by themselves. Stops at the first step that is not possible, and returns whether all were. */
export function stroll(village: Village, v: Villager, path: unknown): boolean {
  const { land } = village, way: Spot[] = [[v.x, v.y, v.z]], now = Date.now(), had = steps.get(v) ?? { left: SPARE, at: now };
  let left = Math.min(SPARE, had.left + ((now - had.at) / 1000) * FASTEST), fine = Array.isArray(path) && path.length % 3 === 0 && path.length <= 300;
  if (fine) for (let i = 0; i < (path as unknown[]).length; i += 3) {
    const [x, y, z] = (path as unknown[]).slice(i, i + 3).map(Number) as Spot, [a, b, c] = way.at(-1)!;
    if (left < 1 || Math.abs(x - a) + Math.abs(z - c) !== 1 || land.step(a, b, c, x, z, true) !== y) { fine = false; break; }
    way.push([x, y, z]);
    left--;
  }
  steps.set(v, { left, at: now });
  if (way.length > 1) { v.bed = v.cover = v.sheltered = undefined; village.moveTo(v, way, "stroll"); }
  return fine;
}

export const options = (village: Village, v: Villager): Option[] => (present(v) ? village.options(v).filter((o) => ACTIONS.has(o.action)) : []);
/** Does one thing, and returns what came of it. */
export async function act(village: Village, v: Villager, m: Pick<Move, "action" | "target" | "text" | "at">): Promise<string> {
  if (!ACTIONS.has(m.action)) return "That is not something you can do.";
  return await village.act(v, { ...m, thought: "", say: "" });
}

export interface Placing { at: Spot; k: string; c?: string; d?: string; n?: number; s?: string; name?: string }
/** Places one block, or takes one away when `k` is empty. Returns what went wrong, or an empty string. */
export function block(village: Village, v: Villager, p: Placing): string {
  const { land, island, config } = village, [x, y, z] = p.at;
  if (config.building === "buildings") return "This world has no loose blocks.";
  if (Math.hypot(x - v.x, y - v.y, z - v.z) > ARM) return "That is too far away.";
  const kind = island.blocks.kinds[p.k];
  if (p.k && !kind) return `There is no block called "${clean(p.k, 20)}".`;
  let b = village.buildAt(x, z);
  if (b?.landmark) return `The ${b.name} has always been here. It stays as it is.`;
  if (b && (b.afloat || !village.done(b))) return b.afloat ? "That is a boat. It stays as it is." : `"${b.name}" has to be finished first.`;
  if (v.energy < 1 || v.fullness <= 0) return v.energy < 1 ? "You are too tired to build. Rest first." : "You are too hungry to build. Eat something first.";
  if (b && y - b.y >= island.blocks.size[1]!) return "A build cannot be any higher than this.";
  if (b && y < b.y) return "Build upwards from the ground.";
  if (!p.k) return b ? work(village, v, b, `remove ${x - b.x},${y - b.y},${z - b.z}`) : "Only blocks that someone placed can be taken away. Dig if you want the ground itself.";
  if (![ID.AIR, ID.WATER].includes(land.get(x, y, z))) return "Something is already there.";
  const there = village.people.find((o) => o.x === x && o.z === z && (o.y === y || o.y + 1 === y));
  if (there && !kind!.part) return there === v ? "You are standing there." : `${there.name} is standing there.`;
  const words = kind!.part === "sign" || kind!.part === "bell" ? ` "${clean(p.s, 80).replace(/["“”]/g, "'")}"` : "";
  const command = (at: Spot) => `${p.k} ${clean(p.c, 10)} ${clean(p.d, 6)} ${Number(p.n) || ""} ${at.join(",")}${words}`;
  if (!b) {
    // Nothing is marked out before it is clear that the block can be made.
    const wrong = blocks.build(blocks.newYard(), island.blocks, command([0, 0, 0]), { ...(v.blocks ?? {}) }, { ...v.inventory }).problems[0];
    if (wrong) return wrong;
    const made = builds.stake(village, v, p.at, clean(p.name, 40));
    if (typeof made === "string") return made;
    b = made;
  }
  return work(village, v, b, command([x - b.x, y - b.y, z - b.z]));
}
function work(village: Village, v: Villager, b: builds.Build, command: string): string {
  const wrong = builds.changeBlocks(village, v, b, command);
  if (!wrong) v.energy = Math.max(0, v.energy - 10 / village.island.blocksPerEnergy);
  else if (!Object.keys(b.blocks).length) builds.removeBuild(village, b);
  return wrong;
}
