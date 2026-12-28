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
 * Stand-in villagers for demo mode and tests. No AI is involved: they plan by simple
 * rules about what the village needs, with a bit of chance and stock phrases.
 */
export function scripted(village: Village, id: string, random: () => number = Math.random): Think {
  const pick = <T>(xs: T[]): T => xs[Math.floor(random() * xs.length)]!;
  return async (req) => {
    const v = village.villager(id), { island, state, config } = village;
    const others = state.villagers.filter((o) => o.id !== id), brave = () => ["club", "spear", "bow", "axe", "sword"].some((k) => v.inventory[k]) && v.health > 45;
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
    const say = (xs: string[], often = 1) => (random() < often ? pick(xs) : "");
    if (req.schemaName === "reaction") {
      const guest = req.prompt.includes("a real person from outside who is visiting the island, stands near you");
      return result({
        thought: guest ? "Someone from outside is talking to me." : "I should think about that for a moment.", keep_plan: true, goal: "", steps: [], if_attacked: brave() ? "fight" : "shelter",
        say: guest ? pick(["Good to have you here. We could use another pair of hands.", "I was just thinking about that myself.", "Ask me again when the tide turns.", "Come and see what we are building."]) : say(["I heard you. Let me finish this first.", "That is a good thought.", "Meet me by the well tonight?"], 0.7),
      });
    }
    const { steps: most } = island.planning[config.planning], steps: { action: string; target: string; text: string }[] = [], add = (action: string, target = "", text = "") => { steps.push({ action, target, text }); };
    const has = (k: string) => v.inventory[k] ?? 0, near = village.near(v).filter((o) => o !== v && !o.human), home = state.builds.find((b) => b.id === v.home);
    const huts = state.builds.filter((b) => village.done(b) && b.type === "hut"), beds = huts.length * 3, open = state.builds.find((b) => !village.done(b));
    // Whoever is hungry eats first, and everyone brings something for later.
    const food = Object.keys(v.inventory).find((k) => village.foodValue(k));
    if (v.fullness < 60 && food) add("eat", food);
    if (v.fullness < 60 && !food || random() < 0.4) { const f = pick(["fruit", "fish"]); add("gather", f); const meal = f === "fish" ? "fillet" : "pie", hot = !!home && random() < 0.6; if (hot) add("cook", meal); add("eat", hot ? meal : f); }
    if (v.energy < 30) add("rest");
    if (config.danger && v.health < 60 && has("bandage")) add("heal", v.name);
    if (near.length && random() < 0.5) add("talk", pick(near).name, pick(["Good to see you here.", "Did you hear the radio last night?", "I have been thinking about what we should build next.", "Will you help me carry some wood?"]));
    if (!home) { const free = huts.find((b) => state.villagers.filter((o) => o.home === b.id).length < 3); if (free) add("claim_home", free.name); }
    const tool = config.danger && !brave() ? "club" : has("hatchet") ? null : "hatchet";
    if (tool && random() < 0.6) { if (has("wood") < 2) add("gather", "wood"); if (tool === "hatchet" && has("stone") < 2) add("gather", "stone"); add("craft", tool); }
    // What the village needs next: huts until everyone has a bed, then a bit of everything.
    const type = beds < state.villagers.length ? "hut" : pick(Object.keys(island.buildings).filter((k) => k !== "boat")), needs = open?.missing ?? island.buildings[type]!.needs;
    if (config.building !== "blocks" && (open || random() < 0.7)) {
      for (const [k, n] of Object.entries(needs).slice(0, 3)) if (has(k) < Math.min(n, 4) && random() < 0.8) add("gather", k);
      add("build", open?.name ?? type, open ? "" : pick(["The Long Table", "Lantern House", "First Light", "The Meeting Stone", "Driftwood", "Heather", "Little Harbour", "The Kettle"]));
    }
    if (village.hasBlocks && random() < 0.35) { const design = pick(Object.keys(DESIGNS)); add("gather", "wood"); add("gather", "stone"); add("place_blocks", `${v.name}'s ${design.toLowerCase()}`, DESIGNS[design]!); }
    if (village.hasBlocks && state.builds.some((b) => Object.keys(b.store).length) && random() < 0.4) add("take_from_chest", pick(state.builds.filter((b) => Object.keys(b.store).length).flatMap((b) => Object.keys(b.store))), "3");
    const bottle = /^(\d+): from /m.exec(req.prompt)?.[1];
    if (/bottle.* on the beach/.test(req.prompt) && random() < 0.5) add("go", "The Beach");
    if (bottle) add("answer_bottle", bottle, "Your bottle arrived with the morning tide. It is calm here today. Tell us what the sea looks like where you are.");
    if (random() < 0.15) { add("read_news"); add("publish", pick(["Island Notes", "The Tide Table"]), `Notes from the ${village.place(v.place).name}: the weather held, the fish were quick, and somebody left shells on the well.`); }
    if (random() < 0.2) add("write_letter", pick(others)?.name ?? "", "I could use a second pair of hands tomorrow. Meet me by the pier?");
    if (random() < 0.12) add("propose_custom", "", pick(["Whoever lights the fire tells the first story.", "No one eats alone on the first day.", "Bottles are answered before supper.", "Plant what you pick."]));
    const vote = state.customs.find((c) => c.status === "proposed" && !c.supporters.includes(id) && !c.opponents.includes(id));
    if (vote && random() < 0.5) add(random() < 0.8 ? "support_custom" : "oppose_custom", String(vote.id));
    if (config.danger && !v.child && near.length && random() < 0.4) add("raise_child", state.families.map((f) => f.parents).find((p) => p[1] === id)?.map((p) => village.nameOf(p))[0] ?? pick(near).name, pick(["Ember", "Fern", "Tove", "Birch", "Nell", "Odd", "Runa", "Sol", "Liv", "Ask", "Pip", "Rowan", "Hazel", "Finn"]));
    if (near.length && food && random() < 0.2) add("give", pick(near).name, `1 ${food}`);
    if (!steps.length) add("gather", pick(["wood", "stone", "clay", "fruit", "fish"]));
    if (steps.length < most) add(config.danger && !v.child ? "shelter" : home ? "go" : "wait", home && (!config.danger || v.child) ? home.name : "");
    return result({ thought: `First I will ${steps[0]!.action.replaceAll("_", " ")}.`, say: say(["Good morning.", "The tide is turning.", "Busy day ahead."], 0.2), goal: open ? `Finish "${open.name}"` : pick(["A bit of everything", "Make this place a home", "See what the day brings"]), steps: steps.slice(0, most), if_attacked: brave() ? "fight" : "shelter" });
  };
}
const result = (x: unknown) => ({ text: JSON.stringify(x), input: 0, output: 0 });
