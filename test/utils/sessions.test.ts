import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import {
  SESSION_STAT_PERIODS,
  SessionStatsController,
  sessionEntityKey,
  sessionStatKeyOfItem,
  withSessions,
} from "../../src/utils/sessions";
import { STATISTIC_PERIODS } from "../../src/utils/statistics";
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

describe("sessionStatKeyOfItem", () => {
  it("maps the statistics-backed items, including the old records name", () => {
    expect(sessionStatKeyOfItem("sessions_month")).toBe("month");
    expect(sessionStatKeyOfItem("sessions_year")).toBe("year");
    expect(sessionStatKeyOfItem("sessions_7d")).toBe("7d");
    expect(sessionStatKeyOfItem("sessions_30d")).toBe("30d");
    expect(sessionStatKeyOfItem("sessions_365d")).toBe("365d");
    expect(sessionStatKeyOfItem("sessions_total")).toBe("total");
    expect(sessionStatKeyOfItem("records")).toBe("total");
  });

  it("returns nothing for items that do not read statistics", () => {
    for (const k of [
      "sessions",
      "sessions_week",
      "humidity",
      "total_sessions",
      undefined,
    ]) {
      expect(sessionStatKeyOfItem(k)).toBeUndefined();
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
});

describe("SessionStatsController", () => {
  it("fetches only the visible figures, one request each", () => {
    const ws = deferredWS();
    const c = new SessionStatsController(() => {});
    c.sync(
      hassWith(ws.callWS, "42"),
      stateWith(),
      new Set(["month", "year"]),
      now,
    );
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

  it("asks for the whole range (no period) for the total", () => {
    const ws = deferredWS();
    const c = new SessionStatsController(() => {});
    c.sync(hassWith(ws.callWS, "42"), stateWith(), new Set(["total"]), now);
    expect(ws.messages).toEqual([
      {
        type: "recorder/statistic_during_period",
        statistic_id: RECORDS,
        types: ["change"],
      },
    ]);
    c.dispose();
  });

  it("does not fetch the total when the integration has a lifetime counter", () => {
    const ws = deferredWS();
    const c = new SessionStatsController(() => {});
    c.sync(
      hassWith(ws.callWS, "42"),
      stateWith({ totalSessions: 100 }),
      new Set(["total"]),
      now,
    );
    expect(ws.messages).toHaveLength(0);
    c.dispose();
  });

  it("makes no request for a hidden figure", () => {
    const ws = deferredWS();
    const c = new SessionStatsController(() => {});
    c.sync(hassWith(ws.callWS, "42"), stateWith(), new Set(), now);
    expect(ws.messages).toHaveLength(0);
    c.dispose();
  });

  it("makes no request without a readable records sensor", () => {
    const ws = deferredWS();
    const c = new SessionStatsController(() => {});
    c.sync(
      hassWith(ws.callWS),
      stateWith({ entities: {} }),
      new Set(["month"]),
      now,
    );
    c.sync(
      hassWith(ws.callWS, "unavailable"),
      stateWith(),
      new Set(["month"]),
      now,
    );
    c.sync(hassWith(undefined, "42"), stateWith(), new Set(["month"]), now);
    expect(ws.messages).toHaveLength(0);
    c.dispose();
  });

  it("exposes readable answers, keeps a real zero, and hides missing or failed ones", async () => {
    const ws = deferredWS();
    const c = new SessionStatsController(() => {});
    c.sync(
      hassWith(ws.callWS, "42"),
      stateWith(),
      new Set(["month", "year", "total"]),
      now,
    );
    ws.resolve(0, { change: 0 });
    ws.resolve(1, { change: null });
    ws.reject(2, new Error("boom"));
    await flush();
    expect(c.snapshot.stats).toEqual({ month: 0 });
    c.dispose();
  });

  it("refetches once when the records sensor changes, not on every update", async () => {
    const ws = deferredWS();
    const c = new SessionStatsController(() => {});
    c.sync(hassWith(ws.callWS, "42"), stateWith(), new Set(["month"]), now);
    ws.resolve(0, { change: 5 });
    await flush();
    // Same value again: nothing new goes out.
    c.sync(hassWith(ws.callWS, "42"), stateWith(), new Set(["month"]), now + 1);
    expect(ws.messages).toHaveLength(1);
    // A finished session: one new request after the throttle, with the new token.
    c.sync(
      hassWith(ws.callWS, "43"),
      stateWith(),
      new Set(["month"]),
      now + 10_000,
    );
    expect(ws.messages).toHaveLength(2);
    ws.resolve(1, { change: 6 });
    await flush();
    expect(c.snapshot.stats).toEqual({ month: 6 });
    c.dispose();
  });

  it("stops fetching after dispose", () => {
    const ws = deferredWS();
    const c = new SessionStatsController(() => {});
    c.dispose();
    c.sync(hassWith(ws.callWS, "42"), stateWith(), new Set(["month"]), now);
    expect(ws.messages).toHaveLength(0);
  });

  it("points month and year at the records sensor", () => {
    const ws = deferredWS();
    const c = new SessionStatsController(() => {});
    c.sync(
      hassWith(ws.callWS, "42"),
      stateWith(),
      new Set(["month", "year"]),
      now,
    );
    expect(c.snapshot.entities).toEqual({
      sessionsMonth: RECORDS,
      sessionsYear: RECORDS,
    });
    c.dispose();
  });

  it("points the total at the records sensor when there is no lifetime counter", () => {
    const ws = deferredWS();
    const c = new SessionStatsController(() => {});
    c.sync(hassWith(ws.callWS, "42"), stateWith(), new Set(["total"]), now);
    expect(c.snapshot.entities).toEqual({ sessionsTotal: RECORDS });
    c.dispose();
  });

  it("points the total at the lifetime counter when there is one", () => {
    const ws = deferredWS();
    const c = new SessionStatsController(() => {});
    c.sync(
      hassWith(ws.callWS, "42"),
      stateWith({
        totalSessions: 100,
        entities: { records: RECORDS, totalSessions: "sensor.lifetime" },
      }),
      new Set(["total"]),
      now,
    );
    expect(c.snapshot.entities).toEqual({ sessionsTotal: "sensor.lifetime" });
    c.dispose();
  });

  it("resolves a lifetime counter even when records is not mapped", () => {
    const c = new SessionStatsController(() => {});
    c.sync(
      undefined,
      stateWith({
        totalSessions: 100,
        entities: { totalSessions: "sensor.lifetime" },
      }),
      new Set(["total"]),
      now,
    );
    expect(c.snapshot.entities).toEqual({ sessionsTotal: "sensor.lifetime" });
    c.dispose();
  });

  it("resolves nothing for a hidden figure", () => {
    const ws = deferredWS();
    const c = new SessionStatsController(() => {});
    c.sync(hassWith(ws.callWS, "42"), stateWith(), new Set(), now);
    expect(c.snapshot.entities).toEqual({});
    c.dispose();
  });
});

describe("sessionEntityKey", () => {
  it("names the source key per figure", () => {
    expect(sessionEntityKey("month")).toBe("sessionsMonth");
    expect(sessionEntityKey("year")).toBe("sessionsYear");
    expect(sessionEntityKey("total")).toBe("sessionsTotal");
  });
});

describe("withSessions", () => {
  it("folds the statistics onto the state without touching the rest", () => {
    const s = stateWith({ sessionsToday: 1, recordsTotal: 42 });
    expect(
      withSessions(s, {
        stats: { month: 5 },
        entities: { sessionsTotal: "sensor.lifetime" },
      }),
    ).toMatchObject({
      sessionsToday: 1,
      recordsTotal: 42,
      sessionStats: { month: 5 },
      entities: { records: RECORDS, sessionsTotal: "sensor.lifetime" },
    });
  });
});
