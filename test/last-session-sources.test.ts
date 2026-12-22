import { describe, it, expect, vi, afterEach } from "vitest";
import { SaunaCard } from "../src/sauna-card";
import type {
  Hass,
  HassEntityState,
  HassRegistryEntry,
  HassWsMessage,
  SaunaCardConfig,
} from "../src/types";

// What the last-session fields show for each way the sources can be mapped,
// and the switch from an unavailable length to a value.

const base = Date.now() - 3 * 86_400_000; // days back: past the cost margin
const on = base;
const off = base + 60 * 60_000; // a 60 minute session

const POWER = "switch.power";
const RECORDS = "sensor.records";
const ENERGY = "sensor.energy";
const BATHING = "sensor.bathing";
const DURATION = "sensor.last_duration";
const LAST_ENERGY = "sensor.last_energy";
const COST = "sensor.cost_total";

const ALL_MAP: Record<string, string> = {
  power: POWER,
  records: RECORDS,
  energy: ENERGY,
  totalBathingHours: BATHING,
  lastSessionDuration: DURATION,
  lastSessionEnergy: LAST_ENERGY,
};

function makeHass(
  callWS: Hass["callWS"],
  opts: {
    duration?: string;
    durationUpdated?: number;
    energyId?: string;
    energyUnit?: string;
    lastEnergy?: string;
    lastEnergyUnit?: string;
  } = {},
): Hass {
  const reg: Record<string, [string, string]> = {
    [POWER]: ["harvia_sauna", "power"],
    [RECORDS]: ["harvia_sauna", "records"],
    [ENERGY]: ["harvia_sauna", "energy"],
    [BATHING]: ["harvia_sauna", "total_bathing_hours"],
    [DURATION]: ["harvia_sauna", "last_session_duration"],
    [LAST_ENERGY]: ["harvia_sauna", "last_session_energy"],
  };
  const duration = opts.duration === undefined ? "60" : opts.duration;
  const states: Record<string, HassEntityState> = {
    [POWER]: { entity_id: POWER, state: "off", attributes: {} },
    [RECORDS]: { entity_id: RECORDS, state: "15", attributes: {} },
    [opts.energyId ?? ENERGY]: {
      entity_id: opts.energyId ?? ENERGY,
      state: "500",
      attributes: { unit_of_measurement: opts.energyUnit ?? "kWh" },
    },
    [BATHING]: {
      entity_id: BATHING,
      state: "20",
      attributes: { unit_of_measurement: "h" },
    },
    [DURATION]: {
      entity_id: DURATION,
      state: duration,
      attributes: {},
      last_updated: new Date(opts.durationUpdated ?? on).toISOString(),
    },
    [LAST_ENERGY]: {
      entity_id: LAST_ENERGY,
      state: opts.lastEnergy ?? "6.0",
      attributes:
        opts.lastEnergyUnit === undefined
          ? {}
          : { unit_of_measurement: opts.lastEnergyUnit },
    },
    [COST]: { entity_id: COST, state: "100", attributes: {} },
  };
  const entities: Record<string, HassRegistryEntry> = {};
  for (const [id, [platform, translation_key]] of Object.entries(reg)) {
    entities[id] = {
      entity_id: id,
      platform,
      translation_key,
      device_id: "d1",
    };
  }
  return {
    states,
    entities,
    devices: { d1: { id: "d1", name: "Bastu" } },
    locale: { language: "en" },
    config: { time_zone: "UTC" },
    callWS,
  } as unknown as Hass;
}

function sourceWS(): { callWS: Hass["callWS"]; calls: HassWsMessage[] } {
  const calls: HassWsMessage[] = [];
  const mock = vi.fn((msg: HassWsMessage) => {
    calls.push(msg);
    if (msg.type === "history/history_during_period") {
      return Promise.resolve({
        [POWER]: [
          { s: "on", lu: on / 1000 },
          { s: "off", lu: off / 1000 },
        ],
      });
    }
    if (msg.type === "recorder/statistics_during_period") {
      const id = (msg.statistic_ids as string[])[0];
      return Promise.resolve({ [id]: [{ start: base, change: 1 }] });
    }
    if (msg.type === "recorder/statistic_during_period") {
      // The energy check of the no-length path sees the same session.
      return Promise.resolve({
        change: msg.statistic_id === ENERGY ? 6 : 7,
      });
    }
    return Promise.resolve({});
  });
  return { callWS: mock as unknown as Hass["callWS"], calls };
}

const mounted: HTMLElement[] = [];
afterEach(() => {
  for (const el of mounted.splice(0)) el.remove();
  vi.restoreAllMocks();
});

async function settle(el: { updateComplete: Promise<unknown> }): Promise<void> {
  for (let i = 0; i < 6; i++) {
    await new Promise((r) => setTimeout(r, 0));
    await el.updateComplete;
  }
}

const snapshot = (
  card: SaunaCard,
): {
  start?: number;
  end?: number;
  approximate?: boolean;
  cost?: { text: string };
} => (card as unknown as { _last: { snapshot: never } })._last.snapshot;

const without = (
  map: Record<string, string>,
  key: string,
): Record<string, string> =>
  Object.fromEntries(Object.entries(map).filter(([k]) => k !== key));

describe("last session sources", () => {
  const variants: Array<[string, Partial<SaunaCardConfig>]> = [
    ["harvia", {}],
    ["manual with everything", { integration: "manual", entity_map: ALL_MAP }],
    [
      "manual without length",
      {
        integration: "manual",
        entity_map: without(ALL_MAP, "lastSessionDuration"),
      },
    ],
    [
      "manual without counter",
      { integration: "manual", entity_map: without(ALL_MAP, "records") },
    ],
    [
      "manual only power",
      { integration: "manual", entity_map: { power: POWER } },
    ],
  ];

  for (const [name, config] of variants) {
    it(`${name}: all fields are the same session`, async () => {
      const ws = sourceWS();
      const card = new SaunaCard();
      card.setConfig({
        type: "custom:sauna-card",
        dashboard_tiles: [
          "last_session_start",
          "last_session_end",
          "last_session_cost",
        ],
        cost_entities: { total: COST },
        ...config,
      } as Partial<SaunaCardConfig>);
      document.body.appendChild(card);
      mounted.push(card);
      card.hass = makeHass(ws.callWS);
      await settle(card);
      const snap = snapshot(card);
      // The times are the switch's session, and the cost is read over it.
      expect(snap.start, name).toBe(on);
      expect(snap.end, name).toBe(off);
      expect(snap.approximate, name).toBe(false);
      expect(snap.cost, name).toEqual({ text: "7" });
      const costCall = ws.calls.find(
        (m) =>
          m.type === "recorder/statistic_during_period" &&
          m.statistic_id === COST,
      )!;
      expect(costCall.fixed_period).toEqual({
        // Aligned to the recorder's five minutes, see statisticRequest.
        start_time: new Date(Math.floor(on / 300_000) * 300_000).toISOString(),
        end_time: new Date(off + 65 * 60_000).toISOString(),
      });
    });
  }

  // ---- the energy check of a candidate without a length ----

  /** A callWS whose energy check the test answers, with every message kept. */
  function deferredEnergyWS(): {
    callWS: Hass["callWS"];
    resolveEnergy: (v: unknown) => void;
    rejectEnergy: (e: unknown) => void;
  } {
    let pending:
      | { resolve: (v: unknown) => void; reject: (e: unknown) => void }
      | undefined;
    const mock = vi.fn((msg: HassWsMessage) => {
      if (msg.type === "history/history_during_period") {
        return Promise.resolve({
          [POWER]: [
            { s: "on", lu: on / 1000 },
            { s: "off", lu: off / 1000 },
          ],
        });
      }
      if (msg.type === "recorder/statistics_during_period") {
        const id = (msg.statistic_ids as string[])[0];
        return Promise.resolve({ [id]: [{ start: base, change: 1 }] });
      }
      if (msg.type === "recorder/statistic_during_period") {
        return new Promise((resolve, reject) => {
          pending = { resolve, reject };
        });
      }
      return Promise.resolve({});
    });
    return {
      callWS: mock as unknown as Hass["callWS"],
      resolveEnergy: (v) => pending!.resolve(v),
      rejectEnergy: (e) => pending!.reject(e),
    };
  }

  /** A card without a length entity, so the history candidate is checked
   * against the energy. */
  async function mountWithoutLength(
    callWS: Hass["callWS"],
    map: Record<string, string> = {
      power: POWER,
      energy: ENERGY,
      lastSessionEnergy: LAST_ENERGY,
    },
    opts: Parameters<typeof makeHass>[1] = {},
  ): Promise<SaunaCard> {
    const card = new SaunaCard();
    card.setConfig({
      type: "custom:sauna-card",
      integration: "manual",
      entity_map: map,
      dashboard_tiles: ["last_session_start", "last_session_end"],
    } as Partial<SaunaCardConfig>);
    document.body.appendChild(card);
    mounted.push(card);
    card.hass = makeHass(callWS, opts);
    await settle(card);
    return card;
  }

  for (const [name, change] of [
    [
      "unit change",
      (card: SaunaCard) =>
        (card.hass = makeHass((card.hass as Hass).callWS!, {
          energyUnit: "MWh",
        })),
    ],
    [
      "config change",
      (card: SaunaCard) => {
        card.setConfig({
          type: "custom:sauna-card",
          integration: "manual",
          entity_map: {
            power: POWER,
            energy: "sensor.other_energy",
            lastSessionEnergy: LAST_ENERGY,
          },
          dashboard_tiles: ["last_session_start", "last_session_end"],
        } as Partial<SaunaCardConfig>);
      },
    ],
    [
      "new session",
      (card: SaunaCard) => {
        (card.hass!.states[POWER] as { last_changed: string }).last_changed =
          new Date(on + 1000).toISOString();
      },
    ],
  ] as const) {
    it(`drops the energy check after a ${name} while it is out`, async () => {
      const ws = deferredEnergyWS();
      const card = await mountWithoutLength(ws.callWS);
      change(card);
      card.hass = { ...card.hass! }; // one update with the change
      ws.resolveEnergy({ change: 6 });
      await settle(card);
      expect(snapshot(card).start).toBeUndefined();
      expect(snapshot(card).end).toBeUndefined();
    });
  }

  for (const [unit, value] of [
    ["Wh", "6000"],
    ["MWh", "0.006"],
  ] as const)
    it(`accepts the last session energy given in ${unit}`, async () => {
      const ws = deferredEnergyWS();
      const card = await mountWithoutLength(ws.callWS, undefined, {
        lastEnergy: value,
        lastEnergyUnit: unit,
      });
      ws.resolveEnergy({ change: 6 });
      await settle(card);
      // 6000 Wh and 0.006 MWh are the 6 kWh the statistics report.
      expect(snapshot(card).start).toBe(on);
      expect(snapshot(card).end).toBe(off);
    });

  it("drops the energy check after a disconnection", async () => {
    const ws = deferredEnergyWS();
    const card = await mountWithoutLength(ws.callWS);
    card.remove(); // disconnected: the controllers are disposed
    ws.resolveEnergy({ change: 6 });
    await new Promise((r) => setTimeout(r, 0));
    expect(snapshot(card).start).toBeUndefined();
  });

  it("retries the energy check after a failure", async () => {
    const ws = deferredEnergyWS();
    const card = await mountWithoutLength(ws.callWS);
    ws.rejectEnergy(new Error("boom"));
    await settle(card);
    expect(snapshot(card).start).toBeUndefined();
    // Five minutes later it asks again and the answer is good.
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 5 * 60_000);
    card.hass = { ...card.hass! };
    await settle(card);
    ws.resolveEnergy({ change: 6 });
    await settle(card);
    expect(snapshot(card).start).toBe(on);
    expect(snapshot(card).end).toBe(off);
  });

  it("waits for the statistics to cover a session that just ended", async () => {
    const ws = deferredEnergyWS();
    // The session ends right now: the energy check must wait for the margin.
    const card = await mountWithoutLength(ws.callWS);
    expect(snapshot(card).start).toBeUndefined();
    // Once the clock is past the margin, the check goes out and is accepted.
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 10 * 60_000);
    card.hass = { ...card.hass! };
    await settle(card);
    ws.resolveEnergy({ change: 6 });
    await settle(card);
    expect(snapshot(card).start).toBeDefined();
  });

  it("clears a shown window when the energy value has no sensor", async () => {
    const ws = sourceWS();
    const card = new SaunaCard();
    card.setConfig({
      type: "custom:sauna-card",
      integration: "manual",
      entity_map: ALL_MAP,
      dashboard_tiles: ["last_session_start", "last_session_end"],
    } as Partial<SaunaCardConfig>);
    document.body.appendChild(card);
    mounted.push(card);
    card.hass = makeHass(ws.callWS);
    await settle(card);
    expect(snapshot(card).start).toBe(on);
    // The length goes away and the energy sensor is not mapped: nothing left
    // to verify a candidate with, so the shown window must go too.
    card.setConfig({
      type: "custom:sauna-card",
      integration: "manual",
      entity_map: { power: POWER, lastSessionEnergy: LAST_ENERGY },
      dashboard_tiles: ["last_session_start", "last_session_end"],
    } as Partial<SaunaCardConfig>);
    card.hass = { ...card.hass! };
    await settle(card);
    expect(snapshot(card).start).toBeUndefined();
  });

  it("shows nothing from history while the length is unavailable, then looks up again", async () => {
    const ws = sourceWS();
    const card = new SaunaCard();
    card.setConfig({
      type: "custom:sauna-card",
      dashboard_tiles: ["last_session_start", "last_session_end"],
    } as Partial<SaunaCardConfig>);
    document.body.appendChild(card);
    mounted.push(card);
    card.hass = makeHass(ws.callWS, { duration: "unavailable" });
    await settle(card);
    expect(snapshot(card).start).toBeUndefined();
    const historyCalls = (): number =>
      ws.calls.filter((m) => m.type === "history/history_during_period").length;
    const before = historyCalls();
    // The value arrives: the key changes and the lookup runs again.
    card.hass = makeHass(ws.callWS, {
      duration: "60",
      durationUpdated: on + 1000,
    });
    await settle(card);
    expect(historyCalls()).toBeGreaterThan(before);
    expect(snapshot(card).start).toBe(on);
    expect(snapshot(card).end).toBe(off);
  });
});
