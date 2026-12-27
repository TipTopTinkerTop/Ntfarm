import * as THREE from "three";

/** Width of one block in the world. Villagers are about four blocks tall. */
export const CELL = 0.55;
const TICK = 220; // milliseconds each tick is shown for
const DIRECTIONS = { east: [1, 0, 0], west: [-1, 0, 0], up: [0, 1, 0], down: [0, -1, 0], south: [0, 0, 1], north: [0, 0, -1] };
const GATES = new Set(["and", "or", "not", "xor", "delay", "toggle"]);
const SOURCES = new Set(["power", "switch", "button", "daylight", "presence", "gauge"]);

const cube = new THREE.BoxGeometry(1, 1, 1);
const GEOMETRY = { cube, ball: new THREE.IcosahedronGeometry(0.5, 1), arrow: new THREE.ConeGeometry(0.5, 1, 4) };
const MATERIAL = {
  solid: new THREE.MeshLambertMaterial({ color: "#fff", flatShading: true }),
  clear: new THREE.MeshLambertMaterial({ color: "#fff", flatShading: true, transparent: true, opacity: 0.45, depthWrite: false }),
  bright: new THREE.MeshBasicMaterial({ color: "#fff" }),
};
const UP = new THREE.Vector3(0, 1, 0);

/** Draws the yards. Blocks change when a yard's version does; lamps, wires and doors replay the last turn's ticks. */
export function createYards({ scene, rules, yards, height, anchors, labelFor, onLook }) {
  const [w, , d] = rules.size;
  const drawn = new Map();
  let dark = 0, step = -1;
  for (const [id, y] of yards) {
    const g = new THREE.Group();
    g.position.set(y.x - (w * CELL) / 2, height(y.x, y.z) + 0.09, y.z - (d * CELL) / 2);
    const plate = new THREE.Mesh(new THREE.BoxGeometry(w * CELL + 0.3, 0.5, d * CELL + 0.3), new THREE.MeshLambertMaterial({ color: "#c9b98f" }));
    plate.position.set((w * CELL) / 2, -0.25, (d * CELL) / 2);
    plate.receiveShadow = true;
    const glow = new THREE.PointLight("#ffd58a", 0, 11, 1.6);
    g.add(plate, glow);
    scene.add(g);
    drawn.set(id, { g, glow, meshes: [], live: [], labels: [], signals: new Map(), version: null, length: rules.ticksPerTurn });
  }

  const matrix = new THREE.Matrix4(), turn = new THREE.Quaternion();
  /** One piece of a block, in cells, measured from the block's middle. */
  const piece = (shape, look, p, offset, size, dir) => {
    turn.setFromUnitVectors(UP, new THREE.Vector3(...(dir ?? [0, 1, 0])));
    return { shape, look, matrix: matrix.compose(new THREE.Vector3(...p.map((n, i) => (n + 0.5 + offset[i]) * CELL)), turn, new THREE.Vector3(...size).multiplyScalar(CELL)).clone() };
  };

  function pieces(at, b, blocks) {
    const kind = rules.kinds[b.k] ?? { color: "#888888" }, p = at.split(",").map(Number), color = b.c ?? kind.color;
    const partAt = (q) => rules.kinds[blocks[q.join(",")]?.k]?.part;
    const still = (...x) => ({ ...piece(...x), color });
    const live = (on, off, ...x) => ({ ...piece(...x), color: off, on, at });
    const light = "#ffe27a", unlit = "#39454b";
    if (kind.part === "wire") {
      const arms = Object.values(DIRECTIONS).filter((v) => { const q = p.map((n, i) => n + v[i]), other = partAt(q); return other === "wire" ? blocks[q.join(",")].k === b.k : other && other !== "sign" && other !== "chest"; });
      const off = `#${new THREE.Color(color).multiplyScalar(0.3).getHexString()}`;
      return [live(color, off, "cube", "bright", p, [0, 0, 0], [0.26, 0.26, 0.26]), ...arms.map((v) => live(color, off, "cube", "bright", p, v.map((n) => n * 0.32), v.map((n) => (n ? 0.38 : 0.18))))];
    }
    if (kind.part === "lamp") return [live(color, `#${new THREE.Color(color).lerp(new THREE.Color("#3a3a3a"), 0.72).getHexString()}`, "cube", "bright", p, [0, 0, 0], [0.86, 0.86, 0.86])];
    if (kind.part === "door") return [
      { ...still("cube", "solid", p, [0, 0, 0], [1, 1, 0.22]), at, when: false }, { ...still("cube", "solid", p, [-0.39, 0, 0], [0.22, 1, 1]), at, when: true }];
    if (kind.part === "sign") return [still("cube", "solid", p, [0, 0.12, 0], [0.96, 0.6, 0.14]), still("cube", "solid", p, [0, -0.32, 0], [0.12, 0.36, 0.12])];
    if (kind.part === "chest") return [still("cube", "solid", p, [0, -0.12, 0], [0.9, 0.62, 0.7]), { ...piece("cube", "solid", p, [0, 0.3, 0], [0.96, 0.2, 0.76]), color: "#a87a4c" }];
    if (kind.part === "bell") return [still("arrow", "solid", p, [0, 0, 0], [0.9, 0.9, 0.9]), live(light, unlit, "ball", "bright", p, [0, -0.36, 0], [0.32, 0.32, 0.32])];
    if (GATES.has(kind.part)) { const v = DIRECTIONS[b.d]; return [still("cube", "solid", p, [0, 0, 0], [0.8, 0.5, 0.8]), live(light, unlit, "arrow", "bright", p, v.map((n, i) => n * 0.28 + (i === 1 && !n ? 0.32 : 0)), [0.5, 0.6, 0.5], v)]; }
    if (SOURCES.has(kind.part)) return [still("cube", "solid", p, [0, -0.1, 0], [0.8, 0.7, 0.8]), live(light, unlit, "ball", "bright", p, [0, 0.3, 0], [0.5, 0.4, 0.5])];
    if (kind.part) return [still("cube", "solid", p, [0, 0, 0], [0.96, 0.96, 0.96]), live(light, unlit, "cube", "bright", p, [0, 0.42, 0], [0.5, 0.2, 0.5]), live(light, unlit, "cube", "bright", p, [0, 0, 0], [0.5, 0.3, 1.02])];
    return [still("cube", kind.clear ? "clear" : "solid", p, [0, 0, 0], [1, 1, 1])];
  }

  const paint = new THREE.Color(), hidden = new THREE.Matrix4().makeScale(0, 0, 0);
  function set(list) {
    for (const { place, version, blocks, works } of list) {
      const y = drawn.get(place);
      if (!y || y.version === version) continue;
      y.version = version;
      for (const m of y.meshes) { y.g.remove(m); m.dispose(); }
      for (const a of y.labels) { a.el.remove(); anchors.splice(anchors.indexOf(a), 1); }
      const groups = new Map();
      for (const [at, b] of Object.entries(blocks)) for (const x of pieces(at, b, blocks)) {
        const key = `${x.shape} ${x.look}`;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(x);
      }
      y.live = [];
      y.meshes = [...groups].map(([key, parts]) => {
        const [shape, look] = key.split(" "), m = new THREE.InstancedMesh(GEOMETRY[shape], MATERIAL[look], parts.length);
        m.castShadow = look === "solid";
        m.receiveShadow = look !== "bright";
        parts.forEach((x, i) => { m.setMatrixAt(i, x.matrix); m.setColorAt(i, paint.set(x.color)); if (x.at) y.live.push({ ...x, m, i }); });
        y.g.add(m);
        return m;
      });
      y.lamps = Object.entries(blocks).filter(([, b]) => rules.kinds[b.k]?.part === "lamp").map(([at]) => at);
      y.labels = works.map((k) => {
        const el = document.createElement("button");
        el.className = "label building work";
        el.textContent = k.name;
        el.addEventListener("click", () => onLook(place));
        labelFor("", "").replaceWith(el);
        return { el, near: 60, at: new THREE.Vector3(...[0, 1, 2].map((i) => (i === 1 ? k.to[1] + 1.6 : (k.from[i] + k.to[i] + 1) / 2) * CELL)).add(y.g.position) };
      });
      anchors.push(...y.labels);
      show(y);
    }
  }
  function signals(list = []) {
    for (const { place, signals: s } of list) {
      const y = drawn.get(place);
      if (!y) continue;
      y.signals = new Map(Object.entries(s).flatMap(([pattern, at]) => at.split(" ").map((x) => [x, pattern])));
      y.length = Object.keys(s)[0]?.length ?? 1;
      y.moving = Object.keys(s).some((p) => p.includes("0"));
      show(y);
    }
  }
  function show(y) {
    const t = Math.max(0, step) % y.length, isOn = (at) => y.signals.get(at)?.[t] === "1";
    const touched = new Set();
    for (const x of y.live) {
      const on = isOn(x.at);
      if (x.when !== undefined) { x.m.setMatrixAt(x.i, on === x.when ? x.matrix : hidden); x.m.instanceMatrix.needsUpdate = true; }
      else { x.m.setColorAt(x.i, paint.set(on ? x.on : x.color)); touched.add(x.m); }
    }
    for (const m of touched) m.instanceColor.needsUpdate = true;
    const lit = (y.lamps ?? []).filter(isOn);
    y.lit = lit.length;
    if (lit.length) y.glow.position.set(...[0, 1, 2].map((i) => (lit.reduce((a, at) => a + Number(at.split(",")[i]), 0) / lit.length + (i === 1 ? 2 : 0.5)) * CELL));
    shine(y);
  }
  const shine = (y) => { y.glow.intensity = y.lit ? dark * Math.min(30, 9 + y.lit * 3) : 0; };
  return {
    set, signals,
    light(amount) { if (amount !== dark) { dark = amount; for (const y of drawn.values()) shine(y); } },
    /** With reduced motion, only the last tick of each turn is shown. */
    animate(now, still) {
      const next = still ? rules.ticksPerTurn - 1 : Math.floor(now / TICK);
      if (next === step) return;
      step = next;
      for (const y of drawn.values()) if (y.moving) show(y);
    },
  };
}
