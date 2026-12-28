import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import type { BlockRules } from "./blocks.ts";
import type { DangerRules } from "./danger.ts";
import type { FamilyRules } from "./family.ts";
import type { Gear } from "./gear.ts";
import type { LandRules } from "../public/land.js";

/** What villagers can build from now on: ready-made buildings, their own designs in blocks, or both. */
export type Building = "buildings" | "blocks" | "both";
export const BUILDING: Building[] = ["buildings", "blocks", "both"];
/** Whether villagers plan the whole day each morning, or a few steps at a time. */
export type Planning = "day" | "short";
export const PLANNING: Planning[] = ["day", "short"];
/** Minutes on the island for each second here. */
export const SPEED = { least: 0.1, most: 60 };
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
  /** How many questions to send at the same time. One for servers of your own, six for the others. */
  atOnce?: number;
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
/** A model offered when creating a world. Settings are copied to the villager; prices are always read from here. */
export type ModelConfig = Pick<VillagerConfig, "provider" | "model" | "effort" | "maxOutputTokens" | "price">;
export interface OutsideConfig {
  news: { name: string; url: string }[];
  encyclopedia?: { name: string; url: string };
  weather?: { place: string; latitude: number; longitude: number };
  readablePages: string[];
}
export interface Config {
  villageName: string;
  pace: {
    /** Minutes on the island for each second here. */
    speed: number;
    /** How much faster time passes while everyone sleeps. */
    asleep: number;
    runOnlyWhenWatched: boolean;
  };
  /** How far ahead villagers plan. Suggested for a new world; a running world has its own. */
  planning: Planning;
  budget: { dailyUsd: number; dailyTokens: number };
  feed: { holdForReview: boolean };
  bottles: { maxPerVisitorPerDay: number; maxLength: number };
  providers: Record<string, ProviderConfig>;
  /** Models to offer when creating a world, besides those the providers list themselves. */
  models?: ModelConfig[];
  /** The line-up suggested for a new world. A running world has its own. */
  villagers: VillagerConfig[];
  outside: OutsideConfig;
  /** Suggested for a new world. A running world has its own. */
  building: Building;
  /** Creatures at night, and death. Also suggested for a new world. */
  danger: boolean;
  /** Whether villagers can attack each other. Only matters where there is danger. */
  fighting: boolean;
}
export interface Place { id: string; name: string; x: number; z: number; about: string; resource?: string; has?: string[]; tree?: string }
/** A ready-made building. Its blocks appear one by one as the materials come in. */
export interface Recipe { needs: Record<string, number>; about: string; design: string[]; /** Floats on the water. */ afloat?: boolean; regrow?: Record<string, number>; /** Things made here cost no energy. */ free?: "craft" }
export interface Landmark { name: string; x: number; z: number; afloat?: boolean; design: string[] }
export interface Island {
  hours: { from: number; to: number };
  land: LandRules;
  places: Place[];
  landmarks: Landmark[];
  /** Fish are counted across the island. Everything else stands or lies in the land itself. */
  resources: Record<string, { food?: number; max?: number; regrow?: number; /** Needed to gather it. */ tool?: string }>;
  plants: Record<string, { gives?: number; daysBack: number }>;
  gatherAmount: number;
  /** Fullness lost each hour. */
  hungerPerHour: { awake: number; asleep: number };
  /** How many minutes each kind of work takes. */
  minutes: Record<string, number>;
  carryLimit: number;
  /** How far, in steps, someone walks for what they want to do. Only "go" takes them further. */
  reach: number;
  /** How far voices carry, in blocks. Also what counts as nearby. */
  hearing: number;
  /** How many blocks can be placed for each point of energy, besides what any work costs. */
  blocksPerEnergy: number;
  rest: { open: number; warm: number; bed: number; /** Energy each morning for those who had no bed. */ morning: number };
  /** Things cooked at a stove or fire. */
  meals: Record<string, { from: string; food: number }>;
  buildings: Record<string, Recipe>;
  gear: Record<string, Gear>;
  blocks: BlockRules;
  /** The longest plan, and how often a day someone stops to think about what others say and what goes wrong. */
  planning: Record<Planning, { steps: number; spoken: number; failed: number }>;
  danger: DangerRules;
  family: FamilyRules;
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

/** Checks a line-up of villagers and returns what is wrong with it, in plain words. */
export function villagerProblems(villagers: VillagerConfig[], providers: Record<string, ProviderConfig>): string[] {
  const problems: string[] = [];
  if (villagers.length < 2) problems.push("the village needs at least two villagers");
  if (villagers.length > 12) problems.push("the island has room for twelve villagers at most");
  const ids = new Set<string>();
  for (const v of villagers) {
    if (!/[\p{L}\p{N}]/u.test(v.name ?? "")) { problems.push("every villager needs a name"); continue; }
    if (!providers[v.provider]) problems.push(`villager ${v.name} uses unknown provider "${v.provider}"`);
    if (!v.model) problems.push(`villager ${v.name} has no model`);
    if (!/^#[0-9a-f]{6}$/i.test(v.color)) problems.push(`villager ${v.name} needs a color like #3a86c8`);
    if (ids.has(villagerId(v.name))) problems.push(`two villagers are called ${v.name}`);
    ids.add(villagerId(v.name));
  }
  return problems;
}

/** What the config knows about a model: its price and settings. */
export function knownModel(c: Config, provider: string, model: string): ModelConfig | undefined {
  return [...(c.models ?? []), ...c.villagers].find((m) => m.provider === provider && m.model === model);
}

export function validateConfig(c: Config): Config {
  const problems: string[] = [];
  const need = (ok: boolean, message: string) => { if (!ok) problems.push(message); };
  // Settings from before there was a clock have no speed.
  c.pace = { ...c.pace, speed: c.pace?.speed ?? 1, asleep: c.pace?.asleep ?? 6 };
  need(c.pace.speed >= SPEED.least && c.pace.speed <= SPEED.most, `pace.speed must be from ${SPEED.least} to ${SPEED.most}`);
  need(c.pace.asleep >= 1 && c.pace.asleep <= 20, "pace.asleep must be from 1 to 20");
  need(PLANNING.includes(c.planning ??= "day"), `planning must be one of ${PLANNING.join(", ")}`);
  need(BUILDING.includes(c.building ??= "both"), `building must be one of ${BUILDING.join(", ")}`);
  need(typeof (c.danger ??= false) === "boolean" && typeof (c.fighting ??= false) === "boolean", "danger and fighting must be true or false");
  need(c.budget?.dailyUsd >= 0 && c.budget?.dailyTokens >= 0, "budget.dailyUsd and budget.dailyTokens must be 0 (no limit) or more");
  problems.push(...villagerProblems(c.villagers ?? [], c.providers ?? {}));
  for (const m of c.models ?? []) need(!!c.providers?.[m.provider] && !!m.model, `models: "${m.model}" needs a model name and a known provider`);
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
    config.models = [{ provider: "scripted", model: "scripted" }];
    config.villagers = config.villagers.map(({ name, color }) => ({ name, color, provider: "scripted", model: "scripted" }));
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
