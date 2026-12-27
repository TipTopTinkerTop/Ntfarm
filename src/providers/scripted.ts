import type { Village } from "../world.ts";
import type { Think } from "./types.ts";

/** Small designs for the demo. */
const DESIGNS: Record<string, string> = {
  "Night light": "stone 0,0,0 2,0,0; daylight 0,1,0; not east 1,1,0; lamp 2,1,0",
  "Blue cabin": "wood 0,0,0 5,0,5; tile #7fa6b8 walls 0,1,0 5,3,5; remove 2,1,5 2,2,5; remove 0,2,2; remove 5,2,2; door 2,1,5 2,2,5; brick 0,4,0 5,4,5; brick 1,5,1 4,5,4; glass 0,2,2; glass 5,2,2; bed blue 1,1,1; torch 4,3,1",
  "Harvest machine": "daylight 0,0,0; wire 1,0,0; harvester 2,0,0; chest 3,0,0",
  "Heartbeat": "not east 1,0,0; wire 2,0,0 2,0,1; delay west 4 1,0,1; wire 0,0,0 0,0,1; lamp red 2,1,0",
};

/**
 * Stand-in villagers for demo mode and tests. No AI is involved: they follow simple
 * rules about what is possible right now, with a bit of chance and stock phrases.
 */
export function scripted(village: Village, id: string, random: () => number = Math.random): Think {
  const pick = <T>(xs: T[]): T => xs[Math.floor(random() * xs.length)]!;
  return async (req) => {
    const v = village.villager(id), { island, state, config } = village;
    const others = state.villagers.filter((o) => o.id !== id);
    if (req.schemaName === "reflection") {
      return result({
        mood: pick(["curious", "content", "restless", "hopeful"]),
        identity: `${v.mind.identity.split(" Lately")[0]} Lately I spend my time around the ${village.place(v.place).name}.`,
        beliefs: [...v.mind.beliefs, pick(["Work goes faster with company.", "The radio brings more questions than answers.", "A shared fire makes a village.", "Bottles deserve a reply."])].filter((x, i, a) => a.indexOf(x) === i).slice(-4),
        goals: [pick(["Finish what we started building", "Learn something from the radio", "Get to know everyone"])],
        relationships: others.map((o) => ({ name: o.name, trust: (v.mind.relationships[o.id]?.trust ?? 0) + Math.floor(random() * 3) - (random() < 0.3 ? 2 : 0), note: "we cross paths often" })),
        memories: v.recent.slice(-4).map((m) => m.text.slice(0, 160)),
        diary: `Day ${state.day}. ${v.recent.at(-1)?.text ?? "A quiet day."}`,
      });
    }
    if (req.schemaName === "reply") return result({ thought: "Someone from outside is talking to me.", say: pick(["Good to have you here. We could use another pair of hands.", "I was just thinking about that myself.", "Ask me again when the tide turns.", "Come and see what we are building."]) });
    const options = village.options(v), can = (action: string) => options.find((x) => x.action === action);
    const placesFor = (res: string) => island.places.filter((p) => p.resource === res).sort((a, b) => Math.hypot(a.x - v.x, a.z - v.z) - Math.hypot(b.x - v.x, b.z - v.z)).slice(0, 2).map((p) => p.name);
    /** Gathers something here, or walks to where it can be found. */
    const get = (res: string) => (can("gather")?.targets.includes(res) ? { action: "gather", target: res } : can("gather") || v.energy >= 10 ? { action: "go", target: pick(placesFor(res)) } : { action: "rest", target: "" });
    const open = state.builds.filter((b) => !village.done(b)), beds = state.builds.filter((b) => village.done(b) && b.type === "hut").length * 3;
    // What the village needs next: huts until everyone has a bed, then a bit of everything.
    const plan = open[0]?.missing ?? (beds < state.villagers.length ? island.buildings.hut!.needs : null);
    const lacks = Object.entries(plan ?? {}).filter(([k, n]) => (v.inventory[k] ?? 0) < Math.min(n, 6)).map(([k]) => k);
    const armed = ["club", "spear", "bow", "axe", "sword"].some((k) => v.inventory[k]);
    const dark = config.danger && (village.isNight || state.round >= config.pace.roundsPerDay - 1);
    const foe = can("attack")?.targets.find((t) => /\d$/.test(t));
    let o: { action: string; target: string } | null = null;
    const use = (action: string, targets = can(action)?.targets ?? []) => (can(action) ? { action, target: targets.length ? pick(targets) : "" } : null);
    if (config.danger && v.health < 60) o = use("heal", [v.name]);
    if (dark) o ??= foe && armed && v.health > 45 ? use("attack", [foe]) : use("shelter") ?? (v.home !== undefined ? use("go", [state.builds.find((b) => b.id === v.home)!.name]) : beds ? use("go", [state.builds.find((b) => b.type === "hut" && village.done(b))!.name]) : null);
    if (v.fullness < 45) o ??= (random() < 0.8 ? use("cook") : null) ?? use("eat") ?? (can("gather")?.targets.some((t) => island.resources[t]!.food) ? use("gather", can("gather")!.targets.filter((t) => island.resources[t]!.food)) : get(pick(["fruit", "fish"])));
    if (v.energy < 20) o ??= use("rest");
    if (!o && v.home === undefined) o = use("claim_home");
    if (!o && random() < 0.4) o = use("raise_child");
    if (!o && random() < 0.12) o = use("answer_bottle") ?? use("publish");
    if (!o && random() < 0.5) o = can("craft") && !(config.danger ? armed : v.inventory.hatchet) ? use("craft", can("craft")!.targets.filter((t) => config.danger ? ["club", "spear", "bow", "sword"].includes(t) : t === "hatchet").concat(can("craft")!.targets).slice(0, 1)) : random() < 0.3 ? use("craft") : null;
    if (!o && can("build") && (open.length ? open.some((b) => can("build")!.targets.includes(b.name)) : !lacks.length || random() < 0.3)) {
      const mine = open.find((b) => can("build")!.targets.includes(b.name));
      o = use("build", mine ? [mine.name] : beds < state.villagers.length && can("build")!.targets.includes("hut") ? ["hut"] : undefined);
    }
    // Carry what is needed to where the work is.
    if (!o && plan && !lacks.length && open.length) o = { action: "go", target: open[0]!.name };
    if (!o && plan && random() < 0.75) o = lacks.length ? get(pick(lacks)) : null;
    if (!o && random() < 0.3 && Object.values(v.inventory).reduce((n, x) => n + x, 0) >= 8) o = use("place_blocks");
    if (!o && random() < 0.5) o = use("gather");
    if (!o) { const some = options.filter((x) => !["wait", "place_blocks", "attack", "shelter", "claim_home"].includes(x.action)); const x = pick(some); o = { action: x.action, target: x.targets.length ? pick(x.targets) : "" }; }
    const design = pick(Object.keys(DESIGNS));
    const texts: Record<string, string> = {
      build: pick(["The Long Table", "Lantern House", "First Light", "The Meeting Stone", "Driftwood", "Heather", "Little Harbour", "The Kettle"]),
      answer_bottle: "Your bottle arrived with the morning tide. It is calm here today. Tell us what the sea looks like where you are.",
      publish: `Notes from the ${village.place(v.place).name}: the weather held, the fish were quick, and somebody left shells on the well.`,
      write_letter: "I could use a second pair of hands tomorrow. Meet me by the pier?",
      propose_custom: pick(["Whoever lights the fire tells the first story.", "No one eats alone on the first day.", "Bottles are answered before supper.", "Plant what you pick."]),
      look_up: "Tide",
      raise_child: pick(["Ember", "Fern", "Tove", "Birch", "Nell", "Odd", "Runa", "Sol", "Liv", "Ask", "Pip", "Rowan", "Hazel", "Finn"]),
      give: v.inventory.wood ? "wood" : Object.keys(v.inventory)[0] ?? "",
      place_blocks: DESIGNS[design]!,
    };
    return result({
      thought: `I could ${o.action.replaceAll("_", " ")}${o.target ? "" : " now"}.`,
      say: random() < 0.4 ? pick(["Good to see you here.", "Did you hear the radio last night?", "I have been thinking about what we should build next.", "The tide is turning."]) : "",
      action: o.action,
      target: o.action === "place_blocks" ? `${v.name}'s ${design.toLowerCase()}` : o.action === "publish" ? pick(["Island Notes", "The Tide Table"]) : o.target,
      text: texts[o.action] ?? "",
    });
  };
}
const result = (x: unknown) => ({ text: JSON.stringify(x), input: 0, output: 0 });
