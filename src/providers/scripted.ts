import type { Village } from "../world.ts";
import type { Think } from "./types.ts";

/**
 * Stand-in villagers for demo mode and tests. No AI is involved: they pick
 * from what is possible right now, at random, with stock phrases.
 */
export function scripted(village: Village, id: string, random: () => number = Math.random): Think {
  const pick = <T>(xs: T[]): T => xs[Math.floor(random() * xs.length)]!;
  return async (req) => {
    const v = village.villager(id);
    const others = village.state.villagers.filter((o) => o.id !== id);
    if (req.schemaName === "reflection") {
      return result({
        mood: pick(["curious", "content", "restless", "hopeful"]),
        identity: `${v.mind.identity.split(" Lately")[0]} Lately I spend my time around the ${village.place(v.place).name}.`,
        beliefs: [...v.mind.beliefs, pick(["Work goes faster with company.", "The radio brings more questions than answers.", "A shared fire makes a village.", "Bottles deserve a reply."])].filter((x, i, a) => a.indexOf(x) === i).slice(-4),
        goals: [pick(["Finish what we started building", "Learn something from the radio", "Get to know everyone"])],
        relationships: others.map((o) => ({ name: o.name, trust: (v.mind.relationships[o.id]?.trust ?? 0) + Math.floor(random() * 3) - (random() < 0.3 ? 2 : 0), note: "we cross paths often" })),
        memories: v.recent.slice(-4).map((m) => m.text.slice(0, 160)),
        diary: `Day ${village.state.day}. ${v.recent.at(-1)?.text ?? "A quiet day."}`,
      });
    }
    const options = village.options(v).filter((o) => o.action !== "wait");
    const can = (...actions: string[]) => options.find((x) => actions.includes(x.action));
    const hungry = v.fullness < 45;
    const foodHere = !!village.island.resources[village.place(v.place).resource ?? ""]?.food;
    let o = pick(options);
    if (hungry && can("eat")) o = can("eat")!;
    else if (hungry && foodHere && can("gather")) o = can("gather")!;
    else if (v.energy < 20 || (hungry && !can("go"))) o = can("rest")!;
    else if (hungry) o = { action: "go", hint: "", targets: village.island.places.filter((p) => village.island.resources[p.resource ?? ""]?.food).map((p) => p.name) };
    else if (random() < 0.8) o = (random() < 0.7 ? can("answer_bottle", "build", "publish") : undefined) ?? (random() < 0.5 ? can("gather") : undefined) ?? can("go")!;
    const texts: Record<string, string> = {
      build: pick(["The Long Table", "Lantern House", "First Light", "The Meeting Stone"]),
      answer_bottle: "Your bottle arrived with the morning tide. It is calm here today. Tell us what the sea looks like where you are.",
      publish: `Notes from the ${village.place(v.place).name}: the weather held, the fish were quick, and somebody left shells on the well.`,
      write_letter: "I could use a second pair of hands tomorrow. Meet me by the pier?",
      propose_custom: pick(["Whoever lights the fire tells the first story.", "No one eats alone on the first day.", "Bottles are answered before supper."]),
      look_up: "Tide",
      give: v.inventory.wood ? "wood" : Object.keys(v.inventory)[0] ?? "",
    };
    return result({
      thought: `I could ${o.action.replace("_", " ")}${o.targets.length ? "" : " now"}.`,
      say: random() < 0.5 ? pick(["Good to see you here.", "Did you hear the radio last night?", "I have been thinking about what we should build next.", "The tide is turning."]) : "",
      action: o.action,
      target: o.action === "publish" ? pick(["Island Notes", "The Tide Table"]) : o.targets.length ? pick(o.targets) : "",
      text: texts[o.action] ?? "",
    });
  };
}
const result = (x: unknown) => ({ text: JSON.stringify(x), input: 0, output: 0 });
