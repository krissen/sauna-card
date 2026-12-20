import { describe, it, expect, vi, afterEach } from "vitest";
import { SaunaCard } from "../src/sauna-card";
import { SaunaBadge } from "../src/sauna-badge";
import { SessionStartTracker } from "../src/utils/ready-time";
import type { Hass, HassEntityState, HassWsMessage } from "../src/types";

// A timestamp that cannot be the edge's time is not used: the session tracker
// knows when it last saw the opposite state, and a signal that has not moved
// since long before that cannot have made the edge.

const H = 3600_000;
const T0 = Date.UTC(2026, 5, 17, 12, 0, 0);
const SLEEP = 3 * H;

const SW = "switch.power";
const HEAT = "binary_sensor.heat";
const READY = "binary_sensor.ready";
const DRAW = "sensor.draw";
const TEMP = "sensor.temp";
const TARGET = "sensor.target";
const COUNT = "sensor.records";
const DURATION = "sensor.duration";

type Carrier = "switch" | "heat" | "ready" | "power only";

const SIGNALS: Record<Carrier, { role: string; id: string }> = {
  switch: { role: "power", id: SW },
  heat: { role: "heating", id: HEAT },
  ready: { role: "ready", id: READY },
  "power only": { role: "powerSensor", id: DRAW },
};

interface Built {
  hass: Hass;
  map: Record<string, string>;
  /** The proposal the derivation gives, or undefined. */
  proposal?: number;
}

function hassFor(
  edge: "on" | "off",
  carrier: Carrier,
  others: "stale" | "missing",
  edgeAt: number,
  callWS: Hass["callWS"],
): Built {
  const states: Record<string, HassEntityState> = {
    [TEMP]: {
      entity_id: TEMP,
      state: "50",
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
  const map: Record<string, string> = {
    currentTemperature: TEMP,
    targetTemperature: TARGET,
    records: COUNT,
    lastSessionDuration: DURATION,
  };
  const times: number[] = [];
  for (const [name, sig] of Object.entries(SIGNALS) as Array<
    [Carrier, { role: string; id: string }]
  >) {
    const mine = name === carrier;
    if (!mine && others === "missing") continue;
    map[sig.role] = sig.id;
    states[sig.id] = {
      entity_id: sig.id,
      state: sig.id === DRAW ? (edge === "on" ? "2000" : "0") : edge,
      attributes: {},
      last_changed: new Date(mine ? edgeAt : T0 - 48 * H).toISOString(),
    };
    // The numeric draw is never datable.
    if (sig.id !== DRAW) times.push(mine ? edgeAt : T0 - 48 * H);
  }
  const proposal =
    times.length === 0
      ? undefined
      : edge === "on"
        ? Math.min(...times)
        : Math.max(...times);
  return {
    hass: {
      states,
      locale: { language: "en" },
      config: { time_zone: "UTC" },
      callWS,
    } as unknown as Hass,
    map,
    proposal,
  };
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
const offAtOf = (el: unknown): number | undefined =>
  (el as unknown as { _sessionStart: { offAt?: number } })._sessionStart.offAt;
const anchorOf = (el: unknown): { startedAt?: number } | undefined =>
  (el as unknown as { _cooldownAnchor?: { startedAt?: number } })
    ._cooldownAnchor;

// Rule, by hand: the time is the proposal (on: the earliest of the on signals,
// off: the latest signal, never the numeric draw) when it is not older than
// the last sighting of the opposite state; otherwise the time the card saw the
// edge. It is never the 48 h old time of a signal that did not move.
function expectedAt(
  proposal: number | undefined,
  lastOppositeSighting: number,
  seenAt: number,
): number {
  return proposal !== undefined && proposal >= lastOppositeSighting
    ? Math.min(proposal, seenAt)
    : seenAt;
}

describe("an edge is dated by a timestamp that can be its", () => {
  for (const carrier of Object.keys(SIGNALS) as Carrier[])
    for (const others of ["stale", "missing"] as const)
      for (const edge of ["on", "off"] as const)
        for (const tab of ["awake", "slept"] as const) {
          it(`${carrier}, others ${others}, ${edge} edge, ${tab}`, async () => {
            let clock = tab === "awake" ? T0 - 60_000 : T0 - SLEEP;
            vi.spyOn(Date, "now").mockImplementation(() => clock);
            const ws = makeWS();
            const edgeAt = tab === "awake" ? T0 : T0 - SLEEP + 10 * 60_000;
            const seenAt = T0;
            const lastOpposite = tab === "awake" ? T0 - 60_000 : T0 - SLEEP;
            const opposite = edge === "on" ? "off" : "on";
            // Before the edge: the opposite state, at its own time.
            const before = hassFor(opposite, carrier, others, lastOpposite, ws);
            // The edge: the carrier moved, the others did not.
            const edgeHass = hassFor(edge, carrier, others, edgeAt, ws);
            const card = new SaunaCard();
            card.setConfig({
              type: "custom:sauna-card",
              integration: "manual",
              entity_map: edgeHass.map,
              cooldown_target_temp: 40,
            });
            document.body.appendChild(card);
            mounted.push(card);
            const badge = new SaunaBadge();
            badge.setConfig({
              type: "custom:sauna-badge",
              integration: "manual",
              entity_map: edgeHass.map,
              content: "row",
              items: ["eta"],
            });
            document.body.appendChild(badge);
            mounted.push(badge);
            if (edge === "off") {
              // A running session first, so the card has a start temperature.
              clock = lastOpposite - 5 * 60_000;
              const pre = hassFor("off", carrier, others, clock - H, ws);
              for (const el of [card, badge]) {
                el.hass = pre.hass;
                await settle(el);
              }
            }
            clock = lastOpposite;
            for (const el of [card, badge]) {
              el.hass = before.hass;
              await settle(el);
            }
            clock = T0;
            for (const el of [card, badge]) {
              el.hass = edgeHass.hass;
              await settle(el);
            }
            // With no switch or climate the off state reads unknown: no off
            // edge is seen, so neither a start nor an off time can be dated.
            const offObservable = carrier === "switch" || others === "stale";
            const want = !offObservable
              ? undefined
              : expectedAt(edgeHass.proposal, lastOpposite, seenAt);
            expect(want).not.toBe(T0 - 48 * H);
            if (want === undefined) {
              expect(startOf(card)).toBeUndefined();
              expect(startOf(badge)).toBeUndefined();
              expect(offAtOf(card)).toBeUndefined();
            } else if (edge === "on") {
              expect(startOf(card)).toBe(want);
              expect(startOf(badge)).toBe(want);
            } else {
              expect(offAtOf(card)).toBe(want);
              expect(offAtOf(badge)).toBe(want);
            }
            // The cooldown window opens and stays at the next update.
            if (edge === "off" && want !== undefined) {
              expect(anchorOf(card)).toBeDefined();
              const started = anchorOf(card)!.startedAt;
              card.hass = { ...edgeHass.hass };
              await settle(card);
              expect(anchorOf(card)?.startedAt).toBe(started);
            }
          });
        }
});

describe("the tracker's dating rule on its own", () => {
  const tracker = (): SessionStartTracker => new SessionStartTracker(() => {});

  it("after the latch releases, the off edge is not dated before the on was shown", () => {
    const t = tracker();
    // The latch held the sauna on for ten minutes after the raw signals went
    // off: the raw off time is ten minutes older than the last on sighting.
    const rawOff = 600_000;
    t.track("d", HEAT, true, rawOff + 10 * 60_000, rawOff);
    t.track("d", HEAT, false, rawOff + 10 * 60_000, rawOff);
    expect(t.offAt).toBe(rawOff + 10 * 60_000);
  });

  for (const skew of [-60, 60] as const)
    it(`a client clock ${skew > 0 ? "ahead" : "behind"} never dates the edge in the future or splits the pass`, () => {
      const t = tracker();
      const now = 10_000_000;
      // The client clock is off by `skew`, so a "server" timestamp lands at
      // now + skew.
      t.track("d", HEAT, false, now, now + skew * 60_000);
      t.track("d", HEAT, true, now + 60_000, now + 60_000 + skew * 60_000);
      expect(t.start).toBe(now + 60_000); // clamped to now, never ahead
      // A short pause: the off time is the sighting, not an hour in the past.
      t.track("d", HEAT, false, now + 120_000, now + 120_000 + skew * 60_000);
      expect(t.offAt).toBe(now + 120_000);
      t.track("d", HEAT, true, now + 180_000, now + 180_000 + skew * 60_000);
      expect(t.start).toBe(now + 60_000); // the same pass, not a new one
    });
});

describe("the tracker's off time", () => {
  const MIN = 60_000;

  it("stays at the edge while the sauna stays off", () => {
    const t = new SessionStartTracker(() => {});
    const now = 100 * MIN;
    t.track("d", HEAT, true, now);
    t.track("d", HEAT, false, now + MIN);
    t.track("d", HEAT, false, now + 5 * MIN);
    expect(t.offAt).toBe(now + MIN);
  });

  it("is judged by the new sauna's own sightings after a switch", () => {
    const t = new SessionStartTracker(() => {});
    const now = 1000 * MIN;
    t.track("a", HEAT, true, now);
    t.track("b", HEAT, false, now + MIN, now - 600 * MIN);
    expect(t.offAt).toBe(now - 600 * MIN);
  });
});
