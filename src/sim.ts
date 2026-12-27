import { missingCredential, villagerId, type Config, type Island, type VillagerConfig } from "./config.ts";
import type { Ledger, Store, VillageEvent } from "./db.ts";
import * as guests from "./guests.ts";
import { bedtime } from "./homes.ts";
import { parseMove, parseReflection, parseReply, REFLECTION_SCHEMA, reflectionPrompt, REPLY_SCHEMA, replyPrompt, systemPrompt, turnPrompt, turnSchema } from "./mind.ts";
import type { Outside } from "./outside.ts";
import { Declined, makeThink, type Think } from "./providers/index.ts";
import { Village, type Villager, type WorldState } from "./world.ts";

export type Status = "running" | "resting" | "paused" | "budget" | "unwatched" | "empty" | "ended" | "trouble";
export interface Problem { message: string; count: number; until: number }
export type SimMessage = ({ type: "acts" } & NonNullable<ReturnType<Village["takeActs"]>>) | { type: "event"; event: VillageEvent } | { type: "state" } | { type: "thinking"; ids: string[] };

export class Simulation {
  config: Config;
  village: Village;
  store: Store;
  private ledger: Ledger;
  /** Villagers in the config whose provider is not ready. */
  waiting: { name: string; model: string; color: string; reason: string }[] = [];
  problems = new Map<string, Problem>();
  /** Whose AI is at work right now: whoever has the turn, and those who are answering someone. */
  get thinking(): string[] { return [...(this.turnOf ? [this.turnOf] : []), ...this.answering]; }
  private turnOf: string | null = null;
  private answering = new Set<string>();
  private unsaved: NodeJS.Timeout | null = null;
  watchers: () => number = () => 0;
  onMessage: (m: SimMessage) => void = () => {};
  /** A child was born, so the world's line-up has grown. */
  onBirth: (c: VillagerConfig) => void = () => {};
  private minds = new Map<string, Think>();
  private paused: boolean;
  private turnSeconds: number;
  private busy = false;
  /** Changes whenever the loop starts or stops, so an old loop knows to end. */
  private loop = 0;
  private active = false;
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
    this.turnSeconds = store.get<number>("turnSeconds") ?? config.pace.turnSeconds;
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
        joined: (c) => { this.config.villagers.push(c); giveMind(c); this.onBirth(c); },
      });
    const giveMind = (c: VillagerConfig) => {
      const id = villagerId(c.name);
      this.minds.set(id, thinkFor ? thinkFor(c, this.village) : makeThink(config.providers[c.provider]!, c, this.village, id));
    };
    ready.forEach(giveMind);
  }

  private log(e: { kind: string; actor: string | null; place: string | null; text: string; data: Record<string, unknown> | null }) {
    const s = this.village.state;
    this.onMessage({ type: "event", event: this.store.addEvent({ ...e, day: s.day, hour: this.village.hour }) });
  }

  get pace() { return this.turnSeconds; }
  get status(): Status {
    const s = this.village.state;
    if (!s.villagers.length) return s.graves.length && !s.away.length ? "ended" : "empty";
    if (!this.active) return "resting";
    if (this.paused) return "paused";
    const used = this.ledger.today();
    const { dailyUsd, dailyTokens } = this.config.budget;
    if ((dailyUsd > 0 && used.usd >= dailyUsd) || (dailyTokens > 0 && used.tokens >= dailyTokens)) return "budget";
    if (this.config.pace.runOnlyWhenWatched && this.watchers() === 0) return "unwatched";
    if (this.village.state.villagers.every((v) => this.resting(v))) return "trouble";
    return "running";
  }
  private resting(v: Villager) { return (this.problems.get(v.id)?.until ?? 0) > Date.now(); }

  setPaused(p: boolean) {
    this.paused = p;
    this.store.set("paused", p);
    if (!p) this.problems.clear();
    this.wake();
    this.onMessage({ type: "state" });
  }
  setPace(seconds: number) {
    this.turnSeconds = seconds;
    this.store.set("turnSeconds", seconds);
    this.wake();
    this.onMessage({ type: "state" });
  }

  /** Runs until stop(). Only the open world runs. */
  async run() {
    const mine = ++this.loop;
    this.active = true;
    let last = this.status;
    while (this.loop === mine) {
      const status = this.status;
      if (status !== last) this.onMessage({ type: "state" });
      last = status;
      const began = Date.now();
      if (status === "running" && !this.busy) await this.step();
      if (this.loop !== mine) return; // stopped meanwhile
      const wait = status === "running" ? Math.max(50, this.turnSeconds * 1000 - (Date.now() - began)) : 1000;
      await new Promise<void>((r) => { const t = setTimeout(r, wait); this.wake = () => { clearTimeout(t); r(); }; });
    }
  }
  stop() {
    this.loop++;
    this.active = false;
    for (const v of this.village.state.guests) guests.leave(this.village, v);
    if (this.unsaved) this.save();
    this.show();
    this.wake();
    this.onMessage({ type: "state" });
  }
  /** Resolves once no turn is in progress and everything is saved. */
  idle(): Promise<void> { if (this.unsaved) this.save(); return this.busy || this.answering.size ? new Promise((r) => this.whenIdle.push(r)) : Promise.resolve(); }
  private settled() { if (!this.busy && !this.answering.size) for (const done of this.whenIdle.splice(0)) done(); }
  private save() {
    if (this.unsaved) clearTimeout(this.unsaved);
    this.unsaved = null;
    this.store.set("world", this.village.state);
  }
  private tellThinking() { this.onMessage({ type: "thinking", ids: this.thinking }); }

  /** Lets someone from outside do something right away, between the villagers' turns. */
  async visit<T>(what: (village: Village) => T | Promise<T>, quiet = false): Promise<T> {
    try { return await what(this.village); }
    finally {
      this.show();
      if (this.active) this.unsaved ??= setTimeout(() => { this.save(); this.onMessage({ type: "state" }); }, 1500);
      if (!quiet) this.onMessage({ type: "state" });
    }
  }
  /** Someone from outside says something aloud. The villager they turn to answers at once, which costs one extra AI call. Returns who will answer, or why nobody does. */
  talk(from: Villager, words: string, to = ""): { to?: string; note?: string } {
    const { village } = this, heard = village.speak(from, words), near = heard.filter((o) => !o.human).sort((a, b) => Math.hypot(a.x - from.x, a.z - from.z) - Math.hypot(b.x - from.x, b.z - from.z));
    const v = near.find((o) => o.id === to) ?? near.find((o) => new RegExp(`(^|[^\\p{L}])${o.name.replace(/[^\p{L}\p{N} ]/gu, ".")}($|[^\\p{L}])`, "iu").test(words)) ?? near[0];
    if (!v) return { note: heard.length ? "" : "Nobody is close enough to hear you." };
    if (this.status !== "running") return { note: this.status === "paused" ? "The village is paused, so nobody answers. They will remember what you said." : this.status === "budget" ? "Today's budget is used up, so nobody can answer. They will remember what you said." : "Nobody can answer right now. They will remember what you said." };
    if (this.resting(v)) return { note: `${v.name} cannot reach their AI model right now. They will remember what you said.` };
    if (this.answering.has(v.id)) return { note: `${v.name} is still thinking about the last thing they heard.` };
    void this.reply(v, from, words);
    return { to: v.id };
  }
  private async reply(v: Villager, from: Villager, words: string) {
    this.answering.add(v.id);
    this.tellThinking();
    try {
      const said = parseReply(await this.ask(v, "reply", REPLY_SCHEMA, replyPrompt(this.village, v, from, words)));
      if (!this.village.state.villagers.includes(v)) return;
      if (said.thought) this.log({ kind: "thought", actor: v.id, place: v.place, text: said.thought, data: null });
      if (said.say) this.village.speak(v, said.say);
      else this.log({ kind: "quiet", actor: v.id, place: v.place, text: `looked at ${from.name}, but said nothing`, data: null });
      this.problems.delete(v.id);
      if (this.active) this.save();
    } catch (e) {
      if (e instanceof Declined) this.village.remember(v, `I did not know what to say to ${from.name}.`);
      else this.trouble(v, e as Error);
      if (this.active) this.log({ kind: "quiet", actor: v.id, place: v.place, text: `looked at ${from.name}, but found no words`, data: null });
    } finally {
      this.answering.delete(v.id);
      this.settled();
      this.tellThinking();
    }
  }
  /** Notes something in the story that villagers do not know about. */
  notice(text: string) { this.log({ kind: "notice", actor: null, place: null, text, data: null }); }

  /** Tells whoever is watching what happened in the land. */
  private show() { const acts = this.village.takeActs(); if (acts) this.onMessage({ type: "acts", ...acts }); }

  /** One villager's turn, or at night one villager's reflection. */
  async step(): Promise<void> {
    if (this.busy || !this.village.state.villagers.length) return;
    this.busy = true;
    try {
      const s = this.village.state;
      const v = s.villagers[s.next]!;
      const night = s.round >= this.village.rounds;
      if (!this.resting(v)) {
        this.turnOf = v.id;
        this.tellThinking();
        try {
          await (night ? this.reflect(v) : this.turn(v));
          if (night) this.village.runBuilds();
          this.problems.delete(v.id);
        } catch (e) {
          if (e instanceof Declined) this.village.remember(v, "My mind went quiet for a while.");
          else this.trouble(v, e as Error);
          v.sheltered = true;
        }
      } else v.sheltered = true; // nobody should die because their AI service is down
      if (s.villagers.includes(v)) s.next = s.villagers.indexOf(v) + 1; // someone who died has already left the line
      if (s.next >= s.villagers.length) {
        s.next = 0;
        if (night) this.village.startDay();
        else if (this.village.endRound() && s.villagers.length) this.log({ kind: "night", actor: null, place: null, text: this.config.danger ? `The night of day ${s.day} is over. The survivors look back.` : `Night falls on day ${s.day}. The villagers look back.`, data: null });
      }
      this.save();
    } finally {
      this.busy = false;
      this.turnOf = null;
      this.settled();
      this.show();
      this.tellThinking();
      this.onMessage({ type: "state" });
    }
  }

  private async ask(v: Villager, schemaName: string, schema: Record<string, unknown>, prompt: string): Promise<string> {
    const c = this.config.villagers.find((x) => villagerId(x.name) === v.id)!;
    const r = await this.minds.get(v.id)!({ system: systemPrompt(this.village, v), prompt, schemaName, schema });
    const usd = c.price ? (r.input * c.price.input + r.output * c.price.output) / 1e6 : 0;
    this.store.addUsage(v.id, v.model, r.input, r.output, usd);
    this.ledger.add({ usd, tokens: r.input + r.output, calls: 1 });
    return r.text;
  }
  private async turn(v: Villager) {
    const move = parseMove(await this.ask(v, "turn", turnSchema(this.village), turnPrompt(this.village, v, this.store.afloat())));
    if (!this.village.state.villagers.includes(v)) return; // died while thinking
    if (move.thought) this.log({ kind: "thought", actor: v.id, place: v.place, text: move.thought, data: null });
    await this.village.act(v, move);
  }
  private async reflect(v: Villager) {
    if (!this.config.danger) { bedtime(this.village, v); this.show(); }
    const text = await this.ask(v, "reflection", REFLECTION_SCHEMA, reflectionPrompt(this.village, v));
    if (!this.village.state.villagers.includes(v)) return;
    v.mind = parseReflection(text, this.village, v);
    this.store.saveSnapshot(v.id, this.village.state.day, v.mind);
    this.log({ kind: "diary", actor: v.id, place: v.place, text: v.mind.diary, data: { mood: v.mind.mood } });
  }
  /** A failing model sits out for longer each time, and never blocks the others. */
  private trouble(v: Villager, e: Error) {
    const count = (this.problems.get(v.id)?.count ?? 0) + 1;
    const pause = Math.min(3600, Math.max(5, this.turnSeconds) * 2 ** count);
    const message = [e.message, (e.cause as Error | undefined)?.message].filter(Boolean).join(": ").slice(0, 300);
    this.problems.set(v.id, { message, count, until: Date.now() + pause * 1000 });
    console.warn(`${v.name} (${v.model}): ${message}`);
  }
}
