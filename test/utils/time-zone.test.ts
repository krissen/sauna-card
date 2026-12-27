import { describe, it, expect } from "vitest";
import {
  validTimeZone,
  zonedParts,
  zonedTimeToUtc,
} from "../../src/utils/time-zone";
import { periodStart } from "../../src/utils/statistics";

// The browser's zone is irrelevant here: every case names the zone Home
// Assistant uses, so the expected instants are fixed UTC values.

describe("validTimeZone", () => {
  it("keeps a valid IANA name and drops a missing or invalid one", () => {
    expect(validTimeZone("Europe/Stockholm")).toBe("Europe/Stockholm");
    expect(validTimeZone("UTC")).toBe("UTC");
    expect(validTimeZone("Mars/Olympus")).toBeUndefined();
    expect(validTimeZone(undefined)).toBeUndefined();
  });
});

describe("zonedTimeToUtc", () => {
  it("resolves midnight in winter and summer time", () => {
    // Stockholm is +1 in winter and +2 in summer.
    expect(zonedTimeToUtc(2026, 1, 15, 0, 0, 0, "Europe/Stockholm")).toBe(
      Date.parse("2026-01-14T23:00:00Z"),
    );
    expect(zonedTimeToUtc(2026, 6, 17, 0, 0, 0, "Europe/Stockholm")).toBe(
      Date.parse("2026-06-16T22:00:00Z"),
    );
    // New York is -5 / -4.
    expect(zonedTimeToUtc(2026, 1, 15, 0, 0, 0, "America/New_York")).toBe(
      Date.parse("2026-01-15T05:00:00Z"),
    );
    expect(zonedTimeToUtc(2026, 6, 17, 0, 0, 0, "America/New_York")).toBe(
      Date.parse("2026-06-17T04:00:00Z"),
    );
  });

  it("is right on both DST shift days", () => {
    // The shifts happen at 02:00/03:00 local, so midnight is on the old offset.
    expect(zonedTimeToUtc(2026, 3, 29, 0, 0, 0, "Europe/Stockholm")).toBe(
      Date.parse("2026-03-28T23:00:00Z"),
    );
    expect(zonedTimeToUtc(2026, 10, 25, 0, 0, 0, "Europe/Stockholm")).toBe(
      Date.parse("2026-10-24T22:00:00Z"),
    );
  });

  it("reads the calendar in the zone", () => {
    const p = zonedParts(
      Date.parse("2026-03-29T00:30:00Z"),
      "Europe/Stockholm",
    );
    expect(p).toMatchObject({ year: 2026, month: 3, day: 29, hour: 1 });
  });
});

describe("periodStart in Home Assistant's zone", () => {
  it("starts the day at local midnight, also across a DST shift", () => {
    // Before the shift: winter offset at midnight.
    expect(
      periodStart(
        { calendar: "day" },
        Date.parse("2026-03-29T12:00:00Z"),
        "Europe/Stockholm",
      ),
    ).toBe(Date.parse("2026-03-28T23:00:00Z"));
    // After the shift: summer offset.
    expect(
      periodStart(
        { calendar: "day" },
        Date.parse("2026-06-17T12:00:00Z"),
        "Europe/Stockholm",
      ),
    ).toBe(Date.parse("2026-06-16T22:00:00Z"));
    // The autumn shift day starts on summer time.
    expect(
      periodStart(
        { calendar: "day" },
        Date.parse("2026-10-25T12:00:00Z"),
        "Europe/Stockholm",
      ),
    ).toBe(Date.parse("2026-10-24T22:00:00Z"));
  });

  it("starts the month at local midnight of its first day", () => {
    expect(
      periodStart(
        { calendar: "month" },
        Date.parse("2026-03-29T12:00:00Z"),
        "Europe/Stockholm",
      ),
    ).toBe(Date.parse("2026-02-28T23:00:00Z"));
  });

  it("starts the week on the local Monday", () => {
    // Wednesday 2026-06-17 local: the Monday is 2026-06-15.
    expect(
      periodStart(
        { calendar: "week" },
        Date.parse("2026-06-17T12:00:00Z"),
        "Europe/Stockholm",
      ),
    ).toBe(Date.parse("2026-06-14T22:00:00Z"));
  });

  it("keeps a rolling window on the clock, as Home Assistant does", () => {
    const now = Date.parse("2026-06-17T12:00:00Z");
    expect(periodStart({ days: 7 }, now, "Europe/Stockholm")).toBe(
      now - 7 * 86_400_000,
    );
  });
});
