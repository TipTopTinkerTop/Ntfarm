import type { ProviderConfig, VillagerConfig } from "../config.ts";

export interface ThinkRequest {
  system: string;
  prompt: string;
  schemaName: string;
  schema: Record<string, unknown>;
}
export interface ThinkResult { text: string; input: number; output: number }
export type Think = (req: ThinkRequest) => Promise<ThinkResult>;
export type MakeThink = (provider: ProviderConfig, villager: VillagerConfig) => Think;

/** The model chose not to answer. Not a fault: the villager just passes the turn. */
export class Declined extends Error {}

export async function postJson(url: string, headers: Record<string, string>, body: unknown, timeoutSeconds = 120): Promise<any> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutSeconds * 1000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 300)}`);
  return JSON.parse(text);
}
