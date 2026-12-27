import { describe, it, expect } from "vitest";
import { toNumber } from "../../src/utils/numeric";
import { NUMERIC_CASES } from "../numeric-cases";

describe("toNumber", () => {
  it.each(NUMERIC_CASES)("reads $input as $expected", ({ input, expected }) => {
    expect(toNumber(input)).toBe(expected);
  });

  it("reads real numbers and rejects non-finite ones", () => {
    expect(toNumber(12.5)).toBe(12.5);
    expect(toNumber(0)).toBe(0);
    expect(toNumber(NaN)).toBeUndefined();
    expect(toNumber(Infinity)).toBeUndefined();
    expect(toNumber(undefined)).toBeUndefined();
    expect(toNumber(null)).toBeUndefined();
    expect(toNumber({})).toBeUndefined();
  });
});
