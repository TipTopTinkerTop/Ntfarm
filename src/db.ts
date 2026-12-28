import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Mind } from "./world.ts";

export interface VillageEvent {
  id: number; ts: number; day: number; hour: number; kind: string;
  actor: string | null; place: string | null; text: string; data: Record<string, unknown> | null;
}
export interface Bottle { id: number; ts: number; sender: string; text: string; reply: string | null; repliedBy: string | null; repliedAt: number | null }
export interface Post { id: number; ts: number; day: number; author: string; title: string; body: string; status: "public" | "held" | "hidden" }
export interface Invite { key: string; name: string; ts: number; /** May jump in, not only watch. */ play: number }
export interface Snapshot { day: number; mind: Mind; /** Which model wrote it. Not known for older ones. */ model: string | null }

type Row = Record<string, any>;

export interface Spent { usd: number; tokens: number; calls: number }

/** What was spent each day, across every world, plus which world is open. */
export class Ledger {
  private db: DatabaseSync;
  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS spent (date TEXT PRIMARY KEY, usd REAL, tokens INTEGER, calls INTEGER);
      CREATE TABLE IF NOT EXISTS open (one INTEGER PRIMARY KEY CHECK (one = 1), world TEXT);
    `);
  }
  close() { this.db.close(); }
  add(s: Spent) {
    this.db.prepare("INSERT INTO spent VALUES (?,?,?,?) ON CONFLICT(date) DO UPDATE SET usd = usd + excluded.usd, tokens = tokens + excluded.tokens, calls = calls + excluded.calls")
      .run(today(), s.usd, s.tokens, s.calls);
  }
  today(): Spent {
    return (this.db.prepare("SELECT usd, tokens, calls FROM spent WHERE date = ?").get(today()) as Spent | undefined) ?? { usd: 0, tokens: 0, calls: 0 };
  }
  get openWorld(): string | null { return (this.db.prepare("SELECT world FROM open").get() as Row | undefined)?.world ?? null; }
  set openWorld(id: string | null) { this.db.prepare("INSERT OR REPLACE INTO open VALUES (1, ?)").run(id); }
}

/** One world's save file: everything that ever happened in it. */
export class Store {
  private db: DatabaseSync;
  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY, ts INTEGER, day INTEGER, hour REAL, kind TEXT, actor TEXT, place TEXT, text TEXT, data TEXT);
      CREATE TABLE IF NOT EXISTS snapshots (villager TEXT, day INTEGER, mind TEXT, model TEXT, PRIMARY KEY (villager, day));
      CREATE TABLE IF NOT EXISTS bottles (id INTEGER PRIMARY KEY, ts INTEGER, visitor TEXT, sender TEXT, text TEXT, reply TEXT, replied_by TEXT, replied_at INTEGER);
      CREATE TABLE IF NOT EXISTS posts (id INTEGER PRIMARY KEY, ts INTEGER, day INTEGER, author TEXT, title TEXT, body TEXT, status TEXT);
      CREATE TABLE IF NOT EXISTS invites (key TEXT PRIMARY KEY, name TEXT, ts INTEGER, play INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS usage (date TEXT, villager TEXT, model TEXT, calls INTEGER, input INTEGER, output INTEGER, usd REAL, PRIMARY KEY (date, villager, model));
    `);
    if (!this.db.prepare("PRAGMA table_info(invites)").all().some((c) => c.name === "play")) this.db.exec("ALTER TABLE invites ADD COLUMN play INTEGER NOT NULL DEFAULT 0");
    if (!this.db.prepare("PRAGMA table_info(snapshots)").all().some((c) => c.name === "model")) this.db.exec("ALTER TABLE snapshots ADD COLUMN model TEXT");
  }
  close() { this.db.close(); }
  /** Writes a complete, compact copy of this world to a new file. */
  copyTo(path: string) { this.db.prepare("VACUUM INTO ?").run(path); }
  /** A copy starts with nobody invited and nothing spent. */
  forgetVisitorsAndCosts() { this.db.exec("DELETE FROM invites; DELETE FROM usage;"); }
  lastEventAt(): number | null { return (this.db.prepare("SELECT MAX(ts) ts FROM events").get() as Row).ts; }

  get<T>(k: string): T | null {
    const r = this.db.prepare("SELECT v FROM kv WHERE k = ?").get(k) as Row | undefined;
    return r ? (JSON.parse(r.v) as T) : null;
  }
  set(k: string, v: unknown) {
    this.db.prepare("INSERT INTO kv VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").run(k, JSON.stringify(v));
  }

  addEvent(e: Omit<VillageEvent, "id" | "ts">): VillageEvent {
    const ts = Date.now();
    const r = this.db.prepare("INSERT INTO events (ts, day, hour, kind, actor, place, text, data) VALUES (?,?,?,?,?,?,?,?)")
      .run(ts, e.day, e.hour, e.kind, e.actor, e.place, e.text, e.data ? JSON.stringify(e.data) : null);
    return { ...e, id: Number(r.lastInsertRowid), ts };
  }
  events(limit: number, before = Number.MAX_SAFE_INTEGER): VillageEvent[] {
    const rows = this.db.prepare("SELECT * FROM events WHERE id < ? ORDER BY id DESC LIMIT ?").all(before, limit) as Row[];
    return rows.map((r) => ({ ...r, data: r.data ? JSON.parse(r.data) : null }) as VillageEvent);
  }

  saveSnapshot(villager: string, day: number, mind: Mind, model: string) {
    this.db.prepare("INSERT OR REPLACE INTO snapshots (villager, day, mind, model) VALUES (?,?,?,?)").run(villager, day, JSON.stringify(mind), model);
  }
  snapshots(villager: string): Snapshot[] {
    return (this.db.prepare("SELECT day, mind, model FROM snapshots WHERE villager = ? ORDER BY day").all(villager) as Row[])
      .map((r) => ({ day: r.day, mind: JSON.parse(r.mind), model: r.model }));
  }

  addBottle(visitor: string, sender: string, text: string): Bottle {
    const r = this.db.prepare("INSERT INTO bottles (ts, visitor, sender, text) VALUES (?,?,?,?)").run(Date.now(), visitor, sender, text);
    return this.bottle(Number(r.lastInsertRowid))!;
  }
  private toBottle = (r: Row): Bottle => ({ id: r.id, ts: r.ts, sender: r.sender, text: r.text, reply: r.reply, repliedBy: r.replied_by, repliedAt: r.replied_at });
  bottle(id: number): Bottle | null {
    const r = this.db.prepare("SELECT * FROM bottles WHERE id = ?").get(id) as Row | undefined;
    return r ? this.toBottle(r) : null;
  }
  bottles(limit = 100): Bottle[] {
    return (this.db.prepare("SELECT * FROM bottles ORDER BY id DESC LIMIT ?").all(limit) as Row[]).map(this.toBottle);
  }
  afloat(limit = 3): Bottle[] {
    return (this.db.prepare("SELECT * FROM bottles WHERE reply IS NULL ORDER BY id LIMIT ?").all(limit) as Row[]).map(this.toBottle);
  }
  countAfloat(): number { return (this.db.prepare("SELECT COUNT(*) n FROM bottles WHERE reply IS NULL").get() as Row).n; }
  bottlesFrom(visitor: string, since: number): number {
    return (this.db.prepare("SELECT COUNT(*) n FROM bottles WHERE visitor = ? AND ts > ?").get(visitor, since) as Row).n;
  }
  answerBottle(id: number, by: string, reply: string): boolean {
    return this.db.prepare("UPDATE bottles SET reply = ?, replied_by = ?, replied_at = ? WHERE id = ? AND reply IS NULL").run(reply, by, Date.now(), id).changes === 1;
  }
  deleteBottle(id: number) { this.db.prepare("DELETE FROM bottles WHERE id = ?").run(id); }

  addPost(p: Omit<Post, "id" | "ts">): Post {
    const ts = Date.now();
    const r = this.db.prepare("INSERT INTO posts (ts, day, author, title, body, status) VALUES (?,?,?,?,?,?)").run(ts, p.day, p.author, p.title, p.body, p.status);
    return { ...p, id: Number(r.lastInsertRowid), ts };
  }
  posts(limit = 50, onlyPublic = false): Post[] {
    return this.db.prepare(`SELECT * FROM posts ${onlyPublic ? "WHERE status = 'public'" : ""} ORDER BY id DESC LIMIT ?`).all(limit) as unknown as Post[];
  }
  setPostStatus(id: number, status: Post["status"]) { this.db.prepare("UPDATE posts SET status = ? WHERE id = ?").run(status, id); }

  invites(): Invite[] { return this.db.prepare("SELECT * FROM invites ORDER BY ts").all() as unknown as Invite[]; }
  addInvite(i: Invite) { this.db.prepare("INSERT INTO invites (key, name, ts, play) VALUES (?,?,?,?)").run(i.key, i.name, i.ts, i.play ? 1 : 0); }
  setInvitePlay(key: string, play: boolean) { this.db.prepare("UPDATE invites SET play = ? WHERE key = ?").run(play ? 1 : 0, key); }
  removeInvite(key: string) { this.db.prepare("DELETE FROM invites WHERE key = ?").run(key); }

  addUsage(villager: string, model: string, input: number, output: number, usd: number) {
    this.db.prepare(`INSERT INTO usage VALUES (?,?,?,1,?,?,?) ON CONFLICT(date, villager, model) DO UPDATE SET
      calls = calls + 1, input = input + excluded.input, output = output + excluded.output, usd = usd + excluded.usd`)
      .run(today(), villager, model, input, output, usd);
  }
  usageToday(): Spent {
    return this.db.prepare("SELECT COALESCE(SUM(usd),0) usd, COALESCE(SUM(input+output),0) tokens, COALESCE(SUM(calls),0) calls FROM usage WHERE date = ?").get(today()) as any;
  }
  usageTotals(): { villager: string; model: string; calls: number; input: number; output: number; usd: number }[] {
    return this.db.prepare("SELECT villager, model, SUM(calls) calls, SUM(input) input, SUM(output) output, SUM(usd) usd FROM usage GROUP BY villager, model ORDER BY villager, MIN(date), MIN(rowid)").all() as any;
  }
}

export function today(): string { return new Date().toISOString().slice(0, 10); }
