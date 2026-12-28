/**
 * How long things take, in minutes on the island. At normal speed a minute there is a second here, so the village and
 * everyone who watches agree on when something is done.
 */
export const WALK = 4.6, STROLL = 5.4, PROWL = 3.7; // steps a minute: villagers, people who jumped in, creatures
const steps = (a) => a[2].length / 3 - 1;
const LONG = {
  walk: (a) => steps(a) / WALK, stroll: (a) => steps(a) / STROLL, prowl: (a) => steps(a) / PROWL, work: (a) => a[3],
  place: (a) => Math.min(9, 0.8 + Object.keys(a[3]).length * 0.12 + a[4].length * 0.05),
  gone: () => 0.6, pick: () => 0.4, dig: () => 0.4, reap: () => 0.4, fish: () => 0.4, hit: () => 0.8, fall: () => 1.3, sleep: () => 0.2,
};
export const takes = (act) => (act[1] === null ? 0 : LONG[act[0]]?.(act) ?? 0);
