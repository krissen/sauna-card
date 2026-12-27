// Turning a Home Assistant state or attribute into a number. One function for
// every caller: `Number.parseFloat` alone reads only the start of a string
// ("12,50" becomes 12, "25 invalid" becomes 25), which silently shows a wrong
// value.

/**
 * A finite decimal number, or undefined.
 *
 * Accepts a number, or a string that is entirely a decimal number, with an
 * optional sign, fraction and exponent ("12.5", " 12.5 ", "-3", "0", "1e3").
 * Rejects anything else: empty or blank strings, localized or trailing text
 * ("12,50", "25 invalid"), the non-finite words ("NaN", "Infinity") and
 * non-decimal forms ("0x10"). Home Assistant writes numeric states and
 * attributes in decimal, so a hex reading is not a measurement and is refused
 * rather than silently reinterpreted as 16.
 */
export function toNumber(value: unknown): number | undefined {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : undefined;
  }
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  if (!text || !DECIMAL.test(text)) return undefined;
  const n = Number(text);
  return Number.isFinite(n) ? n : undefined;
}

// A whole decimal number: digits with an optional fraction, or a bare
// fraction, plus an optional exponent.
const DECIMAL = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
