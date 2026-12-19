import { describe, it, expect, vi } from "vitest";
import {
  AVERAGE_PERIOD_CHOICES,
  AverageController,
  averageKeyOfItem,
  averageStatPeriod,
} from "../../src/utils/averages";
import type { AverageKey, Hass, HassWsMessage } from "../../src/types";

const COUNT = "sensor.records";
const ENERGY = "sensor.energy";
const COST = "sensor.cost_total";

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

const hassWith = (
  callWS?: Hass["callWS"],
  states: Record<string, string> = {},
): Hass =>
  ({
    states: Object.fromEntries(
      Object.entries(states).map(([id, state]) => [
        id,
        { entity_id: id, state, attributes: {} },
      ]),
    ),
    callWS,
  }) as unknown as Hass;

/**
 * A callWS that answers the first-statistic lookups from `firsts` (per
 * statistic id, month → day → hour each) and the change requests from
 * `changes`.
 */
function statsWS(opts: {
  firsts?: Record<string, number>;
  changes?: Record<string, number | null>;
}): { callWS: Hass["callWS"]; calls: HassWsMessage[] } {
  const calls: HassWsMessage[] = [];
  const mock = vi.fn((msg: HassWsMessage) => {
    calls.push(msg);
    if (msg.type === "recorder/statistics_during_period") {
      const id = (msg.statistic_ids as string[])[0];
      const first = opts.firsts?.[id];
      return Promise.resolve(
        first === undefined ? {} : { [id]: [{ start: first }] },
      );
    }
    if (msg.type === "recorder/statistic_during_period") {
      const id = msg.statistic_id as string;
      return Promise.resolve({ change: opts.changes?.[id] });
    }
    return Promise.resolve({});
  });
  return { callWS: mock as unknown as Hass["callWS"], calls };
}

const min = (n: number): number => n * 60_000;

describe("averageKeyOfItem", () => {
  it("maps the three average items", () => {
    expect(averageKeyOfItem("average_length")).toBe("length");
    expect(averageKeyOfItem("average_energy")).toBe("energy");
    expect(averageKeyOfItem("average_cost")).toBe("cost");
    expect(averageKeyOfItem("energy_month")).toBeUndefined();
    expect(averageKeyOfItem(undefined)).toBeUndefined();
  });
});

describe("averageStatPeriod", () => {
  it("has no period for the default, and the shared ones otherwise", () => {
    expect(averageStatPeriod(undefined)).toBeUndefined();
    expect(averageStatPeriod("total")).toBeUndefined();
    expect(averageStatPeriod("month")).toEqual({ calendar: "month" });
    expect(averageStatPeriod("7d")).toEqual({ days: 7 });
  });

  it("offers the period choices with the default first", () => {
    expect(AVERAGE_PERIOD_CHOICES[0]).toBe("total");
    expect(AVERAGE_PERIOD_CHOICES).toHaveLength(7);
  });
});

/** A controller whose update callback re-runs sync, like a card render. */
function controller(
  hass: Hass,
  sources: { count?: string; energy?: string; length?: string; cost?: string },
  visible: AverageKey[],
  choice?: "total" | "month" | "7d",
): AverageController {
  const run = (): void => {
    c.sync(hass, sources, new Set(visible), { lang: "en", choice });
  };
  const c = new AverageController(run);
  run();
  return c;
}

describe("AverageController", () => {
  it("learns when each series begins, then reads sum and count over the same window", async () => {
    const ws = statsWS({
      firsts: { [COUNT]: min(100), [ENERGY]: min(100) },
      changes: { [COUNT]: 4, [ENERGY]: 8 },
    });
    const hass = hassWith(ws.callWS, { [COUNT]: "10", [ENERGY]: "500" });
    const c = controller(hass, { count: COUNT, energy: ENERGY }, ["energy"]);
    await flush();
    // The first-statistic lookups are month, day and hour per series.
    expect(
      ws.calls.filter((m) => m.type === "recorder/statistics_during_period"),
    ).toHaveLength(6);
    const changes = ws.calls.filter(
      (m) => m.type === "recorder/statistic_during_period",
    );
    expect(changes).toHaveLength(2);
    const [countMsg, sumMsg] = changes;
    const window = (m: HassWsMessage) =>
      (m.fixed_period as { start_time: string }).start_time;
    expect(window(countMsg)).toBe(window(sumMsg));
    // The window begins where both series exist (and after their first hour).
    expect(Date.parse(window(countMsg))).toBeGreaterThanOrEqual(
      min(100) + 3600_000,
    );
    // No chosen period, so the window is fixed at the series' beginning.
    expect(c.snapshot.energy).toBe(2); // 8 / 4
    c.dispose();
  });

  it("starts at the later series' beginning", async () => {
    const ws = statsWS({
      firsts: { [COUNT]: min(50), [ENERGY]: min(500) },
      changes: { [COUNT]: 2, [ENERGY]: 6 },
    });
    const hass = hassWith(ws.callWS, { [COUNT]: "1", [ENERGY]: "2" });
    const c = controller(hass, { count: COUNT, energy: ENERGY }, ["energy"]);
    await flush();
    const change = ws.calls.find(
      (m) => m.type === "recorder/statistic_during_period",
    )!;
    expect(
      Date.parse((change.fixed_period as { start_time: string }).start_time),
    ).toBeGreaterThanOrEqual(min(500));
    c.dispose();
  });

  it("asks for the period itself when both series are older than it", async () => {
    const ws = statsWS({
      firsts: { [COUNT]: 0, [ENERGY]: 0 },
      changes: { [COUNT]: 1, [ENERGY]: 2 },
    });
    const hass = hassWith(ws.callWS, { [COUNT]: "1", [ENERGY]: "2" });
    const c = controller(
      hass,
      { count: COUNT, energy: ENERGY },
      ["energy"],
      "month",
    );
    await flush();
    const change = ws.calls.find(
      (m) => m.type === "recorder/statistic_during_period",
    )!;
    // The period's own form: stable key, resolved in Home Assistant's zone.
    expect(change.calendar).toEqual({ period: "month" });
    expect(change.fixed_period).toBeUndefined();
    c.dispose();
  });

  it("uses a fixed window when a series begins after the period", async () => {
    const ws = statsWS({
      firsts: { [COUNT]: Date.now() - 3 * 3600_000, [ENERGY]: 0 },
      changes: { [COUNT]: 1, [ENERGY]: 2 },
    });
    const hass = hassWith(ws.callWS, { [COUNT]: "1", [ENERGY]: "2" });
    const c = controller(
      hass,
      { count: COUNT, energy: ENERGY },
      ["energy"],
      "month",
    );
    await flush();
    const change = ws.calls.find(
      (m) => m.type === "recorder/statistic_during_period",
    )!;
    expect(change.calendar).toBeUndefined();
    expect(
      Date.parse((change.fixed_period as { start_time: string }).start_time),
    ).toBeGreaterThanOrEqual(Date.now() - 3 * 3600_000);
    c.dispose();
  });

  it("hides an average with no sessions, or a missing part", async () => {
    const ws = statsWS({
      firsts: { [COUNT]: min(10), [ENERGY]: min(10) },
      changes: { [COUNT]: 0, [ENERGY]: 8 },
    });
    const hass = hassWith(ws.callWS, { [COUNT]: "1", [ENERGY]: "2" });
    const c = controller(hass, { count: COUNT, energy: ENERGY }, ["energy"]);
    await flush();
    expect(c.snapshot.energy).toBeUndefined();
    c.dispose();
  });

  it("formats the average cost like the cost items", async () => {
    const ws = statsWS({
      firsts: { [COUNT]: min(10), [COST]: min(10) },
      changes: { [COUNT]: 2, [COST]: 50 },
    });
    const hass = {
      ...hassWith(ws.callWS, { [COUNT]: "1", [COST]: "100" }),
      config: { currency: "SEK" },
    } as Hass;
    const run = (): void => {
      c.sync(hass, { count: COUNT, cost: COST }, new Set(["cost"]), {
        lang: "sv",
      });
    };
    const c = new AverageController(run);
    run();
    await flush();
    expect(c.snapshot.cost?.text.replace(/\u00a0/g, " ")).toBe("25 kr");
    c.dispose();
  });

  it("requests hours and kWh whatever unit the sensors report", async () => {
    const BATHING = "sensor.bathing";
    for (const [bathUnit, energyUnit] of [
      ["min", "Wh"],
      ["h", "kWh"],
      ["s", "MWh"],
    ]) {
      const ws = statsWS({
        firsts: { [COUNT]: min(100), [BATHING]: min(100), [ENERGY]: min(100) },
        changes: { [COUNT]: 2, [BATHING]: 1, [ENERGY]: 4 },
      });
      const hass = hassWith(ws.callWS, {
        [COUNT]: "1",
        [BATHING]: "60",
        [ENERGY]: "9",
      });
      (
        hass.states[BATHING].attributes as Record<string, unknown>
      ).unit_of_measurement = bathUnit;
      (
        hass.states[ENERGY].attributes as Record<string, unknown>
      ).unit_of_measurement = energyUnit;
      const c = controller(
        hass,
        { count: COUNT, length: BATHING, energy: ENERGY },
        ["length", "energy"],
      );
      await flush();
      const changes = ws.calls.filter(
        (m) => m.type === "recorder/statistic_during_period",
      );
      const units = (id: string): unknown =>
        changes.find((m) => m.statistic_id === id)?.units;
      // The recorder converts per unit class, so the request is the same.
      expect(units(BATHING), bathUnit).toEqual({ duration: "h" });
      expect(units(ENERGY), energyUnit).toEqual({ energy: "kWh" });
      c.dispose();
    }
  });

  it("retries a failed first-statistic lookup after the retry delay", async () => {
    let fail = true;
    const calls: HassWsMessage[] = [];
    const callWS = vi.fn((msg: HassWsMessage) => {
      calls.push(msg);
      if (msg.type === "recorder/statistics_during_period") {
        return fail
          ? Promise.reject(new Error("boom"))
          : Promise.resolve({
              [COUNT]: [{ start: min(5) }],
              [ENERGY]: [{ start: min(5) }],
            });
      }
      if (msg.type === "recorder/statistic_during_period") {
        return Promise.resolve({ change: msg.statistic_id === COUNT ? 2 : 4 });
      }
      return Promise.resolve({});
    });
    const hass: Hass = {
      states: {
        [COUNT]: { entity_id: COUNT, state: "1", attributes: {} },
        [ENERGY]: { entity_id: ENERGY, state: "2", attributes: {} },
      },
      callWS: callWS as unknown as Hass["callWS"],
    } as unknown as Hass;
    let now = min(200);
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const run = (): void => {
      c.sync(
        hass,
        { count: COUNT, energy: ENERGY },
        new Set(["energy"]),
        {
          lang: "en",
        },
        now,
      );
    };
    const c = new AverageController(run);
    run();
    await flush();
    // The failure is not cached: nothing shows yet, but a retry is scheduled.
    expect(c.snapshot.energy).toBeUndefined();
    fail = false;
    now += 5 * 60_000;
    run();
    await flush();
    expect(c.snapshot.energy).toBe(2);
    c.dispose();
    vi.restoreAllMocks();
  });

  it("retries an empty first-statistic answer after the refresh interval", async () => {
    let hasData = false;
    const calls: HassWsMessage[] = [];
    const callWS = vi.fn((msg: HassWsMessage) => {
      calls.push(msg);
      if (msg.type === "recorder/statistics_during_period") {
        return Promise.resolve(
          hasData
            ? {
                [COUNT]: [{ start: min(5) }],
                [ENERGY]: [{ start: min(5) }],
              }
            : {},
        );
      }
      if (msg.type === "recorder/statistic_during_period") {
        return Promise.resolve({ change: msg.statistic_id === COUNT ? 2 : 4 });
      }
      return Promise.resolve({});
    });
    const hass: Hass = {
      states: {
        [COUNT]: { entity_id: COUNT, state: "1", attributes: {} },
        [ENERGY]: { entity_id: ENERGY, state: "2", attributes: {} },
      },
      callWS: callWS as unknown as Hass["callWS"],
    } as unknown as Hass;
    let now = min(200);
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const c = new AverageController(() => run());
    const run = (): void => {
      c.sync(
        hass,
        { count: COUNT, energy: ENERGY },
        new Set(["energy"]),
        { lang: "en" },
        now,
      );
    };
    const firstCalls = (): number =>
      calls.filter(
        (m) =>
          m.type === "recorder/statistics_during_period" &&
          (m.statistic_ids as string[])[0] === ENERGY,
      ).length;
    run();
    await flush();
    // An empty answer is not final: nothing shows yet.
    expect(c.snapshot.energy).toBeUndefined();
    const asked = firstCalls();
    now += min(1);
    run();
    await flush();
    // Not asked again on every update, only after the interval.
    expect(firstCalls()).toBe(asked);
    hasData = true;
    now += min(5);
    run();
    await flush();
    // The later value is used without a reload.
    expect(c.snapshot.energy).toBe(2);
    c.dispose();
    vi.restoreAllMocks();
  });

  it("revalidates a known start once a day and keeps it on an empty answer", async () => {
    let answer: "value" | "empty" = "value";
    const calls: HassWsMessage[] = [];
    let asks = 0;
    const callWS = vi.fn((msg: HassWsMessage) => {
      calls.push(msg);
      // A runaway retry loop must fail the test, not exhaust memory.
      if (msg.type === "recorder/statistics_during_period" && ++asks > 50) {
        return new Promise(() => {});
      }
      if (msg.type === "recorder/statistics_during_period") {
        return Promise.resolve(
          answer === "value"
            ? {
                [COUNT]: [{ start: min(5) }],
                [ENERGY]: [{ start: min(5) }],
              }
            : {},
        );
      }
      if (msg.type === "recorder/statistic_during_period") {
        return Promise.resolve({ change: msg.statistic_id === COUNT ? 2 : 4 });
      }
      return Promise.resolve({});
    });
    const hass: Hass = {
      states: {
        [COUNT]: { entity_id: COUNT, state: "1", attributes: {} },
        [ENERGY]: { entity_id: ENERGY, state: "2", attributes: {} },
      },
      callWS: callWS as unknown as Hass["callWS"],
    } as unknown as Hass;
    let now = min(200);
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const c = new AverageController(() => run());
    const run = (): void => {
      c.sync(
        hass,
        { count: COUNT, energy: ENERGY },
        new Set(["energy"]),
        {
          lang: "en",
        },
        now,
      );
    };
    const lookups = (): number =>
      calls.filter(
        (m) =>
          m.type === "recorder/statistics_during_period" &&
          m.period === "month" &&
          (m.statistic_ids as string[])[0] === ENERGY,
      ).length;
    run();
    await flush();
    expect(c.snapshot.energy).toBe(2);
    const asked = lookups();
    // A found moment is trusted for a day: six minutes later nothing is asked.
    answer = "empty";
    now += min(6);
    for (let i = 0; i < 20; i++) {
      run();
      await flush();
    }
    expect(lookups()).toBe(asked);
    // After a day it is revalidated once, not once per sync.
    now += 24 * 60 * min(1);
    for (let i = 0; i < 20; i++) {
      run();
      await flush();
    }
    expect(lookups()).toBe(asked + 1);
    // The known value is not lost by the empty answer.
    expect(c.snapshot.energy).toBe(2);
    c.dispose();
    vi.restoreAllMocks();
  });

  it("makes no request for a hidden average", () => {
    const ws = statsWS({});
    const hass = hassWith(ws.callWS, { [COUNT]: "1", [ENERGY]: "2" });
    const c = controller(hass, { count: COUNT, energy: ENERGY }, []);
    expect(ws.calls).toHaveLength(0);
    c.dispose();
  });
});
