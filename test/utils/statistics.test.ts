import { describe, it, expect, vi, afterEach } from "vitest";
import {
  StatisticTracker,
  fetchStatisticChange,
  firstStatisticTime,
  lastIncreaseTime,
  periodKey,
  statisticRequest,
  type StatisticPeriod,
} from "../../src/utils/statistics";
import type { Hass, HassWsMessage } from "../../src/types";

const hassWith = (callWS?: Hass["callWS"]): Hass =>
  ({ states: {}, callWS }) as unknown as Hass;

afterEach(() => {
  vi.useRealTimers();
});

describe("statisticRequest", () => {
  for (const [start, sent] of [
    ["16:00:00", "16:00:00"],
    ["16:00:01", "16:00:00"],
    ["16:04:59", "16:00:00"],
    ["16:05:00", "16:05:00"],
    ["16:07:30", "16:05:00"],
    ["16:59:59", "16:55:00"],
  ]) {
    it(`sends a fixed start at ${start} as ${sent}`, () => {
      const end = Date.parse("2026-12-21T18:08:38Z");
      expect(
        statisticRequest("sensor.cost_total", {
          fixed: { start: Date.parse(`2026-12-21T${start}Z`), end },
        }).fixed_period,
      ).toEqual({
        start_time: `2026-12-21T${sent}.000Z`,
        end_time: "2026-12-21T18:08:38.000Z",
      });
    });
  }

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

  it("sends no period for the whole statistics range", () => {
    // The recorder sums since statistics began when no period is given, which
    // is what makes a reset sensor lose nothing.
    expect(statisticRequest("sensor.records", { all: true })).toEqual({
      type: "recorder/statistic_during_period",
      statistic_id: "sensor.records",
      types: ["change"],
    });
  });

  it("asks for a display unit by unit class when given one", () => {
    expect(
      statisticRequest(
        "sensor.energy",
        { calendar: "month" },
        { energy: "kWh" },
      ),
    ).toEqual({
      type: "recorder/statistic_during_period",
      statistic_id: "sensor.energy",
      types: ["change"],
      units: { energy: "kWh" },
      calendar: { period: "month" },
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
    ).toEqual({ status: "value", value: 12.5 });
    expect(callWS).toHaveBeenCalledWith(
      statisticRequest("sensor.cost_total", { calendar: "month" }),
    );
  });

  it("keeps a real zero as zero", async () => {
    const callWS = vi.fn().mockResolvedValue({ change: 0 });
    expect(
      await fetchStatisticChange(hassWith(callWS), "sensor.t", { days: 7 }),
    ).toEqual({ status: "value", value: 0 });
  });

  it("reports an error without websocket support", async () => {
    expect(
      await fetchStatisticChange(undefined, "sensor.t", { days: 7 }),
    ).toEqual({ status: "error" });
    expect(
      await fetchStatisticChange(hassWith(), "sensor.t", { days: 7 }),
    ).toEqual({ status: "error" });
  });

  it("reports an error when the call rejects", async () => {
    const callWS = vi.fn().mockRejectedValue(new Error("boom"));
    expect(
      await fetchStatisticChange(hassWith(callWS), "sensor.t", { days: 7 }),
    ).toEqual({ status: "error" });
  });

  it("reports an empty answer when the statistic has no change", async () => {
    for (const res of [
      undefined,
      {},
      { change: null },
      { change: "x" },
      { change: NaN },
    ]) {
      const callWS = vi.fn().mockResolvedValue(res);
      expect(
        await fetchStatisticChange(hassWith(callWS), "sensor.t", { days: 7 }),
      ).toEqual({ status: "empty" });
    }
  });
});

describe("lastIncreaseTime", () => {
  it("covers a whole DST day when narrowing to the hour", async () => {
    // 2026-10-25 is the autumn shift in Stockholm: 25 hours long.
    const messages: HassWsMessage[] = [];
    const callWS = vi.fn((msg: HassWsMessage) => {
      messages.push(msg);
      const id = (msg.statistic_ids as string[])[0];
      if (msg.period === "day") {
        return Promise.resolve({
          [id]: [{ start: Date.parse("2026-10-25T00:00:00+02:00"), change: 1 }],
        });
      }
      return Promise.resolve({
        [id]: [{ start: Date.parse("2026-10-25T10:00:00+01:00"), change: 1 }],
      });
    });
    const hass = {
      states: {},
      config: { time_zone: "Europe/Stockholm" },
      callWS,
    } as unknown as Hass;
    const answer = await lastIncreaseTime(
      hass,
      "sensor.records",
      Date.parse("2026-10-27T12:00:00Z"),
    );
    expect(answer.at).toBe(Date.parse("2026-10-25T11:00:00+01:00"));
    const hour = messages.find((m) => m.period === "hour")!;
    // The next local midnight, 25 hours after the day began.
    expect(Date.parse(hour.end_time as string)).toBe(
      Date.parse("2026-10-26T00:00:00+01:00"),
    );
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

  it("keeps one key for the whole range (it has no boundary)", () => {
    expect(periodKey({ all: true }, new Date(2026, 5, 17))).toBe(
      periodKey({ all: true }, new Date(2027, 0, 1)),
    );
  });
});

// The calendar belongs to Home Assistant, not the browser: these instants
// straddle a week/month/year boundary in the given zone. The expected keys were
// computed independently with Python's zoneinfo (Monday-based weeks, 0-based
// month in the key).
const ZONE_CASES: Array<
  [string, "week" | "month" | "year", string, string, string, string]
> = [
  [
    "Europe/Stockholm",
    "week",
    "2026-06-21T21:30:00Z",
    "2026-06-21T22:30:00Z",
    "week:2026-5-15",
    "week:2026-5-22",
  ],
  [
    "Europe/Stockholm",
    "month",
    "2026-06-30T21:30:00Z",
    "2026-06-30T22:30:00Z",
    "month:2026-5",
    "month:2026-6",
  ],
  [
    "Europe/Stockholm",
    "year",
    "2026-12-31T22:30:00Z",
    "2026-12-31T23:30:00Z",
    "year:2026",
    "year:2027",
  ],
  [
    "Europe/Stockholm",
    "week",
    "2026-10-25T22:30:00Z",
    "2026-10-25T23:30:00Z",
    "week:2026-9-19",
    "week:2026-9-26",
  ],
  [
    "Europe/Stockholm",
    "week",
    "2026-09-27T21:30:00Z",
    "2026-09-27T22:30:00Z",
    "week:2026-8-21",
    "week:2026-8-28",
  ],
  [
    "Europe/Stockholm",
    "week",
    "2026-11-01T22:30:00Z",
    "2026-11-01T23:30:00Z",
    "week:2026-9-26",
    "week:2026-10-2",
  ],
  [
    "America/Los_Angeles",
    "week",
    "2026-06-22T06:30:00Z",
    "2026-06-22T07:30:00Z",
    "week:2026-5-15",
    "week:2026-5-22",
  ],
  [
    "America/Los_Angeles",
    "month",
    "2026-07-01T06:30:00Z",
    "2026-07-01T07:30:00Z",
    "month:2026-5",
    "month:2026-6",
  ],
  [
    "America/Los_Angeles",
    "year",
    "2027-01-01T07:30:00Z",
    "2027-01-01T08:30:00Z",
    "year:2026",
    "year:2027",
  ],
  [
    "America/Los_Angeles",
    "week",
    "2026-10-26T06:30:00Z",
    "2026-10-26T07:30:00Z",
    "week:2026-9-19",
    "week:2026-9-26",
  ],
  [
    "America/Los_Angeles",
    "week",
    "2026-09-28T06:30:00Z",
    "2026-09-28T07:30:00Z",
    "week:2026-8-21",
    "week:2026-8-28",
  ],
  [
    "America/Los_Angeles",
    "week",
    "2026-11-02T07:30:00Z",
    "2026-11-02T08:30:00Z",
    "week:2026-9-26",
    "week:2026-10-2",
  ],
  [
    "Pacific/Auckland",
    "week",
    "2026-06-21T11:30:00Z",
    "2026-06-21T12:30:00Z",
    "week:2026-5-15",
    "week:2026-5-22",
  ],
  [
    "Pacific/Auckland",
    "month",
    "2026-06-30T11:30:00Z",
    "2026-06-30T12:30:00Z",
    "month:2026-5",
    "month:2026-6",
  ],
  [
    "Pacific/Auckland",
    "year",
    "2026-12-31T10:30:00Z",
    "2026-12-31T11:30:00Z",
    "year:2026",
    "year:2027",
  ],
  [
    "Pacific/Auckland",
    "week",
    "2026-10-25T10:30:00Z",
    "2026-10-25T11:30:00Z",
    "week:2026-9-19",
    "week:2026-9-26",
  ],
  [
    "Pacific/Auckland",
    "week",
    "2026-09-27T10:30:00Z",
    "2026-09-27T11:30:00Z",
    "week:2026-8-21",
    "week:2026-8-28",
  ],
  [
    "Pacific/Auckland",
    "week",
    "2026-11-01T10:30:00Z",
    "2026-11-01T11:30:00Z",
    "week:2026-9-26",
    "week:2026-10-2",
  ],
];

describe("periodKey in Home Assistant's time zone", () => {
  it.each(ZONE_CASES)(
    "shifts at the %s boundary for %s",
    (zone, calendar, beforeIso, afterIso, beforeKey, afterKey) => {
      const period: StatisticPeriod = { calendar };
      expect(periodKey(period, new Date(beforeIso), zone)).toBe(beforeKey);
      expect(periodKey(period, new Date(afterIso), zone)).toBe(afterKey);
    },
  );

  it("uses the HA zone, not the browser's, when they disagree", () => {
    // Monday 00:30 in Auckland, still Sunday afternoon in Stockholm and LA.
    const at = new Date("2026-06-21T12:30:00Z");
    expect(periodKey({ calendar: "week" }, at, "Europe/Stockholm")).toBe(
      "week:2026-5-15",
    );
    expect(periodKey({ calendar: "week" }, at, "America/Los_Angeles")).toBe(
      "week:2026-5-15",
    );
    expect(periodKey({ calendar: "week" }, at, "Pacific/Auckland")).toBe(
      "week:2026-5-22",
    );
  });

  it("falls back to the browser's zone when the HA zone is missing or invalid", () => {
    const browser = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const at = new Date("2026-06-21T22:30:00Z");
    const periods: StatisticPeriod[] = [
      { calendar: "week" },
      { calendar: "month" },
      { calendar: "year" },
      { days: 7 },
    ];
    for (const period of periods) {
      const expected = periodKey(period, at, browser);
      expect(periodKey(period, at)).toBe(expected);
      expect(periodKey(period, at, "Not/AZone")).toBe(expected);
    }
  });

  it("changes the year key but not the week key at a new year mid-week", () => {
    // 2026-12-31 is a Thursday; 2027-01-01 a Friday, same week.
    const before = new Date("2026-12-31T22:30:00Z");
    const after = new Date("2026-12-31T23:30:00Z");
    expect(periodKey({ calendar: "year" }, before, "Europe/Stockholm")).toBe(
      "year:2026",
    );
    expect(periodKey({ calendar: "year" }, after, "Europe/Stockholm")).toBe(
      "year:2027",
    );
    expect(periodKey({ calendar: "week" }, before, "Europe/Stockholm")).toBe(
      periodKey({ calendar: "week" }, after, "Europe/Stockholm"),
    );
  });
});

/** A callWS whose answers are resolved by the test, in any order. */
function deferredWS(): {
  callWS: Hass["callWS"];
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
    callWS: callWS as unknown as Hass["callWS"],
    resolve: (i, value) => pending[i].resolve(value),
    reject: (i, err) => pending[i].reject(err),
    calls: () => pending.length,
  };
}

/** Answer the pending call `i` according to a matrix outcome. */
function answer(
  ws: ReturnType<typeof deferredWS>,
  i: number,
  outcome: "value" | "none" | "error",
  value = 9,
): void {
  if (outcome === "error") ws.reject(i, new Error("boom"));
  else
    ws.resolve(i, outcome === "value" ? { change: value } : { change: null });
}

describe("StatisticTracker", () => {
  const week = {
    statisticId: "sensor.total",
    period: { calendar: "week" } as const,
  };

  it("requests once for an unchanged query", async () => {
    vi.useFakeTimers();
    const ws = deferredWS();
    const tr = new StatisticTracker(() => {});
    const hass = hassWith(ws.callWS as unknown as Hass["callWS"]);
    tr.sync(hass, "week", week);
    tr.sync(hass, "week", week);
    expect(ws.calls()).toBe(1);
    ws.resolve(0, { change: 5 });
    await vi.advanceTimersByTimeAsync(0);
    expect(tr.value("week")).toBe(5);
    tr.dispose();
  });

  it("refetches when the token changes, throttled by minInterval", async () => {
    vi.useFakeTimers();
    const ws = deferredWS();
    const tr = new StatisticTracker(() => {}, { minInterval: 10_000 });
    const hass = hassWith(ws.callWS as unknown as Hass["callWS"]);
    tr.sync(hass, "week", { ...week, token: "1" });
    ws.resolve(0, { change: 5 });
    await vi.advanceTimersByTimeAsync(0);
    tr.sync(hass, "week", { ...week, token: "2" });
    expect(ws.calls()).toBe(1); // throttled
    await vi.advanceTimersByTimeAsync(10_000);
    expect(ws.calls()).toBe(2); // fired when the throttle expired
    tr.dispose();
  });

  it("drops a late answer for an older identity", async () => {
    vi.useFakeTimers();
    const ws = deferredWS();
    const tr = new StatisticTracker(() => {}, { minInterval: 0 });
    const hass = hassWith(ws.callWS as unknown as Hass["callWS"]);
    tr.sync(hass, "week", { ...week, token: "old" });
    tr.sync(hass, "week", { ...week, token: "new" });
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
    vi.useFakeTimers();
    const ws = deferredWS();
    const tr = new StatisticTracker(() => {}, { minInterval: 0 });
    const hass = hassWith(ws.callWS as unknown as Hass["callWS"]);
    tr.sync(hass, "week", { ...week, token: "1" });
    ws.resolve(0, { change: 5 });
    await vi.advanceTimersByTimeAsync(0);
    tr.sync(hass, "week", { ...week, token: "2" });
    ws.reject(1, new Error("boom"));
    await vi.advanceTimersByTimeAsync(0);
    expect(tr.failed("week")).toBe(true);
    expect(tr.value("week")).toBe(5);
    tr.dispose();
  });

  it("drops the value at a period shift, so an error cannot keep it", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 5, 30, 23, 59, 50));
    const ws = deferredWS();
    const tr = new StatisticTracker(() => {}, { minInterval: 0 });
    const hass = hassWith(ws.callWS as unknown as Hass["callWS"]);
    tr.sync(hass, "month", {
      statisticId: "sensor.total",
      period: { calendar: "month" },
    });
    ws.resolve(0, { change: 5 });
    await vi.advanceTimersByTimeAsync(0);
    expect(tr.value("month")).toBe(5);
    // Next month: the old 5 must not survive, even before the new answer.
    vi.setSystemTime(new Date(2026, 6, 1, 0, 0, 10));
    tr.sync(hass, "month", {
      statisticId: "sensor.total",
      period: { calendar: "month" },
    });
    expect(tr.value("month")).toBeUndefined();
    ws.reject(1, new Error("boom"));
    await vi.advanceTimersByTimeAsync(0);
    expect(tr.value("month")).toBeUndefined();
    tr.dispose();
  });

  it("clears when the query disappears", async () => {
    vi.useFakeTimers();
    const ws = deferredWS();
    const tr = new StatisticTracker(() => {});
    const hass = hassWith(ws.callWS as unknown as Hass["callWS"]);
    tr.sync(hass, "week", week);
    ws.resolve(0, { change: 5 });
    await vi.advanceTimersByTimeAsync(0);
    tr.sync(hass, "week", undefined);
    expect(tr.value("week")).toBeUndefined();
    tr.dispose();
  });

  it("revalidates a settled query so lagging statistics catch up", async () => {
    vi.useFakeTimers();
    const ws = deferredWS();
    const tr = new StatisticTracker(() => {}, { refreshInterval: 5 * 60_000 });
    const hass = hassWith(ws.callWS as unknown as Hass["callWS"]);
    tr.sync(hass, "week", week);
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
    const hass = hassWith(ws.callWS as unknown as Hass["callWS"]);
    tr.sync(hass, "week", week);
    ws.resolve(0, { change: 5 });
    await vi.advanceTimersByTimeAsync(0);
    tr.dispose();
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    expect(ws.calls()).toBe(1);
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
      vi.useFakeTimers();
      const ws = deferredWS();
      const tr = new StatisticTracker(() => {}, { minInterval: 0 });
      const hass = hassWith(ws.callWS as unknown as Hass["callWS"]);
      tr.sync(hass, "month", a);
      ws.resolve(0, { change: 5 });
      await vi.advanceTimersByTimeAsync(0);
      tr.sync(hass, "month", b);
      expect(tr.value("month")).toBeUndefined();
      ws.resolve(1, { change: 7 });
      await vi.advanceTimersByTimeAsync(0);
      expect(tr.value("month")).toBe(7);
      tr.dispose();
    });

    it("stays empty when the new statistic has no change", async () => {
      vi.useFakeTimers();
      const ws = deferredWS();
      const tr = new StatisticTracker(() => {}, { minInterval: 0 });
      const hass = hassWith(ws.callWS as unknown as Hass["callWS"]);
      tr.sync(hass, "month", a);
      ws.resolve(0, { change: 5 });
      await vi.advanceTimersByTimeAsync(0);
      tr.sync(hass, "month", b);
      ws.resolve(1, { change: null });
      await vi.advanceTimersByTimeAsync(0);
      expect(tr.value("month")).toBeUndefined();
      tr.dispose();
    });

    it("stays empty when the new statistic call fails", async () => {
      vi.useFakeTimers();
      const ws = deferredWS();
      const tr = new StatisticTracker(() => {}, { minInterval: 0 });
      const hass = hassWith(ws.callWS as unknown as Hass["callWS"]);
      tr.sync(hass, "month", a);
      ws.resolve(0, { change: 5 });
      await vi.advanceTimersByTimeAsync(0);
      tr.sync(hass, "month", b);
      ws.reject(1, new Error("boom"));
      await vi.advanceTimersByTimeAsync(0);
      expect(tr.failed("month")).toBe(true);
      expect(tr.value("month")).toBeUndefined();
      tr.dispose();
    });

    it("ignores a late answer from the old statistic", async () => {
      vi.useFakeTimers();
      const ws = deferredWS();
      const tr = new StatisticTracker(() => {}, { minInterval: 0 });
      const hass = hassWith(ws.callWS as unknown as Hass["callWS"]);
      tr.sync(hass, "month", a);
      tr.sync(hass, "month", b); // waits while a is in flight
      ws.resolve(0, { change: 5 }); // the old statistic answers late
      await vi.advanceTimersByTimeAsync(0);
      expect(tr.value("month")).toBeUndefined();
      ws.resolve(1, { change: 7 });
      await vi.advanceTimersByTimeAsync(0);
      expect(tr.value("month")).toBe(7);
      tr.dispose();
    });

    it("keeps the value when only the token changes", async () => {
      vi.useFakeTimers();
      const ws = deferredWS();
      const tr = new StatisticTracker(() => {}, { minInterval: 0 });
      const hass = hassWith(ws.callWS as unknown as Hass["callWS"]);
      tr.sync(hass, "month", { ...a, token: "1" });
      ws.resolve(0, { change: 5 });
      await vi.advanceTimersByTimeAsync(0);
      tr.sync(hass, "month", { ...a, token: "2" });
      expect(tr.value("month")).toBe(5);
      tr.dispose();
    });
  });

  describe("period shift in Home Assistant's time zone", () => {
    const shiftCases: Array<
      [string, "week" | "month" | "year", string, string]
    > = [
      [
        "Europe/Stockholm",
        "week",
        "2026-06-21T21:30:00Z",
        "2026-06-21T22:30:00Z",
      ],
      [
        "Europe/Stockholm",
        "month",
        "2026-06-30T21:30:00Z",
        "2026-06-30T22:30:00Z",
      ],
      [
        "Europe/Stockholm",
        "year",
        "2026-12-31T22:30:00Z",
        "2026-12-31T23:30:00Z",
      ],
      [
        "America/Los_Angeles",
        "week",
        "2026-06-22T06:30:00Z",
        "2026-06-22T07:30:00Z",
      ],
      [
        "America/Los_Angeles",
        "month",
        "2026-07-01T06:30:00Z",
        "2026-07-01T07:30:00Z",
      ],
      [
        "America/Los_Angeles",
        "year",
        "2027-01-01T07:30:00Z",
        "2027-01-01T08:30:00Z",
      ],
      [
        "Pacific/Auckland",
        "week",
        "2026-06-21T11:30:00Z",
        "2026-06-21T12:30:00Z",
      ],
      [
        "Pacific/Auckland",
        "month",
        "2026-06-30T11:30:00Z",
        "2026-06-30T12:30:00Z",
      ],
      [
        "Pacific/Auckland",
        "year",
        "2026-12-31T10:30:00Z",
        "2026-12-31T11:30:00Z",
      ],
    ];

    it.each(shiftCases)(
      "clears the value across the shift in %s (%s), even when the refetch fails",
      async (zone, calendar, beforeIso, afterIso) => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(beforeIso));
        const ws = deferredWS();
        const tr = new StatisticTracker(() => {}, { minInterval: 0 });
        const hass = {
          states: {},
          callWS: ws.callWS,
          config: { time_zone: zone },
        } as unknown as Hass;
        const q = {
          statisticId: "sensor.total",
          period: { calendar } as StatisticPeriod,
        };
        tr.sync(hass, "s", q);
        ws.resolve(0, { change: 5 });
        await vi.advanceTimersByTimeAsync(0);
        expect(tr.value("s")).toBe(5);
        vi.setSystemTime(new Date(afterIso));
        tr.sync(hass, "s", q);
        expect(tr.value("s")).toBeUndefined();
        ws.reject(1, new Error("boom"));
        await vi.advanceTimersByTimeAsync(0);
        expect(tr.value("s")).toBeUndefined();
        tr.dispose();
      },
    );

    it("keeps a rolling window's value across an error (no shift)", async () => {
      vi.useFakeTimers();
      const ws = deferredWS();
      const tr = new StatisticTracker(() => {}, { minInterval: 0 });
      const hass = {
        states: {},
        callWS: ws.callWS,
        config: { time_zone: "Pacific/Auckland" },
      } as unknown as Hass;
      tr.sync(hass, "s", {
        statisticId: "sensor.total",
        period: { days: 7 },
      });
      ws.resolve(0, { change: 5 });
      await vi.advanceTimersByTimeAsync(0);
      tr.sync(hass, "s", {
        statisticId: "sensor.total",
        period: { days: 7 },
        token: "2",
      });
      ws.reject(1, new Error("boom"));
      await vi.advanceTimersByTimeAsync(0);
      expect(tr.value("s")).toBe(5);
      tr.dispose();
    });
  });
});

// ---- period shift matrix ----
//
// {week, month, year, rolling 7 days} x {sync, fetchTimer, refreshTimer, late
// answer} x {answer with a value, no value, error}.
//
// For a calendar period the kept amount must be gone as soon as the shift is
// noticed, whatever the next answer is; for a rolling window there is no shift
// and an error keeps the last value.

type PeriodName = "week" | "month" | "year" | "7d";
type Path = "sync" | "fetchTimer" | "refreshTimer" | "late";
type Outcome = "value" | "none" | "error";

const PERIOD_SPEC: Record<PeriodName, StatisticPeriod> = {
  week: { calendar: "week" },
  month: { calendar: "month" },
  year: { calendar: "year" },
  "7d": { days: 7 },
};

// Ten seconds before the boundary, so the timers below land after it.
const SHIFT_START: Record<Exclude<PeriodName, "7d">, Date> = {
  week: new Date(2026, 5, 21, 23, 59, 50),
  month: new Date(2026, 5, 30, 23, 59, 50),
  year: new Date(2026, 11, 31, 23, 59, 50),
};
const ROLL_START = new Date(2026, 5, 17, 12, 0, 0);

const matrix: Array<[PeriodName, Path, Outcome]> = [];
for (const period of ["week", "month", "year", "7d"] as const) {
  for (const path of ["sync", "fetchTimer", "refreshTimer", "late"] as const) {
    for (const outcome of ["value", "none", "error"] as const) {
      matrix.push([period, path, outcome]);
    }
  }
}

describe("StatisticTracker period shift matrix", () => {
  it.each(matrix)("%s / %s / %s", async (period, path, outcome) => {
    vi.useFakeTimers();
    const shifting = period !== "7d";
    const start = shifting ? SHIFT_START[period as "week"] : ROLL_START;
    vi.setSystemTime(start);
    const ws = deferredWS();
    const tr = new StatisticTracker(() => {}, {
      minInterval: path === "fetchTimer" ? 15_000 : 0,
      refreshInterval: 60_000,
    });
    const hass = hassWith(ws.callWS as unknown as Hass["callWS"]);
    const q = { statisticId: "sensor.total", period: PERIOD_SPEC[period] };

    // A first value, as if shown before the boundary.
    tr.sync(hass, "s", q);
    ws.resolve(0, { change: 5 });
    await vi.advanceTimersByTimeAsync(0);
    expect(tr.value("s")).toBe(5);

    if (path === "late") {
      // A second request goes out before the boundary and answers after it.
      tr.sync(hass, "s", { ...q, token: "2" });
      expect(ws.calls()).toBe(2);
      vi.setSystemTime(start.getTime() + 11_000);
      answer(ws, 1, outcome);
      await vi.advanceTimersByTimeAsync(0);
      if (shifting) {
        // The answer is not trusted for the old period; the current one is
        // asked again and its answer is shown.
        expect(tr.value("s")).toBeUndefined();
        expect(ws.calls()).toBe(3);
        ws.resolve(2, { change: 9 });
        await vi.advanceTimersByTimeAsync(0);
        expect(tr.value("s")).toBe(9);
      } else {
        // No shift: the answer applies, and an error keeps the last value.
        expect(tr.value("s")).toBe(
          outcome === "value" ? 9 : outcome === "error" ? 5 : undefined,
        );
        expect(ws.calls()).toBe(2);
      }
      tr.dispose();
      return;
    }

    if (path === "sync") {
      vi.setSystemTime(start.getTime() + 16_000);
      tr.sync(hass, "s", { ...q, token: "2" });
    } else if (path === "fetchTimer") {
      vi.setSystemTime(start.getTime() + 5_000);
      tr.sync(hass, "s", { ...q, token: "2" }); // throttled into a timer
      expect(ws.calls()).toBe(1);
      vi.setSystemTime(start.getTime() + 16_000);
      await vi.advanceTimersByTimeAsync(11_000); // the fetch timer fires
    } else {
      // No input at all: the periodic revalidation notices the shift.
      vi.setSystemTime(start.getTime() + 61_000);
      await vi.advanceTimersByTimeAsync(61_000);
    }
    expect(ws.calls()).toBe(2);

    if (shifting) {
      // The old amount is gone even before the new answer, and stays gone
      // when the answer has no value or fails.
      expect(tr.value("s")).toBeUndefined();
      answer(ws, 1, outcome);
      await vi.advanceTimersByTimeAsync(0);
      expect(tr.value("s")).toBe(outcome === "value" ? 9 : undefined);
    } else {
      // A rolling window has no shift: the value stays while refetching, an
      // empty answer removes it and an error keeps it.
      expect(tr.value("s")).toBe(5);
      answer(ws, 1, outcome);
      await vi.advanceTimersByTimeAsync(0);
      expect(tr.value("s")).toBe(
        outcome === "value" ? 9 : outcome === "error" ? 5 : undefined,
      );
    }
    tr.dispose();
  });
});

// ---- answer kinds ----
//
// {previous value, none} x {number, 0, change null, change missing, undefined,
// NaN, thrown error, no callWS} x {same period, after a period shift}: a finite
// answer sets the amount, a successful answer without one removes it, a
// transport error (or no websocket) keeps it, and every answered request
// schedules the next refresh.

type AnswerKind =
  | "number"
  | "zero"
  | "null"
  | "missing"
  | "undefined"
  | "nan"
  | "throw"
  | "noWS";

const ANSWER_KINDS: AnswerKind[] = [
  "number",
  "zero",
  "null",
  "missing",
  "undefined",
  "nan",
  "throw",
  "noWS",
];

const ANSWER_CASES: Array<[boolean, AnswerKind, boolean]> = [];
for (const prev of [true, false]) {
  for (const kind of ANSWER_KINDS) {
    for (const shift of [false, true]) ANSWER_CASES.push([prev, kind, shift]);
  }
}

describe("StatisticTracker answer kinds", () => {
  it.each(ANSWER_CASES)(
    "previous %s, answer %s, shift %s",
    async (prev, kind, shift) => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(2026, 5, 17, 12));
      const ws = deferredWS();
      const updates: number[] = [];
      const tr = new StatisticTracker(() => updates.push(1), {
        minInterval: 0,
        refreshInterval: 60_000,
      });
      const hass = hassWith(ws.callWS as unknown as Hass["callWS"]);
      const q = {
        statisticId: "sensor.total",
        period: { calendar: "week" } as StatisticPeriod,
      };
      if (prev) {
        tr.sync(hass, "s", q);
        ws.resolve(0, { change: 5 });
        await vi.advanceTimersByTimeAsync(0);
        expect(tr.value("s")).toBe(5);
      }
      if (shift) {
        // Another week: a previous value is dropped and notifies once.
        vi.setSystemTime(new Date(2026, 5, 24, 12));
      }
      updates.length = 0;
      tr.sync(hass, "s", prev && !shift ? { ...q, token: "2" } : q);
      const shiftUpdates = prev && shift ? 1 : 0;
      expect(updates.length).toBe(shiftUpdates);
      expect(tr.value("s")).toBe(prev && !shift ? 5 : undefined);

      if (kind === "noWS") {
        // No websocket: nothing to fetch, and a current value stays.
        tr.sync(hassWith(undefined), "s", q);
        expect(tr.value("s")).toBe(prev && !shift ? 5 : undefined);
        expect(updates.length).toBe(shiftUpdates);
        tr.dispose();
        return;
      }

      const call = ws.calls() - 1;
      if (kind === "throw") ws.reject(call, new Error("boom"));
      else if (kind === "number") ws.resolve(call, { change: 9 });
      else if (kind === "zero") ws.resolve(call, { change: 0 });
      else if (kind === "null") ws.resolve(call, { change: null });
      else if (kind === "missing") ws.resolve(call, {});
      else if (kind === "undefined") ws.resolve(call, undefined);
      else ws.resolve(call, { change: NaN });
      await vi.advanceTimersByTimeAsync(0);

      const expected =
        kind === "number"
          ? 9
          : kind === "zero"
            ? 0
            : kind === "throw" && prev && !shift
              ? 5
              : undefined;
      expect(tr.value("s")).toBe(expected);
      const answerUpdates =
        kind === "number" || kind === "zero"
          ? 1
          : kind === "throw"
            ? 0
            : prev && !shift
              ? 1
              : 0;
      expect(updates.length).toBe(shiftUpdates + answerUpdates);

      // The next refresh is scheduled: one more request after the interval.
      const calls = ws.calls();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(ws.calls()).toBe(calls + 1);
      tr.dispose();
    },
  );
});

// ---- first statistic lookup ----

describe("firstStatisticTime bounds its queries", () => {
  const H = 3600_000;
  // An hour row three years ago, on a DST change day for each zone (the day
  // is 25 hours long in both).
  const STARTS: Record<string, number> = {
    "Europe/Stockholm": Date.parse("2025-10-26T00:30:00Z"),
    "America/New_York": Date.parse("2025-11-02T05:30:00Z"),
  };

  function fakeRecorder(timeZone: string) {
    const first = STARTS[timeZone];
    const calls: Array<{ msg: Record<string, unknown>; rows: number }> = [];
    const callWS = vi.fn((msg: Record<string, unknown>) => {
      const period = msg.period as "month" | "day" | "hour";
      const start = Date.parse(msg.start_time as string);
      const end = msg.end_time ? Date.parse(msg.end_time as string) : undefined;
      const step =
        period === "month" ? 30 * 24 * H : period === "day" ? 24 * H : H;
      let rows = 0;
      for (let t = first; t <= Date.now(); t += step) {
        if (t >= start && (end === undefined || t < end)) rows++;
      }
      calls.push({ msg, rows });
      return Promise.resolve({
        "sensor.s": Array.from({ length: rows }, (_, i) => ({
          start: first + i * step,
        })),
      });
    });
    const hass = {
      states: {},
      callWS,
      config: { time_zone: timeZone },
    } as unknown as Hass;
    return { hass, calls };
  }

  it.each(["Europe/Stockholm", "America/New_York"])(
    "returns the same start with bounded day and hour queries in %s",
    async (timeZone) => {
      const { hass, calls } = fakeRecorder(timeZone);
      const res = await firstStatisticTime(hass, "sensor.s");
      expect(res.found).toBe(true);
      expect(res.failed).toBe(false);
      // The hour after the first row, as before the bounds were added.
      expect(res.at).toBe(STARTS[timeZone] + H);
      expect(calls.map((c) => c.msg.period)).toEqual(["month", "day", "hour"]);
      const [, day, hour] = calls;
      expect(day.msg.end_time).toBeDefined();
      expect(hour.msg.end_time).toBeDefined();
      // Bounded to the found month and day: at most their rows, not three years.
      expect(day.rows).toBeLessThanOrEqual(32);
      expect(hour.rows).toBeLessThanOrEqual(26);
    },
  );
});
