import * as THREE from "three";
import { atlas, withTile } from "/ground.js";

/** Villagers and creatures: how they look, move and work. Feet are at the origin and they face south. */
const mat = (color) => new THREE.MeshLambertMaterial({ color, map: atlas });
const M = { skin: mat("#eec39a"), wood: mat("#8a5f3a"), stone: mat("#a7afb0"), iron: mat("#dfe5e8"), hide: mat("#8a6a48"), bone: mat("#ece4d0"), dark: mat("#4a3a30"), trousers: mat("#4c5a6b"), rags: mat("#3f6f7a"), white: new THREE.MeshBasicMaterial({ color: "#ffffff" }), black: new THREE.MeshBasicMaterial({ color: "#22282c" }), eyes: new THREE.MeshBasicMaterial({ color: "#ffd84a" }) };
const unit = Object.fromEntries(["plain", "planks", "metal", "leaf"].map((t) => [t, withTile(new THREE.BoxGeometry(1, 1, 1), t)]));
function box(w, h, d, material, x = 0, y = 0, z = 0, tile = "plain") {
  const m = new THREE.Mesh(unit[tile], material);
  m.scale.set(w, h, d);
  m.position.set(x, y, z);
  m.castShadow = true;
  return m;
}
/** Parts that turn together around a joint. */
const joint = (x, y, z, ...parts) => { const g = new THREE.Group(); g.position.set(x, y, z); if (parts.length) g.add(...parts); return g; };

function person(color) {
  const shirt = mat(color), hair = mat(`#${new THREE.Color(color).multiplyScalar(0.45).getHexString()}`);
  const head = joint(0, 1.36, 0, box(0.46, 0.46, 0.46, M.skin, 0, 0.23, 0), box(0.5, 0.16, 0.5, hair, 0, 0.44, 0), box(0.5, 0.34, 0.12, hair, 0, 0.26, -0.2), box(0.09, 0.1, 0.02, M.white, -0.11, 0.24, 0.235), box(0.09, 0.1, 0.02, M.white, 0.11, 0.24, 0.235), box(0.05, 0.08, 0.02, M.black, -0.1, 0.23, 0.245), box(0.05, 0.08, 0.02, M.black, 0.1, 0.23, 0.245));
  const arm = (x) => joint(x, 1.28, 0, box(0.17, 0.3, 0.2, shirt, 0, -0.12, 0), box(0.15, 0.32, 0.17, M.skin, 0, -0.42, 0));
  const leg = (x) => joint(x, 0.66, 0, box(0.21, 0.56, 0.23, M.trousers, 0, -0.27, 0), box(0.22, 0.12, 0.28, M.dark, 0, -0.6, 0.02));
  const parts = { head, left: arm(-0.36), right: arm(0.36), legs: [leg(-0.13), leg(0.13)] }, body = joint(0, 0, 0, box(0.52, 0.72, 0.28, shirt, 0, 1, 0), head, parts.left, parts.right, ...parts.legs);
  return { body, ...parts };
}
const eyes = (y, z, gap) => [-gap, gap].map((x) => box(0.08, 0.08, 0.02, M.eyes, x, y, z));
function beast(color, { w, h, l, leg, extra = [] }) {
  const m = mat(color), legs = [[-1, 1], [1, 1], [-1, -1], [1, -1]].map(([x, z]) => joint(x * w * 0.32, leg, z * l * 0.36, box(w * 0.26, leg, w * 0.26, m, 0, -leg / 2, 0)));
  const head = joint(0, leg + h * 0.8, l * 0.5, box(w * 0.75, h * 0.8, w * 0.7, m, 0, 0, w * 0.25), box(w * 0.4, h * 0.36, w * 0.4, M.dark, 0, -h * 0.12, w * 0.7), ...eyes(h * 0.18, w * 0.61, w * 0.2), ...extra.map((f) => f(m)));
  return { body: joint(0, 0, 0, box(w, h, l, m, 0, leg + h / 2, 0), head, ...legs), head, legs: [legs[0], legs[1]], back: [legs[2], legs[3]] };
}
/** One entry per "shape" in island.json. */
const CREATURES = {
  wolf: (c) => { const a = beast(c, { w: 0.5, h: 0.46, l: 1.1, leg: 0.42, extra: [(m) => box(0.12, 0.2, 0.08, m, -0.13, 0.27, 0.05), (m) => box(0.12, 0.2, 0.08, m, 0.13, 0.27, 0.05)] }); a.body.add(box(0.14, 0.14, 0.5, mat(c), 0, 0.86, -0.72)); return a; },
  boar: (c) => beast(c, { w: 0.72, h: 0.6, l: 1.1, leg: 0.3, extra: [() => box(0.07, 0.2, 0.07, M.bone, -0.2, -0.08, 0.68), () => box(0.07, 0.2, 0.07, M.bone, 0.2, -0.08, 0.68)] }),
  zombie: (c) => {
    const p = person("#3f6f7a"), skin = mat(c);
    p.body.traverse((o) => { if (o.material === M.skin) o.material = skin; if (o.material === M.white) o.material = M.eyes; });
    p.reaches = true;
    return p;
  },
};
/** What is held in the hand for each kind of work. */
const HELD = {
  axe: () => joint(0, -0.55, 0.05, box(0.06, 0.06, 0.8, M.wood, 0, 0, 0.3), box(0.06, 0.3, 0.2, M.stone, 0, -0.08, 0.62)),
  pick: () => joint(0, -0.55, 0.05, box(0.06, 0.06, 0.8, M.wood, 0, 0, 0.3), box(0.07, 0.62, 0.1, M.stone, 0, 0, 0.66)),
  rod: () => joint(0, -0.55, 0.05, box(0.05, 0.05, 1.7, M.wood, 0, 0.35, 0.8), box(0.015, 1.5, 0.015, M.white, 0, -0.4, 1.62)),
  sword: () => joint(0, -0.55, 0.05, box(0.06, 0.06, 0.24, M.wood, 0, 0, 0.05), box(0.26, 0.05, 0.06, M.dark, 0, 0, 0.18), box(0.1, 0.04, 0.8, M.iron, 0, 0, 0.6)),
  club: () => joint(0, -0.55, 0.05, box(0.09, 0.09, 0.4, M.wood, 0, 0, 0.15), box(0.18, 0.18, 0.4, M.wood, 0, 0, 0.5)),
  spear: () => joint(0, -0.55, 0.05, box(0.05, 0.05, 1.7, M.wood, 0, 0, 0.3), box(0.12, 0.05, 0.26, M.stone, 0, 0, 1.25)),
  bow: () => joint(0, -0.55, 0.12, box(0.05, 0.9, 0.06, M.wood, 0, 0, 0.1), box(0.05, 0.05, 0.2, M.wood, 0, 0.45, 0.02), box(0.05, 0.05, 0.2, M.wood, 0, -0.45, 0.02), box(0.012, 0.9, 0.012, M.white, 0, 0, -0.06)),
};
const WORN = {
  shield: () => ["left", box(0.08, 0.62, 0.5, M.wood, -0.14, -0.35, 0.05, "planks")],
  armor: (k) => ["body", box(0.58, 0.6, 0.34, { bonemail: M.bone, ironmail: M.iron }[k] ?? M.dark, 0, 1.04, 0, "metal")],
  clothes: () => ["body", box(0.6, 0.95, 0.08, M.hide, 0, 0.9, -0.2)],
  hat: () => ["head", box(0.56, 0.18, 0.56, M.hide, 0, 0.54, 0)],
};

export function createActor(kind, color, id) {
  const look = kind === "person" ? person(color) : (CREATURES[kind] ?? CREATURES.wolf)(color), g = new THREE.Group();
  g.add(look.body);
  if (id) g.traverse((o) => { o.userData.villager = id; });
  let held = null, stride = 0, worn = [];
  const tag = (o) => { if (id) o.traverse((x) => { x.userData.villager = id; }); return o; };
  return {
    g,
    /** Puts something in the right hand, or nothing. */
    hold(what) {
      if (held?.what === what) return;
      if (held) look.right?.remove(held.o);
      held = what && HELD[what] && look.right ? { what, o: tag(HELD[what]()) } : null;
      if (held) look.right.add(held.o);
    },
    wear(gear) {
      const key = JSON.stringify(gear);
      if (key === worn.key) return;
      for (const o of worn) o.parent.remove(o);
      worn = Object.entries(gear).filter(([slot]) => WORN[slot]).map(([slot, k]) => { const [on, o] = WORN[slot](k); look[on].add(tag(o)); return o; });
      worn.key = key;
    },
    /** `pose` is walk, swing, fish, sleep, sit, lunge or null; `t` runs from 0 to 1 through a movement. */
    pose(pose, dt, t = 0) {
      const { body, legs, back, left, right, head } = look;
      stride = pose === "walk" ? stride + dt * 11 : 0;
      const s = Math.sin(stride) * 0.75, rest = look.reaches ? -1.45 : 0;
      body.position.set(0, 0, 0);
      body.rotation.set(0, 0, 0);
      legs[0].rotation.x = s;
      legs[1].rotation.x = -s;
      if (back) { back[0].rotation.x = -s; back[1].rotation.x = s; }
      head.rotation.x = 0;
      if (left) { left.rotation.x = rest - s * 0.8; right.rotation.x = rest + s * 0.8 - (held && pose !== "walk" ? 0.25 : 0); }
      if (pose === "swing" && right) { const a = Math.sin(t * Math.PI * 2); right.rotation.x = -1.5 - a * 0.9; left.rotation.x = -0.9 - a * 0.4; body.rotation.x = 0.08 - a * 0.08; }
      else if (pose === "work" && right) { right.rotation.x = -1.1 + Math.sin(t * 12) * 0.35; left.rotation.x = -1.1 - Math.sin(t * 12) * 0.35; head.rotation.x = 0.25; }
      else if (pose === "fish" && right) { right.rotation.x = -1.1 - (t < 0.15 ? Math.sin((t / 0.15) * Math.PI) : t > 0.85 ? Math.sin(((t - 0.85) / 0.15) * Math.PI) : 0) * 0.9; left.rotation.x = -0.9; }
      else if (pose === "eat" && right) { right.rotation.x = -1.9 + Math.sin(t * 18) * 0.15; }
      else if (pose === "lunge") { const a = Math.sin(t * Math.PI); body.position.z = a * 0.5; if (right) right.rotation.x = -1.6 - a * 0.8; else head.rotation.x = -a * 0.5; }
      else if (pose === "sit") { body.position.y = -0.42; for (const l of legs) l.rotation.x = -1.45; }
      else if (pose === "sleep") { body.rotation.x = -Math.PI / 2; body.position.set(0, 0.12, 0); }
      else if (pose === "fall") { body.rotation.z = (Math.min(1, t * 1.6) * Math.PI) / 2; body.position.y = Math.min(1, t * 1.6) * 0.2; }
    },
    tint(on) { g.traverse((o) => { if (o.isMesh && o.material.emissive) { if (on && !o.userData.was) { o.userData.was = o.material; o.material = o.material.clone(); o.material.emissive.set("#b01818"); } else if (!on && o.userData.was) { o.material.dispose(); o.material = o.userData.was; o.userData.was = null; } } }); },
  };
}
