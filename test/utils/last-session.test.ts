import { describe, it, expect, vi } from "vitest";
import {
  LastSessionController,
  lastSessionFieldOfItem,
} from "../../src/utils/last-session";
import { formatSessionTime } from "../../src/status";
import type {
  Hass,
  HassWsMessage,
  LastSessionField,
  SaunaState,
} from "../../src/types";

const HEAT = "binary_sensor.heat";
const DURATION = "sensor.last_duration";
const COST = "sensor.cost_total";
const COUNT = "sensor.records";

const min = (n: number): number => n * 60_000;

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

const stateWith = (extra: Partial<SaunaState> = {}): SaunaState => ({
  integration: "harvia_sauna",
  deviceId: "d",
  serviceDeviceId: "d",
  available: true,
  status: "off",
  entities: { heating: HEAT, lastSessionDuration: DURATION },
  lastSessionDuration: 30,
  ...extra,
});

/** A hass with the last-session sensor written at `writtenAt`. */
function makeHass(callWS: Hass["callWS"], writtenAt: number): Hass {
  return {
    states: {
      [HEAT]: { entity_id: HEAT, state: "off", attributes: {} },
      [DURATION]: {
        entity_id: DURATION,
        state: "30",
        attributes: {},
        last_updated: new Date(writtenAt).toISOString(),
      },
    },
    callWS,
  } as unknown as Hass;
}

/** Answers the history and the change request; keeps every message. */
function lastWS(opts: {
  history?: Array<{ s: string; lu: number }>;
  change?: number | null;
  /** The hour in which the counter increased, for the fallback. */
  increaseHour?: number;
}): { callWS: Hass["callWS"]; calls: HassWsMessage[] } {
  const calls: HassWsMessage[] = [];
  const mock = vi.fn((msg: HassWsMessage) => {
    calls.push(msg);
    if (msg.type === "history/history_during_period") {
      return Promise.resolve(opts.history ? { [HEAT]: opts.history } : {});
    }
    if (msg.type === "recorder/statistics_during_period") {
      const id = (msg.statistic_ids as string[])[0];
      return Promise.resolve(
        opts.increaseHour === undefined
          ? {}
          : { [id]: [{ start: opts.increaseHour, change: 1 }] },
      );
    }
    if (msg.type === "recorder/statistic_during_period") {
      return Promise.resolve({ change: opts.change });
    }
    return Promise.resolve({});
  });
  return { callWS: mock as unknown as Hass["callWS"], calls };
}

/** A controller whose update callback re-runs sync, like a card render. */
function controller(
  hass: Hass,
  state: SaunaState,
  visible: LastSessionField[],
): LastSessionController {
  const run = (): void => {
    c.sync(hass, state, new Set(visible), {
      lang: "en",
      cost: { entities: { total: COST } },
    });
  };
  const c = new LastSessionController(run);
  run();
  return c;
}

describe("lastSessionFieldOfItem", () => {
  it("maps the three last-session items", () => {
    expect(lastSessionFieldOfItem("last_session_start")).toBe("start");
    expect(lastSessionFieldOfItem("last_session_end")).toBe("end");
    expect(lastSessionFieldOfItem("last_session_cost")).toBe("cost");
    expect(lastSessionFieldOfItem("last_session_duration")).toBeUndefined();
    expect(lastSessionFieldOfItem(undefined)).toBeUndefined();
  });
});

describe("formatSessionTime", () => {
  it("shows the clock time for today, in the given zone", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-19T18:00:00Z"));
    try {
      expect(
        formatSessionTime(Date.parse("2026-12-19T14:05:00Z"), "en", "UTC"),
      ).toBe("02:05 PM");
    } finally {
      vi.useRealTimers();
    }
  });

  it("adds the month name for another day", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-19T18:00:00Z"));
    try {
      const out = formatSessionTime(
        Date.parse("2026-12-18T14:05:00Z"),
        "en",
        "UTC",
      );
      expect(out).toContain("Dec");
      expect(out).toContain("18");
      expect(out).toContain("05");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("LastSessionController", () => {
  it("takes the last completed session from the history", async () => {
    // Inside the ten day window the history is searched in.
    const base = Date.now() - min(120);
    const on = base + min(10);
    const off = base + min(40);
    const ws = lastWS({
      history: [
        { s: "on", lu: on / 1000 },
        { s: "off", lu: off / 1000 },
      ],
      change: 12,
    });
    const c = controller(makeHass(ws.callWS, off), stateWith(), [
      "start",
      "end",
      "cost",
    ]);
    await flush();
    expect(c.snapshot.start).toBe(on);
    expect(c.snapshot.end).toBe(off);
    expect(c.snapshot.approximate).toBe(false);
    expect(c.snapshot.cost).toEqual({ text: "12" });
    // The cost statistic is asked over exactly the session window.
    const change = ws.calls.find(
      (m) => m.type === "recorder/statistic_during_period",
    )!;
    expect(change.fixed_period).toEqual({
      start_time: new Date(on).toISOString(),
      end_time: new Date(off).toISOString(),
    });
    c.dispose();
  });

  it("falls back to the hour of the counter's last increase", async () => {
    const hour = Date.now() - 3 * 3600_000;
    const ws = lastWS({ history: [], increaseHour: hour });
    const c = controller(
      makeHass(ws.callWS, min(100)),
      stateWith({
        entities: {
          heating: HEAT,
          lastSessionDuration: DURATION,
          records: COUNT,
        },
      }),
      ["start", "end"],
    );
    await flush();
    expect(c.snapshot.end).toBe(hour + 3600_000);
    // End minus the 30 minute duration.
    expect(c.snapshot.start).toBe(hour + 3600_000 - min(30));
    expect(c.snapshot.approximate).toBe(true);
    c.dispose();
  });

  it("follows the power switch, not the heating sensor", async () => {
    // heat_on cycles with the thermostat during a session; power follows it.
    const ws = lastWS({ history: [] });
    const state = stateWith();
    state.entities = { ...state.entities, power: "switch.power" };
    controller(makeHass(ws.callWS, min(100)), state, ["start"]);
    const history = ws.calls.find(
      (m) => m.type === "history/history_during_period",
    )!;
    expect(history.entity_ids).toEqual(["switch.power"]);
  });

  it("fetches again for a new session with the same duration", async () => {
    const ws = lastWS({ history: [] });
    const hass = makeHass(ws.callWS, min(100));
    const c = controller(hass, stateWith(), ["start"]);
    await flush();
    const calls = (): number =>
      ws.calls.filter((m) => m.type === "history/history_during_period").length;
    expect(calls()).toBe(1);
    // Same duration, but the running entity changed: a new session.
    hass.states["binary_sensor.heat"].last_changed = new Date(
      min(100),
    ).toISOString();
    c.sync(hass, stateWith(), new Set(["start"]), { lang: "en" });
    await flush();
    expect(calls()).toBe(2);
    c.dispose();
  });

  it("shows the cost only once the statistics can cover the end", async () => {
    const base = Date.now() - 2 * 3600_000;
    let clock = base + 60_000; // one minute after the session ended
    vi.spyOn(Date, "now").mockImplementation(() => clock);
    const ws = lastWS({
      history: [
        { s: "on", lu: (base - 30 * 60_000) / 1000 },
        { s: "off", lu: base / 1000 },
      ],
      change: 12,
    });
    const hass = makeHass(ws.callWS, base);
    const c = new LastSessionController(() => {});
    const run = (): void =>
      c.sync(hass, stateWith(), new Set(["cost"]), {
        lang: "en",
        cost: { entities: { total: COST } },
      });
    run();
    await flush();
    expect(c.snapshot.cost).toBeUndefined();
    clock = base + 7 * 60_000; // past the five minute rows plus the compile tick
    run();
    await flush();
    expect(c.snapshot.cost).toEqual({ text: "12" });
    c.dispose();
    vi.restoreAllMocks();
  });

  it("hides the cost until the statistic answers", async () => {
    const ws = lastWS({ history: [], change: null });
    const c = controller(makeHass(ws.callWS, min(100)), stateWith(), ["cost"]);
    await flush();
    expect(c.snapshot.cost).toBeUndefined();
    c.dispose();
  });

  it("asks for nothing when no field is shown", () => {
    const ws = lastWS({});
    const c = controller(makeHass(ws.callWS, min(100)), stateWith(), []);
    expect(ws.calls).toHaveLength(0);
    c.dispose();
  });
});
