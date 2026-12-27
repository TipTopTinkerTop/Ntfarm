import type { ProviderConfig, VillagerConfig } from "../config.ts";
import type { Village } from "../world.ts";
import { anthropic } from "./anthropic.ts";
import { gemini } from "./gemini.ts";
import { openaiCompatible } from "./openai.ts";
import { scripted } from "./scripted.ts";
import type { Think } from "./types.ts";

export { Declined, type Think } from "./types.ts";

/** To support another kind of API, add a file next to these and a line here. */
export function makeThink(provider: ProviderConfig, villager: VillagerConfig, village: Village, id: string): Think {
  switch (provider.type) {
    case "anthropic": return anthropic(provider, villager);
    case "gemini": return gemini(provider, villager);
    case "openai-compatible": return openaiCompatible(provider, villager);
    case "scripted": return scripted(village, id);
  }
}
