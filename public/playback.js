/**
 * Plays back what happened. Every villager and creature has a queue of its own, so they can be busy at the same time.
 * Steps that touch the same thing (a build, a tree, a body) always play in the order they happened.
 */
const OWN = { place: 2, site: 2, unsite: 2, reap: 2, crops: 2, gone: 2, pick: 2, back: 2, ripe: 2, dig: 2, fill: 2 };
const FAMILY = { place: "build", site: "build", unsite: "build", reap: "build", crops: "build", gone: "plant", pick: "plant", back: "plant", ripe: "plant", dig: "cell", fill: "cell" };
function keyOf(a) {
  if (["fall", "leave"].includes(a[0])) return `body ${a[1]}`;
  if (!OWN[a[0]]) return null;
  const on = a[OWN[a[0]]];
  return `${FAMILY[a[0]]} ${a[0] === "site" ? on.id : on}`;
}

/**
 * `minutes(act)` says how long a step takes on the island, `knows(who)` whether the actor is on stage, `start`,
 * `during(act, t)` and `end` show it. A step without an actor on stage goes straight to `end`.
 */
export function createPlayback({ minutes, knows, start, during, end }) {
  const queues = new Map();
  let order = 0;
  const all = () => [...queues.values()].flat();
  const waits = (step) => {
    for (const q of queues.values()) for (const s of q) {
      if (s.order >= step.order) break;
      if (step.key && (s.key === step.key || (step.key.startsWith("body ") && `body ${s.act[1]}` === step.key))) return true;
      if (s.key === `body ${step.act[1]}`) return true;
    }
    return false;
  };
  function finish(q, step, shown) {
    q.shift();
    end(step.act, shown);
  }
  return {
    add(acts) {
      const known = order;
      let last = null;
      for (const act of acts) {
        const passive = act[1] === null || ["fall", "leave"].includes(act[0]);
        // Whatever follows from what someone did waits until they have done it.
        const who = passive ? last ?? act[1] ?? "" : act[1];
        if (!passive) last = act[1];
        if (!queues.has(who)) queues.set(who, []);
        // The village has moved on, so work that is still being shown is over.
        for (const s of queues.get(who)) if (s.act[0] === "work" && s.order <= known) s.over = true;
        queues.get(who).push({ act, order: ++order, key: keyOf(act), t: 0, long: minutes(act) });
      }
    },
    busy: (who) => all().some((s) => s.act[1] === who),
    /** `rate(who)` is how many minutes pass each second. Whoever falls behind moves faster, so that everyone is where they should be. */
    tick(dt, rate) {
      for (const [who, q] of queues) {
        const left = q.reduce((n, s) => n + (s.over ? 0 : (1 - s.t) * s.long), 0), pace = rate(who), last = q.at(-1);
        // While time stands still, everyone stops in the middle of what they do, but first comes up to where they are.
        const speed = pace ? Math.max(pace, left / Math.max(1, last.long / pace)) : q.length > 1 ? Math.max(1, left - last.long) / 2 : 0;
        let budget = speed > Math.max(60, pace * 14) ? Infinity : dt * speed;
        while (q.length) {
          const step = q[0];
          if (waits(step)) break;
          const shown = knows(step.act[1]) || step.act[1] === null;
          if (!shown || budget === Infinity || !step.long || step.over) { finish(q, step, false); continue; }
          if (!budget) break;
          if (!step.t) start(step.act);
          const need = (1 - step.t) * step.long, used = Math.min(need, budget);
          step.t = Math.min(1, step.t + used / step.long + 1e-9);
          budget -= used;
          during(step.act, step.t);
          if (step.t < 1) break;
          finish(q, step, true);
        }
        if (!q.length) queues.delete(who);
      }
    },
    /** Skips ahead to now, for example when a tab has been in the background. */
    flush() {
      for (const s of all().sort((a, b) => a.order - b.order)) end(s.act, false);
      queues.clear();
    },
    clear() { queues.clear(); },
    /** Where someone's first waiting walk begins. */
    first: (who) => all().find((s) => ["walk", "stroll"].includes(s.act[0]) && s.act[1] === who)?.act[2].slice(0, 3),
    get length() { return all().length; },
  };
}
