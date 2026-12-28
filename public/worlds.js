import { api, h, swatch, when } from "/ui.js";

const PROVIDER_NAMES = { anthropic: "Claude", openai: "OpenAI", gemini: "Gemini", private: "Your own server", scripted: "Scripted (no AI)" };
const nameOf = (p) => PROVIDER_NAMES[p] ?? p;
const cost = (p) => (p ? `, $${p.input} in / $${p.output} out` : "");
/** Runs something that may fail, showing why next to the button and blocking double clicks. */
async function attempt(button, error, work) {
  error.textContent = "";
  button.disabled = true;
  try { await work(); } catch (e) { error.textContent = e.message; } finally { button.disabled = false; }
}
const reopen = () => location.reload();

/**
 * Picks a model: those the providers offer, or any other by name.
 * `value` is changed in place: { provider, model, price? }.
 */
export function modelPicker(providers, value, label) {
  const box = h("div", { className: "pick tight" });
  const ready = providers.filter((p) => !p.reason);
  const LONG = 30; // longer lists are searched by typing instead of scrolled
  let other = false;
  const draw = () => {
    const options = [];
    const groups = ready.map((p) => {
      const models = [...p.models, ...(p.more.length <= LONG ? p.more.map((model) => ({ model, price: null })) : [])];
      const add = (text, pick, selected) => { options.push(pick); return h("option", { value: options.length - 1, selected }, text); };
      return h("optgroup", { label: nameOf(p.provider) },
        models.map((m) => add(`${m.model}${cost(m.price)}`, { provider: p.provider, model: m.model }, !other && value.provider === p.provider && value.model === m.model)),
        p.provider !== "scripted" && add("Type another model name…", { provider: p.provider, other: true }, other && value.provider === p.provider));
    });
    const select = h("select", { ariaLabel: label, onchange: () => {
      const pick = options[select.value];
      other = !!pick.other;
      Object.assign(value, { provider: pick.provider, model: pick.model ?? "", price: undefined });
      draw();
      box.querySelector(other ? "input" : "select").focus();
    } }, groups);
    box.replaceChildren(select);
    if (!other) return;
    const p = ready.find((x) => x.provider === value.provider);
    const listId = `models-${p.provider}`;
    const price = (key, text) => h("label", {}, text, h("input", { type: "number", min: 0, step: "any", value: value.price?.[key] ?? "", oninput: (e) => { value.price = { ...value.price, [key]: e.target.value === "" ? undefined : Number(e.target.value) }; } }));
    box.append(h("div", { className: "other" },
      h("label", {}, "Model name", h("input", { required: true, value: value.model, "list": listId, oninput: (e) => { value.model = e.target.value.trim(); } })),
      p.paid && price("input", "$ in per 1M"), p.paid && price("output", "$ out per 1M")),
      h("datalist", { id: listId }, [...p.models, ...p.more.map((model) => ({ model }))].map((m) => h("option", { value: m.model }))),
      p.paid ? h("p", { className: "soft small" }, "Prices are on the provider's website. Without them, this model does not count toward your daily dollar limit, only the token limit.") : "");
  };
  draw();
  return box;
}
export const choice = ({ provider, model, price }) => ({ provider, model, ...(price?.input >= 0 && price?.output >= 0 ? { price } : {}) });

const BUILDING = [
  ["both", "Ready-made buildings and blocks", "Villagers can raise a hut or a tower in one step, and design their own things from blocks and electricity."],
  ["blocks", "Blocks only", "Everything they build is their own design. Hardest for small models."],
  ["buildings", "Ready-made buildings only", "Huts, gardens, towers and so on, without blocks or electricity. Uses the fewest tokens."],
];
/** Chooses what villagers can build. `value.building` is changed in place. */
const buildingPicker = (value) => h("fieldset", { className: "options" }, h("legend", {}, "What they can build"), BUILDING.map(([k, title, about]) =>
  h("label", {}, h("input", { type: "radio", name: "building", checked: value.building === k, onchange: () => { value.building = k; } }), h("span", {}, title, h("span", { className: "soft small" }, about)))));

export const PLANNING = [
  ["day", "A whole day at a time", "Each morning they plan the day, and change the plan when something happens. The fewest AI calls."],
  ["short", "A few steps at a time", "They think again after three or four steps, so they adapt more. About twice as many AI calls."],
];
/** Chooses how far ahead villagers plan. `value.planning` is changed in place. */
const planningPicker = (value) => h("fieldset", { className: "options" }, h("legend", {}, "How they plan"), PLANNING.map(([k, title, about]) =>
  h("label", {}, h("input", { type: "radio", name: "planning", checked: value.planning === k, onchange: () => { value.planning = k; } }), h("span", {}, title, h("span", { className: "soft small" }, about)))));

/** Chooses how dangerous the nights are. `value` is changed in place. */
function nightPicker(value) {
  const fights = h("fieldset", {}, h("label", {}, h("input", { type: "checkbox", checked: value.fighting, onchange: (e) => { value.fighting = e.target.checked; } }), h("span", {}, "Villagers can attack each other", h("span", { className: "soft small" }, "Some models may refuse to take part."))));
  const show = () => { fights.hidden = !value.danger; };
  show();
  return h("fieldset", { className: "options" }, h("legend", {}, "Nights"), [
    [false, "Peaceful", "Nobody can be hurt. The night is only for looking back on the day."],
    [true, "Dangerous", "Wolves, boars and zombies roam after dark. Villagers can make weapons, armor and clothing, die for good, and raise children. They have more to think about, so it costs more."],
  ].map(([k, title, about]) => h("label", {}, h("input", { type: "radio", name: "nights", checked: value.danger === k, onchange: () => { value.danger = k; show(); } }), h("span", {}, title, h("span", { className: "soft small" }, about)))), fights);
}

function providerNotes(providers) {
  const missing = providers.filter((p) => p.reason);
  return missing.length > 0 && h("p", { className: "soft small" }, `Not available: ${missing.map((p) => `${nameOf(p.provider)} (${p.reason})`).join(", ")}. Keys go in the .env file; restart after adding one.`);
}

/** Asks each chosen model one tiny question. */
function checker(getChoices) {
  const out = h("ul", { className: "plain", role: "status" });
  const error = h("p", { className: "error", role: "alert" });
  const button = h("button", { type: "button", className: "plain", onclick: () => attempt(button, error, async () => {
    out.replaceChildren(h("li", { className: "soft" }, "Asking each model to say hello. Models on your own server may need a minute to load."));
    try {
      const unique = [...new Map(getChoices().filter((c) => c.model).map((c) => [`${c.provider} ${c.model}`, c])).values()];
      const results = await api("worlds/check", { models: unique });
      out.replaceChildren(...results.map((r) => h("li", { className: r.ok ? "good" : "error" }, `${r.model}: ${r.ok ? "works" : r.message}`)));
    } catch (e) { out.replaceChildren(); throw e; }
  }) }, "Check the models");
  return { button, out: h("div", {}, out, error) };
}

export async function drawWorlds(root, goBack) {
  const page = (...children) => { root.replaceChildren(h("div", { className: "stack" }, ...children)); root.querySelector("h1").tabIndex = -1; };
  const show = (view) => Promise.resolve(view()).then(() => { scrollTo(0, 0); root.querySelector("h1")?.focus(); }).catch((e) => page(h("h1", {}, "Worlds"), h("p", { className: "error" }, e.message)));

  async function listView() {
    const worlds = await api("worlds");
    if (!worlds.length) return newView(true);
    page(
      h("div", { className: "row between" }, h("h1", {}, "Worlds"), h("div", { className: "row" }, goBack && h("button", { className: "plain", onclick: goBack }, "Back to the island"), h("button", { className: "main", onclick: () => show(newView) }, "New world"))),
      h("p", { className: "soft" }, "Every world saves itself as it goes. Only the open one runs; opening another pauses it where it is."),
      h("div", {}, worlds.map(worldView)));
  }
  function worldView(w) {
    const error = h("p", { className: "error", role: "alert" });
    const actions = h("div", { className: "row" });
    const title = h("h2", {}, w.name);
    const box = h("section", { className: "world" }, title,
      h("p", { className: "soft" }, `Day ${w.day}. ${w.old ? "Made for the old, smaller island, so it can no longer be opened" : w.ended ? "Everyone has died; the story is over" : w.open ? (w.running ? "Open and running" : "Open, not running right now") : "Resting"}. Last active ${when(w.played)}.${w.copiedFrom ? ` Copied from ${w.copiedFrom.name} on day ${w.copiedFrom.day}.` : ""}${w.danger ? ` Dangerous nights${w.fighting ? ", and villagers can fight each other" : ""}.` : ""}`),
      h("ul", { className: "cast" }, w.villagers.map((v) => h("li", {}, swatch(v.color), ` ${v.name} `, h("span", { className: "soft" }, v.model)))), actions, error);
    const act = (path, then) => (e) => attempt(e.target, error, async () => { await api(`worlds/${path}`, { id: w.id }); then(); });
    const normal = () => actions.replaceChildren(...(w.old ? [h("button", { className: "link danger", onclick: confirm }, "Delete")] : [
      w.open ? goBack && h("button", { className: "plain", onclick: goBack }, "Go there") : h("button", { className: "plain", onclick: act("open", reopen) }, "Open"),
      h("button", { className: "plain", onclick: () => show(() => copyView(w)) }, "Save a copy"),
      h("button", { className: "link", onclick: rename }, "Rename"),
      h("button", { className: "link danger", onclick: confirm }, "Delete")]).filter(Boolean));
    const confirm = () => {
      const no = h("button", { className: "plain", onclick: normal }, "Keep it");
      actions.replaceChildren(h("span", {}, `Delete ${w.name} and everything that happened in it? This cannot be undone.`), h("button", { className: "plain danger", onclick: act("remove", w.open ? reopen : () => show(listView)) }, "Delete forever"), no);
      no.focus();
    };
    const rename = () => {
      const input = h("input", { value: w.name, maxLength: 40, required: true, ariaLabel: "New name" });
      const save = h("button", { className: "main" }, "Save name");
      actions.replaceChildren(h("form", { className: "row", onsubmit: (e) => { e.preventDefault(); void attempt(save, error, async () => { await api("worlds/rename", { id: w.id, name: input.value }); w.name = title.textContent = input.value.trim(); normal(); }); } }, h("div", {}, input), save, h("button", { type: "button", className: "link", onclick: normal }, "Cancel")));
      input.select();
    };
    normal();
    return box;
  }

  async function newView(first = false) {
    page(h("h1", {}, first === true ? "Create your first world" : "New world"), h("p", { className: "soft" }, "Looking for models…"));
    const { providers, lineup, rules } = await api("models");
    const available = providers.filter((p) => !p.reason).flatMap((p) => [...p.models.map((m) => m.model), ...p.more].map((model) => ({ provider: p.provider, model })));
    if (!available.length) {
      return page(h("h1", {}, "No AI models yet"), h("p", {}, "The villagers need at least one model to think with. Add a key to the .env file and restart, or start your own model server."), providerNotes(providers),
        h("div", { className: "row" }, h("button", { className: "main", onclick: () => show(() => newView(first)) }, "Look again"), !first && h("button", { className: "plain", onclick: () => show(listView) }, "Back")));
    }
    // Suggested models that are not available are replaced by ones that are.
    let next = 0;
    const cast = lineup.map((v) => ({ name: v.name, color: v.color, ...(available.find((a) => a.provider === v.provider && a.model === v.model) ?? available[next++ % available.length]) }));
    const rows = h("div");
    const drawRows = () => rows.replaceChildren(...cast.map((v, i) => h("div", { className: "member" },
      h("input", { type: "color", value: v.color, ariaLabel: `Color of villager ${i + 1}`, oninput: (e) => { v.color = e.target.value; } }),
      h("input", { value: v.name, maxLength: 20, required: true, placeholder: "Name", ariaLabel: `Name of villager ${i + 1}`, oninput: (e) => { v.name = e.target.value; } }),
      modelPicker(providers, v, `Model for villager ${i + 1}`),
      h("button", { type: "button", className: "link", disabled: cast.length <= 2, ariaLabel: `Remove villager ${i + 1}`, onclick: () => { cast.splice(i, 1); drawRows(); } }, "Remove"))),
      h("div", {}, h("button", { type: "button", className: "plain", disabled: cast.length >= 12, onclick: () => {
        const hue = (cast.length * 137) % 360, part = (n) => { const k = (n + hue / 30) % 12; return Math.round(255 * (0.5 - 0.27 * Math.max(-1, Math.min(k - 3, 9 - k, 1)))).toString(16).padStart(2, "0"); };
        cast.push({ name: "", color: `#${part(0)}${part(8)}${part(4)}`, ...available[next++ % available.length] });
        drawRows();
        [...rows.querySelectorAll(".member")].at(-1).querySelector("input:not([type])").focus();
      } }, "Add a villager")));
    drawRows();
    const name = h("input", { id: "world-name", maxLength: 40, required: true, placeholder: "Holm" });
    const error = h("p", { className: "error", role: "alert" });
    const create = h("button", { className: "main" }, "Create world");
    const check = checker(() => cast.map(choice));
    page(h("h1", {}, first === true ? "Create your first world" : "New world"),
      h("form", { className: "stack", onsubmit: (e) => { e.preventDefault(); void attempt(create, error, async () => { await api("worlds", { name: name.value, villagers: cast.map((v) => ({ name: v.name, color: v.color, ...choice(v) })), ...rules }); reopen(); }); } },
        h("div", { className: "tight" }, h("label", { htmlFor: "world-name" }, "Name of the island"), name),
        h("fieldset", { className: "lineup" }, h("legend", {}, "Villagers and their models"), h("p", { className: "soft" }, "You can change someone's model later, too. Compare keeps the numbers for each model apart. Prices are per million tokens."), providerNotes(providers), rows),
        planningPicker(rules), buildingPicker(rules), nightPicker(rules),
        h("div", { className: "row" }, create, check.button, first !== true && h("button", { type: "button", className: "link", onclick: () => show(listView) }, "Cancel")), error, check.out,
        h("p", { className: "soft small" }, "The new world opens paused, so the villagers do nothing until you press Start. Checking a paid model uses a few tokens.")));
    name.focus();
  }

  async function copyView(w) {
    page(h("h1", {}, `Copy ${w.name}`), h("p", { className: "soft" }, "Looking for models…"));
    const { providers } = await api("models");
    const usable = providers.some((p) => !p.reason && (p.models.length || p.more.length));
    const swaps = new Map(), rules = { building: w.building, danger: w.danger, fighting: w.fighting, planning: w.planning };
    const name = h("input", { id: "copy-name", maxLength: 40, required: true, value: `${w.name}, day ${w.day}`.slice(0, 40) });
    const error = h("p", { className: "error", role: "alert" });
    const save = h("button", { className: "main" }, "Save copy");
    const check = checker(() => [...swaps.values()].map(choice));
    const member = (v) => {
      const row = h("div", { className: "member" });
      const keep = () => { swaps.delete(v.name); row.replaceChildren(swatch(v.color), h("div", {}, v.name), h("div", { className: "pick" }, v.model), usable ? h("button", { type: "button", className: "link", onclick: swap, ariaLabel: `Change model for ${v.name}` }, "Change model") : ""); check.button.hidden = !swaps.size; };
      const swap = () => {
        const p = providers.find((x) => !x.reason && (x.models.length || x.more.length));
        const now = providers.some((x) => x.provider === v.provider && !x.reason && [...x.models.map((m) => m.model), ...x.more].includes(v.model));
        const value = now ? { provider: v.provider, model: v.model } : { provider: p.provider, model: p.models[0]?.model ?? p.more[0] };
        swaps.set(v.name, value);
        row.replaceChildren(swatch(v.color), h("div", {}, v.name), modelPicker(providers, value, `New model for ${v.name}`), h("button", { type: "button", className: "link", onclick: keep }, "Keep model"));
        check.button.hidden = false;
        row.querySelector("select").focus();
      };
      keep();
      return row;
    };
    page(h("h1", {}, `Copy ${w.name}`), h("p", { className: "soft" }, "The copy holds everything up to now: the island, memories, history and paper. From there it goes its own way. Invitations are not copied."),
      h("form", { className: "stack", onsubmit: (e) => { e.preventDefault(); void attempt(save, error, async () => { await api("worlds/copy", { id: w.id, name: name.value, models: [...swaps].map(([villager, v]) => ({ villager, ...choice(v) })), ...rules }); await show(listView); }); } },
        h("div", { className: "tight" }, h("label", { htmlFor: "copy-name" }, "Name of the copy"), name),
        h("fieldset", { className: "lineup" }, h("legend", {}, "Models"), h("p", { className: "soft" }, "Keep them as they are, or let someone carry on with a different mind and the same memories."), w.villagers.map(member)),
        planningPicker(rules), buildingPicker(rules), nightPicker(rules),
        h("div", { className: "row" }, save, check.button, h("button", { type: "button", className: "link", onclick: () => show(listView) }, "Cancel")), error, check.out));
    name.select();
  }
  page(h("h1", {}, "Worlds"), h("p", { className: "soft" }, "Loading…"));
  await show(listView);
}
