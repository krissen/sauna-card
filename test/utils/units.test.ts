import { describe, it, expect } from "vitest";
import { entityUnit, toHours, toKWh, toWatt } from "../../src/utils/units";
import { buildSaunaState } from "../../src/adapters/build-state";
import type { Hass } from "../../src/types";

describe("toKWh", () => {
  it("converts the Wh family to kWh", () => {
    expect(toKWh(1234500, "Wh")).toBe(1234.5);
    expect(toKWh(2, "MWh")).toBe(2000);
    expect(toKWh(5, "kWh")).toBe(5);
    expect(toKWh(3600, "kJ")).toBe(1);
  });

  it("passes an unknown or absent unit through", () => {
    expect(toKWh(5, undefined)).toBe(5);
    expect(toKWh(5, "banan")).toBe(5);
  });
});

describe("toWatt", () => {
  it("converts power to W", () => {
    expect(toWatt(6.8, "kW")).toBe(6800);
    expect(toWatt(6800, "W")).toBe(6800);
    expect(toWatt(2, "MW")).toBe(2_000_000);
  });

  it("passes an unknown or absent unit through", () => {
    expect(toWatt(5, undefined)).toBe(5);
    expect(toWatt(5, "banan")).toBe(5);
  });
});

describe("toHours", () => {
  it("converts durations to hours", () => {
    expect(toHours(90, "min")).toBe(1.5);
    expect(toHours(3600, "s")).toBe(1);
    expect(toHours(2, "h")).toBe(2);
  });

  it("passes an unknown or absent unit through", () => {
    expect(toHours(5, undefined)).toBe(5);
    expect(toHours(5, "banan")).toBe(5);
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
