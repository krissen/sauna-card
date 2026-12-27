import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import {
  SESSION_FIGURE_PERIODS,
  SESSION_STAT_PERIODS,
  type SessionFigureKey,
  sessionEntityKey,
  sessionFigureOfItem,
  sessionFigures,
  sessionStatKeyOfItem,
  withSessions,
} from "../../src/utils/sessions";
import {
  PeriodStatsController,
  STATISTIC_PERIODS,
} from "../../src/utils/statistics";
import type { Hass, HassWsMessage, SaunaState } from "../../src/types";

const RECORDS = "sensor.records";
const now = new Date(2026, 5, 17, 12).getTime();

// The tracker checks an answer's period against the clock, so it must agree
// with the `now` the tests pass in.
beforeEach(() => {
  vi.useFakeTimers({ now, toFake: ["Date"] });
});

afterEach(() => {
  vi.useRealTimers();
});

const hassWith = (callWS?: Hass["callWS"], records?: string): Hass =>
  ({
    states:
      records === undefined
        ? {}
        : {
            [RECORDS]: { entity_id: RECORDS, state: records, attributes: {} },
          },
    callWS,
  }) as unknown as Hass;

const stateWith = (extra: Partial<SaunaState> = {}): SaunaState => ({
  integration: "harvia_sauna",
  deviceId: "d",
  serviceDeviceId: "d",
  available: true,
  status: "off",
  entities: { records: RECORDS },
  ...extra,
});

/** A callWS whose answers are resolved by the test, keeping every message. */
function deferredWS(): {
  callWS: Hass["callWS"];
  messages: HassWsMessage[];
  resolve: (i: number, value: unknown) => void;
  reject: (i: number, err: unknown) => void;
} {
  const pending: Array<{
    resolve: (v: unknown) => void;
    reject: (e: unknown) => void;
  }> = [];
  const messages: HassWsMessage[] = [];
  const mock = vi.fn((msg: HassWsMessage) => {
    messages.push(msg);
    return new Promise((resolve, reject) => {
      pending.push({ resolve, reject });
    });
  });
  return {
    callWS: mock as unknown as Hass["callWS"],
    messages,
    resolve: (i, value) => pending[i].resolve(value),
    reject: (i, err) => pending[i].reject(err),
  };
}

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

const controller = (): PeriodStatsController<SessionFigureKey> =>
  new PeriodStatsController<SessionFigureKey>(() => {});

const sync = (
  c: PeriodStatsController<SessionFigureKey>,
  hass: Hass,
  state: SaunaState | null,
  visible: Iterable<SessionFigureKey>,
  own?: Record<string, string>,
  at = now,
): void => {
  c.sync(hass, sessionFigures(hass, state, new Set(visible), own), at);
};

describe("sessionStatKeyOfItem / sessionFigureOfItem", () => {
  it("maps the statistics-backed items, including the old records name", () => {
    expect(sessionStatKeyOfItem("sessions_month")).toBe("month");
    expect(sessionStatKeyOfItem("sessions_year")).toBe("year");
    expect(sessionStatKeyOfItem("sessions_7d")).toBe("7d");
    expect(sessionStatKeyOfItem("sessions_30d")).toBe("30d");
    expect(sessionStatKeyOfItem("sessions_365d")).toBe("365d");
    expect(sessionStatKeyOfItem("sessions_total")).toBe("total");
    expect(sessionStatKeyOfItem("records")).toBe("total");
  });

  it("adds today and this week for the figure", () => {
    expect(sessionFigureOfItem("sessions")).toBe("today");
    expect(sessionFigureOfItem("sessions_week")).toBe("week");
    expect(sessionFigureOfItem("sessions_month")).toBe("month");
  });

  it("returns nothing for items that are not session counts", () => {
    for (const k of ["humidity", "total_sessions", "energy_week", undefined]) {
      expect(sessionFigureOfItem(k)).toBeUndefined();
    }
  });

  it("uses a calendar month and year, rolling windows, and no period for the total", () => {
    expect(SESSION_STAT_PERIODS).toEqual({
      month: { calendar: "month" },
      year: { calendar: "year" },
      "7d": { days: 7 },
      "30d": { days: 30 },
      "365d": { days: 365 },
      total: { all: true },
    });
  });

  it("takes the periods from the shared statistic list, not a copy", () => {
    for (const k of ["month", "year", "7d", "30d", "365d"] as const) {
      expect(SESSION_STAT_PERIODS[k]).toBe(STATISTIC_PERIODS[k]);
    }
  });

  it("reads today as a calendar day and this week as a week", () => {
    expect(SESSION_FIGURE_PERIODS.today).toEqual({ calendar: "day" });
    expect(SESSION_FIGURE_PERIODS.week).toEqual({ calendar: "week" });
  });
});

describe("sessionFigures", () => {
  it("reads the records sensor for the visible figures only", () => {
    const figures = sessionFigures(
      hassWith(undefined, "42"),
      stateWith(),
      new Set(["month"]),
      undefined,
    );
    expect(figures).toEqual([
      {
        key: "month",
        statisticId: RECORDS,
        period: { calendar: "month" },
        token: "42",
        source: RECORDS,
        value: undefined,
      },
    ]);
  });

  it("asks for the total without a period, and points it at the records sensor", () => {
    const figures = sessionFigures(
      hassWith(undefined, "42"),
      stateWith(),
      new Set(["total"]),
      undefined,
    );
    expect(figures[0]).toMatchObject({
      key: "total",
      statisticId: RECORDS,
      period: { all: true },
      source: RECORDS,
    });
  });

  it("shows today and this week from the integration by default", () => {
    const state = stateWith({
      sessionsToday: 1,
      sessionsWeek: 3,
      entities: { sessionsToday: "sensor.today", sessionsWeek: "sensor.week" },
    });
    const figures = sessionFigures(
      hassWith(undefined, "42"),
      state,
      new Set(["today", "week"]),
      undefined,
    );
    expect(figures).toEqual([
      {
        key: "today",
        period: { calendar: "day" },
        source: "sensor.today",
        value: 1,
      },
      {
        key: "week",
        period: { calendar: "week" },
        source: "sensor.week",
        value: 3,
      },
    ]);
  });

  it("prefers an own sensor for a period", () => {
    const figures = sessionFigures(
      hassWith(undefined, "42"),
      stateWith(),
      new Set(["month", "today"]),
      { month: "sensor.own_month", today: "sensor.own_today" },
    );
    expect(figures).toEqual([
      {
        key: "today",
        period: { calendar: "day" },
        source: "sensor.own_today",
        value: undefined,
      },
      {
        key: "month",
        period: { calendar: "month" },
        source: "sensor.own_month",
        value: undefined,
      },
    ]);
  });

  it("reads the own total's statistics and never the integration's", () => {
    const hass = {
      ...hassWith(undefined, "42"),
      states: {
        [RECORDS]: { entity_id: RECORDS, state: "42", attributes: {} },
        "sensor.own_total": {
          entity_id: "sensor.own_total",
          state: "99",
          attributes: {},
        },
      },
    } as unknown as Hass;
    const state = stateWith({ totalSessions: 100, sessionsWeek: 3 });
    const figures = sessionFigures(hass, state, new Set(["week", "total"]), {
      total: "sensor.own_total",
    });
    expect(figures).toEqual([
      {
        key: "week",
        statisticId: "sensor.own_total",
        period: { calendar: "week" },
        token: "99",
        source: "sensor.own_total",
      },
      {
        key: "total",
        period: { all: true },
        source: "sensor.own_total",
        value: 99,
      },
    ]);
  });
});

describe("PeriodStatsController with the session figures", () => {
  it("fetches only the visible figures, one request each", () => {
    const ws = deferredWS();
    const c = controller();
    sync(c, hassWith(ws.callWS, "42"), stateWith(), ["month", "year"]);
    expect(ws.messages).toHaveLength(2);
    expect(ws.messages[0]).toMatchObject({
      type: "recorder/statistic_during_period",
      statistic_id: RECORDS,
      types: ["change"],
      calendar: { period: "month" },
    });
    expect(ws.messages[1]).toMatchObject({ calendar: { period: "year" } });
    c.dispose();
  });

  it("exposes readable answers, keeps a real zero, and hides missing or failed ones", async () => {
    const ws = deferredWS();
    const c = controller();
    sync(c, hassWith(ws.callWS, "42"), stateWith(), ["month", "year", "total"]);
    ws.resolve(0, { change: 0 });
    ws.resolve(1, { change: null });
    ws.reject(2, new Error("boom"));
    await flush();
    expect(c.snapshot.values).toEqual({ month: 0 });
    // Only the figure that can show exposes its source.
    expect(c.snapshot.entities).toEqual({ month: RECORDS });
    c.dispose();
  });

  it("refetches once when the records sensor changes, not on every update", async () => {
    const ws = deferredWS();
    const c = controller();
    sync(c, hassWith(ws.callWS, "42"), stateWith(), ["month"]);
    ws.resolve(0, { change: 5 });
    await flush();
    sync(
      c,
      hassWith(ws.callWS, "42"),
      stateWith(),
      ["month"],
      undefined,
      now + 1,
    );
    expect(ws.messages).toHaveLength(1);
    sync(
      c,
      hassWith(ws.callWS, "43"),
      stateWith(),
      ["month"],
      undefined,
      now + 10_000,
    );
    expect(ws.messages).toHaveLength(2);
    ws.resolve(1, { change: 6 });
    await flush();
    expect(c.snapshot.values).toEqual({ month: 6 });
    c.dispose();
  });

  it("clears a figure that leaves the screen", async () => {
    const ws = deferredWS();
    const c = controller();
    sync(c, hassWith(ws.callWS, "42"), stateWith(), ["month"]);
    ws.resolve(0, { change: 5 });
    await flush();
    expect(c.snapshot.values.month).toBe(5);
    sync(c, hassWith(ws.callWS, "42"), stateWith(), []);
    expect(c.snapshot.values.month).toBeUndefined();
    c.dispose();
  });

  it("stops fetching after dispose", () => {
    const ws = deferredWS();
    const c = controller();
    c.dispose();
    sync(c, hassWith(ws.callWS, "42"), stateWith(), ["month"]);
    expect(ws.messages).toHaveLength(0);
  });
});

describe("sessionEntityKey", () => {
  it("names the source key per figure", () => {
    expect(sessionEntityKey("today")).toBe("sessionsToday");
    expect(sessionEntityKey("week")).toBe("sessionsWeek");
    expect(sessionEntityKey("month")).toBe("sessionsMonth");
    expect(sessionEntityKey("7d")).toBe("sessions7d");
    expect(sessionEntityKey("total")).toBe("sessionsTotal");
  });
});

describe("withSessions", () => {
  const snapshot = (
    values: Partial<Record<SessionFigureKey, number>>,
    entities: Partial<Record<SessionFigureKey, string>> = {},
  ): {
    values: Partial<Record<SessionFigureKey, number>>;
    entities: Partial<Record<SessionFigureKey, string>>;
  } => ({ values, entities });

  it("folds the statistics onto the state without touching the rest", () => {
    const s = stateWith({ sessionsToday: 1, recordsTotal: 42 });
    expect(
      withSessions(s, snapshot({ month: 5 }, { total: "sensor.lifetime" })),
    ).toMatchObject({
      sessionsToday: 1,
      recordsTotal: 42,
      sessionStats: { month: 5 },
      sessionsTotal: 42,
      entities: { records: RECORDS, sessionsTotal: RECORDS },
    });
  });

  it("keeps the lifetime counter over the statistics", () => {
    const s = stateWith({ totalSessions: 100, recordsTotal: 42 });
    expect(withSessions(s, snapshot({ total: 150 })).sessionsTotal).toBe(100);
  });

  it("shows only the own total when one is chosen", () => {
    const s = stateWith({ totalSessions: 100, recordsTotal: 42 });
    const out = withSessions(s, snapshot({ total: 99 }), {
      total: "sensor.own",
    });
    expect(out.sessionsTotal).toBe(99);
    expect(out.entities.sessionsTotal).toBe("sensor.own");
  });

  it("mixes nothing from the integration into today with an own total", () => {
    const s = stateWith({ sessionsToday: 1 });
    const out = withSessions(s, snapshot({}), { total: "sensor.own" });
    expect(out.sessionsToday).toBeUndefined();
  });
});
