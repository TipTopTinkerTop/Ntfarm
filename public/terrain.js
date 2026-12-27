/** Deterministic island shape: everyone who opens the village sees the same coast. */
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
const hash = (x, z) => { const s = Math.sin(x * 127.1 + z * 311.7) * 43758.5453; return s - Math.floor(s); };
function noise(x, z) {
  const ix = Math.floor(x), iz = Math.floor(z), fx = smooth(0, 1, x - ix), fz = smooth(0, 1, z - iz);
  return mix(mix(hash(ix, iz), hash(ix + 1, iz), fx), mix(hash(ix, iz + 1), hash(ix + 1, iz + 1), fx), fz);
}

export function distanceToSegment(x, z, a, b) {
  const dx = b.x - a.x, dz = b.z - a.z;
  const t = Math.min(1, Math.max(0, ((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz || 1)));
  return Math.hypot(x - a.x - dx * t, z - a.z - dz * t);
}

/** Finds room beside each place for a square yard: on level ground, off the paths, and clear of piers and other places. */
function placeYards(places, raw, half) {
  const hub = places[0], reach = half * 1.42, away = half + 6.2;
  return new Map(places.map((p) => {
    let best = null;
    for (let i = 0; i < 48; i++) {
      const a = (i / 48) * Math.PI * 2, x = p.x + Math.cos(a) * away, z = p.z + Math.sin(a) * away;
      const path = Math.min(...places.filter((q) => q !== hub).map((q) => distanceToSegment(x, z, hub, q)));
      const near = Math.min(...places.filter((q) => q !== p).map((q) => Math.hypot(q.x - x, q.z - z)));
      const pier = p.resource === "fish" && Math.cos(a - Math.atan2(p.z, p.x)) > 0.5;
      const cost = Math.max(0, reach + 0.8 - path) * 3 + Math.max(0, 9 + half - near) + Math.abs(raw(x, z) - Math.max(0.9, raw(p.x, p.z))) + (pier ? 20 : 0);
      if (!best || cost < best.cost) best = { x, z, cost };
    }
    return [p.id, best];
  }));
}

/** yardSize: width of a building yard at each place, or 0 for none. */
export function makeTerrain(places, yardSize = 0) {
  const reach = Math.max(...places.map((p) => Math.hypot(p.x, p.z)));
  const hills = places.flatMap((p) => (p.has?.includes("radio") ? [{ ...p, h: 9, r: 11 }] : p.resource === "stone" ? [{ x: p.x * 1.25, z: p.z * 1.25, h: 7, r: 9 }] : []));
  const raw = (x, z) => {
    const angle = Math.atan2(z, x), d = Math.hypot(x, z);
    const coast = reach * 1.22 + 3 * Math.sin(angle * 3 + 1) + 2 * Math.sin(angle * 5 + 4);
    const land = 1 - smooth(coast * 0.72, coast * 1.08, d);
    let h = -4 + land * 6.2 + (noise(x * 0.11 + 9, z * 0.11) - 0.4) * 1.8 * land;
    for (const p of hills) h += p.h * Math.exp(-((x - p.x) ** 2 + (z - p.z) ** 2) / (p.r * p.r)) * land;
    return h;
  };
  // Level ground around each place, so people and houses stand flat.
  const flats = places.map((p) => ({ x: p.x, z: p.z, h: Math.max(0.9, raw(p.x, p.z)) }));
  const yards = yardSize ? placeYards(places, raw, yardSize / 2) : new Map();
  const levels = [...yards].map(([id, y]) => ({ x: y.x, z: y.z, h: flats[places.findIndex((p) => p.id === id)].h }));
  const height = (x, z) => {
    let h = raw(x, z);
    for (const f of levels) h = mix(h, f.h, 1 - smooth(yardSize * 0.72, yardSize * 0.72 + 4.5, Math.hypot(x - f.x, z - f.z)));
    for (const f of flats) h = mix(h, f.h, 1 - smooth(7.5, 12, Math.hypot(x - f.x, z - f.z)));
    return h;
  };
  const hub = places[0];
  const onPath = (x, z) => Math.min(...places.slice(1).map((p) => distanceToSegment(x, z, hub, p)));
  const inYard = (x, z, margin = 0) => [...yards.values()].some((y) => Math.max(Math.abs(x - y.x), Math.abs(z - y.z)) < yardSize / 2 + margin);
  return { height, onPath, reach, yards, inYard };
}
