/** One state or attribute string and what a numeric reader must make of it. */
export interface NumericCase {
  input: string;
  expected: number | undefined;
}

export const NUMERIC_CASES: NumericCase[] = [
  { input: "12.5", expected: 12.5 },
  { input: " 12.5 ", expected: 12.5 },
  { input: "-3", expected: -3 },
  { input: "0", expected: 0 },
  { input: "1e3", expected: 1000 },
  // Not a whole number: parseFloat would read these as 12 and 25.
  { input: "12,50", expected: undefined },
  { input: "25 invalid", expected: undefined },
  { input: "", expected: undefined },
  { input: " ", expected: undefined },
  { input: "unknown", expected: undefined },
  { input: "unavailable", expected: undefined },
  { input: "NaN", expected: undefined },
  { input: "Infinity", expected: undefined },
  // Decimal states only; hex is not a measurement (Number would say 16).
  { input: "0x10", expected: undefined },
];
