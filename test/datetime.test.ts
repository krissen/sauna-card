import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  formatClock,
  formatDate,
  formatSessionDate,
  formatSessionTime,
  resolveTimeZone,
  timeDisplay,
  useAmPm,
} from "../src/utils/datetime";
import type { Hass } from "../src/types";

// The matrix: every time format, time zone option and card language, for the
// four kinds of time the card writes. The expected values are built by hand
// from Home Assistant's rules (useAmPm, resolveTimeZone), not from the module.

const FORMATS = ["language", "system", "12", "24", undefined] as const;
const ZONES = ["local", "server", undefined] as const;
/** The card's language and Home Assistant's, including the two that differ:
 * "language" follows the card's. */
const PAIRS: Array<[card: string, ha: string]> = [
  ["sv", "sv"],
  ["en", "en"],
  ["fi", "fi"],
  ["de", "de"],
  ["fi", "en"],
  ["en", "fi"],
];
const KINDS = ["ready", "axis", "session", "date"] as const;

/** A fixed clock, and a moment on another day and year. */
const T = Date.parse("2026-12-19T20:05:00Z");
const OTHER_DAY = Date.parse("2025-06-14T09:30:00Z");
// "This year" is the fixed clock's year, whenever the suite runs.
beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(T);
});
afterEach(() => {
  vi.restoreAllMocks();
});

const BROWSER = Intl.DateTimeFormat().resolvedOptions().timeZone;
/** A server zone that provably differs from the browser's. */
const SERVER = BROWSER === "UTC" ? "Pacific/Auckland" : "UTC";

const hassFor = (lang: string, timeFormat?: string, timeZone?: string): Hass =>
  ({
    states: {},
    locale: {
      language: lang,
      time_format: timeFormat,
      time_zone: timeZone,
    },
    config: { time_zone: SERVER },
  }) as unknown as Hass;

/** HA's rule, written out: the language's own choice, the system's, or 12/24. */
function wantAmPm(lang: string, timeFormat?: string): boolean {
  if (timeFormat === "12") return true;
  if (timeFormat === "24") return false;
  const testLanguage = timeFormat === "system" ? undefined : lang;
  return !!new Intl.DateTimeFormat(testLanguage, {
    hour: "numeric",
  }).resolvedOptions().hour12;
}

/** HA's rule: local only when chosen and the browser zone resolves. */
function wantZone(timeZone?: string): string {
  if (timeZone === "local" && BROWSER) return BROWSER;
  return SERVER;
}

/** Day, short month and optionally the year, as the card writes a date. */
function wantDay(
  t: number,
  lang: string,
  timeZone: string,
  withYear: boolean,
): string {
  return new Intl.DateTimeFormat(lang, {
    timeZone,
    day: "numeric",
    month: "short",
    ...(withYear ? { year: "numeric" } : {}),
  }).format(t);
}

function wantClock(
  t: number,
  lang: string,
  amPm: boolean,
  timeZone: string,
): string {
  return new Intl.DateTimeFormat(lang, {
    hour: amPm ? "numeric" : "2-digit",
    minute: "2-digit",
    hourCycle: amPm ? "h12" : "h23",
    timeZone,
  }).format(t);
}

describe("useAmPm / resolveTimeZone", () => {
  it("follows an explicit 12 or 24", () => {
    expect(useAmPm({ time_format: "12" })).toBe(true);
    expect(useAmPm({ time_format: "24" })).toBe(false);
  });

  it("follows the language or the system otherwise", () => {
    expect(useAmPm({ time_format: "language", language: "en" })).toBe(
      !!new Intl.DateTimeFormat("en", { hour: "numeric" }).resolvedOptions()
        .hour12,
    );
    expect(useAmPm({ time_format: "system" })).toBe(
      !!new Intl.DateTimeFormat(undefined, {
        hour: "numeric",
      }).resolvedOptions().hour12,
    );
  });

  it("uses the browser zone only for local, and never throws", () => {
    expect(resolveTimeZone({ time_zone: "local" }, SERVER)).toBe(
      wantZone("local"),
    );
    expect(resolveTimeZone({ time_zone: "server" }, SERVER)).toBe(SERVER);
    expect(resolveTimeZone({}, SERVER)).toBe(SERVER);
    expect(resolveTimeZone({ time_zone: "local" }, "Mars/Olympus")).toBe(
      BROWSER ? BROWSER : undefined,
    );
    expect(resolveTimeZone({ time_zone: "server" }, "Mars/Olympus")).toBe(
      undefined,
    );
  });
});

describe("the time matrix", () => {
  for (const kind of KINDS) {
    it(`${kind}: every format x zone x language`, () => {
      for (const timeFormat of FORMATS) {
        for (const timeZone of ZONES) {
          for (const [lang, haLang] of PAIRS) {
            const hass = hassFor(haLang, timeFormat, timeZone);
            const display = timeDisplay(hass, lang);
            const amPm = wantAmPm(lang, timeFormat);
            const zone = wantZone(timeZone);
            const where = `${timeFormat} x ${timeZone} x ${lang}`;
            expect(display.amPm, where).toBe(amPm);
            expect(display.timeZone, where).toBe(zone);
            if (kind === "ready" || kind === "axis") {
              // Both the ready time and the graph axis go through formatClock.
              expect(formatClock(T, display), where).toBe(
                wantClock(T, lang, amPm, zone),
              );
            } else if (kind === "session") {
              // Another day: the date and the clock time.
              expect(formatSessionTime(OTHER_DAY, display), where).toBe(
                `${wantDay(OTHER_DAY, lang, zone, true)} ${wantClock(
                  OTHER_DAY,
                  lang,
                  amPm,
                  zone,
                )}`,
              );
            } else {
              // Day and short month, with the year since it is not this one.
              expect(formatSessionDate(OTHER_DAY, display), where).toBe(
                wantDay(OTHER_DAY, lang, zone, true),
              );
            }
          }
        }
      }
    });
  }

  it("shows no clock time in a date, and no year in the current one", () => {
    const display = timeDisplay(hassFor("en", "24"), "en");
    expect(formatSessionDate(T, display)).not.toContain(":");
    expect(formatSessionDate(T, display)).not.toContain("2026");
    expect(formatDate(T, display, { year: "never" })).not.toContain("2026");
  });
});
