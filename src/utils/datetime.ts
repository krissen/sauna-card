// Clock times and dates, one way for the whole card: the user's time format
// (12 or 24 hours) and time zone from Home Assistant, resolved as its own
// frontend does (home-assistant/frontend, src/common/datetime/use_am_pm.ts,
// resolve-time-zone.ts and format_time.ts).
//
// Display only: statistics period boundaries (day, week, month) keep using
// Home Assistant's time zone, see utils/statistics.

import type { FormatLang, Hass, TimeDisplay } from "../types";
import { validTimeZone } from "./time-zone";

/** The locale data the card follows, a subset of HA's FrontendLocaleData. */
export interface TimeLocale {
  language?: string;
  /** "language" | "system" | "12" | "24". */
  time_format?: string;
  /** "local" | "server". */
  time_zone?: string;
}

/**
 * Whether times use AM/PM, by Home Assistant's rule: for "language" or
 * "system", Intl's own 12-hour decision for that language (or the runtime's),
 * otherwise the explicit "12" or "24".
 */
export function useAmPm(locale: TimeLocale): boolean | undefined {
  if (locale.time_format === "language" || locale.time_format === "system") {
    const testLanguage =
      locale.time_format === "language" ? locale.language : undefined;
    try {
      return !!new Intl.DateTimeFormat(testLanguage, {
        hour: "numeric",
      }).resolvedOptions().hour12;
    } catch {
      return undefined;
    }
  }
  if (locale.time_format === "12") return true;
  if (locale.time_format === "24") return false;
  // Unknown or missing: the language's own choice, like "language".
  try {
    return !!new Intl.DateTimeFormat(locale.language, {
      hour: "numeric",
    }).resolvedOptions().hour12;
  } catch {
    return undefined;
  }
}

/**
 * The zone to display in: the browser's when the user chose local and it
 * resolves to a known zone, otherwise Home Assistant's (the server's). An
 * invalid or missing zone falls back to the runtime's, never throwing.
 */
export function resolveTimeZone(
  locale: TimeLocale,
  serverTimeZone?: string,
): string | undefined {
  if (locale.time_zone === "local") {
    const local = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (validTimeZone(local)) return local;
  }
  return validTimeZone(serverTimeZone);
}

/**
 * The locale tag to format with. Home Assistant's full tag (en-GB, de-CH) is
 * used when it speaks the card's language, since the region decides the 12/24
 * hour default, the date order, the month names, the separators and the
 * currency notation. Otherwise the card's language is used (the user chose it,
 * or HA has none), and an invalid tag never throws: the card's language is
 * used then. Translations still use the short language. A locale chosen on the
 * card wins over all of it.
 */
export function formatLocale(hass: Hass | undefined, lang: FormatLang): string {
  if (typeof lang !== "string") return lang.locale;
  const ha = hass?.locale?.language;
  const base = (tag: string): string => tag.toLowerCase().split(/[-_]/)[0];
  if (!ha || base(ha) !== base(lang)) return lang;
  try {
    return Intl.getCanonicalLocales(ha)[0];
  } catch {
    return lang;
  }
}

/** The `locale` option as a tag Intl can format with; undefined when it is
 * unset, malformed or unknown, so Home Assistant's settings apply. */
export function chosenLocale(locale: string | undefined): string | undefined {
  if (!locale) return undefined;
  try {
    return Intl.DateTimeFormat.supportedLocalesOf(locale)[0];
  } catch {
    return undefined;
  }
}

/** What times, dates and numbers are written with: the `locale` option when it
 * is usable, else the card's language. */
export function formatLang(
  locale: string | undefined,
  lang: string,
): FormatLang {
  const chosen = chosenLocale(locale);
  return chosen === undefined ? lang : { locale: chosen };
}

/** Resolve the display settings from hass and the card's language. A chosen
 * locale also decides 12 or 24 hours; the time zone is always HA's. */
export function timeDisplay(
  hass: Hass | undefined,
  lang: FormatLang,
): TimeDisplay {
  const tag = formatLocale(hass, lang);
  const locale: TimeLocale = {
    // "language" follows the card's language, with HA's region when it is the
    // same language.
    language: tag,
    time_format:
      typeof lang === "string" ? hass?.locale?.time_format : "language",
    time_zone: hass?.locale?.time_zone,
  };
  return {
    lang: tag,
    amPm: useAmPm(locale),
    // The server's zone is the sauna's own (schedules, statistics), and it is
    // always known, so it is the default when the user's choice is missing.
    timeZone: resolveTimeZone(locale, hass?.config?.time_zone),
  };
}

/** A clock time: "14:05" or "2:05 PM", in the display's zone. */
export function formatClock(t: number, d: TimeDisplay): string {
  try {
    return new Intl.DateTimeFormat(d.lang, {
      hour: d.amPm === undefined ? "2-digit" : d.amPm ? "numeric" : "2-digit",
      minute: "2-digit",
      ...(d.amPm === undefined ? {} : { hourCycle: d.amPm ? "h12" : "h23" }),
      timeZone: d.timeZone,
    }).format(t);
  } catch {
    return new Intl.DateTimeFormat("en", {
      hour: "2-digit",
      minute: "2-digit",
    }).format(t);
  }
}

/** The calendar day (and year) of a moment in the display's zone, for
 * comparing days and years. */
function parts(t: number, d: TimeDisplay): { day: string; year: string } {
  try {
    const p = new Intl.DateTimeFormat("en-CA", {
      timeZone: d.timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(t);
    const get = (type: string): string =>
      p.find((x) => x.type === type)?.value ?? "";
    return {
      day: `${get("year")}-${get("month")}-${get("day")}`,
      year: get("year"),
    };
  } catch {
    return { day: "", year: "" };
  }
}

/**
 * A short date: day and month name, and the year only when asked to or when it
 * is not the current one.
 */
export function formatDate(
  t: number,
  d: TimeDisplay,
  opts: { year?: "auto" | "never" } = {},
): string {
  const year =
    opts.year === "never"
      ? {}
      : opts.year === "auto"
        ? parts(t, d).year === parts(Date.now(), d).year
          ? {}
          : { year: "numeric" as const }
        : { year: "numeric" as const };
  try {
    return new Intl.DateTimeFormat(d.lang, {
      timeZone: d.timeZone,
      day: "numeric",
      month: "short",
      ...year,
    }).format(t);
  } catch {
    return new Intl.DateTimeFormat("en", {
      day: "numeric",
      month: "short",
      ...year,
    }).format(t);
  }
}

/** A session time: the clock time for today, otherwise the date and the
 * clock time. */
export function formatSessionTime(t: number, d: TimeDisplay): string {
  const clock = formatClock(t, d);
  return parts(t, d).day === parts(Date.now(), d).day
    ? clock
    : `${formatDate(t, d, { year: "auto" })} ${clock}`;
}

/** A session date: day and month, with the year when it is not the current
 * one. No clock time. */
export function formatSessionDate(t: number, d: TimeDisplay): string {
  return formatDate(t, d, { year: "auto" });
}
