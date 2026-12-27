import type { OutsideConfig } from "./config.ts";
import type { Link } from "./world.ts";

const AGENT = "ai-village-island/0.1";
const MAX_BYTES = 2_000_000;
const CACHE_MS = 15 * 60_000;
type Found = { text: string; links: Link[] };

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "’", lsquo: "‘", ldquo: "“", rdquo: "”", ndash: "–", mdash: "—", hellip: "…" };
const decode = (s: string) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e: string) => {
  if (e[0] !== "#") return ENTITIES[e.toLowerCase()] ?? all;
  const n = e[1]?.toLowerCase() === "x" ? parseInt(e.slice(2), 16) : Number(e.slice(1));
  return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "";
});
export function plainText(html: string): string {
  return decode(html.replace(/<!--[\s\S]*?-->/g, " ").replace(/<(script|style|noscript|svg|nav|header|footer|form)\b[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
}
export function parseFeed(xml: string): (Link & { summary: string })[] {
  const items = xml.match(/<(item|entry)\b[\s\S]*?<\/\1>/gi) ?? [];
  const tag = (block: string, name: string) => {
    const raw = new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}>`, "i").exec(block)?.[1] ?? "";
    return plainText(decode(raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")));
  };
  return items.map((b) => ({
    title: tag(b, "title"),
    summary: (tag(b, "description") || tag(b, "summary")).slice(0, 200),
    url: tag(b, "link") || decode(/<link\b[^>]*href="([^"]+)"/i.exec(b)?.[1] ?? ""),
  })).filter((i) => i.title);
}

/** The village's only door to the internet. It opens for hosts named in village.config.json and nothing else. */
export class Outside {
  private config: OutsideConfig;
  private hosts: string[];
  private cache = new Map<string, { at: number; body: string }>();
  constructor(config: OutsideConfig) {
    this.config = config;
    const sources = [...config.news.map((n) => n.url), ...(config.encyclopedia ? [config.encyclopedia.url] : []), ...(config.weather ? ["https://api.open-meteo.com"] : [])];
    this.hosts = [...sources.map((u) => new URL(u).hostname), ...config.readablePages];
  }
  allowed(url: string): boolean {
    let u: URL;
    try { u = new URL(url); } catch { return false; }
    return u.protocol === "https:" && !u.port && !u.username && this.hosts.some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`));
  }
  private async get(url: string): Promise<string> {
    const hit = this.cache.get(url);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.body;
    let at = url;
    for (let hop = 0; hop < 4; hop++) {
      if (!this.allowed(at)) throw new Error(`${at} is not on the list of allowed sites`);
      const res = await fetch(at, { redirect: "manual", headers: { "user-agent": AGENT }, signal: AbortSignal.timeout(12_000) });
      const next = res.headers.get("location");
      if (res.status >= 300 && res.status < 400 && next) { await res.body?.cancel(); at = new URL(next, at).href; continue; }
      if (!res.ok) { await res.body?.cancel(); throw new Error(`${new URL(at).hostname} answered ${res.status}`); }
      const chunks: Uint8Array[] = [];
      let size = 0;
      for await (const chunk of res.body ?? []) {
        size += chunk.length;
        if (size > MAX_BYTES) throw new Error("the page was too large");
        chunks.push(chunk);
      }
      const body = Buffer.concat(chunks).toString("utf8");
      if (this.cache.size > 200) this.cache.clear();
      this.cache.set(url, { at: Date.now(), body });
      return body;
    }
    throw new Error("too many redirects");
  }

  async news(): Promise<Found> {
    const feeds = await Promise.allSettled(this.config.news.map(async (n) => ({ name: n.name, items: parseFeed(await this.get(n.url)) })));
    const ok = feeds.flatMap((f) => (f.status === "fulfilled" && f.value.items.length ? [f.value] : []));
    if (!ok.length) throw new Error(feeds.flatMap((f) => (f.status === "rejected" ? [String(f.reason?.message)] : [])).join("; ") || "no headlines");
    const each = Math.max(2, Math.floor(8 / ok.length));
    const items = ok.flatMap((f) => f.items.slice(0, each).map((i) => ({ ...i, source: f.name })));
    return {
      text: items.map((i, n) => `${n + 1}. ${i.title} (${i.source})${i.summary ? `: ${i.summary}` : ""}`).join(" "),
      links: items.map(({ title, url }) => ({ title, url })),
    };
  }
  async lookUp(topic: string): Promise<Found> {
    const { url, name } = this.config.encyclopedia!;
    const q = new URLSearchParams({ action: "query", format: "json", generator: "search", gsrsearch: topic, gsrlimit: "3", prop: "extracts|info", exintro: "1", explaintext: "1", exlimit: "3", inprop: "url" });
    const pages = Object.values((JSON.parse(await this.get(`${url}?${q}`)).query?.pages ?? {}) as Record<string, any>).sort((a, b) => a.index - b.index);
    if (!pages.length) return { text: `${name} has nothing on "${topic}".`, links: [] };
    return { text: `${pages[0].title} (${name}): ${String(pages[0].extract ?? "").slice(0, 1200)}`, links: pages.map((p) => ({ title: p.title, url: p.fullurl })) };
  }
  async weather(): Promise<Found> {
    const w = this.config.weather!;
    const c = JSON.parse(await this.get(`https://api.open-meteo.com/v1/forecast?latitude=${w.latitude}&longitude=${w.longitude}&current=temperature_2m,precipitation,cloud_cover,wind_speed_10m`)).current;
    return { text: `In ${w.place} it is ${c.temperature_2m}°C, wind ${c.wind_speed_10m} km/h, ${c.cloud_cover}% cloud${c.precipitation > 0 ? ", with rain or snow falling" : ", and dry"}.`, links: [] };
  }
  async readPage(link: Link): Promise<Found> {
    const html = await this.get(link.url);
    const main = /<(article|main)\b[\s\S]*?<\/\1>/i.exec(html)?.[0] ?? html;
    const paragraphs = [...main.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)].map((m) => plainText(m[1]!)).filter((p) => p.length > 40);
    const text = (paragraphs.length ? paragraphs.join(" ") : plainText(main)).slice(0, 1500);
    if (!text) throw new Error("nothing readable on the page");
    return { text, links: [] };
  }
}
