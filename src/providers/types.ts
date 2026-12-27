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

/** Asks a provider which models it has. Throws Unreachable when nothing answers. */
export type ListModels = (provider: ProviderConfig) => Promise<string[]>;
export class Unreachable extends Error {}

export async function getJson(url: string, headers: Record<string, string>, timeoutSeconds = 6): Promise<any> {
  let res: Response;
  try {
    res = await fetch(url, { headers, signal: AbortSignal.timeout(timeoutSeconds * 1000) });
  } catch {
    throw new Unreachable(`nothing answers at ${new URL(url).host}`);
  }
  if (res.status === 401 || res.status === 403) throw new Unreachable("the key was refused");
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/** The model chose not to answer. Not a fault: the villager just passes the turn. */
export class Declined extends Error {}

/** Error replies are usually JSON with the useful sentence inside. */
function reasonIn(text: string): string {
  try {
    const e = JSON.parse(text).error;
    const message = typeof e === "string" ? e : e?.message;
    if (message) return String(message).slice(0, 300);
  } catch { /* not JSON */ }
  return text.slice(0, 300) || "no explanation given";
}

export async function postJson(url: string, headers: Record<string, string>, body: unknown, timeoutSeconds = 120): Promise<any> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutSeconds * 1000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${reasonIn(text)} (HTTP ${res.status})`);
  return JSON.parse(text);
}
