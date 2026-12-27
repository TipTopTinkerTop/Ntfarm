import * as THREE from "three";
import { OrbitControls } from "/lib/OrbitControls.js";
import { createYards, CELL } from "/blocks.js";
import { makeTerrain, mix, random, smooth } from "/terrain.js";

const C = (hex) => new THREE.Color(hex);
const SKY = [ // hour, sky, sunlight colour, sun strength, ambient strength
  [0, "#141f3c", "#7f97d8", 0.5, 0.7], [3.5, "#1b2a4d", "#7f97d8", 0.5, 0.75], [5, "#33507a", "#ffb58a", 0.5, 0.9], [7, "#f0c9a8", "#ffd0a0", 1.7, 1.4], [10, "#a9d8e6", "#fff3dc", 2.7, 1.7],
  [16, "#9fd0e0", "#fff0d0", 2.6, 1.7], [19, "#eba987", "#ff9d66", 1.8, 1.2], [21, "#3d4a78", "#8fa3e0", 0.7, 0.9], [22, "#182544", "#7f97d8", 0.55, 0.75],
].map(([h, sky, sun, s, a]) => ({ h, sky: C(sky), sun: C(sun), s, a }));

const material = (color, extra) => new THREE.MeshLambertMaterial({ color, flatShading: true, ...extra });
const M = {
  wood: material("#9a6b43"), dark: material("#5d4330"), stone: material("#9aa3a5"), plaster: material("#efe4cf"), roof: material("#b5523b"),
  roofAlt: material("#3f6f7a"), pine: material("#2f6b4f"), pineLight: material("#3f8259"), leaf: material("#6da34d"), sand: material("#dcc48e"),
  berry: material("#d1495b"), skin: material("#f0c8a0"), glass: material("#8ad0c0", { transparent: true, opacity: 0.75 }),
  window: new THREE.MeshLambertMaterial({ color: "#ffe2a0", emissive: "#ffb84d", emissiveIntensity: 0 }),
  fire: new THREE.MeshBasicMaterial({ color: "#ff8a3c" }), lamp: new THREE.MeshBasicMaterial({ color: "#ff5a4d" }), soil: material("#6f4e37"),
  hide: material("#8a6a48", { side: THREE.DoubleSide }), eyes: new THREE.MeshBasicMaterial({ color: "#ffd84a" }),
};
function part(geometry, mat, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) {
  const m = new THREE.Mesh(geometry, mat);
  m.position.set(x, y, z);
  m.rotation.set(rx, ry, rz);
  m.castShadow = m.receiveShadow = true;
  return m;
}
const box = (w, h, d, mat, ...at) => part(new THREE.BoxGeometry(w, h, d), mat, ...at);
const cone = (r, h, n, mat, ...at) => part(new THREE.ConeGeometry(r, h, n), mat, ...at);
const tube = (r1, r2, h, n, mat, ...at) => part(new THREE.CylinderGeometry(r1, r2, h, n), mat, ...at);
const group = (...parts) => { const g = new THREE.Group(); if (parts.length) g.add(...parts); return g; };

/** One entry per "shape" used in island.json. */
const SHAPES = {
  house: (n) => group(box(2.4, 1.5, 2, M.plaster, 0, 0.75, 0), part(new THREE.CylinderGeometry(0.01, 1.85, 1.2, 4), n % 2 ? M.roof : M.roofAlt, 0, 2.1, 0, 0, Math.PI / 4), box(0.5, 0.95, 0.1, M.dark, 0, 0.48, 1.01), box(0.4, 0.4, 0.1, M.window, 0.75, 0.9, 1.01), box(0.4, 0.4, 0.1, M.window, -0.75, 0.9, 1.01)),
  hall: (n) => group(box(4, 1.8, 2.4, M.stone, 0, 0.9, 0), part(new THREE.CylinderGeometry(1.75, 1.75, 4.3, 3), n % 2 ? M.roofAlt : M.roof, 0, 2.35, 0, 0, Math.PI / 6, Math.PI / 2), box(0.8, 1.2, 0.1, M.dark, 0, 0.6, 1.22), ...[-1.4, -0.8, 0.8, 1.4].map((x) => box(0.3, 0.7, 0.1, M.window, x, 1, 1.22))),
  tower: () => group(tube(0.9, 1.2, 4.6, 8, M.stone, 0, 2.3, 0), tube(1.2, 1.1, 0.4, 8, M.dark, 0, 4.7, 0), tube(0.65, 0.65, 0.8, 8, M.window, 0, 5.3, 0), cone(1.1, 1, 8, M.roof, 0, 6.2, 0)),
  garden: () => group(box(3, 0.2, 2.4, M.soil, 0, 0.1, 0), ...[-1, 0, 1].flatMap((x) => [-0.6, 0.6].map((z) => part(new THREE.IcosahedronGeometry(0.33, 0), x ? M.leaf : M.berry, x, 0.42, z)))),
  fire: () => group(...[0, 1, 2, 3, 4, 5, 6].map((i) => part(new THREE.DodecahedronGeometry(0.2, 0), M.stone, Math.cos(i * 0.9) * 0.75, 0.12, Math.sin(i * 0.9) * 0.75)), tube(0.09, 0.09, 1, 5, M.dark, 0, 0.2, 0, 0, 0, 1.2), tube(0.09, 0.09, 1, 5, M.dark, 0, 0.2, 0, 1.2, 0, 0), cone(0.35, 0.9, 6, M.fire, 0, 0.65, 0)),
  boat: () => group(part(new THREE.CylinderGeometry(0.75, 0.35, 2.8, 6, 1, false, 0, Math.PI), M.wood, 0, 0.6, 0, Math.PI / 2, 0, Math.PI / 2), tube(0.06, 0.08, 2.6, 5, M.dark, 0, 1.8, 0), part(new THREE.ConeGeometry(0.9, 1.9, 3), M.plaster, 0.1, 2.1, 0, 0, 0.5, 0)),
  monument: () => group(box(1.8, 0.35, 1.8, M.stone, 0, 0.17, 0), part(new THREE.CylinderGeometry(0.25, 0.55, 3, 4), M.stone, 0, 1.8, 0, 0, 0.5, 0.05)),
};
const PLACE_PROPS = {
  press: () => group(box(1.7, 0.9, 1.1, M.dark, -4.9, 0.45, -1.9), box(1.3, 0.25, 0.8, M.plaster, -4.9, 1.05, -1.9), tube(0.05, 0.05, 1.8, 5, M.wood, -5.7, 0.9, -1.9), tube(0.05, 0.05, 1.8, 5, M.wood, -4.1, 0.9, -1.9), box(2.2, 0.1, 1.6, M.roofAlt, -4.9, 1.9, -1.9, 0.15), tube(0.7, 0.75, 0.7, 9, M.stone, 0, 0.35, 0), tube(0.55, 0.55, 0.05, 9, M.glass, 0, 0.68, 0)),
  radio: () => group(box(1.8, 1.3, 1.6, M.plaster, -2.6, 0.65, -1), box(2.1, 0.15, 1.9, M.roof, -2.6, 1.4, -1, 0.1), box(0.4, 0.4, 0.1, M.window, -2.6, 0.75, -0.17), tube(0.06, 0.25, 7, 4, M.stone, -4.1, 3.5, -1.6), box(1.4, 0.07, 0.07, M.stone, -4.1, 5.2, -1.6), box(1, 0.07, 0.07, M.stone, -4.1, 6, -1.6), part(new THREE.SphereGeometry(0.18, 8, 6), M.lamp, -4.1, 7.1, -1.6)),
};
const RESOURCE_PROPS = {
  fish: (p) => { const a = Math.atan2(p.z, p.x); const g = group(box(9, 0.18, 1.7, M.wood, 7.5, 0.15, 0), ...[4, 7, 10, 11.7].flatMap((x) => [-0.8, 0.8].map((z) => tube(0.12, 0.12, 3.4, 5, M.dark, x, -1.1, z)))); g.rotation.y = -a; return g; },
  stone: () => group(...[[-3.4, 0.6, -2, 1.7], [-1.8, 0.45, -3.6, 1.2], [-4.4, 0.4, 0.2, 1.1], [3, 0.3, -3.4, 0.8]].map(([x, y, z, s]) => box(s, s * 0.8, s, M.stone, x, y, z, 0, x))),
  fruit: () => group(...[[-3.6, -2.4], [-4.4, 0.6], [3.8, 2.6], [3.4, -3.2], [0.4, 4.6]].flatMap(([x, z], i) => [tube(0.13, 0.2, 1.1, 5, M.dark, x, 0.55, z), part(new THREE.IcosahedronGeometry(1, 0), M.leaf, x, 1.6, z), ...[0, 1, 2].map((k) => part(new THREE.IcosahedronGeometry(0.16, 0), M.berry, x + Math.cos(k * 2 + i) * 0.9, 1.5, z + Math.sin(k * 2 + i) * 0.9))])),
};

/** Creatures of the night, one entry per "shape" in island.json. */
const beast = (mat, w, h, l, snout) => group(box(w, h, l, mat, 0, h * 1.15, 0), box(w * 0.75, h * 0.8, l * 0.35, mat, 0, h * 1.5, l * 0.6), box(w * 0.4, h * 0.35, snout, mat, 0, h * 1.35, l * 0.75 + snout / 2),
  ...[-1, 1].flatMap((x) => [-1, 1].map((z) => box(w * 0.25, h * 0.8, w * 0.25, mat, x * w * 0.32, h * 0.4, z * l * 0.36))), ...[-1, 1].map((x) => part(new THREE.SphereGeometry(0.07, 6, 5), M.eyes, x * w * 0.2, h * 1.65, l * 0.79)));
const CREATURES = {
  wolf: (mat) => { const g = beast(mat, 0.6, 0.6, 1.4, 0.4); g.add(cone(0.12, 0.3, 4, mat, -0.16, 1.28, 0.8), cone(0.12, 0.3, 4, mat, 0.16, 1.28, 0.8), tube(0.05, 0.12, 0.8, 5, mat, 0, 0.9, -0.95, 0.9)); return g; },
  boar: (mat) => { const g = beast(mat, 0.85, 0.75, 1.3, 0.3); g.add(cone(0.06, 0.35, 5, M.plaster, -0.22, 1.05, 1.2, 0.5), cone(0.06, 0.35, 5, M.plaster, 0.22, 1.05, 1.2, 0.5)); return g; },
  zombie: (mat) => group(box(0.7, 1, 0.4, M.roofAlt, 0, 1.2, 0), box(0.5, 0.5, 0.5, mat, 0, 1.98, 0), box(0.2, 0.2, 0.95, mat, -0.45, 1.5, 0.45), box(0.2, 0.2, 0.95, mat, 0.45, 1.5, 0.45), box(0.25, 0.75, 0.3, M.dark, -0.2, 0.37, 0), box(0.25, 0.75, 0.3, M.dark, 0.2, 0.37, 0), ...[-0.12, 0.12].map((x) => part(new THREE.SphereGeometry(0.06, 6, 5), M.eyes, x, 2.02, 0.26))),
};
/** What villagers visibly wear and carry, by slot. */
const WORN = {
  weapon: () => group(tube(0.05, 0.05, 1.7, 5, M.wood, 0.58, 0.95, 0.2, 0.12), cone(0.12, 0.35, 5, M.stone, 0.58, 1.95, 0.32, 0.12)),
  shield: () => part(new THREE.CylinderGeometry(0.4, 0.4, 0.1, 8), M.wood, -0.52, 0.8, 0.25, Math.PI / 2, 0, 0.3),
  armor: (k) => tube(0.44, 0.5, 0.5, 7, k === "bonemail" ? M.plaster : M.dark, 0, 0.8, 0),
  clothes: () => part(new THREE.CylinderGeometry(0.36, 0.68, 1.1, 7, 1, true, Math.PI * 0.6, Math.PI * 0.8), M.hide, 0, 0.66, 0),
  hat: () => tube(0.38, 0.44, 0.24, 7, M.hide, 0, 1.62, 0),
};

export function createScene(canvas, labels, island, { onPick }) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  const scene = new THREE.Scene();
  scene.background = C("#a9d8e6");
  const { height, onPath, reach, yards, inYard } = makeTerrain(island.places, island.yards ? island.blocks.size[0] * CELL : 0);
  scene.fog = new THREE.Fog("#a9d8e6", reach * 3.2, reach * 7);
  const camera = new THREE.PerspectiveCamera(38, 1, 0.5, 600);
  const controls = new OrbitControls(camera, canvas);
  Object.assign(controls, { enableDamping: true, maxPolarAngle: 1.42, minDistance: 14, maxDistance: reach * 4.6 });
  controls.target.set(0, 1, 0);
  const sun = new THREE.DirectionalLight("#fff", 2.5);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.bias = -0.001;
  sun.shadow.normalBias = 0.05;
  Object.assign(sun.shadow.camera, { left: -reach * 1.4, right: reach * 1.4, top: reach * 1.4, bottom: -reach * 1.4, near: 1, far: 220 });
  const ambient = new THREE.HemisphereLight("#dff2ff", "#6b7d56", 1.6);
  scene.add(sun, ambient);

  // Ground
  const sheet = new THREE.PlaneGeometry(reach * 3.4, reach * 3.4, 130, 130).toNonIndexed();
  sheet.rotateX(-Math.PI / 2);
  const corners = sheet.attributes.position, kept = [];
  for (let i = 0; i < corners.count; i += 3) {
    const face = [i, i + 1, i + 2].map((k) => [corners.getX(k), height(corners.getX(k), corners.getZ(k)), corners.getZ(k)]);
    if (face.some(([, y]) => y > -2.6)) kept.push(...face.flat()); // the deep seabed is never seen
  }
  const ground = new THREE.BufferGeometry();
  ground.setAttribute("position", new THREE.Float32BufferAttribute(kept, 3));
  const pos = ground.attributes.position;
  ground.computeVertexNormals();
  const tint = { sand: C("#e6d3a1"), wet: C("#b9a677"), grass: C("#86b35d"), lush: C("#6b9e4f"), rock: C("#9a9f98"), path: C("#d3bd8b") };
  const colors = new Float32Array(pos.count * 3);
  const r = random(11);
  for (let i = 0; i < pos.count; i += 3) {
    const x = (pos.getX(i) + pos.getX(i + 1) + pos.getX(i + 2)) / 3, y = (pos.getY(i) + pos.getY(i + 1) + pos.getY(i + 2)) / 3, z = (pos.getZ(i) + pos.getZ(i + 1) + pos.getZ(i + 2)) / 3;
    const steep = 1 - ground.attributes.normal.getY(i);
    const c = y < 0.1 ? tint.wet.clone() : y < 0.95 ? tint.sand.clone() : tint.grass.clone().lerp(tint.lush, r());
    if (y > 1) c.lerp(tint.rock, Math.max(smooth(0.14, 0.32, steep), smooth(7.5, 10, y)));
    if (y > 0.3 && onPath(x, z) < 0.95) c.copy(tint.path);
    c.offsetHSL(0, 0, (r() - 0.5) * 0.025);
    for (let k = 0; k < 3; k++) c.toArray(colors, (i + k) * 3);
  }
  ground.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  const land = new THREE.Mesh(ground, new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }));
  land.receiveShadow = true;
  scene.add(land);

  // Sea
  const seaGeometry = new THREE.PlaneGeometry(reach * 15, reach * 15, 90, 90);
  seaGeometry.rotateX(-Math.PI / 2);
  const seaMaterial = material("#2f93a6", { transparent: true, opacity: 0.86 });
  scene.add(new THREE.Mesh(seaGeometry, seaMaterial));
  const seaPos = seaGeometry.attributes.position;

  // Trees and rocks, scattered but kept off paths and out of places
  const spots = { pine: [], palm: [], rock: [] };
  const grove = island.places.find((p) => p.resource === "wood");
  for (let tries = 0; tries < 2600; tries++) {
    const near = grove && tries % 3 === 0;
    const x = near ? grove.x + (r() - 0.5) * 26 : (r() - 0.5) * reach * 2.7, z = near ? grove.z + (r() - 0.5) * 26 : (r() - 0.5) * reach * 2.7;
    const y = height(x, z), clear = Math.min(...island.places.map((p) => Math.hypot(p.x - x, p.z - z)));
    if (y < 0.55 || clear < 8.6 || onPath(x, z) < 1.8 || inYard(x, z, 1.2)) continue;
    const kind = y < 1.05 ? "palm" : y > 7 ? "rock" : near || r() < 0.16 ? "pine" : r() < 0.05 ? "rock" : null;
    if (!kind || spots.pine.length + spots.palm.length > 230 || Object.values(spots).flat().some((s) => Math.hypot(s.x - x, s.z - z) < (kind === "palm" ? 3.4 : 1.7))) continue;
    if (kind === "palm" && r() < 0.6) continue;
    spots[kind].push({ x, y, z, s: 0.75 + r() * 0.6, a: r() * 6.3 });
  }
  const dummy = new THREE.Object3D();
  function scatter(list, pieces) {
    for (const [geometry, mat, dy = 0, dx = 0] of pieces) {
      const m = new THREE.InstancedMesh(geometry, mat, list.length);
      m.castShadow = m.receiveShadow = true;
      list.forEach((t, i) => {
        dummy.position.set(t.x + dx * t.s * Math.cos(t.a), t.y + dy * t.s, t.z - dx * t.s * Math.sin(t.a));
        dummy.rotation.set(0, t.a, 0);
        dummy.scale.setScalar(t.s);
        dummy.updateMatrix();
        m.setMatrixAt(i, dummy.matrix);
      });
      scene.add(m);
    }
  }
  scatter(spots.pine, [[new THREE.CylinderGeometry(0.13, 0.2, 1, 5), M.dark, 0.4], [new THREE.ConeGeometry(1.15, 1.9, 6), M.pine, 1.6], [new THREE.ConeGeometry(0.85, 1.6, 6), M.pineLight, 2.6]]);
  const frond = new THREE.ConeGeometry(0.32, 1.9, 3);
  frond.rotateZ(-1.95);
  frond.translate(0.95, -0.12, 0);
  const trunk = new THREE.CylinderGeometry(0.1, 0.18, 2.9, 5);
  trunk.rotateZ(-0.16);
  scatter(spots.palm, [[trunk, M.wood, 1.35]]);
  scatter(spots.palm.flatMap((t) => [0, 1, 2, 3, 4, 5].map((k) => ({ ...t, x: t.x + 0.24 * t.s * Math.cos(t.a), z: t.z - 0.24 * t.s * Math.sin(t.a), a: t.a + k * 1.05 }))), [[frond, M.leaf, 2.8]]);
  scatter(spots.rock, [[new THREE.DodecahedronGeometry(0.7, 0), M.stone, 0.2]]);

  // Places
  const labelFor = (cls, text) => { const el = document.createElement("div"); el.className = `label ${cls}`; el.textContent = text; labels.append(el); return el; };
  const anchors = [];
  for (const p of island.places) {
    const y = height(p.x, p.z);
    for (const h of [...(p.has ?? []), p.resource]) {
      const g = (PLACE_PROPS[h] ?? RESOURCE_PROPS[h])?.(p);
      if (!g) continue;
      g.position.set(p.x, y, p.z);
      scene.add(g);
    }
    anchors.push({ el: labelFor("place", p.name), at: new THREE.Vector3(p.x, y + 5.2, p.z), far: true });
  }

  // Bottles float just off whichever place catches them
  const shore = island.places.find((p) => p.has?.includes("bottles"));
  const bottles = new THREE.Group();
  scene.add(bottles);
  function setBottles(n) {
    n = Math.min(n, 6);
    while (bottles.children.length > n) bottles.remove(bottles.children.at(-1));
    while (shore && bottles.children.length < n) {
      const i = bottles.children.length, a = Math.atan2(shore.z, shore.x) + (i - 2) * 0.05;
      let d = Math.hypot(shore.x, shore.z);
      while (height(Math.cos(a) * d, Math.sin(a) * d) > -0.25 && d < reach * 2) d += 0.4;
      const b = group(tube(0.24, 0.24, 0.8, 8, M.glass), tube(0.09, 0.2, 0.3, 8, M.glass, 0, 0.52, 0), tube(0.09, 0.09, 0.14, 6, M.wood, 0, 0.72, 0), tube(0.08, 0.08, 0.55, 5, M.plaster));
      b.position.set(Math.cos(a) * d, 0.25, Math.sin(a) * d);
      b.rotation.z = 0.7;
      b.scale.setScalar(1.5);
      bottles.add(b);
    }
  }

  // Buildings
  const built = new Map();
  // Plots ring each place on level ground, away from the paths where possible.
  const plots = new Map(island.places.map((p) => {
    const level = height(p.x, p.z), ring = [];
    for (const d of [6.6, 10.2]) for (let k = 0; k < 9; k++) {
      const a = 0.4 + k * 2.4, x = p.x + Math.cos(a) * d, z = p.z + Math.sin(a) * d;
      const uneven = Math.max(...[[1.6, 1.4], [-1.6, 1.4], [1.6, -1.4], [-1.6, -1.4]].map(([dx, dz]) => Math.abs(height(x + dx, z + dz) - level)));
      const crowded = ring.some((q) => Math.hypot(q.x - x, q.z - z) < 4);
      if (!crowded) ring.push({ x, z, cost: uneven * 4 + (onPath(x, z) < 2.4 ? 3 : 0) + (inYard(x, z, 2) ? 40 : 0) + d * 0.1 });
    }
    return [p.id, ring.sort((a, b) => a.cost - b.cost)];
  }));
  const slot = (p, i) => { const ring = plots.get(p.id), q = ring[i % ring.length]; return [q.x, q.z]; };
  function setBuildings(list) {
    const perPlace = {};
    for (const b of list) {
      const i = (perPlace[b.place] = (perPlace[b.place] ?? -1) + 1);
      const missing = Object.values(b.missing).reduce((x, y) => x + y, 0);
      const old = built.get(b.id);
      if (old && old.missing === missing) continue;
      if (old) { scene.remove(old.g); old.anchor.el.remove(); anchors.splice(anchors.indexOf(old.anchor), 1); }
      const p = island.places.find((q) => q.id === b.place);
      if (!p) continue;
      const recipe = island.buildings[b.type];
      const total = Object.values(recipe?.needs ?? {}).reduce((x, y) => x + y, 0) || 1;
      const [x, z] = slot(p, i);
      const g = (SHAPES[recipe?.shape] ?? SHAPES.house)(b.id);
      if (!b.done) {
        g.scale.y = Math.max(0.12, 1 - missing / total);
        g.add(...[[-1.5, -1.2], [1.5, -1.2], [-1.5, 1.2], [1.5, 1.2]].map(([px, pz]) => tube(0.05, 0.05, 2.4, 4, M.wood, px, 1.2, pz)));
      }
      const y = height(x, z);
      g.position.set(x, y, z);
      g.rotation.y = Math.atan2(p.x - x, p.z - z);
      scene.add(g);
      const anchor = { el: labelFor("building", b.done ? b.name : `${b.name} (being built)`), at: new THREE.Vector3(x, y + 3, z), near: 48 };
      anchors.push(anchor);
      built.set(b.id, { g, missing, anchor });
    }
  }

  // Yards for blocks
  const blockYards = createYards({ scene, rules: island.blocks, yards, height, anchors, labelFor, onLook: (place) => lookAt(place) });
  let lookingAt = null;
  function lookAt(place) {
    const y = yards.get(place);
    if (!y) return;
    following = null;
    returning = false;
    lookingAt = new THREE.Vector3(y.x, height(y.x, y.z) + 1.2, y.z);
  }

  // Villagers
  const people = new Map();
  const standing = (p, i, n) => { const a = (i / Math.max(n, 1)) * Math.PI * 2 + p.x; return new THREE.Vector3(p.x + Math.cos(a) * 2.9, 0, p.z + Math.sin(a) * 2.9); };
  function person(v) {
    const g = group(tube(0.3, 0.52, 1.05, 7, material(v.color), 0, 0.62, 0), part(new THREE.IcosahedronGeometry(0.36, 1), M.skin, 0, 1.42, 0), cone(0.42, 0.42, 7, material(C(v.color).multiplyScalar(0.72)), 0, 1.78, 0));
    g.scale.setScalar(1.25);
    g.traverse((o) => { o.userData.villager = v.id; });
    scene.add(g);
    const el = document.createElement("button");
    el.className = "label villager";
    el.style.setProperty("--c", v.color);
    const name = document.createElement("span");
    name.textContent = v.name;
    const bubble = document.createElement("p");
    bubble.hidden = true;
    el.append(bubble, name);
    el.addEventListener("click", () => onPick(v.id));
    labels.append(el);
    return { g, el, width: name.offsetWidth, bubble, route: [], place: null, until: 0 };
  }
  /** Shows the gear someone carries, and a child's smaller size. */
  function dress(p, v) {
    const { gear } = island.danger, worth = (g) => (g.damage ?? 0) + (g.guard ?? 0) + (g.warm ?? 0), wears = {};
    for (const [k, g] of Object.entries(gear)) if (WORN[g.slot] && v.inventory[k] && !(worth(gear[wears[g.slot]] ?? {}) > worth(g))) wears[g.slot] = k;
    const key = JSON.stringify(wears);
    p.g.scale.setScalar(v.child ? 0.8 : 1.25);
    if (p.gear === key) return;
    p.gear = key;
    if (p.worn) p.g.remove(p.worn);
    p.worn = group(...Object.entries(wears).map(([slot, k]) => WORN[slot](k)));
    p.worn.traverse((o) => { o.userData.villager = v.id; });
    p.g.add(p.worn);
  }

  // Creatures come and go with the night
  const creatures = new Map();
  function setCreatures(list) {
    for (const [id, c] of creatures) if (!list.some((x) => x.id === id)) { scene.remove(c.g); creatures.delete(id); }
    list.forEach((x) => {
      const p = island.places.find((q) => q.id === x.place), kind = island.danger.creatures[x.kind];
      if (!p || !kind) return;
      const a = x.id * 2.4, to = new THREE.Vector3(p.x + Math.cos(a) * 5, 0, p.z + Math.sin(a) * 5);
      let c = creatures.get(x.id);
      if (!c) {
        c = { g: (CREATURES[kind.shape] ?? CREATURES.wolf)(material(kind.color)), at: p };
        c.g.scale.setScalar(1.3);
        c.g.position.set(to.x, height(to.x, to.z), to.z);
        scene.add(c.g);
        creatures.set(x.id, c);
      }
      Object.assign(c, { to, at: p });
    });
  }
  // Each grave is a small stone near where they fell
  const graves = new Map();
  function setGraves(list) {
    list.forEach((x, i) => {
      if (graves.has(x.id)) return;
      const p = island.places.find((q) => q.id === x.place) ?? island.places[0], a = 1 + i * 0.7;
      const at = new THREE.Vector3(p.x + Math.cos(a) * 6.2, 0, p.z + Math.sin(a) * 6.2);
      at.y = height(at.x, at.z);
      const g = group(box(0.7, 0.9, 0.2, M.stone, 0, 0.45, 0), part(new THREE.CylinderGeometry(0.35, 0.35, 0.2, 10), M.stone, 0, 0.9, 0, Math.PI / 2), box(0.8, 0.12, 1.2, M.soil, 0, 0.03, 0.6), part(new THREE.IcosahedronGeometry(0.13, 0), material(x.color), 0, 0.18, 0.5));
      g.position.copy(at);
      scene.add(g);
      anchors.push({ el: labelFor("building", x.name), at: at.clone().add(new THREE.Vector3(0, 1.4, 0)), near: 40 });
      graves.set(x.id, g);
    });
  }

  function setVillagers(list, thinking) {
    for (const [id, p] of people) if (!list.some((v) => v.id === id)) { scene.remove(p.g); p.el.remove(); people.delete(id); }
    for (const v of list) {
      let p = people.get(v.id);
      const here = list.filter((o) => o.place === v.place);
      const place = island.places.find((q) => q.id === v.place);
      if (!place) continue;
      const spot = standing(place, here.findIndex((o) => o.id === v.id), here.length);
      if (!p) { people.set(v.id, (p = person(v))); p.g.position.copy(spot); p.place = v.place; }
      else if (p.place !== v.place) {
        const hub = island.places[0], from = island.places.find((q) => q.id === p.place);
        p.route = [from, hub].filter((q) => q && q.id !== v.place).map((q) => new THREE.Vector3(q.x, 0, q.z)).concat(spot);
        p.place = v.place;
      } else if (p.route.length) p.route[p.route.length - 1] = spot;
      else if (Math.hypot(p.g.position.x - spot.x, p.g.position.z - spot.z) > 0.3) p.route = [spot];
      p.el.classList.toggle("thinking", thinking === v.id);
      p.el.classList.toggle("hurt", v.health < 40);
      p.g.visible = !v.sheltered;
      dress(p, v);
    }
  }
  function say(id, text) {
    const p = people.get(id);
    if (!p) return;
    p.bubble.textContent = text.length > 120 ? `${text.slice(0, 118).trimEnd()}…` : text;
    p.bubble.hidden = false;
    p.until = performance.now() + 5000 + text.length * 40;
    // Two bubbles at a time stay readable.
    [...people.values()].filter((q) => !q.bubble.hidden).sort((a, b) => b.until - a.until).slice(2).forEach((q) => { q.bubble.hidden = true; });
  }

  let hour = 12, shownHour = null, following = null;
  const sky = C("#000"), sunColor = C("#000");
  function light(h) {
    const k = Math.max(0, SKY.findIndex((s, i) => i === SKY.length - 1 || h < SKY[i + 1].h));
    const a = SKY[k], b = SKY[Math.min(k + 1, SKY.length - 1)], t = b === a ? 0 : Math.min(1, Math.max(0, (h - a.h) / (b.h - a.h)));
    scene.background.copy(sky.copy(a.sky).lerp(b.sky, t));
    scene.fog.color.copy(sky);
    sun.color.copy(sunColor.copy(a.sun).lerp(b.sun, t));
    sun.intensity = mix(a.s, b.s, t);
    ambient.intensity = mix(a.a, b.a, t);
    const angle = ((Math.min(Math.max(h, 6.8), 19.8) - 6) / 15) * Math.PI;
    sun.position.set(Math.cos(angle) * 80, 22 + Math.sin(angle) * 62, 42);
    const dark = Math.max(smooth(17.5, 20.5, h), 1 - smooth(5.5, 7.5, h));
    M.window.emissiveIntensity = dark * 1.4;
    blockYards.light(dark);
    seaMaterial.color.set("#2f93a6").lerp(C("#1c3c66"), dark * 0.85);
  }

  function resize() {
    const { clientWidth: w, clientHeight: h } = canvas.parentElement;
    if (!w || !h) return; // hidden behind the worlds screen
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  new ResizeObserver(resize).observe(canvas.parentElement);
  resize();
  const fit = Math.max(1, 1.45 / camera.aspect);
  camera.position.set(reach * 0.55 * fit, reach * 1.45 * fit, reach * 2.55 * fit);

  const ray = new THREE.Raycaster();
  let down = null;
  canvas.addEventListener("pointerdown", (e) => { down = [e.clientX, e.clientY]; });
  canvas.addEventListener("pointerup", (e) => {
    if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5) return;
    const b = canvas.getBoundingClientRect();
    ray.setFromCamera(new THREE.Vector2(((e.clientX - b.left) / b.width) * 2 - 1, 1 - ((e.clientY - b.top) / b.height) * 2), camera);
    const hit = ray.intersectObjects([...people.values()].map((p) => p.g), true)[0];
    if (hit) onPick(hit.object.userData.villager);
  });
  controls.addEventListener("start", () => { following = lookingAt = null; });

  const home = camera.position.clone();
  let returning = false;
  controls.addEventListener("start", () => { returning = false; });
  const v3 = new THREE.Vector3();
  const wide = (el) => el.offsetWidth / 2 + 4;
  /** Places a label over a point in the world. Labels sharing `taken` are nudged upward until none overlap. */
  function project(el, at, raise = 0, taken = null, width = 0, avoid = null) {
    v3.copy(at);
    v3.y += raise;
    v3.project(camera);
    const { clientWidth: w, clientHeight: h } = canvas;
    const off = v3.z > 1 || Math.abs(v3.x) > 1.05 || Math.abs(v3.y) > 1.05;
    el.style.visibility = off ? "hidden" : "visible";
    if (off) return;
    if (avoid) {
      const ax = ((v3.x + 1) / 2) * w, ay = ((1 - v3.y) / 2) * h;
      if (avoid.some((t) => Math.abs(t.x - ax) < t.width / 2 + wide(el) && Math.abs(t.y - ay) < 24)) { el.style.visibility = "hidden"; return; }
    }
    const x = taken ? Math.min(Math.max(((v3.x + 1) / 2) * w, wide(el)), w - wide(el)) : ((v3.x + 1) / 2) * w;
    let y = ((1 - v3.y) / 2) * h;
    if (taken) {
      for (const t of taken) if (Math.abs(t.x - x) < (t.width + width) / 2 + 3 && Math.abs(t.y - y) < 27) y = t.y - 27;
      taken.push({ x, y, width });
      taken.sort((a, b) => b.y - a.y);
    }
    el.style.transform = `translate(${x}px, ${y}px) translate(-50%, -100%)`;
  }
  const still = matchMedia("(prefers-reduced-motion: reduce)");
  let before = performance.now();
  function frame(now) {
    if (!canvas.clientWidth) return;
    const dt = Math.min(0.1, (now - before) / 1000);
    before = now;
    shownHour = shownHour === null || Math.abs(hour - shownHour) < 0.01 ? hour : hour < shownHour - 8 ? hour : mix(shownHour, hour, Math.min(1, dt * 0.8));
    light(shownHour);
    if (!still.matches) {
      for (let i = 0; i < seaPos.count; i++) seaPos.setY(i, Math.sin(seaPos.getX(i) * 0.35 + now * 0.0008) * 0.12 + Math.cos(seaPos.getZ(i) * 0.3 + now * 0.0006) * 0.12 - 0.1);
      seaPos.needsUpdate = true;
      bottles.children.forEach((b, i) => { b.position.y = 0.2 + Math.sin(now * 0.002 + i) * 0.12; b.rotation.x = Math.sin(now * 0.0013 + i) * 0.2; });
    }
    for (const p of people.values()) {
      const at = p.g.position, next = p.route[0];
      let hop = 0;
      if (next) {
        const dx = next.x - at.x, dz = next.z - at.z, d = Math.hypot(dx, dz), step = 7 * dt;
        if (d <= step) { at.x = next.x; at.z = next.z; p.route.shift(); }
        else { at.x += (dx / d) * step; at.z += (dz / d) * step; p.g.rotation.y = Math.atan2(dx, dz); hop = Math.abs(Math.sin(now * 0.011)) * 0.22; }
      }
      at.y = Math.max(0.3, height(at.x, at.z)) + hop;
      if (!p.bubble.hidden && now > p.until) p.bubble.hidden = true;
      p.el.style.zIndex = p.bubble.hidden ? 2 : 3;
    }
    for (const c of creatures.values()) {
      const at = c.g.position, dx = c.to.x - at.x, dz = c.to.z - at.z, d = Math.hypot(dx, dz), stride = Math.min(d, 9 * dt);
      if (d > 0.05) { at.x += (dx / d) * stride; at.z += (dz / d) * stride; c.g.rotation.y = Math.atan2(dx, dz); }
      else c.g.rotation.y = Math.atan2(c.at.x - at.x, c.at.z - at.z);
      at.y = height(at.x, at.z) + (d > 0.05 && !still.matches ? Math.abs(Math.sin(now * 0.012)) * 0.15 : 0);
    }
    const taken = [];
    for (const p of [...people.values()].sort((a, b) => b.g.position.z - a.g.position.z)) project(p.el, p.g.position, 3, taken, p.width);
    const distance = camera.position.distanceTo(controls.target);
    for (const a of anchors) { a.el.hidden = a.near !== undefined && distance > a.near; if (!a.el.hidden) project(a.el, a.at, 0, null, 0, taken); }
    if (returning) {
      const t = 1 - Math.exp(-dt * 4);
      controls.target.lerp(v3.set(0, 1, 0), t);
      camera.position.lerp(home, t);
      if (camera.position.distanceTo(home) < 0.3) returning = false;
    }
    if (lookingAt) {
      const t = 1 - Math.exp(-dt * 4), from = controls.target.clone();
      controls.target.lerp(lookingAt, t);
      camera.position.add(controls.target.clone().sub(from));
      if (camera.position.distanceTo(controls.target) > 19) camera.position.lerp(controls.target, t * 0.6);
      else if (controls.target.distanceTo(lookingAt) < 0.05) lookingAt = null;
    }
    blockYards.animate(now, still.matches);
    const target = following && people.get(following)?.g.position;
    if (target) {
      const t = 1 - Math.exp(-dt * 3), from = controls.target.clone();
      controls.target.lerp(target, t);
      camera.position.add(controls.target.clone().sub(from));
      if (distance > 42) camera.position.lerp(controls.target, t * 0.6);
    }
    controls.update();
    renderer.render(scene, camera);
  }
  renderer.setAnimationLoop(frame);

  return {
    update(state) { hour = state.hour; setBuildings(state.buildings); setVillagers(state.villagers, state.thinking); setBottles(state.bottlesAfloat); setCreatures(state.creatures); setGraves(state.graves); blockYards.signals(state.yards); },
    setYards: (list) => blockYards.set(list),
    lookAt,
    think(id) { for (const [k, p] of people) p.el.classList.toggle("thinking", k === id); },
    say,
    follow(id) { following = id; returning = false; lookingAt = null; },
    overview() { following = lookingAt = null; returning = true; },
  };
}
