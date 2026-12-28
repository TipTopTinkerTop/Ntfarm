/**
 * The island as blocks. The server shapes it from the numbers in island.json and the browser gets
 * a copy, so after that only changes need to be sent: trees felled, holes dug and ground levelled.
 * Positions are x (east), y (up) and z (south), in whole blocks.
 */
export const ID = {
  AIR: 0, WATER: 1, GRASS: 2, DIRT: 3, STONE: 4, SAND: 5, CLAY: 6, PATH: 7, IRON: 8, SNOW: 9, MUD: 10, PLANK: 11,
  LOG: 12, BIRCH: 13, PALM: 14, PINE: 15, LEAF: 16, BIRCHLEAF: 17, FROND: 18, APPLE: 19, BUSH: 20, BUILT: 21, DOOR: 22, CROP: 23, RIPE: 24, BARE: 25,
};
const flags = (...ids) => { const t = new Uint8Array(32); for (const i of ids) t[i] = 1; return t; };
/** People can walk through these. Creatures can not open doors. */
const OPEN = flags(ID.AIR, ID.PINE, ID.LEAF, ID.BIRCHLEAF, ID.FROND, ID.APPLE, ID.CROP, ID.RIPE);
const NATURAL = flags(ID.GRASS, ID.DIRT, ID.STONE, ID.SAND, ID.CLAY, ID.PATH, ID.IRON, ID.SNOW, ID.MUD);
const FLOOR = flags(ID.GRASS, ID.DIRT, ID.STONE, ID.SAND, ID.CLAY, ID.PATH, ID.IRON, ID.SNOW, ID.MUD, ID.PLANK, ID.BUILT);
const EASY = flags(ID.PATH, ID.PLANK, ID.BUILT);
export const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]];

export function random(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
export const mix = (a, b, t) => a + (b - a) * t;
// Whole-number hashing, so every computer gets exactly the same island.
const hash = (x, z, s = 0) => { let h = Math.imul(x | 0, 374761393) ^ Math.imul(z | 0, 668265263) ^ Math.imul(s | 0, 1274126177); h = Math.imul(h ^ (h >>> 13), 1103515245); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
function noise(x, z, s = 0) {
  const ix = Math.floor(x), iz = Math.floor(z), fx = smooth(0, 1, x - ix), fz = smooth(0, 1, z - iz);
  return mix(mix(hash(ix, iz, s), hash(ix + 1, iz, s), fx), mix(hash(ix, iz + 1, s), hash(ix + 1, iz + 1, s), fx), fz);
}
function toLine(x, z, line) {
  let best = Infinity;
  for (let i = 0; i + 1 < line.length; i++) {
    const [ax, az] = line[i], dx = line[i + 1][0] - ax, dz = line[i + 1][1] - az;
    const t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
    best = Math.min(best, Math.hypot(x - ax - dx * t, z - az - dz * t));
  }
  return best;
}
/** What a placed block is to someone walking by. */
export const idOfPart = (part) => (["wire", "sign", "switch", "button", "torch"].includes(part) ? ID.AIR : part === "door" ? ID.DOOR : part === "crop" ? ID.CROP : ID.BUILT);
const spot = (at) => at.split(",").map(Number);

/** What grows on the island: how tall, and which blocks each kind is made of. */
export const PLANTS = {
  pine: { log: ID.LOG, tree: true }, oak: { log: ID.LOG, tree: true }, birch: { log: ID.BIRCH, tree: true }, palm: { log: ID.PALM, tree: true },
  apple: { log: ID.LOG }, bush: {},
};
/** The blocks of one plant, as [x, y, z, id]. The trunk comes first. `picked` plants show no fruit. */
export function plantCells(f, picked = false) {
  if (f.kind === "bush") return [[f.x, f.y + 1, f.z, picked ? ID.BARE : ID.BUSH]];
  const out = [], top = f.y + f.h, at = (x, y, z, id) => out.push([f.x + x, y, f.z + z, id]);
  for (let y = f.y + 1; y <= top; y++) at(0, y, 0, PLANTS[f.kind].log);
  const layer = (y, r, id, corners = false) => { for (let x = -r; x <= r; x++) for (let z = -r; z <= r; z++) if ((x || z || y > top) && (corners || Math.abs(x) + Math.abs(z) < r * 2 || r === 0)) at(x, y, z, id); };
  if (f.kind === "pine") { for (let y = f.y + 3; y <= top; y++) layer(y, (top - y) % 2 ? 2 - Number(y > top - 2) : 1, ID.PINE); layer(top + 1, 0, ID.PINE); }
  else if (f.kind === "palm") { layer(top + 1, 0, ID.FROND); for (const [x, z] of SIDES) for (let k = 1; k <= 3; k++) at(x * k, top + (k === 3 ? 0 : 1), z * k, ID.FROND); }
  else {
    const id = { oak: ID.LEAF, birch: ID.BIRCHLEAF, apple: picked ? ID.LEAF : ID.APPLE }[f.kind];
    layer(top - 1, 2, id); layer(top, 2, id); layer(top + 1, 1, id, true); if (f.h > 4) layer(top + 2, 1, id);
  }
  return out;
}

const generated = new WeakMap();
/** Shapes the untouched island: ground, rivers, caves, paths and plants. */
export function generate(island) {
  if (generated.has(island)) return generated.get(island);
  const { size: S, height: H, sea, seed, coast, mountains, rivers, lakes, caves, paths } = island.land, { places } = island;
  const cells = new Uint8Array(S * S * H), top = new Int16Array(S * S), mid = S / 2;
  const at = (x, y, z) => x + S * (z + S * y);
  const near = (x, z, test) => { let best = null, d = Infinity; for (const p of places) if (!test || test(p)) { const q = Math.hypot(p.x - x, p.z - z); if (q < d) { d = q; best = p; } } return { p: best, d }; };
  const raw = (x, z) => {
    const a = Math.atan2(z - mid, x - mid), d = Math.hypot(x - mid, z - mid);
    const edge = coast * (1 + 0.07 * Math.sin(a * 3 + 1) + 0.045 * Math.sin(a * 5 + 4) + 0.1 * (noise(x * 0.045, z * 0.045, seed) - 0.5));
    const land = 1 - smooth(edge * 0.84, edge * 1.06, d);
    let h = sea - 9 + land * 11.4 + (noise(x * 0.035, z * 0.035, seed + 1) * 6 + noise(x * 0.1, z * 0.1, seed + 2) * 2 - 1.5) * land;
    for (const m of mountains) h += m.h * Math.exp(-((x - m.x) ** 2 + (z - m.z) ** 2) / (m.r * m.r)) * land * (0.8 + 0.4 * noise(x * 0.13, z * 0.13, seed + 3));
    return h;
  };
  const levels = new Map(places.map((p) => [p, Math.max(sea + 1 + (p.rise ?? 0), Math.round(raw(p.x, p.z)))]));
  for (let z = 0; z < S; z++) for (let x = 0; x < S; x++) {
    let h = raw(x, z);
    const { p: marsh, d: toMarsh } = near(x, z, (p) => p.land === "swamp");
    if (marsh) h = mix(sea + 0.1 + noise(x * 0.22, z * 0.22, seed + 4) * 2.1, h, smooth(15, 26, toMarsh));
    for (const r of rivers) { const d = toLine(x, z, r.line) - r.width - noise(x * 0.2, z * 0.2, seed + 5); h = Math.min(h, d < 0 ? sea - 1 : sea + 1 + d * 0.6); }
    for (const l of lakes) { const d = Math.hypot(x - l.x, z - l.z) - l.r - noise(x * 0.15, z * 0.15, seed + 6) * 3; h = Math.min(h, d < 0 ? sea - 1 + Math.max(-3, d * 0.5) : sea + 1 + d * 0.5); }
    for (const p of places) { const d = Math.hypot(p.x - x, p.z - z), r = p.flat ?? 8; if (d < r * 1.9) h = mix(levels.get(p), h, smooth(r, r * 1.9, d)); }
    top[x + S * z] = Math.min(H - 14, Math.max(1, Math.round(h)));
  }
  for (let z = 0; z < S; z++) for (let x = 0; x < S; x++) {
    const h = top[x + S * z];
    const t = (dx, dz) => top[Math.min(S - 1, Math.max(0, x + dx)) + S * Math.min(S - 1, Math.max(0, z + dz))];
    const slope = Math.max(...SIDES.map(([a, b]) => Math.abs(t(a, b) - h)));
    const { p, d } = near(x, z);
    const clay = near(x, z, (q) => q.resource === "clay");
    const rocky = (p.resource === "stone" || p.resource === "iron") && d < 20;
    const fresh = rivers.some((r) => toLine(x, z, r.line) < 9) || lakes.some((l) => Math.hypot(x - l.x, z - l.z) < l.r + 8);
    let skin = ID.GRASS;
    if (clay.d < 17 && noise(x * 0.16, z * 0.16, seed + 7) > 0.38) skin = ID.CLAY;
    else if (h > sea + 25) skin = ID.SNOW;
    else if (h > sea + 15 || slope > 2 || (rocky && noise(x * 0.12, z * 0.12, seed + 8) > 0.3)) skin = ID.STONE;
    else if (p.land === "swamp" && d < 22) skin = ID.MUD;
    else if (h <= sea + 1 && !(fresh && h > sea)) skin = ID.SAND;
    for (let y = 0; y <= Math.max(h, sea); y++) {
      const deep = h - y;
      cells[at(x, y, z)] = y > h ? ID.WATER : deep === 0 ? skin : deep < 3 ? (skin === ID.GRASS || skin === ID.MUD ? ID.DIRT : skin === ID.SNOW ? ID.STONE : skin) : hash(x * 7 + y * 131, z * 3 + y, seed) < 0.012 && h > sea + 8 ? ID.IRON : ID.STONE;
    }
  }
  // Caves run into the mountain at the level of the ground outside, with ore along the walls.
  for (const c of caves) {
    const floor = levels.get(places.find((p) => p.id === c.place));
    const all = c.lines.flat(), box = [0, 1].flatMap((i) => [Math.min(...all.map((q) => q[i])) - 6, Math.max(...all.map((q) => q[i])) + 6]);
    for (let z = box[2]; z <= box[3]; z++) for (let x = box[0]; x <= box[1]; x++) {
      const d = Math.min(...c.lines.map((l) => toLine(x, z, l))) - noise(x * 0.3, z * 0.3, seed + 9);
      for (let y = floor - 1; y <= floor + 6; y++) {
        const i = at(x, y, z), wide = Math.hypot(d, Math.max(0, y - floor - 1.5) * 0.9);
        if (cells[i] === ID.AIR) continue;
        if (y > floor && wide < c.width) cells[i] = ID.AIR;
        else if (wide < c.width + 1.6 && y !== floor && hash(x + y * 57, z, seed + 10) < 0.2) cells[i] = ID.IRON;
      }
    }
  }
  const base = { S, H, sea, cells, plants: [], levels };
  generated.set(island, base);
  // Paths follow the way people would walk, and cross rivers on planks.
  const bare = new Land(island, null);
  for (const [from, to] of paths) {
    const [a, b] = [from, to].map((id) => places.find((p) => p.id === id));
    const way = bare.route([a.x, levels.get(a) + 1, a.z], (x, y, z) => x === b.x && z === b.z, b) ?? [];
    for (const [x, , z] of way) for (const [dx, dz] of [[0, 0], [1, 0], [0, 1]]) {
      const cx = x + dx, cz = z + dz, h = bare.surface(cx, cz);
      if (h < 0) { if (cells[at(cx, sea - 1, cz)] !== ID.WATER) cells[at(cx, sea + 1, cz)] = ID.PLANK; }
      else if (NATURAL[cells[at(cx, h, cz)]] && ![ID.STONE, ID.IRON].includes(cells[at(cx, h, cz)])) cells[at(cx, h, cz)] = ID.PATH;
    }
  }
  bare.cells.set(cells);
  // Plants keep their distance from paths, places and each other.
  const r = random(seed), taken = new Map(), marks = island.landmarks.map((m) => ({ x: m.x, z: m.z }));
  const crowded = (x, z, gap) => { for (let i = -gap; i <= gap; i++) for (let j = -gap; j <= gap; j++) if (taken.has(x + i + S * (z + j))) return true; return false; };
  for (let k = 0; k < 16000; k++) {
    const x = 4 + Math.floor(r() * (S - 8)), z = 4 + Math.floor(r() * (S - 8)), luck = r(), size = r(), h = bare.surface(x, z);
    if (h < 0) continue;
    const ground = cells[at(x, h, z)], { p, d } = near(x, z);
    if (d < 9 || ground === ID.PATH || ground === ID.PLANK || marks.some((m) => x > m.x - 4 && x < m.x + 15 && z > m.z - 4 && z < m.z + 15)) continue;
    if (SIDES.some(([a, b]) => Math.abs(bare.surface(x + a, z + b) - h) > 1 || [ID.PATH, ID.PLANK].includes(cells[at(x + a, bare.surface(x + a, z + b), z + b)]))) continue;
    const wild = noise(x * 0.05, z * 0.05, seed + 11);
    let kind = null;
    if (ground === ID.SAND) { if (luck < 0.05) kind = "palm"; }
    else if (ground === ID.GRASS || ground === ID.MUD) {
      if (p.resource === "wood" && d < 32 && luck < 0.8) kind = p.tree;
      else if (p.resource === "fruit" && d < 24 && luck < 0.45) kind = luck < 0.12 ? "apple" : "bush";
      else if (wild > 0.6 && luck < 0.4) kind = h > sea + 8 ? "pine" : wild > 0.72 ? "birch" : "oak";
      else if (luck < 0.035) kind = luck < 0.01 ? "bush" : h > sea + 8 ? "pine" : "oak";
    }
    if (!kind || crowded(x, z, kind === "bush" ? 1 : 2)) continue;
    taken.set(x + S * z, true);
    base.plants.push({ id: base.plants.length, kind, x, y: h, z, h: kind === "bush" ? 1 : (kind === "pine" ? 6 : kind === "palm" ? 5 : 4) + Math.floor(size * 3) });
  }
  return base;
}

// Working space for finding a way, shared because only one search runs at a time.
let cost = new Float64Array(0), prev = new Int32Array(0), stamp = new Int32Array(0), round = 0;

/** A living copy of the island, with everything that has been changed since. */
export class Land {
  /** `changes`: { version, gone: { plant: day }, picked: { plant: day }, dug: { "x,y,z": day } }, or null for the island before anything grew. */
  constructor(island, changes, base = generate(island)) {
    Object.assign(this, { S: base.S, H: base.H, sea: base.sea, base: base.cells, plants: base.plants, island });
    this.cells = base.cells.slice();
    this.changes = changes;
    /** Called with x and z of every column that changes. */
    this.touched = null;
    this.siteAt = new Map();
    this.plantAt = new Map();
    if (!changes) return;
    for (const f of this.plants) { this.plantAt.set(f.x + this.S * f.z, f); if (!(f.id in changes.gone)) this.grow(f); }
    for (const at of Object.keys(changes.dug)) this.set(...spot(at), ID.AIR);
  }
  index(x, y, z) { return x + this.S * (z + this.S * y); }
  inside(x, z) { return x >= 0 && z >= 0 && x < this.S && z < this.S; }
  get(x, y, z) { return y < 0 || y >= this.H || !this.inside(x, z) ? ID.AIR : this.cells[x + this.S * (z + this.S * y)]; }
  set(x, y, z, id) {
    if (y < 0 || y >= this.H || !this.inside(x, z)) return;
    this.cells[this.index(x, y, z)] = id;
    this.touched?.(x, z);
  }
  cellsOf(f) { return plantCells(f, f.id in this.changes.picked); }
  grow(f) { for (const [x, y, z, id] of this.cellsOf(f)) if (this.get(x, y, z) === ID.AIR && !this.siteAt.has(x + this.S * z)) this.set(x, y, z, id); }
  /** Draws a plant and whatever it touches anew. Where branches meet, the first plant on the list has them, so the island looks the same no matter in which order things happened. */
  redraw(f, cells) {
    const { S } = this, near = [], has = new Map();
    for (let x = f.x - 6; x <= f.x + 6; x++) for (let z = f.z - 6; z <= f.z + 6; z++) { const g = this.inside(x, z) && this.plantAt.get(x + S * z); if (g && !(g.id in this.changes.gone)) near.push(g); }
    for (const g of near.sort((p, q) => p.id - q.id)) for (const [x, y, z, id] of this.cellsOf(g)) { const i = this.index(x, y, z); if (!has.has(i)) has.set(i, id); }
    for (const [x, y, z] of cells) {
      const i = this.index(x, y, z), id = has.get(i) ?? ID.AIR;
      if (this.inside(x, z) && this.base[i] === ID.AIR && !this.siteAt.has(x + S * z) && this.cells[i] !== id) this.set(x, y, z, id);
    }
  }
  /** Carries out one change: ["gone" or "pick", plant, day], ["back" or "ripe", plant], ["dig", "x,y,z", day] or ["fill", "x,y,z"]. */
  apply([what, on, day]) {
    const { gone, picked, dug } = this.changes;
    if (what === "gone" || what === "back" || what === "pick" || what === "ripe") {
      const f = this.plants[on], cells = this.cellsOf(f);
      if (what === "gone") gone[on] = day; else if (what === "back") delete gone[on]; else if (what === "pick") picked[on] = day; else delete picked[on];
      this.redraw(f, cells);
    }
    else if (what === "dig") { dug[on] = day; this.set(...spot(on), ID.AIR); }
    else { delete dug[on]; const [x, y, z] = spot(on); this.set(x, y, z, this.base[this.index(x, y, z)]); }
  }

  /** Levels the ground for something to be built, or only claims the water for something that floats. */
  addSite(s) {
    for (let x = s.x; x < s.x + s.w; x++) for (let z = s.z; z < s.z + s.d; z++) {
      this.siteAt.set(x + this.S * z, s);
      if (s.afloat) { for (let y = s.y; y < this.H; y++) if (NATURAL[this.get(x, y, z)]) this.set(x, y, z, ID.AIR); continue; }
      for (let y = this.H - 1; y >= s.y; y--) this.set(x, y, z, ID.AIR);
      for (let y = s.y - 1; y > 0 && !NATURAL[this.get(x, y, z)]; y--) this.set(x, y, z, y === s.y - 1 ? ID.GRASS : ID.DIRT);
      if (this.get(x, s.y - 1, z) === ID.DIRT) this.set(x, s.y - 1, z, ID.GRASS);
    }
  }
  removeSite(s) {
    for (let x = s.x; x < s.x + s.w; x++) for (let z = s.z; z < s.z + s.d; z++) {
      this.siteAt.delete(x + this.S * z);
      for (let y = 0; y < this.H; y++) if (!(`${x},${y},${z}` in this.changes.dug)) this.set(x, y, z, this.base[this.index(x, y, z)]); else this.set(x, y, z, ID.AIR);
    }
    for (const f of this.plants) if (!(f.id in this.changes.gone) && f.x > s.x - 4 && f.x < s.x + s.w + 4 && f.z > s.z - 4 && f.z < s.z + s.d + 4) this.grow(f);
  }
  /** Marks where the blocks of a site stand. `idOf` says what each one is to someone walking by. */
  setBlocks(s, blocks, idOf) {
    for (let y = 0; y < s.h; y++) for (let z = 0; z < s.d; z++) for (let x = 0; x < s.w; x++) {
      const b = blocks[`${x},${y},${z}`], id = b ? idOf(b, `${x},${y},${z}`) : s.afloat && s.y + y <= this.sea ? ID.WATER : ID.AIR;
      if (this.get(s.x + x, s.y + y, s.z + z) !== id) this.set(s.x + x, s.y + y, s.z + z, id);
    }
  }

  // Walking
  open(x, y, z, person) { const c = this.get(x, y, z); return OPEN[c] === 1 || (person && c === ID.DOOR); }
  /** Whether someone can stand with their feet in this cell. One block of water can be waded. */
  stand(x, y, z, person = true) {
    return FLOOR[this.get(x, y - 1, z)] === 1 && (this.open(x, y, z, person) || this.get(x, y, z) === ID.WATER) && this.open(x, y + 1, z, person);
  }
  /** The height someone ends up at when they step to the next column, or -1. */
  step(x, y, z, nx, nz, person) {
    if (!this.inside(nx, nz)) return -1;
    if (this.stand(nx, y, nz, person)) return y;
    if (this.open(x, y + 2, z, person) && this.stand(nx, y + 1, nz, person)) return y + 1;
    if (this.open(nx, y + 1, nz, person) && this.open(nx, y, nz, person)) for (let k = 1; k <= 3; k++) { if (this.stand(nx, y - k, nz, person)) return y - k; if (!this.open(nx, y - k, nz, person)) break; }
    // People can scramble up a natural bank, so nobody is ever trapped in a hole.
    if (person) for (let k = 2; k <= 3; k++) { if (!this.open(x, y + k + 1, z, true)) break; if (NATURAL[this.get(nx, y + k - 1, nz)] && this.stand(nx, y + k, nz, true)) return y + k; }
    return -1;
  }
  /**
   * Spreads out from a point, nearest first, until `goal(x, y, z)` is true. Returns the way there as
   * [x, y, z] steps, or null. `toward` gives a direction to try first, and `max` limits the effort.
   */
  route(from, goal, toward = null, { max = Infinity, person = true } = {}) {
    const { S } = this;
    if (cost.length !== this.cells.length) { cost = new Float64Array(this.cells.length); prev = new Int32Array(this.cells.length); stamp = new Int32Array(this.cells.length); }
    const mine = ++round, heap = [], guess = toward ? (x, z) => 0.8 * (Math.abs(x - toward.x) + Math.abs(z - toward.z)) : () => 0;
    const push = (i, f) => { let k = heap.push([f, i]) - 1; while (k > 0) { const up = (k - 1) >> 1; if (heap[up][0] <= heap[k][0]) break; [heap[up], heap[k]] = [heap[k], heap[up]]; k = up; } };
    const pop = () => {
      const first = heap[0], last = heap.pop();
      if (heap.length) { heap[0] = last; for (let k = 0; ;) { let c = 2 * k + 1; if (c >= heap.length) break; if (c + 1 < heap.length && heap[c + 1][0] < heap[c][0]) c++; if (heap[k][0] <= heap[c][0]) break; [heap[c], heap[k]] = [heap[k], heap[c]]; k = c; } }
      return first;
    };
    const start = this.index(...from);
    stamp[start] = mine; cost[start] = 0; prev[start] = -1;
    push(start, guess(from[0], from[2]));
    while (heap.length) {
      const [f, i] = pop(), x = i % S, z = Math.floor(i / S) % S, y = Math.floor(i / (S * S)), so = cost[i];
      if (f > so + guess(x, z) + 1e-3) continue; // a shorter way was found meanwhile
      if (goal(x, y, z)) {
        const way = [];
        for (let j = i; j >= 0; j = prev[j]) way.push([j % S, Math.floor(j / (S * S)), Math.floor(j / S) % S]);
        return way.reverse();
      }
      for (const [dx, dz] of SIDES) {
        const nx = x + dx, nz = z + dz, ny = this.step(x, y, z, nx, nz, person);
        if (ny < 0) continue;
        const total = so + (this.get(nx, ny, nz) === ID.WATER ? 3 : EASY[this.get(nx, ny - 1, nz)] ? 0.8 : 1) + (ny > y + 1 ? 6 * (ny - y) : ny !== y ? 0.3 : 0), j = this.index(nx, ny, nz);
        if (total > max || (stamp[j] === mine && cost[j] <= total + 1e-9)) continue;
        stamp[j] = mine; cost[j] = total; prev[j] = i;
        push(j, total + guess(nx, nz));
      }
    }
    return null;
  }

  /** Height of the highest natural ground in a column, or -1 where there is water. */
  surface(x, z) {
    if (!this.inside(x, z) || this.get(x, this.sea, z) === ID.WATER) return -1;
    for (let y = this.H - 1; y >= 0; y--) { const c = this.get(x, y, z); if (NATURAL[c] || c === ID.PLANK) return y; }
    return -1;
  }
  /** Where someone would stand in the open in this column, or -1. */
  ground(x, z) { const y = this.surface(x, z) + 1; return y > 0 && this.stand(x, y, z, false) ? y : -1; }
}
