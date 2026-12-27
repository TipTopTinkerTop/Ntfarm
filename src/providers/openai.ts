import { Declined, getJson, postJson, type ListModels, type MakeThink } from "./types.ts";

/** OpenAI, and anything that speaks its chat format: Ollama, vLLM, LM Studio, llama.cpp, a private gateway. */
export const openaiCompatible: MakeThink = (provider, villager) => async (req) => {
  const key = provider.apiKeyEnv ? process.env[provider.apiKeyEnv] : undefined;
  const useSchema = provider.jsonSchema !== false;
  const body = {
    model: villager.model,
    messages: [
      { role: "system", content: useSchema ? req.system : `${req.system}\n\nAnswer with one JSON object matching this schema, and nothing else:\n${JSON.stringify(req.schema)}` },
      { role: "user", content: req.prompt },
    ],
    [provider.maxTokensParam ?? "max_tokens"]: villager.maxOutputTokens ?? 8000,
    ...(villager.effort ? { reasoning_effort: villager.effort } : {}),
    ...(useSchema ? { response_format: { type: "json_schema", json_schema: { name: req.schemaName, strict: true, schema: req.schema } } } : {}),
  };
  const res = await postJson(`${provider.baseUrl!.replace(/\/$/, "")}/chat/completions`, key ? { authorization: `Bearer ${key}` } : {}, body, provider.timeoutSeconds);
  const choice = res.choices?.[0];
  if (choice?.message?.refusal || choice?.finish_reason === "content_filter") throw new Declined("the model declined");
  if (choice?.finish_reason === "length") throw new Error("the answer was cut off; raise maxOutputTokens");
  const text = choice?.message?.content;
  if (typeof text !== "string" || !text) throw new Error("the model sent an empty answer");
  return { text, input: res.usage?.prompt_tokens ?? 0, output: res.usage?.completion_tokens ?? 0 };
};

export const listOpenaiCompatible: ListModels = async (provider) => {
  const key = provider.apiKeyEnv ? process.env[provider.apiKeyEnv] : undefined;
  const res = await getJson(`${provider.baseUrl!.replace(/\/$/, "")}/models`, key ? { authorization: `Bearer ${key}` } : {});
  return (res.data ?? []).map((m: any) => String(m.id));
};
