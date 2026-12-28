import { ID, plantCells } from "/land.js";
import { $, api, h } from "/ui.js";

/** Lets a person walk the island as one of its people. The scene shows them; this decides what they do and keeps the server in step. */
const SPEED = 5.4, KEYS = { w: [0, -1], arrowup: [0, -1], s: [0, 1], arrowdown: [0, 1], a: [-1, 0], arrowleft: [-1, 0], d: [1, 0], arrowright: [1, 0] };
const DIGS = { [ID.STONE]: "stone", [ID.CLAY]: "clay", [ID.IRON]: "iron" };
const TREE = new Set([ID.LOG, ID.BIRCH, ID.PALM, ID.PINE, ID.LEAF, ID.BIRCHLEAF, ID.FROND, ID.APPLE, ID.BUSH, ID.BARE]), SHADES = { white: "#f4f1e8", red: "#b5423b", yellow: "#e3b93f", green: "#4f8a55", blue: "#3f6fae", black: "#2e3438" };
const WORDS = {
  go: "Walk to", gather: "Gather", eat: "Eat", cook: "Cook", rest: "Rest", give: "Give", craft: "Craft", claim_home: "Make your home", build: "Build", use_switch: "Use", take_from_chest: "Take from the chests",
  put_in_chest: "Put in the chests", attack: "Strike", shelter: "Take shelter", heal: "Bandage", pick_up: "Pick up", write_letter: "Write to",
};

export function createPlay({ scene, island, state, redraw, showTab }) {
  let mine = null, on = false, busy = false; // busy while the server carries something out
  let at = null, step = null, way = [], arrived = null, outbox = [], sending = null, idleSince = 0, asked = 0;
  let answered = null, tool = "hand", block = { k: "wood", c: "white", d: "east", n: 5, s: "" }, partner = null;
  const held = new Set();

  // Talking to the server
  function take(next) {
    mine = next;
    if (next.note) say(next.note);
    drawVitals();
    drawBar();
    redraw(["you"]);
  }
  let hush = 0;
  function say(text) {
    $("play-note").textContent = text;
    clearTimeout(hush);
    if (text) hush = setTimeout(() => { $("play-note").textContent = ""; }, 3500 + text.length * 45);
  }
  const look = async () => { asked = performance.now(); try { const next = await api("play"); if (on) take(next); } catch (e) { say(e.message); } };
  async function flush() {
    while (sending) await sending;
    if (!outbox.length) return;
    const path = outbox.splice(0, 100).flat();
    sending = api("play/walk", { path }).then((r) => { if (!r.ok) { stop(); outbox = []; put(r.at); } }).catch((e) => { stop(); outbox = []; if (e.status === 409) ended(e.message); else say(e.message); }).finally(() => { sending = null; });
    await sending;
    if (outbox.length) await flush();
  }
  async function ask(path, body) {
    if (busy || !on) return null;
    busy = true;
    stop();
    try {
      await flush();
      const got = await api(`play/${path}`, body);
      if (on) take(got);
      return got;
    } catch (e) { say(e.message); return null; } finally { busy = false; idleSince = performance.now(); }
  }
  const act = (action, target = "", text = "", cell = null) => ask("act", { action, target, text, ...(cell ? { at: cell } : {}) });
  const can = (action) => mine?.options.find((o) => o.action === action);

  // Walking. The figure moves here first; the server follows and has the last word.
  const actor = () => scene.actors.get(mine?.id);
  function put(cell) { at = cell; step = null; scene.own.stand(at); }
  function stop() { way = []; held.clear(); arrived?.(false); arrived = null; }
  function next() {
    const land = scene.land, tryTo = (dx, dz) => { const y = land.step(...at, at[0] + dx, at[2] + dz, true); return y < 0 ? null : [at[0] + dx, y, at[2] + dz]; };
    if (held.size) {
      way = [];
      if (arrived) { arrived(false); arrived = null; }
      let x = 0, z = 0;
      for (const k of held) { x += KEYS[k][0]; z += KEYS[k][1]; }
      if (!x && !z) return null;
      const turn = scene.own.heading(), ex = x * Math.cos(turn) - z * Math.sin(turn), ez = x * Math.sin(turn) + z * Math.cos(turn);
      // Slanting ways become a staircase of steps along the way.
      drift[0] += ex; drift[1] += ez;
      const first = Math.abs(drift[0]) >= Math.abs(drift[1]), a = [Math.sign(drift[0]), 0], b = [0, Math.sign(drift[1])], goes = (d, much) => (much > 0.35 && (d[0] || d[1]) ? tryTo(...d) : null);
      const to = first ? goes(a, 1) ?? goes(b, Math.abs(ez)) : goes(b, 1) ?? goes(a, Math.abs(ex));
      if (!to) { drift = [0, 0]; return null; }
      drift[0] -= to[0] - at[0]; drift[1] -= to[2] - at[2];
      return to;
    }
    drift = [0, 0];
    if (!way.length) return null;
    const goal = way.shift(), to = tryTo(goal[0] - at[0], goal[2] - at[2]);
    if (!to || to[1] !== goal[1]) { stop(); return null; } // something changed on the way
    return to;
  }
  let drift = [0, 0];
  /** Walks to the nearest spot where `goal` holds. Resolves to whether they got there. */
  function walkTo(goal, toward) {
    stop();
    if (!at || !scene.land || busy) return Promise.resolve(false);
    const found = scene.land.route(step?.to ?? at, goal, toward, { max: 500 });
    if (!found) return Promise.resolve(false);
    way = found.slice(1);
    if (!way.length && !step) return Promise.resolve(true);
    return new Promise((r) => { arrived = r; });
  }
  const beside = (cell, far) => walkTo((x, y, z) => Math.hypot(x - cell[0], z - cell[2]) <= far && Math.abs(y - cell[1]) <= Math.max(4, far), { x: cell[0], z: cell[2] });
  let lastSent = 0;
  function tick(dt, now) {
    const p = actor();
    if (!on || !p) { at = null; return; }
    if (scene.own.busy()) { at = null; step = null; idleSince = now; return; } // their body is doing what they asked for
    if (!at) at = [...p.at];
    let left = dt * SPEED;
    while (left > 0) {
      if (!step) {
        const to = busy ? null : next();
        if (!to) break;
        step = { from: at, to, t: 0 };
        scene.own.set(true);
      }
      const used = Math.min(left, 1 - step.t);
      step.t += used;
      left -= used;
      if (step.t < 1 - 1e-6) break;
      at = step.to;
      outbox.push(at);
      step = null;
      idleSince = now;
      if (!way.length && arrived && !held.size) { const done = arrived; arrived = null; done(true); }
    }
    scene.own.walk(at, step);
    if (outbox.length && !sending && now - lastSent > 180) { lastSent = now; void flush(); }
    const quiet = !step && !outbox.length && !sending && !busy ? now - idleSince : 0;
    // Anything that moved them, such as a wall going up, shows once they stand still.
    if (quiet > 2500 && p.goal && p.goal.join() !== at.join()) put([...p.goal]);
    if (quiet > 350 && asked < idleSince) void look();
    drawVitals();
  }

  // Pointing at things
  const partAt = (hit) => (hit.build ? island.blocks.kinds[hit.build.blocks[hit.inBuild]?.k]?.part : null);
  /** Says what a click would do, without doing it. */
  function meaning(hit) {
    if (!hit) return null;
    if (hit.creature) return { say: `Strike the ${hit.creature}`, do: async () => { if (await beside(hit.at, 8) || true) await act("attack", `${hit.creature} ${hit.id.slice(1)}`); } };
    if (hit.person) return { say: `Talk to ${hit.name}`, do: () => talkTo(hit.id) };
    const { cell, id } = hit, part = partAt(hit);
    if (tool === "place") { const to = cell.map((n, i) => n + hit.face[i]); return { cell: to, say: `Place ${block.k}`, do: () => work(to, { ...block }) }; }
    if (tool === "remove") return hit.build ? { cell, say: "Take this block away", do: () => work(cell, { k: "" }) } : { cell, say: "Only placed blocks can be taken away" };
    if (hit.build) {
      const name = hit.build.name;
      if (part === "switch" || part === "button") return { cell, say: `Use the ${part}`, do: async () => { await beside(cell, 2.5); await act("use_switch", `${hit.inBuild} of ${name}`); } };
      if (part === "bed") return { cell, say: "Sleep here", do: async () => { await beside(cell, 2.5); await act("rest"); } };
      if (part === "chest" || part === "stove") return { cell, say: part === "chest" ? "Open the chest" : "Cook here", do: async () => { await beside(cell, 2.5); await flush(); await look(); showTab("you"); } };
      if (part === "sign" || part === "bell") { const words = hit.build.blocks[hit.inBuild].s; if (words) return { cell, say: `“${words}”`, do: () => say(`It says: “${words}”`) }; }
    }
    if (TREE.has(id)) {
      const f = scene.land.plants.find((q) => Math.abs(q.x - cell[0]) < 4 && Math.abs(q.z - cell[2]) < 4 && !(q.id in scene.land.changes.gone) && plantCells(q).some(([x, y, z]) => x === cell[0] && y === cell[1] && z === cell[2]));
      if (f?.kind !== "apple" && f?.kind !== "bush") return { cell, say: "Cut down this tree", do: () => gather("wood", cell, f) };
      return f.id in scene.land.changes.picked ? { cell, say: "Nothing ripe here yet" } : { cell, say: "Pick fruit", do: () => gather("fruit", cell, f) };
    }
    if (tool === "dig") return DIGS[id] ? { cell, say: `Dig out ${DIGS[id]}`, do: () => gather(DIGS[id], cell) } : { cell, say: "Nothing to dig out here" };
    if (id === ID.WATER) return { cell, say: "Fish", do: () => gather("fish", cell) };
    return { cell, say: "Walk here", quiet: true, do: async () => { if (!(await walkTo((x, y, z) => x === cell[0] && z === cell[2] && y >= cell[1] - 1 && y <= cell[1] + 3, { x: cell[0], z: cell[2] })) && !way.length && !held.size && at && Math.hypot(at[0] - cell[0], at[2] - cell[2]) > 1.5) await beside(cell, 2); } };
  }
  async function gather(what, cell, plant) { await beside(plant ? [plant.x, plant.y, plant.z] : cell, what === "fish" ? 5 : 2.5); await act("gather", what, "", cell); }
  async function work(cell, b) {
    if (at && Math.hypot(...cell.map((n, i) => n - at[i])) > 7) await beside(cell, 4);
    await ask("block", { at: cell, ...b });
  }
  scene.own.point({
    active: () => on,
    hover(hit, x, y) {
      const m = on && !busy ? meaning(hit) : null, tip = $("play-tip");
      scene.own.mark(m?.cell && !m.quiet ? m.cell : null, !!m?.do);
      tip.hidden = !m || !!m.quiet;
      if (tip.hidden) return;
      tip.textContent = m.say;
      tip.style.transform = `translate(${Math.max(4, Math.min(x + 14, $("stage").clientWidth - tip.offsetWidth - 4))}px, ${y + 14}px)`;
    },
    click(hit) { if (busy) return; const m = meaning(hit); if (m?.do) void m.do(); else if (m) say(m.say); },
  });

  // Talking
  const nameOf = (id) => [...state().villagers, ...state().guests].find((v) => v.id === id)?.name;
  async function talkTo(id) {
    const p = actors(id);
    if (!p || id === mine?.id) return;
    partner = id;
    drawTalk();
    if (await beside(p.at, 3) || (at && Math.hypot(p.at[0] - at[0], p.at[2] - at[2]) <= island.hearing)) scene.own.face(id);
    $("play-words").focus();
  }
  const actors = (id) => scene.actors.get(id);
  function drawTalk() {
    if (partner && !nameOf(partner)) partner = null;
    $("play-words").placeholder = partner ? `Say something to ${nameOf(partner)}` : "Say something aloud";
  }
  $("play-talk").addEventListener("submit", async (e) => {
    e.preventDefault();
    const words = $("play-words").value.trim(), to = partner && actors(partner);
    if (!words || !on) return;
    $("play-words").value = "";
    try {
      await flush();
      const near = to && at && Math.hypot(to.at[0] - at[0], to.at[2] - at[2]) <= island.hearing;
      answered = null;
      const r = await api("play/say", { text: words, ...(near ? { to: partner } : {}) });
      if (r.to) { partner = r.to; drawTalk(); if (answered !== r.to) say(`${nameOf(r.to)} is thinking about an answer…`); } else if (r.note) say(r.note);
      void look();
    } catch (x) { $("play-words").value = words; say(x.message); }
  });

  // Keys
  const typing = () => document.activeElement?.matches("input, select, textarea");
  addEventListener("keydown", (e) => {
    if (!on || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "Escape") { document.activeElement?.blur(); choose("hand"); return; }
    if (typing()) return;
    const k = e.key.toLowerCase();
    if (KEYS[k]) { e.preventDefault(); held.add(k); }
    else if (k === "t") { e.preventDefault(); $("play-words").focus(); }
    else if (["1", "2", "3", "4"].includes(k)) document.querySelectorAll("#play-tools button")[Number(k) - 1]?.click();
  });
  addEventListener("keyup", (e) => held.delete(e.key.toLowerCase()));
  addEventListener("blur", () => held.clear());

  // The bar over the island
  function choose(next) { tool = next; scene.own.mark(null); drawBar(); redraw(["you"]); }
  const blocksAllowed = () => mine?.placing;
  function drawBar() {
    if (!mine) return;
    const tools = [["hand", "Hand"], ["dig", "Dig"], ...(blocksAllowed() ? [["place", `Place ${block.k}`], ["remove", "Take away"]] : [])];
    const focused = [...$("play-tools").children].indexOf(document.activeElement);
    $("play-tools").replaceChildren(...tools.map(([k, label]) => h("button", { type: "button", "aria-pressed": String(tool === k), onclick: () => { choose(k); if (k === "place") showTab("you"); } }, label)));
    if (focused >= 0) $("play-tools").children[focused]?.focus();
    drawTalk();
  }
  let vitals = "";
  function drawVitals() {
    const me = state().guests.find((g) => g.id === mine?.id);
    if (!me) return;
    const list = [["Health", mine.health], ["Energy", mine.energy], ["Fullness", mine.fullness]].filter(([k]) => k !== "Health" || state().danger), key = list.join();
    if (key === vitals) return;
    vitals = key;
    $("play-vitals").replaceChildren(...list.map(([k, n]) => { const bar = h("i"); bar.style.setProperty("--v", `${n}%`); return h("span", { className: n < 25 ? "low" : "" }, k, bar, String(n)); }));
  }

  // Everything else they can do, for the panel
  const counts = (o) => Object.entries(o).map(([k, n]) => `${n} ${k}`).join(", ");
  let amount = 3, gift = "", letter = "", buildName = "";
  const button = (label, run) => h("button", { type: "button", className: "plain", onclick: run }, label);
  function optionView(o) {
    const each = (run) => o.targets.map((t) => button(t, () => run(t)));
    switch (o.action) {
      case "go": return h("label", { className: "tight" }, h("strong", {}, WORDS.go), h("select", { onchange: (e) => { const to = e.target.value; e.target.blur(); if (to) void walkThere(to); } }, h("option", { value: "" }, "Choose a place, a building or someone"), o.targets.map((t) => h("option", { value: t }, t))));
      case "rest": case "shelter": return h("div", { className: "tight" }, h("div", {}, button(WORDS[o.action], () => act(o.action))), h("p", { className: "soft small" }, `${o.hint[0].toUpperCase()}${o.hint.slice(1)}.`));
      case "give": return h("div", { className: "tight" }, h("strong", {}, "Give something away"), h("div", { className: "row" }, pickThing(), howMany()), h("div", { className: "row" }, o.targets.map((t) => button(`To ${t}`, () => act("give", t, `${amount} ${gift}`)))));
      case "put_in_chest": case "take_from_chest": return h("div", { className: "tight" }, h("strong", {}, WORDS[o.action]), h("div", { className: "row" }, howMany(), each((t) => act(o.action, t, String(amount)))));
      case "write_letter": return h("details", {}, h("summary", {}, "Write a private letter"), h("div", { className: "tight" }, h("textarea", { rows: 3, maxLength: 700, "aria-label": "Your letter", value: letter, oninput: (e) => { letter = e.target.value; } }), h("div", { className: "row" }, o.targets.map((t) => button(`Send to ${t}`, async () => { if (letter.trim() && await act("write_letter", t, letter)) { letter = ""; redraw(["you"]); } })))));
      case "build": return h("div", { className: "tight" }, h("strong", {}, "Start or add to a building"), h("input", { "aria-label": "A name for a new building", placeholder: "A name for a new one", maxLength: 40, value: buildName, oninput: (e) => { buildName = e.target.value; } }), h("div", { className: "row" }, each((t) => act("build", t, buildName))),
        h("p", { className: "soft small" }, Object.entries(island.buildings).filter(([k]) => o.targets.includes(k)).map(([k, b]) => `A ${k} needs ${counts(b.needs)}.`).join(" ")));
      case "craft": return h("div", { className: "tight" }, h("strong", {}, WORDS.craft), h("div", { className: "row" }, each((t) => act("craft", t))), h("p", { className: "soft small" }, o.targets.map((t) => `${t}: ${counts(island.gear[t]?.needs ?? {})}`).join("; ")));
      default: return h("div", { className: "tight" }, h("strong", {}, WORDS[o.action] ?? o.action), h("div", { className: "row" }, each((t) => act(o.action, t))));
    }
  }
  function pickThing() { const list = Object.keys(mine.inventory); if (!list.includes(gift)) gift = list[0] ?? ""; return h("select", { "aria-label": "What", onchange: (e) => { gift = e.target.value; } }, list.map((k) => h("option", { value: k, selected: k === gift }, k))); }
  const howMany = () => h("input", { type: "number", min: 1, max: island.carryLimit, value: amount, "aria-label": "How many", onchange: (e) => { amount = Math.max(1, Number(e.target.value) || 1); } });
  async function walkThere(name) {
    const p = island.places.find((x) => x.name === name), who = [...state().villagers, ...state().guests].find((v) => v.name === name), b = scene.builds.all().find((x) => x.name === name);
    const reached = p ? await walkFar((x, _y, z) => Math.hypot(x - p.x, z - p.z) <= 4, p) : who ? await walkFar((x, _y, z) => Math.hypot(x - who.x, z - who.z) <= 2, who) : b ? await walkInto(b) : false;
    if (reached && who) scene.own.face(who.id);
  }
  /** Goes in under the roof if there is a way, and otherwise up to the wall. */
  function walkInto(b) {
    const { land } = scene, within = (x, z, more) => x >= b.x - more && x < b.x + b.w + more && z >= b.z - more && z < b.z + b.d + more, center = { x: b.x + b.w / 2, z: b.z + b.d / 2 };
    const roofed = (x, y, z) => { for (let k = y + 2; k < b.y + 10; k++) if (land.get(x, k, z) !== ID.AIR) return true; return false; };
    const inside = (x, y, z) => within(x, z, -1) && y === b.y + (land.get(x, b.y, z) === ID.AIR ? 0 : 1) && roofed(x, y, z);
    return walkFar(inside, center, true).then((ok) => ok || walkFar((x, _y, z) => within(x, z, 1), center));
  }
  function walkFar(goal, toward, quiet = false) {
    stop();
    const found = at && scene.land.route(step?.to ?? at, goal, toward);
    if (!found) { if (!quiet) say("There is no way there from here."); return Promise.resolve(false); }
    way = found.slice(1);
    return way.length ? new Promise((r) => { arrived = r; }) : Promise.resolve(true);
  }
  const makes = (kind) => { const n = Math.min(...Object.entries(kind.needs).map(([m, q]) => Math.floor((mine.inventory[m] ?? 0) / q))); return n * kind.makes; };
  function blocksView() {
    const { kinds } = island.blocks, kind = kinds[block.k], gate = ["and", "or", "not", "xor", "delay", "toggle"].includes(kind.part);
    return h("section", { className: "tight" }, h("h3", {}, "Building blocks"), h("p", { className: "soft small" }, "Choose a block and click where it should go. Blocks are made from what you carry; the number is how many you have or can make."),
      h("div", { className: "blocks" }, Object.entries(kinds).map(([k, x]) => { const n = (mine.blocks[k] ?? 0) + makes(x); return h("button", { type: "button", className: n ? "" : "none", "aria-pressed": String(tool === "place" && block.k === k), title: `${counts(x.needs)} makes ${x.makes}${x.about ? `. ${x.about}` : ""}`, onclick: () => { block.k = k; choose("place"); } }, h("span", { className: "dot", color: x.color }), k, h("span", { className: "soft small" }, String(n))); })),
      tool === "place" && h("div", { className: "tight" }, h("p", { className: "small" }, `${block.k}: ${counts(kind.needs)} makes ${kind.makes}${kind.about ? `; ${kind.about}` : ""}.`),
        kind.paint && h("div", { className: "row" }, Object.entries(SHADES).map(([name, c]) => h("button", { type: "button", className: "plain", "aria-pressed": String(block.c === name), onclick: () => { block.c = name; redraw(["you"]); } }, h("span", { className: "dot", color: c }), ` ${name}`))),
        gate && h("label", {}, "The output faces ", h("select", { onchange: (e) => { block.d = e.target.value; e.target.blur(); } }, ["north", "east", "south", "west", "up", "down"].map((d) => h("option", { selected: d === block.d }, d)))),
        ["delay", "gauge"].includes(kind.part) && h("label", {}, kind.part === "delay" ? "Ticks to wait" : "Things in the chests", h("input", { type: "number", min: 1, value: block.n, onchange: (e) => { block.n = Number(e.target.value) || 1; } })),
        ["sign", "bell"].includes(kind.part) && h("label", {}, "The words on it", h("input", { maxLength: 80, value: block.s, oninput: (e) => { block.s = e.target.value; } }))));
  }
  /** The panel for whoever has jumped in, or null. */
  function view() {
    if (!on || !mine) return h("p", {}, "You are not on the island.");
    if (mine.down) return h("div", { className: "stack" }, h("h2", {}, "You are knocked out"), h("p", {}, "You wake up on the square in the morning. What you carried is lying where you fell."));
    const order = ["attack", "shelter", "heal", "pick_up", "gather", "eat", "cook", "rest", "go", "craft", "build", "claim_home", "take_from_chest", "put_in_chest", "use_switch", "give", "write_letter"];
    return h("div", { className: "stack" },
      h("p", {}, Object.keys(mine.inventory).length ? `You carry ${counts(mine.inventory)}.` : "You carry nothing.", Object.keys(mine.blocks).length > 0 && ` Finished blocks: ${counts(mine.blocks)}.`),
      h("p", { className: "soft small" }, "Click the ground to walk, or use W A S D or the arrow keys. Click trees, water, creatures and people. Press T to talk. Drag to look around."),
      blocksAllowed() && tool === "place" && blocksView(),
      mine.options.toSorted((a, b) => order.indexOf(a.action) - order.indexOf(b.action)).map(optionView),
      blocksAllowed() && tool !== "place" && blocksView(),
      h("section", { className: "tight" }, h("h3", {}, "Lately"), h("ul", { className: "plain small" }, mine.recent.toReversed().slice(0, 12).map((m) => h("li", {}, m.text)))));
  }

  // Coming and going
  function begin(next) {
    on = true;
    vitals = "";
    $("stage").classList.add("playing");
    $("play").hidden = false;
    scene.own.start(next.id);
    take(next);
    drawVitals();
    showTab("you");
  }
  function ended(why = "") {
    on = false;
    stop();
    outbox = [];
    mine = null;
    scene.own.start(null);
    $("stage").classList.remove("playing");
    $("play").hidden = $("play-tip").hidden = true;
    if (why) $("status").textContent = why;
    showTab("story");
  }
  scene.own.each(tick);
  let seen = "";
  return {
    view, talkTo,
    /** Someone said something: the answer is here. */
    heard(id) { answered = id; if (on && id === partner) say(""); },
    get on() { return on; },
    async enter(name, color) { begin(await api("play/enter", { name, color })); },
    async leave() { await flush(); await api("play/leave", {}); ended(); },
    /** Follows what the village says about this person. */
    async update(s) {
      const me = s.guests.find((g) => g.id === s.me && !g.out);
      if (!on) { if (me && s.status !== "resting") { try { begin(await api("play")); } catch { /* the next message tries again */ } } return; }
      if (!me) return ended("You are no longer on the island.");
      const key = [s.day, Math.floor(s.hour * 4), me.health, !!me.down].join();
      if (key !== seen) { if (seen && me.down && !mine.down) say("You were knocked out. You wake up on the square in the morning."); seen = key; if (!busy) void look(); }
    },
  };
}
