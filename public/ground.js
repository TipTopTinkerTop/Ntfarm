import * as THREE from "three";
import { ID, random } from "/land.js";

/** Draws the land: only the faces that can be seen, in square pieces that are redrawn when something in them changes. */
const CHUNK = 24;
const TILES = ["plain", "planks", "brick", "bark", "leaf", "cobble", "metal", "soil"], PX = 16;

/** One small grey picture for every kind of surface. Colours come from the blocks themselves. */
function makeAtlas() {
  const r = random(5), n = TILES.length, data = new Uint8Array(PX * n * PX * 4);
  const shade = {
    plain: () => 0.93 + r() * 0.1, soil: () => 0.86 + r() * 0.2, metal: (x, y) => (x === 0 || y === 0 || x === 15 || y === 15 ? 0.82 : 0.98 + r() * 0.03),
    planks: (x, y) => (y % 4 === 0 || (x === (y >> 2) * 5 % 16) ? 0.76 : 0.96 + r() * 0.1), brick: (x, y) => (y % 4 === 0 || (x + ((y >> 2) % 2) * 4) % 8 === 0 ? 1.18 : 0.88 + r() * 0.1),
    bark: (x) => (x % 4 === 0 ? 0.74 : 0.96 + r() * 0.13), leaf: () => (r() < 0.2 ? 0.7 : 0.92 + r() * 0.22), cobble: (x, y) => ((x * 3 + y * 7) % 11 < 2 || (x + y * 5) % 13 === 0 ? 0.8 : 0.94 + r() * 0.12),
  };
  TILES.forEach((t, k) => {
    const px = Array.from({ length: PX * PX }, (_, i) => shade[t](i % PX, i >> 4)), mean = px.reduce((a, b) => a + b, 0) / px.length;
    // The same average everywhere, so nothing changes colour when seen from afar.
    px.forEach((v, i) => { const o = ((i >> 4) * PX * n + k * PX + (i % PX)) * 4; data.fill(Math.min(255, Math.round((v / mean) * 215)), o, o + 3); data[o + 3] = 255; });
  });
  const t = new THREE.DataTexture(data, PX * n, PX);
  Object.assign(t, { magFilter: THREE.NearestFilter, minFilter: THREE.LinearMipmapLinearFilter, generateMipmaps: true, colorSpace: THREE.NoColorSpace, anisotropy: 4, needsUpdate: true });
  return t;
}
export const atlas = makeAtlas();
/** Moves the picture coordinates of a shape to one surface pattern. */
export function withTile(geometry, tile) {
  const g = geometry.clone(), uv = g.attributes.uv, k = Math.max(0, TILES.indexOf(tile ?? "plain"));
  for (let i = 0; i < uv.count; i++) uv.setXY(i, (k + 0.02 + uv.getX(i) * 0.96) / TILES.length, uv.getY(i));
  return g;
}

const LOOK = { // colour on top, on the sides, and the surface
  [ID.GRASS]: ["#83b858", "#8f7a4c", "plain"], [ID.DIRT]: ["#8a6a47", "#8a6a47", "soil"], [ID.STONE]: ["#a3a9a8", "#969c9b", "cobble"], [ID.SAND]: ["#e8d6a4", "#dcc78f", "plain"], [ID.CLAY]: ["#c98a70", "#bd7d64", "soil"],
  [ID.PATH]: ["#d6bf8c", "#a58a5c", "soil"], [ID.IRON]: ["#c98f68", "#c08660", "cobble"], [ID.SNOW]: ["#f7fafb", "#dfe8ec", "plain"], [ID.MUD]: ["#7d7a4c", "#6b6040", "soil"], [ID.PLANK]: ["#b98a58", "#a9774a", "planks"],
  [ID.LOG]: ["#a88458", "#6e5137", "bark"], [ID.BIRCH]: ["#d9cfae", "#e9e6da", "bark"], [ID.PALM]: ["#b59263", "#a17c50", "bark"], [ID.PINE]: ["#3f7d58", "#356c4c", "leaf"], [ID.LEAF]: ["#6fae4c", "#5f9c42", "leaf"], [ID.BIRCHLEAF]: ["#a6c653", "#94b448", "leaf"],
  [ID.FROND]: ["#69b05c", "#569c4e", "leaf"], [ID.APPLE]: ["#6fae4c", "#5f9c42", "leaf"], [ID.BUSH]: ["#5e9d48", "#528d40", "leaf"], [ID.BARE]: ["#7fae5a", "#739f52", "leaf"],
};
const look = Object.fromEntries(Object.entries(LOOK).map(([id, [top, side, tile]]) => [id, { top: new THREE.Color(top).toArray(), side: new THREE.Color(side).toArray(), u: TILES.indexOf(tile) }]));
const FRUIT = new THREE.Color("#d8404f").toArray();
export const colorOf = (id) => LOOK[id]?.[1] ?? "#999999";
export const tileOf = (id) => LOOK[id]?.[2];

// Each face: which way it looks, and its four corners in order.
const FACES = [
  { n: [0, 1, 0], c: [[0, 1, 1], [1, 1, 1], [1, 1, 0], [0, 1, 0]] }, { n: [0, -1, 0], c: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]] },
  { n: [1, 0, 0], c: [[1, 0, 1], [1, 0, 0], [1, 1, 0], [1, 1, 1]] }, { n: [-1, 0, 0], c: [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]] },
  { n: [0, 0, 1], c: [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]] }, { n: [0, 0, -1], c: [[1, 0, 0], [0, 0, 0], [0, 1, 0], [1, 1, 0]] },
];
const UV = [[0, 0], [1, 0], [1, 1], [0, 1]], SHADE = [1, 0.78, 0.62, 0.5];

export function createGround(scene) {
  const material = new THREE.MeshLambertMaterial({ vertexColors: true, map: atlas });
  // Treetops between the camera and whoever it follows are left out, with a speckled edge.
  const focus = { value: new THREE.Vector4(0, 0, 0, 0) };
  material.onBeforeCompile = (s) => {
    s.uniforms.focus = focus;
    s.vertexShader = s.vertexShader.replace("#include <common>", "#include <common>\nvarying vec3 vAt;").replace("#include <begin_vertex>", "#include <begin_vertex>\nvAt = position;");
    s.fragmentShader = s.fragmentShader.replace("#include <common>", "#include <common>\nvarying vec3 vAt;\nuniform vec4 focus;").replace("#include <map_fragment>", `
      if (focus.w > 0.0 && vAt.y > focus.y + 0.4 && vMapUv.x > ${(TILES.indexOf("bark") / TILES.length).toFixed(4)} && vMapUv.x < ${((TILES.indexOf("leaf") + 1) / TILES.length).toFixed(4)}) {
        vec3 toEye = cameraPosition - focus.xyz, off = vAt - focus.xyz;
        float along = dot(off, toEye) / dot(toEye, toEye), wide = length(off - toEye * along);
        float speck = fract(sin(dot(floor(gl_FragCoord.xy / 2.0), vec2(12.9898, 78.233))) * 43758.5453);
        if (along > 0.03 && along < 1.0 && wide < focus.w * (0.8 + 0.35 * speck)) discard;
      }
      #include <map_fragment>`);
  };
  const chunks = new Map(), dirty = new Set();
  let land = null, cut = null, across = 0;

  function draw(key) {
    const cx = key % across, cz = Math.floor(key / across), { S, H, sea, cells } = land;
    const pos = [], normal = [], color = [], uv = [], index = [];
    const near = cut && Math.abs(cut.x - (cx + 0.5) * CHUNK) < CHUNK + cut.r && Math.abs(cut.z - (cz + 0.5) * CHUNK) < CHUNK + cut.r;
    const get = (x, y, z) => {
      if (x < 0 || z < 0 || x >= S || z >= S || y >= H) return 0;
      if (y < 0) return ID.STONE;
      if (near && y > cut.y && Math.hypot(x - cut.x, z - cut.z) < cut.r) return 0;
      return cells[x + S * (z + S * y)];
    };
    const solid = (x, y, z) => get(x, y, z) > ID.WATER;
    for (let z = cz * CHUNK; z < Math.min(S, (cz + 1) * CHUNK); z++) for (let x = cx * CHUNK; x < Math.min(S, (cx + 1) * CHUNK); x++) for (let y = Math.max(0, sea - 5); y < H; y++) {
      const id = get(x, y, z), l = look[id];
      if (!l) continue;
      const grain = 0.94 + (((x * 73856093) ^ (y * 19349663) ^ (z * 83492791)) >>> 0) % 100 / 830;
      for (let f = 0; f < 6; f++) {
        const { n, c } = FACES[f];
        if (solid(x + n[0], y + n[1], z + n[2])) continue;
        if (f === 1 && y <= sea) continue;
        const at = pos.length / 3, grass = id === ID.GRASS && f > 1, ripe = (id === ID.APPLE || id === ID.BUSH) && ((x * 7 + y * 13 + z * 5 + f * 3) % 3 === 0);
        const base = f === 0 ? l.top : l.side, dark = [];
        for (let k = 0; k < 4; k++) {
          const v = c[k];
          // Corners that touch other blocks are darker.
          const s = v.map((q, i) => (n[i] ? n[i] : q ? 1 : -1)), axes = [0, 1, 2].filter((i) => !n[i]);
          const p = (i, j) => solid(x + (n[0] || (i === 0 || j === 0 ? s[0] : 0)), y + (n[1] || (i === 1 || j === 1 ? s[1] : 0)), z + (n[2] || (i === 2 || j === 2 ? s[2] : 0)));
          const a = p(axes[0], -1), b = p(axes[1], -1), o = a && b ? 3 : Number(a) + Number(b) + Number(p(axes[0], axes[1]));
          const deep = y < sea ? 0.8 : 1, w = SHADE[o] * grain * deep;
          dark.push(o);
          pos.push(x + v[0], y + v[1], z + v[2]);
          normal.push(...n);
          color.push(base[0] * w, base[1] * w, base[2] * w);
          uv.push((l.u + 0.02 + UV[k][0] * 0.96) / TILES.length, UV[k][1]);
        }
        if (dark[0] + dark[2] > dark[1] + dark[3]) index.push(at + 1, at + 2, at + 3, at + 1, at + 3, at); else index.push(at, at + 1, at + 2, at, at + 2, at + 3);
        const patch = ripe ? [FRUIT, 0.32, 0.42, 0.3] : grass ? [l.top, 0, 0.72, 1] : null; // berries, or grass hanging over the edge
        if (patch && f > 0) {
          const [tone, from, low, size] = patch, i0 = pos.length / 3;
          for (let k = 0; k < 4; k++) {
            const [u, t] = UV[k], a = c[0], right = c[1].map((q, i) => q - a[i]), up = c[3].map((q, i) => q - a[i]), uu = from + u * size, vv = low + t * (ripe ? size : 0.28);
            pos.push(...[x, y, z].map((q, i) => q + a[i] + right[i] * uu + up[i] * vv + n[i] * 0.02));
            normal.push(...n);
            color.push(...tone.map((q) => q * grain * SHADE[ripe ? 0 : Math.min(...dark)]));
            uv.push(0.02 + u * 0.08, t);
          }
          index.push(i0, i0 + 1, i0 + 2, i0, i0 + 2, i0 + 3);
        }
      }
    }
    const old = chunks.get(key);
    if (old) { scene.remove(old); old.geometry.dispose(); chunks.delete(key); }
    if (!index.length) return;
    const g = new THREE.BufferGeometry();
    for (const [name, list, size] of [["position", pos, 3], ["normal", normal, 3], ["color", color, 3], ["uv", uv, 2]]) g.setAttribute(name, new THREE.Float32BufferAttribute(list, size));
    g.setIndex(index);
    const m = new THREE.Mesh(g, material);
    m.castShadow = m.receiveShadow = true;
    m.matrixAutoUpdate = false;
    scene.add(m);
    chunks.set(key, m);
  }
  const around = (x, z, r) => { for (let i = Math.max(0, Math.floor((x - r) / CHUNK)); i <= Math.min(across - 1, Math.floor((x + r) / CHUNK)); i++) for (let j = Math.max(0, Math.floor((z - r) / CHUNK)); j <= Math.min(across - 1, Math.floor((z + r) / CHUNK)); j++) dirty.add(i + across * j); };
  return {
    show(next) {
      land = next;
      across = Math.ceil(land.S / CHUNK);
      land.touched = (x, z) => around(x, z, 1);
      for (let k = 0; k < across * across; k++) dirty.add(k);
    },
    /** Keeps the view of this point clear, or of nothing with null. */
    clear(p, wide = 3.4) { if (p) focus.value.set(p.x, p.y, p.z, wide); else focus.value.w = 0; },
    /** Whether a block is left out of the picture right now, seen from `eye`. */
    hides(x, y, z, id, eye) {
      if (cut && y > cut.y && Math.hypot(x - cut.x, z - cut.z) < cut.r) return true;
      const f = focus.value;
      if (!f.w || y < f.y + 0.4 || !["bark", "leaf"].includes(LOOK[id]?.[2])) return false;
      const to = [eye.x - f.x, eye.y - f.y, eye.z - f.z], off = [x + 0.5 - f.x, y + 0.5 - f.y, z + 0.5 - f.z], along = (off[0] * to[0] + off[1] * to[1] + off[2] * to[2]) / (to[0] ** 2 + to[1] ** 2 + to[2] ** 2);
      return along > 0.03 && along < 1 && Math.hypot(...off.map((n, i) => n - to[i] * along)) < f.w;
    },
    /** Opens the ground above someone who is underground, or closes it again with null. */
    open(at) {
      if (at ? cut && Math.hypot(cut.x - at.x, cut.z - at.z) < 5 && cut.y === at.y : !cut) return;
      if (cut) around(cut.x, cut.z, cut.r + 1);
      cut = at && { ...at, r: 17 };
      if (cut) around(cut.x, cut.z, cut.r + 1);
    },
    /** Redraws changed pieces, nearest first, for a few milliseconds at most. */
    refresh(near, budget = 9) {
      const until = performance.now() + budget;
      while (dirty.size) {
        let best = null, d = Infinity;
        for (const k of dirty) { const q = Math.hypot(((k % across) + 0.5) * CHUNK - near.x, (Math.floor(k / across) + 0.5) * CHUNK - near.z); if (q < d) { d = q; best = k; } }
        dirty.delete(best);
        draw(best);
        if (performance.now() > until) return;
      }
    },
    get pending() { return dirty.size; },
  };
}
