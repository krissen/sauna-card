import { describe, it, expect } from "vitest";
import { passLength } from "../src/utils/duration";
import { SaunaCard } from "../src/sauna-card";
import { SaunaBadge } from "../src/sauna-badge";
import { BADGE_ITEMS } from "../src/status";
import type { Hass, SaunaState } from "../src/types";

// #52: the pass lengths (last session, record) may leave the heat-up out.
// Everything renders from the element's display state, so the matrix drives
// both elements and reads the two catalog items from it.

const HASS = {
  states: {},
  config: { unit_system: { temperature: "°C" } },
} as unknown as Hass;

type Pass = "exists" | "missing" | "longer";
type Include = true | false | undefined;
type El = "card" | "badge";
type Item = "last_session_duration" | "record_duration";

function widget(el: El, include: Include): SaunaCard | SaunaBadge {
  const extra = include === undefined ? {} : { include_heat_up: include };
  if (el === "card") {
    const c = new SaunaCard();
    c.setConfig({ type: "custom:sauna-card", ...extra });
    (c as unknown as { hass: Hass }).hass = HASS;
    return c;
  }
  const b = new SaunaBadge();
  b.setConfig({ type: "custom:sauna-badge", ...extra });
  (b as unknown as { hass: Hass }).hass = HASS;
  return b;
}

function stateFor(pass: Pass): SaunaState {
  return {
    integration: "manual",
    deviceId: "d1",
    serviceDeviceId: "d1",
    available: true,
    status: "off",
    heatUpMinutes: pass === "missing" ? undefined : 90,
    lastSessionDuration: pass === "longer" ? 20 : 120,
    recordDurationMin: pass === "longer" ? 15 : 150,
    sessionLength: 120,
    remainingMinutes: 7,
    totalBathingHours: 3,
    entities: {},
  } as unknown as SaunaState;
}

const displayState = (w: SaunaCard | SaunaBadge, s: SaunaState): SaunaState =>
  (w as unknown as { _displayState(x: SaunaState): SaunaState })._displayState(
    s,
  );

const itemValue = (
  ds: SaunaState,
  key: Item,
): { text: string; unit?: string } =>
  BADGE_ITEMS[key].value(ds, (k: string) => k)!;

describe("pass lengths and the heat-up", () => {
  for (const include of [true, false, undefined] as const)
    for (const pass of ["exists", "missing", "longer"] as const)
      for (const el of ["card", "badge"] as const)
        for (const item of [
          "last_session_duration",
          "record_duration",
        ] as const) {
          it(`include ${include} × heat_up ${pass} × ${el} × ${item}`, () => {
            const w = widget(el, include);
            const ds = displayState(w, stateFor(pass));
            const raw = item === "last_session_duration" ? 120 : 150;
            const short = item === "last_session_duration" ? 20 : 15;
            const v = itemValue(ds, item);
            if (include !== false || pass === "missing") {
              // As before: the whole length, unmarked.
              expect(v.text).toBe(String(pass === "longer" ? short : raw));
              expect(v.unit).toBe("min");
            } else {
              // The heat-up is off, never below zero, and marked approximate.
              expect(v.text).toBe(
                `~${Math.max(0, (pass === "longer" ? short : raw) - 90)}`,
              );
              expect(v.unit).toBe("min");
            }
            // Nothing else on the state changes.
            expect(ds.sessionLength).toBe(120);
            expect(ds.remainingMinutes).toBe(7);
            expect(ds.totalBathingHours).toBe(3);
          });
        }

  it("treats a heat-up time of 0 as missing: whole length, unmarked", () => {
    expect(passLength(120, 0, false)).toEqual({ minutes: 120, approx: false });
  });

  it("shows the marked number in the card tile and the badge value", async () => {
    const states = {
      "sensor.last": {
        entity_id: "sensor.last",
        state: "120",
        attributes: { unit_of_measurement: "min" },
      },
      "sensor.records": {
        entity_id: "sensor.records",
        state: "5",
        attributes: { longest_session_min: 150 },
      },
      "sensor.heat": {
        entity_id: "sensor.heat",
        state: "90",
        attributes: { unit_of_measurement: "min" },
      },
    };
    const hass = {
      ...HASS,
      states,
      entities: {},
      devices: {},
    } as unknown as Hass;
    const map = {
      lastSessionDuration: "sensor.last",
      records: "sensor.records",
      heatUpTime: "sensor.heat",
    };

    const card = new SaunaCard();
    card.setConfig({
      type: "custom:sauna-card",
      integration: "manual",
      entity_map: map,
      include_heat_up: false,
      dashboard_tiles: ["last_session_duration", "record_duration"],
    } as never);
    (card as unknown as { hass: Hass }).hass = hass;
    document.body.appendChild(card);
    await card.updateComplete;
    const tiles = [...card.shadowRoot!.querySelectorAll(".tile .v")].map((el) =>
      el.textContent?.trim(),
    );
    expect(tiles).toEqual(["~30 min", "~60 min"]);

    const badge = new SaunaBadge();
    badge.setConfig({
      type: "custom:sauna-badge",
      integration: "manual",
      entity_map: map,
      include_heat_up: false,
      content: "row",
      items: ["last_session_duration", "record_duration"],
    } as never);
    (badge as unknown as { hass: Hass }).hass = hass;
    document.body.appendChild(badge);
    await badge.updateComplete;
    const vals = [...badge.shadowRoot!.querySelectorAll(".val")].map((el) =>
      el.textContent?.trim(),
    );
    expect(vals).toEqual(["~30min", "~60min"]);
    card.remove();
    badge.remove();
  });
});
