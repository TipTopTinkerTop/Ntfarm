import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type Effort = "low" | "medium" | "high";
export interface ProviderConfig {
  type: "anthropic" | "openai-compatible" | "gemini" | "scripted";
  baseUrl?: string;
  /** Environment variable that, when set, replaces baseUrl. */
  baseUrlEnv?: string;
  apiKeyEnv?: string;
  /** Name of the output limit field; OpenAI's own API needs max_completion_tokens. */
  maxTokensParam?: string;
  /** Set false for servers that do not understand response_format json_schema. */
  jsonSchema?: boolean;
  timeoutSeconds?: number;
}
export interface VillagerConfig {
  name: string;
  color: string;
  provider: string;
  model: string;
  effort?: Effort;
  maxOutputTokens?: number;
  /** USD per million tokens. Leave out for models that cost nothing per call. */
  price?: { input: number; output: number };
  /** Optional starting character. By default everyone starts the same, so differences come from the model. */
  startingIdentity?: string;
}
export interface OutsideConfig {
  news: { name: string; url: string }[];
  encyclopedia?: { name: string; url: string };
  weather?: { place: string; latitude: number; longitude: number };
  readablePages: string[];
}
export interface Config {
  villageName: string;
  pace: { turnSeconds: number; roundsPerDay: number; runOnlyWhenWatched: boolean };
  budget: { dailyUsd: number; dailyTokens: number };
  feed: { holdForReview: boolean };
  bottles: { maxPerVisitorPerDay: number; maxLength: number };
  providers: Record<string, ProviderConfig>;
  villagers: VillagerConfig[];
  outside: OutsideConfig;
}
export interface Place { id: string; name: string; x: number; z: number; about: string; resource?: string; has?: string[] }
export interface Recipe { shape: string; needs: Record<string, number>; about: string; restBonus?: number; regrow?: Record<string, number> }
export interface Island {
  hours: { from: number; to: number };
  places: Place[];
  resources: Record<string, { food?: number; max: number; regrow: number }>;
  gatherAmount: number;
  hungerPerTurn: number;
  carryLimit: number;
  buildings: Record<string, Recipe>;
}

function readJson<T>(path: string): T {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch (e) {
    throw new Error(`Could not read ${path}: ${(e as Error).message}`);
  }
}

export function villagerId(name: string): string {
  return name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-");
}

export function validateConfig(c: Config): Config {
  const problems: string[] = [];
  const need = (ok: boolean, message: string) => { if (!ok) problems.push(message); };
  need(c.pace?.turnSeconds >= 1, "pace.turnSeconds must be at least 1");
  need(Number.isInteger(c.pace?.roundsPerDay) && c.pace.roundsPerDay >= 2, "pace.roundsPerDay must be a whole number of 2 or more");
  need(c.budget?.dailyUsd >= 0 && c.budget?.dailyTokens >= 0, "budget.dailyUsd and budget.dailyTokens must be 0 (no limit) or more");
  need(c.villagers?.length >= 2, "the village needs at least two villagers");
  const ids = new Set<string>();
  for (const v of c.villagers ?? []) {
    const p = c.providers?.[v.provider];
    need(!!p, `villager ${v.name} uses unknown provider "${v.provider}"`);
    need(!!v.model, `villager ${v.name} has no model`);
    need(/^#[0-9a-f]{6}$/i.test(v.color), `villager ${v.name} needs a color like #3a86c8`);
    need(!ids.has(villagerId(v.name)), `two villagers are called ${v.name}`);
    ids.add(villagerId(v.name));
  }
  for (const [name, p] of Object.entries(c.providers ?? {})) {
    need(["anthropic", "openai-compatible", "gemini", "scripted"].includes(p.type), `provider ${name} has unknown type "${p.type}"`);
    need(p.type !== "openai-compatible" || !!p.baseUrl, `provider ${name} needs a baseUrl`);
  }
  if (problems.length) throw new Error(`village.config.json needs fixing:\n- ${problems.join("\n- ")}`);
  return c;
}

export function loadConfig(root: string, demo: boolean): { config: Config; island: Island } {
  const config = validateConfig(readJson<Config>(process.env.VILLAGE_CONFIG || join(root, "village.config.json")));
  const island = readJson<Island>(join(root, "island.json"));
  for (const p of Object.values(config.providers)) {
    const url = p.baseUrlEnv && process.env[p.baseUrlEnv];
    if (url) p.baseUrl = url;
  }
  if (demo) {
    config.providers = { scripted: { type: "scripted" } };
    config.villagers = config.villagers.map(({ price: _price, ...v }) => ({ ...v, provider: "scripted", model: "scripted" }));
  }
  return { config, island };
}

/** Why a provider cannot be used yet, or null when it is ready. */
export function missingCredential(p: ProviderConfig): string | null {
  if (!p.apiKeyEnv || process.env[p.apiKeyEnv]) return null;
  // The Anthropic SDK also finds a sign-in made with `ant auth login`.
  if (p.type === "anthropic" && (process.env.ANTHROPIC_AUTH_TOKEN || existsSync(join(homedir(), ".config", "anthropic")))) return null;
  return `${p.apiKeyEnv} is not set`;
}
