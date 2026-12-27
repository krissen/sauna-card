import { describe, it, expect } from "vitest";
import type { Hass } from "../../src/types";
import {
  entityTempUnit,
  fromCelsius,
  hassTempUnit,
  toCelsius,
  toServiceTemperature,
} from "../../src/utils/temperature";

describe("temperature units", () => {
  it("converts between °C and °F", () => {
    expect(toCelsius(185, "°F")).toBeCloseTo(85, 10);
    expect(toCelsius(140, "°F")).toBeCloseTo(60, 10);
    expect(toCelsius(60, "°C")).toBe(60);
    // An undefined unit means the value is already °C.
    expect(toCelsius(60, undefined)).toBe(60);
    expect(fromCelsius(85, "°F")).toBeCloseTo(185, 10);
    expect(fromCelsius(60, "°C")).toBe(60);
  });

  it("reads Home Assistant's unit, defaulting to °C when it is absent", () => {
    expect(hassTempUnit(undefined)).toBe("°C");
    expect(hassTempUnit({ states: {} })).toBe("°C");
    expect(
      hassTempUnit({
        states: {},
        config: { unit_system: { temperature: "°F" } },
      }),
    ).toBe("°F");
    expect(
      hassTempUnit({
        states: {},
        config: { unit_system: { temperature: "°C" } },
      }),
    ).toBe("°C");
  });

  it("lets a sensor's own unit win over Home Assistant's", () => {
    // The measured live instance: HA in °F, but the sauna sensors report °C.
    const hass = {
      states: {
        "sensor.sauna": {
          entity_id: "sensor.sauna",
          state: "17",
          attributes: { unit_of_measurement: "°C" },
        },
        "sensor.bare": {
          entity_id: "sensor.bare",
          state: "62",
          attributes: {},
        },
      },
      config: { unit_system: { temperature: "°F" } },
    } as unknown as Hass;
    expect(entityTempUnit(hass, "sensor.sauna")).toBe("°C");
    expect(entityTempUnit(hass, "sensor.bare")).toBe("°F");
    expect(entityTempUnit(hass, undefined)).toBe("°F");
  });

  it("sends a °F target that survives HA's conversion and int()", () => {
    // HA converts with (f - 32) / 1.8, the integration truncates with int();
    // every whole °C in the Harvia range must come back unchanged.
    for (let c = 40; c <= 110; c++) {
      const sent = toServiceTemperature(c, "°F");
      expect(sent).toBeLessThanOrEqual(230);
      expect(Math.trunc((sent - 32) / 1.8)).toBe(c);
    }
  });

  it("needs the 0.01 nudge: the exact °F conversion truncates one low", () => {
    // 42 °C is exactly 107.6 °F, and (107.6 - 32) / 1.8 is 41.999…, so int()
    // would report 41 °C without the nudge.
    const exact = Math.round((42 * 1.8 + 32) * 100) / 100;
    expect(Math.trunc((exact - 32) / 1.8)).toBe(41);
    expect(Math.trunc((toServiceTemperature(42, "°F") - 32) / 1.8)).toBe(42);
  });

  it("keeps whole °C targets as they are", () => {
    expect(toServiceTemperature(85, "°C")).toBe(85);
    expect(toServiceTemperature(40.4, "°C")).toBe(40);
    expect(toServiceTemperature(110, "°C")).toBe(110);
  });
});
