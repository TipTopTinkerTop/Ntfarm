import * as THREE from "three";
import { OrbitControls } from "/lib/OrbitControls.js";
import { createBuilds } from "/blocks.js";
import { colorOf, createGround } from "/ground.js";
import { ID, idOfPart, Land, PLANTS, mix, plantCells, smooth } from "/land.js";
import { createActor } from "/people.js";
import { takes } from "/pace.js";
import { createPlayback } from "/playback.js";

const C = (hex) => new THREE.Color(hex);
const SKY = [ // hour, sky, sunlight colour, sun strength, ambient strength
  [0, "#141f3c", "#8fa6e6", 0.9, 1], [3.5, "#1b2a4d", "#8fa6e6", 0.9, 1], [5, "#33507a", "#ffb58a", 1, 1.4], [7, "#f0c9a8", "#ffd0a0", 2.6, 2.2], [10, "#a9d8e6", "#fff3dc", 3.4, 2.5],
  [16, "#9fd0e0", "#fff0d0", 3.3, 2.5], [19, "#eba987", "#ff9d66", 2.4, 1.8], [21, "#3d4a78", "#8fa3e0", 1, 1.3], [22, "#182544", "#8fa6e6", 0.9, 1],
].map(([h, sky, sun, s, a]) => ({ h, sky: C(sky), sun: C(sun), s, a }));
const LIGHTS = 6, DWELL = 12000; // lamps that light up their surroundings, and the least time to stay with one villager
const EARTH = new Set([ID.STONE, ID.DIRT, ID.IRON, ID.GRASS, ID.SAND, ID.CLAY, ID.SNOW]);
const middle = ([x, y, z]) => new THREE.Vector3(x + 0.5, y, z + 0.5);
const cube = new THREE.BoxGeometry(1, 1, 1);

export function createScene(canvas, labels, island, { onPick, onAuto, load, clock }) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
  let ratio = Math.min(devicePixelRatio, 2);
  renderer.setPixelRatio(ratio);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;
  const scene = new THREE.Scene(), size = island.land.size, sea = island.land.sea, square = island.places[0];
  scene.background = C("#a9d8e6");
  scene.fog = new THREE.Fog("#a9d8e6", size * 1.1, size * 3.2);
  const camera = new THREE.PerspectiveCamera(40, 1, 0.5, size * 6);
  const controls = new OrbitControls(camera, canvas);
  Object.assign(controls, { enableDamping: true, maxPolarAngle: 1.36, minDistance: 7, maxDistance: size * 2.4, screenSpacePanning: false });
  const ambient = new THREE.HemisphereLight("#eaf6ff", "#8c8a6a", 1.7), sun = new THREE.DirectionalLight("#fff", 2.5);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow, { bias: -0.0006, normalBias: 0.06 });
  scene.add(ambient, sun, sun.target);
  const lamps = Array.from({ length: LIGHTS }, () => { const l = new THREE.PointLight("#ffc477", 0, 15, 1.4); scene.add(l); return l; });

  // The sea, which also fills the rivers and lakes
  const ripple = document.createElement("canvas");
  ripple.width = ripple.height = 32;
  { const g = ripple.getContext("2d"); for (let i = 0; i < 1024; i++) { const v = 226 + ((i * 7919) % 29); g.fillStyle = `rgb(${v},${v},${v})`; g.fillRect(i % 32, i >> 5, 1 + (i % 3), 1); } }
  const waves = new THREE.CanvasTexture(ripple);
  Object.assign(waves, { wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, magFilter: THREE.NearestFilter });
  waves.repeat.set(size / 3, size / 3);
  const seaMaterial = new THREE.MeshLambertMaterial({ color: "#3f9fc0", map: waves, transparent: true, opacity: 0.8 });
  const water = new THREE.Mesh(new THREE.PlaneGeometry(size * 9, size * 9).rotateX(-Math.PI / 2), seaMaterial);
  water.position.set(size / 2, sea + 0.86, size / 2);
  water.receiveShadow = true;
  const deep = new THREE.Mesh(new THREE.PlaneGeometry(size * 9, size * 9).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: "#2b7f9c" }));
  deep.position.set(size / 2, sea - 4.99, size / 2);
  scene.add(water, deep);

  const anchors = [];
  function labelFor(kind, text, tag = "div") {
    const el = document.createElement(tag);
    el.className = `label ${kind}`;
    el.textContent = text;
    labels.append(el);
    return el;
  }
  const ground = createGround(scene);
  const builds = createBuilds({ scene, rules: island.blocks, daysToRipen: island.plants.crop.daysBack, anchors, labelFor, onLook: (id) => lookAt(id) });
  const placeAnchors = island.places.map((p) => { const a = { el: labelFor("place", p.name), at: new THREE.Vector3(p.x + 0.5, 0, p.z + 0.5), far: true }; anchors.push(a); return a; });

  // The land as this browser knows it. `version` is the last change that has arrived, though it may still be waiting to be shown.
  let land = null, version = -1, loading = false, waiting = [], state = null, wrongSince = 0;
  async function reload() {
    if (loading) return;
    loading = true;
    try {
      const { cells, now } = await load();
      playback.clear();
      builds.clear();
      land = new Land(island, now.changes, { S: now.S, H: now.H, sea: now.sea, plants: now.plants, cells });
      for (const b of now.builds) { land.addSite(b); builds.add(b); }
      // Builds are drawn apart from the land, but whoever walks has to go around their walls.
      const bare = land.get.bind(land);
      land.get = (x, y, z) => {
        const id = bare(x, y, z), site = id === ID.AIR ? land.siteAt.get(x + land.S * z) : null, b = site ? builds.get(site.id) : null, block = b ? b.blocks[`${x - b.x},${y - b.y},${z - b.z}`] : null;
        return block ? idOfPart(island.blocks.kinds[block.k]?.part) : id;
      };
      ground.show(land);
      for (const [i, p] of island.places.entries()) placeAnchors[i].at.y = Math.max(sea, land.surface(p.x, p.z)) + 9;
      version = now.changes.version;
      stumpsChanged = true;
      bottleSpots = null;
      for (const p of actors.values()) p.settled = false;
      const late = waiting;
      waiting = [];
      loading = false;
      for (const m of late) if (m.to > version || (m.from === m.to && m.to === version)) receive(m);
      if (state) update(state);
    } catch (e) { console.error(e); loading = false; setTimeout(reload, 4000); }
  }
  function receive(m) {
    if (!land || loading) { waiting.push(m); return; }
    if (m.to < version || (m.from < version && m.to === version)) return; // already part of what was loaded
    if (m.from !== version) { void reload(); return; }
    version = m.to;
    const acts = m.acts.filter((a) => !(a[0] === "stroll" && a[1] === own)); // their own steps have been taken already
    playback.add(acts);
    const hurt = acts.find((a) => a[0] === "hit" && actors.get(a[2])?.person)?.[2], who = hurt ?? acts.findLast((a) => a[0] !== "stroll" && !(a[0] === "work" && QUIET.has(a[2])) && actors.get(a[1])?.person)?.[1];
    if (auto && who && (hurt || performance.now() > stayUntil)) { following = who; stayUntil = performance.now() + DWELL; }
    if (document.hidden) playback.flush();
  }

  const QUIET = new Set(["wait", "rest", "nap"]); // nothing to look at

  // Everyone who moves
  let own = null; // whoever has jumped in here
  const actors = new Map();
  let auto = true, stayUntil = 0;
  function person(v) {
    const el = document.createElement("button");
    el.className = `label villager${v.human ? " guest" : ""}`;
    el.style.setProperty("--c", v.color);
    const name = document.createElement("span"), bubble = document.createElement("p");
    name.textContent = v.name;
    bubble.hidden = true;
    el.append(bubble, name);
    el.addEventListener("click", () => onPick(v.id));
    labels.append(el);
    return { ...createActor("person", v.color, v.id), person: true, name: v.name, el, width: name.offsetWidth, bubble, until: 0 };
  }
  function creature(c) { const kind = island.danger.creatures[c.kind]; return createActor(kind?.shape ?? "wolf", kind?.color ?? "#777"); }
  function arrive(id, make, at) {
    const p = Object.assign(make(), { id, turn: 0, posing: null, t: 0, tinted: 0, settled: false, at });
    p.g.position.copy(middle(at));
    scene.add(p.g);
    actors.set(id, p);
    return p;
  }
  function leave(p) {
    scene.remove(p.g);
    p.el?.remove();
    actors.delete(p.id);
    if (following === p.id) following = null;
  }
  /** The best gear for each slot is the gear that shows. */
  function dress(p, v) {
    const worth = (g) => (g.damage ?? 0) + (g.guard ?? 0) + (g.warm ?? 0), best = {};
    if (state.danger) for (const [k, g] of Object.entries(island.gear)) if (v.inventory[k] && g.slot !== "tool" && !(worth(island.gear[best[g.slot]] ?? {}) >= worth(g))) best[g.slot] = k;
    const { weapon, ...worn } = best;
    p.weapon = weapon;
    p.wear(worn);
    p.g.scale.setScalar(v.child ? 0.66 : 1);
  }
  const face = (p, x, z) => { if (Math.hypot(x - p.g.position.x, z - p.g.position.z) > 0.05) p.turn = Math.atan2(x - p.g.position.x, z - p.g.position.z); };
  const setPose = (p, pose, t = 0) => { p.posing = pose; p.t = t; };

  // Small effects: chips that fly, trees that fall, and arrows
  const effects = new Set();
  function effect(object, seconds, step) { scene.add(object); const e = { object, seconds, step, t: 0 }; effects.add(e); }
  function chips(at, color, n = 7) {
    if (still.matches) return;
    const m = new THREE.InstancedMesh(cube, new THREE.MeshLambertMaterial({ color }), n), o = new THREE.Object3D();
    m.frustumCulled = false;
    const way = Array.from({ length: n }, () => [Math.random() * 3 - 1.5, 2 + Math.random() * 2.4, Math.random() * 3 - 1.5]);
    effect(m, 0.7, (t) => way.forEach(([x, y, z], i) => { const s = t * 0.7; o.position.set(at.x + x * s, at.y + y * s - 7 * s * s, at.z + z * s); o.scale.setScalar(0.17 * (1 - t * 0.6)); o.rotation.set(s * 6, s * 5, 0); o.updateMatrix(); m.setMatrixAt(i, o.matrix); m.instanceMatrix.needsUpdate = true; }));
  }
  function topple(f, from) {
    const cells = plantCells(f, f.id in land.changes.picked).filter(([x, y, z, id]) => land.get(x, y, z) === id), tip = new THREE.Group(), by = new Map();
    for (const c of cells) { if (!by.has(c[3])) by.set(c[3], []); by.get(c[3]).push(c); }
    const o = new THREE.Object3D();
    for (const [id, list] of by) {
      const m = new THREE.InstancedMesh(cube, new THREE.MeshLambertMaterial({ color: colorOf(id) }), list.length);
      list.forEach(([x, y, z], i) => { o.position.set(x - f.x, y - f.y - 0.5, z - f.z); o.updateMatrix(); m.setMatrixAt(i, o.matrix); });
      m.castShadow = true;
      tip.add(m);
    }
    tip.position.set(f.x + 0.5, f.y + 1, f.z + 0.5);
    const away = new THREE.Vector3(tip.position.x - from.x, 0, tip.position.z - from.z);
    if (away.lengthSq() < 0.01) away.set(1, 0, 0);
    const axis = new THREE.Vector3(0, 1, 0).cross(away.normalize());
    effect(tip, 2.1, (t) => { const fall = Math.min(1, t / 0.62); tip.quaternion.setFromAxisAngle(axis, fall * fall * 1.5); tip.scale.setScalar(t < 0.82 ? 1 : Math.max(0.01, 1 - (t - 0.82) / 0.18)); });
  }
  function arrow(from, to) {
    const m = new THREE.Mesh(cube, new THREE.MeshLambertMaterial({ color: "#8a5f3a" })), a = from.clone().setY(from.y + 1.3), b = to.clone().setY(to.y + 0.9);
    m.scale.set(0.06, 0.06, 0.7);
    effect(m, 0.25, (t) => { m.position.lerpVectors(a, b, t); m.lookAt(b); });
  }

  // Stumps stand where trees were felled, with a sapling that grows until the tree is back
  const stumps = new THREE.InstancedMesh(cube, new THREE.MeshLambertMaterial({ color: "#fff" }), 2400);
  Object.assign(stumps, { count: 0, castShadow: true, receiveShadow: true, frustumCulled: false });
  scene.add(stumps);
  let stumpsChanged = false;
  function drawStumps() {
    stumpsChanged = false;
    const o = new THREE.Object3D(), day = state?.day ?? 1, back = island.plants.tree.daysBack;
    let n = 0;
    const put = (x, y, z, w, h, color) => { if (n >= 2400) return; o.position.set(x + 0.5, y + h / 2, z + 0.5); o.scale.set(w, h, w); o.updateMatrix(); stumps.setMatrixAt(n, o.matrix); stumps.setColorAt(n++, C(color)); };
    for (const [id, since] of Object.entries(land.changes.gone)) {
      const f = land.plants[id];
      if (land.siteAt.has(f.x + land.S * f.z) || !EARTH.has(land.get(f.x, f.y, f.z)) && land.get(f.x, f.y, f.z) !== ID.MUD) continue;
      const grown = Math.min(1, Math.max(0, day - since) / back), leaf = f.kind === "pine" ? "#3f7d58" : f.kind === "birch" ? "#a6c653" : "#6fae4c";
      put(f.x, f.y + 1, f.z, 0.8, 0.3, colorOf(PLANTS[f.kind].log));
      put(f.x, f.y + 1.3, f.z, 0.62, 0.03, "#d9b98a");
      if (grown > 0.1) { put(f.x + 0.3, f.y + 1, f.z + 0.3, 0.1, 0.35 + grown * 1.3, "#7a5a3c"); put(f.x + 0.3, f.y + 1.25 + grown * 1.1, f.z + 0.3, 0.3 + grown * 0.7, 0.3 + grown * 0.7, leaf); }
    }
    stumps.count = n;
    stumps.instanceMatrix.needsUpdate = true;
    if (stumps.instanceColor) stumps.instanceColor.needsUpdate = true;
  }

  /** Makes a change to the land or to a build, exactly as the village did. */
  function settle(a) {
    const [what, , on, x, y, z] = a;
    if (["gone", "pick", "back", "ripe", "dig", "fill"].includes(what)) { land.apply([what, on, x]); if (what === "gone" || what === "back") stumpsChanged = true; }
    else if (what === "site") { land.addSite(on); stumpsChanged = true; const b = builds.get(on.id); if (b) Object.assign(b, { w: on.w, d: on.d }); else builds.add({ ...on, blocks: {}, missing: {}, picked: {}, roof: null }); }
    else if (what === "unsite") { const b = builds.get(on); if (b) land.removeSite(b); builds.drop(on); stumpsChanged = true; }
    else if (what === "place") builds.change(on, x, y, z);
    else if (what === "reap") builds.picked(on, { [x]: y });
    else if (what === "crops") builds.picked(on, x);
  }
  const strides = (what) => what === "walk" || what === "stroll" || what === "prowl";
  const TOOL = { gone: "axe", dig: "pick", fish: "rod", place: "axe" };
  /** How work looks: the pose, what is in the hand, and the colour of the chips that fly. */
  const WORK = {
    chop: ["swing", "axe", "#9a6b43"], dig: ["swing", "pick", "#a3a9a8"], build: ["swing", "axe", "#c79a63"], fish: ["fish", "rod"], pick: ["work"], craft: ["work", null, "#c79a63"], cook: ["work"], bandage: ["work"],
    use: ["work"], write: ["work"], print: ["work"], radio: ["work"], eat: ["eat"], rest: ["sit"], nap: ["sit"], fight: [null, "weapon"], talk: [null], wait: [null],
  };
  const blocksShown = new WeakMap();
  const playback = createPlayback({
    minutes: (a) => (a[0] === "place" && a[1] === own ? 0.25 : takes(a)),
    knows: (who) => actors.has(who),
    start(a) {
      const [what, who, on] = a, p = actors.get(who);
      if (!p) return;
      if (p.bed && !(what === "work" && on === "nap")) { p.bed = null; p.g.position.copy(middle(p.at)); }
      const tool = what === "hit" ? "weapon" : what === "work" ? WORK[on]?.[1] : TOOL[what];
      p.hold(tool === "weapon" ? p.weapon : tool ?? null);
      if (what === "work" && a[4]) face(p, a[4][0] + 0.5, a[4][1] + 0.5);
      if (what === "gone" || what === "pick") { const f = land.plants[on]; face(p, f.x + 0.5, f.z + 0.5); }
      if (what === "dig") { const [x, , z] = on.split(",").map(Number); face(p, x + 0.5, z + 0.5); }
      if (what === "fish") face(p, on[0] + 0.5, on[2] + 0.5);
      if (what === "place" || what === "reap") { const b = builds.get(on); if (b) face(p, b.x + b.w / 2, b.z + b.d / 2); }
      if (what === "hit") { const o = actors.get(on); if (o) { face(p, o.g.position.x, o.g.position.z); if (a[3] === "far") arrow(p.g.position, o.g.position); } }
    },
    during(a, t) {
      const [what, who, on] = a, p = actors.get(who);
      if (!p) return;
      const beat = (every) => Math.floor((t * every)) !== Math.floor((p.beat ?? 0) * every) && ((p.beat = t), true);
      if (t < (p.beat ?? 0)) p.beat = 0;
      if (strides(what)) {
        const n = on.length / 3 - 1, at = Math.min(n - 1e-6, t * n), i = Math.floor(at), k = at - i, A = on.slice(i * 3, i * 3 + 3), B = on.slice(i * 3 + 3, i * 3 + 6);
        const rise = B[1] - A[1], up = rise > 0 ? smooth(0.1, 0.6, k) : smooth(0.4, 0.9, k);
        p.g.position.set(mix(A[0], B[0], k) + 0.5, A[1] + rise * up, mix(A[2], B[2], k) + 0.5);
        if (land.get(...(k < 0.5 ? A : B)) === ID.WATER) p.g.position.y += 0.1;
        p.turn = Math.atan2(B[0] - A[0], B[2] - A[2]);
        setPose(p, "walk");
      } else if (what === "gone") { setPose(p, "swing", t); if (beat(2)) { const f = land.plants[on]; chips(new THREE.Vector3(f.x + 0.5, f.y + 1.9, f.z + 0.5), colorOf(PLANTS[f.kind].log), 5); } }
      else if (what === "dig") setPose(p, "swing", t);
      else if (what === "place") {
        setPose(p, "swing", (t * Math.max(1, Math.round(Object.keys(a[3]).length / 8))) % 1);
        // The blocks go up from the ground, a few at a time.
        let s = blocksShown.get(a);
        if (!s) { s = { list: Object.entries(a[3]).sort((x, y) => Number(x[0].split(",")[1]) - Number(y[0].split(",")[1])), done: 0 }; blocksShown.set(a, s); if (a[4].length) builds.change(on, {}, a[4]); }
        const upTo = Math.floor(t * s.list.length), least = Math.max(1, Math.floor(s.list.length / 30));
        if (upTo - s.done >= least) { builds.change(on, Object.fromEntries(s.list.slice(s.done, upTo)), []); s.done = upTo; }
      } else if (what === "hit") { setPose(p, "lunge", t); const o = actors.get(on); if (o && t > 0.4 && !o.tinted) { o.tint(true); o.tinted = 0.35; } }
      else if (what === "fish") setPose(p, "fish", t);
      else if (what === "fall") setPose(p, "fall", t);
      else if (what === "work") {
        // Work goes on for as long as it takes, at the pace of the hands.
        const [pose, , color] = WORK[on] ?? ["work"], s = performance.now() / 1000 + p.g.id * 0.37, swing = Math.floor(s);
        setPose(p, pose, pose === "swing" ? s % 1 : pose === "fish" ? (s / 5) % 1 : s * 0.55);
        if (color && swing !== p.swung) { p.swung = swing; chips(p.g.position.clone().add(new THREE.Vector3(Math.sin(p.turn) * 0.8, on === "chop" ? 1.5 : 0.9, Math.cos(p.turn) * 0.8)), color, 4); }
      }
      else if (what === "pick" || what === "reap") setPose(p, "work", t);
    },
    end(a, shown) {
      const [what, who, on] = a, p = actors.get(who);
      if (shown && what === "gone") topple(land.plants[on], p.g.position);
      if (shown && what === "dig") { const [x, y, z] = on.split(",").map(Number); chips(new THREE.Vector3(x + 0.5, y + 0.6, z + 0.5), colorOf(land.get(x, y, z)), 10); }
      settle(a);
      if (!p) return;
      p.beat = 0;
      if (strides(what)) { p.at = on.slice(-3); if (what === "stroll") p.goal = p.at; p.g.position.copy(middle(p.at)); }
      if (what === "sleep") p.bed = on;
      setPose(p, null);
      if (what === "fall" || what === "leave") leave(p);
    },
  });

  // Things that lie around
  const graves = new Map(), piles = new THREE.Group(), bottles = new THREE.Group();
  scene.add(piles, bottles);
  const solid = (w, h, d, color, x, y, z) => { const m = new THREE.Mesh(cube, new THREE.MeshLambertMaterial({ color })); m.scale.set(w, h, d); m.position.set(x, y, z); m.castShadow = m.receiveShadow = true; return m; };
  function setGraves(list) {
    for (const x of list) {
      if (graves.has(x.id) || playback.busy(x.id)) continue;
      const g = new THREE.Group();
      g.add(solid(0.7, 0.8, 0.18, "#a3a9a8", 0, 0.4, -0.35), solid(0.5, 0.2, 0.18, "#a3a9a8", 0, 0.9, -0.35), solid(0.8, 0.12, 1, "#7a5a3c", 0, 0.05, 0.25), solid(0.18, 0.2, 0.18, x.color, 0, 0.2, 0.3));
      g.position.copy(middle([x.x, x.y, x.z]));
      scene.add(g);
      const anchor = { el: labelFor("building", x.name), at: g.position.clone().add(new THREE.Vector3(0, 1.6, 0)), near: 45 };
      anchors.push(anchor);
      graves.set(x.id, g);
    }
  }
  const LOOKS = { wood: "#8a5f3a", stone: "#a3a9a8", clay: "#c98a70", iron: "#c98f68", fruit: "#d8404f", fish: "#7fa6b8", hide: "#8a6a48", bone: "#ece4d0", meat: "#b5523b" };
  let pilesNow = "";
  function setPiles(list) {
    const key = JSON.stringify(list);
    if (key === pilesNow) return;
    pilesNow = key;
    for (const m of piles.children) m.material.dispose();
    piles.clear();
    for (const p of list) Object.keys(p.things).slice(0, 6).forEach((k, i) => { const m = solid(0.26, 0.26, 0.26, LOOKS[k] ?? "#c9b48a", p.x + 0.5 + Math.cos(i * 2.4) * 0.27, p.y + 0.13 + (i > 3 ? 0.24 : 0), p.z + 0.5 + Math.sin(i * 2.4) * 0.27); m.rotation.y = i; piles.add(m); });
  }
  let bottleSpots = null;
  function setBottles(n) {
    if (!bottleSpots) {
      const p = island.places.find((q) => q.has?.includes("bottles")) ?? square, near = [];
      for (let x = p.x - 40; x < p.x + 40; x++) for (let z = p.z - 40; z < p.z + 40; z++) if (land.get(x, sea, z) === ID.WATER && land.get(x, sea - 1, z) === ID.WATER) near.push([x, z, Math.hypot(x - p.x, z - p.z)]);
      bottleSpots = near.sort((a, b) => a[2] - b[2]).filter((_, i) => i % 9 === 0).slice(0, 12);
      bottles.clear();
    }
    n = Math.min(n, bottleSpots.length);
    while (bottles.children.length > n) bottles.remove(bottles.children.at(-1));
    while (bottles.children.length < n) {
      const [x, z] = bottleSpots[bottles.children.length], g = new THREE.Group();
      g.add(solid(0.3, 0.6, 0.3, "#8ad0c0", 0, 0, 0), solid(0.14, 0.24, 0.14, "#8ad0c0", 0, 0.4, 0), solid(0.16, 0.12, 0.16, "#9a6b43", 0, 0.55, 0));
      g.position.set(x + 0.5, sea + 0.9, z + 0.5);
      bottles.add(g);
    }
  }

  function update(next) {
    state = next;
    if (!land) { if (!loading) void reload(); return; }
    if (next.land !== version) { wrongSince ||= performance.now(); } else wrongSince = 0;
    const seen = new Set();
    const place = (id, x, make) => {
      seen.add(id);
      const p = actors.get(id) ?? arrive(id, make, playback.first(id) ?? [x.x, x.y, x.z]);
      Object.assign(p, { goal: [x.x, x.y, x.z], away: false });
      return p;
    };
    for (const v of next.villagers) {
      const p = place(v.id, v, () => person(v));
      p.goalBed = v.bed ?? null;
      p.asleep = !!v.asleep;
      p.el.classList.toggle("thinking", next.thinking.includes(v.id));
      p.el.classList.toggle("hurt", v.health < 40);
      dress(p, v);
    }
    for (const v of next.guests) if (!v.out && !v.down) { const p = place(v.id, v, () => person(v)); p.goalBed = v.bed ?? null; p.el.classList.toggle("hurt", next.danger && v.health < 40); dress(p, v); }
    for (const c of next.creatures) place(`c${c.id}`, c, () => creature(c));
    for (const [id, p] of actors) if (!seen.has(id)) p.away = true;
    setBottles(next.bottlesAfloat);
    setPiles(next.piles);
    builds.signals(next.builds);
    if (next.day !== shownDay) { shownDay = next.day; builds.newDay(next.day); stumpsChanged = true; }
    setGraves(next.graves);
  }
  let shownDay = 0;
  function say(id, text) {
    const p = actors.get(id);
    if (!p?.bubble) return;
    p.bubble.textContent = text.length > 120 ? `${text.slice(0, 118).trimEnd()}…` : text;
    p.bubble.hidden = false;
    p.until = performance.now() + 5000 + text.length * 40;
    // Two bubbles at a time stay readable.
    [...actors.values()].filter((q) => q.bubble && !q.bubble.hidden).sort((a, b) => b.until - a.until).slice(2).forEach((q) => { q.bubble.hidden = true; });
  }

  // Light
  let shownHour = null, dark = 0;
  const sky = C("#000"), sunColor = C("#000"), v3 = new THREE.Vector3();
  function light(h) {
    const k = Math.max(0, SKY.findIndex((s, i) => i === SKY.length - 1 || h < SKY[i + 1].h));
    const a = SKY[k], b = SKY[Math.min(k + 1, SKY.length - 1)], t = b === a ? 0 : Math.min(1, Math.max(0, (h - a.h) / (b.h - a.h)));
    scene.background.copy(sky.copy(a.sky).lerp(b.sky, t));
    scene.fog.color.copy(sky);
    sun.color.copy(sunColor.copy(a.sun).lerp(b.sun, t));
    sun.intensity = mix(a.s, b.s, t);
    ambient.intensity = mix(a.a, b.a, t);
    dark = Math.max(smooth(17.5, 20.5, h), 1 - smooth(5.5, 7.5, h));
    seaMaterial.color.set("#4aa9c9").lerp(C("#1c3c66"), dark * 0.85);
    deep.material.color.set("#2b7f9c").lerp(C("#10203c"), dark * 0.9);
    // Shadows follow what the camera looks at, sharper up close.
    const angle = ((Math.min(Math.max(h, 7.6), 19) - 6) / 15) * Math.PI, wide = Math.min(size * 0.62, Math.max(26, camera.position.distanceTo(controls.target) * 0.75)), step = (wide * 2) / 1024;
    const cam = sun.shadow.camera;
    if (Math.abs(cam.right - wide) > wide * 0.08) { Object.assign(cam, { left: -wide, right: wide, top: wide, bottom: -wide, near: 10, far: 620 }); cam.updateProjectionMatrix(); }
    sun.target.position.set(...controls.target.toArray().map((q) => Math.round(q / step) * step));
    sun.position.set(Math.cos(angle) * 200, 90 + Math.sin(angle) * 150, 110).add(sun.target.position);
  }
  let lampsAt = 0;
  function lightLamps(now) {
    if (now - lampsAt < 400) return;
    lampsAt = now;
    const near = dark > 0.05 ? builds.glowing().map((p) => ({ p, far: Math.hypot(p[0] - controls.target.x, p[1] - controls.target.y, p[2] - controls.target.z) })).sort((a, b) => a.far - b.far) : [], chosen = [];
    // Lamps side by side share one light.
    for (const x of near) if (chosen.length < LIGHTS && !chosen.some((q) => Math.hypot(q[0] - x.p[0], q[2] - x.p[2]) < 5)) chosen.push(x.p);
    lamps.forEach((l, i) => { l.intensity = chosen[i] ? 26 * dark : 0; if (chosen[i]) l.position.set(...chosen[i]); });
  }

  const $play = document.getElementById("play");
  function resize() {
    const { clientWidth: w, clientHeight: h } = canvas.parentElement;
    if (!w || !h) return; // hidden behind the worlds screen
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    // The controls cover the lower part of the picture, so whoever is played stands above them.
    if (own) camera.setViewOffset(w, h, 0, Math.min(h * 0.2, ($play?.offsetHeight ?? 0) * 0.5), w, h); else camera.clearViewOffset();
    camera.updateProjectionMatrix();
  }
  new ResizeObserver(resize).observe(canvas.parentElement);
  resize();

  // The camera follows someone, looks at a building, or shows the whole island
  let following = null, going = null, blocked = false, checkedAt = 0;
  const whole = () => { const far = size * 1.2 * Math.max(1, 1.3 / camera.aspect); return { target: new THREE.Vector3(size / 2, sea, size / 2 + 6), at: new THREE.Vector3(size / 2, sea + far * 0.66, size / 2 + far * 0.75) }; };
  controls.target.set(square.x, sea + 6, square.z);
  camera.position.set(square.x + 10, sea + 34, square.z + 34);
  const setAuto = (on) => { if (auto !== on) { auto = on; onAuto(on); } if (on) { going = null; stayUntil = 0; } };
  // Whoever has jumped in moves their own figure; the rest of the scene only follows along
  let moves = null, pointer = null, hovering = null;
  const frameOf = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(1.02, 1.02, 1.02)), new THREE.LineBasicMaterial({ color: "#fff" }));
  frameOf.visible = false;
  scene.add(frameOf);
  const mine = {
    /** Hands the figure over to someone, or back to nobody with null. */
    start(id) { own = id; setAuto(!id); following = id; frameOf.visible = false; controls.enablePan = !id; resize(); if (!id) canvas.style.cursor = ""; },
    each(f) { moves = f; },
    busy: () => playback.busy(own),
    heading: () => controls.getAzimuthalAngle() * -1,
    set() { following = own; going = null; const p = actors.get(own); if (p) { p.bed = p.goalBed = null; p.hold(null); } },
    stand(at) { const p = actors.get(own); if (p) { p.at = p.goal = at; p.g.position.copy(middle(at)); } },
    walk(at, step) {
      const p = actors.get(own);
      if (!p) return;
      if (!step) { if (p.posing === "walk") setPose(p, null); p.at = at; if (!p.bed) p.g.position.lerp(middle(at), 0.5); return; }
      const [A, B, k] = [step.from, step.to, step.t], rise = B[1] - A[1], to = v3.set(mix(A[0], B[0], k) + 0.5, A[1] + rise * (rise > 0 ? smooth(0.1, 0.6, k) : smooth(0.4, 0.9, k)), mix(A[2], B[2], k) + 0.5);
      if (land.get(...(k < 0.5 ? A : B)) === ID.WATER) to.y += 0.1;
      p.at = at;
      p.g.position.set(mix(p.g.position.x, to.x, 0.35), to.y, mix(p.g.position.z, to.z, 0.35)); // rounds off the corners
      p.turn = Math.atan2(to.x + (B[0] - A[0]) * 0.6 - p.g.position.x, to.z + (B[2] - A[2]) * 0.6 - p.g.position.z);
      setPose(p, "walk");
    },
    face(id) { const p = actors.get(own), o = actors.get(id); if (p && o) face(p, o.g.position.x, o.g.position.z); },
    mark(cell, fine) { frameOf.visible = !!cell; if (cell) { frameOf.position.set(cell[0] + 0.5, cell[1] + 0.5, cell[2] + 0.5); frameOf.material.color.set(fine ? "#ffffff" : "#ff8d7a"); } },
    point(p) { pointer = p; },
  };
  /** What lies under a point of the picture: someone, or the first block in the way with the side that was hit. */
  function under(x, y) {
    const box = canvas.getBoundingClientRect();
    ray.setFromCamera(new THREE.Vector2(((x - box.left) / box.width) * 2 - 1, 1 - ((y - box.top) / box.height) * 2), camera);
    const seen = new Map([...actors.values()].filter((p) => p.id !== own).map((p) => [p.g, p])), first = ray.intersectObjects([...seen.keys()], true)[0], o = ray.ray.origin, d = ray.ray.direction, most = first ? first.distance : 260;
    const c = [Math.floor(o.x), Math.floor(o.y), Math.floor(o.z)], from = o.toArray(), dir = d.toArray(), way = dir.map(Math.sign), each = dir.map((n) => Math.abs(1 / n)), t = c.map((n, i) => (dir[i] > 0 ? n + 1 - from[i] : from[i] - n) * each[i]);
    let far = 0, face = [0, 1, 0];
    while (far < most) {
      const site = land.siteAt.get(c[0] + land.S * c[2]), build = site && builds.get(site.id), inBuild = build && c.map((n, i) => n - [build.x, build.y, build.z][i]).join(","), id = land.get(...c), part = build?.blocks[inBuild];
      if ((id !== ID.AIR || part) && !(part && builds.hides(build.id, inBuild)) && !ground.hides(...c, id, o)) return { cell: c, face, id, build: part ? build : null, inBuild };
      const i = t[0] < t[1] ? (t[0] < t[2] ? 0 : 2) : t[1] < t[2] ? 1 : 2;
      far = t[i];
      t[i] += each[i];
      c[i] += way[i];
      face = [0, 0, 0];
      face[i] = -way[i];
    }
    if (!first) return null;
    let g = first.object;
    while (!seen.has(g)) g = g.parent;
    const p = seen.get(g);
    return p.person ? { person: true, id: p.id, name: p.name, at: p.at } : { creature: state.creatures.find((q) => `c${q.id}` === p.id)?.kind, id: p.id, at: p.at };
  }
  canvas.addEventListener("pointerleave", () => { hovering = null; pointer?.hover(null); });
  controls.addEventListener("start", () => { going = null; held = true; });
  controls.addEventListener("end", () => { held = false; });
  let held = false;
  function lookAt(id) {
    const b = builds.get(id);
    if (!b) return;
    setAuto(false);
    following = null; // someone who has jumped in gets their view back with their next step
    const target = new THREE.Vector3(b.x + b.w / 2, b.y + 1.5, b.z + b.d / 2), far = 9 + Math.max(b.w, b.d) * 1.5;
    going = { target, at: target.clone().add(new THREE.Vector3(far * 0.35, far * 0.75, far * 0.85)) };
  }
  const solidAt = (x, y, z) => { const id = land.get(Math.floor(x), Math.floor(y), Math.floor(z)); return EARTH.has(id); };
  function moveCamera(dt, now) {
    const p = following && actors.get(following), ease = 1 - Math.exp(-dt * 3), distance = camera.position.distanceTo(controls.target);
    if (going) {
      const t = 1 - Math.exp(-dt * 3.5);
      controls.target.lerp(going.target, t);
      camera.position.lerp(going.at, t);
      if (camera.position.distanceTo(going.at) < 0.4) going = null;
    } else if (p) {
      const from = controls.target.clone(), gap = p.g.position.distanceTo(from);
      controls.target.lerp(v3.copy(p.g.position).setY(p.g.position.y + 1.1), gap > 60 ? ease * 0.7 : ease);
      camera.position.add(controls.target.clone().sub(from));
      if (distance > 27 && !held) camera.position.lerp(controls.target, ease * 0.4);
    }
    ground.clear(p && !going ? p.g.position : null);
    if (!land) return;
    if (now - checkedAt > 250) {
      checkedAt = now;
      // Someone in a cave is shown by opening the ground above them.
      const at = p?.g.position, x = at && Math.floor(at.x), z = at && Math.floor(at.z), y = at && Math.round(at.y);
      let under = false;
      if (at && !land.siteAt.has(x + land.S * z)) for (let k = y + 2; k < y + 24 && !under; k++) under = EARTH.has(land.get(x, k, z));
      ground.open(under ? { x, y: y + 2, z } : null);
      blocked = false;
      if (at && !under && !held) for (let k = 0.12; k < 0.9 && !blocked; k += 0.04) { v3.lerpVectors(controls.target, camera.position, k); blocked = solidAt(v3.x, v3.y, v3.z); }
    }
    // Rises above a hill that is in the way.
    if (blocked) { const flat = v3.copy(camera.position).sub(controls.target), len = flat.length(); flat.y += dt * len * 0.7; camera.position.copy(controls.target).add(flat.setLength(len)); }
    const floor = Math.max(sea + 1, land.surface(Math.floor(camera.position.x), Math.floor(camera.position.z)) + 1) + 1.5;
    if (camera.position.y < floor) camera.position.y = floor;
  }

  const ray = new THREE.Raycaster();
  let down = null;
  canvas.addEventListener("pointerdown", (e) => { down = [e.clientX, e.clientY]; });
  canvas.addEventListener("pointermove", (e) => { hovering = pointer?.active() && !e.buttons && e.pointerType === "mouse" ? [e.clientX, e.clientY] : null; if (own) return; if (e.buttons && down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5) { setAuto(false); if (e.buttons === 2 || e.shiftKey) following = null; } });
  canvas.addEventListener("pointerup", (e) => {
    if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5) return;
    if (own) { if (e.button === 0 && land) pointer?.click(under(e.clientX, e.clientY)); return; }
    const b = canvas.getBoundingClientRect();
    ray.setFromCamera(new THREE.Vector2(((e.clientX - b.left) / b.width) * 2 - 1, 1 - ((e.clientY - b.top) / b.height) * 2), camera);
    const hit = ray.intersectObjects([...actors.values()].filter((p) => p.person).map((p) => p.g), true)[0];
    if (hit) onPick(hit.object.userData.villager);
  });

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
    const sx = ((v3.x + 1) / 2) * w;
    let y = ((1 - v3.y) / 2) * h;
    if (avoid) {
      if (avoid.some((t) => Math.abs(t.x - sx) < t.width / 2 + wide(el) && Math.abs(t.y - y) < 24)) { el.style.visibility = "hidden"; return; }
      avoid.push({ x: sx, y, width: wide(el) * 2 });
    }
    const x = taken ? Math.min(Math.max(sx, wide(el)), w - wide(el)) : sx;
    if (taken) {
      for (const t of taken) if (Math.abs(t.x - x) < (t.width + width) / 2 + 3 && Math.abs(t.y - y) < 27) y = t.y - 27;
      taken.push({ x, y, width });
      taken.sort((a, b) => b.y - a.y);
    }
    el.style.transform = `translate(${x}px, ${y}px) translate(-50%, -100%)`;
  }

  const still = matchMedia("(prefers-reduced-motion: reduce)");
  document.addEventListener("visibilitychange", () => { if (land) playback.flush(); });
  let before = performance.now(), slow = 0, frames = 0;
  function frame(now) {
    if (!canvas.clientWidth) return;
    const passed = now - before, dt = Math.min(0.1, passed / 1000);
    before = now;
    // Slower computers get fewer pixels.
    if (land && !ground.pending && passed < 500) { slow += passed; if (++frames === 90) { if (slow / 90 > 30 && ratio > 0.75) { ratio = Math.max(0.75, ratio * 0.75); renderer.setPixelRatio(ratio); resize(); } slow = frames = 0; } }
    const { hour, rate } = clock();
    shownHour = shownHour === null || Math.abs(hour - shownHour) < 0.01 ? hour : hour < shownHour - 8 ? hour : mix(shownHour, hour, Math.min(1, dt * Math.max(0.8, rate / 6)));
    light(shownHour);
    if (land) {
      if (wrongSince && now - wrongSince > 4000) { wrongSince = 0; void reload(); }
playback.tick(Math.min(1, passed / 1000), (who) => (who === own ? Math.max(1, rate) : rate));
      if (stumpsChanged) drawStumps();
      ground.refresh(controls.target);
      lightLamps(now);
    }
    if (!still.matches) {
      waves.offset.set(now * 0.000012, now * 0.000007);
      bottles.children.forEach((b, i) => { b.position.y = sea + 0.85 + Math.sin(now * 0.002 + i) * 0.08; b.rotation.x = Math.sin(now * 0.0013 + i) * 0.25; });
    }
    for (const e of effects) {
      e.t = Math.min(1, e.t + dt / e.seconds);
      e.step(e.t);
      if (e.t === 1) { scene.remove(e.object); e.object.traverse((o) => { o.material?.dispose(); o.dispose?.(); }); effects.delete(e); }
    }
    for (const p of [...actors.values()]) {
      const busy = playback.busy(p.id);
      if (!busy) {
        if (p.away) { leave(p); continue; }
        if (p.goal && !(p.id === own && p.settled) && (!p.settled || p.at.join() !== p.goal.join())) { p.at = p.goal; p.settled = true; p.g.position.copy(middle(p.at)); }
        p.bed = p.goalBed ?? null;
        p.hold(dark > 0.5 && p.weapon && !p.asleep ? p.weapon : null);
        if (p.id !== own) p.posing = p.asleep ? "sleep" : null;
      }
      if (p.bed) { p.g.position.set(p.bed[0] + 0.5, p.bed[1] + 0.48, p.bed[2] + 1.86); p.turn = 0; p.g.rotation.y = 0; }
      const turn = ((p.turn - p.g.rotation.y + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
      p.g.rotation.y += turn * Math.min(1, dt * 12);
      p.pose(p.bed ? "sleep" : p.posing, p.id === own ? dt : dt * Math.min(4, Math.max(0.3, rate)), p.t);
      if (p.tinted && (p.tinted -= dt) <= 0) { p.tinted = 0; p.tint(false); }
      if (p.bubble) { if (!p.bubble.hidden && now > p.until) p.bubble.hidden = true; p.el.style.zIndex = p.bubble.hidden ? 2 : 3; }
    }
    if (own && land) {
      moves?.(dt, now);
      if (hovering && now - hoveredAt > 60) { hoveredAt = now; const box = canvas.getBoundingClientRect(); pointer?.hover(under(...hovering), hovering[0] - box.left, hovering[1] - box.top); }
    }
    builds.animate(now, dt, still.matches, [...actors.values()].filter((p) => p.person).map((p) => p.g.position));
    moveCamera(dt, now);
    controls.update();
    camera.updateMatrixWorld();
    const taken = [], distance = camera.position.distanceTo(controls.target);
    for (const p of [...actors.values()].filter((q) => q.el).sort((a, b) => b.g.position.z - a.g.position.z)) project(p.el, p.g.position, p.bed ? 1.2 : 2.3, taken, p.width);
    for (const a of anchors) { a.el.hidden = a.near !== undefined && (distance > a.near || a.at.distanceTo(camera.position) > a.near); if (!a.el.hidden) project(a.el, a.at, 0, null, 0, taken); }
    if (++shadowTurn % 2 === 0) renderer.shadowMap.needsUpdate = true;
    renderer.render(scene, camera);
  }
  let shadowTurn = 0, hoveredAt = 0;
  renderer.setAnimationLoop(frame);

  return {
    update, say, lookAt, own: mine,
    acts: receive,
    details: (list) => builds.details(list),
    think(ids) { for (const [k, p] of actors) p.el?.classList.toggle("thinking", ids.includes(k)); },
    follow(id) { if (own) return; setAuto(false); following = id; going = null; },
    /** Goes along with whoever does something, until someone takes hold of the camera. */
    auto(on) { setAuto(on); if (!on) following = null; },
    overview() { setAuto(false); following = null; going = whole(); },
    get stats() { return { ...renderer.info.render, ratio, waiting: playback.length, pending: ground.pending, version, actors: actors.size, following, effects: effects.size }; },
    camera, controls, builds, get land() { return land; }, get actors() { return actors; },
  };
}
