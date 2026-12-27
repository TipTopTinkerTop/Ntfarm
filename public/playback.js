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
 * `seconds(act)` says how long a step takes, `knows(who)` whether the actor is on stage, `start`, `during(act, t)` and
 * `end` show it. A step without an actor on stage goes straight to `end`.
 */
export function createPlayback({ seconds, knows, start, during, end }) {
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
      let last = null;
      for (const act of acts) {
        const passive = act[1] === null || ["fall", "leave"].includes(act[0]);
        // Whatever follows from what someone did waits until they have done it.
        const who = passive ? last ?? act[1] ?? "" : act[1];
        if (!passive) last = act[1];
        if (!queues.has(who)) queues.set(who, []);
        queues.get(who).push({ act, order: ++order, key: keyOf(act), t: 0, long: seconds(act) });
      }
    },
    busy: (who) => all().some((s) => s.act[1] === who),
    /** `time(who)` is how many seconds someone has before their next turn; those who fall behind move faster. */
    tick(dt, time) {
      for (const [who, q] of queues) {
        const left = q.reduce((n, s) => n + s.long - s.t * s.long, 0);
        let speed = Math.max(1, left / Math.max(1, time(who))), budget = dt * speed;
        if (speed > 14) budget = Infinity;
        while (q.length) {
          const step = q[0];
          if (waits(step)) break;
          const shown = knows(step.act[1]) || step.act[1] === null;
          if (!shown || budget === Infinity || !step.long) { finish(q, step, false); continue; }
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
