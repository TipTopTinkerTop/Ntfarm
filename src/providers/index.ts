import type { ProviderConfig, VillagerConfig } from "../config.ts";
import type { Village } from "../world.ts";
import { anthropic, listAnthropic } from "./anthropic.ts";
import { gemini, listGemini } from "./gemini.ts";
import { listOpenaiCompatible, openaiCompatible } from "./openai.ts";
import { scripted } from "./scripted.ts";
import type { ListModels, MakeThink, Think } from "./types.ts";

export { Declined, Unreachable, type Think } from "./types.ts";

/** To support another kind of API, add a file next to these and a line here. */
const KINDS: Record<Exclude<ProviderConfig["type"], "scripted">, { think: MakeThink; list: ListModels }> = {
  anthropic: { think: anthropic, list: listAnthropic },
  gemini: { think: gemini, list: listGemini },
  "openai-compatible": { think: openaiCompatible, list: listOpenaiCompatible },
};

export function makeThink(provider: ProviderConfig, villager: VillagerConfig, village: Village, id: string): Think {
  return provider.type === "scripted" ? scripted(village, id) : KINDS[provider.type].think(provider, villager);
}
export function listModels(provider: ProviderConfig): Promise<string[]> {
  return provider.type === "scripted" ? Promise.resolve([]) : KINDS[provider.type].list(provider);
}

/** Sends one tiny question, to learn whether a model works before a world depends on it. */
export async function tryModel(provider: ProviderConfig, villager: VillagerConfig) {
  if (provider.type === "scripted") return { input: 0, output: 0 };
  const schema = { type: "object", properties: { greeting: { type: "string" } }, required: ["greeting"], additionalProperties: false };
  const r = await KINDS[provider.type].think(provider, villager)({ system: "You answer in one word.", prompt: "Say hello.", schemaName: "greeting", schema });
  if (!r.text.includes("{")) throw new Error("the model did not answer in the format the village needs");
  return { input: r.input, output: r.output };
}
