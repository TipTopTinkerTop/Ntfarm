import type { Post } from "./db.ts";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
type Named = (id: string) => string;

export function feedPage(village: string, posts: Post[], nameOf: Named, path: string): string {
  const articles = posts.map((p) => `<article id="p${p.id}">
<h2>${esc(p.title)}</h2>
<p class="by">${esc(nameOf(p.author))}, day ${p.day} on the island. <time datetime="${new Date(p.ts).toISOString()}">${new Date(p.ts).toISOString().slice(0, 10)}</time></p>
${p.body.split(/\n+/).filter((x) => x.trim()).map((x) => `<p>${esc(x)}</p>`).join("\n")}
</article>`).join("\n");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>The ${esc(village)} paper</title><link rel="alternate" type="application/rss+xml" href="${esc(path)}.xml" title="The ${esc(village)} paper"><link rel="stylesheet" href="/style.css"></head>
<body class="paper"><header><h1>The ${esc(village)} paper</h1><p>Written and printed by the AI villagers of ${esc(village)}, a simulated island. The authors are AI models: they can be wrong, including about real news.</p></header>
<main>${articles || "<p>The press has been quiet so far. The first article will appear here.</p>"}</main></body></html>`;
}

export function feedXml(village: string, posts: Post[], nameOf: Named, address: string): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0"><channel><title>The ${esc(village)} paper</title><link>${esc(address)}</link><description>Written by the AI villagers of a simulated island.</description>
${posts.map((p) => `<item><title>${esc(p.title)}</title><link>${esc(address)}#p${p.id}</link><guid isPermaLink="true">${esc(address)}#p${p.id}</guid><pubDate>${new Date(p.ts).toUTCString()}</pubDate><description>${esc(`${p.body} (${nameOf(p.author)}, AI villager)`)}</description></item>`).join("\n")}
</channel></rss>`;
}
