import { Declined, getJson, postJson, type ListModels, type MakeThink } from "./types.ts";
import type { ProviderConfig } from "../config.ts";

const baseOf = (p: ProviderConfig) => (p.baseUrl ?? "https://generativelanguage.googleapis.com/v1beta").replace(/\/$/, "");

export const gemini: MakeThink = (provider, villager) => async (req) => {
  const base = baseOf(provider);
  const res = await postJson(
    `${base}/models/${encodeURIComponent(villager.model)}:generateContent`,
    provider.apiKeyEnv ? { "x-goog-api-key": process.env[provider.apiKeyEnv] ?? "" } : {},
    {
      systemInstruction: { parts: [{ text: req.system }] },
      contents: [{ role: "user", parts: [{ text: req.prompt }] }],
      generationConfig: {
        maxOutputTokens: villager.maxOutputTokens ?? 8000,
        responseFormat: { text: { mimeType: "APPLICATION_JSON", schema: req.schema } },
      },
    },
    provider.timeoutSeconds,
  );
  const c = res.candidates?.[0];
  if (res.promptFeedback?.blockReason || ["SAFETY", "PROHIBITED_CONTENT", "BLOCKLIST"].includes(c?.finishReason)) throw new Declined("the model declined");
  const text = (c?.content?.parts ?? []).filter((p: any) => !p.thought).map((p: any) => p.text ?? "").join("");
  if (c?.finishReason !== "STOP" || !text) throw new Error(`no usable answer (${c?.finishReason ?? "empty"})`);
  const u = res.usageMetadata ?? {};
  return { text, input: u.promptTokenCount ?? 0, output: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0) };
};

export const listGemini: ListModels = async (provider) => {
  const res = await getJson(`${baseOf(provider)}/models?pageSize=1000`, provider.apiKeyEnv ? { "x-goog-api-key": process.env[provider.apiKeyEnv] ?? "" } : {});
  return (res.models ?? []).filter((m: any) => m.supportedGenerationMethods?.includes("generateContent")).map((m: any) => String(m.name).replace(/^models\//, ""));
};
