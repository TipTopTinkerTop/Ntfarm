import { clamp, listItems, type Move, type Option, type Village, type Villager } from "./world.ts";

/** Tools, and what people fight with and wear. */
export interface Gear {
  slot: "tool" | "weapon" | "armor" | "shield" | "clothes" | "hat" | "medicine";
  needs: Record<string, number>;
  /** On average it breaks after this many uses. */
  uses: number;
  /** For tools: what it helps gather, and how much more of it. */
  helps?: string; more?: number;
  damage?: number; guard?: number; warm?: number; heals?: number;
  /** Share of the harm that still reaches someone who fights from a distance. */
  cover?: number;
}
export type Does = (kind: string, text: string, data?: Record<string, unknown>) => void;
export const a = (word: string) => `${/^[aeiou]/.test(word) ? "an" : "a"} ${word}`;

/** What can be made in this world. Peaceful worlds only have tools. */
export const known = (village: Village) => Object.entries(village.island.gear).filter(([, g]) => g.slot === "tool" || village.config.danger);

/** The best thing someone carries for a slot. */
export function best(village: Village, v: Villager, slot: Gear["slot"], by: "damage" | "guard" | "warm" | "heals" | "more", helps?: string): [string, Gear] | null {
  return known(village).filter(([k, g]) => g.slot === slot && v.inventory[k] && (!helps || g.helps === helps)).sort((x, y) => (y[1][by] ?? 0) - (x[1][by] ?? 0))[0] ?? null;
}
export function wearOut(village: Village, v: Villager, item: [string, Gear] | null) {
  if (!item || village.random() >= 1 / item[1].uses) return;
  village.take(v, item[0], 1);
  village.remember(v, `My ${item[0]} wore out.`);
}

/** A finished workshop close by makes light work of it. */
const easy = (village: Village, v: Villager) => village.nearBuilds(v).some((b) => village.done(b) && b.type && village.island.buildings[b.type]?.free === "craft");
export function options(village: Village, v: Villager): Option[] {
  if (v.energy < 10 && !easy(village, v)) return [];
  const can = known(village).filter(([, g]) => Object.entries(g.needs).every(([m, n]) => (v.inventory[m] ?? 0) >= n)).map(([k]) => k);
  return can.length ? [{ action: "craft", targets: can, hint: "make something to use, wear or give away" }] : [];
}
export function craft(village: Village, v: Villager, option: Option, m: Move, does: Does): string {
  const target = String(m.target ?? "").trim().toLowerCase();
  const k = option.targets.find((x) => x === target) ?? option.targets.find((x) => new RegExp(`\\b${x}\\b`, "i").test(`${target} ${m.text}`));
  if (!k) return `I wanted to make "${target}", but could not.`;
  for (const [need, n] of Object.entries(village.island.gear[k]!.needs)) village.take(v, need, n);
  v.inventory[k] = (v.inventory[k] ?? 0) + 1;
  if (!easy(village, v)) v.energy = clamp(v.energy - 10, 0, 100);
  village.count(v, "crafted");
  village.play("do", v.id, "craft");
  const what = /s$|mail$/.test(k) ? k : a(k);
  does("craft", `made ${what}`);
  return `I made ${what}.`;
}

const gearText = (g: Gear) => [g.helps && `${g.more} more ${g.helps} each time you gather it`, g.damage && `damage ${g.damage}`, g.cover && "you stay at a distance and take half the harm", g.guard && `guards against ${g.guard}`, g.warm && `keeps off ${g.warm} cold`, g.heals && `heals ${g.heals}`].filter(Boolean).join(", ");
export const guide = (village: Village) => `- Things you can craft anywhere: ${known(village).map(([k, g]) => `${k} (${listItems(g.needs)}; ${gearText(g)})`).join(", ")}. You always use the best of what you carry, and everything wears out in time.`;
