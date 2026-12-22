// How numbers are written, one way for the whole card: the user's number
// format from Home Assistant, resolved as its own frontend does
// (home-assistant/frontend, src/common/number/format_number.ts and the
// NumberFormat list in src/data/translation.ts).
//
// Only displayed numbers go through here. SVG coordinates and CSS values keep
// the plain dot decimal, since they are not read by a person.

import type { FormatLang, Hass, NumberDisplay } from "../types";
import { formatLocale } from "./datetime";

/** The Intl locale for a number format, by HA's rule. */
export function numberFormatLocale(locale: {
  language?: string;
  number_format?: string;
}): string | undefined {
  switch (locale.number_format) {
    case "comma_decimal":
      return "en-US"; // 1,234,567.89
    case "decimal_comma":
      return "de"; // 1.234.567,89
    case "space_comma":
      return "fr"; // 1 234 567,89
    case "quote_decimal":
      return "de-CH"; // 1'234'567.89
    case "system":
      return undefined; // the runtime's
    default:
      return locale.language; // "language", or missing
  }
}

/** Resolve the number display from hass and the card's language. */
export function numberDisplay(
  hass: Hass | undefined,
  lang: FormatLang,
): NumberDisplay {
  // "language" (and a missing format) means the card's language, with Home
  // Assistant's region when it is the same language. The other formats are
  // explicit choices and apply whatever the language, except when a locale is
  // chosen on the card: that is the more specific choice.
  const language = formatLocale(hass, lang);
  const format =
    typeof lang === "string" ? hass?.locale?.number_format : "language";
  const locale = numberFormatLocale({ language, number_format: format });
  return {
    // "system" resolves to the runtime's own locale name, so every formatter
    // (including the cost one, which falls back to the language) follows it.
    locale:
      format === "system"
        ? new Intl.NumberFormat().resolvedOptions().locale
        : locale,
    // "none": plain digits without grouping, written in en-US (HA's rule).
    plain: format === "none",
  };
}

/**
 * A number as the user wants to read it. The decimal count is the caller's,
 * through the Intl options (so 0.5 and 85.4 keep one decimal), while the
 * decimal mark, the grouping and the sign follow the chosen format.
 */
export function formatNumber(
  value: number,
  d: NumberDisplay | undefined,
  opts: Intl.NumberFormatOptions = {},
): string {
  const display = d ?? {};
  try {
    if (display.plain) {
      return new Intl.NumberFormat("en-US", {
        ...opts,
        useGrouping: false,
      }).format(value);
    }
    // undefined is the runtime's locale, which "system" asks for.
    return new Intl.NumberFormat(display.locale, opts).format(value);
  } catch {
    return new Intl.NumberFormat("en", opts).format(value);
  }
}
