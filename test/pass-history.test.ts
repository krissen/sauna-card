import { describe, it, expect, vi } from "vitest";
import { PassHistory } from "../src/utils/pass-history";
import type { TempSample } from "../src/graph-phase";

const T = 1_700_000_000_000;
const MIN = 60000;
const A = "d1|temp1|heat|gen1";
const IDENTITIES = {
  same: A,
  "short pause": A,
  "later pass": "d1|temp1|heat|gen2",
  "entity change, same start": "d1|temp1|power|gen1",
  "entity change, other entity": "d1|temp2|heat|gen1",
} as const;
type Event = keyof typeof IDENTITIES;

const deferred = <T>(): { promise: Promise<T>; resolve: (v: T) => void } => {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
};

const reply = (t: number): TempSample[] => [{ t, temp: 40 }];

const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

describe("PassHistory matrix", () => {
  const EVENTS: Event[] = [
    "same",
    "short pause",
    "later pass",
    "entity change, same start",
    "entity change, other entity",
  ];
  for (const event of EVENTS) {
    for (const timing of ["before", "after"] as const) {
      it(`${event} × reply ${timing} the event`, async () => {
        const h = new PassHistory();
        h.open(A, T);
        const d = deferred<TempSample[]>();
        void h.backfill(() => d.promise, T + 10 * MIN);
        if (timing === "before") {
          d.resolve(reply(T));
          await flush();
          h.open(IDENTITIES[event], T);
        } else {
          h.open(IDENTITIES[event], T);
          d.resolve(reply(T));
          await flush();
        }
        // A changed identity never keeps the old pass's points, whichever way
        // the reply raced; the same identity (or a short pause) does.
        const changed = event !== "same" && event !== "short pause";
        expect(h.points.length).toBe(changed ? 0 : 1);
      });
    }
  }

  it("does nothing for the same identity", () => {
    const h = new PassHistory();
    h.open(A, T);
    h.add(T, 40);
    h.open(A, T);
    expect(h.points).toHaveLength(1);
  });

  it("fetches once per identity, and again for an earlier from", async () => {
    const h = new PassHistory();
    h.open(A, T);
    const fetch = vi.fn().mockResolvedValue([]);
    await h.backfill(fetch, T + 10 * MIN);
    await h.backfill(fetch, T + 20 * MIN);
    expect(fetch).toHaveBeenCalledTimes(1);
    // The same or a later from needs nothing new; an earlier one does.
    h.open(A, T + 5 * MIN);
    await h.backfill(fetch, T + 20 * MIN);
    expect(fetch).toHaveBeenCalledTimes(1);
    h.open(A, T - 30 * MIN);
    await h.backfill(fetch, T + 20 * MIN);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("does not retry an error or an empty reply on every update", async () => {
    const h = new PassHistory();
    h.open(A, T);
    const failing = vi.fn().mockRejectedValue(new Error("boom"));
    await h.backfill(failing, T);
    await h.backfill(failing, T);
    expect(failing).toHaveBeenCalledTimes(1);

    const h2 = new PassHistory();
    h2.open(A, T);
    const empty = vi.fn().mockResolvedValue([]);
    await h2.backfill(empty, T);
    await h2.backfill(empty, T);
    expect(empty).toHaveBeenCalledTimes(1);

    // A new identity tries again.
    h.open("d1|temp1|heat|gen2", T);
    const ok = vi.fn().mockResolvedValue(reply(T));
    await h.backfill(ok, T);
    expect(ok).toHaveBeenCalledTimes(1);
    expect(h.points).toHaveLength(1);
  });

  it("merges a reply even when the caller shows nothing", async () => {
    // The module has no visibility input: a hidden graph cannot discard it.
    const h = new PassHistory();
    h.open(A, T);
    const d = deferred<TempSample[]>();
    void h.backfill(() => d.promise, T + 10 * MIN);
    d.resolve(reply(T));
    await flush();
    expect(h.points).toEqual(reply(T));
  });

  it("reset clears the curve and allows a new fetch", async () => {
    const h = new PassHistory();
    h.open(A, T);
    h.add(T, 40);
    h.reset();
    expect(h.points).toHaveLength(0);
    h.open(A, T);
    const fetch = vi.fn().mockResolvedValue(reply(T));
    await h.backfill(fetch, T);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("thins at the cap instead of dropping the beginning", () => {
    const h = new PassHistory({ maxPoints: 10 });
    for (let i = 0; i < 25; i++) h.add(T + i * MIN, 20 + i);
    const pts = h.points;
    expect(pts.length).toBeLessThanOrEqual(10);
    expect(pts[0].t).toBe(T);
    expect(pts[pts.length - 1].t).toBe(T + 24 * MIN);
  });
});

describe("PassHistory fetch sequence", () => {
  it("drops an old reply after reset and reopen on the same identity", async () => {
    const h = new PassHistory();
    h.open(A, T);
    const old = deferred<TempSample[]>();
    void h.backfill(() => old.promise, T + 10 * MIN);
    h.reset();
    h.open(A, T);
    const fresh = deferred<TempSample[]>();
    void h.backfill(() => fresh.promise, T + 20 * MIN);
    // The old reply lands while the new fetch is running.
    old.resolve(reply(T));
    await flush();
    expect(h.fetchState).toBe("pending");
    expect(h.points).toHaveLength(0);
    fresh.resolve(reply(T + MIN));
    await flush();
    expect(h.fetchState).toBe("done");
    expect(h.points).toEqual(reply(T + MIN));
  });

  it("drops an old error after an earlier from", async () => {
    const h = new PassHistory();
    h.open(A, T + 10 * MIN);
    const old = deferred<TempSample[]>();
    void h.backfill(() => old.promise, T + 10 * MIN);
    h.open(A, T);
    const fresh = deferred<TempSample[]>();
    void h.backfill(() => fresh.promise, T + 20 * MIN);
    old.resolve([]);
    await flush();
    expect(h.fetchState).toBe("pending");
    fresh.resolve(reply(T));
    await flush();
    expect(h.fetchState).toBe("done");
  });
});

describe("PassHistory sampling", () => {
  it("collects points but fetches nothing while from is unknown", async () => {
    const h = new PassHistory();
    h.open(A);
    h.add(T, 40);
    const fetch = vi.fn().mockResolvedValue(reply(T));
    expect(h.backfill(fetch, T + MIN)).toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
    expect(h.points).toHaveLength(1);
    // The start becomes known: the same identity now has a window to fetch.
    h.open(A, T);
    await h.backfill(fetch, T + MIN);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("records a change at once and a flat value only at the gap", () => {
    const h = new PassHistory({ onChange: true, minGapMs: 5 * MIN });
    h.add(T, 40);
    h.add(T + MIN, 40); // flat, within the gap: not due
    h.add(T + MIN, 41); // a change: due
    h.add(T + 2 * MIN, 41); // flat, within the gap
    h.add(T + 6 * MIN, 41); // flat, at the gap
    expect(h.points.map((p) => [p.t - T, p.temp])).toEqual([
      [0, 40],
      [MIN, 41],
      [6 * MIN, 41],
    ]);
  });

  it("drops points older than the trailing window", () => {
    const h = new PassHistory({ minGapMs: MIN, windowMs: 3 * MIN });
    for (let i = 0; i <= 5; i++) h.add(T + i * MIN, 40);
    expect(h.points.map((p) => p.t - T)).toEqual([
      2 * MIN,
      3 * MIN,
      4 * MIN,
      5 * MIN,
    ]);
  });
});

describe("PassHistory answer gate", () => {
  for (const first of ["value", "empty", "error"] as const)
    for (const second of ["value", "empty", "error"] as const)
      it(`first ${first} × second ${second}`, async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(T));
        try {
          const answers = [first, second];
          let calls = 0;
          const fetch = (): Promise<TempSample[]> => {
            calls++;
            const a = answers.shift() ?? "empty";
            if (a === "error") return Promise.reject(new Error("boom"));
            if (a === "empty") return Promise.resolve([]);
            return Promise.resolve(reply(T));
          };
          const h = new PassHistory();
          h.open(A, T);
          void h.backfill(fetch, T);
          await flush();
          // 20 attempts inside the wait: nothing extra.
          for (let i = 0; i < 20; i++) void h.backfill(fetch, T + MIN);
          expect(calls).toBe(1);
          // Exactly one after the interval (an error is not an answer).
          void h.backfill(fetch, T + 5 * MIN);
          await flush();
          expect(calls).toBe(first === "error" ? 2 : 1);
          // A known value is never lost by an empty or failed answer, and a
          // retry that succeeds fills the curve.
          expect(h.points).toEqual(
            first === "value" || (first === "error" && second === "value")
              ? reply(T)
              : [],
          );
          // An empty answer is final for the curve: own samples fill in.
          if (first !== "error") expect(h.fetchState).toBe("done");
        } finally {
          vi.useRealTimers();
        }
      });
});
