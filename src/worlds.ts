import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { BUILDING, knownModel, PLANNING, type Planning, missingCredential, villagerId, villagerProblems, type Building, type Config, type Island, type VillagerConfig } from "./config.ts";
import { Ledger, Store } from "./db.ts";
import type { Outside } from "./outside.ts";
import { listModels, tryModel, Unreachable } from "./providers/index.ts";
import { Simulation, type SimMessage } from "./sim.ts";
import { clean } from "./text.ts";
import type { WorldState } from "./world.ts";

export interface WorldMeta {
  /** What the keeper calls this save. */
  name: string;
  /** What the villagers call their island. A copy keeps it. */
  island: string;
  created: number;
  copiedFrom: { name: string; day: number } | null;
  villagers: VillagerConfig[];
  /** Worlds from before there were blocks do not say, and have ready-made buildings only. */
  building?: Building;
  danger?: boolean;
  fighting?: boolean;
  planning?: Planning;
}
export interface WorldRules { building: Building; danger: boolean; fighting: boolean; planning: Planning }
export interface World { id: string; meta: WorldMeta; config: Config; store: Store; sim: Simulation }
/** A save from the first, smaller island. It is kept, but can not be opened any more. */
export interface OldWorld { id: string; meta: WorldMeta; day: number; played: number }
export type ModelChoice = Pick<VillagerConfig, "provider" | "model" | "price">;

/** A mistake the keeper can fix, in words meant for them. */
export class Refused extends Error {}

const planned = (p: Planning) => (p === "day" ? "From now on the villagers plan a whole day at a time." : "From now on the villagers plan a few steps at a time.");
const sentence = (s: string) => `${s[0]!.toUpperCase()}${s.slice(1)}.`;

/** All saved worlds. Each is one file; at most one is open, and only the open one runs. */
export class Worlds {
  readonly ledger: Ledger;
  onMessage: (id: string, m: SimMessage) => void = () => {};
  watchers: (id: string) => number = () => 0;
  private dir: string;
  private config: Config;
  private island: Island;
  private outside: Outside;
  private all = new Map<string, World>();
  private old = new Map<string, OldWorld>();
  private modelCache: { at: number; list: ReturnType<Worlds["findModels"]> } | null = null;

  constructor(dataDir: string, config: Config, island: Island, outside: Outside) {
    this.config = config;
    this.island = island;
    this.outside = outside;
    this.dir = join(dataDir, "worlds");
    mkdirSync(this.dir, { recursive: true });
    this.ledger = new Ledger(join(dataDir, "ledger.db"));
    this.adoptSingleVillage(join(dataDir, "village.db"));
    for (const file of readdirSync(this.dir).filter((f) => f.endsWith(".db"))) {
      try {
        this.load(file.slice(0, -3));
      } catch (e) {
        console.warn(`Skipped ${join(this.dir, file)}: ${(e as Error).message}`);
      }
    }
    const open = this.open;
    if (open) void open.sim.run();
  }

  /** The first version kept one village in village.db. It becomes the first world. */
  private adoptSingleVillage(old: string) {
    if (!existsSync(old)) return;
    const store = new Store(old);
    if (store.get("world")) {
      store.set("meta", { name: this.config.villageName, island: this.config.villageName, created: Date.now(), copiedFrom: null, villagers: this.config.villagers.map((v) => this.settle(v)) } satisfies WorldMeta);
    }
    const spent = store.usageToday(), used = !!store.get("meta");
    store.close();
    if (!used) return;
    const id = this.newId();
    renameSync(old, this.file(id));
    this.ledger.add(spent);
    this.ledger.openWorld = id;
  }

  private isDead(w: World, v: VillagerConfig) { return w.sim.village.state.graves.some((g) => g.id === villagerId(v.name)); }
  private newId() { return randomBytes(12).toString("base64url"); }
  private file(id: string) { return join(this.dir, `${id}.db`); }
  /** Copies a model's settings onto a villager, so later config edits do not change a world in progress. */
  private settle({ price, ...v }: VillagerConfig): VillagerConfig {
    const known = knownModel(this.config, v.provider, v.model);
    const effort = v.effort ?? known?.effort, maxOutputTokens = v.maxOutputTokens ?? known?.maxOutputTokens;
    return { ...v, ...(effort ? { effort } : {}), ...(maxOutputTokens ? { maxOutputTokens } : {}), ...(price && !known?.price ? { price } : {}) };
  }

  private load(id: string): World | null {
    const store = new Store(this.file(id));
    const meta = store.get<WorldMeta>("meta");
    if (!meta) { store.close(); throw new Error("it is not a saved world"); }
    const saved = store.get<WorldState>("world");
    if (saved && !saved.land) {
      this.old.set(id, { id, meta, day: saved.day, played: store.lastEventAt() ?? meta.created });
      store.close();
      return null;
    }
    // Prices follow the config, because providers change them.
    const villagers = meta.villagers.map((v) => {
      const price = knownModel(this.config, v.provider, v.model)?.price ?? v.price;
      return price ? { ...v, price } : v;
    });
    const config = { ...this.config, villageName: meta.island, villagers, building: meta.building ?? "buildings", danger: meta.danger ?? false, fighting: meta.fighting ?? false, planning: meta.planning ?? this.config.planning };
    const sim = new Simulation(config, this.island, store, this.outside, this.ledger);
    sim.onMessage = (m) => this.onMessage(id, m);
    sim.watchers = () => this.watchers(id);
    sim.onBirth = (c) => {
      config.villagers.push(c);
      meta.villagers.push(this.settle(c));
      store.set("meta", meta);
    };
    const world = { id, meta, config, store, sim };
    this.all.set(id, world);
    return world;
  }

  get(id: string): World | null { return this.all.get(id) ?? null; }
  list(): World[] { return [...this.all.values()]; }
  get open(): World | null { return this.get(this.ledger.openWorld ?? ""); }
  isOpen(id: string) { return this.ledger.openWorld === id; }
  private must(id: string): World {
    const w = this.get(id);
    if (this.old.has(id)) throw new Refused("That world was made for the old island and can no longer be opened.");
    if (!w) throw new Refused("That world no longer exists.");
    return w;
  }
  private name(given: unknown): string {
    const name = clean(given, 40);
    if (!name) throw new Refused("Give the world a name.");
    return name;
  }
  /** Refuses a line-up that cannot work. Only `chosen` villagers need their provider to be ready now. */
  private checkLineup(villagers: VillagerConfig[], chosen = villagers) {
    const problems = villagerProblems(villagers, this.config.providers);
    if (!problems.length) for (const v of chosen) {
      const missing = missingCredential(this.config.providers[v.provider]!);
      if (missing) problems.push(`${v.name} cannot use ${v.model}: ${missing}`);
    }
    if (problems.length) throw new Refused(problems.map(sentence).join(" "));
  }

  /** Reads the rules chosen for a world; anything left out stays as it was. */
  private rulesFrom(given: Partial<Record<keyof WorldRules, unknown>>, otherwise: WorldRules): WorldRules {
    const { building = otherwise.building, danger = otherwise.danger, fighting = otherwise.fighting, planning = otherwise.planning } = given;
    if (!BUILDING.includes(building as Building)) throw new Refused("Choose what the villagers can build.");
    if (typeof danger !== "boolean" || typeof fighting !== "boolean") throw new Refused("Choose how dangerous the nights are.");
    if (!PLANNING.includes(planning as Planning)) throw new Refused("Choose how far ahead the villagers plan.");
    return { building: building as Building, danger, fighting: danger && fighting, planning: planning as Planning };
  }

  create(name: unknown, villagers: VillagerConfig[], rules: Partial<Record<keyof WorldRules, unknown>> = {}): World {
    const meta: WorldMeta = { name: this.name(name), island: this.name(name), created: Date.now(), copiedFrom: null, villagers: villagers.map((v) => this.settle(v)), ...this.rulesFrom(rules, this.config) };
    this.checkLineup(meta.villagers);
    const id = this.newId();
    const store = new Store(this.file(id));
    store.set("meta", meta);
    store.close();
    return this.load(id)!;
  }

  /** Opens a world and leaves the current one paused, exactly where it was. */
  switchTo(id: string): World {
    const next = this.must(id), now = this.open;
    if (now === next) return next;
    if (now) { now.sim.setPaused(true); now.sim.stop(); }
    this.ledger.openWorld = id;
    void next.sim.run();
    this.onMessage(id, { type: "state" });
    return next;
  }

  rename(id: string, name: unknown) {
    const w = this.must(id);
    w.meta.name = this.name(name);
    w.store.set("meta", w.meta);
    this.onMessage(id, { type: "state" });
  }

  /** The same person with another model, and that model's own settings. */
  private recast({ effort: _e, maxOutputTokens: _m, price: _p, ...person }: VillagerConfig, to: ModelChoice): VillagerConfig { return this.settle({ ...person, provider: to.provider, model: to.model, ...(to.price ? { price: to.price } : {}) }); }
  /** Gives a villager in a living world another model. They keep who they are, and the story notes when it happened. */
  setModel(id: string, villager: string, to: ModelChoice) {
    const w = this.must(id), i = w.meta.villagers.findIndex((v) => villagerId(v.name) === villager), old = w.meta.villagers[i];
    if (!old || this.isDead(w, old)) throw new Refused("Nobody here has that name.");
    if (old.provider === to.provider && old.model === to.model) return;
    const next = this.recast(old, to);
    this.checkLineup(w.meta.villagers.map((v) => (v === old ? next : v)).filter((v) => !this.isDead(w, v)), [next]);
    const price = knownModel(this.config, next.provider, next.model)?.price ?? next.price, priced = price ? { ...next, price } : next;
    w.meta.villagers[i] = next;
    w.config.villagers = w.config.villagers.map((v) => (villagerId(v.name) === villager ? priced : v));
    w.store.set("meta", w.meta);
    w.sim.setModel({ ...priced });
    w.sim.notice(`${old.name} now runs on ${to.model} instead of ${old.model}. They keep their memories, and do not know.`, { villager, from: old.model, to: to.model });
  }
  /** Lets the villagers of a living world plan further ahead, or not so far. */
  setPlanning(id: string, planning: unknown) {
    const w = this.must(id), next = this.rulesFrom({ planning }, w.config).planning;
    if (next === w.config.planning) return;
    w.meta.planning = w.config.planning = next;
    w.store.set("meta", w.meta);
    w.sim.setPlanning(next);
    w.sim.notice(planned(next));
  }

  /** Saves a copy that can go its own way. Villagers named in `swaps` continue on another model. */
  async copy(id: string, name: unknown, swaps: Record<string, ModelChoice>, rules: Partial<Record<keyof WorldRules, unknown>> = {}): Promise<World> {
    const from = this.must(id);
    const changed: string[] = [];
    const villagers = from.meta.villagers.map((v) => {
      const s = Object.hasOwn(swaps, villagerId(v.name)) ? swaps[villagerId(v.name)]! : null;
      if (!s || (s.provider === v.provider && s.model === v.model)) return v;
      changed.push(`${v.name} now runs on ${s.model} instead of ${v.model}.`);
      return this.recast(v, s);
    });
    const newName = this.name(name), before = from.config, now = this.rulesFrom(rules, before);
    if (now.danger !== before.danger) changed.push(now.danger ? "From now on the nights are dangerous." : "From now on the nights are peaceful.");
    if (now.fighting !== before.fighting) changed.push(`From now on villagers ${now.fighting ? "can" : "cannot"} attack each other.`);
    if (now.building !== before.building) changed.push(`From now on the villagers can build with ${{ buildings: "ready-made buildings only", blocks: "blocks only", both: "ready-made buildings and blocks" }[now.building]}.`);
    if (now.planning !== before.planning) changed.push(planned(now.planning));
    const swapped = villagers.filter((v, i) => v !== from.meta.villagers[i]);
    if (swapped.length) this.checkLineup(villagers.filter((v) => !this.isDead(from, v)), swapped);
    await from.sim.idle();
    const copyId = this.newId();
    const day = from.sim.village.state.day;
    from.store.copyTo(this.file(copyId));
    const store = new Store(this.file(copyId));
    store.forgetVisitorsAndCosts();
    store.set("meta", { ...from.meta, name: newName, created: Date.now(), copiedFrom: { name: from.meta.name, day }, villagers, ...now } satisfies WorldMeta);
    store.set("paused", true);
    store.close();
    const copy = this.load(copyId)!;
    copy.sim.notice(`This world was copied from "${from.meta.name}" on day ${day}. ${changed.join(" ")}`.trim());
    return copy;
  }

  async remove(id: string) {
    if (!this.old.delete(id)) {
      const w = this.must(id);
      w.sim.stop();
      this.all.delete(id);
      await w.sim.idle();
      w.store.close();
    }
    if (this.isOpen(id)) this.ledger.openWorld = null;
    for (const end of ["", "-wal", "-shm"]) rmSync(this.file(id) + end, { force: true });
  }

  oldWorlds() {
    return [...this.old.values()].map(({ id, meta, day, played }) => ({ id, name: meta.name, old: true, open: false, day, played, copiedFrom: meta.copiedFrom, villagers: meta.villagers.map((v) => ({ id: villagerId(v.name), name: v.name, color: v.color, provider: v.provider, model: v.model })) }));
  }
  summary(w: World) {
    const s = w.store.get<WorldState>("world");
    return {
      id: w.id, name: w.meta.name, open: this.isOpen(w.id), running: w.sim.status === "running", day: s?.day ?? 1, started: !!s,
      played: w.store.lastEventAt() ?? w.meta.created, copiedFrom: w.meta.copiedFrom, building: w.config.building, danger: w.config.danger, fighting: w.config.fighting, planning: w.config.planning, ended: w.sim.status === "ended",
      villagers: w.config.villagers.filter((v) => !this.isDead(w, v)).map((v) => ({ id: villagerId(v.name), name: v.name, color: v.color, provider: v.provider, model: v.model })),
    };
  }

  /** Every provider with the models that can be chosen right now, or why it cannot be used. */
  models() {
    if (!this.modelCache || Date.now() - this.modelCache.at > 30_000) this.modelCache = { at: Date.now(), list: this.findModels() };
    return this.modelCache.list;
  }
  private findModels() {
    return Promise.all(Object.entries(this.config.providers).map(async ([name, p]) => {
      const known = [...(this.config.models ?? []), ...this.config.villagers].filter((m, i, a) => m.provider === name && a.findIndex((x) => x.provider === name && x.model === m.model) === i);
      let reason = missingCredential(p), listed: string[] = [];
      if (!reason) try {
        listed = await listModels(p);
      } catch (e) {
        // A server that answers but cannot list its models may still work.
        if (e instanceof Unreachable) reason = e.message;
      }
      const installed = listed.length ? known.filter((m) => listed.includes(m.model)) : known;
      return {
        provider: name, reason, paid: !!p.apiKeyEnv,
        models: reason ? [] : installed.map((m) => ({ model: m.model, price: m.price ?? null })),
        more: reason ? [] : listed.filter((m) => !known.some((k) => k.model === m)).sort(),
      };
    }));
  }

  async check(choices: ModelChoice[]) {
    return Promise.all(choices.slice(0, 12).map(async (c) => {
      const p = this.config.providers[c.provider];
      try {
        const problem = !p ? "unknown provider" : missingCredential(p);
        if (problem) throw new Error(problem);
        const { input, output } = await tryModel(p!, this.settle({ name: "check", color: "#000000", provider: c.provider, model: c.model }));
        const price = knownModel(this.config, c.provider, c.model)?.price;
        this.ledger.add({ usd: price ? (input * price.input + output * price.output) / 1e6 : 0, tokens: input + output, calls: 1 });
        return { provider: c.provider, model: c.model, ok: true, message: "" };
      } catch (e) {
        return { provider: c.provider, model: c.model, ok: false, message: (e as Error).message.slice(0, 200) };
      }
    }));
  }

  close() {
    for (const w of this.all.values()) w.sim.stop();
  }
}
