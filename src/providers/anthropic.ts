import Anthropic from "@anthropic-ai/sdk";
import type { ProviderConfig } from "../config.ts";
import { Declined, Unreachable, type ListModels, type MakeThink } from "./types.ts";

const connect = (provider: ProviderConfig) => new Anthropic({
  ...(provider.apiKeyEnv && process.env[provider.apiKeyEnv] ? { apiKey: process.env[provider.apiKeyEnv] } : {}),
  ...(provider.baseUrl ? { baseURL: provider.baseUrl } : {}),
  timeout: (provider.timeoutSeconds ?? 120) * 1000,
});

export const anthropic: MakeThink = (provider, villager) => {
  const client = connect(provider);
  return async (req) => {
    // No `fallbacks` here on purpose: another model answering in this
    // villager's name would spoil the comparison between models.
    const res = await client.messages.create({
      model: villager.model,
      max_tokens: villager.maxOutputTokens ?? 8000,
      system: req.system,
      messages: [{ role: "user", content: req.prompt }],
      output_config: {
        format: { type: "json_schema", schema: req.schema },
        ...(villager.effort ? { effort: villager.effort } : {}),
      },
    });
    if (res.stop_reason === "refusal") throw new Declined("the model declined");
    if (res.stop_reason !== "end_turn") throw new Error(`no usable answer (${res.stop_reason})`);
    const text = res.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
    const u = res.usage;
    return { text, input: u.input_tokens + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0), output: u.output_tokens };
  };
};

export const listAnthropic: ListModels = async (provider) => {
  const ids: string[] = [];
  try {
    for await (const m of connect(provider).models.list({}, { timeout: 6000, maxRetries: 0 })) ids.push(m.id);
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) throw new Unreachable("the key was refused");
    if (e instanceof Anthropic.APIConnectionError) throw new Unreachable("the Claude API cannot be reached");
    throw e;
  }
  return ids;
};
