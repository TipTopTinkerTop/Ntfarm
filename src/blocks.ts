import { clean } from "./text.ts";

/**
 * Building with blocks: the design language, and the electricity that runs through what is built.
 *
 * Time moves in ticks. Wires carry power instantly; every logic part answers one tick later,
 * so loops are well defined and can be used as clocks and memory.
 */
export type Part =
  | "wire" | "power" | "switch" | "button" | "daylight" | "presence" | "gauge"
  | "and" | "or" | "not" | "xor" | "delay" | "toggle"
  | "lamp" | "door" | "bell" | "harvest" | "grow" | "heat" | "chest" | "sign" | "bed" | "stove" | "torch" | "crop";
export interface BlockKind {
  /** Materials for one batch, and how many blocks a batch makes. */
  needs: Record<string, number>;
  makes: number;
  color: string;
  /** Surface pattern in the browser. */
  texture?: string;
  about?: string;
  part?: Part;
  /** Can be given a colour of its own. */
  paint?: boolean;
  clear?: boolean;
  /** How many of this machine count in one build. */
  atMost?: number;
}
export interface BlockRules {
  size: [number, number, number];
  ticksPerTurn: number;
  daylight: { from: number; to: number };
  chestHolds: number;
  /** Empty cells one person needs in a closed room. */
  roomCells: number;
  kinds: Record<string, BlockKind>;
}
export type Direction = "east" | "west" | "up" | "down" | "south" | "north";
/** k: kind, d: direction, n: number, c: colour, s: words on it. */
export interface Block { k: string; d?: Direction; n?: number; c?: string; s?: string }
export interface Yard {
  /** Changes whenever a block does. */
  version: number;
  blocks: Record<string, Block>;
  /** What all chests here hold together. */
  store: Record<string, number>;
  /** What switches and logic parts remember between turns. */
  memory: Record<string, { on: boolean; was?: boolean; queue?: boolean[] }>;
  /** The last turn's ticks: on/off pattern -> the positions that followed it. Positions that stayed off are left out. */
  signals: Record<string, string>;
  /** What machines brought in today. */
  made: Record<string, number>;
  ringing?: boolean;
}

export const DIRECTIONS: Record<Direction, [number, number, number]> = { east: [1, 0, 0], west: [-1, 0, 0], up: [0, 1, 0], down: [0, -1, 0], south: [0, 0, 1], north: [0, 0, -1] };
const SIDES = Object.keys(DIRECTIONS) as Direction[];
const COLORS: Record<string, string> = { red: "#c8413b", orange: "#e08a3c", yellow: "#ecc94b", green: "#4f9d5d", blue: "#3b78c2", purple: "#8757b0", pink: "#e58fb0", white: "#f4f1e8", black: "#2b2b30", grey: "#8c9294", gray: "#8c9294", brown: "#7a5236", cyan: "#4fb6c2" };
const SOURCES = new Set<Part>(["power", "switch", "button", "daylight", "presence", "gauge"]);
const GATES = new Set<Part>(["and", "or", "not", "xor", "delay", "toggle"]);
const USERS = new Set<Part>(["lamp", "door", "bell", "harvest", "grow", "heat"]);
const MAX_CHANGES = 600;

export const newYard = (): Yard => ({ version: 0, blocks: {}, store: {}, memory: {}, signals: {}, made: {} });
const cell = (p: readonly number[]) => p.join(",");
const spot = (at: string) => at.split(",").map(Number) as [number, number, number];
const beside = (at: string, d: Direction) => { const p = spot(at), q = DIRECTIONS[d]; return cell([p[0] + q[0], p[1] + q[1], p[2] + q[2]]); };
const total = (o: Record<string, number>) => Object.values(o).reduce((a, b) => a + b, 0);
const add = (o: Record<string, number>, k: string, n = 1) => { o[k] = (o[k] ?? 0) + n; };

export const partOf = (rules: BlockRules, b: Block | undefined) => (b ? rules.kinds[b.k]?.part : undefined);
export const chestRoom = (yard: Yard, rules: BlockRules) => Object.values(yard.blocks).filter((b) => partOf(rules, b) === "chest").length * rules.chestHolds;
export const held = (yard: Yard) => total(yard.store);

// Designs

interface Command { remove: boolean; walls: boolean; block: Block | null; from: [number, number, number]; to: [number, number, number] }

/** Reads one command such as `wood walls 0,1,0 5,3,5` or `delay east 4 2,0,2`. Throws in words the builder can use. */
function readCommand(line: string, rules: BlockRules): Command {
  let words = "";
  const rest = line.replace(/["“”]([^"“”]*)["“”]/, (_, s: string) => { words = clean(s, 80); return " "; });
  const spots: [number, number, number][] = [];
  const bare = rest.replace(/[([]?\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)\s*[)\]]?/g, (_, x, y, z) => { spots.push([Number(x), Number(y), Number(z)]); return " "; });
  if (!spots.length) throw new Error("no position; write it as x,y,z");
  if (spots.length > 2) throw new Error("more than two positions; use one command for each box");
  const [a, b = a] = spots as [[number, number, number], [number, number, number]?];
  const from = a!.map((n, i) => Math.min(n, b![i]!)) as [number, number, number], to = a!.map((n, i) => Math.max(n, b![i]!)) as [number, number, number];
  if (from.some((n) => n < 0) || to.some((n, i) => n >= rules.size[i]!)) throw new Error(`too far out; a build ends at ${cell(rules.size.map((n) => n - 1))}`);
  const tokens = bare.toLowerCase().split(/[\s,:=]+/).filter((t) => t && !["place", "to", "at", "from", "facing", "the", "a", "block", "blocks", "of"].includes(t));
  const walls = tokens.includes("walls");
  if (tokens.some((t) => ["remove", "clear", "delete", "air"].includes(t))) return { remove: true, walls, block: null, from, to };
  const k = tokens.find((t) => Object.hasOwn(rules.kinds, t));
  if (!k) throw new Error(`there is no block called "${tokens.find((t) => t !== "walls") ?? ""}"`);
  const kind = rules.kinds[k]!, block: Block = { k };
  const color = tokens.find((t) => t !== k && (Object.hasOwn(COLORS, t) || /^#[0-9a-f]{6}$/.test(t)));
  if (kind.paint && color) block.c = COLORS[color] ?? color;
  const number = tokens.find((t) => /^\d+$/.test(t));
  if (GATES.has(kind.part!)) {
    const d = tokens.find((t): t is Direction => Object.hasOwn(DIRECTIONS, t));
    if (!d) throw new Error(`"${k}" needs the direction its output faces: ${SIDES.join(", ")}`);
    block.d = d;
    if (kind.part === "delay") block.n = Math.min(rules.ticksPerTurn, Math.max(1, Number(number ?? 5)));
  }
  if (kind.part === "gauge") block.n = Math.max(1, Number(number ?? 1));
  if (words && (kind.part === "sign" || kind.part === "bell")) block.s = words;
  return { remove: false, walls, block, from, to };
}

function* cells(c: Command): Generator<string> {
  for (let y = c.from[1]; y <= c.to[1]; y++) for (let z = c.from[2]; z <= c.to[2]; z++) for (let x = c.from[0]; x <= c.to[0]; x++) {
    if (!c.walls || x === c.from[0] || x === c.to[0] || z === c.from[2] || z === c.to[2]) yield cell([x, y, z]);
  }
}

export interface BuildResult { placed: Record<string, number>; removed: Record<string, number>; problems: string[]; touched: string[] }

/**
 * Carries out a design as far as possible, in order. Uses blocks in hand first and makes
 * new ones from the goods carried; both are changed in place. With `replace`, later commands win.
 */
export function build(yard: Yard, rules: BlockRules, design: string, hand: Record<string, number>, goods: Record<string, number>, replace = false): BuildResult {
  const placed: Record<string, number> = {}, removed: Record<string, number> = {}, problems: string[] = [], touched: string[] = [];
  const short: Record<string, number> = {};
  let taken = 0, changes = 0, stuck = false;
  for (const line of design.slice(0, 8000).match(/(?:"[^"]*"|“[^”]*”|[^;\n])+/g) ?? []) {
    if (!line.trim()) continue;
    let c: Command;
    try { c = readCommand(line, rules); } catch (e) { problems.push(`"${clean(line, 50)}": ${(e as Error).message}.`); continue; }
    for (const at of cells(c)) {
      const old = yard.blocks[at];
      if (c.remove ? !old : old && same(old, c.block!)) continue;
      if (changes >= MAX_CHANGES) { stuck = true; break; }
      if (c.remove) {
        if (partOf(rules, old) === "chest" && held(yard) > chestRoom(yard, rules) - rules.chestHolds) { problems.push(`The chest at ${at} still holds things, so it stays.`); continue; }
        delete yard.blocks[at];
        delete yard.memory[at];
        add(hand, old!.k);
        add(removed, old!.k);
        changes++;
        continue;
      }
      if (old && !replace) { taken++; continue; }
      const { k } = c.block!, kind = rules.kinds[k]!;
      if (!hand[k]) {
        if (Object.entries(kind.needs).some(([m, n]) => (goods[m] ?? 0) < n)) { add(short, k); continue; }
        for (const [m, n] of Object.entries(kind.needs)) { goods[m]! -= n; if (!goods[m]) delete goods[m]; }
        add(hand, k, kind.makes);
      }
      if (!--hand[k]!) delete hand[k];
      yard.blocks[at] = { ...c.block! };
      add(placed, k);
      touched.push(at);
      changes++;
    }
  }
  for (const [k, n] of Object.entries(hand)) if (!n) delete hand[k];
  if (total(short)) problems.push(`Not enough material for ${counts(short)}.`);
  if (taken) problems.push(`${taken} ${taken === 1 ? "cell was" : "cells were"} already taken by other blocks.`);
  if (stuck) problems.push(`I stopped after ${MAX_CHANGES} changes, which is all one turn allows.`);
  if (changes) yard.version++;
  return { placed, removed, problems, touched };
}
const same = (a: Block, b: Block) => a.k === b.k && a.d === b.d && a.n === b.n && a.c === b.c && a.s === b.s;
export const counts = (o: Record<string, number>) => Object.entries(o).filter(([, n]) => n > 0).map(([k, n]) => `${n} ${k}`).join(", ");

/** How far a design reaches to the east and south, in cells. */
export function extent(blocks: Record<string, Block>): { w: number; d: number } {
  const all = Object.keys(blocks).map(spot);
  return { w: Math.max(0, ...all.map((p) => p[0] + 1)), d: Math.max(0, ...all.map((p) => p[2] + 1)) };
}

/** Writes a yard back in the design language, joining equal blocks into boxes. Working parts come first. */
export function describe(yard: Yard, rules: BlockRules, limit = 3500): string {
  const groups = new Map<string, { b: Block; left: Set<string> }>();
  for (const [at, b] of Object.entries(yard.blocks)) {
    const key = JSON.stringify([b.k, b.d, b.n, b.c, b.s]);
    if (!groups.has(key)) groups.set(key, { b, left: new Set() });
    groups.get(key)!.left.add(at);
  }
  const lines: string[] = [];
  for (const { b, left } of [...groups.values()].sort((a, c) => Number(!partOf(rules, a.b)) - Number(!partOf(rules, c.b)))) {
    const head = [b.k, b.c, b.d, b.n].filter((x) => x !== undefined).join(" "), tail = b.s ? ` "${b.s}"` : "";
    for (const at of [...left].sort((p, q) => { const a = spot(p), c = spot(q); return a[1] - c[1] || a[2] - c[2] || a[0] - c[0]; })) {
      if (!left.has(at)) continue;
      const [x, y, z] = spot(at);
      let x2 = x, y2 = y, z2 = z;
      const full = (xb: number, yb: number, zb: number, xa = x, ya = y, za = z) => { for (let i = xa; i <= xb; i++) for (let j = ya; j <= yb; j++) for (let k = za; k <= zb; k++) if (!left.has(cell([i, j, k]))) return false; return true; };
      while (full(x2 + 1, y, z, x2 + 1)) x2++;
      while (full(x2, y, z2 + 1, x, y, z2 + 1)) z2++;
      while (full(x2, y2 + 1, z2, x, y2 + 1)) y2++;
      for (let i = x; i <= x2; i++) for (let j = y; j <= y2; j++) for (let k = z; k <= z2; k++) left.delete(cell([i, j, k]));
      const end = cell([x2, y2, z2]);
      lines.push(`${head} ${at}${end === at ? "" : ` ${end}`}${tail}`);
    }
  }
  let out = "", shown = 0;
  for (const l of lines) { if (out.length + l.length > limit) break; out += (out ? "; " : "") + l; shown++; }
  return shown < lines.length ? `${out}; and ${lines.length - shown} more pieces` : out;
}

// Electricity

interface Input { side: Direction; net?: number; from?: string }
interface Circuit { nets: { cells: string[]; sources: string[] }[]; inputs: Map<string, Input[]>; sources: string[]; gates: string[]; users: string[] }
const circuits = new WeakMap<Yard, { version: number; circuit: Circuit }>();

function circuitOf(yard: Yard, rules: BlockRules): Circuit {
  const cached = circuits.get(yard);
  if (cached?.version === yard.version) return cached.circuit;
  const c: Circuit = { nets: [], inputs: new Map(), sources: [], gates: [], users: [] };
  const part = (at: string) => partOf(rules, yard.blocks[at]);
  /** Sources feed every side; a logic part feeds only the cell in front of it. */
  const feeds = (from: string, to: string) => { const p = part(from); return !!p && (SOURCES.has(p) || (GATES.has(p) && beside(from, yard.blocks[from]!.d!) === to)); };
  const netOf = new Map<string, number>();
  for (const at of Object.keys(yard.blocks)) {
    const p = part(at);
    if (!p) continue;
    if (SOURCES.has(p)) c.sources.push(at);
    if (GATES.has(p)) c.gates.push(at);
    if (USERS.has(p)) c.users.push(at);
    if (p !== "wire" || netOf.has(at)) continue;
    const net = { cells: [at], sources: [] as string[] }, id = c.nets.push(net) - 1, sources = new Set<string>();
    netOf.set(at, id);
    for (const here of net.cells) for (const d of SIDES) {
      const next = beside(here, d);
      if (yard.blocks[next]?.k === yard.blocks[at]!.k) { if (!netOf.has(next)) { netOf.set(next, id); net.cells.push(next); } }
      else if (feeds(next, here)) sources.add(next);
    }
    net.sources = [...sources];
  }
  for (const at of [...c.gates, ...c.users]) {
    c.inputs.set(at, SIDES.filter((d) => d !== yard.blocks[at]!.d).flatMap((side): Input[] => {
      const next = beside(at, side), net = netOf.get(next);
      return net !== undefined ? [{ side, net }] : feeds(next, at) ? [{ side, from: next }] : [];
    }));
  }
  circuits.set(yard, { version: yard.version, circuit: c });
  return c;
}

/** Runs one turn of ticks. Returns the words of the bells that rang, one entry for each bell. */
export function run(yard: Yard, rules: BlockRules, now: { hour: number; present: number }): string[] {
  const c = circuitOf(yard, rules);
  yard.signals = {};
  if (!c.sources.length && !c.gates.length) return [];
  const out = new Map<string, boolean>(), rang = new Map<string, string>(), pattern = new Map<string, string>();
  const memory = (at: string) => (yard.memory[at] ??= { on: false });
  const part = (at: string) => partOf(rules, yard.blocks[at])!;
  const mark = (key: string, on: boolean) => pattern.set(key, (pattern.get(key) ?? "") + (on ? "1" : "0"));
  const steady: Partial<Record<Part, (b: Block, at: string) => boolean>> = {
    power: () => true, switch: (_, at) => memory(at).on, button: (_, at) => memory(at).on,
    daylight: () => now.hour >= rules.daylight.from && now.hour < rules.daylight.to,
    presence: () => now.present > 0, gauge: (b) => held(yard) >= (b.n ?? 1),
  };
  for (const at of c.sources) out.set(at, steady[part(at)]!(yard.blocks[at]!, at));
  for (const at of c.gates) out.set(at, memory(at).on);
  for (let t = 0; t < rules.ticksPerTurn; t++) {
    const nets = c.nets.map((n) => n.sources.some((s) => out.get(s)));
    const read = (at: string) => c.inputs.get(at)!.map((i) => (i.net !== undefined ? nets[i.net]! : out.get(i.from!)!));
    nets.forEach((on, i) => mark(`net ${i}`, on));
    for (const at of [...c.sources, ...c.gates]) mark(at, out.get(at)!);
    for (const at of c.users) {
      const on = read(at).some(Boolean);
      mark(at, on);
      if (part(at) !== "bell") continue;
      if (on && !memory(at).was) rang.set(at, yard.blocks[at]!.s ?? "");
      memory(at).was = on;
    }
    const next = c.gates.map((at): boolean => {
      const inputs = read(at), any = inputs.some(Boolean), m = memory(at), b = yard.blocks[at]!;
      switch (part(at)) {
        case "and": return any && inputs.every(Boolean);
        case "or": return any;
        case "not": return !any;
        case "xor": return inputs.filter(Boolean).length % 2 === 1;
        case "delay": { const q = (m.queue ??= []); q.push(any); return q.length >= b.n! ? q.shift()! : false; }
        default: { const flip = any && !m.was; m.was = any; return flip ? !m.on : m.on; } // toggle
      }
    });
    c.gates.forEach((at, i) => { memory(at).on = next[i]!; out.set(at, next[i]!); });
    if (t === 0) for (const at of c.sources) if (part(at) === "button") { memory(at).on = false; out.set(at, false); }
  }
  const groups: Record<string, string[]> = {};
  for (const [key, p] of pattern) if (p.includes("1")) (groups[p] ??= []).push(...(key.startsWith("net ") ? c.nets[Number(key.slice(4))]!.cells : [key]));
  for (const [p, list] of Object.entries(groups)) yard.signals[p] = list.join(" ");
  return [...rang.values()];
}

/** How much of the last turn each position was on, from 0 to 1. */
function duties(yard: Yard): Map<string, number> {
  const out = new Map<string, number>();
  for (const [p, list] of Object.entries(yard.signals)) { const on = [...p].filter((x) => x === "1").length / p.length; for (const at of list.split(" ")) out.set(at, on); }
  return out;
}

/** Doors that power holds open. */
export function openDoors(yard: Yard, rules: BlockRules): Set<string> {
  const on = duties(yard);
  return new Set([...on].filter(([at, d]) => d >= 0.5 && partOf(rules, yard.blocks[at]) === "door").map(([at]) => at));
}

/** A closed room: air that nothing outside can reach, with a door to get in by. */
export interface Room { cells: Set<string>; beds: string[]; holds: number }
const THIN = new Set<Part>(["wire", "sign", "switch", "button", "torch", "crop"]);
const roomsOf = new WeakMap<Yard, { key: string; rooms: Room[] }>();
export function closedRooms(yard: Yard, rules: BlockRules): Room[] {
  const ajar = openDoors(yard, rules), key = `${yard.version} ${[...ajar].join(" ")}`, cached = roomsOf.get(yard);
  if (cached?.key === key) return cached.rooms;
  const rooms: Room[] = [];
  roomsOf.set(yard, { key, rooms });
  const all = Object.keys(yard.blocks).map(spot), size = [0, 1, 2].map((i) => Math.max(0, ...all.map((p) => p[i]! + 1)));
  if (!Object.values(yard.blocks).some((b) => partOf(rules, b) === "door")) return rooms;
  const open = (at: string) => { const p = partOf(rules, yard.blocks[at]); return !yard.blocks[at] || THIN.has(p!) || ajar.has(at); };
  const seen = new Set<string>();
  /** Everything reachable from here, staying within one cell of the build. */
  const flood = (start: string) => {
    const found = [start];
    seen.add(start);
    for (const here of found) for (const side of SIDES) {
      const next = beside(here, side), p = spot(next);
      if (p[1] < 0 || p.some((n, i) => n < -1 || n > size[i]!) || seen.has(next) || !open(next)) continue;
      seen.add(next);
      found.push(next);
    }
    return found;
  };
  flood(`-1,${size[1]},-1`);
  for (let x = 0; x < size[0]!; x++) for (let y = 0; y < size[1]!; y++) for (let z = 0; z < size[2]!; z++) {
    const at = cell([x, y, z]);
    if (seen.has(at) || !open(at)) continue;
    const cells = new Set(flood(at)), next = new Set([...cells].flatMap((c) => SIDES.map((side) => beside(c, side)))), is = (p: Part) => [...next].filter((c) => partOf(rules, yard.blocks[c]) === p);
    if (cells.size >= rules.roomCells && is("door").length) rooms.push({ cells, beds: is("bed"), holds: Math.floor(cells.size / rules.roomCells) });
  }
  return rooms;
}

/** Positions of every block with this part. */
export const partsAt = (yard: Yard, rules: BlockRules, part: Part) => Object.keys(yard.blocks).filter((at) => partOf(rules, yard.blocks[at]) === part);
/** Positions of machines or lamps that had power for at least half of the last turn. */
export function powered(yard: Yard, rules: BlockRules, part: Part): string[] {
  const on = duties(yard);
  return [...on].filter(([at, d]) => d >= 0.5 && partOf(rules, yard.blocks[at]) === part).map(([at]) => at);
}

/** Explains what every electric part did in the last turn, and why anything without power has none. */
export function explain(yard: Yard, rules: BlockRules, limit = 16): string[] {
  const c = circuitOf(yard, rules), on = duties(yard), groups = new Map<string, string[]>();
  const state = (at: string) => { const d = on.get(at) ?? 0; return d === 0 ? "off" : d === 1 ? "on" : `on for ${Math.round(d * rules.ticksPerTurn)} of ${rules.ticksPerTurn} ticks`; };
  const source = (at: string) => `the ${yard.blocks[at]!.k} at ${at}`;
  const whyOff = (at: string): string => {
    const inputs = c.inputs.get(at)!;
    if (!inputs.length) return "touches no wire and nothing that gives power";
    const from = [...new Set(inputs.flatMap((i) => (i.net !== undefined ? c.nets[i.net]!.sources : [i.from!])))];
    if (!from.length) { const w = c.nets[inputs[0]!.net!]!.cells; return `its wire (${w.length} long, from ${w[0]} to ${w.at(-1)}) is not connected to anything that gives power`; }
    return `it is fed only by ${from.slice(0, 3).map(source).join(", ")}, which ${from.length === 1 ? "is" : "are"} off`;
  };
  const say = (at: string, text: string) => { const key = `${yard.blocks[at]!.k}\n${text}`; if (!groups.has(key)) groups.set(key, []); groups.get(key)!.push(at); };
  for (const at of c.users) say(at, on.get(at) ? state(at) : `off: ${whyOff(at)}`);
  for (const at of c.gates) {
    const b = yard.blocks[at]!, inputs = c.inputs.get(at)!, front = yard.blocks[beside(at, b.d!)];
    const read = inputs.map((i) => `${i.side} ${state(i.net !== undefined ? c.nets[i.net]!.cells[0]! : i.from!)}`).join(", ");
    say(at, `facing ${b.d}: ${read ? `inputs ${read}` : "no inputs"}; output ${state(at)}${partOf(rules, front) ? "" : ", but nothing in front of it takes power"}`);
  }
  for (const at of c.sources) if (partOf(rules, yard.blocks[at]) !== "power") say(at, state(at));
  const lines = [...groups].map(([key, at]) => { const [k, text] = key.split("\n"); return `${k} at ${at.slice(0, 4).join(" and ")}${at.length > 4 ? ` and ${at.length - 4} more` : ""}: ${text}`; });
  return lines.length > limit ? [...lines.slice(0, limit), `and ${lines.length - limit} more parts`] : lines;
}

/** Switches and buttons that can be used by hand. */
export const usable = (yard: Yard, rules: BlockRules) => Object.entries(yard.blocks).filter(([, b]) => ["switch", "button"].includes(partOf(rules, b) ?? "")).map(([at, b]) => ({ at, kind: b.k, part: partOf(rules, b)! }));

export function guide(rules: BlockRules): string {
  const [w, h, d] = rules.size, made = (k: BlockKind) => `${k.makes} from ${counts(k.needs)}`;
  const list = (parts: (string | undefined)[]) => Object.entries(rules.kinds).filter(([, k]) => parts.includes(k.part)).map(([name, k]) => `${name} (${made(k)}${k.about ? `; ${k.about}` : ""})`).join(", ");
  return `Building with blocks
- Each thing you build has its own name and its own grid, up to ${w} by ${d} cells and ${h} high. A position is x,y,z: x grows to the east, y grows upward, z grows to the south. 0,0,0 is on the ground in the north-west corner. A new build is placed on free ground near you; use the name of something nearby to change it.
- A design is a list of commands with semicolons between them. Each fills one cell or a whole box, for example: wood 0,0,0 5,0,5; wood walls 0,1,0 5,3,5; remove 2,1,5 2,2,5; tile blue 0,4,0 5,4,5; sign 1,1,6 "Come in"
- "walls" fills only the four sides of a box. A cell that is taken must be removed first. You can write a large design in one turn and go on another day.
- You are two blocks tall, so a doorway is two doors high. People open doors by hand; creatures cannot.
- Blocks are made on the spot from what you carry. Blocks you remove stay in your hands for later. Anyone can add to, change or remove anything.
- Plain blocks: ${list([undefined, "sign", "chest", "bed", "stove", "torch", "crop"])}.

Electricity
- Wire carries power through touching wire of the same kind; different kinds of wire do not mix. Parts touch on their six sides. Plain blocks do not carry power.
- Wire: ${list(["wire"])}.
- Gives power to everything it touches: ${list([...SOURCES])}.
- Logic, placed with a direction such as "and east 3,0,2". It gives power only to the cell in front of it and reads every other side that touches wire or something that gives power: ${list([...GATES])}. Each answers one tick later, and ${rules.ticksPerTurn} ticks pass each time any villager takes a turn, so a loop can keep time or remember.
- Uses power when any side touches it: ${list([...USERS])}.
- For example, this lamp shines only after dark: daylight 0,0,0; not east 1,0,0; lamp 2,0,0`;
}
