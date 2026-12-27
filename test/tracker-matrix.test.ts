import { describe, it, expect, vi, afterEach } from "vitest";
import {
  PeriodStatsController,
  StatisticTracker,
} from "../src/utils/statistics";
import { sessionFigures, type SessionFigureKey } from "../src/utils/sessions";
import { energyFigures } from "../src/utils/energy";
import { timeFigures } from "../src/utils/time";
import { CostsController } from "../src/utils/costs";
import type {
  EnergyStatKey,
  Hass,
  SaunaState,
  TimeStatKey,
} from "../src/types";

// The statistics tracker's answer matrix, and the same "empty first, value
// later" proof for each family that reads it.

afterEach(() => {
  vi.useRealTimers();
});

const flush = async (): Promise<void> => {
  await vi.advanceTimersByTimeAsync(0);
};

/** A callWS whose answers the test resolves, counting the requests. */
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
  const mock = vi.fn(
    () =>
      new Promise((resolve, reject) => {
        pending.push({ resolve, reject });
      }),
  );
  return {
    callWS: mock as unknown as Hass["callWS"],
    resolve: (i, value) => pending[i].resolve(value),
    reject: (i, err) => pending[i].reject(err),
    calls: () => pending.length,
  };
}

type Answer = "value" | "empty" | "error";

const answer = (
  ws: ReturnType<typeof deferredWS>,
  i: number,
  what: Answer,
): void => {
  if (what === "value") ws.resolve(i, { change: 5 + i });
  else if (what === "empty") ws.resolve(i, {});
  else ws.reject(i, new Error("boom"));
};

/** What the tracker should show after an answer, given what it showed before. */
function expected(
  before: number | undefined,
  what: Answer,
  index: number,
): number | undefined {
  if (what === "value") return 5 + index;
  if (what === "empty") return undefined;
  return before; // an error keeps the last value
}

const hassWith = (callWS: Hass["callWS"]): Hass =>
  ({ states: {}, config: { time_zone: "UTC" }, callWS }) as unknown as Hass;

describe("StatisticTracker answers", () => {
  const ANSWERS: Answer[] = ["value", "empty", "error"];
  for (const first of ANSWERS) {
    for (const second of ANSWERS) {
      it(`${first} then ${second}`, async () => {
        vi.useFakeTimers({ now: new Date(2026, 5, 17, 12) });
        const ws = deferredWS();
        const tr = new StatisticTracker(() => {});
        const hass = hassWith(ws.callWS);
        const query = (token: string) => ({
          statisticId: "sensor.t",
          period: { calendar: "month" } as const,
          token,
        });
        tr.sync(hass, "s", query("1"));
        expect(ws.calls()).toBe(1);
        answer(ws, 0, first);
        await flush();
        const afterFirst = expected(undefined, first, 0);
        expect(tr.value("s")).toBe(afterFirst);

        // Twenty syncs inside the wait add no request.
        for (let i = 0; i < 20; i++) {
          tr.sync(hass, "s", query(`2-${i}`));
        }
        expect(ws.calls()).toBe(1);
        await vi.advanceTimersByTimeAsync(10_000);
        // Exactly one request after the wait.
        expect(ws.calls()).toBe(2);
        answer(ws, 1, second);
        await flush();
        expect(tr.value("s")).toBe(expected(afterFirst, second, 1));
        // The same query is not asked again once the wait has passed.
        await vi.advanceTimersByTimeAsync(10_000);
        tr.sync(hass, "s", query("2-19"));
        expect(ws.calls()).toBe(2);
        tr.dispose();
      });
    }
  }
});

// ---- the families: empty first, then a value, without a reload ----

const saunaState = (entities: Record<string, string>): SaunaState => ({
  integration: "harvia_sauna",
  deviceId: "d",
  serviceDeviceId: "d",
  available: true,
  status: "off",
  entities,
});

interface Family {
  name: string;
  /** The sensor whose value moves after the empty answer. */
  source: string;
  /** What the family shows for the month, if any. */
  value: () => number | undefined;
  /** Sync once more. */
  sync: () => void;
  dispose: () => void;
}

function families(states: Hass): Family[] {
  const sessionState = saunaState({ records: "sensor.records" });
  const sessions = new PeriodStatsController<SessionFigureKey>(() => {});
  const energy = new PeriodStatsController<EnergyStatKey>(() => {});
  const time = new PeriodStatsController<TimeStatKey>(() => {});
  const costs = new CostsController(() => {});
  const energyState = saunaState({ energy: "sensor.energy" });
  const timeState = saunaState({ totalBathingHours: "sensor.bathing" });
  const syncSessions = (): void => {
    sessions.sync(
      states,
      sessionFigures(states, sessionState, new Set(["month"]), undefined),
    );
  };
  const syncEnergy = (): void => {
    energy.sync(
      states,
      energyFigures(states, energyState, new Set(["month"]), undefined),
    );
  };
  const syncTime = (): void => {
    time.sync(
      states,
      timeFigures(states, timeState, new Set(["month"]), undefined),
    );
  };
  const syncCosts = (): void => {
    costs.sync(
      states,
      { entities: { total: "sensor.cost" } },
      new Set(["month"]),
      "en",
    );
  };
  return [
    {
      name: "sessions",
      source: "sensor.records",
      value: () => sessions.snapshot.values.month,
      sync: syncSessions,
      dispose: () => sessions.dispose(),
    },
    {
      name: "energy",
      source: "sensor.energy",
      value: () => energy.snapshot.values.month,
      sync: syncEnergy,
      dispose: () => energy.dispose(),
    },
    {
      name: "time",
      source: "sensor.bathing",
      value: () => time.snapshot.values.month,
      sync: syncTime,
      dispose: () => time.dispose(),
    },
    {
      name: "costs",
      source: "sensor.cost",
      value: () => costs.snapshot.costs.month?.text as never,
      sync: syncCosts,
      dispose: () => costs.dispose(),
    },
  ];
}

describe("each family shows a value that arrives later", () => {
  for (const name of ["sessions", "energy", "time", "costs"]) {
    it(name, async () => {
      vi.useFakeTimers({ now: new Date(2026, 5, 17, 12) });
      const ws = deferredWS();
      const hass = {
        states: {
          "sensor.records": {
            entity_id: "sensor.records",
            state: "10",
            attributes: {},
          },
          "sensor.energy": {
            entity_id: "sensor.energy",
            state: "500",
            attributes: {},
          },
          "sensor.bathing": {
            entity_id: "sensor.bathing",
            state: "20",
            attributes: { unit_of_measurement: "h" },
          },
          "sensor.cost": {
            entity_id: "sensor.cost",
            state: "100",
            attributes: {},
          },
        },
        config: { time_zone: "UTC" },
        callWS: ws.callWS,
      } as unknown as Hass;
      const fam = families(hass).find((f) => f.name === name)!;
      fam.sync();
      expect(ws.calls()).toBe(1);
      ws.resolve(0, {}); // empty first
      await flush();
      expect(fam.value()).toBeUndefined();
      // The sensor moves after the wait: the same controller asks again.
      await vi.advanceTimersByTimeAsync(10_000);
      (hass.states[fam.source] as { state: string }).state = "11";
      fam.sync();
      expect(ws.calls()).toBe(2);
      ws.resolve(1, { change: 7 });
      await flush();
      expect(fam.value()).toBe(name === "costs" ? "7" : 7);
      fam.dispose();
    });
  }
});
