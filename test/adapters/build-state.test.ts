import { describe, it, expect } from "vitest";
import { attrNum, num } from "../../src/adapters/build-state";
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
