import { describe, it, expect } from "vitest";
import {
  entityUnit,
  toHours,
  toKWh,
  toMinutes,
  toWatt,
} from "../../src/utils/units";
import { buildSaunaState } from "../../src/adapters/build-state";
import type { Hass } from "../../src/types";

describe("unit conversion", () => {
  // Every factor checked by hand from the definitions
  // (1 kWh = 3.6 MJ = 3.6e6 J, 1 GJ = 1e9 J, 1 h = 3600 s = 3.6e6 ms).
  const ENERGY: Array<[string, number, number]> = [
    ["J", 3_600_000, 1],
    ["kJ", 3600, 1],
    ["MJ", 3.6, 1],
    ["GJ", 3.6, 1000],
    ["mWh", 1_000_000, 1],
    ["Wh", 1000, 1],
    ["kWh", 2, 2],
    ["MWh", 0.5, 500],
    ["GWh", 0.25, 250_000],
    ["TWh", 1, 1e9],
    // 1 cal = 4.184 J: 3.6e6 cal = 4.184 kWh.
    ["cal", 3.6e6, 4.184],
    ["kcal", 3600, 4.184],
    ["Mcal", 3.6, 4.184],
    ["Gcal", 0.0036, 4.184],
  ];
  for (const [unit, value, expected] of ENERGY) {
    it(`energy ${value} ${unit} = ${expected} kWh`, () => {
      expect(toKWh(value, unit)).toBeCloseTo(expected, 9);
    });
  }

  // 1 W = 1e3 mW = 1e-3 kW = 1e-6 MW = 1e-9 GW = 1e-12 TW.
  const POWER: Array<[string, number, number]> = [
    ["mW", 5000, 5],
    ["W", 42, 42],
    ["kW", 6.8, 6800],
    ["MW", 2, 2e6],
    ["GW", 0.3, 3e8],
    ["TW", 0.002, 2e9],
    // 1 BTU = 1055.05585262 J: 3600 BTU/h = 1 BTU/s = 1055.05585262 W.
    ["BTU/h", 3600, 1055.05585262],
  ];
  for (const [unit, value, expected] of POWER) {
    it(`power ${value} ${unit} = ${expected} W`, () => {
      expect(toWatt(value, unit)).toBeCloseTo(expected, 9);
    });
  }

  // 1 h = 3600 s = 3.6e6 ms = 3.6e9 µs.
  const TIME: Array<[string, number, number]> = [
    ["µs", 3.6e9, 1],
    ["μs", 3.6e9, 1],
    ["ms", 3.6e6, 1],
    ["s", 7200, 2],
    ["min", 90, 1.5],
    ["h", 2.5, 2.5],
    ["d", 2, 48],
    ["w", 1, 168],
  ];
  for (const [unit, value, expected] of TIME) {
    it(`time ${value} ${unit} = ${expected} h`, () => {
      expect(toHours(value, unit)).toBeCloseTo(expected, 9);
    });
  }

  it("an unreadable unit is hidden, not shown as kWh, W or hours", () => {
    expect(toKWh(5, "banan")).toBeUndefined();
    expect(toWatt(5, "banan")).toBeUndefined();
    expect(toHours(5, "banan")).toBeUndefined();
    // A month or a year has no fixed length.
    expect(toHours(1, "mo")).toBeUndefined();
    expect(toHours(1, "y")).toBeUndefined();
  });

  it("an absent unit passes the value through", () => {
    expect(toKWh(5, undefined)).toBe(5);
    expect(toWatt(5, undefined)).toBe(5);
    expect(toHours(5, undefined)).toBe(5);
  });
});

describe("entityUnit", () => {
  const hass = {
    states: {
      "sensor.value": {
        entity_id: "sensor.value",
        state: "1",
        attributes: { unit_of_measurement: "SEK" },
      },
      "sensor.bare": { entity_id: "sensor.bare", state: "1", attributes: {} },
    },
  } as unknown as Hass;

  it("reads the unit attribute, or nothing", () => {
    expect(entityUnit(hass, "sensor.value")).toBe("SEK");
    expect(entityUnit(hass, "sensor.bare")).toBeUndefined();
    expect(entityUnit(hass, "sensor.missing")).toBeUndefined();
    expect(entityUnit(undefined, "sensor.value")).toBeUndefined();
  });
});

describe("build-state unit normalization", () => {
  const hass = {
    states: {
      "sensor.energy": {
        entity_id: "sensor.energy",
        state: "1234500",
        attributes: { unit_of_measurement: "Wh" },
      },
      "sensor.power": {
        entity_id: "sensor.power",
        state: "6.8",
        attributes: { unit_of_measurement: "kW" },
      },
    },
  } as unknown as Hass;

  it("stores energy in kWh and power in W", () => {
    const s = buildSaunaState(hass, "manual", "m", {
      energy: "sensor.energy",
      powerSensor: "sensor.power",
    });
    expect(s.energy).toBe(1234.5);
    expect(s.power).toBe(6800);
  });

  it("keeps a real zero", () => {
    const zero = {
      states: {
        "sensor.energy": {
          entity_id: "sensor.energy",
          state: "0",
          attributes: { unit_of_measurement: "MWh" },
        },
      },
    } as unknown as Hass;
    expect(
      buildSaunaState(zero, "manual", "m", { energy: "sensor.energy" }).energy,
    ).toBe(0);
  });
});

describe("toMinutes", () => {
  it("leaves a reading in minutes exactly as it is", () => {
    for (let v = 0; v <= 1440; v++) expect(toMinutes(v, "min")).toBe(v);
  });
});
