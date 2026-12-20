import { describe, it, expect } from "vitest";
import { attrNum, buildSaunaState, num } from "../../src/adapters/build-state";
import type { Hass, SaunaState } from "../../src/types";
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

describe("a measurement with a unit is converted where it is read", () => {
  // Each field, its own unit, two other units, and the hand-written value for
  // each: a value in the field's own unit, the two conversions, the same value
  // when the unit is missing, and nothing for an unknown unit.
  const CASES: Array<{
    role: string;
    id: string;
    own: string;
    others: [string, string];
    value: number;
    shown: [number, number, number];
    read: (s: SaunaState) => number | undefined;
  }> = [
    {
      role: "lastSessionEnergy",
      id: "sensor.energy_x",
      own: "kWh",
      others: ["Wh", "MWh"],
      value: 1,
      shown: [1, 0.001, 1000],
      read: (s) => s.lastSessionEnergy,
    },
    {
      role: "heaterPowerActual",
      id: "sensor.heater_x",
      own: "W",
      others: ["kW", "MW"],
      value: 1,
      shown: [1, 1000, 1000000],
      read: (s) => s.heaterPowerActual,
    },
    {
      role: "remainingTime",
      id: "sensor.remaining_x",
      own: "min",
      others: ["s", "h"],
      value: 1,
      shown: [1, 1 / 60, 60],
      read: (s) => s.remainingMinutes,
    },
    {
      role: "timeToReady",
      id: "sensor.eta_x",
      own: "min",
      others: ["s", "h"],
      // A whole number of minutes, since the ETA is rounded.
      value: 120,
      shown: [120, 2, 7200],
      read: (s) => s.readyEtaMinutes,
    },
    {
      role: "heatUpTime",
      id: "sensor.heatup_x",
      own: "min",
      others: ["s", "h"],
      value: 1,
      shown: [1, 1 / 60, 60],
      read: (s) => s.heatUpMinutes,
    },
    {
      role: "estimatedHeatUpTime",
      id: "sensor.learned_x",
      own: "min",
      others: ["s", "h"],
      value: 1,
      shown: [1, 1 / 60, 60],
      read: (s) => s.estimatedHeatUpMinutes,
    },
    {
      role: "lastSessionDuration",
      id: "sensor.duration_x",
      own: "min",
      others: ["s", "h"],
      value: 1,
      shown: [1, 1 / 60, 60],
      read: (s) => s.lastSessionDuration,
    },
    {
      role: "sessionLength",
      id: "number.length_x",
      own: "min",
      others: ["s", "h"],
      value: 1,
      shown: [1, 1 / 60, 60],
      read: (s) => s.sessionLength,
    },
    {
      role: "totalHours",
      id: "sensor.total_x",
      own: "h",
      others: ["min", "d"],
      value: 1,
      shown: [1, 1 / 60, 24],
      read: (s) => s.totalHours,
    },
    {
      role: "totalBathingHours",
      id: "sensor.bathing_x",
      own: "h",
      others: ["min", "d"],
      value: 1,
      shown: [1, 1 / 60, 24],
      read: (s) => s.totalBathingHours,
    },
  ];

  for (const one of CASES) {
    const runs: Array<[string, string | undefined, number | undefined]> = [
      ["its own unit", one.own, one.shown[0]],
      [`in ${one.others[0]}`, one.others[0], one.shown[1]],
      [`in ${one.others[1]}`, one.others[1], one.shown[2]],
      ["without a unit", undefined, one.shown[0]],
      ["with an unknown unit", "banana", undefined],
    ];
    for (const [label, unit, expected] of runs)
      it(`${one.role} ${label} reads ${String(expected)}`, () => {
        const hass = {
          states: {
            [one.id]: {
              entity_id: one.id,
              state: String(one.value),
              attributes:
                unit === undefined ? {} : { unit_of_measurement: unit },
            },
          },
        } as unknown as Hass;
        const state = buildSaunaState(hass, "manual", "d", {
          [one.role]: one.id,
        });
        if (expected === undefined) expect(one.read(state)).toBeUndefined();
        else expect(one.read(state)).toBeCloseTo(expected, 9);
      });
  }
});
