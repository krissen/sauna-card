import { describe, it, expect, vi, afterEach } from "vitest";
import { CostsController } from "../src/utils/costs";
import { PeriodStatsController } from "../src/utils/statistics";
import { AverageController } from "../src/utils/averages";
import { LastSessionController } from "../src/utils/last-session";
import { sessionFigures, type SessionFigureKey } from "../src/utils/sessions";
import type { Hass, HassWsMessage, SaunaState } from "../src/types";

// One row per control class that fetches something. Under many updates it may
// keep asking only as often as its own rules allow: at most one request per
// key while an answer is pending, and no growth once it has answered.
const ROUNDS = 200;
const MORE = 100;
const CLOCK = new Date(2026, 5, 17, 12).getTime();

type Mode = "pending" | "value" | "empty" | "error";
const MODES: Mode[] = ["pending", "value", "empty", "error"];

interface Row {
  name: string;
  /** Tracker slots the row can have out at once (for the pending bound). */
  slots: number;
  make: (callWS: Hass["callWS"]) => {
    sync: () => void;
    dispose: () => void;
  };
}

const hassWith = (
  callWS: Hass["callWS"],
  states: Record<string, string> = {},
): Hass =>
  ({
    states: Object.fromEntries(
      Object.entries(states).map(([id, state]) => [
        id,
        { entity_id: id, state, attributes: {} },
      ]),
    ),
    config: { time_zone: "UTC" },
    callWS,
  }) as unknown as Hass;

const saunaState = (entities: Record<string, string>): SaunaState => ({
  integration: "harvia_sauna",
  deviceId: "d",
  serviceDeviceId: "d",
  available: true,
  status: "off",
  entities,
});

const ROWS: Row[] = [
  {
    name: "cost",
    slots: 1,
    make: (callWS) => {
      const c = new CostsController(() => {});
      const hass = hassWith(callWS, { "sensor.cost": "10" });
      return {
        sync: () =>
          c.sync(
            hass,
            { entities: { total: "sensor.cost" } },
            new Set(["month"]),
            "en",
          ),
        dispose: () => c.dispose(),
      };
    },
  },
  {
    name: "period",
    slots: 1,
    make: (callWS) => {
      const c = new PeriodStatsController<SessionFigureKey>(() => {});
      const hass = hassWith(callWS, { "sensor.records": "10" });
      const state = saunaState({ records: "sensor.records" });
      return {
        sync: () =>
          c.sync(
            hass,
            sessionFigures(hass, state, new Set(["month"]), undefined),
          ),
        dispose: () => c.dispose(),
      };
    },
  },
  {
    name: "average",
    slots: 2,
    make: (callWS) => {
      const c = new AverageController(() => {});
      const hass = hassWith(callWS, {
        "sensor.records": "10",
        "sensor.energy": "500",
      });
      return {
        sync: () =>
          c.sync(
            hass,
            { count: "sensor.records", energy: "sensor.energy" },
            new Set(["energy"]),
            { lang: "en" },
          ),
        dispose: () => c.dispose(),
      };
    },
  },
  {
    name: "last session",
    slots: 1,
    make: (callWS) => {
      const c = new LastSessionController(() => {});
      const hass = hassWith(callWS, {
        "binary_sensor.heat": "off",
        "sensor.records": "10",
      });
      const state = {
        ...saunaState({
          heating: "binary_sensor.heat",
          records: "sensor.records",
        }),
        lastSessionDuration: 30,
      };
      return {
        sync: () => c.sync(hass, state, new Set(["start"]), { lang: "en" }),
        dispose: () => c.dispose(),
      };
    },
  },
];

/** A callWS that counts requests and answers in one mode. */
function countingWS(mode: Mode): {
  callWS: Hass["callWS"];
  count: () => number;
} {
  const calls: HassWsMessage[] = [];
  const mock = vi.fn((msg: HassWsMessage) => {
    calls.push(msg);
    if (mode === "pending") return new Promise(() => {});
    if (mode === "error") return Promise.reject(new Error("boom"));
    if (mode === "empty") return Promise.resolve({});
    if (msg.type === "recorder/statistics_during_period") {
      const id = (msg.statistic_ids as string[])[0];
      return Promise.resolve({ [id]: [{ start: 0, change: 1 }] });
    }
    return Promise.resolve({ change: 1 });
  });
  return {
    callWS: mock as unknown as Hass["callWS"],
    count: () => calls.length,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("fetching control classes under many updates", () => {
  for (const row of ROWS) {
    for (const mode of MODES) {
      it(`${row.name} x ${mode}: no call per update`, async () => {
        vi.spyOn(Date, "now").mockReturnValue(CLOCK);
        const ws = countingWS(mode);
        const c = row.make(ws.callWS);
        for (let i = 0; i < ROUNDS; i++) {
          c.sync();
          await Promise.resolve();
        }
        const at200 = ws.count();
        for (let i = 0; i < MORE; i++) {
          c.sync();
          await Promise.resolve();
        }
        expect(ws.count()).toBe(at200);
        if (mode === "pending") {
          // At most one request per key is out while nothing answers.
          expect(at200).toBeLessThanOrEqual(row.slots);
        }
        c.dispose();
      });
    }
  }
});
