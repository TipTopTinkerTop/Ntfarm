import * as yards from "./blocks.ts";
import * as danger from "./danger.ts";
import * as family from "./family.ts";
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
  place: string; fullness: number; energy: number;
  inventory: Record<string, number>;
  mind: Mind;
  recent: Memory[];
  links: Link[];
  printedOn?: number;
  /** Finished blocks in hand, by kind. */
  blocks?: Record<string, number>;
  health: number;
  /** Safe inside until their next turn. */
  sheltered?: boolean;
  /** Share of harm that reaches them this round, after fighting from a distance. */
  cover?: number;
  child?: boolean;
  /** The day a child arrived, and whose child they are. */
  born?: number;
  parents?: string[];
  stats: Record<string, number>;
}
export interface Building { id: number; type: string; name: string; place: string; founder: string; builders: string[]; missing: Record<string, number>; done: boolean }
export interface Custom { id: number; text: string; by: string; day: number; supporters: string[]; opponents: string[]; status: "proposed" | "adopted" | "rejected" }
export interface WorldState {
  day: number; round: number; next: number; seq: number;
  villagers: Villager[]; buildings: Building[]; customs: Custom[];
  /** Villagers who are not here now (no longer in the config, or their provider has no key). Kept so they can return. */
  away: Villager[];
  stock: Record<string, number>;
  /** Building yards that have been used, by place. */
  yards: Record<string, yards.Yard>;
  creatures: danger.Creature[];
  graves: danger.Grave[];
  families: family.Family[];
  /** Things lying on the ground, by place. */
  piles: Record<string, Record<string, number>>;
}
export interface Option { action: string; targets: string[]; hint: string }
export interface Move { thought: string; say: string; action: string; target: string; text: string }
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
  "go", "gather", "eat", "rest", "give", "build", "place_blocks", "use_switch", "take_from_chest", "put_in_chest", "write_letter", "propose_custom", "support_custom", "oppose_custom",
  "answer_bottle", "publish", "read_news", "look_up", "check_weather", "read_page",
  "attack", "shelter", "craft", "heal", "pick_up", "raise_child", "wait",
] as const;
const BLOCK_ACTIONS = ["place_blocks", "use_switch", "take_from_chest", "put_in_chest"];
const DANGER_ACTIONS = ["attack", "shelter", "craft", "heal", "raise_child"];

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
  private beyond: Beyond;

  constructor(config: Config, island: Island, saved: WorldState | null, emit: Emit, beyond: Beyond) {
    this.config = config;
    this.island = island;
    this.emit = emit;
    this.beyond = beyond;
    this.state = saved ?? {
      day: 1, round: 0, next: 0, seq: 0, villagers: [], away: [], buildings: [], customs: [], yards: {}, creatures: [], graves: [], families: [], piles: {},
      stock: Object.fromEntries(Object.entries(island.resources).map(([k, r]) => [k, r.max])),
    };
    // Worlds saved by earlier versions lack the newer parts.
    const s = this.state;
    s.yards ??= {}; s.creatures ??= []; s.graves ??= []; s.families ??= []; s.piles ??= {};
    for (const v of [...s.villagers, ...s.away]) v.health ??= 100;
    if (!config.danger) s.creatures = [];
    // New villagers join, missing ones go away with their lives intact, and the rest carry on.
    const known = [...this.state.villagers, ...this.state.away];
    this.state.villagers = config.villagers.map((c) => {
      const id = villagerId(c.name);
      const old = known.find((v) => v.id === id);
      const fixed = { id, name: c.name, color: c.color, provider: c.provider, model: c.model };
      return old ? { ...old, ...fixed, place: this.place(old.place) ? old.place : island.places[0]!.id } : this.newcomer(c);
    });
    this.state.away = known.filter((v) => !this.state.villagers.some((x) => x.id === v.id));
    if (this.state.next >= this.state.villagers.length) this.state.next = 0;
  }

  private newcomer(c: VillagerConfig): Villager {
    return {
      id: villagerId(c.name), name: c.name, color: c.color, provider: c.provider, model: c.model,
      place: this.island.places[0]!.id, fullness: 80, energy: 100, health: 100, inventory: {}, links: [], recent: [], stats: {},
      mind: { mood: "new here", identity: c.startingIdentity ?? "I have just arrived on this island. I do not know yet who I will be here.", beliefs: [], goals: [], relationships: {}, memories: [], diary: "" },
    };
  }
  /** Adds someone to a village that is already running. */
  join(c: VillagerConfig, place?: string): Villager {
    const v = this.newcomer(c);
    if (place) v.place = place;
    this.state.villagers.push(v);
    this.beyond.joined(c);
    return v;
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
  villager(id: string): Villager { return this.state.villagers.find((v) => v.id === id)!; }
  nameOf(id: string): string { return [...this.state.villagers, ...this.state.away, ...this.state.graves].find((v) => v.id === id)?.name ?? id; }
  at(place: string): Villager[] { return this.state.villagers.filter((v) => v.place === place); }
  private has(v: Villager, feature: string) { return !!this.place(v.place).has?.includes(feature); }
  count(v: Villager, stat: string, n = 1) { v.stats[stat] = (v.stats[stat] ?? 0) + n; }
  carried(v: Villager) { return Object.values(v.inventory).reduce((a, b) => a + b, 0); }

  /** How much fullness one piece gives, or 0 for things that are not food. */
  foodValue(item: string): number { return this.island.resources[item]?.food ?? this.island.danger.materials[item]?.food ?? 0; }
  /** Leaves things on the ground for whoever comes by. */
  drop(place: string, things: Record<string, number>) {
    const pile = (this.state.piles[place] ??= {});
    for (const [k, n] of Object.entries(things)) if (n > 0) pile[k] = (pile[k] ?? 0) + n;
  }
  /** Actions that exist in this world at all. */
  get actions(): string[] {
    return ACTIONS.filter((a) => (this.hasBlocks || !BLOCK_ACTIONS.includes(a)) && (this.config.danger || !DANGER_ACTIONS.includes(a)) && (a !== "build" || this.config.building !== "blocks") && (a !== "pick_up" || this.config.danger || Object.keys(this.state.piles).length > 0));
  }

  remember(v: Villager, text: string) {
    v.recent.push({ day: this.state.day, hour: this.hour, text });
    if (v.recent.length > RECENT_LIMIT) v.recent.splice(0, v.recent.length - RECENT_LIMIT);
  }
  /** Whether this world has blocks: to build with now, or left standing from before. */
  get hasBlocks() { return this.config.building !== "buildings" || Object.keys(this.state.yards).length > 0; }
  yard(place: string): yards.Yard | null { return this.state.yards[place] ?? null; }
  private others(v: Villager) { return this.state.villagers.filter((o) => o.id !== v.id); }

  /** Everything this villager could do right now, with valid targets. */
  options(v: Villager): Option[] {
    const out: Option[] = [];
    const add = (action: string, hint: string, targets: string[] = []) => out.push({ action, targets, hint });
    const here = this.place(v.place);
    add("go", "walk to another place", this.island.places.filter((p) => p.id !== v.place).map((p) => p.name));
    const res = here.resource;
    if (res && (this.state.stock[res] ?? 0) > 0 && v.energy >= 10 && (v.fullness > 0 || this.island.resources[res]?.food) && this.carried(v) < this.island.carryLimit) add("gather", `gather ${res} here`);
    const foods = Object.keys(v.inventory).filter((k) => this.foodValue(k));
    if (foods.length) add("eat", "eat something you carry", foods);
    add("rest", "recover energy");
    const present = this.others(v).filter((o) => o.place === v.place);
    if (present.length && this.carried(v)) add("give", `give things away; target = who, text = what and how many (you carry ${listItems(v.inventory)})`, present.map((o) => o.name));
    const canWork = v.energy >= 10 && v.fullness > 0;
    if (canWork && this.config.building !== "blocks") {
      const site = this.state.buildings.find((b) => b.place === v.place && !b.done);
      if (site) {
        if (Object.keys(site.missing).some((k) => v.inventory[k])) add("build", `add what you carry to the unfinished ${site.type} "${site.name}"`, [site.name]);
      } else {
        const startable = Object.entries(this.island.buildings).filter(([, r]) => Object.keys(r.needs).some((k) => v.inventory[k]));
        if (startable.length) add("build", "start a building here with what you carry (others can add the rest); target = type, text = the name you give it", startable.map(([k]) => k));
      }
    }
    if (this.config.danger) out.push(...danger.options(this, v), ...family.options(this, v));
    const pile = Object.keys(this.state.piles[v.place] ?? {});
    if (pile.length && this.carried(v) < this.island.carryLimit) add("pick_up", "pick up something from the ground", pile);
    const yard = this.yard(v.place), rules = this.island.blocks;
    if (canWork && this.config.building !== "buildings") {
      const able = Object.keys(v.blocks ?? {}).length || Object.values(rules.kinds).some((k) => Object.entries(k.needs).every(([m, n]) => (v.inventory[m] ?? 0) >= n));
      if (able || (yard && Object.keys(yard.blocks).length)) add("place_blocks", `build, change or remove blocks in the yard here${able ? "" : " (you carry nothing to make blocks from, so you can only remove)"}; target = a name for what you are making, text = the design`);
    }
    if (yard) {
      const hands = yards.usable(yard, rules);
      if (hands.length) add("use_switch", "flip a switch or press a button here; target = its position", hands.map((s) => s.at));
      const stored = Object.keys(yard.store).filter((k) => yard.store[k]);
      if (stored.length && this.carried(v) < this.island.carryLimit) add("take_from_chest", "take things from the chests here; target = what, text = how many", stored);
      if (this.carried(v) && yards.held(yard) < yards.chestRoom(yard, rules)) add("put_in_chest", "put things in the chests here for anyone to use; target = what, text = how many", Object.keys(v.inventory));
    }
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

  /** Carries out one villager's turn. Whatever happened, or why it could not, goes into their memory. */
  async act(v: Villager, m: Move): Promise<void> {
    const say = clean(m.say, 400);
    const from = v.place;
    if (say) {
      this.emit({ kind: "say", actor: v.id, place: from, text: say });
      this.count(v, "said");
      const listeners = this.at(from).filter((o) => o.id !== v.id);
      for (const o of listeners) this.remember(o, `${v.name} said: "${say}"`);
      this.remember(v, listeners.length ? `I said to ${listeners.map((o) => o.name).join(", ")}: "${say}"` : `I said aloud, with nobody around: "${say}"`);
    }
    v.sheltered = false;
    v.cover = undefined;
    const note = await this.perform(v, m);
    if (note) this.remember(v, note);
    v.energy = clamp(v.energy - 2, 0, 100);
    v.fullness = clamp(v.fullness - this.island.hungerPerTurn, 0, 100);
    this.runYards();
  }

  /** Lets the electricity in every yard run for one turn. */
  runYards() {
    for (const [id, yard] of Object.entries(this.state.yards)) {
      const rang = yards.run(yard, this.island.blocks, { hour: this.hour, present: this.at(id).length });
      // A bell that rings turn after turn is only news the first time.
      if (rang.length && !yard.ringing) {
        const words = [...new Set(rang.filter(Boolean))].join(" ");
        const text = `The bell at the ${this.place(id).name} rang${words ? `: "${words}"` : "."}`;
        this.emit({ kind: "bell", actor: null, place: id, text });
        for (const o of this.state.villagers) this.remember(o, text);
      }
      yard.ringing = rang.length > 0;
    }
  }
  /** Machines that have power do their work once a round. */
  private work() {
    for (const [id, yard] of Object.entries(this.state.yards)) {
      const res = this.place(id)?.resource, rules = this.island.blocks;
      if (!res) continue;
      const grown = yards.working(yard, rules, "grow").count;
      this.state.stock[res] = clamp(this.state.stock[res]! + grown, 0, this.island.resources[res]!.max);
      const n = Math.min(yards.working(yard, rules, "harvest").count, this.state.stock[res]!, yards.chestRoom(yard, rules) - yards.held(yard));
      if (n < 1) continue;
      this.state.stock[res]! -= n;
      yard.store[res] = (yard.store[res] ?? 0) + n;
      yard.made[res] = (yard.made[res] ?? 0) + n;
    }
  }

  private async perform(v: Villager, m: Move): Promise<string> {
    const target = clean(m.target, 120);
    const here = this.place(v.place);
    const person = () => this.others(v).find((o) => same(o.name, target));
    const does = (kind: string, text: string, data?: Record<string, unknown>) => this.emit({ kind, actor: v.id, place: v.place, text, ...(data ? { data } : {}) });
    const option = this.options(v).find((o) => o.action === m.action);
    if (!option) return ACTIONS.includes(m.action as any) ? `I wanted to ${m.action.replaceAll("_", " ")}, but that is not possible here right now.` : "";

    switch (option.action) {
      case "go": {
        const p = this.island.places.find((x) => same(x.name, target) || same(x.id, target));
        if (!p) return `I wanted to walk to "${target}", but there is no such place.`;
        if (p.id === v.place) return `I was already at the ${p.name}.`;
        v.place = p.id;
        does("go", `walked to the ${p.name}`, { from: here.id });
        const met = this.at(p.id).filter((o) => o.id !== v.id);
        for (const o of met) this.remember(o, `${v.name} arrived at the ${p.name}.`);
        return `I walked to the ${p.name}${met.length ? ` and found ${met.map((o) => o.name).join(", ")} there` : ""}.`;
      }
      case "gather": {
        const res = here.resource!;
        const n = Math.min(v.child ? 1 : this.island.gatherAmount, this.state.stock[res]!, this.island.carryLimit - this.carried(v));
        this.state.stock[res]! -= n;
        v.inventory[res] = (v.inventory[res] ?? 0) + n;
        v.energy = clamp(v.energy - 10, 0, 100);
        this.count(v, "gathered", n);
        does("gather", `gathered ${n} ${res}`);
        return `I gathered ${n} ${res} at the ${here.name}.`;
      }
      case "eat": {
        const food = option.targets.find((f) => same(f, target)) ?? option.targets[0]!;
        this.take(v, food, 1);
        v.fullness = clamp(v.fullness + this.foodValue(food), 0, 100);
        does("eat", `ate some ${food}`);
        return `I ate some ${food}.`;
      }
      case "rest": {
        const bonus = Math.max(0, ...this.state.buildings.filter((b) => b.done && b.place === v.place).map((b) => this.island.buildings[b.type]?.restBonus ?? 0));
        const yard = this.yard(v.place), warmth = yard ? yards.working(yard, this.island.blocks, "heat").kind?.restBonus ?? 0 : 0;
        v.energy = clamp(v.energy + 25 + Math.max(bonus, warmth), 0, 100);
        does("rest", "rested a while");
        return `I rested at the ${here.name}.`;
      }
      case "give": {
        const o = person();
        if (!o || o.place !== v.place) return `I wanted to give something to "${target}", but they are not here.`;
        const wanted = Object.keys(v.inventory).filter((k) => new RegExp(`\\b${k}\\b`, "i").test(m.text));
        if (!wanted.length) return "I wanted to give something away, but did not have what I had in mind.";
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
      case "build": return this.build(v, target, clean(m.text, 60), does);
      case "attack": case "shelter": case "craft": case "heal": return danger.perform(this, v, option, m, does);
      case "raise_child": return family.perform(this, v, option, m, does);
      case "pick_up": {
        const pile = this.state.piles[v.place]!, item = option.targets.find((x) => same(x, target)) ?? option.targets[0]!;
        const n = Math.min(pile[item]!, this.island.carryLimit - this.carried(v));
        pile[item]! -= n;
        if (!pile[item]) delete pile[item];
        if (!Object.keys(pile).length) delete this.state.piles[v.place];
        v.inventory[item] = (v.inventory[item] ?? 0) + n;
        does("gather", `picked up ${n} ${item}`);
        return `I picked up ${n} ${item} at the ${here.name}.`;
      }
      case "place_blocks": {
        // Small models sometimes write the design where the name belongs.
        const isDesign = (s: string) => /\d\s*,\s*\d+\s*,\s*\d/.test(s);
        const misplaced = isDesign(m.target);
        return this.placeBlocks(v, misplaced ? "" : clean(m.target, 40), misplaced && !isDesign(m.text) ? m.target : m.text, does);
      }
      case "use_switch": {
        const at = target.replace(/[()\s]/g, ""), yard = this.yard(v.place)!;
        const s = yards.usable(yard, this.island.blocks).find((x) => x.at === at);
        if (!s) return `I wanted to use a switch at "${target}", but there is none.`;
        const now = (yard.memory[at] ??= { on: false });
        now.on = s.part === "button" || !now.on;
        const what = s.part === "button" ? `pressed the button at ${at}` : `turned the switch at ${at} ${now.on ? "on" : "off"}`;
        does("switch", what);
        return `I ${what} at the ${here.name}.`;
      }
      case "take_from_chest":
      case "put_in_chest": {
        const yard = this.yard(v.place)!, taking = option.action === "take_from_chest";
        const item = option.targets.find((x) => same(x, target)) ?? option.targets.find((x) => new RegExp(`\\b${x}\\b`, "i").test(`${target} ${m.text}`));
        if (!item) return `I looked for "${target}" to ${taking ? "take from" : "put in"} the chest, but there was none.`;
        const [from, to] = taking ? [yard.store, v.inventory] : [v.inventory, yard.store];
        const room = taking ? this.island.carryLimit - this.carried(v) : yards.chestRoom(yard, this.island.blocks) - yards.held(yard);
        const n = Math.min(from[item]!, room, Math.max(1, Number(/\d+/.exec(`${m.text} ${target}`)?.[0] ?? this.island.gatherAmount)));
        from[item]! -= n;
        if (!from[item]) delete from[item];
        to[item] = (to[item] ?? 0) + n;
        const what = taking ? `took ${n} ${item} from the chests` : `put ${n} ${item} in the chests`;
        does("chest", what);
        for (const o of this.at(v.place)) if (o !== v) this.remember(o, `${v.name} ${what} at the ${here.name}.`);
        return `I ${what} at the ${here.name}.`;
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

  private build(v: Villager, target: string, name: string, does: (k: string, t: string, d?: Record<string, unknown>) => void): string {
    const here = this.place(v.place);
    let b = this.state.buildings.find((x) => x.place === v.place && !x.done);
    if (!b) {
      const type = Object.keys(this.island.buildings).find((t) => same(t, target));
      if (!type) return `I wanted to build "${target}", but nobody here knows how.`;
      const recipe = this.island.buildings[type]!;
      if (!Object.keys(recipe.needs).some((k) => v.inventory[k])) return `I had nothing useful for a ${type}; it takes ${listItems(recipe.needs)}.`;
      b = { id: ++this.state.seq, type, name: name || `${v.name}'s ${type}`, place: v.place, founder: v.id, builders: [], missing: { ...recipe.needs }, done: false };
      this.state.buildings.push(b);
      does("build", `started a ${type} called "${b.name}"`, { building: b.id });
    }
    const added: Record<string, number> = {};
    for (const k of Object.keys(b.missing)) {
      const n = Math.min(v.inventory[k] ?? 0, b.missing[k]!);
      if (n < 1) continue;
      this.take(v, k, n);
      added[k] = n;
      b.missing[k]! -= n;
      if (b.missing[k] === 0) delete b.missing[k];
    }
    if (!b.builders.includes(v.id)) b.builders.push(v.id);
    v.energy = clamp(v.energy - 10, 0, 100);
    this.count(v, "built", Object.values(added).reduce((a, n) => a + n, 0));
    does("build", `added ${listItems(added)} to "${b.name}"`, { building: b.id });
    if (Object.keys(b.missing).length === 0) {
      b.done = true;
      const who = b.builders.map((id) => this.nameOf(id)).join(", ");
      this.emit({ kind: "built", actor: null, place: b.place, text: `The ${b.type} "${b.name}" is finished, built by ${who}.`, data: { building: b.id } });
      for (const o of this.others(v)) this.remember(o, `The ${b.type} "${b.name}" at the ${here.name} was finished by ${who}.`);
      return `With ${listItems(added)} I finished the ${b.type} "${b.name}".`;
    }
    return `I added ${listItems(added)} to the ${b.type} "${b.name}". It still needs ${listItems(b.missing)}.`;
  }

  private placeBlocks(v: Villager, name: string, design: string, does: (k: string, t: string, d?: Record<string, unknown>) => void): string {
    const here = this.place(v.place), rules = this.island.blocks;
    const yard = this.yard(v.place) ?? yards.newYard();
    const hand = (v.blocks ??= {});
    const r = yards.build(yard, rules, design, hand, v.inventory);
    const trouble = r.problems.length ? ` Problems: ${r.problems.slice(0, 6).join(" ")}${r.problems.length > 6 ? ` And ${r.problems.length - 6} more.` : ""}` : "";
    const placed = yards.counts(r.placed), removed = yards.counts(r.removed);
    if (!placed && !removed) return `I changed nothing in the yard at the ${here.name}.${trouble || " The design held no new blocks."}`;
    this.state.yards[v.place] = yard;
    v.energy = clamp(v.energy - 10, 0, 100);
    const work = r.touched.length ? yards.nameWork(yard, r.touched, name, v, this.state.day) : "";
    this.count(v, "blocks", r.touched.length);
    this.count(v, "removed", Object.values(r.removed).reduce((a, n) => a + n, 0));
    const what = [placed && `placed ${placed} for "${work}"`, removed && `removed ${removed}`].filter(Boolean).join(" and ");
    does("blocks", what, { work, design: clip(design.trim(), 3000), problems: r.problems.slice(0, 6) });
    for (const o of this.at(v.place)) if (o !== v) this.remember(o, `${v.name} ${what} in the yard at the ${here.name}.`);
    return `I ${what} in the yard at the ${here.name}.${trouble}`;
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
    this.work();
    if (this.config.danger && this.isNight) danger.prowl(this);
    this.state.round++;
    if (this.config.danger && this.state.round === this.config.pace.roundsPerDay) danger.nightfall(this);
    if (this.config.danger && this.state.round >= this.rounds) danger.dawn(this);
    return this.state.round >= this.rounds;
  }

  startDay() {
    this.state.day++;
    this.state.round = 0;
    for (const [id, yard] of Object.entries(this.state.yards)) {
      const made = listItems(yard.made);
      yard.made = {};
      if (made) this.emit({ kind: "machines", actor: null, place: id, text: `Machines at the ${this.place(id).name} gathered ${made} yesterday.` });
    }
    const bonus: Record<string, number> = {};
    for (const b of this.state.buildings) {
      if (b.done) for (const [k, n] of Object.entries(this.island.buildings[b.type]?.regrow ?? {})) bonus[k] = (bonus[k] ?? 0) + n;
    }
    for (const [k, r] of Object.entries(this.island.resources)) {
      const perDay = (r.regrow + (bonus[k] ?? 0)) * 3;
      this.state.stock[k] = clamp((this.state.stock[k] ?? 0) + perDay, 0, r.max);
    }
    for (const v of this.state.villagers) v.energy = 100;
    this.emit({ kind: "day", actor: null, place: null, text: `Day ${this.state.day} begins.` });
    family.morning(this);
  }
}
