export const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
/** One line of plain text, no longer than n. */
export const clean = (s: unknown, n: number) => clip(String(s ?? "").replace(/\s+/g, " ").trim(), n);
