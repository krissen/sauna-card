// One place for time zone handling: a validated zone, the calendar reading in
// it, and the instant a wall-clock time in it corresponds to.

/** A time zone Intl accepts, or undefined (the browser's) when it is missing or
 * not a valid IANA name. The single fallback rule for the whole card. */
export function validTimeZone(timeZone?: string): string | undefined {
  if (!timeZone) return undefined;
  try {
    new Intl.DateTimeFormat("en", { timeZone }).format(0);
    return timeZone;
  } catch {
    return undefined;
  }
}

export interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

/** The calendar date and time `now` has in a time zone (the browser's when
 * absent or invalid). */
export function zonedParts(now: Date | number, timeZone?: string): ZonedParts {
  const date = typeof now === "number" ? new Date(now) : now;
  const opts: Intl.DateTimeFormatOptions = {
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
    hourCycle: "h23",
  };
  const tz = validTimeZone(timeZone);
  const fmt = new Intl.DateTimeFormat(
    "en-US",
    tz ? { ...opts, timeZone: tz } : opts,
  );
  const parts: Record<string, string> = {};
  for (const p of fmt.formatToParts(date)) {
    if (p.type !== "literal") parts[p.type] = p.value;
  }
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second),
  };
}

/**
 * The instant a wall-clock time in a time zone corresponds to, correct across
 * DST shifts: the offset is taken at a first guess and corrected until the
 * reading matches (two passes settle a shift).
 */
export function zonedTimeToUtc(
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
  second = 0,
  timeZone?: string,
): number {
  const tz = validTimeZone(timeZone);
  if (!tz)
    return new Date(year, month - 1, day, hour, minute, second).getTime();
  const target = Date.UTC(year, month - 1, day, hour, minute, second);
  let guess = target;
  for (let i = 0; i < 3; i++) {
    const p = zonedParts(guess, tz);
    const asUtc = Date.UTC(
      p.year,
      p.month - 1,
      p.day,
      p.hour,
      p.minute,
      p.second,
    );
    guess += target - asUtc;
  }
  return guess;
}
