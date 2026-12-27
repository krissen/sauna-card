import { describe, it, expect, vi, afterEach } from "vitest";
import { SaunaCard } from "../src/sauna-card";
import { SaunaBadge } from "../src/sauna-badge";
import type { Hass, HassEntityState, HassWsMessage } from "../src/types";

// The time of a power edge comes from the signal that made it, not from one
// fixed entity: the switch may move while the relay does not, and the other
// way round (an app-started session turns the heater on with the switch off).

const H = 3600_000;
const T0 = Date.UTC(2026, 5, 17, 12, 0, 0);

const SW = "switch.power";
const HEAT = "binary_sensor.heat";
const TEMP = "sensor.temp";
const TARGET = "sensor.target";
const COUNT = "sensor.records";
const DURATION = "sensor.duration";

interface Reading {
  power: { state: "on" | "off"; at: number };
  heat: { state: "on" | "off"; at: number };
  temp: number;
}

function hassOf(r: Reading, callWS: Hass["callWS"]): Hass {
  const st = (id: string, state: string, at: number): HassEntityState => ({
    entity_id: id,
    state,
    attributes: {},
    last_changed: new Date(at).toISOString(),
  });
  const states: Record<string, HassEntityState> = {
    [SW]: st(SW, r.power.state, r.power.at),
    [HEAT]: st(HEAT, r.heat.state, r.heat.at),
    [TEMP]: {
      entity_id: TEMP,
      state: String(r.temp),
      attributes: { unit_of_measurement: "°C" },
    },
    [TARGET]: {
      entity_id: TARGET,
      state: "100",
      attributes: { unit_of_measurement: "°C" },
    },
    [COUNT]: { entity_id: COUNT, state: "5", attributes: {} },
    [DURATION]: {
      entity_id: DURATION,
      state: "30",
      attributes: {},
      last_updated: new Date(T0 - 5 * H).toISOString(),
    },
  };
  return {
    states,
    locale: { language: "en" },
    config: { time_zone: "UTC" },
    callWS,
  } as unknown as Hass;
}

const makeWS = (): Hass["callWS"] =>
  vi.fn((msg: HassWsMessage) => {
    if (msg.type === "history/history_during_period")
      return Promise.resolve({});
    if (msg.type === "recorder/statistics_during_period")
      return Promise.resolve({});
    if (msg.type === "recorder/statistic_during_period")
      return Promise.resolve({ change: null });
    return Promise.resolve({});
  }) as unknown as Hass["callWS"];

const MAP = {
  power: SW,
  heating: HEAT,
  currentTemperature: TEMP,
  targetTemperature: TARGET,
  records: COUNT,
  lastSessionDuration: DURATION,
};

const CARD_CONFIG = {
  type: "custom:sauna-card",
  integration: "manual",
  entity_map: MAP,
  cooldown_target_temp: 40,
};

const BADGE_CONFIG = {
  type: "custom:sauna-badge",
  integration: "manual",
  entity_map: MAP,
  content: "row",
  items: ["eta"],
};

const mounted: HTMLElement[] = [];
afterEach(() => {
  for (const el of mounted.splice(0)) el.remove();
  vi.restoreAllMocks();
});

async function settle(el: { updateComplete: Promise<unknown> }): Promise<void> {
  for (let i = 0; i < 8; i++) {
    await new Promise((r) => setTimeout(r, 0));
    await el.updateComplete;
  }
}

const startOf = (el: unknown): number | undefined =>
  (el as unknown as { _sessionStart: { start?: number } })._sessionStart.start;
const generationOf = (el: unknown): number =>
  (el as unknown as { _sessionStart: { generation: number } })._sessionStart
    .generation;
const anchorOf = (el: unknown): { startedAt?: number } | undefined =>
  (el as unknown as { _cooldownAnchor?: { startedAt?: number } })
    ._cooldownAnchor;

describe("a power edge is dated by the signal that made it", () => {
  it("a switch on dates the start, not the relay ten seconds later", async () => {
    const clock = T0;
    vi.spyOn(Date, "now").mockImplementation(() => clock);
    const ws = makeWS();
    const card = new SaunaCard();
    card.setConfig(CARD_CONFIG);
    document.body.appendChild(card);
    mounted.push(card);
    const badge = new SaunaBadge();
    badge.setConfig(BADGE_CONFIG);
    document.body.appendChild(badge);
    mounted.push(badge);
    const set = async (
      el: SaunaCard | SaunaBadge,
      r: Reading,
    ): Promise<void> => {
      el.hass = hassOf(r, ws);
      await settle(el);
    };
    const before: Reading = {
      power: { state: "off", at: T0 - H },
      heat: { state: "off", at: T0 - H },
      temp: 50,
    };
    for (const el of [card, badge]) await set(el, before);
    const switchOn = T0;
    for (const el of [card, badge])
      await set(el, { ...before, power: { state: "on", at: switchOn } });
    for (const el of [card, badge])
      await set(el, {
        power: { state: "on", at: switchOn },
        heat: { state: "on", at: switchOn + 10_000 },
        temp: 50,
      });
    expect(startOf(card)).toBe(switchOn);
    expect(startOf(badge)).toBe(switchOn);
  });

  it("a short switch pause after a relay-off stays one pass", async () => {
    let clock = T0;
    vi.spyOn(Date, "now").mockImplementation(() => clock);
    const ws = makeWS();
    const card = new SaunaCard();
    card.setConfig(CARD_CONFIG);
    document.body.appendChild(card);
    mounted.push(card);
    const badge = new SaunaBadge();
    badge.setConfig(BADGE_CONFIG);
    document.body.appendChild(badge);
    mounted.push(badge);
    const set = async (
      el: SaunaCard | SaunaBadge,
      r: Reading,
    ): Promise<void> => {
      el.hass = hassOf(r, ws);
      await settle(el);
    };
    const off: Reading = {
      power: { state: "off", at: T0 - H },
      heat: { state: "off", at: T0 - H },
      temp: 50,
    };
    for (const el of [card, badge]) await set(el, off);
    for (const el of [card, badge])
      await set(el, {
        power: { state: "on", at: T0 },
        heat: { state: "on", at: T0 },
        temp: 50,
      });
    const gen = [generationOf(card), generationOf(badge)];
    const start = [startOf(card), startOf(badge)];
    // The relay turns off first, the switch 40 minutes later, and back on 5
    // minutes after that: the pass is the same.
    const relayOff = T0 + 5 * 60_000;
    clock = T0 + 45 * 60_000;
    for (const el of [card, badge])
      await set(el, {
        power: { state: "off", at: clock },
        heat: { state: "off", at: relayOff },
        temp: 50,
      });
    clock = T0 + 50 * 60_000;
    for (const el of [card, badge])
      await set(el, {
        power: { state: "on", at: clock },
        heat: { state: "off", at: relayOff },
        temp: 50,
      });
    expect([generationOf(card), generationOf(badge)]).toEqual(gen);
    expect([startOf(card), startOf(badge)]).toEqual(start);
  });

  it("the cooldown opens when the heater stopped, though the switch has not moved", async () => {
    let clock = T0;
    vi.spyOn(Date, "now").mockImplementation(() => clock);
    const ws = makeWS();
    const card = new SaunaCard();
    card.setConfig(CARD_CONFIG);
    document.body.appendChild(card);
    mounted.push(card);
    const set = async (r: Reading): Promise<void> => {
      card.hass = hassOf(r, ws);
      await settle(card);
    };
    await set({
      power: { state: "off", at: T0 - 2 * H },
      heat: { state: "off", at: T0 - 2 * H },
      temp: 70,
    });
    // An app start: only the heater turns on.
    clock = T0 + 60_000;
    await set({
      power: { state: "off", at: T0 - 2 * H },
      heat: { state: "on", at: clock },
      temp: 70,
    });
    // And it ends: only the heater turns off.
    clock = T0 + 11 * 60_000;
    await set({
      power: { state: "off", at: T0 - 2 * H },
      heat: { state: "off", at: clock },
      temp: 90,
    });
    expect(anchorOf(card)?.startedAt).toBe(clock);
  });
});
