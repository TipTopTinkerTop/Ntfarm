import type { Village } from "../world.ts";
import type { Think } from "./types.ts";

/** Small designs for the demo, placed at a corner of the yard. */
const DESIGNS: { name: string; at: (x: number, z: number) => string }[] = [
  { name: "Night light", at: (x, z) => `stone ${x},0,${z} ${x + 2},0,${z}; daylight ${x},1,${z}; not east ${x + 1},1,${z}; lamp ${x + 2},1,${z}` },
  { name: "Little house", at: (x, z) => `wood ${x},0,${z} ${x + 4},0,${z + 4}; wood walls ${x},1,${z} ${x + 4},3,${z + 4}; remove ${x + 2},1,${z + 4} ${x + 2},2,${z + 4}; brick ${x},4,${z} ${x + 4},4,${z + 4}; brick ${x + 1},5,${z + 1} ${x + 3},5,${z + 3}; glass ${x},2,${z + 2}; glass ${x + 4},2,${z + 2}` },
  { name: "Harvest machine", at: (x, z) => `daylight ${x},0,${z}; wire ${x + 1},0,${z}; harvester ${x + 2},0,${z}; chest ${x + 3},0,${z}` },
  { name: "Heartbeat", at: (x, z) => `not east ${x},0,${z}; wire ${x + 1},0,${z} ${x + 1},0,${z + 1}; delay west 4 ${x},0,${z + 1}; wire ${x - 1},0,${z} ${x - 1},0,${z + 1}; lamp red ${x + 1},1,${z}` },
];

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
    const foodHere = village.foodValue(village.place(v.place).resource ?? "") > 0;
    let o = pick(options);
    const dark = village.config.danger && village.isNight, foe = can("attack")?.targets.find((t) => /\d$/.test(t));
    const armed = ["club", "spear", "bow", "axe"].some((k) => v.inventory[k]);
    if (v.health < 60 && can("heal")) o = { ...can("heal")!, targets: [v.name] };
    else if (dark && foe && armed && v.health > 45) o = { ...can("attack")!, targets: [foe] };
    else if (dark && can("shelter")) o = can("shelter")!;
    else if (dark && foe) o = armed ? { ...can("attack")!, targets: [foe] } : can("go")!;
    else if (can("raise_child") && !hungry && random() < 0.4) o = can("raise_child")!;
    else if (can("craft") && random() < 0.5) o = can("craft")!;
    else if (hungry && can("eat")) o = can("eat")!;
    else if (hungry && foodHere && can("gather")) o = can("gather")!;
    else if (v.energy < 20 || (hungry && !can("go"))) o = can("rest")!;
    else if (hungry) o = { action: "go", hint: "", targets: village.island.places.filter((p) => village.foodValue(p.resource ?? "")).map((p) => p.name) };
    else if (random() < 0.8) o = (random() < 0.7 ? can(random() < 0.5 ? "place_blocks" : "build", "answer_bottle", "build", "publish") : undefined) ?? (random() < 0.5 ? can("gather") : undefined) ?? can("go")!;
    const texts: Record<string, string> = {
      build: pick(["The Long Table", "Lantern House", "First Light", "The Meeting Stone"]),
      answer_bottle: "Your bottle arrived with the morning tide. It is calm here today. Tell us what the sea looks like where you are.",
      publish: `Notes from the ${village.place(v.place).name}: the weather held, the fish were quick, and somebody left shells on the well.`,
      write_letter: "I could use a second pair of hands tomorrow. Meet me by the pier?",
      propose_custom: pick(["Whoever lights the fire tells the first story.", "No one eats alone on the first day.", "Bottles are answered before supper."]),
      look_up: "Tide",
      raise_child: pick(["Ember", "Fern", "Tove", "Birch", "Nell", "Odd", "Runa", "Sol", "Liv", "Ask", "Pip", "Rowan", "Hazel", "Finn"]),
      give: v.inventory.wood ? "wood" : Object.keys(v.inventory)[0] ?? "",
    };
    const design = pick(DESIGNS), corner = () => 1 + 6 * Math.floor(random() * 2);
    texts.place_blocks = design.at(corner(), corner());
    return result({
      thought: `I could ${o.action.replace("_", " ")}${o.targets.length ? "" : " now"}.`,
      say: random() < 0.5 ? pick(["Good to see you here.", "Did you hear the radio last night?", "I have been thinking about what we should build next.", "The tide is turning."]) : "",
      action: o.action,
      target: o.action === "place_blocks" ? design.name : o.action === "publish" ? pick(["Island Notes", "The Tide Table"]) : o.targets.length ? pick(o.targets) : "",
      text: texts[o.action] ?? "",
    });
  };
}
const result = (x: unknown) => ({ text: JSON.stringify(x), input: 0, output: 0 });
