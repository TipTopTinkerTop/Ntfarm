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
  /** The bed they are lying in, until their next turn. */
  bed?: Spot;
  /** A real person from outside; `out` while they are not on the island, `down` until the morning after they were knocked out. */
  human?: boolean; out?: boolean; down?: boolean;
  /** Kept safe wherever they are, because their AI service is down. */
  sheltered?: boolean;
  /** Share of harm that reaches them this round, after fighting from a distance. */
  cover?: number;
  child?: boolean;
  /** The day a child arrived, and whose child they are. */
  born?: number;
  parents?: string[];
  stats: Record<string, number>;
}
/** Things lying on the ground. */
export interface Pile { x: number; y: number; z: number; place: string; things: Record<string, number> }
/** One step of what happened on the island, for the browser to play back: what, who, and the details. */
export type Act = [string, string | null, ...unknown[]];
export interface Custom { id: number; text: string; by: string; day: number; supporters: string[]; opponents: string[]; status: "proposed" | "adopted" | "rejected" }
export interface WorldState {
  day: number; round: number; next: number; seq: number;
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

export const ACTIONS = [
  "go", "gather", "eat", "cook", "rest", "give", "craft", "claim_home", "build", "place_blocks", "use_switch", "take_from_chest", "put_in_chest", "write_letter", "propose_custom", "support_custom", "oppose_custom",
  "answer_bottle", "publish", "read_news", "look_up", "check_weather", "read_page",
  "attack", "shelter", "heal", "pick_up", "raise_child", "wait",
] as const;
const BLOCK_ACTIONS = ["place_blocks", "use_switch", "take_from_chest", "put_in_chest"];
const DANGER_ACTIONS = ["attack", "shelter", "heal", "raise_child"];

const RECENT_LIMIT = 24;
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
  private acts: Act[] = [];
  private shown: number;
  private beyond: Beyond;

  constructor(config: Config, island: Island, saved: WorldState | null, emit: Emit, beyond: Beyond) {
    this.config = config;
    this.island = island;
    this.emit = emit;
    this.beyond = beyond;
    this.state = saved ?? {
      day: 1, round: 0, next: 0, seq: 0, villagers: [], away: [], guests: [], customs: [], creatures: [], graves: [], families: [], piles: [],
      land: { version: 0, gone: {}, picked: {}, dug: {} }, builds: [], fish: island.resources.fish!.max!,
    };
    const s = this.state;
    for (const g of (s.guests ??= [])) g.out = true;
    this.land = new Land(island, s.land);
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
      s.villagers.push(old ? { ...old, id, name: c.name, color: c.color, provider: c.provider, model: c.model } : this.newcomer(c));
    }
    s.away = known.filter((v) => !s.villagers.some((x) => x.id === v.id));
    if (s.next >= s.villagers.length) s.next = 0;
  }

  private newcomer(c: VillagerConfig, near: { x: number; z: number } = this.island.places[0]!): Villager {
    const [x, y, z] = this.freeSpot(near);
    return {
      id: villagerId(c.name), name: c.name, color: c.color, provider: c.provider, model: c.model,
      x, y, z, place: this.nearest({ x, z }).id, fullness: 80, energy: 100, health: 100, inventory: {}, links: [], recent: [], stats: {},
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

  play(...a: Act) { this.acts.push(a); }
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
  /** Walks to the nearest spot where `goal` holds. Returns false, without moving, when there is no way there. */
  walk(v: Villager, goal: (x: number, y: number, z: number) => boolean, toward: { x: number; z: number } | null = null, max = Infinity): boolean {
    const way = this.land.route([v.x, v.y, v.z], (x, y, z) => goal(x, y, z) && !this.taken(x, y, z, v), toward, { max });
    if (way && way.length > 1) this.moveTo(v, way);
    return !!way;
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

  /** Turns in a day, with those after dark. */
  get rounds() { return this.config.pace.roundsPerDay + (this.config.danger ? this.island.danger.nightRounds : 0); }
  get isNight() { return this.state.round >= this.config.pace.roundsPerDay; }
  get hour(): number {
    const { from, to } = this.island.hours, { roundsPerDay } = this.config.pace;
    // The dark hours are spread from the end of the day until dawn.
    if (this.isNight && this.config.danger) return (to + ((from + 24 - to) * (this.state.round - roundsPerDay)) / (this.island.danger.nightRounds + 1)) % 24;
    return from + ((to - from) * this.state.round) / this.config.pace.roundsPerDay;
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

  /** Everything this villager could do right now, with valid targets. */
  options(v: Villager): Option[] {
    const out: Option[] = [];
    const add = (action: string, hint: string, targets: string[] = []) => out.push({ action, targets, hint });
    const near = this.near(v).filter((o) => o !== v), here = this.nearBuilds(v), rules = this.island.blocks;
    const known = this.state.builds.filter((b) => !b.landmark).sort((a, b) => Number(b.id === v.home) - Number(a.id === v.home) || builds.boxGap(a, v.x, v.z) - builds.boxGap(b, v.x, v.z)).slice(0, 12);
    add("go", "walk to a place, a building or a person, however far", [...this.island.places.map((p) => p.name), ...known.map((b) => b.name), ...this.others(v).map((o) => o.name)]);
    if (v.energy >= 10 && this.carried(v) < this.island.carryLimit) {
      const { can, cannot } = ground.gatherable(this, v);
      if (can.length) add("gather", `walk to the nearest and work; target = what${cannot.length ? `. Also near, but not possible now: ${cannot.join(", ")}` : ""}`, can);
    }
    const foods = Object.keys(v.inventory).filter((k) => this.foodValue(k));
    if (foods.length) add("eat", "eat something you carry", foods);
    out.push(...homes.options(this, v));
    if (near.length && this.carried(v)) add("give", `give things away; target = who, text = what and how many (you carry ${listItems(v.inventory)})`, near.map((o) => o.name));
    out.push(...gear.options(this, v));
    const canWork = v.energy >= 10 && v.fullness > 0;
    if (canWork && this.config.building !== "blocks") {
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
    add("wait", "do nothing in particular");
    return out;
  }

  private pilesNear(v: Villager) { return this.state.piles.filter((p) => Math.hypot(p.x - v.x, p.z - v.z) <= this.island.hearing); }
  private chests(v: Villager) { return this.nearBuilds(v).filter((b) => blocks.chestRoom(b, this.island.blocks) > 0).sort((a, b) => Number(b.id === v.home) - Number(a.id === v.home)); }
  private switches(v: Villager) {
    return this.nearBuilds(v).flatMap((b) => blocks.usable(b, this.island.blocks).map((s) => ({ ...s, build: b, name: `${s.at} of ${b.name}` })));
  }

  /** Says something aloud. Returns those who heard it. */
  speak(v: Villager, words: string): Villager[] {
    const say = clean(words, 400), listeners = this.near(v).filter((o) => o !== v);
    if (!say) return [];
    this.emit({ kind: "say", actor: v.id, place: v.place, text: say });
    this.count(v, "said");
    for (const o of listeners) this.remember(o, `${v.name} said: "${say}"`);
    this.remember(v, listeners.length ? `I said to ${listeners.map((o) => o.name).join(", ")}: "${say}"` : `I said aloud, with nobody around: "${say}"`);
    return listeners;
  }

  /** Carries out one villager's turn. Whatever happened, or why it could not, goes into their memory. */
  async act(v: Villager, m: Move): Promise<string> {
    this.speak(v, m.say);
    v.sheltered = false;
    v.cover = v.bed = undefined;
    const note = await this.perform(v, m);
    if (note) this.remember(v, note);
    v.energy = clamp(v.energy - 2, 0, 100);
    v.fullness = clamp(v.fullness - this.island.hungerPerTurn, 0, 100);
    this.runBuilds();
    return note;
  }

  /** Lets the electricity in every build run for one turn. */
  runBuilds() {
    const rules = this.island.blocks;
    for (const b of this.state.builds) {
      const before = [...blocks.openDoors(b, rules)].join();
      const rang = blocks.run(b, rules, { hour: this.hour, present: this.people.filter((v) => builds.boxGap(b, v.x, v.z) <= 1).length });
      if (before !== [...blocks.openDoors(b, rules)].join()) builds.lay(this, b);
      // A bell that rings turn after turn is only news the first time.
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

  private async perform(v: Villager, m: Move): Promise<string> {
    const target = clean(m.target, 120);
    const rules = this.island.blocks, person = () => this.others(v).find((o) => same(o.name, target));
    const does = (kind: string, text: string, data?: Record<string, unknown>) => this.emit({ kind, actor: v.id, place: v.place, text, ...(data ? { data } : {}) });
    const option = this.options(v).find((o) => o.action === m.action);
    if (!option) return ACTIONS.includes(m.action as any) ? `I wanted to ${m.action.replaceAll("_", " ")}, but that is not possible here right now.` : "";

    switch (option.action) {
      case "go": return this.go(v, target, does);
      case "gather": {
        const res = option.targets.find((x) => same(x, target)) ?? option.targets.find((x) => new RegExp(`\\b${x}\\b`, "i").test(`${target} ${m.text}`)) ?? (target ? null : option.targets[0]!);
        return res ? ground.gather(this, v, res, does, m.at) : `I wanted to gather "${target}", but there is none within reach here.`;
      }
      case "rest": case "cook": case "claim_home": return homes.perform(this, v, option, m, does);
      case "craft": return gear.craft(this, v, option, m, does);
      case "eat": {
        const food = option.targets.find((f) => same(f, target)) ?? option.targets[0]!;
        this.take(v, food, 1);
        this.play("do", v.id, "eat");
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
        const now = (s.build.memory[s.at] ??= { on: false });
        now.on = s.part === "button" || !now.on;
        const what = s.part === "button" ? `pressed the button of "${s.build.name}"` : `turned the switch of "${s.build.name}" ${now.on ? "on" : "off"}`;
        this.play("do", v.id, "use");
        does("switch", what);
        return `I ${what}.`;
      }
      case "take_from_chest":
      case "put_in_chest": {
        const taking = option.action === "take_from_chest";
        const item = option.targets.find((x) => same(x, target)) ?? option.targets.find((x) => new RegExp(`\\b${x}\\b`, "i").test(`${target} ${m.text}`));
        if (!item) return `I looked for "${target}" to ${taking ? "take from" : "put in"} the chest, but there was none.`;
        const b = this.chests(v).find((x) => (taking ? x.store[item] : blocks.held(x) < blocks.chestRoom(x, rules)))!;
        this.walkUpTo(v, this.spotOf(b, blocks.partsAt(b, rules, "chest")[0]!));
        const [from, to] = taking ? [b.store, v.inventory] : [v.inventory, b.store];
        const room = taking ? this.island.carryLimit - this.carried(v) : blocks.chestRoom(b, rules) - blocks.held(b);
        const n = Math.min(from[item]!, room, Math.max(1, Number(/\d+/.exec(`${m.text} ${target}`)?.[0] ?? this.island.gatherAmount)));
        from[item]! -= n;
        if (!from[item]) delete from[item];
        to[item] = (to[item] ?? 0) + n;
        const what = taking ? `took ${n} ${item} from the chest of "${b.name}"` : `put ${n} ${item} in the chest of "${b.name}"`;
        this.play("do", v.id, "use");
        does("chest", what);
        for (const o of this.near(v)) if (o !== v) this.remember(o, `${v.name} ${what}.`);
        return `I ${what}.`;
      }
      case "write_letter": {
        const o = person();
        const text = clean(m.text, 700);
        if (!o) return `I wanted to write to "${target}", but nobody here has that name.`;
        if (!text) return "I sat down to write a letter but found no words.";
        this.count(v, "letters");
        does("letter", text, { to: o.id });
        this.remember(o, `A private letter from ${v.name}: "${text}"`);
        return `I wrote privately to ${o.name}: "${text}"`;
      }
      case "propose_custom": {
        const text = clean(m.text, 240);
        if (!text) return "I wanted to propose a custom but could not put it into words.";
        if (this.state.customs.some((c) => same(c.text, text))) return "That custom had already been proposed.";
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
        if (!this.beyond.answerBottle(b.id, v, text)) return "Someone had already answered that bottle.";
        this.count(v, "bottles");
        does("bottle_reply", text, { bottle: b.id, sender: b.sender, question: b.text });
        return `I answered a bottle from ${b.sender}, who wrote "${clip(b.text, 160)}". I replied: "${text}"`;
      }
      case "publish": {
        const body = clip(String(m.text ?? "").trim(), 1500);
        if (!body) return "I stood at the press with nothing to print.";
        const title = target || "Untitled";
        this.beyond.publish(v, title, body);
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
        try {
          const found = option.action === "read_news" ? await this.beyond.news()
            : option.action === "look_up" ? await this.beyond.lookUp(topic)
            : option.action === "check_weather" ? await this.beyond.weather()
            : await this.beyond.readPage(link!);
          if (found.links.length) v.links = found.links;
          this.count(v, "lookups");
          does("outside", label, { found: clip(found.text, 700), links: found.links });
          return `By the radio I ${label}. It said: ${clip(found.text, 1600)}`;
        } catch (e) {
          does("outside", `${label}, but the radio only crackled`, { problem: (e as Error).message });
          return "I tried the radio but only heard static.";
        }
      }
      default: return "";
    }
  }

  take(v: Villager, item: string, n: number) {
    v.inventory[item]! -= n;
    if (v.inventory[item]! <= 0) delete v.inventory[item];
  }

  spotOf(b: builds.Build, at: string) { const [x, y, z] = builds.cellOf(b, at); return { x, y, z }; }

  /** Goes to a place, into a building, or up to a person. */
  private go(v: Villager, target: string, does: gear.Does): string {
    const bare = target.replace(/^(the|to|to the)\s+/i, ""), is = (name: string) => same(name, target) || same(name, bare);
    const p = this.island.places.find((x) => is(x.name) || same(x.id, bare)), b = p ? undefined : this.state.builds.find((x) => is(x.name)) ?? (/^(my )?home$/i.test(bare) ? this.state.builds.find((x) => x.id === v.home) : undefined);
    const o = p || b ? undefined : this.others(v).find((x) => is(x.name));
    if (!p && !b && !o) return `I wanted to walk to "${target}", but there is no such place.`;
    const from = v.place, before = new Set(this.near(v)), there = p ?? b ?? o!;
    if (p && Math.hypot(p.x - v.x, p.z - v.z) <= 5) return `I was already at the ${p.name}.`;
    const travel = () => (p ? this.walk(v, (x, _y, z) => Math.hypot(x - p.x, z - p.z) <= 4, p)
      : o ? this.walk(v, (x, y, z) => Math.abs(x - o.x) + Math.abs(z - o.z) <= 2 && Math.abs(y - o.y) <= 2, o)
      : homes.enter(this, v, b!) || builds.approach(this, v, b!, b!.afloat ? 6 : 2));
    if (!travel()) {
      // Shut in somewhere: squeeze out, and try once more.
      const out = this.freeSpot(v);
      this.moveTo(v, [[v.x, v.y, v.z], out]);
      if (!travel()) return `I tried to get to ${target}, but found no way there.`;
    }
    const inside = b && builds.roomAt(this, v)?.build === b, where = p ? `to the ${p.name}` : o ? `to ${o.name}` : `${inside ? "into" : "to"} "${b!.name}"`;
    does("go", `walked ${where}`, { from });
    const met = this.near(v).filter((x) => x !== v);
    for (const x of met) if (!before.has(x)) this.remember(x, `${v.name} arrived ${this.whereIs(there)}.`);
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

  /** Moves the clock on one round. Returns true when the day is over. */
  endRound(): boolean {
    for (const b of this.state.builds) ground.harvest(this, b);
    if (this.config.danger && this.isNight) danger.prowl(this);
    this.state.round++;
    if (this.config.danger && this.state.round === this.config.pace.roundsPerDay) danger.nightfall(this);
    if (this.config.danger && this.state.round >= this.rounds) danger.dawn(this);
    return this.state.round >= this.rounds;
  }

  startDay() {
    this.state.day++;
    this.state.round = 0;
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
