import { describe, it, expect, vi } from "vitest";
import {
  LastSessionController,
  lastSessionFieldOfItem,
  resolveLastSession,
  type LastSessionFacts,
} from "../../src/utils/last-session";
import type { SessionWindow } from "../../src/utils/last-session";
import { BADGE_ITEMS } from "../../src/status";
import { formatSessionDate, formatSessionTime } from "../../src/utils/datetime";
import type {
  Hass,
  HassEntityState,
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
        formatSessionTime(Date.parse("2026-12-19T14:05:00Z"), {
          lang: "en",
          amPm: false,
          timeZone: "UTC",
        }),
      ).toBe("14:05");
    } finally {
      vi.useRealTimers();
    }
  });

  it("adds the month name for another day", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-19T18:00:00Z"));
    try {
      const out = formatSessionTime(Date.parse("2026-12-18T14:05:00Z"), {
        lang: "en",
        timeZone: "UTC",
      });
      expect(out).toContain("Dec");
      expect(out).toContain("18");
      expect(out).toContain("05");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("formatSessionDate", () => {
  it("shows the day and month, and the year only when it is not the current one", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-19T18:00:00Z"));
    try {
      expect(
        formatSessionDate(Date.parse("2026-06-14T12:00:00Z"), {
          lang: "en",
          timeZone: "UTC",
        }),
      ).toBe("Jun 14");
      expect(
        formatSessionDate(Date.parse("2025-06-14T12:00:00Z"), {
          lang: "en",
          timeZone: "UTC",
        }),
      ).toBe("Jun 14, 2025");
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
    // The cost is read a little past the end, for a sensor that lags.
    const change = ws.calls.find(
      (m) => m.type === "recorder/statistic_during_period",
    )!;
    expect(change.fixed_period).toEqual({
      // Aligned to the recorder's five minutes, see statisticRequest.
      start_time: new Date(Math.floor(on / 300_000) * 300_000).toISOString(),
      end_time: new Date(off + min(65)).toISOString(),
    });
    c.dispose();
  });

  describe("the window the cost is read over", () => {
    const FIVE = min(5);
    const HOUR = min(60);
    // Off at 18:08:38 after a start at 16:00:01, `ago` before now.
    const pass = (ago: number) => {
      const hour = Math.floor((Date.now() - ago) / HOUR) * HOUR;
      return { on: hour + 1000, off: hour + min(128) + 38_000 };
    };
    const row = (s: string, t: number) => ({ s, lu: t / 1000 });
    const asked = async (
      history: { s: string; lu: number }[],
      hassPatch?: { state: string; last_changed: string },
    ): Promise<{ start: number; end: number; cost: unknown }> => {
      const ws = lastWS({ history, change: 12 });
      const hass = makeHass(ws.callWS, history[1].lu * 1000);
      if (hassPatch) Object.assign(hass.states[HEAT], hassPatch);
      const c = controller(
        hass,
        stateWith({
          lastSessionDuration: (history[1].lu - history[0].lu) / 60,
        }),
        ["start", "end", "cost"],
      );
      await flush();
      const fp = ws.calls.find(
        (m) => m.type === "recorder/statistic_during_period",
      )!.fixed_period as { start_time: string; end_time: string };
      const cost = c.snapshot.cost;
      c.dispose();
      return {
        start: Date.parse(fp.start_time),
        end: Date.parse(fp.end_time),
        cost,
      };
    };

    it("leaves a lagging sensor 65 minutes, and shows the cost at once", async () => {
      // Off ten minutes ago: shown already, although the window runs on.
      const off = Date.now() - min(10);
      const on = off - min(30);
      const got = await asked([row("on", on), row("off", off)]);
      expect(got.end).toBe(off + min(65));
      expect(got.cost).toEqual({ text: "12" });
    });

    it("stops where the next completed session starts", async () => {
      const { on, off } = pass(6 * HOUR);
      const next = off + min(20);
      const got = await asked([
        row("on", on),
        row("off", off),
        // Too short to be the integration's session, but it uses energy.
        row("on", next),
        row("off", next + min(3)),
      ]);
      expect(got.end).toBe(next);
    });

    it("stops where the running session started", async () => {
      const { on, off } = pass(6 * HOUR);
      const next = off + min(20);
      const got = await asked([
        row("on", on),
        row("off", off),
        row("on", next),
      ]);
      expect(got.end).toBe(next);
    });

    it("stops at a running session the history does not have yet", async () => {
      const { on, off } = pass(6 * HOUR);
      const next = off + min(20);
      const got = await asked([row("on", on), row("off", off)], {
        state: "on",
        last_changed: new Date(next).toISOString(),
      });
      expect(got.end).toBe(next);
    });

    // The window ends at the first start after the session, whatever follows,
    // whenever it happens, and however much of it the recorder has written.
    for (const cycles of [1, 2, 3]) {
      for (const [when, agoMin] of [
        ["while the cost is shown", 40],
        ["before the cost is shown", 7],
      ] as const) {
        for (let written = 0; written <= cycles; written++) {
          it(`${cycles} short cycles, ${written} in the history, ${when}`, async () => {
            let clock = Date.now() - min(agoMin);
            vi.spyOn(Date, "now").mockImplementation(() => clock);
            const off = clock;
            const on = off - min(30);
            // A gap of up to five minutes is the same session.
            const first = off + min(agoMin === 7 ? 5.5 : 10);
            const history = [row("on", on), row("off", off)];
            const ws = lastWS({ history, change: 12 });
            const c = new LastSessionController(() => {});
            const step = async (state: string, at: number, wait = true) => {
              clock = Math.max(clock, at);
              const hass = makeHass(ws.callWS, off);
              Object.assign(hass.states[HEAT], {
                state,
                last_changed: new Date(at).toISOString(),
              });
              c.sync(hass, stateWith(), new Set(["cost"] as const), {
                lang: "en",
                cost: { entities: { total: COST } },
              });
              if (wait) await flush();
            };
            await step("off", off);
            if (agoMin === 40) {
              clock += min(8);
              await step("off", off);
            }
            let lastOff = off;
            for (let i = 0; i < cycles; i++) {
              const start = first + i * min(1);
              lastOff = start + 5000;
              if (i < written) {
                history.push(row("on", start), row("off", lastOff));
              }
              await step("on", start, i % 2 === 0);
              await step("off", lastOff);
            }
            clock += min(10);
            await step("off", lastOff);
            await step("off", lastOff);
            const last = ws.calls
              .filter((m) => m.type === "recorder/statistic_during_period")
              .pop()!.fixed_period as { end_time: string };
            expect(Date.parse(last.end_time)).toBe(first);
            c.dispose();
            vi.restoreAllMocks();
          });
        }
      }
    }

    it("forgets the starts of another sauna", async () => {
      const off = Date.now() - min(40);
      const ws = lastWS({
        history: [row("on", off - min(30)), row("off", off)],
        change: 12,
      });
      const c = new LastSessionController(() => {});
      const step = async (deviceId: string, state: string): Promise<void> => {
        const hass = makeHass(ws.callWS, off);
        Object.assign(hass.states[HEAT], {
          state,
          last_changed: new Date(off + min(10)).toISOString(),
        });
        c.sync(hass, stateWith({ deviceId }), new Set(["cost"] as const), {
          lang: "en",
          cost: { entities: { total: COST } },
        });
        await flush();
      };
      await step("other", "on");
      await step("shown", "off");
      await step("shown", "off");
      const last = ws.calls
        .filter((m) => m.type === "recorder/statistic_during_period")
        .pop()!.fixed_period as { end_time: string };
      expect(Date.parse(last.end_time)).toBe(off + min(65));
      c.dispose();
    });

    // Only the counter's hour is known. A start in that hour may be a later
    // session, so it stops the settling; one before the hour does not.
    for (const [startMin, endMin] of [
      [-20, 125],
      [10, 60],
      [50, 60],
      [70, 70],
      [130, 125],
    ]) {
      for (const now of ["on", "off"]) {
        if (startMin < 0 && now === "on") continue;
        it(`approximate: a start at minute ${startMin}, now ${now}`, async () => {
          const hour = Math.floor(Date.now() / HOUR) * HOUR - 5 * HOUR;
          const start = hour + min(startMin);
          const ws = lastWS({ history: [], increaseHour: hour, change: 12 });
          const c = new LastSessionController(() => {});
          for (const [state, changed] of [
            ["on", start],
            [now, now === "on" ? start : start + 5000],
          ] as const) {
            const hass = makeHass(ws.callWS, hour);
            Object.assign(hass.states[HEAT], {
              state,
              last_changed: new Date(changed).toISOString(),
            });
            for (let i = 0; i < 5; i++) {
              c.sync(
                hass,
                stateWith({
                  entities: {
                    heating: HEAT,
                    lastSessionDuration: DURATION,
                    records: COUNT,
                  },
                }),
                new Set(["cost"] as const),
                { lang: "en", cost: { entities: { total: COST } } },
              );
              await flush();
            }
          }
          const last = ws.calls
            .filter((m) => m.type === "recorder/statistic_during_period")
            .pop()!.fixed_period as { end_time: string };
          expect(Date.parse(last.end_time)).toBe(hour + min(endMin));
          c.dispose();
        });
      }
    }

    it("approximate: a later start only the history has ends it", async () => {
      const hour = Math.floor(Date.now() / HOUR) * HOUR - 5 * HOUR;
      const next = hour + min(70);
      const ws = lastWS({
        // Three minutes: not the session, whose length is thirty.
        history: [row("on", next), row("off", next + min(3))],
        increaseHour: hour,
        change: 12,
      });
      const c = controller(
        makeHass(ws.callWS, hour),
        stateWith({
          entities: {
            heating: HEAT,
            lastSessionDuration: DURATION,
            records: COUNT,
          },
        }),
        ["cost"],
      );
      for (let i = 0; i < 5; i++) await flush();
      const last = ws.calls
        .filter((m) => m.type === "recorder/statistic_during_period")
        .pop()!.fixed_period as { end_time: string };
      expect(Date.parse(last.end_time)).toBe(next);
      c.dispose();
    });

    it("is not cut by the start of the session itself", async () => {
      let clock = Date.now();
      vi.spyOn(Date, "now").mockImplementation(() => clock);
      const on = clock - min(30);
      const off = clock;
      const ws = lastWS({
        history: [row("on", on), row("off", off)],
        change: 12,
      });
      const c = new LastSessionController(() => {});
      for (const [state, changed, wait] of [
        ["on", on, 0],
        ["off", off, 10],
        ["off", off, 0],
      ] as const) {
        const hass = makeHass(ws.callWS, off);
        Object.assign(hass.states[HEAT], {
          state,
          last_changed: new Date(changed).toISOString(),
        });
        c.sync(hass, stateWith(), new Set(["cost"] as const), {
          lang: "en",
          cost: { entities: { total: COST } },
        });
        await flush();
        clock += min(wait);
      }
      const last = ws.calls
        .filter((m) => m.type === "recorder/statistic_during_period")
        .pop()!.fixed_period as { end_time: string };
      expect(Date.parse(last.end_time)).toBe(off + min(65));
      c.dispose();
      vi.restoreAllMocks();
    });

    it("starts at the full hour once the five minutes are purged", async () => {
      // A tab left open: the session was read while its history was there.
      let clock = Date.now();
      vi.spyOn(Date, "now").mockImplementation(() => clock);
      const on = pass(48 * HOUR).on + min(47);
      const off = on + min(30);
      const ws = lastWS({
        history: [row("on", on), row("off", off)],
        change: 12,
      });
      const hass = makeHass(ws.callWS, off);
      const c = new LastSessionController(() => {});
      const starts = async (): Promise<number> => {
        for (let i = 0; i < 3; i++) {
          c.sync(hass, stateWith(), new Set(["cost"] as const), {
            lang: "en",
            cost: { entities: { total: COST } },
          });
          await flush();
        }
        const last = ws.calls
          .filter((m) => m.type === "recorder/statistic_during_period")
          .pop()!.fixed_period as { start_time: string };
        return Date.parse(last.start_time);
      };
      expect(await starts()).toBe(Math.floor(on / FIVE) * FIVE);
      clock += 9 * 24 * HOUR;
      expect(await starts()).toBe(Math.floor(on / HOUR) * HOUR);
      expect(c.snapshot.cost).toEqual({ text: "12" });
      c.dispose();
      vi.restoreAllMocks();
    });

    it("covers full hours when only the counter's hour is known", async () => {
      const hour = Math.floor(Date.now() / HOUR) * HOUR - 5 * HOUR;
      const ws = lastWS({ history: [], increaseHour: hour, change: 12 });
      const c = controller(
        makeHass(ws.callWS, hour),
        stateWith({
          entities: {
            heating: HEAT,
            lastSessionDuration: DURATION,
            records: COUNT,
          },
        }),
        ["cost"],
      );
      for (let i = 0; i < 5; i++) await flush();
      expect(
        ws.calls.find((m) => m.type === "recorder/statistic_during_period")!
          .fixed_period,
      ).toEqual({
        // Thirty minutes before the hour, from the full hour before it.
        start_time: new Date(hour - HOUR).toISOString(),
        end_time: new Date(hour + HOUR + min(65)).toISOString(),
      });
      c.dispose();
    });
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
    // The session ended somewhere in the hour, so its middle is shown.
    expect(c.snapshot.end).toBe(hour + 30 * 60_000);
    // End minus the 30 minute duration.
    expect(c.snapshot.start).toBe(hour);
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

  // ---- the fallback's cost window and failed requests ----

  /** A cost total that grows by one per minute of the session. */
  function windowWS(sessionStart: number, sessionEnd: number, hour: number) {
    const marks: number[] = [];
    for (let t = sessionStart; t < sessionEnd; t += 60_000) marks.push(t);
    const mock = vi.fn((msg: HassWsMessage) => {
      if (msg.type === "history/history_during_period") {
        return Promise.resolve({});
      }
      if (msg.type === "recorder/statistics_during_period") {
        const id = (msg.statistic_ids as string[])[0];
        return Promise.resolve({ [id]: [{ start: hour, change: 1 }] });
      }
      if (msg.type === "recorder/statistic_during_period") {
        const fp = msg.fixed_period as
          | { start_time?: string; end_time?: string }
          | undefined;
        if (!fp?.start_time || !fp?.end_time) {
          return Promise.resolve({ change: null });
        }
        const a = Date.parse(fp.start_time);
        const b = Date.parse(fp.end_time);
        return Promise.resolve({
          change: marks.filter((t) => t >= a && t < b).length,
        });
      }
      return Promise.resolve({});
    });
    return mock as unknown as Hass["callWS"];
  }

  for (const [where, offset] of [
    ["start", 1],
    ["middle", 30],
    ["end", 59],
  ] as const) {
    for (const length of [30, 150]) {
      it(`cost window covers a ${length} minute session ending at the ${where} of an hour`, async () => {
        const hour = Date.UTC(2026, 5, 17, 19, 0, 0);
        const end = hour + offset * 60_000;
        const start = end - length * 60_000;
        const clock = hour + 2 * 3600_000; // past the cost margin
        vi.spyOn(Date, "now").mockReturnValue(clock);
        const callWS = windowWS(start, end, hour);
        const c = new LastSessionController(() => {});
        const run = (): void =>
          c.sync(
            makeHass(callWS, clock),
            stateWith({
              lastSessionDuration: length,
              entities: { records: COUNT, heating: HEAT },
            }),
            new Set(["cost"]),
            {
              lang: "en",
              cost: { entities: { total: COST } },
            },
          );
        run();
        for (let i = 0; i < 5; i++) await flush();
        // Every minute of the session lies in the requested window: the amount
        // is the whole session's, not a part of it.
        expect(c.snapshot.cost).toEqual({ text: String(length) });
        c.dispose();
        vi.restoreAllMocks();
      });
    }
  }

  it("retries a failed increase lookup instead of showing nothing forever", async () => {
    let fail = true;
    let clock = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => clock);
    const callWS = vi.fn((msg: HassWsMessage) => {
      if (msg.type === "history/history_during_period") {
        return Promise.resolve({});
      }
      if (msg.type === "recorder/statistics_during_period") {
        return fail
          ? Promise.reject(new Error("boom"))
          : Promise.resolve({
              [COUNT]: [{ start: clock - 3 * 3600_000, change: 1 }],
            });
      }
      return Promise.resolve({});
    });
    const hass = makeHass(callWS as unknown as Hass["callWS"], clock);
    const state = stateWith({
      entities: {
        heating: HEAT,
        lastSessionDuration: DURATION,
        records: COUNT,
      },
    });
    const c = new LastSessionController(() => {});
    const run = (): void =>
      c.sync(hass, state, new Set(["start"]), { lang: "en" });
    run();
    await flush();
    await flush();
    // A failed lookup is not "no session": nothing is guessed.
    expect(c.snapshot.start).toBeUndefined();
    fail = false;
    clock += 5 * 60_000;
    run();
    for (let i = 0; i < 3; i++) await flush();
    expect(c.snapshot.start).toBeDefined();
    expect(c.snapshot.approximate).toBe(true);
    c.dispose();
    vi.restoreAllMocks();
  });

  it("retries a failed history lookup instead of treating it as no session", async () => {
    let fail = true;
    let clock = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => clock);
    const callWS = vi.fn((msg: HassWsMessage) => {
      if (msg.type === "history/history_during_period") {
        return fail
          ? Promise.reject(new Error("boom"))
          : Promise.resolve({
              [HEAT]: [
                { s: "on", lu: (clock - 3600_000) / 1000 },
                { s: "off", lu: (clock - 1800_000) / 1000 },
              ],
            });
      }
      return Promise.resolve({});
    });
    const hass = makeHass(callWS as unknown as Hass["callWS"], clock);
    const c = new LastSessionController(() => {});
    const run = (): void =>
      c.sync(hass, stateWith(), new Set(["start"]), { lang: "en" });
    run();
    await flush();
    await flush();
    // Not shown as "~": a temporary error is not a session without history.
    expect(c.snapshot.start).toBeUndefined();
    fail = false;
    clock += 5 * 60_000;
    run();
    for (let i = 0; i < 3; i++) await flush();
    expect(c.snapshot.start).toBe(clock - 3600_000);
    expect(c.snapshot.approximate).toBe(false);
    c.dispose();
    vi.restoreAllMocks();
  });

  it("re-asks an empty history answer while the fallback shows, then stops", async () => {
    let rows: Array<{ s: string; lu: number }> = [];
    let clock = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => clock);
    const callWS = vi.fn((msg: HassWsMessage) => {
      if (msg.type === "history/history_during_period") {
        return Promise.resolve(rows.length ? { [HEAT]: rows } : {});
      }
      return Promise.resolve({});
    });
    const hass = makeHass(callWS as unknown as Hass["callWS"], clock);
    const c = new LastSessionController(() => {});
    const run = (): void =>
      c.sync(hass, stateWith(), new Set(["start"]), { lang: "en" });
    const asks = (): number =>
      callWS.mock.calls.filter(
        (m) => (m[0] as HassWsMessage).type === "history/history_during_period",
      ).length;
    run();
    await flush();
    await flush();
    expect(c.snapshot.start).toBeUndefined();
    const asked = asks();
    // Within the interval nothing is asked again, however many updates.
    clock += 60_000;
    for (let i = 0; i < 20; i++) {
      run();
      await flush();
    }
    expect(asks()).toBe(asked);
    // The recorder catches up: the retry finds the session.
    const onAt = clock - 3600_000;
    rows = [
      { s: "on", lu: onAt / 1000 },
      { s: "off", lu: (clock - 1800_000) / 1000 },
    ];
    clock += 5 * 60_000;
    run();
    for (let i = 0; i < 3; i++) await flush();
    expect(c.snapshot.start).toBe(onAt);
    c.dispose();
    vi.restoreAllMocks();
  });

  it("stops re-asking an empty history answer after the hour horizon", async () => {
    let clock = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => clock);
    const callWS = vi.fn(() => Promise.resolve({}) as Promise<unknown>);
    const hass = makeHass(callWS as unknown as Hass["callWS"], clock);
    const c = new LastSessionController(() => {});
    const run = (): void =>
      c.sync(hass, stateWith(), new Set(["start"]), { lang: "en" });
    const asks = (): number => callWS.mock.calls.length;
    run();
    await flush();
    await flush();
    const asked = asks();
    // Past the horizon the retry runs once and then stops.
    clock += 61 * 60_000;
    run();
    await flush();
    expect(asks()).toBe(asked + 1);
    clock += 5 * 60_000;
    run();
    await flush();
    expect(asks()).toBe(asked + 1);
    c.dispose();
    vi.restoreAllMocks();
  });

  it("re-asks when a value has no usable session, then shows the right pass", async () => {
    let clock = Date.UTC(2026, 5, 17, 19, 10, 0);
    vi.spyOn(Date, "now").mockImplementation(() => clock);
    // A fixed write time: the history key must not change by itself, so only
    // the retry can explain a second ask.
    const writtenAt = clock;
    let rows: Array<{ s: string; lu: number }> = [
      // An older pass of another length: no match for the 30 min shown.
      { s: "on", lu: (clock - 900_000) / 1000 },
      { s: "off", lu: (clock - 600_000) / 1000 },
    ];
    const callWS = vi.fn((msg: HassWsMessage) => {
      if (msg.type === "history/history_during_period") {
        return Promise.resolve(rows.length ? { [HEAT]: rows } : {});
      }
      return Promise.resolve({});
    });
    const c = new LastSessionController(() => {});
    const hass = (): Hass =>
      makeHass(callWS as unknown as Hass["callWS"], writtenAt);
    const run = (): void =>
      c.sync(hass(), stateWith(), new Set(["start"]), { lang: "en" });
    const asks = (): number =>
      callWS.mock.calls.filter(
        (m) => (m[0] as HassWsMessage).type === "history/history_during_period",
      ).length;
    run();
    await flush();
    await flush();
    // The value had no usable session: not final.
    expect(c.snapshot.start).toBeUndefined();
    const asked = asks();
    // The recorder writes the right pass.
    const onAt = clock - 3600_000;
    rows = [
      { s: "on", lu: onAt / 1000 },
      { s: "off", lu: (clock - 1800_000) / 1000 },
    ];
    clock += 5 * min(1);
    run();
    for (let i = 0; i < 3; i++) await flush();
    expect(asks()).toBe(asked + 1);
    expect(c.snapshot.start).toBe(onAt);
    c.dispose();
    vi.restoreAllMocks();
  });

  // ---- an answer that belongs to the previous session ----

  /** A counter that can move, with hour rows the test can replace. */
  function counterHarness(): {
    hass: Hass;
    clock: () => number;
    move: (ms: number) => void;
    setHour: (start: number) => void;
    run: (c: LastSessionController) => void;
  } {
    let clock = Date.UTC(2026, 5, 17, 19, 10, 0); // ten minutes into an hour
    vi.spyOn(Date, "now").mockImplementation(() => clock);
    let hourRows: Array<{ start: number; change: number }> = [];
    const callWS = vi.fn((msg: HassWsMessage) => {
      if (msg.type === "history/history_during_period")
        return Promise.resolve({});
      if (msg.type === "recorder/statistics_during_period") {
        const id = (msg.statistic_ids as string[])[0];
        return Promise.resolve({ [id]: hourRows });
      }
      if (msg.type === "recorder/statistic_during_period") {
        return Promise.resolve({ change: 5 });
      }
      return Promise.resolve({});
    });
    const hass = {
      states: {
        [HEAT]: { entity_id: HEAT, state: "off", attributes: {} },
        [COUNT]: { entity_id: COUNT, state: "14", attributes: {} },
      },
      config: { time_zone: "UTC" },
      callWS,
    } as unknown as Hass;
    const state = stateWith({
      entities: {
        heating: HEAT,
        lastSessionDuration: DURATION,
        records: COUNT,
      },
    });
    return {
      hass,
      clock: () => clock,
      move: (ms) => {
        clock += ms;
      },
      setHour: (start) => {
        hourRows = [{ start, change: 1 }];
      },
      run: (c) =>
        c.sync(hass, state, new Set(["start", "cost"]), {
          lang: "en",
          cost: { entities: { total: COST } },
        }),
    };
  }

  const rounds = async (): Promise<void> => {
    for (let i = 0; i < 5; i++) await flush();
  };

  const H = Date.UTC(2026, 5, 17, 19, 0, 0);

  it("keeps an older increase while nothing new was seen", async () => {
    const h = counterHarness();
    h.setHour(H - 3 * 3600_000);
    const c = new LastSessionController(() => {});
    h.run(c);
    await rounds();
    expect(c.snapshot.start).toBeDefined();
    expect(c.snapshot.cost).toEqual({ text: "5" });
    c.dispose();
    vi.restoreAllMocks();
  });

  it("hides the previous session while the new one's hour is not compiled", async () => {
    const h = counterHarness();
    h.setHour(H - 3 * 3600_000);
    const c = new LastSessionController(() => {});
    h.run(c);
    await rounds();
    expect(c.snapshot.start).toBeDefined();
    // The counter moves: the held window is known to be the previous one.
    (h.hass.states[COUNT] as { state: string }).state = "15";
    h.move(60_000);
    h.run(c);
    await rounds();
    expect(c.snapshot.start).toBeUndefined();
    expect(c.snapshot.cost).toBeUndefined();
    // Once the hour is compiled and the margin passed, both show again.
    h.setHour(H);
    h.move(2 * 3600_000);
    h.run(c);
    await rounds();
    expect(c.snapshot.start).toBeDefined();
    expect(c.snapshot.cost).toEqual({ text: "5" });
    c.dispose();
    vi.restoreAllMocks();
  });

  it("shows the restored value after a restart with a fresh last_changed", async () => {
    const h = counterHarness();
    h.setHour(H - 3 * 3600_000);
    // A new controller is a restart: the counter's value is seen for the first
    // time, so it is not an increase, and the compiled hour is accepted.
    const c = new LastSessionController(() => {});
    h.run(c);
    await rounds();
    expect(c.snapshot.start).toBeDefined();
    expect(c.snapshot.approximate).toBe(true);
    c.dispose();
    vi.restoreAllMocks();
  });

  // ---- every field belongs to the same session ----

  describe("the last session's fields agree", () => {
    const base = Date.now() - 3 * 86_400_000; // days back: past every margin
    const minToMs = (n: number): number => n * 60_000;

    interface Case {
      name: string;
      /** Completed on-periods, in minutes after base. */
      sessions: Array<[number, number]>;
      duration: number;
      energy: number;
      /** The window expected, in minutes after base, or "approx" / "hidden". */
      expect: [number, number] | "approx" | "hidden";
    }

    const cases: Case[] = [
      // The row seen live: a four minute heater cycle after a real session.
      {
        name: "short on/off after a real session",
        sessions: [
          [0, 131],
          [140, 144],
        ],
        duration: 131,
        energy: 14.63,
        expect: [0, 131],
      },
      {
        name: "only a short on/off",
        sessions: [[0, 4]],
        duration: 131,
        energy: 14.63,
        expect: "approx",
      },
      {
        name: "a real session with a short interruption",
        sessions: [
          [0, 60],
          [62, 102],
        ],
        duration: 102,
        energy: 12,
        expect: [0, 102],
      },
      {
        name: "a session with the cooldown counted in",
        sessions: [[0, 60]],
        duration: 90,
        energy: 9,
        expect: [0, 60],
      },
      {
        name: "two sessions of the same length",
        sessions: [
          [0, 60],
          [100, 160],
        ],
        duration: 60,
        energy: 6,
        expect: [100, 160],
      },
      {
        name: "nothing fits and no counter hour",
        sessions: [[0, 4]],
        duration: 131,
        energy: 14.63,
        expect: "hidden",
      },
    ];

    for (const one of cases) {
      it(one.name, async () => {
        const rows: Array<{ s: string; lu: number }> = [];
        for (const [on, off] of one.sessions) {
          rows.push({ s: "on", lu: (base + minToMs(on)) / 1000 });
          rows.push({ s: "off", lu: (base + minToMs(off)) / 1000 });
        }
        const calls: HassWsMessage[] = [];
        const callWS = vi.fn((msg: HassWsMessage) => {
          calls.push(msg);
          if (msg.type === "history/history_during_period") {
            return Promise.resolve({ [HEAT]: rows });
          }
          if (msg.type === "recorder/statistics_during_period") {
            const id = (msg.statistic_ids as string[])[0];
            // Only the last case has no hour: the counter's statistics are
            // missing there.
            return Promise.resolve(
              one.expect === "hidden"
                ? {}
                : { [id]: [{ start: base, change: 1 }] },
            );
          }
          if (msg.type === "recorder/statistic_during_period") {
            return Promise.resolve({ change: 7 });
          }
          return Promise.resolve({});
        });
        const hass = {
          states: {
            [HEAT]: { entity_id: HEAT, state: "off", attributes: {} },
            [COUNT]: { entity_id: COUNT, state: "15", attributes: {} },
          },
          config: { time_zone: "UTC" },
          callWS,
        } as unknown as Hass;
        const state = stateWith({
          lastSessionDuration: one.duration,
          lastSessionEnergy: one.energy,
          entities: {
            heating: HEAT,
            lastSessionDuration: DURATION,
            records: COUNT,
          },
        });
        const c = new LastSessionController(() => {});
        const run = (): void =>
          c.sync(hass, state, new Set(["start", "end", "cost"]), {
            lang: "en",
            cost: { entities: { total: COST } },
          });
        run();
        for (let i = 0; i < 6; i++) await flush();

        if (one.expect === "hidden") {
          expect(c.snapshot.start).toBeUndefined();
          expect(c.snapshot.end).toBeUndefined();
          expect(c.snapshot.cost).toBeUndefined();
        } else if (one.expect === "approx") {
          expect(c.snapshot.approximate).toBe(true);
          // The fallback window is exactly the integration's length.
          expect(c.snapshot.end! - c.snapshot.start!).toBe(
            minToMs(one.duration),
          );
        } else {
          const [on, off] = one.expect;
          expect(c.snapshot.start).toBe(base + minToMs(on));
          expect(c.snapshot.end).toBe(base + minToMs(off));
          expect(c.snapshot.approximate).toBe(false);
          // The times belong to the integration's session: its length is
          // within what gaps and cooldown can add.
          const length = (c.snapshot.end! - c.snapshot.start!) / 60_000;
          expect(length).toBeLessThanOrEqual(one.duration + 5);
          expect(length).toBeGreaterThanOrEqual(one.duration / 2);
        }
        // Length and energy always come from the same integration snapshot.
        const tr = (k: string): string => k;
        const folded = {
          ...state,
          ...c.snapshot,
          numberDisplay: { locale: "en" },
        };
        expect(
          BADGE_ITEMS.last_session_duration.value(
            { ...folded, lastSession: c.snapshot },
            tr,
          ),
        ).toEqual({ text: String(one.duration), unit: "min" });
        expect(
          BADGE_ITEMS.last_session_energy.value(
            { ...folded, lastSession: c.snapshot },
            tr,
          ),
        ).toEqual({ text: one.energy.toFixed(1), unit: "kWh" });
        c.dispose();
        vi.restoreAllMocks();
      });
    }
  });

  it("asks for nothing when no field is shown", () => {
    const ws = lastWS({});
    const c = controller(makeHass(ws.callWS, min(100)), stateWith(), []);
    expect(ws.calls).toHaveLength(0);
    c.dispose();
  });
});

describe("the history retry is bounded", () => {
  it("stops re-asking when the candidate keeps falling on the energy check", async () => {
    const ENERGY = "sensor.energy";
    let clock = Date.UTC(2026, 5, 17, 19, 10, 0);
    vi.spyOn(Date, "now").mockImplementation(() => clock);
    let history = 0;
    const callWS = vi.fn((msg: HassWsMessage) => {
      if (msg.type === "history/history_during_period") {
        history++;
        return Promise.resolve({
          [HEAT]: [
            { s: "on", lu: (clock - 3600_000) / 1000 },
            { s: "off", lu: (clock - 1800_000) / 1000 },
          ],
        });
      }
      if (msg.type === "recorder/statistics_during_period") {
        return Promise.resolve({});
      }
      if (msg.type === "recorder/statistic_during_period") {
        // Never matches the integration's last-session energy.
        return Promise.resolve({ change: 999 });
      }
      return Promise.resolve({});
    });
    const c = new LastSessionController(() => {});
    const run = (): void =>
      c.sync(
        makeHass(callWS as unknown as Hass["callWS"], clock),
        stateWith({
          lastSessionEnergy: 5,
          entities: { heating: HEAT, energy: ENERGY },
        }),
        new Set(["last_session_start", "last_session_cost"] as never[]),
        { lang: "en", cost: { entities: { total: COST } } },
      );
    const counts: number[] = [];
    for (let step = 1; step <= 48; step++) {
      clock += 5 * min(1);
      run();
      for (let i = 0; i < 5; i++) await flush();
      if (step % 12 === 0) counts.push(history);
    }
    // Bounded, and it stops growing once the hour horizon has passed.
    expect(counts[0]).toBeLessThanOrEqual(4);
    expect(counts[3]).toBe(counts[2]);
    c.dispose();
    vi.restoreAllMocks();
  });
});

describe("LastSessionController follows a changed length", () => {
  it("moves the counter window with the length, without another call", async () => {
    const hour = Date.now() - 3 * 3600_000;
    const ws = lastWS({ history: [], increaseHour: hour });
    const hass = makeHass(ws.callWS, min(100));
    const c = new LastSessionController(() => {});
    const base = stateWith({
      entities: {
        heating: HEAT,
        lastSessionDuration: DURATION,
        records: COUNT,
      },
    });
    const run = (duration: number | undefined): void =>
      c.sync(
        hass,
        { ...base, lastSessionDuration: duration },
        new Set(["start", "end"]),
        { lang: "en" },
      );
    run(30);
    await flush();
    expect(c.snapshot.end).toBe(hour + 30 * 60_000);
    expect(c.snapshot.start).toBe(hour);
    const calls = ws.calls.length;

    run(60);
    expect(c.snapshot.start).toBe(hour + 30 * 60_000 - 60 * 60_000);
    run(undefined);
    expect(c.snapshot.start).toBeUndefined();
    run(45);
    expect(c.snapshot.start).toBe(hour + 30 * 60_000 - 45 * 60_000);
    // Only the answer that already arrived is used: no new request.
    expect(ws.calls.length).toBe(calls);
    c.dispose();
  });
});

describe("LastSessionController ties the counter hour to its key", () => {
  it("never shows the previous session's hour under a new counter value", async () => {
    const H = 3600_000;
    const hour1 = Date.now() - 3 * H;
    const hour2 = Date.now() - 2 * H;
    const COUNT2 = "sensor.records2";
    let phase: "value1" | "pending" | "value2" = "value1";
    let pendingReject: ((e: unknown) => void) | undefined;
    const callWS = vi.fn((msg: HassWsMessage) => {
      if (msg.type === "history/history_during_period")
        return Promise.resolve({});
      if (msg.type === "recorder/statistics_during_period") {
        const id = (msg.statistic_ids as string[])[0];
        if (phase === "value1")
          return Promise.resolve({ [id]: [{ start: hour1, change: 1 }] });
        if (phase === "value2")
          return Promise.resolve({ [id]: [{ start: hour2, change: 1 }] });
        return new Promise((_, reject) => {
          pendingReject = reject;
        });
      }
      return Promise.resolve({ change: 1 });
    });
    const hass = {
      states: {
        [HEAT]: { entity_id: HEAT, state: "off", attributes: {} },
        [DURATION]: {
          entity_id: DURATION,
          state: "30",
          attributes: {},
          last_updated: new Date(min(100)).toISOString(),
        },
        [COUNT]: { entity_id: COUNT, state: "5", attributes: {} },
        [COUNT2]: { entity_id: COUNT2, state: "6", attributes: {} },
      },
      callWS,
    } as unknown as Hass;
    let now = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const c = new LastSessionController(() => {});
    const state = stateWith({
      entities: {
        heating: HEAT,
        lastSessionDuration: DURATION,
        records: COUNT,
      },
    });
    const run = (duration: number | undefined): void =>
      c.sync(
        hass,
        { ...state, lastSessionDuration: duration },
        new Set(["start", "end"]),
        { lang: "en" },
        now,
      );

    run(30);
    await flush();
    expect(c.snapshot.end).toBe(hour1 + 30 * 60_000);

    // The counter is unavailable: still the same session, same window.
    hass.states[COUNT].state = "unavailable";
    run(30);
    await flush();
    expect(c.snapshot.end).toBe(hour1 + 30 * 60_000);

    // A new counter value and length; the lookup is out.
    hass.states[COUNT].state = "6";
    phase = "pending";
    now += min(6);
    run(60);
    await flush();
    // (a) while out: the previous session's hour must not pair with the new length.
    expect(c.snapshot.start).toBeUndefined();
    expect(c.snapshot.end).toBeUndefined();

    // (b) it fails: still nothing.
    pendingReject!(new Error("boom"));
    await flush();
    run(60);
    expect(c.snapshot.start).toBeUndefined();
    expect(c.snapshot.end).toBeUndefined();

    // (c) it answers: the right window.
    phase = "value2";
    now += min(6);
    run(60);
    await flush();
    expect(c.snapshot.end).toBe(hour2 + 30 * 60_000);
    expect(c.snapshot.start).toBe(hour2 + 30 * 60_000 - 60 * 60_000);

    // Another counter entity with the same value: its hour is not the old one.
    state.entities.records = COUNT2;
    phase = "pending";
    now += min(6);
    run(60);
    expect(c.snapshot.end).toBeUndefined();
    c.dispose();
    vi.restoreAllMocks();
  });
});

describe("resolveLastSession", () => {
  const H = 3600_000;
  const base = Date.parse("2026-06-17T12:00:00Z");
  const exact = (end: number, len = 30): SessionWindow => ({
    start: end - len * 60_000,
    end,
    costStart: end - len * 60_000,
    costEnd: end,
    costReadyAt: end,
    approximate: false,
  });
  const facts = (over: Partial<LastSessionFacts>): LastSessionFacts => ({
    historySource: true,
    historyAnswered: true,
    duration: 30,
    ...over,
  });

  // One row per reasonable cell; the expectation is written by hand.
  const rows: Array<
    [
      string,
      LastSessionFacts,
      { window: "exact" | "counter" | "none"; needIncrease: boolean },
    ]
  > = [
    [
      "exact, right length, no increase seen",
      facts({ exact: exact(base), exactFor: 30 }),
      { window: "exact", needIncrease: false },
    ],
    [
      "exact, other length",
      facts({ exact: exact(base), exactFor: 45 }),
      { window: "none", needIncrease: true },
    ],
    [
      "exact, increase after the session",
      facts({ exact: exact(base), exactFor: 30, increaseAt: base + H }),
      { window: "none", needIncrease: true },
    ],
    [
      "exact, overlapping increase",
      facts({
        exact: exact(base),
        exactFor: 30,
        increaseAt: base + 10 * 60_000,
      }),
      { window: "exact", needIncrease: false },
    ],
    [
      "exact, no length: uses 2x the session",
      facts({
        exact: exact(base, 20),
        exactFor: undefined,
        duration: undefined,
        increaseAt: base + 20 * 60_000,
      }),
      { window: "exact", needIncrease: false },
    ],
    [
      "exact, no length, increase far after",
      facts({
        exact: exact(base, 20),
        exactFor: undefined,
        duration: undefined,
        increaseAt: base + 3 * H,
      }),
      { window: "none", needIncrease: true },
    ],
    [
      "no history source, hour and length",
      facts({
        historySource: false,
        historyAnswered: false,
        increaseHour: base,
      }),
      { window: "counter", needIncrease: false },
    ],
    [
      "history pending, hour cached",
      facts({ historyAnswered: false, increaseHour: base }),
      { window: "none", needIncrease: false },
    ],
    [
      "history answered, no hour",
      facts({}),
      { window: "none", needIncrease: true },
    ],
    [
      "history answered, hour, no length value",
      facts({ increaseHour: base, duration: undefined }),
      { window: "none", needIncrease: false },
    ],
    [
      "history answered, hour, no length at all (same)",
      facts({ increaseHour: base, duration: undefined }),
      { window: "none", needIncrease: false },
    ],
    [
      "counter key stale: hour not passed",
      facts({ increaseHour: undefined }),
      { window: "none", needIncrease: true },
    ],
  ];

  it.each(rows)("%s", (_label, f, expected) => {
    const plan = resolveLastSession(f);
    if (expected.window === "exact") expect(plan.window).toEqual(f.exact);
    else if (expected.window === "counter") {
      expect(plan.window?.approximate).toBe(true);
      expect(plan.window?.end).toBe(f.increaseHour! + 30 * 60_000);
    } else expect(plan.window).toBeUndefined();
    expect(plan.needIncrease).toBe(expected.needIncrease);
  });
});

describe("LastSessionController Codex cases", () => {
  it("never shows a late history session that cannot be the counter's", async () => {
    const H = 3600_000;
    const todayHour = Date.now() - 20 * 60_000;
    let resolveHistory: ((v: unknown) => void) | undefined;
    const callWS = vi.fn((msg: HassWsMessage) => {
      if (msg.type === "history/history_during_period") {
        return new Promise((r) => {
          resolveHistory = r;
        });
      }
      if (msg.type === "recorder/statistics_during_period") {
        const id = (msg.statistic_ids as string[])[0];
        return Promise.resolve({ [id]: [{ start: todayHour, change: 1 }] });
      }
      return Promise.resolve({ change: 1 });
    });
    const hass = {
      states: {
        [HEAT]: { entity_id: HEAT, state: "off", attributes: {} },
        [DURATION]: {
          entity_id: DURATION,
          state: "30",
          attributes: {},
          last_updated: new Date(min(100)).toISOString(),
        },
        [COUNT]: { entity_id: COUNT, state: "5", attributes: {} },
      },
      callWS,
    } as unknown as Hass;
    const c = new LastSessionController(() => {});
    const state = stateWith({
      entities: {
        heating: HEAT,
        lastSessionDuration: DURATION,
        records: COUNT,
      },
    });
    const run = (): void =>
      c.sync(hass, state, new Set(["start", "end"]), { lang: "en" });
    run();
    await flush();
    // The counter increases, visibly to the card.
    hass.states[COUNT].state = "6";
    run();
    await flush();
    // The late history answers yesterday's session, with the same length.
    const yOff = Date.now() - 24 * H;
    resolveHistory!({
      [HEAT]: [
        { s: "on", lu: (yOff - 30 * 60_000) / 1000 },
        { s: "off", lu: yOff / 1000 },
      ],
    });
    await flush();
    expect(c.snapshot.end).not.toBe(yOff);
    // The counter's own window is shown instead.
    expect(c.snapshot.end).toBe(todayHour + 30 * 60_000);
    c.dispose();
  });

  it("uses the counter path when no history source is mapped", async () => {
    const hour = Date.now() - 3 * 3600_000;
    const ws = lastWS({ history: [], increaseHour: hour });
    const state = stateWith({
      entities: { lastSessionDuration: DURATION, records: COUNT },
    });
    const c = controller(makeHass(ws.callWS, min(100)), state, [
      "start",
      "end",
    ]);
    await flush();
    expect(c.snapshot.end).toBe(hour + 30 * 60_000);
    expect(c.snapshot.start).toBe(hour);
    c.dispose();
  });
});

describe("a history answer the counter increase makes unusable", () => {
  const H = 3600_000;
  const T0 = Date.UTC(2026, 5, 17, 19, 10, 0);

  // {answer before the increase, after} x {same length as yesterday, new}
  // x {the recorder catches up at the next attempt, never}.
  for (const order of [
    "answer before the increase",
    "answer after the increase",
  ] as const)
    for (const len of ["same length as yesterday", "new length"] as const)
      for (const recorder of ["catches up", "never"] as const)
        it(`${order}, ${len}, recorder ${recorder}`, async () => {
          const c = new LastSessionController(() => {});
          try {
            let clock = T0;
            vi.spyOn(Date, "now").mockImplementation(() => clock);
            const duration = len === "same length as yesterday" ? 30 : 120;
            // Yesterday's pass: 30 minutes, a day back. The new pass ends at
            // the increase and is as long as the integration says.
            const yOff = T0 - 24 * H;
            const yOn = yOff - 30 * 60_000;
            const newOn = T0 - duration * 60_000;
            let rows = [
              { s: "on", lu: yOn / 1000 },
              { s: "off", lu: yOff / 1000 },
            ];
            let held: ((v: unknown) => void) | undefined;
            let hold = true;
            const callWS = vi.fn((msg: HassWsMessage) => {
              if (msg.type === "history/history_during_period") {
                const answer = { [HEAT]: [...rows] };
                if (hold) {
                  hold = false;
                  return new Promise((r) => {
                    held = r;
                  });
                }
                return Promise.resolve(answer);
              }
              return Promise.resolve({});
            });
            const hass = {
              states: {
                [HEAT]: { entity_id: HEAT, state: "off", attributes: {} },
                [DURATION]: {
                  entity_id: DURATION,
                  state: String(duration),
                  attributes: {},
                  // Fixed: only a retry can explain a second ask.
                  last_updated: new Date(T0 - 3 * H).toISOString(),
                },
                [COUNT]: { entity_id: COUNT, state: "5", attributes: {} },
              },
              callWS,
            } as unknown as Hass;
            const state = stateWith({
              lastSessionDuration: duration,
              entities: {
                heating: HEAT,
                lastSessionDuration: DURATION,
                records: COUNT,
              },
            });
            const run = (): void =>
              c.sync(hass, state, new Set(["start", "end"]), { lang: "en" });
            const asks = (): number =>
              callWS.mock.calls.filter(
                (m) =>
                  (m[0] as HassWsMessage).type ===
                  "history/history_during_period",
              ).length;
            const settle = async (): Promise<void> => {
              for (let i = 0; i < 5; i++) await flush();
            };
            run();
            await flush();
            const increase = async (): Promise<void> => {
              (hass.states[COUNT] as { state: string }).state = "6";
              run();
              await settle();
            };
            if (order === "answer before the increase") {
              held!({ [HEAT]: [...rows] });
              await settle();
              await increase();
            } else {
              await increase();
              held!({ [HEAT]: [...rows] });
              await settle();
            }
            // The previous pass is never shown once the increase is known.
            expect(c.snapshot.start).not.toBe(yOn);
            const atIncrease = asks();
            if (recorder === "catches up") {
              rows = [
                ...rows,
                { s: "on", lu: newOn / 1000 },
                { s: "off", lu: T0 / 1000 },
              ];
            }
            const counts: number[] = [];
            for (let step = 1; step <= 36; step++) {
              clock += 5 * 60_000;
              run();
              await settle();
              expect(c.snapshot.start).not.toBe(yOn);
              if (step % 12 === 0) counts.push(asks());
            }
            if (recorder === "catches up") {
              // Exact times, in the same controller: no reload.
              expect(c.snapshot.start).toBe(newOn);
              expect(c.snapshot.end).toBe(T0);
              expect(c.snapshot.approximate).toBe(false);
            } else {
              // Bounded like an empty answer: it stops, and it did retry.
              expect(counts[2]).toBe(counts[1]);
              expect(counts[2]).toBeLessThanOrEqual(16);
              expect(counts[2]).toBeGreaterThan(atIncrease);
            }
          } finally {
            c.dispose();
            vi.restoreAllMocks();
          }
        });
});

describe("resolveLastSession: every combination", () => {
  const H = 3600_000;
  const base = Date.parse("2026-06-17T12:00:00Z");
  const windowEndingAt = (end: number, len = 30): SessionWindow => ({
    start: end - len * 60_000,
    end,
    costStart: end - len * 60_000,
    costEnd: end,
    costReadyAt: end,
    approximate: false,
  });

  const exactKinds = ["missing", "right", "yesterday's"] as const;
  const exactForKinds = ["same", "other"] as const;
  const sourceKinds = ["mapped", "none"] as const;
  const answeredKinds = ["answered", "unanswered"] as const;
  const hourKinds = ["hour", "no hour"] as const;
  const lengthKinds = ["length", "no length"] as const;
  const increaseKinds = ["increase seen", "no increase"] as const;

  for (const exactKind of exactKinds)
    for (const exactForKind of exactForKinds)
      for (const sourceKind of sourceKinds)
        for (const answeredKind of answeredKinds)
          for (const hourKind of hourKinds)
            for (const lengthKind of lengthKinds)
              for (const increaseKind of increaseKinds)
                it(`exact ${exactKind}, exactFor ${exactForKind}, source ${sourceKind}, ${answeredKind}, ${hourKind}, ${lengthKind}, ${increaseKind}`, () => {
                  const duration = lengthKind === "length" ? 30 : undefined;
                  const increaseAt =
                    increaseKind === "increase seen" ? base : undefined;
                  // Right: the pass the counter counted, ending at the
                  // increase. Yesterday's: five hours earlier, 30 minutes.
                  const exact =
                    exactKind === "missing"
                      ? undefined
                      : exactKind === "right"
                        ? windowEndingAt(base + 10 * 60_000)
                        : windowEndingAt(base - 5 * H);
                  const f: LastSessionFacts = {
                    exact,
                    exactFor: exactForKind === "same" ? duration : 45,
                    historySource: sourceKind === "mapped",
                    historyAnswered: answeredKind === "answered",
                    increaseHour: hourKind === "hour" ? base - H : undefined,
                    duration,
                    increaseAt,
                  };

                  // The rule, on its own: the exact window shows only when
                  // it was matched with the current length and it cannot end
                  // before the increase (the pass runs back from it by at
                  // least the length, or twice its own span without one,
                  // plus five minutes). Else, once the history is settled
                  // (answered, or no source at all), a known hour and length
                  // give the approximate window. Else nothing shows, and the
                  // increase lookup is needed exactly when the history is
                  // settled and no hour is known.
                  const exactShown =
                    exact !== undefined &&
                    f.exactFor === duration &&
                    (increaseAt === undefined ||
                      exact.end >
                        increaseAt -
                          ((duration ??
                            (2 * (exact.end - exact.start)) / 60_000) +
                            5) *
                            60_000);
                  const settled = f.historyAnswered || !f.historySource;
                  const counterShown =
                    !exactShown &&
                    settled &&
                    f.increaseHour !== undefined &&
                    duration !== undefined;

                  const plan = resolveLastSession(f);
                  expect(plan.historyUsable).toBe(exactShown);
                  expect(plan.needIncrease).toBe(
                    !exactShown &&
                      !counterShown &&
                      settled &&
                      f.increaseHour === undefined,
                  );
                  if (exactShown) expect(plan.window).toEqual(exact);
                  else if (counterShown) {
                    expect(plan.window?.approximate).toBe(true);
                    expect(plan.window?.end).toBe(
                      f.increaseHour! + 30 * 60_000,
                    );
                    expect(plan.window?.start).toBe(
                      f.increaseHour! + 30 * 60_000 - duration! * 60_000,
                    );
                  } else expect(plan.window).toBeUndefined();
                });
});

describe("the increase time is when it happened", () => {
  const T = Date.UTC(2026, 5, 17, 19, 10, 0);
  const H = 3600_000;
  const on = T - 4 * H;
  const off = T - 3 * H; // the pass ended three hours ago

  /** One full run where the counter's new value is delivered late: its last
   * change says when it really moved. */
  async function runLate(opts: {
    rows: Array<{ s: string; lu: number }>;
    lastChanged: number;
    hour?: number;
    duration?: number;
  }): Promise<LastSessionController> {
    let clock = T;
    vi.spyOn(Date, "now").mockImplementation(() => clock);
    const callWS = vi.fn((msg: HassWsMessage) => {
      if (msg.type === "history/history_during_period") {
        return Promise.resolve(opts.rows.length ? { [HEAT]: opts.rows } : {});
      }
      if (msg.type === "recorder/statistics_during_period") {
        const id = (msg.statistic_ids as string[])[0];
        return Promise.resolve(
          opts.hour === undefined
            ? {}
            : { [id]: [{ start: opts.hour, change: 1 }] },
        );
      }
      if (msg.type === "recorder/statistic_during_period") {
        return Promise.resolve({ change: null });
      }
      return Promise.resolve({});
    });
    const hass = makeHass(callWS as unknown as Hass["callWS"], min(100));
    const countState = (state: string): HassEntityState => ({
      entity_id: COUNT,
      state,
      attributes: {},
      last_changed: new Date(opts.lastChanged).toISOString(),
    });
    hass.states[COUNT] = countState("5");
    const c = new LastSessionController(() => {});
    const run = (): void =>
      c.sync(
        hass,
        stateWith({
          lastSessionDuration: opts.duration ?? 60,
          entities: {
            heating: HEAT,
            lastSessionDuration: DURATION,
            records: COUNT,
          },
        }),
        new Set(["start", "end"]),
        { lang: "en" },
      );
    run();
    for (let i = 0; i < 3; i++) await flush();
    // The counter moved long ago; the card only learns it now.
    hass.states[COUNT] = countState("6");
    run();
    for (let i = 0; i < 3; i++) await flush();
    // The retry the unusable answer scheduled.
    clock += 5 * min(1);
    run();
    for (let i = 0; i < 4; i++) await flush();
    return c;
  }

  it("keeps the exact times when the counter arrives late", async () => {
    const c = await runLate({
      rows: [
        { s: "on", lu: on / 1000 },
        { s: "off", lu: off / 1000 },
      ],
      lastChanged: off,
    });
    expect(c.snapshot.start).toBe(on);
    expect(c.snapshot.end).toBe(off);
    expect(c.snapshot.approximate).toBe(false);
    c.dispose();
    vi.restoreAllMocks();
  });

  it("keeps the counter window when the counter arrives late", async () => {
    const hour = off - 10 * 60_000; // the hour the pass ended in
    const c = await runLate({ rows: [], lastChanged: off, hour });
    expect(c.snapshot.approximate).toBe(true);
    expect(c.snapshot.end).toBe(hour + 30 * 60_000);
    c.dispose();
    vi.restoreAllMocks();
  });

  it("still rejects yesterday's times for a live increase", async () => {
    const yOff = T - 24 * H;
    const c = await runLate({
      rows: [
        { s: "on", lu: (yOff - 30 * 60_000) / 1000 },
        { s: "off", lu: yOff / 1000 },
      ],
      lastChanged: T, // seen as it happens
      duration: 30,
    });
    expect(c.snapshot.start).not.toBe(yOff - 30 * 60_000);
    c.dispose();
    vi.restoreAllMocks();
  });
});

describe("a candidate that loses its reason to wait", () => {
  const ENERGY = "sensor.energy";

  interface Run {
    sync: () => void;
    setUnit: (unit: string | undefined) => void;
    resolveEnergy: (change: number) => void;
    advance: (ms: number) => void;
    history: () => number;
    energy: () => number;
    hasCandidate: () => boolean;
    start: () => number | undefined;
    dispose: () => void;
  }

  /** No length entity, so the history candidate must be checked against the
   * energy; the unit of that sensor is what the test changes. */
  function run(offAgoMin: number): Run {
    let clock = Date.UTC(2026, 5, 17, 19, 10, 0);
    vi.spyOn(Date, "now").mockImplementation(() => clock);
    // The recorded pass does not move with the clock.
    const off = clock - offAgoMin * 60_000;
    const pending: Array<(v: unknown) => void> = [];
    let history = 0;
    let energy = 0;
    const callWS = vi.fn((msg: HassWsMessage) => {
      if (msg.type === "history/history_during_period") {
        history++;
        return Promise.resolve({
          [HEAT]: [
            { s: "on", lu: (off - 3600_000) / 1000 },
            { s: "off", lu: off / 1000 },
          ],
        });
      }
      if (msg.type === "recorder/statistic_during_period") {
        energy++;
        return new Promise((r) => pending.push(r as (v: unknown) => void));
      }
      return Promise.resolve({});
    });
    const hass = makeHass(callWS as unknown as Hass["callWS"], min(100));
    hass.states[ENERGY] = {
      entity_id: ENERGY,
      state: "100",
      attributes: { unit_of_measurement: "kWh" },
    };
    const c = new LastSessionController(() => {});
    const state = stateWith({
      // No length at all: the candidate is the no-length path.
      lastSessionDuration: undefined,
      lastSessionEnergy: 6,
      entities: { heating: HEAT, energy: ENERGY },
    });
    const sync = (): void =>
      c.sync(hass, state, new Set(["start", "end"]), { lang: "en" });
    return {
      sync,
      setUnit: (unit) => {
        hass.states[ENERGY] = {
          entity_id: ENERGY,
          state: "100",
          attributes: unit === undefined ? {} : { unit_of_measurement: unit },
        };
        sync();
      },
      resolveEnergy: (change) => pending.shift()?.({ change }),
      advance: (ms) => {
        clock += ms;
      },
      history: () => history,
      energy: () => energy,
      hasCandidate: () =>
        (c as unknown as { _candidate?: unknown })._candidate !== undefined,
      start: () => c.snapshot.start,
      dispose: () => {
        c.dispose();
        vi.restoreAllMocks();
      },
    };
  }

  type Step = "sync" | "unavailable" | "kWh" | "MWh" | "resolve" | "wait6";
  // {before the call, during it} x {kWh to MWh, unavailable and back in kWh,
  // unavailable and back in MWh}. Before the call the energy check is still
  // held by the cost margin, so the unit changes first.
  const cases: Array<[string, number, Step[]]> = [
    ["before the call, kWh to MWh", 1, ["sync", "MWh", "wait6", "resolve"]],
    [
      "before the call, unavailable and back in kWh",
      1,
      ["sync", "unavailable", "kWh", "wait6", "resolve"],
    ],
    [
      "before the call, unavailable and back in MWh",
      1,
      ["sync", "unavailable", "MWh", "wait6", "resolve"],
    ],
    [
      "during the call, kWh to MWh",
      20,
      ["sync", "MWh", "resolve", "wait6", "resolve"],
    ],
    [
      "during the call, unavailable and back in kWh",
      20,
      ["sync", "unavailable", "kWh", "resolve"],
    ],
    [
      "during the call, unavailable and back in MWh",
      20,
      ["sync", "unavailable", "MWh", "resolve", "wait6", "resolve"],
    ],
  ];

  for (const [name, offAgoMin, steps] of cases)
    it(name, async () => {
      const r = run(offAgoMin);
      for (const step of steps) {
        if (step === "sync") {
          r.sync();
          for (let i = 0; i < 3; i++) await flush();
        } else if (step === "wait6") {
          r.advance(6 * 60_000);
          r.sync();
          for (let i = 0; i < 4; i++) await flush();
        } else if (step === "resolve") {
          r.resolveEnergy(6);
          for (let i = 0; i < 3; i++) await flush();
        } else if (step === "unavailable") {
          const asked = r.history();
          r.setUnit(undefined);
          // The unit is unknown, not changed: the candidate waits, nothing is
          // asked again.
          expect(r.hasCandidate()).toBe(true);
          expect(r.history()).toBe(asked);
        } else {
          r.setUnit(step);
        }
      }
      // The exact times at last, without a reload.
      expect(r.start()).toBeDefined();
      // Bounded: nothing more over the next three hours.
      const asked = r.history();
      expect(asked).toBeLessThanOrEqual(3);
      for (let step = 0; step < 36; step++) {
        r.advance(5 * 60_000);
        r.sync();
        await flush();
      }
      expect(r.history()).toBe(asked);
      r.dispose();
    });
});
