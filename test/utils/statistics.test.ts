import { describe, it, expect, vi, afterEach } from "vitest";
import {
  StatisticTracker,
  fetchStatisticChange,
  periodKey,
  statisticRequest,
} from "../../src/utils/statistics";
import type { Hass } from "../../src/types";

const hassWith = (callWS?: Hass["callWS"]): Hass =>
  ({ states: {}, callWS }) as unknown as Hass;

/** Let the promise chain of a fetch settle (real timers only). */
const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

afterEach(() => {
  vi.useRealTimers();
});

describe("statisticRequest", () => {
  it("asks for the change of one statistic over a calendar week", () => {
    expect(statisticRequest("sensor.cost_total", { calendar: "week" })).toEqual(
      {
        type: "recorder/statistic_during_period",
        statistic_id: "sensor.cost_total",
        types: ["change"],
        calendar: { period: "week" },
      },
    );
  });

  it("supports calendar month and year", () => {
    for (const period of ["month", "year"] as const) {
      expect(
        statisticRequest("sensor.cost_total", { calendar: period }),
      ).toMatchObject({ calendar: { period } });
    }
  });

  it("uses a rolling window for the last N days", () => {
    expect(statisticRequest("sensor.cost_total", { days: 7 })).toEqual({
      type: "recorder/statistic_during_period",
      statistic_id: "sensor.cost_total",
      types: ["change"],
      rolling_window: { duration: { days: 7 } },
    });
  });
});

describe("fetchStatisticChange", () => {
  it("returns the change from the response", async () => {
    const callWS = vi.fn().mockResolvedValue({ change: 12.5 });
    expect(
      await fetchStatisticChange(hassWith(callWS), "sensor.cost_total", {
        calendar: "month",
      }),
    ).toBe(12.5);
    expect(callWS).toHaveBeenCalledWith(
      statisticRequest("sensor.cost_total", { calendar: "month" }),
    );
  });

  it("keeps a real zero as zero", async () => {
    const callWS = vi.fn().mockResolvedValue({ change: 0 });
    expect(
      await fetchStatisticChange(hassWith(callWS), "sensor.t", { days: 7 }),
    ).toBe(0);
  });

  it("returns null without websocket support", async () => {
    expect(
      await fetchStatisticChange(undefined, "sensor.t", { days: 7 }),
    ).toBeNull();
    expect(
      await fetchStatisticChange(hassWith(), "sensor.t", { days: 7 }),
    ).toBeNull();
  });

  it("returns null when the call rejects", async () => {
    const callWS = vi.fn().mockRejectedValue(new Error("boom"));
    expect(
      await fetchStatisticChange(hassWith(callWS), "sensor.t", { days: 7 }),
    ).toBeNull();
  });

  it("returns null when the statistic has no change", async () => {
    for (const res of [undefined, {}, { change: null }, { change: "x" }]) {
      const callWS = vi.fn().mockResolvedValue(res);
      expect(
        await fetchStatisticChange(hassWith(callWS), "sensor.t", { days: 7 }),
      ).toBeNull();
    }
  });
});

describe("periodKey", () => {
  it("changes at a calendar boundary but not inside one", () => {
    const mid = new Date(2026, 5, 17, 12);
    const later = new Date(2026, 5, 18, 9);
    expect(periodKey({ calendar: "month" }, mid)).toBe(
      periodKey({ calendar: "month" }, later),
    );
    expect(periodKey({ calendar: "month" }, new Date(2026, 6, 1))).not.toBe(
      periodKey({ calendar: "month" }, mid),
    );
    expect(periodKey({ calendar: "year" }, new Date(2026, 11, 31))).not.toBe(
      periodKey({ calendar: "year" }, new Date(2027, 0, 1)),
    );
  });

  it("starts the week on Monday", () => {
    // 2026-06-17 is a Wednesday; the following Sunday belongs to the same week,
    // the Monday after does not.
    const wed = new Date(2026, 5, 17);
    expect(periodKey({ calendar: "week" }, new Date(2026, 5, 21))).toBe(
      periodKey({ calendar: "week" }, wed),
    );
    expect(periodKey({ calendar: "week" }, new Date(2026, 5, 22))).not.toBe(
      periodKey({ calendar: "week" }, wed),
    );
  });

  it("keeps one key for a rolling window (it moves with the clock)", () => {
    expect(periodKey({ days: 7 }, new Date(2026, 5, 17))).toBe(
      periodKey({ days: 7 }, new Date(2026, 7, 3)),
    );
  });
});

/** A callWS whose answers are resolved by the test, in any order. */
function deferredWS(): {
  callWS: ReturnType<typeof vi.fn>;
  resolve: (i: number, value: unknown) => void;
  reject: (i: number, err: unknown) => void;
  calls: () => number;
} {
  const pending: Array<{
    resolve: (v: unknown) => void;
    reject: (e: unknown) => void;
  }> = [];
  const callWS = vi.fn(
    () =>
      new Promise((resolve, reject) => {
        pending.push({ resolve, reject });
      }),
  );
  return {
    callWS: callWS as unknown as ReturnType<typeof vi.fn>,
    resolve: (i, value) => pending[i].resolve(value),
    reject: (i, err) => pending[i].reject(err),
    calls: () => pending.length,
  };
}

describe("StatisticTracker", () => {
  const week = {
    statisticId: "sensor.total",
    period: { calendar: "week" } as const,
  };
  const now = new Date(2026, 5, 17, 12).getTime();

  it("requests once for an unchanged query", async () => {
    const ws = deferredWS();
    const tr = new StatisticTracker(() => {});
    tr.sync(
      hassWith(ws.callWS as unknown as Hass["callWS"]),
      "week",
      week,
      now,
    );
    tr.sync(
      hassWith(ws.callWS as unknown as Hass["callWS"]),
      "week",
      week,
      now + 1,
    );
    expect(ws.calls()).toBe(1);
    ws.resolve(0, { change: 5 });
    await flush();
    expect(tr.value("week")).toBe(5);
    tr.dispose();
  });

  it("refetches when the token changes, throttled by minInterval", async () => {
    vi.useFakeTimers();
    const ws = deferredWS();
    const tr = new StatisticTracker(() => {}, { minInterval: 10_000 });
    const hass = hassWith(ws.callWS as unknown as Hass["callWS"]);
    tr.sync(hass, "week", { ...week, token: "1" }, now);
    ws.resolve(0, { change: 5 });
    await vi.advanceTimersByTimeAsync(0);
    tr.sync(hass, "week", { ...week, token: "2" }, now + 1_000);
    expect(ws.calls()).toBe(1); // throttled
    await vi.advanceTimersByTimeAsync(9_000);
    expect(ws.calls()).toBe(2); // fired when the throttle expired
    tr.dispose();
  });

  it("drops a late answer for an older identity", async () => {
    vi.useFakeTimers();
    const ws = deferredWS();
    const tr = new StatisticTracker(() => {}, { minInterval: 0 });
    const hass = hassWith(ws.callWS as unknown as Hass["callWS"]);
    tr.sync(hass, "week", { ...week, token: "old" }, now);
    tr.sync(hass, "week", { ...week, token: "new" }, now + 1);
    expect(ws.calls()).toBe(1); // second waits while the first is in flight
    ws.resolve(0, { change: 5 });
    await vi.advanceTimersByTimeAsync(0);
    expect(ws.calls()).toBe(2); // the newer identity is fetched
    ws.resolve(1, { change: 20 });
    await vi.advanceTimersByTimeAsync(0);
    expect(tr.value("week")).toBe(20);
    tr.dispose();
  });

  it("keeps the last value on error within a period", async () => {
    const ws = deferredWS();
    const tr = new StatisticTracker(() => {}, { minInterval: 0 });
    const hass = hassWith(ws.callWS as unknown as Hass["callWS"]);
    tr.sync(hass, "week", { ...week, token: "1" }, now);
    ws.resolve(0, { change: 5 });
    await flush();
    tr.sync(hass, "week", { ...week, token: "2" }, now + 1);
    ws.reject(1, new Error("boom"));
    await flush();
    expect(tr.failed("week")).toBe(true);
    expect(tr.value("week")).toBe(5);
    tr.dispose();
  });

  it("drops the value at a period shift, so an error cannot keep it", async () => {
    const ws = deferredWS();
    const tr = new StatisticTracker(() => {}, { minInterval: 0 });
    const hass = hassWith(ws.callWS as unknown as Hass["callWS"]);
    tr.sync(hass, "month", week, now);
    ws.resolve(0, { change: 5 });
    await flush();
    expect(tr.value("month")).toBe(5);
    // Next month: the old 5 must not survive, even before the new answer.
    const nextMonth = new Date(2026, 6, 1).getTime();
    tr.sync(hass, "month", week, nextMonth);
    expect(tr.value("month")).toBeUndefined();
    ws.reject(1, new Error("boom"));
    await flush();
    expect(tr.value("month")).toBeUndefined();
    tr.dispose();
  });

  describe("when the statistic changes", () => {
    const a = {
      statisticId: "sensor.a",
      period: { calendar: "month" } as const,
    };
    const b = {
      statisticId: "sensor.b",
      period: { calendar: "month" } as const,
    };

    it("starts empty and shows the new statistic's answer", async () => {
      const ws = deferredWS();
      const tr = new StatisticTracker(() => {}, { minInterval: 0 });
      const hass = hassWith(ws.callWS as unknown as Hass["callWS"]);
      tr.sync(hass, "month", a, now);
      ws.resolve(0, { change: 5 });
      await flush();
      tr.sync(hass, "month", b, now + 1);
      expect(tr.value("month")).toBeUndefined();
      ws.resolve(1, { change: 7 });
      await flush();
      expect(tr.value("month")).toBe(7);
      tr.dispose();
    });

    it("stays empty when the new statistic has no change", async () => {
      const ws = deferredWS();
      const tr = new StatisticTracker(() => {}, { minInterval: 0 });
      const hass = hassWith(ws.callWS as unknown as Hass["callWS"]);
      tr.sync(hass, "month", a, now);
      ws.resolve(0, { change: 5 });
      await flush();
      tr.sync(hass, "month", b, now + 1);
      ws.resolve(1, { change: null });
      await flush();
      expect(tr.value("month")).toBeUndefined();
      tr.dispose();
    });

    it("stays empty when the new statistic call fails", async () => {
      const ws = deferredWS();
      const tr = new StatisticTracker(() => {}, { minInterval: 0 });
      const hass = hassWith(ws.callWS as unknown as Hass["callWS"]);
      tr.sync(hass, "month", a, now);
      ws.resolve(0, { change: 5 });
      await flush();
      tr.sync(hass, "month", b, now + 1);
      ws.reject(1, new Error("boom"));
      await flush();
      expect(tr.failed("month")).toBe(true);
      expect(tr.value("month")).toBeUndefined();
      tr.dispose();
    });

    it("ignores a late answer from the old statistic", async () => {
      const ws = deferredWS();
      const tr = new StatisticTracker(() => {}, { minInterval: 0 });
      const hass = hassWith(ws.callWS as unknown as Hass["callWS"]);
      tr.sync(hass, "month", a, now);
      tr.sync(hass, "month", b, now + 1); // waits while a is in flight
      ws.resolve(0, { change: 5 }); // the old statistic answers late
      await flush();
      expect(tr.value("month")).toBeUndefined();
      ws.resolve(1, { change: 7 });
      await flush();
      expect(tr.value("month")).toBe(7);
      tr.dispose();
    });

    it("keeps the value when only the token changes", async () => {
      const ws = deferredWS();
      const tr = new StatisticTracker(() => {}, { minInterval: 0 });
      const hass = hassWith(ws.callWS as unknown as Hass["callWS"]);
      tr.sync(hass, "month", { ...a, token: "1" }, now);
      ws.resolve(0, { change: 5 });
      await flush();
      tr.sync(hass, "month", { ...a, token: "2" }, now + 1);
      expect(tr.value("month")).toBe(5);
      tr.dispose();
    });
  });

  it("clears when the query disappears", async () => {
    const ws = deferredWS();
    const tr = new StatisticTracker(() => {});
    tr.sync(
      hassWith(ws.callWS as unknown as Hass["callWS"]),
      "week",
      week,
      now,
    );
    ws.resolve(0, { change: 5 });
    await flush();
    tr.sync(
      hassWith(ws.callWS as unknown as Hass["callWS"]),
      "week",
      undefined,
      now,
    );
    expect(tr.value("week")).toBeUndefined();
    tr.dispose();
  });

  it("revalidates a settled query so lagging statistics catch up", async () => {
    vi.useFakeTimers();
    const ws = deferredWS();
    const tr = new StatisticTracker(() => {}, {
      refreshInterval: 5 * 60_000,
    });
    tr.sync(
      hassWith(ws.callWS as unknown as Hass["callWS"]),
      "week",
      week,
      now,
    );
    ws.resolve(0, { change: 5 });
    await vi.advanceTimersByTimeAsync(0);
    expect(ws.calls()).toBe(1);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(ws.calls()).toBe(2); // no hass change needed
    ws.resolve(1, { change: 6 });
    await vi.advanceTimersByTimeAsync(0);
    expect(tr.value("week")).toBe(6);
    tr.dispose();
  });

  it("stops fetching after dispose", async () => {
    vi.useFakeTimers();
    const ws = deferredWS();
    const tr = new StatisticTracker(() => {});
    tr.sync(
      hassWith(ws.callWS as unknown as Hass["callWS"]),
      "week",
      week,
      now,
    );
    ws.resolve(0, { change: 5 });
    await vi.advanceTimersByTimeAsync(0);
    tr.dispose();
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    expect(ws.calls()).toBe(1);
  });
});
