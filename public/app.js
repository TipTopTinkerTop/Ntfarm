import { createScene } from "/scene.js";
import { $, api, h, swatch, when } from "/ui.js";
import { createPlay } from "/play.js";
import { drawWorlds } from "/worlds.js";

let builds = [], buildsAt = "";
let state, island, scene, play, myName = "", events = [], moreEvents = true;
let tab = "story", chosen = null, detail = null, dayIndex = null, showThoughts = true;
const TABS = [["you", "You"], ["story", "Story"], ["people", "Villagers"], ["compare", "Compare"], ["builds", "Builds"], ["paper", "Paper"], ["bottles", "Bottles"], ["keeper", "Keeper"]];

const clock = (x) => `${String(Math.floor(x)).padStart(2, "0")}:${String(Math.round((x % 1) * 60)).padStart(2, "0")}`;
const find = (id) => state.villagers.find((v) => v.id === id) ?? state.away.find((v) => v.id === id) ?? state.graves.find((v) => v.id === id) ?? state.guests.find((v) => v.id === id);
const nameOf = (id) => find(id)?.name ?? id;
const placeName = (id) => island.places.find((p) => p.id === id)?.name ?? id;
const homeOf = (v) => builds.find((b) => b.id === v.home);
const whereIs = (v) => { const b = builds.find((x) => x.id === v.inside); return b ? `inside “${b.name}”` : `near the ${placeName(v.place)}`; };
const things = (o) => Object.entries(o).map(([k, n]) => `${n} ${k}`).join(", ");
const dot = (id) => swatch(find(id)?.color ?? "#8aa");
const signed = (n) => (n > 0 ? `+${n}` : String(n));
const trust = (n) => h("span", { className: `trust ${n > 0 ? "up" : n < 0 ? "down" : ""}` }, signed(n));
const count = (n) => n.toLocaleString();

const STATUS = {
  running: "", paused: "The village is paused.", resting: "This world is resting. The keeper has another one open.", budget: "Today's budget is used up. The village wakes again at midnight UTC.",
  ended: "Nobody is left. The story of this island has ended.",
  unwatched: "Waiting for someone to watch.", empty: "Nobody has arrived yet: no villager has a working AI provider.", trouble: "None of the villagers can reach their AI model right now.",
};
function drawHud() {
  document.title = `${state.worldName}, day ${state.day}`;
  $("village-name").textContent = state.worldName;
  $("to-worlds").hidden = state.role !== "keeper";
  $("clock").textContent = `Day ${state.day}, ${state.round >= state.roundsPerDay ? "night" : `${clock(state.hour)}${state.danger && (state.hour >= 22 || state.hour < 6) ? ", night" : ""}`}`;
  $("status").textContent = [state.demo && "Demo: these villagers follow a script. No AI is running.", STATUS[state.status]].filter(Boolean).join(" ");
}
function drawTabs() {
  $("tabs").replaceChildren(...TABS.filter(([k]) => (k === "keeper" ? state.role === "keeper" : k !== "you" || play?.on)).map(([k, label]) =>
    h("button", { role: "tab", id: `tab-${k}`, "aria-selected": String(tab === k), "aria-controls": "content", onclick: () => open(k) }, label)));
  $("content").setAttribute("aria-labelledby", `tab-${tab}`);
}
function open(next) {
  tab = next;
  if (next === "people") chosen = null;
  if (next === "builds") void loadBuilds();
  drawTabs();
  $("content").scrollTop = 0;
  draw();
}

// Story
function eventView(e) {
  if (!e.actor) return h("div", { className: "event village" }, h("p", {}, e.text));
  const who = h("strong", {}, nameOf(e.actor));
  const line = {
    say: () => [who, `: “${e.text}”`],
    thought: () => [`${nameOf(e.actor)} thinks: ${e.text}`],
    letter: () => [who, ` wrote privately to ${nameOf(e.data.to)}: “${e.text}”`],
    bottle_reply: () => [who, ` answered ${e.data.sender}'s bottle: “${e.text}”`],
    diary: () => [who, `, in their diary: “${e.text}”`],
  }[e.kind]?.() ?? [who, ` ${e.text}`];
  return h("div", { className: `event ${e.kind}` }, dot(e.actor), h("div", {}, h("p", {}, ...line),
    e.kind === "outside" && e.data?.found && h("details", {}, h("summary", {}, "What they heard"), h("p", { className: "small" }, e.data.found)),
    e.kind === "blocks" && h("details", {}, h("summary", {}, "See the design"), h("p", { className: "small design" }, e.data.design), e.data.problems.length > 0 && h("p", { className: "soft small" }, `Went wrong: ${e.data.problems.join(" ")}`)),
    e.kind === "publish" && h("details", {}, h("summary", {}, "Read it"), h("p", {}, e.data.body))));
}
function storyView() {
  const shown = events.filter((e) => showThoughts || e.kind !== "thought");
  const out = [];
  let moment = "";
  for (const e of shown) {
    const m = `Day ${e.day}, ${clock(e.hour)}`;
    if (m !== moment) out.push(h("p", { className: "moment" }, (moment = m)));
    out.push(eventView(e));
  }
  return h("div", { className: "stack" },
    h("label", { className: "row" }, h("input", { type: "checkbox", checked: showThoughts, onchange: (x) => { showThoughts = x.target.checked; draw(); } }), "Show private thoughts"),
    shown.length ? out : h("p", {}, "Nothing has happened yet."),
    moreEvents && events.length > 0 && h("button", { className: "plain", onclick: async () => {
      const older = await api(`events?before=${events.at(-1).id}`);
      moreEvents = older.length === 120;
      events.push(...older);
      draw();
    } }, "Show earlier"));
}

// Villagers
const gauge = (label, n) => { const bar = h("i"); bar.style.setProperty("--v", `${n}%`); return h("div", { className: "gauge" }, label, bar, String(n)); };
function peopleView() {
  if (chosen) return personView();
  return h("div", {}, state.villagers.map((v) => h("button", { className: "person", onclick: () => pick(v.id) }, dot(v.id), h("span", { className: "tight" },
    h("span", { className: "row between" }, h("strong", {}, v.name, v.child && " (child)"), h("span", { className: "soft small" }, v.model)),
    h("span", {}, v.mind.identity), h("span", { className: "soft small" }, `${v.mind.mood}, ${whereIs(v)}${state.danger ? `, health ${v.health}` : ""}`)))),
  state.guests.filter((g) => !g.out).map((g) => h("div", { className: "person" }, dot(g.id), h("span", { className: "tight" }, h("strong", {}, g.name), h("span", { className: "soft small" }, `A real person, visiting. ${g.down ? "Knocked out until morning" : whereIs(g).replace(/^./, (c) => c.toUpperCase())}.`)))),
  state.waiting.map((w) => h("div", { className: "person" }, h("span", { className: "dot", color: w.color }), h("span", { className: "tight" }, h("strong", {}, w.name), h("span", { className: "soft small" }, `${w.model} has not arrived yet${w.reason ? `: ${w.reason}` : ""}`)))),
  state.graves.length > 0 && h("section", { className: "stack remembered" }, h("h2", {}, "Remembered"), state.graves.toReversed().map((g) => h("div", { className: "tight" },
    h("p", {}, dot(g.id), " ", h("strong", {}, g.name), h("span", { className: "soft small" }, ` ${g.model}. Died on day ${g.day} near the ${placeName(g.place)}, ${g.cause}.`)), h("p", {}, g.identity)))));
}
async function pick(id) {
  if (play?.on) return play.talkTo(id);
  if (!state.villagers.some((v) => v.id === id)) return;
  chosen = id;
  tab = "people";
  detail = null;
  dayIndex = null;
  drawTabs();
  $("content").scrollTop = 0;
  scene?.follow(id);
  await loadDetail();
}
async function loadDetail() {
  const id = chosen;
  const got = await api(`villagers/${encodeURIComponent(id)}`);
  if (chosen === id) { detail = got; draw(); }
}
/** Lists what is held now, marks what is new since the previous night, and shows what was let go. */
function changes(title, now, before) {
  const gone = before ? before.filter((x) => !now.includes(x)) : [];
  return h("section", { className: "tight" }, h("h3", {}, title), now.length + gone.length
    ? h("ul", { className: "plain" }, now.map((x) => h("li", { className: before && !before.includes(x) ? "new" : "" }, x)), gone.map((x) => h("li", { className: "gone" }, x)))
    : h("p", { className: "soft" }, "Nothing yet."));
}
function personView() {
  const v = state.villagers.find((x) => x.id === chosen);
  if (!v) { chosen = null; return peopleView(); }
  const snaps = detail?.snapshots ?? [];
  const i = dayIndex ?? snaps.length - 1;
  const mind = snaps[i]?.mind ?? v.mind, before = snaps[i - 1]?.mind;
  const latest = i === snaps.length - 1;
  return h("div", { className: "stack" },
    h("button", { className: "link", onclick: () => { chosen = null; draw(); } }, "All villagers"),
    h("div", { className: "tight" }, h("h2", {}, dot(v.id), ` ${v.name}`), h("p", { className: "soft" }, `Runs on ${v.model}. Now ${whereIs(v)}, carrying ${[things(v.inventory), v.blocks && Object.keys(v.blocks).length > 0 && `finished blocks (${things(v.blocks)})`].filter(Boolean).join(" and ") || "nothing"}.`),
      h("p", {}, homeOf(v) ? ["Lives in ", scene ? h("button", { className: "link inline", onclick: () => scene.lookAt(v.home) }, homeOf(v).name) : homeOf(v).name, "."] : "Has no home yet.")),
    h("div", { className: "tight" }, gauge("Fullness", v.fullness), gauge("Energy", v.energy), state.danger && gauge("Health", v.health)),
    v.parents && h("p", {}, `${v.child ? "A child" : "Child"} of ${v.parents.map(nameOf).join(" and ")}, here since day ${v.born}.`),
    snaps.length > 1 && h("label", { className: "tight" }, h("span", {}, `Mind after day ${snaps[i].day}${latest ? ", the latest" : ""}`),
      h("input", { type: "range", id: "day", min: 0, max: snaps.length - 1, value: i, oninput: (e) => { dayIndex = Number(e.target.value); draw(); $("day")?.focus(); } }),
      before && h("span", { className: "soft small" }, "Shaded: new since the night before. Struck through: let go.")),
    h("section", { className: "tight" }, h("h3", {}, "Who they say they are"), h("p", {}, mind.identity), h("p", { className: "soft" }, `Mood: ${mind.mood}`)),
    changes("Beliefs", mind.beliefs, before?.beliefs),
    changes("Goals", mind.goals, before?.goals),
    h("section", { className: "tight" }, h("h3", {}, "How they see the others"), Object.keys(mind.relationships).length
      ? h("ul", { className: "plain" }, Object.entries(mind.relationships).map(([id, r]) => {
        const was = before?.relationships[id]?.trust;
        return h("li", {}, h("strong", {}, nameOf(id)), " ", trust(r.trust), was !== undefined && was !== r.trust && h("span", { className: "soft small" }, ` was ${signed(was)}`), h("br"), r.note);
      })) : h("p", { className: "soft" }, "They have not formed a view yet.")),
    changes("Lasting memories", mind.memories, before?.memories),
    mind.diary && h("section", { className: "tight" }, h("h3", {}, "Diary"), h("p", {}, mind.diary)),
    detail && latest && h("details", {}, h("summary", {}, "Everything fresh in their memory"), h("ul", { className: "plain small" }, detail.recent.toReversed().map((m) => h("li", {}, h("span", { className: "soft" }, `Day ${m.day}, ${clock(m.hour)} `), m.text)))));
}

// Compare
const MEASURES = [["said", "Spoke"], ["letters", "Letters"], ["gifts", "Gifts"], ["gathered", "Gathered"], ["felled", "Trees felled"], ["cooked", "Cooked"], ["built", "Built with"], ["blocks", "Blocks placed"], ["removed", "Blocks removed"], ["customs", "Customs proposed"], ["crafted", "Crafted"], ["defeated", "Creatures defeated"], ["attacks", "Attacks on villagers"], ["healed", "Healed"], ["lookups", "Radio"], ["articles", "Articles"], ["bottles", "Bottles answered"]];
function compareView() {
  const measures = MEASURES.filter(([k]) => (island.designs || !["blocks", "removed"].includes(k)) && (state.danger || !["defeated", "attacks", "healed"].includes(k)));
  const everyone = [...state.villagers, ...state.graves];
  const vs = state.villagers;
  const first = (v) => h("td", {}, dot(v.id), h("strong", {}, ` ${v.name}`), h("span", { className: "soft" }, v.model, v.cause && `, died day ${v.day}`));
  const adopted = state.customs.filter((c) => c.status === "adopted"), open = state.customs.filter((c) => c.status === "proposed");
  const custom = (c) => h("li", {}, c.text, h("span", { className: "soft small" }, ` ${nameOf(c.by)}, day ${c.day}. ${c.supporters.length} for, ${c.opponents.length} against.`));
  return h("div", { className: "stack" },
    h("h2", {}, "What each one does"), h("p", { className: "soft" }, "Totals since arrival. Everyone starts with the same instructions and the same blank character."),
    h("div", { className: "scroll" }, h("table", {}, h("thead", {}, h("tr", {}, h("th", {}, "Villager"), measures.map(([, l]) => h("th", {}, l)))), h("tbody", {}, everyone.map((v) => h("tr", {}, first(v), measures.map(([k]) => h("td", {}, String(v.stats[k] ?? 0)))))))),
    h("h2", {}, "Who trusts whom"), h("p", { className: "soft" }, "Each row is one villager's view, from -5 to +5, updated every night."),
    h("div", { className: "scroll" }, h("table", {}, h("thead", {}, h("tr", {}, h("th", {}, "Trust in"), vs.map((v) => h("th", {}, v.name)))), h("tbody", {}, vs.map((v) => h("tr", {}, h("td", {}, dot(v.id), ` ${v.name}`), vs.map((o) => h("td", {}, o === v ? "" : v.mind.relationships[o.id] ? trust(v.mind.relationships[o.id].trust) : h("span", { className: "soft" }, "?")))))))),
    h("h2", {}, "Customs"),
    adopted.length ? [h("h3", {}, "Adopted"), h("ul", { className: "plain" }, adopted.map(custom))] : h("p", { className: "soft" }, "The village has not agreed on any customs yet."),
    open.length > 0 && [h("h3", {}, "Under discussion"), h("ul", { className: "plain" }, open.toReversed().map(custom))]);
}

// Builds
/** Fetches the builds again when something has changed or, while they are on screen, when a turn has passed. */
async function loadBuilds() {
  if (state.land === buildsAt && tab !== "builds") return;
  buildsAt = state.land;
  try { builds = await api("builds"); } catch { buildsAt = ""; return; }
  scene?.details(builds);
  redraw(["builds", "people"]);
}
function buildsView() {
  return h("div", { className: "stack" }, h("p", { className: "soft" }, "Everything the villagers have put up, newest first. Anyone in the village can add to it or change it."),
    builds.length ? builds.toReversed().map((b) => {
      const chests = things(b.store), missing = things(b.missing);
      return h("section", { className: "note tight" }, h("div", { className: "row between" }, h("h3", {}, b.name), scene && h("button", { className: "plain", onclick: () => scene.lookAt(b.id) }, "Look closer")),
        h("p", { className: "soft small" }, `${b.type ? `A ${b.type}` : "Their own design"} ${b.where}, begun by ${nameOf(b.by)} on day ${b.day}. ${count(b.count)} ${b.count === 1 ? "block" : "blocks"}.`),
        missing && h("p", {}, `Still needs ${missing}.`),
        b.homeOf.length > 0 && h("p", {}, "Home of ", b.homeOf.flatMap((id, i) => [i > 0 && ", ", dot(id), ` ${nameOf(id)}`]), "."),
        chests && h("p", {}, `The chests hold ${chests}.`),
        b.signs.length > 0 && h("p", {}, b.signs.slice(0, 8).map((x) => `“${x}”`).join(" ")),
        b.report.length > 0 && h("details", {}, h("summary", {}, "What the electric parts are doing"), h("ul", { className: "plain small" }, b.report.map((l) => h("li", {}, l)))));
    }) : h("p", {}, "Nobody has built anything yet."));
}

// Paper, bottles, keeper: loaded when opened
const loading = () => h("p", { className: "soft" }, "Loading…");
function loaded(fetcher, view) {
  const box = h("div", { className: "stack" }, loading());
  const refresh = async () => { try { box.replaceChildren(...[view(await fetcher(), refresh)].flat(3).filter(Boolean)); } catch (e) { box.replaceChildren(h("p", { className: "error" }, e.message)); } };
  void refresh();
  return box;
}
const paperView = () => loaded(() => api("posts"), (posts, refresh) => [
  h("p", { className: "soft" }, "Printed by the villagers and ", h("a", { href: state.paper, target: "_blank" }, "open to anyone who has this link"), "."),
  posts.length ? posts.map((p) => h("article", { className: "note tight" }, h("h3", {}, p.title), h("p", { className: "soft small" }, `${nameOf(p.author)}, day ${p.day}${p.status === "public" ? "" : p.status === "held" ? ". Waiting for your approval" : ". Hidden from the public"}`), h("p", {}, p.body),
    state.role === "keeper" && h("button", { className: "link", onclick: async () => { await api("posts/status", { id: p.id, status: p.status === "public" ? "hidden" : "public" }); refresh(); } }, p.status === "public" ? "Hide from the public paper" : "Show in the public paper")))
    : h("p", {}, "Nothing has been printed yet."),
]);
let draft = "";
const bottlesView = () => loaded(() => api("bottles"), (bottles, refresh) => {
  const error = h("p", { className: "error", role: "alert" });
  const send = async (e) => {
    e.preventDefault();
    try { await api("bottles", { text: draft }); draft = ""; await refresh(); } catch (x) { error.textContent = x.message; }
  };
  return [
    h("form", { className: "tight", onsubmit: send }, h("label", { htmlFor: "bottle" }, "Send a bottle to the island"), h("textarea", { id: "bottle", rows: 3, maxLength: 500, required: true, value: draft, oninput: (e) => { draft = e.target.value; } }),
      h("p", { className: "soft small" }, "Villagers are AI models. Your words go to the AI providers this village uses, and everyone invited here can read them and the reply."), error, h("div", {}, h("button", { className: "main" }, "Throw it in the sea"))),
    bottles.map((b) => h("div", { className: "note" }, h("p", { className: "soft small" }, `${b.sender}, ${when(b.ts)}`), h("p", {}, b.text),
      b.reply ? h("p", { className: "reply" }, h("strong", {}, `${b.repliedBy}: `), b.reply) : h("p", { className: "soft small" }, "Still afloat. A villager has to walk to the beach and find it."),
      state.role === "keeper" && h("button", { className: "link small", onclick: async () => { await api("bottles/remove", { id: b.id }); refresh(); } }, "Remove"))),
  ];
});
const PACES = [[2, "As fast as possible"], [15, "Every 15 seconds"], [60, "Every minute"], [300, "Every 5 minutes"], [900, "Every 15 minutes"], [3600, "Every hour"]];
const keeperView = () => loaded(async () => [await api("usage"), await api("invites")], ([usage, invites], refresh) => {
  const u = state.usage, b = state.budget, running = state.status !== "paused";
  const pace = PACES.some(([s]) => s === state.pace) ? PACES : [[state.pace, state.pace === 1 ? "Every second" : `Every ${state.pace} seconds`], ...PACES];
  const error = h("p", { className: "error", role: "alert" });
  const input = h("input", { id: "invite", maxLength: 40, required: true, placeholder: "Ada" }), jump = h("input", { type: "checkbox" });
  return [
    h("h2", {}, "Running the village"),
    h("p", { className: "soft" }, "This world saves itself after every turn. Go to Worlds to save a copy, start a new one or open another."),
    h("div", { className: "row" }, h("button", { className: "main", disabled: ["empty", "ended"].includes(state.status), onclick: () => api("control", { paused: running }) }, running ? "Pause" : "Start"),
      state.status === "paused" && h("button", { className: "plain", onclick: () => api("control", { step: true }) }, "Take one turn")),
    h("label", { className: "tight" }, "One villager takes a turn", h("select", { onchange: (e) => api("control", { pace: Number(e.target.value) }) }, pace.map(([s, l]) => h("option", { value: s, selected: s === state.pace }, l)))),
    h("p", {}, `Today, all worlds: about $${u.usd.toFixed(2)}${b.dailyUsd ? ` of $${b.dailyUsd}` : ""}, ${count(u.tokens)}${b.dailyTokens ? ` of ${count(b.dailyTokens)}` : ""} tokens, ${count(u.calls)} calls.`),
    h("p", { className: "soft small" }, "Costs are estimates from the prices in village.config.json. Models without a price count as free."),
    Object.keys(state.problems).length > 0 && h("section", { className: "tight" }, h("h3", {}, "Needs attention"), Object.entries(state.problems).map(([id, p]) => h("p", { className: "error" }, `${nameOf(id)} could not think: ${p.message}. Trying again at ${new Date(p.until).toLocaleTimeString([], { timeStyle: "short" })}.`))),
    state.waiting.length > 0 && h("section", { className: "tight" }, h("h3", {}, "Not arrived yet"), state.waiting.map((w) => h("p", {}, `${w.name} (${w.model}): ${w.reason}. Add it to .env and restart.`))),
    usage.length > 0 && h("div", { className: "scroll" }, h("table", {}, h("thead", {}, h("tr", {}, ["This world", "Calls", "Tokens in", "Tokens out", "Est. cost"].map((x) => h("th", {}, x)))), h("tbody", {}, usage.map((x) => h("tr", {}, h("td", {}, nameOf(x.villager)), h("td", {}, count(x.calls)), h("td", {}, count(x.input)), h("td", {}, count(x.output)), h("td", {}, `$${x.usd.toFixed(2)}`)))))),
    h("h2", {}, "Invitations"), h("p", { className: "soft" }, "An invited person can watch this world and send bottles, but not see your other worlds. The villagers see the name you give here."),
    h("form", { className: "tight", onsubmit: async (e) => { e.preventDefault(); try { await api("invites", { name: input.value, play: jump.checked }); refresh(); } catch (x) { error.textContent = x.message; } } }, h("label", { htmlFor: "invite" }, "Who are you inviting?"), input, h("label", { className: "row" }, jump, "They may also jump in and walk the island"), h("p", { className: "soft small" }, "When someone who has jumped in talks to a villager, the villager answers at once. Each answer is one AI call from your daily budget."), error, h("div", {}, h("button", { className: "plain" }, "Create invitation"))),
    invites.map((i) => {
      const link = `${location.origin}/#key=${encodeURIComponent(i.key)}`;
      return h("div", { className: "note" }, h("strong", {}, i.name), h("p", { className: "small soft" }, link), h("label", { className: "row" }, h("input", { type: "checkbox", checked: !!i.play, onchange: async (e) => { await api("invites/play", { key: i.key, play: e.target.checked }); refresh(); } }), "May jump in"), h("div", { className: "row" },
        h("button", { className: "link", onclick: async (e) => { await navigator.clipboard.writeText(link); e.target.textContent = "Copied"; } }, "Copy link"),
        h("button", { className: "link", onclick: async () => { await api("invites/remove", { key: i.key }); refresh(); } }, "Withdraw")));
    }),
  ];
});

const VIEWS = { you: () => play?.view() ?? h("p", {}, "You are not on the island."), story: storyView, people: peopleView, compare: compareView, builds: buildsView, paper: paperView, bottles: bottlesView, keeper: keeperView };
function draw() { $("content").replaceChildren(VIEWS[tab]()); }
/** Redraws for live updates without disturbing someone who is reading, typing or choosing. */
function redraw(kinds) {
  const c = $("content"), busy = c.contains(document.activeElement) && document.activeElement.matches("input:not([type=checkbox]), select, textarea");
  if (!kinds.includes(tab) || busy || c.scrollTop > 60 || String(getSelection())) return;
  if (c.querySelector("details[open]")) return;
  const focused = [...c.querySelectorAll("button")].indexOf(document.activeElement);
  draw();
  if (focused >= 0) c.querySelectorAll("button")[focused]?.focus();
}

function onMessage(m) {
  if (m.type === "moved") return location.reload();
  if (m.type === "thinking") return scene?.think(m.ids);
  if (m.type === "acts") return scene?.acts(m);
  if (m.type === "event") {
    events.unshift(m.event);
    if (m.event.kind === "say") { scene?.say(m.event.actor, m.event.text); play?.heard(m.event.actor); }
    if (m.event.actor === chosen && m.event.kind === "diary") void loadDetail();
    redraw(["story"]);
    if (["publish"].includes(m.event.kind)) redraw(["paper"]);
    if (["bottle", "bottle_reply"].includes(m.event.kind)) redraw(["bottles"]);
    return;
  }
  const first = !state, was = state?.status;
  state = m;
  drawHud();
  scene?.update(state);
  void play?.update(state).then(drawJump);
  drawJump();
  void loadBuilds();
  if (first) { if (state.role === "keeper" && state.status !== "running") tab = "keeper"; drawTabs(); draw(); }
  else if (was !== state.status && tab === "keeper") draw();
  else redraw(["people", "compare"]);
}

// Jumping in
function drawJump() {
  const may = !!scene && state.mayPlay && !play?.on;
  $("jump-in").hidden = !may || !$("jump").hidden;
  $("leave").hidden = !play?.on;
  if (!may) $("jump").hidden = true;
}
$("leave").addEventListener("click", async () => { try { await play.leave(); } catch (e) { $("status").textContent = e.message; } drawTabs(); drawJump(); });
$("jump-in").addEventListener("click", () => {
  const before = state.guests.find((g) => g.id === state.me), error = h("p", { className: "error", role: "alert" });
  const name = h("input", { id: "jump-name", maxLength: 20, required: true, autocomplete: "off", value: before?.name ?? (state.role === "keeper" ? "" : myName) }), color = h("input", { type: "color", id: "jump-color", value: before?.color ?? "#f2c14e" });
  const close = () => { $("jump").hidden = true; drawJump(); };
  $("jump").replaceChildren(h("h2", {}, "Walk the island yourself"), h("div", { className: "who" }, h("label", {}, "Your name here", name), h("label", {}, "Your colour", color)),
    h("p", { className: "small" }, `Villagers are AI models. What you say goes to the AI providers this village uses, and everyone invited here can read it.${state.role === "keeper" ? " Each answer is one AI call from your daily budget." : ""}`), error,
    h("div", { className: "row" }, h("button", { className: "main" }, "Go ashore"), h("button", { className: "plain", type: "button", onclick: close }, "Not now")));
  $("jump").onsubmit = async (e) => { e.preventDefault(); try { await play.enter(name.value, color.value); close(); $("view").focus(); } catch (x) { error.textContent = x.message; } };
  $("jump").hidden = false;
  drawJump();
  name.focus();
});

function showWorlds(canGoBack) {
  $("gate").hidden = $("village").hidden = true;
  $("worlds").hidden = false;
  document.title = "Worlds";
  scrollTo(0, 0);
  void drawWorlds($("worlds"), canGoBack ? () => { $("worlds").hidden = true; $("village").hidden = false; drawHud(); } : null);
}
$("to-worlds").addEventListener("click", () => showWorlds(true));
/** The untouched island is only fetched once; what has changed since is small. */
let cells = null;
async function loadLand() {
  cells ??= fetch("/api/ground").then(async (r) => { if (!r.ok) throw new Error("The island could not be loaded."); return new Uint8Array(await r.arrayBuffer()); }).catch((e) => { cells = null; throw e; });
  const [ground, now] = await Promise.all([cells, api("land")]);
  return { cells: ground, now };
}
async function enter() {
  const session = await api("session");
  myName = session.name;
  if (!session.world) return showWorlds(false);
  [island, events] = await Promise.all([api("island"), api("events")]);
  moreEvents = events.length === 120;
  $("gate").hidden = true;
  $("village").hidden = false;
  try {
    scene = createScene($("view"), $("labels"), island, { onPick: pick, onAuto: (on) => $("auto").setAttribute("aria-pressed", String(on)), load: loadLand });
    play = createPlay({ scene, island, state: () => state, redraw, showTab: open });
  } catch (e) {
    console.error(e);
    $("stage").append(h("p", { className: "error" }, "The 3D view needs WebGL, which this browser has turned off. The panel still works."));
  }
  const stream = new EventSource("/api/stream");
  let dropped = false;
  stream.onmessage = (e) => onMessage(JSON.parse(e.data));
  stream.onopen = async () => { if (dropped) { dropped = false; events = await api("events"); redraw(["story"]); } };
  stream.onerror = () => { dropped = true; $("status").textContent = "Lost contact with the island. Trying again…"; };
}
$("overview").addEventListener("click", () => scene?.overview());
$("auto").addEventListener("click", () => scene?.auto($("auto").getAttribute("aria-pressed") !== "true"));
async function join(key) {
  await api("join", { key });
  history.replaceState(null, "", "/");
  await enter();
}
$("join").addEventListener("submit", async (e) => {
  e.preventDefault();
  const given = $("key").value.trim();
  try { await join(given.includes("#key=") ? decodeURIComponent(given.split("#key=")[1]) : given); } catch (x) { $("join-error").textContent = x.message; }
});
const fromLink = new URLSearchParams(location.hash.slice(1)).get("key");
(fromLink ? join(fromLink) : enter()).catch((e) => {
  $("gate").hidden = false;
  if (fromLink || e.status !== 401) $("join-error").textContent = e.message;
});
