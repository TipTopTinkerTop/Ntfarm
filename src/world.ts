import { takes } from "../public/pace.js";
import { Land, type LandChange, type LandChanges, type Spot } from "../public/land.js";
import * as blocks from "./blocks.ts";
import * as builds from "./builds.ts";
import * as danger from "./danger.ts";
import * as family from "./family.ts";
import * as gear from "./gear.ts";
import * as ground from "./ground.ts";
import * as guests from "./guests.ts";
import * as homes from "./homes.ts";
import { clean, clip } from "./text.ts";
import { villagerId, type Config, type Island, type Place, type VillagerConfig } from "./config.ts";

export interface Mind {
  mood: string;
  identity: string;
  beliefs: string[];
  goals: string[];
  relationships: Record<string, { trust: number; note: string }>;
  memories: string[];
  diary: string;
}
export interface Memory { day: number; hour: number; text: string }
export interface Link { title: string; url: string }
export interface Villager {
  id: string; name: string; color: string; provider: string; model: string;
  /** Where their feet are, and the named place closest to that. */
  x: number; y: number; z: number; place: string;
  fullness: number; energy: number;
  inventory: Record<string, number>;
  mind: Mind;
  recent: Memory[];
  links: Link[];
  printedOn?: number;
  /** Finished blocks in hand, by kind. */
  blocks?: Record<string, number>;
  health: number;
  /** The build where they live. */
  home?: number;
  /** What they are up to: the steps that are left, the first one being what they do now. */
  plan?: Plan;
  /** What their body does by itself when a creature comes close. They choose it whenever they plan. */
  guard?: Guard;
  /** When their body is free for the next thing, and when their mind was last asked, in minutes since the beginning. */
  free: number; asked?: number;
  asleep?: boolean;
  /** The last day they looked back on. */
  lookedBack?: number;
  /** How often they have stopped today for what others said and for what went wrong, so it does not go on forever. */
  reacted?: { day: number; spoken: number; failed: number };
  /** Which models they ran on before, and what they did with each. */
  past?: Past[];
  /** The day they began on the model they have now, if they have had others. */
  since?: number;
  /** The bed they are lying in, until they do something else. */
  bed?: Spot;
  /** A real person from outside; `out` while they are not on the island, `down` until the morning after they were knocked out. */
  human?: boolean; out?: boolean; down?: boolean;
  /** Kept safe wherever they are, because their AI service is down. */
  sheltered?: boolean;
  /** Share of harm that reaches them, after fighting from a distance. */
  cover?: number;
  child?: boolean;
  /** The day a child arrived, and whose child they are. */
  born?: number;
  parents?: string[];
  stats: Record<string, number>;
}
export type Guard = "fight" | "flee" | "shelter";
export const GUARDS: Guard[] = ["shelter", "fight", "flee"];
export interface Step { action: string; target: string; text: string }
export interface Plan { goal: string; steps: Step[]; /** How many steps are behind them, and how many of those worked. */ done: number; well: number; made: number }
export interface Past { provider: string; model: string; from: number; to: number; stats: Record<string, number> }
/** Something that may make someone think again. */
export interface News { kind: "guest" | "spoken" | "danger" | "dusk" | "failed"; text: string; from?: Villager }
/** Things lying on the ground. */
export interface Pile { x: number; y: number; z: number; place: string; things: Record<string, number> }
/** One step of what happened on the island, for the browser to play back: what, who, and the details. */
export type Act = [string, string | null, ...unknown[]];
export interface Custom { id: number; text: string; by: string; day: number; supporters: string[]; opponents: string[]; status: "proposed" | "adopted" | "rejected" }
export interface WorldState {
  /** AI calls since some moment, to tell the keeper what to expect. */
  calls?: { since: number; n: number };
  day: number; seq: number;
  /** Minutes on the island since the morning of day 1, and when machines, hunger and the night are next looked after. */
  time: number; beat: number;
  villagers: Villager[]; customs: Custom[];
  /** Real people who have jumped in, now or before. */
  guests: Villager[];
  /** Villagers who are not here now (no longer in the config, or their provider has no key). Kept so they can return. */
  away: Villager[];
  /** Everything that has changed in the land since the beginning. */
  land: LandChanges;
  builds: builds.Build[];
  /** Fish in the waters around the island. */
  fish: number;
  creatures: danger.Creature[];
  graves: danger.Grave[];
  families: family.Family[];
  piles: Pile[];
}
export interface Option { action: string; targets: string[]; hint: string }
export interface Move { thought: string; say: string; action: string; target: string; text: string; /** The very spot someone pointed at. */ at?: Spot }
export type Emit = (e: { kind: string; actor: string | null; place: string | null; text: string; data?: Record<string, unknown> }) => void;

/** Actions that reach past the island. The simulation carries these out. */
export interface Beyond {
  afloat(): { id: number; sender: string; text: string }[];
  answerBottle(id: number, by: Villager, reply: string): boolean;
  publish(by: Villager, title: string, body: string): void;
  news(): Promise<{ text: string; links: Link[] }>;
  lookUp(topic: string): Promise<{ text: string; links: Link[] }>;
  weather(): Promise<{ text: string; links: Link[] }>;
  readPage(link: Link): Promise<{ text: string; links: Link[] }>;
  /** A child has arrived and needs a mind. */
  joined(c: VillagerConfig): void;
}

/** One of these: a named place, a build, or a person. */
interface There { p?: Place; b?: builds.Build; o?: Villager }
export const ACTIONS = [
  "go", "talk", "gather", "eat", "cook", "rest", "give", "craft", "claim_home", "build", "place_blocks", "use_switch", "take_from_chest", "put_in_chest", "write_letter", "propose_custom", "support_custom", "oppose_custom",
  "answer_bottle", "publish", "read_news", "look_up", "check_weather", "read_page",
  "attack", "shelter", "heal", "pick_up", "raise_child", "wait",
] as const;
const BLOCK_ACTIONS = ["place_blocks", "use_switch", "take_from_chest", "put_in_chest"];
const DANGER_ACTIONS = ["attack", "shelter", "heal", "raise_child"];

/** A day and a night, and how often the world itself moves on. */
export const DAY = 24 * 60, BEAT = 15;
const LEG = 12, SHORT = 8; // steps walked before looking up again, and how far someone goes in the middle of something
/** Thrown when a villager has begun something that takes time. They carry on from there when their body is free. */
export const BUSY = Symbol("busy");
/** How far a villager has come with one step of their plan. */
export interface Doing { who: Villager; key: string; begun?: boolean; worked?: boolean; legs: number; way?: Spot[] | null }
export interface Outcome { note: string; ok: boolean }

const RECENT_LIMIT = 30;
export const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
export const listItems = (inv: Record<string, number>) => Object.entries(inv).filter(([, n]) => n > 0).map(([k, n]) => `${n} ${k}`).join(", ");

export class Village {
  state: WorldState;
  config: Config;
  island: Island;
  emit: Emit;
  /** Replaced in tests, so chance can be repeated. */
  random: () => number = Math.random;
  readonly land: Land;
  /** Set while a villager's body is at work, so that whatever they do takes its time. Without it, things happen at once. */
  timed: Doing | null = null;
  /** Minutes used since `timed` was set. */
  spent = 0;
  /** Tells whoever runs the minds that something happened to someone. */
  stir: (v: Villager, news: News) => void = () => {};
  /** Tells whoever runs the bodies that a creature is upon someone. */
  startle: (v: Villager) => void = () => {};
  private acts: Act[] = [];
  private shown: number;
  private beyond: Beyond;

  constructor(config: Config, island: Island, saved: WorldState | null, emit: Emit, beyond: Beyond) {
    this.config = config;
    this.island = island;
    this.emit = emit;
    this.beyond = beyond;
    this.state = saved ?? {
      day: 1, seq: 0, time: 0, beat: BEAT, villagers: [], away: [], guests: [], customs: [], creatures: [], graves: [], families: [], piles: [],
      land: { version: 0, gone: {}, picked: {}, dug: {} }, builds: [], fish: island.resources.fish!.max!,
    };
    const s = this.state;
    for (const g of (s.guests ??= [])) g.out = true;
    if (s.time === undefined) this.adoptRounds(s as WorldState & { round?: number; next?: number });
    this.land = new Land(island, s.land);
    if (saved) builds.lift(this);
    if (saved) for (const b of s.builds) { this.land.addSite(b); builds.lay(this, b); }
    else builds.founding(this);
    this.acts = [];
    this.shown = s.land.version;
    if (!config.danger) s.creatures = [];
    // New villagers join, missing ones go away with their lives intact, and the rest carry on.
    const known = [...s.villagers, ...s.away];
    s.villagers = [];
    for (const c of config.villagers) {
      const id = villagerId(c.name), old = known.find((v) => v.id === id);
      const v = old ? { ...old, id, name: c.name, color: c.color } : this.newcomer(c);
      s.villagers.push(v);
      this.recast(v, c);
    }
    s.away = known.filter((v) => !s.villagers.some((x) => x.id === v.id));
  }
  /** Worlds from when villagers took turns get a clock that shows the same time of day. */
  private adoptRounds(s: WorldState & { round?: number; next?: number }) {
    const round = s.round ?? 0, minute = Math.min(round, 10) * 96 + Math.max(0, round - 10) * 120;
    delete s.round;
    delete s.next;
    s.time = (s.day - 1) * DAY + minute;
    s.beat = (Math.floor(s.time / BEAT) + 1) * BEAT;
    for (const v of [...s.villagers, ...s.away, ...s.guests]) v.free = s.time;
    for (const c of s.creatures) c.free = c.bite = s.time;
  }
  /** Gives someone another model. They stay who they are; what they did so far is kept with the model that did it. */
  recast(v: Villager, c: { provider: string; model: string }): boolean {
    if (v.provider === c.provider && v.model === c.model) return false;
    (v.past ??= []).push({ provider: v.provider, model: v.model, from: v.since ?? v.born ?? 1, to: this.state.day, stats: v.stats });
    Object.assign(v, { provider: c.provider, model: c.model, stats: {}, since: this.state.day });
    return true;
  }
  /** Lets in someone from the line-up who could not come before, or brings them back. */
  admit(c: VillagerConfig): Villager {
    const s = this.state, id = villagerId(c.name), old = s.away.find((v) => v.id === id), v = old ?? this.newcomer(c);
    s.away = s.away.filter((x) => x !== old);
    s.villagers.push(v);
    v.free = s.time;
    this.recast(v, c);
    return v;
  }

  private newcomer(c: VillagerConfig, near: { x: number; z: number } = this.island.places[0]!): Villager {
    const [x, y, z] = this.freeSpot(near);
    return {
      id: villagerId(c.name), name: c.name, color: c.color, provider: c.provider, model: c.model,
      x, y, z, place: this.nearest({ x, z }).id, fullness: 80, energy: 100, health: 100, free: this.state?.time ?? 0, lookedBack: (this.state?.day ?? 1) - 1, inventory: {}, links: [], recent: [], stats: {},
      mind: { mood: "new here", identity: c.startingIdentity ?? "I have just arrived on this island. I do not know yet who I will be here.", beliefs: [], goals: [], relationships: {}, memories: [], diary: "" },
    };
  }
  /** Adds someone to a village that is already running. */
  join(c: VillagerConfig, near?: { x: number; z: number }): Villager {
    const v = this.newcomer(c, near);
    this.state.villagers.push(v);
    this.beyond.joined(c);
    return v;
  }

  // Where things are

  /** The named place closest to a point. */
  nearest(p: { x: number; z: number }): Place {
    return this.island.places.reduce((a, b) => (Math.hypot(b.x - p.x, b.z - p.z) < Math.hypot(a.x - p.x, a.z - p.z) ? b : a));
  }
  /** Says where something is, in words: "at the Harbour" or "30 steps north of the Harbour". */
  whereIs(p: { x: number; z: number; w?: number; d?: number }): string {
    const at = { x: p.x + (p.w ?? 0) / 2, z: p.z + (p.d ?? 0) / 2 }, n = this.nearest(at), dx = at.x - n.x, dz = at.z - n.z, far = Math.hypot(dx, dz);
    if (far <= 16) return `at the ${n.name}`;
    return `${Math.round(far)} steps ${Math.abs(dz) > Math.abs(dx) ? (dz < 0 ? "north" : "south") : dx < 0 ? "west" : "east"} of the ${n.name}`;
  }
  buildAt(x: number, z: number): builds.Build | undefined { return this.land.siteAt.get(x + this.land.S * z) as builds.Build | undefined; }
  done(b: builds.Build) { return !Object.keys(b.missing).length; }
  /** Everyone who is on the island right now, and everyone it has ever met. */
  get people(): Villager[] { const { villagers, guests: visiting } = this.state; return visiting.length ? [...villagers, ...visiting.filter(guests.present)] : [...villagers]; }
  get everyone(): Villager[] { return [...this.state.villagers, ...this.state.guests]; }
  /** Everyone within earshot, themselves included. */
  near(p: { x: number; z: number }): Villager[] { return this.people.filter((v) => Math.hypot(v.x - p.x, v.z - p.z) <= this.island.hearing); }
  /** Builds close by, nearest first. */
  nearBuilds(p: { x: number; z: number }): builds.Build[] {
    return this.state.builds.filter((b) => builds.boxGap(b, p.x, p.z) <= this.island.hearing).sort((a, b) => builds.boxGap(a, p.x, p.z) - builds.boxGap(b, p.x, p.z));
  }
  taken(x: number, y: number, z: number, but?: Villager) { return this.people.some((v) => v !== but && v.x === x && v.z === z && v.y === y); }
  /** The closest spot in the open where someone can stand. */
  freeSpot(p: { x: number; z: number }): Spot {
    for (let r = 0; r < 60; r++) for (let i = -r; i <= r; i++) for (let j = -r; j <= r; j++) {
      if (Math.max(Math.abs(i), Math.abs(j)) !== r) continue;
      const x = p.x + i, z = p.z + j, y = this.land.siteAt.has(x + this.land.S * z) ? -1 : this.land.ground(x, z);
      if (y > 0 && !this.taken(x, y, z)) return [x, y, z];
    }
    const h = this.island.places[0]!;
    return [h.x, this.land.ground(h.x, h.z), h.z];
  }

  // Changing the land, and showing it

  play(...a: Act) { this.acts.push(a); if (this.timed?.who.id === a[1]) this.spent += takes(a); }
  changed() { this.state.land.version++; }
  change(c: LandChange, who: string | null) { this.land.apply(c); this.play(c[0], who, ...c.slice(1)); this.changed(); }
  /** Everything that happened since this was last called. */
  takeActs(): { from: number; to: number; acts: Act[] } | null {
    const from = this.shown, to = this.state.land.version, acts = this.acts;
    this.acts = [];
    this.shown = to;
    return acts.length || from !== to ? { from, to, acts } : null;
  }
  moveTo(v: Villager, way: Spot[], how = "walk") {
    this.play(how, v.id, way.flat());
    [v.x, v.y, v.z] = way.at(-1)!;
    v.place = this.nearest(v).id;
  }
  /** Does something that takes a while, before it has any effect. `at` is where they turn to. */
  labor(v: Villager, how: string, at?: { x: number; z: number } | null, minutes = this.island.minutes[how] ?? 5) {
    const t = this.timed?.who === v ? this.timed : null, spot = at ? [at.x, at.z] : null;
    if (t?.worked) return;
    if (!t) return this.play("work", v.id, how, Math.min(minutes, 1.8), spot); // people who jumped in do not have to wait
    t.worked = true;
    this.play("work", v.id, how, minutes, spot);
    throw BUSY;
  }
  /** Walks to the nearest spot where `goal` holds. Returns false, without moving, when there is no way there. A villager gets there a few steps at a time. */
  walk(v: Villager, goal: (x: number, y: number, z: number) => boolean, toward: { x: number; z: number } | null = null, max = Infinity): boolean {
    const there = (x: number, y: number, z: number) => goal(x, y, z) && !this.taken(x, y, z, v), t = this.timed?.who === v ? this.timed : null;
    const known = t?.way && this.passable(v, t.way) && there(...t.way.at(-1)!) ? t.way : null, way = known ?? this.land.route([v.x, v.y, v.z], there, toward, { max });
    if (t) t.way = null;
    if (!way) return false;
    if (!t || way.length - 1 <= SHORT) { if (way.length > 1) this.moveTo(v, way); return true; }
    this.moveTo(v, way.slice(0, LEG + 1));
    Object.assign(t, { way: way.length > LEG + 1 ? way.slice(LEG) : null, worked: false });
    throw BUSY;
  }
  /** Whether the next stretch of a way is still open. */
  private passable(v: Villager, way: Spot[]) {
    return way[0]!.join() === [v.x, v.y, v.z].join() && way.slice(1, LEG + 1).every(([x, y, z], i) => this.land.step(...way[i]!, x, z, true) === y);
  }
  /** Walks up to someone or something. */
  walkUpTo(v: Villager, p: { x: number; y: number; z: number }, far = 1): boolean {
    return this.walk(v, (x, y, z) => Math.abs(x - p.x) + Math.abs(z - p.z) <= far && Math.abs(y - p.y) <= 2, p, this.island.reach * 2);
  }
  /** Moves anyone who no longer has ground under their feet, or stands where a wall has gone up. */
  makeRoom() {
    for (const v of this.people) {
      if (this.land.stand(v.x, v.y, v.z)) continue;
      let to: Spot | null = null;
      for (let k = 1; k <= 4 && !to; k++) for (const y of [v.y - k, v.y + k]) if (!to && this.land.stand(v.x, y, v.z) && !this.taken(v.x, y, v.z, v)) to = [v.x, y, v.z];
      this.moveTo(v, [[v.x, v.y, v.z], to ?? this.freeSpot(v)]);
    }
  }

  /** Minutes since this day began, at dawn. */
  get minute() { return this.state.time - (this.state.day - 1) * DAY; }
  get nightfall() { return (this.island.hours.to - this.island.hours.from) * 60; }
  get isNight() { return this.minute >= this.nightfall; }
  /** From here on, whoever lies down sleeps until morning. */
  get isEvening() { return this.minute >= this.nightfall - 120; }
  get hour(): number { return (this.island.hours.from + this.minute / 60) % 24; }
  /** Sets the clock by hand. */
  setClock(day: number, hour: number) {
    const s = this.state, { from } = this.island.hours;
    s.day = day;
    s.time = (day - 1) * DAY + ((hour + 24 - from) % 24) * 60;
    s.beat = (Math.floor(s.time / BEAT) + 1) * BEAT;
    for (const v of this.everyone) v.free = s.time;
    for (const c of s.creatures) c.free = c.bite = s.time;
  }
  place(id: string): Place { return this.island.places.find((p) => p.id === id)!; }
  villager(id: string): Villager { return this.everyone.find((v) => v.id === id)!; }
  nameOf(id: string): string { return [...this.everyone, ...this.state.away, ...this.state.graves].find((v) => v.id === id)?.name ?? id; }
  private has(v: Villager, feature: string) { const p = this.place(v.place); return !!p.has?.includes(feature) && Math.hypot(p.x - v.x, p.z - v.z) <= 16; }
  count(v: Villager, stat: string, n = 1) { v.stats[stat] = (v.stats[stat] ?? 0) + n; }
  carried(v: Villager) { return Object.values(v.inventory).reduce((a, b) => a + b, 0); }

  /** How much fullness one piece gives, or 0 for things that are not food. */
  foodValue(item: string): number { return this.island.meals[item]?.food ?? this.island.resources[item]?.food ?? this.island.danger.materials[item]?.food ?? 0; }
  /** Leaves things on the ground for whoever comes by. */
  drop(at: { x: number; y: number; z: number }, things: Record<string, number>) {
    if (!Object.values(things).some((n) => n > 0)) return;
    let pile = this.state.piles.find((p) => Math.hypot(p.x - at.x, p.z - at.z) < 3 && Math.abs(p.y - at.y) < 2);
    if (!pile) this.state.piles.push((pile = { x: at.x, y: at.y, z: at.z, place: this.nearest(at).id, things: {} }));
    for (const [k, n] of Object.entries(things)) if (n > 0) pile.things[k] = (pile.things[k] ?? 0) + n;
  }
  /** Actions that exist in this world at all. */
  get actions(): string[] {
    return ACTIONS.filter((a) => (this.hasBlocks || !BLOCK_ACTIONS.includes(a)) && (this.config.danger || !DANGER_ACTIONS.includes(a)) && (a !== "build" || this.config.building !== "blocks") && (a !== "pick_up" || this.config.danger || this.state.piles.length > 0));
  }

  remember(v: Villager, text: string) {
    v.recent.push({ day: this.state.day, hour: this.hour, text });
    if (v.recent.length > RECENT_LIMIT) v.recent.splice(0, v.recent.length - RECENT_LIMIT);
  }
  /** Whether villagers here design things in blocks, or did so before. */
  get hasBlocks() { return this.config.building !== "buildings" || this.state.builds.some((b) => !b.type && !b.landmark); }
  private others(v: Villager) { return this.people.filter((o) => o.id !== v.id); }

  /** Everything this villager could do right now, with valid targets. With `only`, leaves out what takes time to find and is not asked for. */
  options(v: Villager, only?: string): Option[] {
    const out: Option[] = [];
    const add = (action: string, hint: string, targets: string[] = []) => out.push({ action, targets, hint });
    const near = this.near(v).filter((o) => o !== v), here = this.nearBuilds(v), rules = this.island.blocks;
    const known = this.state.builds.filter((b) => !b.landmark).sort((a, b) => Number(b.id === v.home) - Number(a.id === v.home) || builds.boxGap(a, v.x, v.z) - builds.boxGap(b, v.x, v.z)).slice(0, 12);
    add("go", "walk to a place, a building or a person, however far", [...this.island.places.map((p) => p.name), ...known.map((b) => b.name), ...this.others(v).map((o) => o.name)]);
    if (near.length) add("talk", "walk up to someone and say something; target = who, text = your words", near.map((o) => o.name));
    if ((!only || only === "gather") && v.energy >= 10 && this.carried(v) < this.island.carryLimit) {
      const { can, cannot } = ground.gatherable(this, v);
      if (can.length) add("gather", `walk to the nearest and work; target = what${cannot.length ? `. Also near, but not possible now: ${cannot.join(", ")}` : ""}`, can);
    }
    const foods = Object.keys(v.inventory).filter((k) => this.foodValue(k));
    if (foods.length) add("eat", "eat something you carry", foods);
    out.push(...homes.options(this, v));
    if (near.length && this.carried(v)) add("give", `give things away; target = who, text = what and how many (you carry ${listItems(v.inventory)})`, near.map((o) => o.name));
    out.push(...gear.options(this, v));
    const canWork = v.energy >= 10 && v.fullness > 0;
    if ((!only || only === "build") && canWork && this.config.building !== "blocks") {
      const open = here.filter((b) => Object.keys(b.missing).some((k) => v.inventory[k]));
      const start = Object.entries(this.island.buildings).filter(([, r]) => Object.keys(r.needs).some((k) => v.inventory[k]) && (!r.afloat || ground.survey(this, v).fish)).map(([k]) => k);
      if (open.length || start.length) add("build", `${open.length ? `add what you carry to ${open.map((b) => `"${b.name}" (needs ${listItems(b.missing)})`).join(" or ")}, or ` : ""}start a new building on free ground near you (others can add the rest); target = ${open.length ? "its name, or " : ""}the type to start, text = the name you give a new one`, [...open.map((b) => b.name), ...start]);
    }
    if (this.config.danger) out.push(...danger.options(this, v), ...family.options(this, v));
    const lying = [...new Set(this.pilesNear(v).flatMap((p) => Object.keys(p.things)))];
    if (lying.length && this.carried(v) < this.island.carryLimit) add("pick_up", "pick up something from the ground", lying);
    if (canWork && this.config.building !== "buildings") {
      const able = Object.keys(v.blocks ?? {}).length || Object.values(rules.kinds).some((k) => Object.entries(k.needs).every(([m, n]) => (v.inventory[m] ?? 0) >= n));
      const change = here.filter((b) => !b.landmark && !b.afloat && this.done(b)).map((b) => b.name);
      if (able || change.length) add("place_blocks", `build your own design on free ground near you${change.length ? `, or change or remove blocks of something here (${change.join(", ")})` : ""}${able ? "" : "; you carry nothing to make blocks from, so you can only remove"}; target = the name of what you are making or changing, text = the design`);
    }
    const hands = this.switches(v), stored = [...new Set(this.chests(v).flatMap((b) => Object.keys(b.store)))];
    if (hands.length) add("use_switch", "flip a switch or press a button here; target = as listed", hands.map((h) => h.name));
    if (stored.length && this.carried(v) < this.island.carryLimit) add("take_from_chest", "take things from the chests here; target = what, text = how many", stored);
    if (this.carried(v) && this.chests(v).some((b) => blocks.held(b) < blocks.chestRoom(b, rules))) add("put_in_chest", "put things in the chests here, where anyone can use them; target = what, text = how many", Object.keys(v.inventory));
    add("write_letter", "send a private letter to anyone; target = who, text = the letter", this.others(v).map((o) => o.name));
    add("propose_custom", "propose a custom for the whole village; text = the custom");
    const open = this.state.customs.filter((c) => c.status === "proposed" && !c.supporters.includes(v.id) && !c.opponents.includes(v.id));
    if (open.length) {
      add("support_custom", "support a proposed custom; target = its number", open.map((c) => String(c.id)));
      add("oppose_custom", "oppose a proposed custom; target = its number", open.map((c) => String(c.id)));
    }
    if (this.has(v, "bottles")) {
      const afloat = this.beyond.afloat();
      if (afloat.length) add("answer_bottle", "reply to a real person's bottle; target = its number, text = your reply", afloat.map((b) => String(b.id)));
    }
    if (this.has(v, "press") && v.printedOn !== this.state.day) add("publish", "print an article in the village paper, which real people outside can read (one a day); target = headline, text = article");
    if (this.has(v, "radio")) {
      if (this.config.outside.news.length) add("read_news", "hear today's real headlines");
      if (this.config.outside.encyclopedia) add("look_up", "look something up in a real encyclopedia; text = the topic");
      if (this.config.outside.weather) add("check_weather", `real weather in ${this.config.outside.weather.place}`);
      if (v.links.length) add("read_page", "read more about something you found; target = its number", v.links.map((_, i) => String(i + 1)));
    }
    add("wait", "do nothing in particular; text = for how many minutes");
    return out;
  }

  private pilesNear(v: Villager) { return this.state.piles.filter((p) => Math.hypot(p.x - v.x, p.z - v.z) <= this.island.hearing); }
  private chests(v: Villager) { return this.nearBuilds(v).filter((b) => blocks.chestRoom(b, this.island.blocks) > 0).sort((a, b) => Number(b.id === v.home) - Number(a.id === v.home)); }
  private switches(v: Villager) {
    return this.nearBuilds(v).flatMap((b) => blocks.usable(b, this.island.blocks).map((s) => ({ ...s, build: b, name: `${s.at} of ${b.name}` })));
  }

  /** Whoever these words are meant for: the one they are said to, someone who is named, or the closest. */
  addressee(v: Villager, words: string, to?: string | null): Villager | undefined {
    const near = this.near(v).filter((o) => o !== v).sort((a, b) => Math.hypot(a.x - v.x, a.z - v.z) - Math.hypot(b.x - v.x, b.z - v.z));
    return near.find((o) => o.id === to) ?? near.find((o) => new RegExp(`(^|[^\\p{L}])${o.name.replace(/[^\p{L}\p{N} ]/gu, ".")}($|[^\\p{L}])`, "iu").test(words)) ?? near[0];
  }
  /** Says something aloud. Returns those who heard it. */
  speak(v: Villager, words: string, to?: string | null): Villager[] {
    const say = clean(words, 400), listeners = this.near(v).filter((o) => o !== v);
    if (!say) return [];
    this.emit({ kind: "say", actor: v.id, place: v.place, text: say });
    this.count(v, "said");
    for (const o of listeners) this.remember(o, `${v.name} said: "${say}"`);
    this.remember(v, listeners.length ? `I said to ${listeners.map((o) => o.name).join(", ")}: "${say}"` : `I said aloud, with nobody around: "${say}"`);
    const o = this.addressee(v, say, to);
    if (o && !o.human && !v.human) this.stir(o, { kind: "spoken", text: `${v.name} said to you: "${say}"`, from: v });
    return listeners;
  }

  /** Says and does something. Whatever happened, or why it could not, goes into their memory. */
  act(v: Villager, m: Move): string | Promise<string> {
    this.speak(v, m.say);
    const r = this.attempt(v, m);
    return r instanceof Promise ? r.then((x) => x.note) : r.note;
  }
  /** Carries out one step. For a villager whose time is counted it throws BUSY until they are done, and has to be called again. */
  attempt(v: Villager, m: Step & { at?: Spot }): Outcome | Promise<Outcome> {
    let ok = false;
    const t = this.timed;
    if (!t?.begun) {
      v.sheltered = false;
      v.cover = v.bed = undefined;
      if (t) t.begun = true;
    }
    const does: gear.Does = (kind, text, data) => { ok = true; if (text) this.emit({ kind, actor: v.id, place: v.place, text, ...(data ? { data } : {}) }); };
    const end = (note: string): Outcome => {
      if (note) this.remember(v, note);
      v.energy = clamp(v.energy - 2, 0, 100);
      if (["place_blocks", "use_switch"].includes(m.action)) this.runBuilds(); // they see at once whether it works
      this.makeRoom();
      return { note, ok };
    };
    const note = this.perform(v, m, does);
    return typeof note === "string" ? end(note) : note.then(end);
  }

  /** Lets the electricity in every build run for a while. */
  runBuilds() {
    const rules = this.island.blocks;
    for (const b of this.state.builds) {
      const before = [...blocks.openDoors(b, rules)].join();
      const rang = blocks.run(b, rules, { hour: this.hour, present: this.people.filter((v) => builds.boxGap(b, v.x, v.z) <= 1).length });
      if (before !== [...blocks.openDoors(b, rules)].join()) builds.lay(this, b);
      // A bell that keeps ringing is only news the first time.
      if (rang.length && !b.ringing) {
        const words = [...new Set(rang.filter(Boolean))].join(" ");
        const text = `The bell of "${b.name}" rang${words ? `: "${words}"` : "."}`;
        this.emit({ kind: "bell", actor: null, place: this.nearest(b).id, text });
        for (const o of this.people) this.remember(o, text);
      }
      b.ringing = rang.length > 0;
    }
    this.makeRoom();
  }

  private perform(v: Villager, m: Step & { at?: Spot }, does: gear.Does): string | Promise<string> {
    const target = clean(m.target, 120);
    const rules = this.island.blocks, person = () => this.others(v).find((o) => same(o.name, target));
    if (m.action === "go") return this.go(v, target, does);
    if (m.action === "flee") return danger.flee(this, v, does);
    const find = () => this.options(v, m.action).find((o) => o.action === m.action);
    let option = find();
    if (m.action === "place_blocks") {
      const { b } = this.named(v, target) ?? {};
      if (b && !b.landmark && builds.boxGap(b, v.x, v.z) > this.island.hearing && builds.approach(this, v, b)) option = find();
    }
    if (!v.human && this.actions.includes(m.action) && (!option || (option.targets.length && target && !option.targets.some((x) => same(x, target))))) {
      // It cannot be done from here, but maybe somewhere else.
      const there = this.whereFor(v, m.action, target);
      if (there && this.travel(v, there)) option = find();
    }
    if (!option) return ACTIONS.includes(m.action as any) ? `I wanted to ${m.action.replaceAll("_", " ")}${target ? ` (${target})` : ""}, but ${this.whyNot(v, m.action)}.` : "";

    switch (option.action) {
      case "talk": {
        const o = person(), words = clean(m.text, 400);
        if (!words) return "I wanted to say something, but found no words.";
        if (!o || !this.near(v).includes(o)) return `I wanted to talk to "${target}", but they are not here.`;
        this.walkUpTo(v, o, 2);
        this.labor(v, "talk", o);
        this.speak(v, words, o.id);
        does("say", "");
        return "";
      }
      case "wait":
        this.labor(v, "wait", null, clamp(Number(/\d+/.exec(m.text)?.[0] ?? this.island.minutes.wait), 5, 180));
        does("wait", "");
        return "";
      case "gather": {
        const res = option.targets.find((x) => same(x, target)) ?? option.targets.find((x) => new RegExp(`\\b${x}\\b`, "i").test(`${target} ${m.text}`)) ?? (target ? null : option.targets[0]!);
        return res ? ground.gather(this, v, res, does, m.at) : `I wanted to gather "${target}", but there is none within reach here.`;
      }
      case "rest": case "cook": case "claim_home": return homes.perform(this, v, option, m, does);
      case "craft": return gear.craft(this, v, option, m, does);
      case "eat": {
        const food = option.targets.find((f) => same(f, target)) ?? option.targets[0]!;
        this.labor(v, "eat");
        this.take(v, food, 1);
        v.fullness = clamp(v.fullness + this.foodValue(food), 0, 100);
        does("eat", `ate some ${food}`);
        return `I ate some ${food}.`;
      }
      case "give": {
        const o = person();
        if (!o || !this.near(v).includes(o)) return `I wanted to give something to "${target}", but they are not here.`;
        const wanted = Object.keys(v.inventory).filter((k) => new RegExp(`\\b${k}\\b`, "i").test(m.text));
        if (!wanted.length) return "I wanted to give something away, but did not have what I had in mind.";
        this.walkUpTo(v, o);
        this.labor(v, "use", o);
        const given: Record<string, number> = {};
        for (const k of wanted) {
          const asked = Number(new RegExp(`(\\d+)\\s*(?:x\\s*)?${k}`, "i").exec(m.text)?.[1] ?? 1);
          const n = clamp(asked, 0, Math.min(v.inventory[k]!, this.island.carryLimit - this.carried(o)));
          if (n < 1) continue;
          this.take(v, k, n);
          o.inventory[k] = (o.inventory[k] ?? 0) + n;
          given[k] = n;
        }
        const what = listItems(given);
        if (!what) return `${o.name} could not carry any more.`;
        this.count(v, "gifts");
        does("give", `gave ${what} to ${o.name}`, { to: o.id });
        this.remember(o, `${v.name} gave me ${what}.`);
        return `I gave ${what} to ${o.name}.`;
      }
      case "build": return builds.build(this, v, target, clean(m.text, 40), does);
      case "attack": case "shelter": case "heal": return danger.perform(this, v, option, m, does);
      case "raise_child": return family.perform(this, v, option, m, does);
      case "pick_up": {
        const item = option.targets.find((x) => same(x, target)) ?? option.targets[0]!, pile = this.pilesNear(v).find((p) => p.things[item])!;
        this.walkUpTo(v, pile);
        this.labor(v, "use", pile);
        const n = Math.min(pile.things[item]!, this.island.carryLimit - this.carried(v));
        pile.things[item]! -= n;
        if (!pile.things[item]) delete pile.things[item];
        if (!Object.keys(pile.things).length) this.state.piles.splice(this.state.piles.indexOf(pile), 1);
        v.inventory[item] = (v.inventory[item] ?? 0) + n;
        does("gather", `picked up ${n} ${item}`);
        return `I picked up ${n} ${item} ${this.whereIs(v)}.`;
      }
      case "place_blocks": {
        // Small models sometimes write the design where the name belongs.
        const isDesign = (s: string) => /\d\s*,\s*\d+\s*,\s*\d/.test(s);
        const misplaced = isDesign(m.target);
        return builds.placeBlocks(this, v, misplaced ? "" : clean(m.target, 40), misplaced && !isDesign(m.text) ? m.target : m.text, does);
      }
      case "use_switch": {
        const all = this.switches(v), at = /\d+\s*,\s*\d+\s*,\s*\d+/.exec(target)?.[0].replace(/\s/g, "");
        const s = all.find((x) => same(x.name, target)) ?? all.find((x) => x.at === at);
        if (!s) return `I wanted to use a switch at "${target}", but there is none.`;
        this.walkUpTo(v, this.spotOf(s.build, s.at));
        this.labor(v, "use", this.spotOf(s.build, s.at));
        const now = (s.build.memory[s.at] ??= { on: false });
        now.on = s.part === "button" || !now.on;
        const what = s.part === "button" ? `pressed the button of "${s.build.name}"` : `turned the switch of "${s.build.name}" ${now.on ? "on" : "off"}`;
        does("switch", what);
        return `I ${what}.`;
      }
      case "take_from_chest":
      case "put_in_chest": {
        const taking = option.action === "take_from_chest";
        const item = option.targets.find((x) => same(x, target)) ?? option.targets.find((x) => new RegExp(`\\b${x}\\b`, "i").test(`${target} ${m.text}`));
        if (!item) return `I looked for "${target}" to ${taking ? "take from" : "put in"} the chest, but there was none.`;
        const b = this.chests(v).find((x) => (taking ? x.store[item] : blocks.held(x) < blocks.chestRoom(x, rules)))!;
        const chest = this.spotOf(b, blocks.partsAt(b, rules, "chest")[0]!);
        this.walkUpTo(v, chest);
        this.labor(v, "use", chest);
        const [from, to] = taking ? [b.store, v.inventory] : [v.inventory, b.store];
        const room = taking ? this.island.carryLimit - this.carried(v) : blocks.chestRoom(b, rules) - blocks.held(b);
        const n = Math.min(from[item]!, room, Math.max(1, Number(/\d+/.exec(`${m.text} ${target}`)?.[0] ?? this.island.gatherAmount)));
        from[item]! -= n;
        if (!from[item]) delete from[item];
        to[item] = (to[item] ?? 0) + n;
        const what = taking ? `took ${n} ${item} from the chest of "${b.name}"` : `put ${n} ${item} in the chest of "${b.name}"`;
        does("chest", what);
        for (const o of this.near(v)) if (o !== v) this.remember(o, `${v.name} ${what}.`);
        return `I ${what}.`;
      }
      case "write_letter": {
        const o = person();
        const text = clean(m.text, 700);
        if (!o) return `I wanted to write to "${target}", but nobody here has that name.`;
        if (!text) return "I sat down to write a letter but found no words.";
        this.labor(v, "write");
        this.count(v, "letters");
        does("letter", text, { to: o.id });
        this.remember(o, `A private letter from ${v.name}: "${text}"`);
        if (!o.human) this.stir(o, { kind: "spoken", text: `A private letter from ${v.name} reached you: "${text}"`, from: v });
        return `I wrote privately to ${o.name}: "${text}"`;
      }
      case "propose_custom": {
        const text = clean(m.text, 240);
        if (!text) return "I wanted to propose a custom but could not put it into words.";
        if (this.state.customs.some((c) => same(c.text, text))) return "That custom had already been proposed.";
        this.labor(v, "write");
        const c: Custom = { id: ++this.state.seq, text, by: v.id, day: this.state.day, supporters: [v.id], opponents: [], status: "proposed" };
        this.state.customs.push(c);
        this.count(v, "customs");
        does("custom", `proposed a custom: ${text}`, { custom: c.id });
        for (const o of this.others(v)) this.remember(o, `${v.name} proposed a custom (number ${c.id}): "${text}"`);
        return `I proposed a custom: "${text}"`;
      }
      case "support_custom":
      case "oppose_custom": {
        const c = this.state.customs.find((x) => option.targets.includes(String(x.id)) && String(x.id) === target.replace(/\D/g, ""));
        if (!c) return `I wanted to take a stand on custom "${target}", but found no open proposal with that number.`;
        const support = option.action === "support_custom";
        (support ? c.supporters : c.opponents).push(v.id);
        does("custom", `${support ? "supported" : "opposed"} the custom: ${c.text}`, { custom: c.id });
        this.settle(c);
        return `I ${support ? "supported" : "opposed"} the custom "${c.text}"`;
      }
      case "answer_bottle": {
        const b = this.beyond.afloat().find((x) => String(x.id) === target.replace(/\D/g, ""));
        const text = clean(m.text, 700);
        if (!b) return `I looked for bottle "${target}" but it was not there.`;
        if (!text) return "I opened a bottle but did not know what to answer.";
        this.labor(v, "write");
        if (!this.beyond.answerBottle(b.id, v, text)) return "Someone had already answered that bottle.";
        this.count(v, "bottles");
        does("bottle_reply", text, { bottle: b.id, sender: b.sender, question: b.text });
        return `I answered a bottle from ${b.sender}, who wrote "${clip(b.text, 160)}". I replied: "${text}"`;
      }
      case "publish": {
        const body = clip(String(m.text ?? "").trim(), 1500);
        if (!body) return "I stood at the press with nothing to print.";
        const title = target || "Untitled";
        this.labor(v, "print");
        this.beyond.publish(v, title, body);
        does("publish", "");
        v.printedOn = this.state.day;
        this.count(v, "articles");
        for (const o of this.others(v)) this.remember(o, `${v.name} printed an article in the village paper, "${title}": ${clip(body, 200)}`);
        return `I printed an article called "${title}".`;
      }
      case "read_news":
      case "look_up":
      case "check_weather":
      case "read_page": {
        const topic = clean(m.text || target, 120);
        const link = v.links[Number(target.replace(/\D/g, "")) - 1];
        if (option.action === "look_up" && !topic) return "I stood by the radio but had nothing to look up.";
        if (option.action === "read_page" && !link) return `I found nothing numbered "${target}" to read.`;
        const label = option.action === "read_news" ? "listened to the news" : option.action === "check_weather" ? "checked the weather far away" : option.action === "look_up" ? `looked up "${topic}"` : `read "${link!.title}"`;
        this.labor(v, "radio");
        const action = option.action;
        return (async () => {
          try {
            const found = action === "read_news" ? await this.beyond.news()
              : action === "look_up" ? await this.beyond.lookUp(topic)
              : action === "check_weather" ? await this.beyond.weather()
              : await this.beyond.readPage(link!);
            if (found.links.length) v.links = found.links;
            this.count(v, "lookups");
            does("outside", label, { found: clip(found.text, 700), links: found.links });
            return `By the radio I ${label}. It said: ${clip(found.text, 1600)}`;
          } catch (e) {
            does("outside", `${label}, but the radio only crackled`, { problem: (e as Error).message });
            return "I tried the radio but only heard static.";
          }
        })();
      }
      default: return "";
    }
  }

  take(v: Villager, item: string, n: number) {
    v.inventory[item]! -= n;
    if (v.inventory[item]! <= 0) delete v.inventory[item];
  }

  spotOf(b: builds.Build, at: string) { const [x, y, z] = builds.cellOf(b, at); return { x, y, z }; }

  /** The place, building or person someone means. */
  private named(v: Villager, target: string): There | null {
    const bare = target.replace(/^(the|to|to the)\s+/i, ""), is = (name: string) => same(name, target) || same(name, bare);
    const p = this.island.places.find((x) => is(x.name) || same(x.id, bare));
    if (p) return { p };
    const b = this.state.builds.find((x) => is(x.name)) ?? (/^(my )?home$/i.test(bare) ? homes.homeOf(this, v) : undefined);
    if (b) return { b };
    const o = this.others(v).find((x) => is(x.name));
    return o ? { o } : null;
  }
  /** Gets there, however far it is. */
  private travel(v: Villager, there: There): boolean {
    const { p, b, o } = there;
    const go = () => (p ? this.walk(v, (x, _y, z) => Math.hypot(x - p.x, z - p.z) <= 4, p)
      : o ? this.walk(v, (x, y, z) => Math.abs(x - o.x) + Math.abs(z - o.z) <= 2 && Math.abs(y - o.y) <= 2, o)
      : homes.enter(this, v, b!) || builds.approach(this, v, b!, b!.afloat ? 6 : 2));
    if (go()) return true;
    // Shut in somewhere: squeeze out, and try once more.
    this.moveTo(v, [[v.x, v.y, v.z], this.freeSpot(v)]);
    return go();
  }
  /** Where someone has to be for what they have in mind, when it is not possible where they are. */
  private whereFor(v: Villager, action: string, target: string): There | null {
    const { state, island } = this, far = (q: { x: number; z: number }) => Math.hypot(q.x - v.x, q.z - v.z), nearest = <T extends { x: number; z: number }>(list: T[]) => list.sort((a, b) => far(a) - far(b))[0];
    const place = (list: Place[]) => { const p = nearest([...list]); return p && far(p) > 5 ? { p } : null; }, build = (b?: builds.Build) => (b && builds.boxGap(b, v.x, v.z) > 2 ? { b } : null);
    const own = (list: builds.Build[]) => list.find((b) => b.id === v.home) ?? nearest(list);
    if (!["gather", "cook", "craft"].includes(action) && target) {
      const there = this.named(v, action === "use_switch" ? target.replace(/^.*? of /, "") : target);
      if (there && !there.p) return there;
    }
    switch (action) {
      case "gather": {
        const res = Object.keys(island.resources).find((r) => new RegExp(`\\b${r}\\b`, "i").test(target));
        return res && !ground.gatherable(this, v).cannot.some((c) => c.startsWith(res)) ? place(island.places.filter((p) => p.resource === res)) : null;
      }
      case "answer_bottle": return place(island.places.filter((p) => p.has?.includes("bottles")));
      case "publish": return place(island.places.filter((p) => p.has?.includes("press")));
      case "read_news": case "look_up": case "check_weather": case "read_page": return place(island.places.filter((p) => p.has?.includes("radio")));
      case "cook": return build(own(state.builds.filter((b) => blocks.partsAt(b, island.blocks, "stove").length)));
      case "take_from_chest": return build(own(state.builds.filter((b) => Object.keys(b.store).some((k) => new RegExp(`\\b${k}\\b`, "i").test(target)))));
      case "put_in_chest": return build(own(state.builds.filter((b) => blocks.held(b) < blocks.chestRoom(b, island.blocks))));
      case "claim_home": return build(nearest(state.builds.filter((b) => this.done(b) && builds.freeBeds(this, b) > 0)));
      case "pick_up": { const pile = nearest(state.piles.filter((x) => !target || Object.keys(x.things).some((k) => same(k, target)))); return pile ? { o: pile as unknown as Villager } : null; }
      case "shelter": return build(own(homes.withRoom(this, v)));
      default: return null;
    }
  }
  /** Says why something was not possible, so that they can plan around it. */
  private whyNot(v: Villager, action: string): string {
    const works = ["gather", "build", "place_blocks", "craft"].includes(action);
    if (works && v.energy < 10) return "I am too tired and have to rest first";
    if (works && v.fullness <= 0) return "I am too hungry and have to eat first";
    if (["gather", "pick_up", "take_from_chest"].includes(action) && this.carried(v) >= this.island.carryLimit) return `I cannot carry more than ${this.island.carryLimit} things`;
    if (action === "publish" && v.printedOn === this.state.day) return "I have already printed something today";
    if (["craft", "build", "place_blocks", "cook", "eat", "give", "heal", "put_in_chest"].includes(action)) return `I do not have what it takes (I carry ${listItems(v.inventory) || "nothing"})`;
    return "that is not possible right now";
  }
  /** Goes to a place, into a building, or up to a person. */
  private go(v: Villager, target: string, does: gear.Does): string {
    const there = this.named(v, target);
    if (!there) return `I wanted to walk to "${target}", but there is no such place.`;
    const { p, b, o } = there, from = v.place, before = new Set(this.near(v));
    if (p && Math.hypot(p.x - v.x, p.z - v.z) <= 5) { does("go", ""); return `I am at the ${p.name}.`; }
    if (!this.travel(v, there)) return `I tried to get to ${target}, but found no way there.`;
    const inside = b && builds.roomAt(this, v)?.build === b, where = p ? `to the ${p.name}` : o ? `to ${o.name}` : `${inside ? "into" : "to"} "${b!.name}"`;
    does("go", `walked ${where}`, { from });
    const met = this.near(v).filter((x) => x !== v);
    for (const x of met) if (!before.has(x)) this.remember(x, `${v.name} arrived ${this.whereIs(p ?? b ?? o!)}.`);
    return `I walked ${where}${met.length ? ` and found ${met.map((x) => x.name).join(", ")} there` : ""}.`;
  }

  /** A custom is settled once more than half of the whole village is on one side. */
  private settle(c: Custom) {
    const majority = this.state.villagers.length / 2;
    if (c.supporters.length > majority) c.status = "adopted";
    else if (c.opponents.length > majority) c.status = "rejected";
    else return;
    const text = `The village ${c.status} the custom: ${c.text}`;
    this.emit({ kind: "custom_settled", actor: null, place: null, text, data: { custom: c.id, status: c.status } });
    for (const o of this.state.villagers) this.remember(o, text);
  }

  /** What the world does by itself, every quarter of an hour. */
  tick() {
    const s = this.state, { danger: rules } = this.island;
    s.time = Math.max(s.time, s.beat);
    s.beat += BEAT;
    const m = this.minute, dark = m - this.nightfall;
    if (m >= DAY) {
      if (this.config.danger) danger.dawn(this);
      this.startDay();
    } else if (dark === 0) {
      if (this.config.danger) danger.nightfall(this);
      else this.emit({ kind: "night", actor: null, place: null, text: `Night falls on day ${s.day}. The villagers go to bed and look back.` });
    }
    if (this.config.danger && dark > 0 && dark % rules.coldEvery === 0) danger.chill(this);
    if (m % 120 === 0) for (const b of s.builds) ground.harvest(this, b);
    if (m % 60 === 0) for (const v of this.people) v.fullness = clamp(v.fullness - this.island.hungerPerHour[v.asleep || v.bed ? "asleep" : "awake"], 0, 100);
    this.runBuilds();
  }

  startDay() {
    this.state.day++;
    if (this.minute < 0) this.setClock(this.state.day, this.island.hours.from);
    for (const v of this.state.villagers) v.asleep = false;
    for (const b of this.state.builds) {
      const made = listItems(b.made);
      b.made = {};
      if (made) this.emit({ kind: "machines", actor: null, place: this.nearest(b).id, text: `The machines of "${b.name}" gathered ${made} yesterday.` });
    }
    const fish = this.island.resources.fish!, more = this.state.builds.reduce((n, b) => n + (b.type && this.done(b) ? this.island.buildings[b.type]?.regrow?.fish ?? 0 : 0), 0);
    this.state.fish = clamp(this.state.fish + fish.regrow! + more, 0, fish.max!);
    ground.regrow(this);
    for (const v of this.everyone) { v.energy = Math.max(v.energy, homes.sleptWell(this, v) ? 100 : this.island.rest.morning); v.bed = undefined; }
    this.emit({ kind: "day", actor: null, place: null, text: `Day ${this.state.day} begins.` });
    guests.morning(this);
    family.morning(this);
  }
}
