import * as THREE from "three";
import { withTile, atlas } from "/ground.js";

const TICK = 220; // milliseconds each tick is shown for
const DIRECTIONS = { east: [1, 0, 0], west: [-1, 0, 0], up: [0, 1, 0], down: [0, -1, 0], south: [0, 0, 1], north: [0, 0, -1] };
const GATES = new Set(["and", "or", "not", "xor", "delay", "toggle"]);
const SOURCES = new Set(["power", "switch", "button", "daylight", "presence", "gauge"]);
const spot = (at) => at.split(",").map(Number);

const cube = new THREE.BoxGeometry(1, 1, 1), shapes = { cube, ball: new THREE.IcosahedronGeometry(0.5, 1), arrow: new THREE.ConeGeometry(0.5, 1, 4) }, made = new Map();
/** The shape with one surface pattern on it. */
const geometryOf = (shape, tile) => { const key = `${shape} ${tile}`; if (!made.has(key)) made.set(key, withTile(shapes[shape], tile)); return made.get(key); };
const MATERIAL = {
  solid: () => new THREE.MeshLambertMaterial({ color: "#fff", map: atlas }),
  clear: () => new THREE.MeshLambertMaterial({ color: "#fff", transparent: true, opacity: 0.4, depthWrite: false }),
  bright: () => new THREE.MeshBasicMaterial({ color: "#fff" }),
};
const shared = Object.fromEntries(Object.entries(MATERIAL).map(([k, make]) => [k, make()]));
const UP = new THREE.Vector3(0, 1, 0);

/** Draws everything that has been built. Lamps, wires and doors replay the last turn's ticks; roofs lift when someone is inside. */
export function createBuilds({ scene, rules, daysToRipen, anchors, labelFor, onLook }) {
  const drawn = new Map();
  let step = -1, day = 1;
  const matrix = new THREE.Matrix4(), turn = new THREE.Quaternion();
  /** One piece of a block, measured from the block's middle. */
  const piece = (shape, look, p, offset, size, dir, tile) => {
    turn.setFromUnitVectors(UP, new THREE.Vector3(...(dir ?? [0, 1, 0])));
    return { shape, look, tile, matrix: matrix.compose(new THREE.Vector3(...p.map((n, i) => n + 0.5 + offset[i])), turn, new THREE.Vector3(...size)).clone() };
  };

  function pieces(at, b, y) {
    const { blocks } = y.b, kind = rules.kinds[b.k] ?? { color: "#888888" }, p = spot(at), color = b.c ?? kind.color;
    const partAt = (q) => rules.kinds[blocks[q.join(",")]?.k]?.part;
    const still = (shape, look, offset, size, tone = color, tile = kind.texture) => ({ ...piece(shape, look, p, offset, size, null, tile), color: tone });
    const live = (on, off, shape, offset, size, dir) => ({ ...piece(shape, "bright", p, offset, size, dir), color: off, on, at });
    const light = "#ffe27a", unlit = "#39454b";
    switch (kind.part) {
      case "wire": {
        const arms = Object.values(DIRECTIONS).filter((v) => { const q = p.map((n, i) => n + v[i]), other = partAt(q); return other === "wire" ? blocks[q.join(",")].k === b.k : other && !["sign", "chest", "bed", "stove", "torch", "crop"].includes(other); });
        const off = `#${new THREE.Color(color).multiplyScalar(0.3).getHexString()}`;
        return [live(color, off, "cube", [0, 0, 0], [0.26, 0.26, 0.26]), ...arms.map((v) => live(color, off, "cube", v.map((n) => n * 0.32), v.map((n) => (n ? 0.38 : 0.18))))];
      }
      case "lamp": return [live(color, `#${new THREE.Color(color).lerp(new THREE.Color("#3a3a3a"), 0.72).getHexString()}`, "cube", [0, 0, 0], [0.86, 0.86, 0.86])];
      case "door": {
        // A door hangs along the wall it is in.
        const along = [[1, 0, 0], [-1, 0, 0]].some((v) => { const o = blocks[p.map((n, i) => n + v[i]).join(",")]; return o && !["door", "wire", "torch", "sign"].includes(rules.kinds[o.k]?.part); });
        const shut = along ? [1, 1, 0.2] : [0.2, 1, 1], ajar = along ? [[-0.4, 0, 0], [0.2, 1, 1]] : [[0, 0, -0.4], [1, 1, 0.2]], knob = along ? [[0.3, -0.2, 0], [0.1, 0.1, 0.34]] : [[0, -0.2, 0.3], [0.34, 0.1, 0.1]];
        return [{ ...still("cube", "solid", [0, 0, 0], shut), at, when: false }, { ...still("cube", "solid", ...knob, "#e3c56a", "plain"), at, when: false }, { ...still("cube", "solid", ...ajar), at, when: true }];
      }
      case "sign": return [still("cube", "solid", [0, 0.12, 0], [0.96, 0.6, 0.14], color, "planks"), still("cube", "solid", [0, -0.32, 0], [0.12, 0.36, 0.12])];
      case "chest": return [still("cube", "solid", [0, -0.14, 0], [0.9, 0.62, 0.74]), still("cube", "solid", [0, 0.27, 0], [0.96, 0.22, 0.8], "#a87a4c"), still("cube", "solid", [0, 0.14, 0.4], [0.14, 0.2, 0.08], "#e3c56a", "metal")];
      case "bed": return [still("cube", "solid", [0, -0.32, 0.45], [0.96, 0.26, 1.86], "#8a5a36", "planks"), still("cube", "solid", [0, -0.1, 0.62], [0.9, 0.2, 1.46], color, "plain"), still("cube", "solid", [0, -0.06, -0.26], [0.8, 0.22, 0.36], "#f6f2e6", "plain")];
      case "stove": return b.k === "fire"
        ? [still("cube", "solid", [0, -0.4, 0], [0.9, 0.18, 0.24], "#6b4a30", "bark"), still("cube", "solid", [0, -0.36, 0], [0.24, 0.18, 0.9], "#5d4330", "bark"), { ...still("arrow", "bright", [0, 0, 0], [0.6, 0.9, 0.6], "#ff8a3c"), flame: true }, { ...still("arrow", "bright", [0.05, -0.1, 0.05], [0.34, 0.6, 0.34], "#ffd76a"), flame: true }]
        : [still("cube", "solid", [0, 0, 0], [0.96, 1, 0.96], color, "cobble"), still("cube", "bright", [0, -0.12, 0.47], [0.5, 0.34, 0.06], "#ff9a45"), still("cube", "solid", [0, 0.46, 0], [0.8, 0.1, 0.8], "#32383b", "metal")];
      case "torch": return [still("cube", "solid", [0, -0.2, 0], [0.12, 0.6, 0.12], "#7a5236", "bark"), { ...still("cube", "bright", [0, 0.18, 0], [0.18, 0.2, 0.18], "#ffcf5c"), flame: true }];
      case "crop": {
        const ripe = day - (y.b.picked[at] ?? -99) >= daysToRipen, h = ripe ? 0.62 : 0.3;
        return [still("cube", "solid", [0, -0.47, 0], [1, 0.08, 1], "#6f4e37", "soil"), still("cube", "solid", [0, h / 2 - 0.45, 0], [0.5, h, 0.5], color, "leaf"), ...(ripe ? [[0.24, 0, 0.1], [-0.1, 0.08, 0.24], [-0.24, -0.1, -0.12]].map((o) => still("cube", "solid", o, [0.16, 0.16, 0.16], "#d8404f", "plain")) : [])];
      }
      case "bell": return [still("arrow", "solid", [0, 0, 0], [0.9, 0.9, 0.9]), live(light, unlit, "ball", [0, -0.36, 0], [0.32, 0.32, 0.32])];
      default:
    }
    if (GATES.has(kind.part)) { const v = DIRECTIONS[b.d]; return [still("cube", "solid", [0, 0, 0], [0.8, 0.5, 0.8]), live(light, unlit, "arrow", v.map((n, i) => n * 0.28 + (i === 1 && !n ? 0.32 : 0)), [0.5, 0.6, 0.5], v)]; }
    if (SOURCES.has(kind.part)) return [still("cube", "solid", [0, -0.1, 0], [0.8, 0.7, 0.8]), live(light, unlit, "ball", [0, 0.3, 0], [0.5, 0.4, 0.5])];
    if (kind.part) return [still("cube", "solid", [0, 0, 0], [0.96, 0.96, 0.96]), live(light, unlit, "cube", [0, 0.42, 0], [0.5, 0.2, 0.5]), live(light, unlit, "cube", [0, 0, 0], [0.5, 0.3, 1.02])];
    // Faces nobody can see are left out by skipping blocks that are walled in on all sides.
    if (!kind.clear && Object.values(DIRECTIONS).every((v) => { const o = blocks[p.map((n, i) => n + v[i]).join(",")]; return o && !rules.kinds[o.k]?.part && !rules.kinds[o.k]?.clear; })) return [];
    return [still("cube", kind.clear ? "clear" : "solid", [0, 0, 0], kind.clear ? [1, 1, 1] : [1.004, 1.004, 1.004])] // a hair too large, so no light shows between them;
  }

  const paint = new THREE.Color(), hidden = new THREE.Matrix4().makeScale(0, 0, 0);
  function redraw(y) {
    const { b } = y;
    for (const m of y.meshes) { y.g.remove(m); m.dispose(); }
    const groups = new Map();
    for (const [at, x] of Object.entries(b.blocks)) {
      const lid = b.roof !== null && spot(at)[1] >= b.roof;
      for (const q of pieces(at, x, y)) {
        const key = `${q.shape} ${q.look} ${q.tile ?? "plain"} ${lid ? "lid" : ""}`;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(q);
      }
    }
    y.live = [];
    y.meshes = [...groups].map(([key, parts]) => {
      const [shape, kind, tile, lid] = key.split(" "), look = lid ? (y.lid[kind] ??= Object.assign(MATERIAL[kind](), { transparent: true })) : shared[kind], m = new THREE.InstancedMesh(geometryOf(shape, tile), look, parts.length);
      m.castShadow = kind === "solid";
      m.receiveShadow = kind !== "bright";
      parts.forEach((x, i) => { m.setMatrixAt(i, x.matrix); m.setColorAt(i, paint.set(x.color)); if (x.at) y.live.push({ ...x, m, i }); });
      m.userData.lid = !!lid;
      y.g.add(m);
      return m;
    });
    const all = Object.entries(b.blocks), of = (...parts) => all.filter(([, x]) => parts.includes(rules.kinds[x.k]?.part)).map(([at]) => at);
    y.lamps = of("lamp");
    y.flames = of("torch", "stove");
    const top = Math.max(1, ...all.map(([at]) => spot(at)[1]));
    y.anchor.at.set(b.x + b.w / 2, b.y + top + 1.8, b.z + b.d / 2);
    y.anchor.el.textContent = `${b.name}${Object.keys(b.missing ?? {}).length ? " (being built)" : ""}`;
    show(y);
  }
  function add(b) {
    drop(b.id);
    const g = new THREE.Group(), el = labelFor("building work", b.name, "button");
    g.position.set(b.x, b.y, b.z);
    scene.add(g);
    el.addEventListener("click", () => onLook(b.id));
    const y = { b: { blocks: {}, picked: {}, roof: null, ...b }, g, meshes: [], live: [], signals: new Map(), length: rules.ticksPerTurn, lid: {}, fade: 1, anchor: { el, near: b.landmark ? 70 : 85, at: new THREE.Vector3() } };
    anchors.push(y.anchor);
    drawn.set(b.id, y);
    redraw(y);
  }
  function drop(id) {
    const y = drawn.get(id);
    if (!y) return;
    for (const m of y.meshes) m.dispose();
    scene.remove(y.g);
    y.anchor.el.remove();
    anchors.splice(anchors.indexOf(y.anchor), 1);
    drawn.delete(id);
  }
  function show(y) {
    const t = Math.max(0, step) % y.length, isOn = (at) => y.signals.get(at)?.[t] === "1", touched = new Set();
    for (const x of y.live) {
      const on = isOn(x.at) || (x.when !== undefined && y.open);
      if (x.when !== undefined) { x.m.setMatrixAt(x.i, on === x.when ? x.matrix : hidden); x.m.instanceMatrix.needsUpdate = true; }
      else { x.m.setColorAt(x.i, paint.set(on ? x.on : x.color)); touched.add(x.m); }
    }
    for (const m of touched) m.instanceColor.needsUpdate = true;
    y.lit = y.lamps.filter(isOn);
  }
  return {
    add, drop,
    get: (id) => drawn.get(id)?.b,
    /** Whether a block belongs to a roof that is lifted right now. */
    hides: (id, at) => { const y = drawn.get(id); return !!y && y.fade < 0.5 && y.b.roof !== null && spot(at)[1] >= y.b.roof; },
    all: () => [...drawn.values()].map((y) => y.b),
    clear() { for (const id of [...drawn.keys()]) drop(id); },
    /** Puts blocks in place and takes others away. */
    change(id, placed, removed, roof) {
      const y = drawn.get(id);
      if (!y) return;
      Object.assign(y.b.blocks, placed);
      for (const at of removed) delete y.b.blocks[at];
      if (roof !== undefined) y.b.roof = roof;
      redraw(y);
    },
    picked(id, picked) { const y = drawn.get(id); if (y) { Object.assign(y.b.picked, picked); redraw(y); } },
    signals(list) {
      const now = new Map(list.map((x) => [x.id, x.signals]));
      for (const [id, y] of drawn) {
        const s = now.get(id) ?? {}, key = JSON.stringify(s);
        if (y.key === key) continue;
        Object.assign(y, { key, signals: new Map(Object.entries(s).flatMap(([pattern, at]) => at.split(" ").map((x) => [x, pattern]))), length: Object.keys(s)[0]?.length ?? 1, moving: Object.keys(s).some((p) => p.includes("0")) });
        show(y);
      }
    },
    details(list) { for (const x of list) { const y = drawn.get(x.id); if (y) { y.b.missing = x.missing; y.anchor.el.textContent = `${x.name}${Object.keys(x.missing).length ? " (being built)" : ""}`; } } },
    newDay(n) { if (n === day) return; day = n; for (const y of drawn.values()) if (y.flames && Object.values(y.b.blocks).some((x) => rules.kinds[x.k]?.part === "crop")) redraw(y); },
    /** Everything that shines, for the lights at night. */
    glowing: () => [...drawn.values()].flatMap((y) => [...y.flames, ...(y.lit ?? [])].map((at) => { const p = spot(at); return [y.b.x + p[0] + 0.5, y.b.y + p[1] + 0.8, y.b.z + p[2] + 0.5]; })),
    /** `people` are the spots where anyone stands. With reduced motion, only the last tick of each turn is shown. */
    animate(now, dt, still, people) {
      const next = still ? rules.ticksPerTurn - 1 : Math.floor(now / TICK), ticked = next !== step;
      step = next;
      for (const y of drawn.values()) {
        const { b } = y, near = people.filter((p) => p.x > b.x - 0.8 && p.x < b.x + b.w + 0.8 && p.z > b.z - 0.8 && p.z < b.z + b.d + 0.8), within = b.roof !== null && near.some((p) => p.x > b.x && p.x < b.x + b.w && p.z > b.z && p.z < b.z + b.d && p.y >= b.y && p.y < b.y + b.roof);
        const open = near.length > 0 && y.live.some((x) => x.when && near.some((p) => { const [i, j, k] = spot(x.at); return Math.hypot(b.x + i + 0.5 - p.x, b.z + k + 0.5 - p.z) < 1.3 && Math.abs(b.y + j - p.y) < 2; }));
        if (open !== !!y.open || (ticked && y.moving)) { y.open = open; show(y); }
        const goal = within ? 0 : 1;
        if (y.fade === goal) continue;
        y.fade = Math.abs(goal - y.fade) < 0.02 ? goal : y.fade + (goal - y.fade) * Math.min(1, dt * 5);
        for (const [kind, m] of Object.entries(y.lid)) { m.opacity = y.fade * (kind === "clear" ? 0.4 : 1); m.depthWrite = y.fade > 0.95 && kind !== "clear"; }
        for (const m of y.meshes) if (m.userData.lid) { m.visible = y.fade > 0.03; m.castShadow = y.fade > 0.5; }
      }
    },
  };
}
