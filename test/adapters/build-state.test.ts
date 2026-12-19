import { describe, it, expect } from "vitest";
import { attrNum, buildSaunaState, num } from "../../src/adapters/build-state";
import type { Hass } from "../../src/types";
import { NUMERIC_CASES } from "../numeric-cases";

const hassWith = (state: string, attr?: unknown): Hass =>
  ({
    states: {
      "sensor.x": {
        entity_id: "sensor.x",
        state,
        attributes: attr === undefined ? {} : { value: attr },
      },
    },
  }) as unknown as Hass;

describe("numeric readers in the adapter", () => {
  it.each(NUMERIC_CASES)(
    "num reads state $input as $expected",
    ({ input, expected }) => {
      expect(num(hassWith(input), "sensor.x")).toBe(expected);
    },
  );

  it.each(NUMERIC_CASES)(
    "attrNum reads $input as $expected",
    ({ input, expected }) => {
      expect(attrNum(hassWith("1", input), "sensor.x", "value")).toBe(expected);
    },
  );

  it("returns undefined for a missing entity or attribute", () => {
    expect(num(hassWith("1"), "sensor.missing")).toBeUndefined();
    expect(num(hassWith("1"), undefined)).toBeUndefined();
    expect(attrNum(hassWith("1"), "sensor.missing", "value")).toBeUndefined();
    expect(attrNum(hassWith("1"), "sensor.x", "missing")).toBeUndefined();
  });
});

describe("the time powerOn changed comes from the signals that made it", () => {
  // Recorder times (ms). T is "now", EARLY a second before, Y a day before.
  const T = 1_800_000_000_000;
  const EARLY = T - 1000;
  const Y = T - 86_400_000;

  const SW = "switch.p";
  const HEAT = "binary_sensor.h";
  const READY = "binary_sensor.r";
  const CLIMATE = "climate.c";
  const DRAW = "sensor.w";

  const ON_STATE: Record<string, string> = {
    [SW]: "on",
    [HEAT]: "on",
    [READY]: "on",
    [CLIMATE]: "heat",
    [DRAW]: "2000",
  };
  const OFF_STATE: Record<string, string> = {
    [SW]: "off",
    [HEAT]: "off",
    [READY]: "off",
    [CLIMATE]: "off",
    [DRAW]: "0",
  };

  // The ways a sauna can be wired: each signal alone, then several at once.
  const SETS: Record<string, Record<string, string>> = {
    switch: { power: SW },
    heat: { heating: HEAT },
    ready: { ready: READY },
    "climate only": { thermostat: CLIMATE },
    "power only": { powerSensor: DRAW },
    "switch, heat and ready": { power: SW, heating: HEAT, ready: READY },
  };

  // How the signals' last_changed relate; anything not named is at T.
  const VARIANTS: Record<string, Record<string, number>> = {
    simultaneous: {},
    "switch first": { [SW]: EARLY },
    "heat first": { [HEAT]: EARLY },
    "one signal unchanged since yesterday": { [READY]: Y },
  };

  // Written by hand: on edge, the earliest of the signals now on; off edge,
  // the latest of them. A signal that is not mapped cannot date anything, the
  // power sensor never can, and without an on/off state (powerOn undefined)
  // there is no edge time at all.
  const EXPECTED: Record<
    string,
    Record<"on" | "off", Array<number | undefined>>
  > = {
    switch: { on: [T, EARLY, T, T], off: [T, EARLY, T, T] },
    heat: {
      on: [T, T, EARLY, T],
      off: [undefined, undefined, undefined, undefined],
    },
    ready: {
      on: [T, T, T, Y],
      off: [undefined, undefined, undefined, undefined],
    },
    "climate only": { on: [T, T, T, T], off: [T, T, T, T] },
    "power only": {
      on: [undefined, undefined, undefined, undefined],
      off: [undefined, undefined, undefined, undefined],
    },
    "switch, heat and ready": {
      on: [T, EARLY, EARLY, Y],
      off: [T, T, T, T],
    },
  };

  for (const [setName, ents] of Object.entries(SETS))
    for (const edge of ["on", "off"] as const)
      Object.entries(VARIANTS).forEach(([variantName, overrides], i) => {
        it(`${setName}, ${edge} edge, ${variantName}`, () => {
          const states: Record<
            string,
            {
              entity_id: string;
              state: string;
              attributes: Record<string, never>;
              last_changed: string;
            }
          > = {};
          for (const id of Object.values(ents)) {
            states[id] = {
              entity_id: id,
              state: (edge === "on" ? ON_STATE : OFF_STATE)[id],
              attributes: {},
              last_changed: new Date(overrides[id] ?? T).toISOString(),
            };
          }
          const hass = { states } as unknown as Hass;
          const state = buildSaunaState(hass, "manual", "d", ents);
          expect(state.powerChangedAt).toBe(EXPECTED[setName][edge][i]);
        });
      });
});
