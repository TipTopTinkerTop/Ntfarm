export type Spot = [number, number, number];
export interface Plant { id: number; kind: string; x: number; y: number; z: number; h: number }
export interface LandChanges { version: number; gone: Record<string, number>; picked: Record<string, number>; dug: Record<string, number> }
export type LandChange = ["gone" | "pick" | "dig", number | string, number] | ["back" | "ripe" | "fill", number | string];
export interface Site { x: number; y: number; z: number; w: number; h: number; d: number; afloat?: boolean }
export interface LandRules {
  size: number; height: number; sea: number; seed: number; coast: number;
  mountains: { x: number; z: number; h: number; r: number }[];
  rivers: { line: [number, number][]; width: number }[];
  lakes: { x: number; z: number; r: number }[];
  caves: { place: string; width: number; lines: [number, number][][] }[];
  paths: [string, string][];
}
export interface Base { S: number; H: number; sea: number; cells: Uint8Array; plants: Plant[] }
export const ID: Record<"AIR" | "WATER" | "GRASS" | "DIRT" | "STONE" | "SAND" | "CLAY" | "PATH" | "IRON" | "SNOW" | "MUD" | "PLANK" | "LOG" | "BIRCH" | "PALM" | "PINE" | "LEAF" | "BIRCHLEAF" | "FROND" | "APPLE" | "BUSH" | "BUILT" | "DOOR" | "CROP" | "RIPE" | "BARE", number>;
export const SIDES: [number, number][];
export const PLANTS: Record<string, { log?: number; tree?: boolean }>;
export function plantCells(f: Plant, picked?: boolean): [number, number, number, number][];
export function idOfPart(part?: string): number;
export function random(seed: number): () => number;
export function generate(island: object): Base;
export class Land {
  constructor(island: object, changes: LandChanges, base?: Base);
  S: number; H: number; sea: number; cells: Uint8Array; base: Uint8Array; plants: Plant[]; changes: LandChanges;
  siteAt: Map<number, Site>; plantAt: Map<number, Plant>;
  touched: ((x: number, z: number) => void) | null;
  get(x: number, y: number, z: number): number;
  apply(c: LandChange): void;
  addSite(s: Site): void;
  removeSite(s: Site): void;
  setBlocks<B>(s: Site, blocks: Record<string, B>, idOf: (b: B, at: string) => number): void;
  open(x: number, y: number, z: number, person: boolean): boolean;
  stand(x: number, y: number, z: number, person?: boolean): boolean;
  step(x: number, y: number, z: number, nx: number, nz: number, person: boolean): number;
  route(from: Spot, goal: (x: number, y: number, z: number) => boolean, toward?: { x: number; z: number } | null, options?: { max?: number; person?: boolean }): Spot[] | null;
  surface(x: number, z: number): number;
  ground(x: number, z: number): number;
}
