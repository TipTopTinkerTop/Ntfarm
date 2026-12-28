import { missingCredential, villagerId, type Config, type Island, type VillagerConfig } from "./config.ts";
import * as danger from "./danger.ts";
import type { Ledger, Store, VillageEvent } from "./db.ts";
import * as guests from "./guests.ts";
import { homeOf, refuge } from "./homes.ts";
import { parsePlan, parseReflection, planPrompt, planSchema, reactionPrompt, reactionSchema, REFLECTION_SCHEMA, reflectionPrompt, systemPrompt, type Thought } from "./mind.ts";
import type { Outside } from "./outside.ts";
import { Declined, makeThink, type Think } from "./providers/index.ts";
import { BUSY, DAY, Village, type Doing, type News, type Outcome, type Step, type Villager, type WorldState } from "./world.ts";

export type Status = "running" | "resting" | "paused" | "budget" | "unwatched" | "empty" | "ended" | "trouble";
export interface Problem { message: string; count: number; until: number }
export interface Clock { day: number; hour: number; /** Minutes on the island for each second here, right now. */ rate: number; /** Whoever time slows down for. */ slowFor: string[] }
export type SimMessage = ({ type: "acts" } & NonNullable<ReturnType<Village["takeActs"]>>) | { type: "event"; event: VillageEvent } | { type: "state" } | { type: "thinking"; ids: string[] } | ({ type: "clock" } & Clock);

/** Someone's AI at work. `news` is what made them think again, if anything did. */
interface Job { kind: "plan" | "reaction" | "reflection"; news: News[]; since: number }

const FRAME = 200; // milliseconds between looks at the clock
const PATIENCE = 10, SLOWEST = 0.05; // minutes someone may stand waiting for their AI before time slows down, and how slow it gets
const LISTEN = 10; // minutes someone waits for an answer after speaking
const GIVE_UP = 90; // stretches walked for one step
const LAST_HOUR = 60; // no new plans this late in the day
const WORK = new Set(["gather", "build", "place_blocks", "craft"]);
const GAP = 10, LONG_GAP = 60; // minutes between plans, and after a plan where nothing worked

/**
 * Runs a village. Everyone lives at the same time: bodies carry out plans on a shared clock, and minds are only asked
 * for a new plan, when something happens, and to look back at night.
 */
export class Simulation {
  config: Config;
  village: Village;
  store: Store;
  private ledger: Ledger;
  /** Villagers in the config whose provider is not ready. */
  waiting: { name: string; model: string; color: string; reason: string }[] = [];
  problems = new Map<string, Problem>();
  /** Whose AI is at work right now. */
  get thinking(): string[] { return [...this.jobs.keys()]; }
  private jobs = new Map<string, Job>();
  /** What has happened to someone that they have not thought about yet. */
  private news = new Map<string, News[]>();
  /** What bodies do by themselves when a creature is close, and how far each has come with what it is doing. */
  private reflexes = new Map<string, Step>();
  private doing = new Map<string, Doing>();
  /** Those who found no shelter for the night and lie down where they are. */
  private outdoors = new Set<string>();
  /** Those who are listening to the radio, which takes as long as it takes. */
  private away = new Set<string>();
  /** Lets only a few questions through to each provider at a time. */
  private gates = new Map<string, { free: number; line: (() => void)[] }>();
  private saveTimer: NodeJS.Timeout | null = null;
  private tellTimer: NodeJS.Timeout | null = null;
  watchers: () => number = () => 0;
  onMessage: (m: SimMessage) => void = () => {};
  /** A child was born, so the world's line-up has grown. */
  onBirth: (c: VillagerConfig) => void = () => {};
  private minds = new Map<string, Think>();
  private giveMind: (c: VillagerConfig) => void;
  private paused: boolean;
  private chosenSpeed: number;
  /** Changes whenever the loop starts or stops, so an old loop knows to end. */
  private loop = 0;
  private active = false;
  private passing = false;
  private whenIdle: (() => void)[] = [];
  private wake: () => void = () => {};

  constructor(config: Config, island: Island, store: Store, outside: Outside, ledger: Ledger, thinkFor?: (c: VillagerConfig, village: Village) => Think) {
    this.store = store;
    this.ledger = ledger;
    const saved = store.get<WorldState>("world"), dead = new Set(saved?.graves?.map((g) => g.id));
    const ready: VillagerConfig[] = [];
    for (const v of config.villagers) {
      if (dead.has(villagerId(v.name))) continue;
      const reason = thinkFor ? null : missingCredential(config.providers[v.provider]!);
      if (reason) this.waiting.push({ name: v.name, model: v.model, color: v.color, reason });
      else ready.push(v);
    }
    this.config = { ...config, villagers: ready };
    // A new village starts paused, so nothing is spent before its keeper says so.
    this.paused = store.get<boolean>("paused") ?? true;
    this.chosenSpeed = store.get<number>("speed") ?? config.pace.speed;
    this.giveMind = (c) => {
      const id = villagerId(c.name);
      this.minds.set(id, thinkFor ? thinkFor(c, this.village) : makeThink(config.providers[c.provider]!, c, this.village, id));
    };
    this.village = new Village(this.config, island, saved,
      (e) => this.log({ ...e, data: e.data ?? null }),
      {
        afloat: () => store.afloat(),
        answerBottle: (id, by, reply) => store.answerBottle(id, by.name, reply),
        publish: (by, title, body) => {
          const post = store.addPost({ day: this.village.state.day, author: by.id, title, body, status: config.feed.holdForReview ? "held" : "public" });
          this.log({ kind: "publish", actor: by.id, place: by.place, text: `printed "${title}"`, data: { post: post.id, title, body } });
        },
        news: () => outside.news(),
        lookUp: (t) => outside.lookUp(t),
        weather: () => outside.weather(),
        readPage: (l) => outside.readPage(l),
        joined: (c) => { this.config.villagers.push(c); this.giveMind(c); this.onBirth(c); },
      });
    this.village.stir = (v, news) => this.stir(v, news);
    this.village.startle = (v) => this.startle(v);
    ready.forEach(this.giveMind);
  }

  private log(e: { kind: string; actor: string | null; place: string | null; text: string; data: Record<string, unknown> | null }) {
    const s = this.village.state;
    this.onMessage({ type: "event", event: this.store.addEvent({ ...e, day: s.day, hour: this.village.hour }) });
  }
  /** Notes something in the story that villagers do not know about. */
  notice(text: string, data: Record<string, unknown> | null = null) { this.log({ kind: "notice", actor: null, place: null, text, data }); }

  // Running

  /** The speed the keeper chose, in minutes on the island for each second here. */
  get speed() { return this.chosenSpeed; }
  private get usedUp() {
    const used = this.ledger.today(), { dailyUsd, dailyTokens } = this.config.budget;
    return (dailyUsd > 0 && used.usd >= dailyUsd) || (dailyTokens > 0 && used.tokens >= dailyTokens);
  }
  get status(): Status {
    const s = this.village.state;
    if (!s.villagers.length) return s.graves.length && !s.away.length ? "ended" : "empty";
    if (!this.active) return "resting";
    if (this.paused) return "paused";
    if (this.usedUp) return "budget";
    if (this.config.pace.runOnlyWhenWatched && this.watchers() === 0) return "unwatched";
    if (s.villagers.every((v) => this.resting(v))) return "trouble";
    return "running";
  }
  /** Whether someone's AI has failed and is left alone for a while. */
  private resting(v: Villager) { return (this.problems.get(v.id)?.until ?? 0) > Date.now(); }

  setPaused(p: boolean) {
    this.paused = p;
    this.store.set("paused", p);
    if (!p) this.problems.clear();
    this.wake();
    this.onMessage({ type: "state" });
  }
  setSpeed(minutes: number) {
    this.chosenSpeed = minutes;
    this.store.set("speed", minutes);
    this.wake();
    this.onMessage({ type: "state" });
  }
  /** How many AI calls the whole village has made for each day on the island, or null before there is a day to judge by. */
  get callsPerDay() {
    const { calls, time } = this.village.state;
    return calls && time - calls.since >= DAY ? (calls.n * DAY) / (time - calls.since) : null;
  }
  setPlanning(planning: Config["planning"]) { this.config.planning = planning; this.village.state.calls = undefined; this.onMessage({ type: "state" }); }
  /** Lets a villager carry on with another model, from this very moment. Also lets in someone whose provider was missing. */
  setModel(c: VillagerConfig) {
    const id = villagerId(c.name), here = this.village.state.villagers.find((v) => v.id === id), i = this.config.villagers.findIndex((x) => villagerId(x.name) === id);
    if (i >= 0) this.config.villagers[i] = c; else this.config.villagers.push(c);
    this.waiting = this.waiting.filter((w) => villagerId(w.name) !== id);
    this.giveMind(c);
    this.problems.delete(id);
    this.jobs.delete(id); // an answer from the model they had before no longer counts
    if (here) this.village.recast(here, c); else this.village.admit(c);
    this.settled();
    this.changed();
    this.onMessage({ type: "state" });
  }

  /** How fast time passes now. It slows down while someone stands waiting for their AI, so slow models are not left behind. */
  get clock(): Clock {
    const { village } = this, s = village.state, running = this.status === "running";
    const slow = s.villagers.map((v) => ({ v, lost: this.lost(v) })).filter((x) => x.lost > PATIENCE), most = Math.max(0, ...slow.map((x) => x.lost));
    const brake = Math.max(SLOWEST, Math.min(1, 1 - (most - PATIENCE) / (PATIENCE * 2)));
    const quiet = s.villagers.every((v) => v.asleep) && !s.guests.some(guests.present);
    return { day: s.day, hour: village.hour, rate: running ? this.chosenSpeed * (quiet ? this.config.pace.asleep : 1) * brake : 0, slowFor: running ? slow.map((x) => x.v.id) : [] };
  }
  /** Minutes someone has stood waiting for an answer from their AI. */
  private lost(v: Villager) {
    const job = this.jobs.get(v.id);
    return job && !v.asleep && !this.reflexes.has(v.id) && this.held(v) ? this.village.state.time - Math.max(job.since, v.free) : 0;
  }

  /** Runs until stop(). Only the open world runs. */
  async run() {
    const mine = ++this.loop;
    this.active = true;
    let last = this.status, before = Date.now(), told = 0, rate = -1;
    while (this.loop === mine) {
      const now = Date.now(), seconds = Math.min(1, (now - before) / 1000), status = this.status, clock = this.clock;
      before = now;
      if (status !== last) this.onMessage({ type: "state" });
      last = status;
      if (status === "running" && !this.passing) {
        this.advance(this.village.state.time + seconds * clock.rate);
        this.wakeMinds();
      }
      if (now - told > 2000 || Math.abs(clock.rate - rate) > Math.max(rate, clock.rate) * 0.25) { told = now; rate = clock.rate; this.onMessage({ type: "clock", ...clock }); }
      await new Promise<void>((r) => { const t = setTimeout(r, status === "running" ? FRAME : 1000); this.wake = () => { clearTimeout(t); r(); }; });
    }
  }
  stop() {
    this.loop++;
    this.active = false;
    for (const v of this.village.state.guests) guests.leave(this.village, v);
    this.save();
    this.show();
    this.wake();
    this.onMessage({ type: "state" });
  }
  /** Resolves once nobody is thinking and everything is saved. */
  async idle(): Promise<void> {
    while (this.passing || this.jobs.size || this.away.size) await new Promise<void>((r) => this.whenIdle.push(r));
    if (this.saveTimer) this.save();
  }
  private settled() { if (!this.passing && !this.jobs.size && !this.away.size) for (const done of this.whenIdle.splice(0)) done(); }

  private save() {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    if (this.tellTimer) clearTimeout(this.tellTimer);
    this.saveTimer = this.tellTimer = null;
    this.store.set("world", this.village.state);
  }
  /** Something is different: watchers hear of it soon, and it is saved a little later. */
  private changed() {
    if (!this.active) return;
    this.saveTimer ??= setTimeout(() => this.save(), 4000);
    this.tellTimer ??= setTimeout(() => { this.tellTimer = null; this.onMessage({ type: "state" }); }, 1500);
  }
  private tellThinking() { this.onMessage({ type: "thinking", ids: this.thinking }); }
  /** Tells whoever is watching what happened in the land. */
  private show() { const acts = this.village.takeActs(); if (acts) this.onMessage({ type: "acts", ...acts }); }

  /** Lets time pass by itself, waiting for every answer on the way. For taking a small step while the world is paused. */
  async pass(minutes: number): Promise<void> {
    if (this.passing) return;
    this.passing = true;
    const s = this.village.state, end = s.time + minutes;
    try {
      for (;;) {
        if (!this.usedUp) this.wakeMinds();
        while (this.jobs.size || this.away.size) await new Promise<void>((r) => this.whenQuiet.push(r));
        if (s.time >= end || !s.villagers.length || this.usedUp) break;
        this.advance(Math.min(end, Math.max(s.time, this.nextEvent())));
      }
    } finally {
      this.passing = false;
      this.save();
      this.settled();
      this.onMessage({ type: "state" });
    }
  }
  private whenQuiet: (() => void)[] = [];
  private quiet() { if (!this.jobs.size && !this.away.size) for (const go of this.whenQuiet.splice(0)) go(); }

  // The clock

  /** Whether someone's body has something to do as soon as it is free. */
  private ready(v: Villager) { return !v.asleep && !this.away.has(v.id) && (this.reflexes.has(v.id) || (!this.held(v) && (this.bedtime(v) || this.left(v) > 0))); }
  private left(v: Villager) { return v.plan ? v.plan.steps.length - v.plan.done : 0; }
  /** Whoever is thinking stands still, and so does whoever waits for their answer. */
  private held(v: Villager) {
    const job = this.jobs.get(v.id), { time } = this.village.state;
    if (job) return job.news[0]?.kind !== "dusk";
    return [...this.jobs.values()].some((j) => time - j.since < LISTEN && j.news.some((n) => n.kind === "spoken" && n.from === v));
  }
  /** In peaceful worlds everyone goes to bed when it gets dark. Elsewhere they first finish what they planned. */
  private bedtime(v: Villager) {
    const { village } = this, left = this.left(v);
    return village.isNight ? !this.config.danger || !left : !left && village.minute >= village.nightfall - LAST_HOUR;
  }
  /** When someone who has nothing to do is asked again. */
  private askAt(v: Villager) { return v.asked === undefined ? 0 : v.asked + (v.plan && !v.plan.well ? LONG_GAP : GAP); }
  private nextEvent(): number {
    const { state } = this.village;
    return Math.min(state.beat, ...state.creatures.map((c) => c.free), ...state.villagers.map((v) => (this.ready(v) ? v.free : v.asleep || this.resting(v) ? Infinity : Math.max(state.time + 0.1, this.askAt(v)))));
  }
  /** Lets the world and everyone in it move on, in the order things happen. */
  private advance(to: number) {
    const { village } = this, s = village.state, from = s.time;
    for (;;) {
      const creature = s.creatures.reduce<danger.Creature | null>((a, c) => (!a || c.free < a.free ? c : a), null);
      const body = s.villagers.filter((v) => this.ready(v)).reduce<Villager | null>((a, v) => (!a || v.free < a.free ? v : a), null);
      const next = Math.min(s.beat, creature?.free ?? Infinity, body?.free ?? Infinity);
      if (next > to || !s.villagers.length) break;
      s.time = Math.max(s.time, next);
      if (s.beat <= next) this.beat();
      else if (creature && creature.free <= next) danger.stalk(village, creature);
      else this.move(body!);
    }
    s.time = Math.max(s.time, Math.min(to, s.beat));
    if (s.time !== from) { this.show(); this.changed(); }
  }
  private beat() {
    const { village } = this, s = village.state, day = s.day;
    village.tick();
    if (s.day !== day) for (const v of s.villagers) { v.plan = undefined; v.free = s.time; this.outdoors.delete(v.id); this.doing.delete(v.id); }
    if (this.config.danger && village.minute === village.nightfall - LAST_HOUR) {
      for (const v of s.villagers) if (!v.asleep) this.stir(v, { kind: "dusk", text: "It will be dark in an hour." });
    }
  }

  // Bodies

  /** Carries on with whatever someone is doing. Long ways and long work are cut into stretches, so that things can happen in between. */
  private move(v: Villager) {
    const { village } = this, s = village.state, reflex = this.reflexes.get(v.id), bed = !reflex && this.bedtime(v);
    if (bed && this.left(v)) v.plan = undefined;
    // Whoever is too tired for the next piece of work rests first, without being asked.
    if (!reflex && !bed && v.energy < 10 && WORK.has(v.plan!.steps[v.plan!.done]!.action)) v.plan!.steps.splice(v.plan!.done, 0, { action: "rest", target: "", text: "" });
    const step: Step = reflex ?? (bed ? { action: this.config.danger && !v.child && !homeOf(village, v) && !this.outdoors.has(v.id) ? "shelter" : "rest", target: "", text: "" } : v.plan!.steps[v.plan!.done]!);
    const key = JSON.stringify([reflex ? "reflex" : bed ? "bed" : `${v.plan!.made} ${v.plan!.done}`, step.action, step.target]), known = this.doing.get(v.id);
    const now: Doing = known?.key === key ? known : { who: v, key, legs: 0 };
    this.doing.set(v.id, now);
    let r: Outcome | Promise<Outcome> | null = null;
    village.timed = now;
    village.spent = 0;
    try { r = village.attempt(v, step); } catch (e) { if (e !== BUSY) throw e; } finally { village.timed = null; }
    v.free = s.time + Math.max(0.2, village.spent);
    if (this.resting(v)) v.sheltered = true; // nobody should die because their AI service is down
    if (!r) {
      if (++now.legs < GIVE_UP) return;
      r = { note: `I gave up on what I was doing (${step.action.replaceAll("_", " ")}${step.target ? ` ${step.target}` : ""}); it took too long.`, ok: false };
      village.remember(v, r.note);
    }
    if (!(r instanceof Promise)) return this.finished(v, step, r, !!reflex, bed);
    this.away.add(v.id);
    void r.then((x) => { v.free = Math.max(v.free, s.time); this.finished(v, step, x, false, false); }).finally(() => { this.away.delete(v.id); this.show(); this.changed(); this.quiet(); this.settled(); });
  }
  private finished(v: Villager, step: Step, { note, ok }: Outcome, reflex: boolean, bed: boolean) {
    const { village } = this;
    this.doing.delete(v.id);
    if (!village.state.villagers.includes(v)) return;
    if (reflex) {
      this.reflexes.delete(v.id);
      if (step.action === "shelter" && !ok) this.outdoors.add(v.id);
      if (danger.threat(village, v)) return this.startle(v);
      this.stir(v, { kind: "danger", text: `A creature came close, and you ${{ attack: "fought it", shelter: "took shelter" }[step.action] ?? "ran from it"}.` });
      return;
    }
    if (bed && step.action === "shelter" && !ok) { this.outdoors.add(v.id); return; }
    if (bed || (step.action === "rest" && village.isEvening) || (step.action === "shelter" && ok && village.isNight)) return this.sleep(v);
    if (!v.plan) return;
    v.plan.done++;
    if (ok) v.plan.well++;
    else if (this.left(v)) this.stir(v, { kind: "failed", text: note || `You could not ${step.action.replaceAll("_", " ")}.` });
  }
  private sleep(v: Villager) {
    const s = this.village.state;
    v.asleep = true;
    v.plan = undefined;
    v.free = s.day * DAY;
  }
  /** A creature is upon someone. Their body does at once what they decided when they last made a plan. */
  private startle(v: Villager) {
    const { village } = this, foe = danger.threat(village, v);
    if (v.human || !foe || this.reflexes.has(v.id) || this.away.has(v.id)) return;
    const guard = v.guard ?? "shelter";
    this.reflexes.set(v.id, guard === "fight" ? { action: "attack", target: `${foe.kind} ${foe.id}`, text: "" } : { action: guard === "shelter" && !this.outdoors.has(v.id) && refuge(village, v) ? "shelter" : "flee", target: "", text: "" });
    this.doing.delete(v.id);
    v.asleep = false;
    v.free = Math.min(v.free, village.state.time + 0.2);
  }

  // Minds

  /** Something happened to someone. Not everything is worth stopping for: talk and setbacks only a few times a day. */
  private stir(v: Villager, news: News) {
    const { village } = this, s = village.state, rules = village.island.planning[this.config.planning];
    if (v.human || !s.villagers.includes(v)) return;
    if (news.kind === "spoken" || news.kind === "failed") {
      if (v.asleep) return;
      if (v.reacted?.day !== s.day) v.reacted = { day: s.day, spoken: 0, failed: 0 };
      if (v.reacted[news.kind]++ >= rules[news.kind]) return;
    }
    if (news.kind === "danger" && v.asked !== undefined && s.time - v.asked < LONG_GAP / 2) return;
    this.news.set(v.id, [...(this.news.get(v.id) ?? []), news].slice(-4));
  }
  /** Asks everyone who has something to think about. */
  private wakeMinds() {
    const { village } = this, s = village.state;
    for (const v of s.villagers) {
      if (this.jobs.has(v.id)) continue;
      if (this.resting(v)) { v.sheltered = true; continue; }
      if (this.reflexes.has(v.id) || this.away.has(v.id)) continue;
      const news = this.news.get(v.id), behind = v.asleep ? s.day : s.day - 1;
      if (news && !v.asleep) { this.news.delete(v.id); void this.think(v, "reaction", news); }
      else if ((v.lookedBack ??= s.day - 1) < behind) void this.think(v, "reflection", [], behind);
      else if (!v.asleep && !this.left(v) && !this.bedtime(v) && s.time >= Math.max(v.free, this.askAt(v))) void this.think(v, "plan", []);
    }
  }
  private async think(v: Villager, kind: Job["kind"], news: News[], day = 0) {
    const { village } = this, s = village.state, job: Job = { kind, news, since: s.time };
    this.jobs.set(v.id, job);
    this.tellThinking();
    // Whoever has died meanwhile, or has another model by now, says nothing more.
    const gone = () => this.jobs.get(v.id) !== job || !s.villagers.includes(v);
    try {
      if (kind === "reflection") {
        const text = await this.ask(v, kind, REFLECTION_SCHEMA, () => reflectionPrompt(village, v, day));
        if (gone()) return;
        v.mind = parseReflection(text, village, v);
        v.lookedBack = day;
        this.store.saveSnapshot(v.id, day, v.mind, v.model);
        this.log({ kind: "diary", actor: v.id, place: v.place, text: v.mind.diary, data: { mood: v.mind.mood } });
      } else {
        const text = kind === "plan" ? await this.ask(v, kind, planSchema(village), () => planPrompt(village, v, this.store.afloat())) : await this.ask(v, kind, reactionSchema(village), () => reactionPrompt(village, v, this.store.afloat(), news));
        if (gone()) return;
        const t = parsePlan(text, village);
        v.asked = s.time;
        this.decide(v, t, kind, news);
      }
      this.problems.delete(v.id);
    } catch (e) {
      if (gone()) return;
      if (e instanceof Declined) {
        village.remember(v, "My mind went quiet for a while.");
        v.asked = s.time + LONG_GAP;
        if (kind === "reflection") v.lookedBack = day;
      } else this.trouble(v, e as Error);
      v.sheltered = true;
      const from = news.find((n) => n.kind === "guest")?.from;
      if (from) this.log({ kind: "quiet", actor: v.id, place: v.place, text: `looked at ${from.name}, but found no words`, data: null });
    } finally {
      if (this.jobs.get(v.id) === job) this.jobs.delete(v.id);
      v.free = Math.max(v.free, s.time);
      this.show();
      this.changed();
      if (!this.active && !this.passing) this.save();
      this.tellThinking();
      this.quiet();
      this.settled();
    }
  }
  /** Says what they want to say, and takes up the new plan if there is one. */
  private decide(v: Villager, t: Thought, kind: Job["kind"], news: News[]) {
    const { village } = this, s = village.state, from = news.findLast((n) => n.from)?.from, guest = news.find((n) => n.kind === "guest")?.from;
    if (t.thought) this.log({ kind: "thought", actor: v.id, place: v.place, text: t.thought, data: null });
    if (t.guard) v.guard = t.guard;
    if (kind === "plan" || (!t.keep && t.steps.length)) {
      v.plan = { goal: t.goal, steps: t.steps.slice(0, village.island.planning[this.config.planning].steps), done: 0, well: 0, made: s.time };
      this.doing.delete(v.id);
      v.free = s.time; // whatever they were doing is left as it is
      if (t.steps.length) this.log({ kind: "plan", actor: v.id, place: v.place, text: t.goal || "one thing at a time", data: { steps: v.plan.steps.map(({ action, target }) => ({ action, target })), changed: kind === "reaction" } });
    }
    if (t.say) village.speak(v, t.say, from?.id);
    else if (guest) this.log({ kind: "quiet", actor: v.id, place: v.place, text: `looked at ${guest.name}, but said nothing`, data: null });
  }

  private async ask(v: Villager, schemaName: string, schema: Record<string, unknown>, prompt: () => string): Promise<string> {
    const c = this.config.villagers.find((x) => villagerId(x.name) === v.id)!, think = this.minds.get(v.id)!, { model } = v, free = await this.gate(c.provider);
    try {
      // Written as late as possible, so that it says how things are now.
      const r = await think({ system: systemPrompt(this.village, v), prompt: prompt(), schemaName, schema });
      const usd = c.price ? (r.input * c.price.input + r.output * c.price.output) / 1e6 : 0;
      const s = this.village.state;
      s.calls ??= { since: s.time, n: 0 };
      s.calls.n++;
      this.store.addUsage(v.id, model, r.input, r.output, usd);
      this.ledger.add({ usd, tokens: r.input + r.output, calls: 1 });
      return r.text;
    } finally { free(); }
  }
  /** Waits for a turn with a provider. A server of your own usually has room for one question at a time. */
  private async gate(provider: string): Promise<() => void> {
    const p = this.config.providers[provider]!;
    let g = this.gates.get(provider);
    if (!g) this.gates.set(provider, (g = { free: p.atOnce ?? (p.type === "scripted" ? Infinity : p.apiKeyEnv ? 6 : 1), line: [] }));
    const gate = g;
    if (gate.free > 0) gate.free--; else await new Promise<void>((r) => gate.line.push(r));
    return () => { const next = gate.line.shift(); if (next) next(); else gate.free++; };
  }
  /** A failing model is left alone for longer each time, and never blocks the others. */
  private trouble(v: Villager, e: Error) {
    const count = (this.problems.get(v.id)?.count ?? 0) + 1;
    const pause = Math.min(3600, 15 * 2 ** count);
    const message = [e.message, (e.cause as Error | undefined)?.message].filter(Boolean).join(": ").slice(0, 300);
    this.problems.set(v.id, { message, count, until: Date.now() + pause * 1000 });
    console.warn(`${v.name} (${v.model}): ${message}`);
  }

  // Real people

  /** Lets someone from outside do something right away. */
  async visit<T>(what: (village: Village) => T | Promise<T>, quiet = false): Promise<T> {
    try { return await what(this.village); }
    finally {
      this.show();
      this.changed();
      if (!quiet) this.onMessage({ type: "state" });
    }
  }
  /** Someone from outside says something aloud. The villager they turn to stops and answers, which costs one extra AI call. Returns who will answer, or why nobody does. */
  talk(from: Villager, words: string, to = ""): { to?: string; note?: string } {
    const { village } = this, heard = village.speak(from, words), near = heard.filter((o) => !o.human);
    const meant = village.addressee(from, words, to), v = meant && !meant.human ? meant : near[0];
    if (!v) return { note: heard.length ? "" : "Nobody is close enough to hear you." };
    if (this.status !== "running") return { note: this.status === "paused" ? "The village is paused, so nobody answers. They will remember what you said." : this.status === "budget" ? "Today's budget is used up, so nobody can answer. They will remember what you said." : "Nobody can answer right now. They will remember what you said." };
    if (this.resting(v)) return { note: `${v.name} cannot reach their AI model right now. They will remember what you said.` };
    if (this.jobs.has(v.id)) return { note: `${v.name} is lost in thought. They will remember what you said.` };
    v.asleep = false;
    void this.think(v, "reaction", [{ kind: "guest", text: words, from }]);
    return { to: v.id };
  }
}
